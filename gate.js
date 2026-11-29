// gate.js — sign-in, 12-hour free trial countdown and paywall for Glority.
// The server (worker.js) decides the status. This file only shows it.

const TOKEN_KEY = 'es_token';
const CACHE_KEY = 'es_me';

const css = `
#es-gate{position:fixed;inset:0;z-index:99999;background:#f4f1fb;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:20px 12px;font-family:Cairo,system-ui,sans-serif;direction:rtl;color:#2a2340}
#es-gate .es-card{background:#fff;border-radius:16px;box-shadow:0 6px 30px rgba(60,40,120,.15);padding:22px;width:100%;max-width:460px;margin:auto}
#es-gate h2{margin:0 0 6px;font-size:20px;color:#5b3fa3}
#es-gate p{margin:6px 0;line-height:1.7;font-size:14px}
#es-gate label{display:block;font-size:13px;font-weight:700;margin:10px 0 4px}
#es-gate input,#es-gate select{width:100%;box-sizing:border-box;padding:11px;border:1px solid #cfc6e6;border-radius:10px;font:inherit;font-size:15px;background:#fff;color:inherit}
#es-gate button{font:inherit;cursor:pointer;border:0;border-radius:10px;padding:12px 16px;font-weight:700;font-size:15px}
#es-gate .es-main{background:#7c5cbf;color:#fff;width:100%;margin-top:14px}
#es-gate .es-main:disabled{opacity:.6}
#es-gate .es-link{background:none;color:#5b3fa3;padding:8px;font-size:13px;text-decoration:underline}
#es-gate .es-tabs{display:flex;gap:6px;margin:10px 0}
#es-gate .es-tabs button{flex:1;background:#ece6f7;color:#5b3fa3}
#es-gate .es-tabs button.on{background:#7c5cbf;color:#fff}
#es-gate .es-err{color:#b3261e;font-size:13px;min-height:18px;margin-top:8px}
#es-gate .es-ok{color:#1b6e3a;font-weight:700}
#es-gate .es-box{background:#f7f4fd;border-radius:10px;padding:10px;margin:8px 0;font-size:14px;line-height:1.7}
#es-gate .es-plan{display:flex;align-items:center;gap:8px;padding:10px;border:1px solid #cfc6e6;border-radius:10px;margin:6px 0;cursor:pointer}
#es-gate .es-plan input{width:auto}
#es-gate .es-plan.on{border-color:#7c5cbf;background:#f1ebfc}
#es-pill{position:fixed;bottom:10px;left:10px;z-index:9000;background:#2a2340;color:#fff;border-radius:20px;padding:6px 12px;font:700 12px Cairo,system-ui,sans-serif;direction:rtl;display:flex;gap:10px;align-items:center;opacity:.92}
#es-pill.warn{background:#b3261e}
#es-pill button{background:none;border:0;color:#d9c9ff;font:inherit;cursor:pointer;text-decoration:underline;padding:0}
`;

const style = document.createElement('style');
style.textContent = css;
document.documentElement.appendChild(style);

let gateEl = null;
let pillEl = null;
let state = null;
let tick = null;
let recheck = null;
let publicInfo = null;

function token() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

async function api(path, body) {
  const headers = { 'content-type': 'application/json' };
  if (token()) headers.authorization = 'Bearer ' + token();
  const res = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!data) throw new Error('network');
  data.httpStatus = res.status;
  return data;
}

function el(html) {
  const d = document.createElement('div');
  d.innerHTML = html.trim();
  return d.firstChild;
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showGate(inner) {
  if (!gateEl) {
    gateEl = document.createElement('div');
    gateEl.id = 'es-gate';
    document.documentElement.appendChild(gateEl);
  }
  gateEl.innerHTML = '';
  gateEl.appendChild(inner);
}
function hideGate() {
  if (gateEl) { gateEl.remove(); gateEl = null; }
}

function saveCache(me, email) {
  localStorage.setItem(CACHE_KEY, JSON.stringify({ me, email, localAt: Date.now() }));
}
function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (e) { return null; }
}
function serverNow(me, localAt) {
  return me.now + (Date.now() - localAt);
}

function signOutLocal() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(CACHE_KEY);
}

async function logout() {
  try { await api('/api/logout', {}); } catch (e) { /* offline */ }
  signOutLocal();
  location.href = './';
}
window.__gate = { logout };

function fmt(ms) {
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return p(h) + ':' + p(m) + ':' + p(sec);
}

function showAuth(mode, message) {
  mode = mode || 'login';
  const card = el(`<div class="es-card">
    <h2>Glority</h2>
    <p>سجلي دخول عشان تستخدمي البرنامج. أول استخدام مجاني ١٢ ساعة.</p>
    <div class="es-tabs"><button data-m="login">دخول</button><button data-m="signup">حساب جديد</button></div>
    <label>الإيميل</label><input type="email" id="es-email" autocomplete="email" dir="ltr">
    <label>الباسورد</label><input type="password" id="es-pass" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" dir="ltr">
    <div class="es-err" id="es-err">${esc(message || '')}</div>
    <button class="es-main" id="es-go">${mode === 'signup' ? 'إنشاء الحساب وبدء الفترة المجانية' : 'دخول'}</button>
  </div>`);
  card.querySelectorAll('.es-tabs button').forEach((b) => {
    if (b.dataset.m === mode) b.classList.add('on');
    b.onclick = () => showAuth(b.dataset.m);
  });
  const go = card.querySelector('#es-go');
  const run = async () => {
    const email = card.querySelector('#es-email').value.trim();
    const password = card.querySelector('#es-pass').value;
    const err = card.querySelector('#es-err');
    err.textContent = '';
    go.disabled = true;
    try {
      const res = await api(mode === 'signup' ? '/api/signup' : '/api/login', { email, password });
      if (!res.ok) { err.textContent = res.error || 'حصل خطأ'; go.disabled = false; return; }
      localStorage.setItem(TOKEN_KEY, res.token);
      saveCache(res.me, res.email);
      apply(res.me, res.email, false);
    } catch (e) {
      err.textContent = 'مفيش اتصال بالإنترنت';
      go.disabled = false;
    }
  };
  go.onclick = run;
  card.querySelector('#es-pass').onkeydown = (e) => { if (e.key === 'Enter') run(); };
  showGate(card);
}

async function loadPublic() {
  try {
    const res = await api('/api/public');
    if (res.ok) publicInfo = res;
  } catch (e) { /* keep old */ }
  return publicInfo || { methods: [], contacts: [], plans: [] };
}

async function showPaywall(me, email, pending, notice) {
  const info = await loadPublic();
  const suspended = me.status === 'suspended';
  const plans = info.plans.map((p, i) => `<label class="es-plan ${i === 0 ? 'on' : ''}"><input type="radio" name="es-plan" value="${p.id}" ${i === 0 ? 'checked' : ''}><span><b>${esc(p.name)}</b> (${p.days} يوم) ${p.price ? ' - ' + esc(p.price) : ''}</span></label>`).join('');
  const methods = info.methods.map((m) => `<div class="es-box"><b>${esc(m.name)}</b>${m.number ? '<br><span dir="ltr" style="font-weight:700">' + esc(m.number) + '</span>' : ''}${m.note ? '<br>' + esc(m.note) : ''}</div>`).join('');
  const contacts = info.contacts.map((c) => `<div>${esc(c.label)}: <b dir="ltr">${esc(c.number)}</b></div>`).join('');
  const methodOptions = info.methods.map((m) => `<option>${esc(m.name)}</option>`).join('');
  let inner;
  if (suspended) {
    inner = `<h2>الحساب موقوف</h2><p>تواصلي معانا لو فيه مشكلة.</p>${contacts ? '<div class="es-box">' + contacts + '</div>' : ''}<button class="es-link" id="es-out">خروج</button>`;
  } else if (pending) {
    inner = `<h2>طلبك اتبعت</h2><p class="es-ok">استني التأكيد. أول ما يتأكد البرنامج هيفتح لوحده.</p>${contacts ? '<p>للاستعجال تواصلي:</p><div class="es-box">' + contacts + '</div>' : ''}<button class="es-link" id="es-out">خروج</button>`;
  } else {
    inner = `<h2>${me.subEnd ? 'الاشتراك خلص' : 'الفترة المجانية خلصت'}</h2>
      <p>للاستمرار في استخدام البرنامج محتاج دفع. ${esc(email)}</p>
      ${info.plans.length ? '<label>اختاري الباقة</label>' + plans : '<p>الباقات لسه متضافتش. تواصلي معانا.</p>'}
      ${methods ? '<label>طرق الدفع</label>' + methods : ''}
      ${info.plans.length ? `<label>طريقة الدفع اللي هتستخدميها</label><select id="es-method">${methodOptions}</select>
      <label>اسمك</label><input id="es-payer" autocomplete="name">
      <label>رقم تواصل (واتساب أو تليفون)</label><input id="es-contact" type="tel" dir="ltr" autocomplete="tel">
      <label>رقم العملية أو الرقم اللي حولتي منه (اختياري)</label><input id="es-ref">
      <div class="es-err" id="es-err">${esc(notice || '')}</div>
      <button class="es-main" id="es-pay">حولت، ابعتي الطلب</button>` : ''}
      ${contacts ? '<label>للتواصل</label><div class="es-box">' + contacts + '</div>' : ''}
      <button class="es-link" id="es-out">خروج</button>`;
  }
  const card = el('<div class="es-card">' + inner + '</div>');
  const out = card.querySelector('#es-out');
  if (out) out.onclick = logout;
  card.querySelectorAll('.es-plan').forEach((row) => {
    row.onclick = () => {
      card.querySelectorAll('.es-plan').forEach((r) => r.classList.remove('on'));
      row.classList.add('on');
    };
  });
  const pay = card.querySelector('#es-pay');
  if (pay) {
    pay.onclick = async () => {
      const err = card.querySelector('#es-err');
      const planInput = card.querySelector('input[name="es-plan"]:checked');
      const methodSel = card.querySelector('#es-method');
      pay.disabled = true;
      err.textContent = '';
      try {
        const res = await api('/api/pay-request', {
          plan_id: planInput ? planInput.value : 0,
          method: methodSel ? methodSel.value : '',
          payer: card.querySelector('#es-payer').value,
          contact: card.querySelector('#es-contact').value,
          reference: card.querySelector('#es-ref').value,
        });
        if (!res.ok) { err.textContent = res.error || 'حصل خطأ'; pay.disabled = false; return; }
        showPaywall(me, email, true);
      } catch (e) {
        err.textContent = 'مفيش اتصال بالإنترنت';
        pay.disabled = false;
      }
    };
  }
  showGate(card);
}

function showPill(me, email) {
  if (!pillEl) {
    pillEl = document.createElement('div');
    pillEl.id = 'es-pill';
    document.documentElement.appendChild(pillEl);
  }
  const left = me.accessUntil - serverNow(me, state.localAt);
  const label = me.status === 'trial' ? 'فترة تجريبية مجانية: ' + fmt(left) : 'الاشتراك باقي: ' + Math.max(1, Math.ceil(left / 86400000)) + ' يوم';
  pillEl.className = me.status === 'trial' && left < 3600000 ? 'warn' : '';
  pillEl.innerHTML = '<span>' + label + '</span><button id="es-pill-out">خروج</button>';
  pillEl.querySelector('#es-pill-out').onclick = logout;
}
function hidePill() {
  if (pillEl) { pillEl.remove(); pillEl = null; }
}

function stopTimers() {
  if (tick) clearInterval(tick);
  if (recheck) clearInterval(recheck);
  tick = null;
  recheck = null;
}

async function fillContacts() {
  const box = document.getElementById('contact-box');
  if (!box) return;
  const info = await loadPublic();
  if (!info.contacts.length) { box.hidden = true; return; }
  box.innerHTML = 'للتواصل والاشتراك: ' + info.contacts.map((c) => '<span>' + esc(c.label) + ' <b dir="ltr">' + esc(c.number) + '</b></span>').join('');
  box.hidden = false;
}

function apply(me, email, fromCache) {
  stopTimers();
  state = { me, email, localAt: Date.now() };
  if (me.status === 'trial' || me.status === 'active') {
    hideGate();
    showPill(me, email);
    fillContacts();
    tick = setInterval(() => {
      const left = me.accessUntil - serverNow(me, state.localAt);
      if (left <= 0) { refresh(); return; }
      showPill(me, email);
    }, 1000);
    recheck = setInterval(refresh, 60000);
  } else {
    hidePill();
    showPaywall(me, email, false);
    recheck = setInterval(refresh, 20000);
  }
}

async function refresh() {
  if (!token()) { stopTimers(); hidePill(); showAuth('login'); return; }
  try {
    const res = await api('/api/me');
    if (res.httpStatus === 401) { signOutLocal(); stopTimers(); hidePill(); showAuth('login', 'سجلي دخول تاني'); return; }
    if (!res.ok) throw new Error('bad');
    saveCache(res.me, res.email);
    if (res.me.status === 'expired' && res.pending) {
      stopTimers();
      state = { me: res.me, email: res.email, localAt: Date.now() };
      hidePill();
      showPaywall(res.me, res.email, true);
      recheck = setInterval(refresh, 20000);
      return;
    }
    const before = state && state.me.status;
    if (before === res.me.status && (before === 'trial' || before === 'active')) {
      state = { me: res.me, email: res.email, localAt: Date.now() };
      const keep = res.me;
      stopTimers();
      apply(keep, res.email, false);
    } else {
      apply(res.me, res.email, false);
    }
  } catch (e) {
    offlineCheck();
  }
}

function offlineCheck() {
  const cached = readCache();
  if (cached && cached.me && (cached.me.status === 'trial' || cached.me.status === 'active')) {
    const left = cached.me.accessUntil - serverNow(cached.me, cached.localAt);
    if (left > 0) {
      if (!state || !(state.me.status === 'trial' || state.me.status === 'active')) apply(cached.me, cached.email, true);
      return;
    }
  }
  stopTimers();
  hidePill();
  const card = el(`<div class="es-card"><h2>محتاج إنترنت</h2><p>مقدرناش نتأكد من الاشتراك. اتصلي بالإنترنت وحاولي تاني.</p><button class="es-main" id="es-retry">حاولي تاني</button></div>`);
  card.querySelector('#es-retry').onclick = () => { showGate(el('<div class="es-card"><p>جاري التحقق...</p></div>')); refresh(); };
  showGate(card);
}

showGate(el('<div class="es-card"><p>جاري التحقق...</p></div>'));
if (!token()) showAuth('login');
else refresh();
window.addEventListener('online', () => { if (token()) refresh(); });
