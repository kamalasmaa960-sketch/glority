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
#es-gate .es-code{font:700 26px monospace;letter-spacing:6px;text-align:center;direction:ltr}
#es-gate .es-link{background:none;border:0;color:#5b3fa3;text-decoration:underline;cursor:pointer;font:inherit;margin-top:8px}
#es-ctl{position:fixed;bottom:22px;left:50%;transform:translateX(-50%);z-index:100000;font:600 11px Cairo,system-ui,sans-serif;color:#7a6aa8;background:rgba(255,255,255,.85);padding:1px 10px;border-radius:10px;text-decoration:none;direction:rtl}
#es-bell{position:fixed;bottom:10px;right:10px;z-index:100000;background:#7c5cbf;color:#fff;border:0;border-radius:22px;padding:8px 14px;font:700 13px Cairo,system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.25);direction:rtl}
#es-bell b{background:#e11d48;color:#fff;border-radius:10px;padding:0 6px;margin-inline-start:6px;font-size:12px}
#es-inbox{position:fixed;inset:0;z-index:100001;background:rgba(30,20,60,.55);display:flex;align-items:flex-end;justify-content:center;direction:rtl;font-family:Cairo,system-ui,sans-serif}
#es-inbox .es-ib{background:#fff;width:100%;max-width:480px;height:80vh;border-radius:16px 16px 0 0;display:flex;flex-direction:column;overflow:hidden}
#es-inbox .es-ib-h{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;background:#5b3fa3;color:#fff;font-weight:700}
#es-inbox .es-ib-h button{background:none;border:0;color:#fff;font-size:22px;cursor:pointer}
#es-inbox .es-ib-list{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f7f4fd}
#es-inbox .es-m{max-width:85%;padding:8px 12px;border-radius:12px;font-size:14px;line-height:1.6;white-space:pre-wrap;word-break:break-word}
#es-inbox .es-m small{display:block;opacity:.6;font-size:11px;margin-top:2px}
#es-inbox .es-m.admin{background:#fff;border:1px solid #d9cff2;align-self:flex-start}
#es-inbox .es-m.broadcast{background:#fff7d6;border:1px solid #ecd98a;align-self:center;text-align:center}
#es-inbox .es-m.me{background:#7c5cbf;color:#fff;align-self:flex-end}
#es-inbox .es-m.new{box-shadow:0 0 0 2px #e11d48}
#es-inbox .es-ib-f{display:flex;gap:8px;padding:10px;border-top:1px solid #e3dcf5}
#es-inbox .es-ib-f textarea{flex:1;border:1px solid #cfc6e6;border-radius:10px;padding:8px;font:inherit;font-size:14px;resize:none;height:44px}
#es-inbox .es-ib-f button{background:#7c5cbf;color:#fff;border:0;border-radius:10px;padding:0 16px;font:700 14px Cairo,system-ui,sans-serif;cursor:pointer}
#es-inbox .es-ib-e{color:#b3261e;font-size:12px;padding:0 12px;min-height:16px}
#contact-box.es-cbar{position:fixed;bottom:2px;left:50%;transform:translateX(-50%);z-index:8000;font:600 10px Cairo,system-ui,sans-serif;background:rgba(42,35,64,.78);color:#fff;padding:2px 10px;border-radius:10px;direction:rtl;white-space:nowrap;max-width:62vw;overflow:hidden;text-overflow:ellipsis}
#contact-box.es-cbar span{margin:0 6px}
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

function deviceId() {
  try {
    let id = localStorage.getItem('gl_dev');
    if (!/^[a-z0-9]{20,64}$/.test(id || '')) {
      const a = new Uint8Array(16);
      crypto.getRandomValues(a);
      id = Array.from(a, (n) => n.toString(36).padStart(2, '0')).join('').slice(0, 32);
      localStorage.setItem('gl_dev', id);
    }
    return id;
  } catch (e) { return ''; }
}

async function api(path, body) {
  const headers = { 'content-type': 'application/json' };
  if (token()) headers.authorization = 'Bearer ' + token();
  headers['x-device'] = deviceId();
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

// One-time on this browser: old sessions made before accounts were separated are signed out, so the
// first account that signs in afterwards becomes the owner of the projects already saved here.
if (localStorage.getItem(TOKEN_KEY) && !localStorage.getItem('gl_legacy_owner')) signOutLocal();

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

function savedRef() {
  try {
    const q = new URLSearchParams(location.search).get('ref');
    if (q) localStorage.setItem('gl_ref', q.slice(0, 20));
    return localStorage.getItem('gl_ref') || '';
  } catch (e) { return ''; }
}

function showVerify(me, email) {
  hideBell();
  const note = sessionStorage.getItem('gl_note') || '';
  sessionStorage.removeItem('gl_note');
  const card = el(`<div class="es-card">
    <h2>تأكيد الإيميل</h2>
    <p>بعتنالك كود من 6 أرقام على <b dir="ltr">${esc(email)}</b>. اكتبيه هنا. شوفي كمان في Spam.</p>
    <input id="es-code" class="es-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="------">
    <div class="es-err" id="es-err">${esc(note)}</div>
    <button class="es-main" id="es-vgo">تأكيد</button>
    <button class="es-link" id="es-resend">إعادة إرسال الكود</button>
    <button class="es-link" id="es-out">خروج</button>
  </div>`);
  const err = card.querySelector('#es-err');
  const go = card.querySelector('#es-vgo');
  const rs = card.querySelector('#es-resend');
  let wait = 60;
  const t = setInterval(() => {
    if (!document.body.contains(card)) { clearInterval(t); return; }
    wait--;
    if (wait > 0) { rs.disabled = true; rs.textContent = 'إعادة الإرسال بعد ' + wait + ' ثانية'; }
    else { rs.disabled = false; rs.textContent = 'إعادة إرسال الكود'; clearInterval(t); }
  }, 1000);
  rs.disabled = true; rs.textContent = 'إعادة الإرسال بعد 60 ثانية';
  rs.onclick = async () => {
    rs.disabled = true; err.textContent = '';
    try {
      const r = await api('/api/verify/resend', {});
      if (r.ok) { err.style.color = '#1b6e3a'; err.textContent = 'بعتنا كود جديد'; }
      else { err.style.color = ''; err.textContent = r.error || 'حصل خطأ'; }
    } catch (e) { err.textContent = 'مفيش اتصال بالإنترنت'; }
    wait = 60;
    const t2 = setInterval(() => {
      if (!document.body.contains(card)) { clearInterval(t2); return; }
      wait--;
      if (wait > 0) { rs.disabled = true; rs.textContent = 'إعادة الإرسال بعد ' + wait + ' ثانية'; }
      else { rs.disabled = false; rs.textContent = 'إعادة إرسال الكود'; clearInterval(t2); }
    }, 1000);
  };
  const run = async () => {
    const code = card.querySelector('#es-code').value.replace(/\D/g, '');
    if (code.length !== 6) { err.style.color = ''; err.textContent = 'اكتبي الكود من 6 أرقام'; return; }
    go.disabled = true; err.textContent = '';
    try {
      const r = await api('/api/verify', { code });
      if (!r.ok) { err.style.color = ''; err.textContent = r.error || 'الكود غلط'; go.disabled = false; return; }
      saveCache(r.me, r.email || email);
      apply(r.me, r.email || email, false);
      api('/api/me').then((x) => { if (x && x.ok) setUnread(x.unread || 0); }).catch(() => {});
    } catch (e) { err.textContent = 'مفيش اتصال بالإنترنت'; go.disabled = false; }
  };
  go.onclick = run;
  card.querySelector('#es-code').onkeydown = (e) => { if (e.key === 'Enter') run(); };
  card.querySelector('#es-out').onclick = logout;
  showGate(card);
}

function showAuth(mode, message) {
  hideBell();
  mode = mode || 'login';
  const card = el(`<div class="es-card">
    <h2>Glority</h2>
    <p>سجلي دخول عشان تستخدمي البرنامج. أول استخدام مجاني ١٢ ساعة.</p>
    <div class="es-tabs"><button data-m="login">دخول</button><button data-m="signup">حساب جديد</button></div>
    <label>الإيميل</label><input type="email" id="es-email" autocomplete="email" dir="ltr">
    <label>الباسورد</label><input type="password" id="es-pass" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" dir="ltr">
    ${mode === 'signup' ? '<label>كود الدعوة (اختياري)</label><input id="es-ref" dir="ltr" maxlength="20" autocomplete="off" value="' + esc(savedRef()) + '">' : ''}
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
      const payload = { email, password };
      if (mode === 'signup') { const rf = card.querySelector('#es-ref'); if (rf && rf.value.trim()) payload.ref = rf.value.trim(); }
      const res = await api(mode === 'signup' ? '/api/signup' : '/api/login', payload);
      if (!res.ok) { err.textContent = res.error || 'حصل خطأ'; go.disabled = false; return; }
      localStorage.setItem(TOKEN_KEY, res.token);
      saveCache(res.me, res.email);
      if (mode === 'signup' && res.sent === false) sessionStorage.setItem('gl_note', res.sendError || 'مقدرناش نبعت الكود. اضغطي إعادة الإرسال');
      if (!localStorage.getItem('gl_legacy_owner')) localStorage.setItem('gl_legacy_owner', String(res.email || email).toLowerCase());
      // reload so the page opens this account's own local data
      location.reload();
      return;
      api('/api/me').then((r) => { if (r && r.ok && r.me.status !== 'unverified') setUnread(r.unread || 0); }).catch(() => {});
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
  if (pending) {
    inner = `<h2>طلبك اتبعت</h2><p class="es-ok">استني التأكيد. أول ما يتأكد البرنامج هيفتح لوحده.</p>${contacts ? '<p>للاستعجال تواصلي:</p><div class="es-box">' + contacts + '</div>' : ''}<button class="es-link" id="es-out">خروج</button>`;
  } else {
    inner = `<h2>${suspended ? 'الحساب موقوف' : me.subEnd ? 'الاشتراك خلص' : 'الفترة المجانية خلصت'}</h2>
      <p>${suspended ? 'الحساب موقوف دلوقتي. تقدري تبعتي رسالة من زرار الرسائل أو تشتركي من هنا وهيتفتح بعد التأكيد.' : 'للاستمرار في استخدام البرنامج محتاج دفع.'} ${esc(email)}</p>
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

let refAvail = null;
async function openInvite() {
  if (document.getElementById('es-inv')) return;
  const box = el('<div id="es-inv" style="position:fixed;inset:0;z-index:100001;background:rgba(30,20,60,.55);display:flex;align-items:center;justify-content:center;direction:rtl;font-family:Cairo,system-ui,sans-serif"><div style="background:#fff;border-radius:16px;padding:20px;width:92%;max-width:380px;line-height:1.8"><p>جاري التحميل...</p></div></div>');
  document.documentElement.appendChild(box);
  box.onclick = (e) => { if (e.target === box) box.remove(); };
  const inner = box.firstChild;
  try {
    const r = await api('/api/referral');
    if (!r.ok) { inner.innerHTML = '<p>' + esc(r.error || 'حصل خطأ') + '</p>'; return; }
    const link = location.origin + '/?ref=' + r.code;
    inner.innerHTML = '<h3 style="margin:0 0 8px">ادعي صحابك واكسبي وقت</h3><p style="margin:0 0 8px">كل صاحبة تسجل بالكود وتأكد إيميلها بتديكي ' + r.perInvite + ' ساعة زيادة (أقصى ' + r.maxInvites + ' دعوات، يعني ' + r.capHours + ' ساعات).</p><div style="background:#f7f4fd;border-radius:10px;padding:10px;text-align:center"><b dir="ltr" style="font-size:22px;letter-spacing:4px">' + esc(r.code) + '</b></div><p style="margin:8px 0">ساعات إضافية معاكي: <b>' + r.bonusHours + '</b> (دعوات ناجحة: ' + r.count + ')</p><button id="es-inv-c" style="width:100%;padding:10px;border:0;border-radius:10px;background:#7c5cbf;color:#fff;font:700 15px Cairo,system-ui,sans-serif">نسخ رابط الدعوة</button><div id="es-inv-m" style="text-align:center;color:#1b6e3a;min-height:20px;margin-top:6px"></div>';
    inner.querySelector('#es-inv-c').onclick = async () => {
      let ok = false;
      try { await navigator.clipboard.writeText(link); ok = true; } catch (e) { /* fall through */ }
      inner.querySelector('#es-inv-m').textContent = ok ? 'اتنسخ' : link;
    };
  } catch (e) { inner.innerHTML = '<p>مفيش اتصال بالإنترنت</p>'; }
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
  pillEl.innerHTML = '<span>' + label + '</span>' + (refAvail ? '<button id="es-pill-ref">🎁 دعوة</button>' : '') + '<button id="es-pill-out">خروج</button>';
  pillEl.querySelector('#es-pill-out').onclick = logout;
  const rb = pillEl.querySelector('#es-pill-ref');
  if (rb) rb.onclick = openInvite;
  if (refAvail === null) {
    refAvail = false;
    api('/api/referral').then((r) => { refAvail = !!(r && r.ok); if (refAvail && state) showPill(state.me, state.email); }).catch(() => { refAvail = null; });
  }
}
function hidePill() {
  if (pillEl) { pillEl.remove(); pillEl = null; }
}


// ---------- inbox (messages with the admin) ----------
let bellEl = null;
let unreadCount = 0;

function setUnread(n) {
  unreadCount = n || 0;
  if (!token() || (state && state.me.status === 'unverified')) { hideBell(); return; }
  if (!bellEl) {
    bellEl = document.createElement('button');
    bellEl.id = 'es-bell';
    bellEl.onclick = openInbox;
    document.documentElement.appendChild(bellEl);
  }
  bellEl.style.bottom = /editor/.test(location.pathname) ? '92px' : '10px';
  bellEl.innerHTML = '🔔 الرسائل' + (unreadCount ? '<b>' + unreadCount + '</b>' : '');
}
function hideBell() {
  if (bellEl) { bellEl.remove(); bellEl = null; }
}

async function openInbox() {
  if (document.getElementById('es-inbox')) return;
  const box = el(`<div id="es-inbox"><div class="es-ib">
    <div class="es-ib-h"><span>الرسائل</span><button id="es-ib-x" aria-label="إغلاق">×</button></div>
    <div class="es-ib-list" id="es-ib-list"><p>جاري التحميل...</p></div>
    <div class="es-ib-e" id="es-ib-e"></div>
    <div class="es-ib-f"><textarea id="es-ib-t" maxlength="1000" placeholder="اكتبي رسالة للإدارة"></textarea><button id="es-ib-s">إرسال</button></div>
  </div></div>`);
  document.documentElement.appendChild(box);
  const list = box.querySelector('#es-ib-list');
  const err = box.querySelector('#es-ib-e');
  const close = () => { box.remove(); };
  box.querySelector('#es-ib-x').onclick = close;
  box.onclick = (e) => { if (e.target === box) close(); };
  const draw = (messages) => {
    if (!messages.length) { list.innerHTML = '<p style="text-align:center;color:#777">مفيش رسائل لسه.</p>'; return; }
    list.innerHTML = messages.map((m) => `<div class="es-m ${m.kind}${m.unread ? ' new' : ''}">${esc(m.body)}<small>${m.kind === 'broadcast' ? 'من الإدارة (للجميع) - ' : m.kind === 'admin' ? 'من الإدارة - ' : ''}${new Date(m.at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' })}</small></div>`).join('');
    list.scrollTop = list.scrollHeight;
  };
  const load = async (markRead) => {
    try {
      const res = await api('/api/messages');
      if (!res.ok) { list.innerHTML = '<p>' + esc(res.error || 'حصل خطأ') + '</p>'; return; }
      draw(res.messages);
      if (markRead) { await api('/api/messages/read', {}); setUnread(0); }
    } catch (e) {
      list.innerHTML = '<p>مفيش اتصال بالإنترنت</p>';
    }
  };
  await load(true);
  const send = box.querySelector('#es-ib-s');
  send.onclick = async () => {
    const ta = box.querySelector('#es-ib-t');
    const text = ta.value.trim();
    if (!text) return;
    send.disabled = true;
    err.textContent = '';
    try {
      const res = await api('/api/messages', { body: text });
      if (!res.ok) err.textContent = res.error || 'حصل خطأ';
      else { ta.value = ''; await load(false); }
    } catch (e) {
      err.textContent = 'مفيش اتصال بالإنترنت';
    }
    send.disabled = false;
  };
}

function stopTimers() {
  if (tick) clearInterval(tick);
  if (recheck) clearInterval(recheck);
  tick = null;
  recheck = null;
}

async function fillContacts() {
  let box = document.getElementById('contact-box');
  const info = await loadPublic();
  if (!box) {
    if (!info.contacts.length) return;
    box = document.createElement('div');
    box.id = 'contact-box';
    box.className = 'es-cbar';
    document.body.appendChild(box);
  }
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
  } else if (me.status === 'unverified') {
    hidePill();
    showVerify(me, email);
    recheck = setInterval(refresh, 30000);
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
    if (res.me.status === 'unverified') {
      if (!state || state.me.status !== 'unverified') apply(res.me, res.email, false);
      return;
    }
    setUnread(res.unread || 0);
    if ((res.me.status === 'expired' || res.me.status === 'suspended') && res.pending) {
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

async function showCtlLink() {
  if (/editor|control/.test(location.pathname)) return;
  try {
    const info = await loadPublic();
    const old = document.getElementById('es-ctl');
    if (info.showControl === false) { if (old) old.remove(); return; }
    if (old) return;
    const a = document.createElement('a');
    a.id = 'es-ctl';
    a.href = '/control.html';
    a.textContent = 'لوحة التحكم';
    document.documentElement.appendChild(a);
  } catch (e) { /* skip */ }
}
showCtlLink();
showGate(el('<div class="es-card"><p>جاري التحقق...</p></div>'));
if (!token()) showAuth('login');
else refresh();
window.addEventListener('online', () => { if (token()) refresh(); });
