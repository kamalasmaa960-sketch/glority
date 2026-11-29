const TOKEN_KEY = 'es_admin_token';
const app = document.getElementById('app');
let data = null;
let tab = 'requests';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.style.display = 'block';
  setTimeout(() => { t.style.display = 'none'; }, 2500);
}
async function api(path, body) {
  const headers = { 'content-type': 'application/json' };
  const tk = localStorage.getItem(TOKEN_KEY);
  if (tk) headers.authorization = 'Bearer ' + tk;
  const res = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  let j = null;
  try { j = await res.json(); } catch (e) { j = { ok: false, error: 'مفيش اتصال' }; }
  if (res.status === 401 && tk && path !== '/api/admin/login') { localStorage.removeItem(TOKEN_KEY); start(); throw new Error('auth'); }
  return j;
}
function fdate(ms) {
  if (!ms) return '-';
  return new Date(ms).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
}

async function start() {
  const st = await api('/api/admin/state');
  if (st.code === 'nodb') {
    app.innerHTML = '<div class="card"><h1>قاعدة البيانات لسه متوصلتش</h1><p>اتبعي خطوات ملف UPDATE-README.</p></div>';
    return;
  }
  if (!st.ok) { app.innerHTML = '<div class="card"><p>مفيش اتصال بالسيرفر. جربي تاني.</p></div>'; return; }
  if (st.setup) return authForm(true);
  if (!localStorage.getItem(TOKEN_KEY)) return authForm(false);
  load();
}

function authForm(setup) {
  app.innerHTML = `<div class="card"><h1>${setup ? 'إعداد الكنترول لأول مرة' : 'دخول الكنترول'}</h1>
    ${setup ? '<p class="muted">اختاري اسم مستخدم وباسورد قوي (10 حروف على الأقل). اكتبيهم هنا بس، ومتبعتيهمش لحد.</p>' : ''}
    <label>اسم المستخدم</label><input id="u" autocomplete="username" dir="ltr">
    <label>الباسورد</label><input id="p" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}" dir="ltr">
    <div class="err" id="e"></div>
    <button id="go" style="width:100%;margin-top:10px">${setup ? 'حفظ ودخول' : 'دخول'}</button></div>`;
  const go = async () => {
    const res = await api(setup ? '/api/admin/setup' : '/api/admin/login', { username: document.getElementById('u').value, password: document.getElementById('p').value });
    if (!res.ok) { document.getElementById('e').textContent = res.error || 'حصل خطأ'; return; }
    localStorage.setItem(TOKEN_KEY, res.token);
    load();
  };
  document.getElementById('go').onclick = go;
  document.getElementById('p').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

async function load() {
  const res = await api('/api/admin/overview');
  if (!res.ok) return;
  data = res;
  render();
}

function render() {
  const tabs = [
    ['requests', 'الطلبات (' + data.requests.length + ')'],
    ['users', 'المستخدمين (' + data.users.length + ')'],
    ['plans', 'الباقات'],
    ['methods', 'طرق الدفع'],
    ['contacts', 'أرقام التواصل'],
    ['covers', 'الأغلفة'],
    ['account', 'حسابي'],
  ];
  app.innerHTML = `<div class="top"><h1>كنترول Glority</h1><button class="ghost sm" id="out">خروج</button></div>
    <div class="tabs">${tabs.map((t) => `<button data-t="${t[0]}" class="${t[0] === tab ? 'on' : ''}">${t[1]}</button>`).join('')}</div>
    <div id="body"></div>`;
  app.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => { tab = b.dataset.t; render(); }; });
  document.getElementById('out').onclick = async () => { await api('/api/admin/logout', {}); localStorage.removeItem(TOKEN_KEY); start(); };
  const body = document.getElementById('body');
  views[tab](body);
}

async function act(path, payload, okMsg) {
  const res = await api(path, payload || {});
  if (!res.ok) { toast(res.error || 'حصل خطأ'); return false; }
  toast(okMsg || 'تم');
  await load();
  return true;
}

const views = {
  requests(body) {
    if (!data.requests.length) { body.innerHTML = '<div class="card muted">مفيش طلبات معلقة.</div>'; return; }
    body.innerHTML = data.requests.map((r) => `<div class="card" data-id="${r.id}">
      <b>${esc(r.email)}</b> <span class="muted">${fdate(r.created_at)}</span>
      <div>الباقة: <b>${esc(r.plan_name)}</b> ${r.price ? '(' + esc(r.price) + ')' : ''}</div>
      <div>طريقة الدفع: ${esc(r.method) || '-'}</div>
      <div>الاسم: <b>${esc(r.payer)}</b></div><div>رقم التواصل: <b dir="ltr">${esc(r.contact)}</b></div>${r.reference ? '<div>رقم العملية / حول من: ' + esc(r.reference) + '</div>' : ''}
      <div class="row"><input type="number" min="1" class="days" value="${r.days}" title="عدد الأيام"><button class="green ok">موافقة</button><button class="red no">رفض</button></div></div>`).join('');
    body.querySelectorAll('.card').forEach((c) => {
      const id = c.dataset.id;
      c.querySelector('.ok').onclick = () => act('/api/admin/request/' + id + '/approve', { days: c.querySelector('.days').value }, 'تمت الموافقة');
      c.querySelector('.no').onclick = () => { if (confirm('رفض الطلب؟')) act('/api/admin/request/' + id + '/reject', {}, 'اترفض'); };
    });
  },
  users(body) {
    const names = { trial: 'تجربة', active: 'مشترك', expired: 'منتهي', suspended: 'موقوف' };
    body.innerHTML = (data.users.length ? '' : '<div class="card muted">مفيش مستخدمين لسه.</div>') + data.users.map((u) => `<div class="card" data-id="${u.id}">
      <b dir="ltr">${esc(u.email)}</b> <span class="badge ${u.status}">${names[u.status]}</span>
      <div class="muted">سجل: ${fdate(u.created_at)} | الاشتراك لحد: ${u.sub_end > data.now ? fdate(u.sub_end) : '-'}</div>
      <div class="row"><input type="number" min="1" class="days" placeholder="أيام" value="30"><button class="sm ext">زودي أيام</button>
      <button class="sm ghost sus">${u.suspended ? 'إلغاء الإيقاف' : 'إيقاف'}</button><button class="sm red del">حذف</button></div></div>`).join('');
    body.querySelectorAll('.card[data-id]').forEach((c) => {
      const id = c.dataset.id;
      const u = data.users.find((x) => String(x.id) === id);
      c.querySelector('.ext').onclick = () => act('/api/admin/user/' + id + '/extend', { days: c.querySelector('.days').value }, 'اتزودت الأيام');
      c.querySelector('.sus').onclick = () => act('/api/admin/user/' + id + '/' + (u.suspended ? 'unsuspend' : 'suspend'), {}, 'تم');
      c.querySelector('.del').onclick = () => { if (confirm('حذف المستخدم نهائيًا؟')) act('/api/admin/user/' + id + '/delete', {}, 'اتحذف'); };
    });
  },
  plans: crud('plans', 'باقة', [['name', 'اسم الباقة'], ['days', 'عدد الأيام', 'number'], ['price', 'السعر (نص، مثلًا 100 جنيه)']], (r) => esc(r.name) + ' - ' + r.days + ' يوم - ' + esc(r.price)),
  methods: crud('methods', 'طريقة دفع', [['name', 'الاسم (مثلًا فودافون كاش)'], ['number', 'الرقم أو الحساب'], ['note', 'ملاحظة للعميل']], (r) => esc(r.name) + ' - <span dir="ltr">' + esc(r.number) + '</span>'),
  contacts: crud('contacts', 'رقم تواصل', [['label', 'الاسم (مثلًا واتساب)'], ['number', 'الرقم']], (r) => esc(r.label) + ' - <span dir="ltr">' + esc(r.number) + '</span>'),
  covers: crud('covers', 'غلاف', [['title', 'اسم الغلاف'], ['url', 'رابط الصورة (https://...)']], (r) => '<img class="cv" src="' + esc(r.url) + '" alt=""> ' + esc(r.title)),
  account(body) {
    body.innerHTML = `<div class="card"><h2>تغيير الباسورد واسم المستخدم</h2>
      <label>الباسورد الحالي</label><input id="c" type="password" autocomplete="current-password" dir="ltr">
      <label>اسم المستخدم (سيبيه فاضي لو مش هتغيريه)</label><input id="n" autocomplete="username" dir="ltr">
      <label>الباسورد الجديد (10 حروف على الأقل)</label><input id="x" type="password" autocomplete="new-password" dir="ltr">
      <div class="err" id="e"></div><button id="save" style="margin-top:8px">حفظ</button></div>`;
    document.getElementById('save').onclick = async () => {
      const res = await api('/api/admin/password', { current: document.getElementById('c').value, username: document.getElementById('n').value, next: document.getElementById('x').value });
      if (!res.ok) { document.getElementById('e').textContent = res.error || 'حصل خطأ'; return; }
      toast('اتغير');
      document.getElementById('c').value = document.getElementById('x').value = '';
    };
  },
};

function crud(key, noun, fields, summary) {
  return (body) => {
    const form = (r) => fields.map((f) => `<label>${f[1]}</label><input data-f="${f[0]}" type="${f[2] || 'text'}" value="${esc(r ? r[f[0]] : '')}">`).join('')
      + `<label>الترتيب (رقم)</label><input data-f="sort" type="number" value="${r ? r.sort : 0}">`;
    const collect = (box) => {
      const out = {};
      box.querySelectorAll('[data-f]').forEach((i) => { out[i.dataset.f] = i.value; });
      return out;
    };
    body.innerHTML = `<div class="card"><h2>إضافة ${noun}</h2><div id="new">${form(null)}</div><button id="add" style="margin-top:8px">إضافة</button></div>`
      + data[key].map((r) => `<div class="card item ${r.active ? '' : 'off'}" data-id="${r.id}"><div><b>${summary(r)}</b></div>
        <details><summary class="muted">تعديل</summary>${form(r)}
        <div class="row"><button class="sm save">حفظ</button><button class="sm ghost tog">${r.active ? 'إخفاء' : 'إظهار'}</button><button class="sm red del">حذف</button></div></details></div>`).join('');
    document.getElementById('add').onclick = () => act('/api/admin/' + key, collect(document.getElementById('new')), 'اتضافت');
    body.querySelectorAll('.item').forEach((c) => {
      const id = c.dataset.id;
      const r = data[key].find((x) => String(x.id) === id);
      c.querySelector('.save').onclick = () => act('/api/admin/' + key + '/' + id, Object.assign(collect(c), { active: r.active }), 'اتحفظ');
      c.querySelector('.tog').onclick = () => act('/api/admin/' + key + '/' + id, Object.assign(collect(c), { active: r.active ? 0 : 1 }), 'تم');
      c.querySelector('.del').onclick = () => { if (confirm('حذف؟')) act('/api/admin/' + key + '/' + id + '/delete', Object.assign(collect(c), {}), 'اتحذف'); };
    });
  };
}

start();
