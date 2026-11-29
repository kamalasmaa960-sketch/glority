// worker.js — Glority control API (accounts, free trial, subscriptions, covers, AI text/images).
// Static files are served by the assets binding. Only /api/* runs this code.

const DAY = 86400000;
const TRIAL_MS = 12 * 3600000;

const enc = new TextEncoder();

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function unhex(s) {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}
async function sha256(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
async function hashPassword(password, saltHex) {
  const salt = saltHex ? unhex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return hex(salt) + ':' + hex(bits);
}
async function checkPassword(password, stored) {
  if (!stored || stored.indexOf(':') < 0) return false;
  const again = await hashPassword(password, stored.split(':')[0]);
  if (again.length !== stored.length) return false;
  let diff = 0;
  for (let i = 0; i < again.length; i++) diff |= again.charCodeAt(i) ^ stored.charCodeAt(i);
  return diff === 0;
}
function newToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
function fail(status, code, message) {
  return json({ ok: false, code, error: message }, status);
}

async function body(request) {
  try {
    const data = await request.json();
    return data && typeof data === 'object' ? data : {};
  } catch (e) {
    return {};
  }
}

function clean(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max || 200);
}

async function throttled(env, key) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT count, started FROM throttle WHERE k = ?').bind(key).first();
  if (!row) return false;
  if (now - row.started > 15 * 60000) return false;
  return row.count >= 8;
}
async function noteFailure(env, key) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT count, started FROM throttle WHERE k = ?').bind(key).first();
  if (!row || now - row.started > 15 * 60000) {
    await env.DB.prepare('INSERT OR REPLACE INTO throttle (k, count, started) VALUES (?, 1, ?)').bind(key, now).run();
  } else {
    await env.DB.prepare('UPDATE throttle SET count = count + 1 WHERE k = ?').bind(key).run();
  }
}
async function clearFailures(env, key) {
  await env.DB.prepare('DELETE FROM throttle WHERE k = ?').bind(key).run();
}

async function createSession(env, kind, refId) {
  const token = newToken();
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, kind, ref_id, expires) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), kind, refId, now + 30 * DAY).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now).run();
  return token;
}
async function sessionOf(env, request, kind) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const row = await env.DB.prepare('SELECT kind, ref_id, expires FROM sessions WHERE token_hash = ?')
    .bind(await sha256(token)).first();
  if (!row || row.kind !== kind || row.expires < Date.now()) return null;
  return { ref: row.ref_id, tokenHash: await sha256(token) };
}

function statusOf(user, now) {
  const trialEnd = user.created_at + TRIAL_MS;
  const subEnd = user.sub_end || 0;
  const accessUntil = Math.max(trialEnd, subEnd);
  let status = 'expired';
  if (user.suspended) status = 'suspended';
  else if (subEnd > now) status = 'active';
  else if (trialEnd > now) status = 'trial';
  return { status, trialEnd, subEnd, accessUntil: user.suspended ? 0 : accessUntil, now };
}

async function publicInfo(env) {
  const methods = await env.DB.prepare('SELECT id, name, number, note FROM payment_methods WHERE active = 1 ORDER BY sort, id').all();
  const contacts = await env.DB.prepare('SELECT id, label, number FROM contact_numbers WHERE active = 1 ORDER BY sort, id').all();
  const plans = await env.DB.prepare('SELECT id, name, days, price FROM plans WHERE active = 1 ORDER BY sort, days').all();
  return { methods: methods.results, contacts: contacts.results, plans: plans.results };
}

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 120;
}


// ---------- AI (Workers AI): text + images, only for signed-in users with active trial/subscription ----------

const AI_TEXT_MODELS = ['@cf/google/gemma-3-12b-it', '@cf/meta/llama-4-scout-17b-16e-instruct'];
const AI_TRANSLATE_MODEL = '@cf/meta/llama-3.2-3b-instruct';
const AI_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';
const AI_STYLE_SUFFIX = {
  photo: ', photorealistic, DSLR photo, natural lighting, high detail',
  cartoon: ', cute cartoon style, bold outlines, bright flat colors',
  digital: ', digital art, smooth shading, vivid colors, artstation style',
  logo: ', minimal flat vector logo, clean shapes, plain white background, no text',
};
const AI_QUALITY_SUFFIX = ', bright, well lit, soft lighting, vivid colors, highly detailed, sharp focus';
const AI_IMAGE_DAILY = 3; // الحد اليومي لكل مستخدم، بيتجدد الساعة 2 بالليل بتوقيت القاهرة
const AI_LAST = new Map(); // anti-spam: last AI call per user

function aiGap(userId, kind, ms) {
  const key = kind + ':' + userId;
  const now = Date.now();
  const last = AI_LAST.get(key) || 0;
  if (now - last < ms) return Math.max(1, Math.ceil((ms - (now - last)) / 1000));
  AI_LAST.set(key, now);
  if (AI_LAST.size > 3000) AI_LAST.clear();
  return 0;
}

function aiTextFrom(obj, depth) {
  if (obj == null || depth > 5) return '';
  if (typeof obj === 'string') return obj;
  if (Array.isArray(obj)) return obj.map((x) => aiTextFrom(x, depth + 1)).join('');
  if (typeof obj !== 'object') return '';
  if (Array.isArray(obj.choices) && obj.choices.length) {
    const ch = obj.choices[0] || {};
    const t = aiTextFrom(ch.message, depth + 1) || aiTextFrom(ch.text, depth + 1);
    if (t) return t;
  }
  const keys = ['content', 'response', 'response_text', 'text', 'output_text', 'result'];
  for (let i = 0; i < keys.length; i++) {
    if (obj[keys[i]] != null) {
      const t = aiTextFrom(obj[keys[i]], depth + 1);
      if (t) return t;
    }
  }
  return '';
}

function aiQuotaError(e) {
  return /3036|429|quota|neuron|allocation/i.test(String((e && (e.message || e)) || ''));
}
const AI_QUOTA_MSG = 'خلص الحد اليومي المجاني للذكاء الاصطناعي. بيرجع تلقائي الساعة 2 بالليل بتوقيت مصر. الباقي في Glority شغال عادي.';

function aiClean(v, max) {
  return String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max);
}

const AI_SYSTEM = {
  write: 'أنتِ مساعدة كتابة داخل برنامج تصميم كتب إلكترونية. اكتبي النص المطلوب مباشرة بنفس لغة الطلب (العربية افتراضيًا)، بأسلوب واضح وجاهز يتحط في صفحة كتاب. من غير مقدمات ولا شرح ولا ماركداون ولا رموز * أو #. ممكن فقرات قصيرة.',
  improve: 'أنتِ محررة لغوية داخل برنامج تصميم كتب. حسّني صياغة النص اللي هيتعطى لك: صححي الأخطاء وخلي الأسلوب أوضح وأجمل مع الحفاظ على نفس المعنى ونفس اللغة وكل التفاصيل. اكتبي النص المحسّن فقط من غير أي شرح أو ماركداون.',
  continue: 'أنتِ مساعدة كتابة داخل برنامج تصميم كتب. كمّلي النص اللي هيتعطى لك بنفس الأسلوب واللغة، فقرة أو اثنتين. اكتبي التكملة فقط من غير تكرار للنص الأصلي ومن غير شرح أو ماركداون.',
  summarize: 'لخصي النص اللي هيتعطى لك في نقاط قصيرة أو فقرة موجزة بنفس لغته، من غير شرح ومن غير ماركداون.',
  chat: 'أنتِ مساعدة ذكية ودودة داخل برنامج تصميم كتب إلكترونية اسمه Glority. جاوبي بالعربية المبسطة (أو بلغة السؤال) بإجابات مفيدة ومختصرة. ساعدي في أفكار الكتب والكتابة والتصميم. متستخدميش ماركداون ثقيل.',
};

async function aiRunText(env, messages, maxTokens) {
  let lastErr = null;
  for (let i = 0; i < AI_TEXT_MODELS.length; i++) {
    try {
      const out = await env.AI.run(AI_TEXT_MODELS[i], { messages, max_completion_tokens: maxTokens, temperature: 0.6 });
      const text = aiTextFrom(out, 0).trim();
      if (text) return text;
      lastErr = new Error('EMPTY');
    } catch (e) {
      lastErr = e;
      if (aiQuotaError(e)) throw e;
    }
  }
  throw lastErr || new Error('AI_FAIL');
}


// ---------- optional web search (Tavily) for the mini chat; TAVILY_API_KEY secret is optional ----------
const FRESH_WORDS = [
  'اليوم', 'النهاردة', 'دلوقتي', 'حالياً', 'حاليا', 'الحين', 'الآن', 'اخر', 'آخر', 'أحدث', 'احدث',
  'جديد', 'أسعار', 'اسعار', 'سعر', 'أخبار', 'اخبار', 'خبر', 'مباراة', 'نتيجة', 'طقس', 'الجو',
  'توقعات', 'امتى', 'متى', 'مين', 'من هو', 'من هي', 'كورس', 'دولار', 'جنيه',
  'today', 'now', 'current', 'latest', 'news', 'price', 'weather', 'score', 'release', 'who is'
];

function looksFresh(text) {
  const t = String(text || '').toLowerCase();
  for (let i = 0; i < FRESH_WORDS.length; i++) {
    if (t.includes(FRESH_WORDS[i])) return true;
  }
  if (/20(2[5-9]|3\d)/.test(t)) return true;
  return false;
}

async function webSearch(query, env) {
  const headers = { 'content-type': 'application/json' };
  if (env.TAVILY_API_KEY) headers['authorization'] = 'Bearer ' + env.TAVILY_API_KEY;
  else headers['x-tavily-access-mode'] = 'keyless';

  const isAr = /[\u0600-\u06FF]/.test(query);
  const payload = {
    query: query.slice(0, 400),
    search_depth: 'basic',
    max_results: 4,
    include_answer: false,
    topic: 'general'
  };
  if (isAr) { payload.country = 'egypt'; payload.language = 'ar'; }

  let data = null;
  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST', headers, body: JSON.stringify(payload)
    });
    if (!res.ok) return { sources: [], context: '' };
    data = await res.json();
  } catch (e) {
    return { sources: [], context: '' };
  }

  const results = (data && Array.isArray(data.results)) ? data.results.slice(0, 4) : [];
  if (!results.length) return { sources: [], context: '' };

  const sources = results.map(r => ({ title: (r.title || r.url || '').slice(0, 90), url: r.url || '' }));
  const today = new Intl.DateTimeFormat('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'full' }).format(new Date());
  let context = '=== نتايج بحث حديثة من الإنترنت (تاريخ النهاردة: ' + today + ') ===\n';
  results.forEach((r, i) => {
    context += '[' + (i + 1) + '] ' + (r.title || '') + '\n';
    context += 'الرابط: ' + (r.url || '') + '\n';
    context += 'المقتطف: ' + String(r.content || '').replace(/\s+/g, ' ').slice(0, 600) + '\n\n';
  });
  context += '=== نهاية النتايج ===\n';
  context += 'استخدم النتايج دي للمعلومات الحديثة، واكتب رقم المصدر بين قوسين زي [1] بعد المعلومة. لو النتايج مش مفيدة قول إنك مش لاقي معلومة حديثة.';
  return { sources, context: context.slice(0, 3500) };
}
async function handleAiText(env, request, user) {
  const wait = aiGap(user.id, 'text', 3000);
  if (wait) return fail(429, 'slow_down', 'استني ' + wait + ' ثانية وجرّبي تاني.');
  const data = await body(request);
  const mode = Object.prototype.hasOwnProperty.call(AI_SYSTEM, data.mode) ? data.mode : 'write';
  const prompt = aiClean(data.prompt, 1500);
  const text = aiClean(data.text, 4000);
  if (mode === 'chat' ? !prompt : (mode === 'write' ? !prompt : !text)) {
    return fail(400, 'empty', mode === 'write' || mode === 'chat' ? 'اكتبي الأول اللي عايزاه.' : 'اختاري نص أو اكتبيه الأول.');
  }
  const messages = [{ role: 'system', content: AI_SYSTEM[mode] }];
  let sources = [];
  if (mode === 'chat') {
    const hist = Array.isArray(data.history) ? data.history.slice(-8) : [];
    hist.forEach((m) => {
      if (m && (m.role === 'user' || m.role === 'assistant')) messages.push({ role: m.role, content: aiClean(m.content, 1500) });
    });
    if (looksFresh(prompt)) {
      try {
        const found = await webSearch(prompt, env);
        if (found.context) { messages[0].content += '\n\n' + found.context; sources = found.sources; }
      } catch (e) { /* search is optional */ }
    }
    messages.push({ role: 'user', content: prompt });
  } else if (mode === 'write') {
    messages.push({ role: 'user', content: prompt + (text ? '\n\nنص مرجعي من الكتاب:\n' + text : '') });
  } else {
    messages.push({ role: 'user', content: (prompt ? 'تعليمات إضافية: ' + prompt + '\n\n' : '') + 'النص:\n' + text });
  }
  try {
    const out = await aiRunText(env, messages, mode === 'chat' ? 700 : 900);
    return json({ ok: true, text: out, sources });
  } catch (e) {
    if (aiQuotaError(e)) return fail(503, 'quota', AI_QUOTA_MSG);
    return fail(502, 'ai', 'حصلت مشكلة مؤقتة في الذكاء الاصطناعي. جرّبي تاني بعد شوية.');
  }
}

async function aiTranslate(env, prompt) {
  const ask = 'Translate this text into English for an AI image generator. Keep EVERY detail exactly as written: same objects, same order, same colors, same numbers. Do not add anything and do not summarize or shorten. Output only the English text, one line.\n\n' + prompt;
  try {
    const res = await Promise.race([
      env.AI.run(AI_TRANSLATE_MODEL, { messages: [{ role: 'user', content: ask }], max_completion_tokens: 220, temperature: 0 }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT')), 5000)),
    ]);
    const en = aiTextFrom(res, 0).replace(/^["'`]+|["'`]+$/g, '').trim().split('\n')[0].trim();
    return en || prompt;
  } catch (e) {
    return prompt;
  }
}

async function aiImageBytes(out) {
  if (out && typeof out.getReader === 'function') return await new Response(out).arrayBuffer();
  if (out && typeof out.image === 'string') {
    const bin = atob(out.image);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }
  if (out instanceof ArrayBuffer) return out;
  if (ArrayBuffer.isView(out)) return out.buffer;
  throw new Error('EMPTY_IMAGE');
}


function aiDayKey() {
  // اليوم بيبدأ الساعة 2 بالليل بتوقيت القاهرة
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.now() - 2 * 3600000));
}
async function aiImagesUsed(env, userId) {
  const row = await env.DB.prepare('SELECT count FROM throttle WHERE k = ?').bind('aiimg:' + userId + ':' + aiDayKey()).first();
  return row ? row.count : 0;
}
async function aiImageCount(env, userId) {
  const key = 'aiimg:' + userId + ':' + aiDayKey();
  const row = await env.DB.prepare('SELECT count FROM throttle WHERE k = ?').bind(key).first();
  if (row) {
    await env.DB.prepare('UPDATE throttle SET count = count + 1 WHERE k = ?').bind(key).run();
  } else {
    await env.DB.prepare('INSERT OR REPLACE INTO throttle (k, count, started) VALUES (?, 1, ?)').bind(key, Date.now()).run();
    await env.DB.prepare("DELETE FROM throttle WHERE k LIKE 'aiimg:%' AND started < ?").bind(Date.now() - 3 * 86400000).run();
  }
}

async function handleAiImage(env, request, user) {
  const wait = aiGap(user.id, 'image', 10000);
  if (wait) return fail(429, 'slow_down', 'استني ' + wait + ' ثانية وجرّبي تاني.');
  const data = await body(request);
  const prompt = aiClean(data.prompt, 900);
  if (!prompt) return fail(400, 'empty', 'اكتبي وصف الصورة الأول.');
  const used = await aiImagesUsed(env, user.id);
  if (used >= AI_IMAGE_DAILY) {
    return fail(429, 'daily_limit', 'وصلتي للحد اليومي (' + AI_IMAGE_DAILY + ' صور). بيتجدد الساعة 2 بالليل بتوقيت مصر. الكتابة والشات والمحرر شغالين عادي.');
  }
  let steps = parseInt(data.steps, 10);
  if (!Number.isFinite(steps) || steps < 1) steps = 4;
  if (steps > 8) steps = 8;
  const styleSuffix = AI_STYLE_SUFFIX[typeof data.style === 'string' ? data.style : ''] || '';
  let en = prompt;
  if (/[\u0600-\u06FF]/.test(prompt)) en = await aiTranslate(env, prompt);
  const finalPrompt = (en + styleSuffix + (steps >= 4 ? AI_QUALITY_SUFFIX : '')).slice(0, 2048);
  let out;
  try {
    out = await env.AI.run(AI_IMAGE_MODEL, { prompt: finalPrompt, steps });
  } catch (e) {
    if (aiQuotaError(e)) return fail(503, 'quota', AI_QUOTA_MSG);
    if (/content|moderation|safety|nsfw|filtered/i.test(String((e && e.message) || e))) return fail(400, 'safety', 'الوصف ده مرفوض من فلتر الأمان. جرّبي وصف تاني.');
    return fail(502, 'ai', 'حصلت مشكلة مؤقتة في توليد الصورة. جرّبي تاني بعد شوية.');
  }
  let bytes;
  try { bytes = await aiImageBytes(out); } catch (e) { bytes = null; }
  if (!bytes || bytes.byteLength < 100) return fail(502, 'empty', 'الصورة رجعت فاضية من الموديل. جرّبي وصف تاني.');
  await aiImageCount(env, user.id);
  return new Response(bytes, { headers: { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-images-left': String(Math.max(0, AI_IMAGE_DAILY - used - 1)), 'access-control-expose-headers': 'x-images-left' } });
}

async function handleUser(env, request, path, ip) {
  const method = request.method;

  if (path === '/api/public' && method === 'GET') {
    return json(Object.assign({ ok: true }, await publicInfo(env)));
  }

  if (path === '/api/signup' && method === 'POST') {
    const data = await body(request);
    const email = clean(data.email, 120).toLowerCase();
    const password = String(data.password || '');
    if (!validEmail(email)) return fail(400, 'bad_email', 'الإيميل مش مظبوط');
    if (password.length < 6 || password.length > 100) return fail(400, 'bad_password', 'الباسورد لازم يكون 6 حروف على الأقل');
    const key = 'signup:' + ip;
    if (await throttled(env, key)) return fail(429, 'slow_down', 'محاولات كتير. جربي كمان شوية');
    const exists = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
    if (exists) return fail(409, 'exists', 'الإيميل ده مسجل قبل كده. سجلي دخول');
    await noteFailure(env, key);
    const now = Date.now();
    const hash = await hashPassword(password);
    const res = await env.DB.prepare('INSERT INTO users (email, pass, created_at, sub_end, suspended) VALUES (?, ?, ?, 0, 0)')
      .bind(email, hash, now).run();
    const id = res.meta.last_row_id;
    const token = await createSession(env, 'user', id);
    const user = { id, email, created_at: now, sub_end: 0, suspended: 0 };
    return json({ ok: true, token, email, me: statusOf(user, now) });
  }

  if (path === '/api/login' && method === 'POST') {
    const data = await body(request);
    const email = clean(data.email, 120).toLowerCase();
    const password = String(data.password || '');
    const key = 'login:' + email + ':' + ip;
    if (await throttled(env, key)) return fail(429, 'slow_down', 'محاولات كتير. جربي كمان 15 دقيقة');
    const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    if (!user || !(await checkPassword(password, user.pass))) {
      await noteFailure(env, key);
      return fail(401, 'bad_login', 'الإيميل أو الباسورد غلط');
    }
    await clearFailures(env, key);
    const token = await createSession(env, 'user', user.id);
    return json({ ok: true, token, email: user.email, me: statusOf(user, Date.now()) });
  }

  const session = await sessionOf(env, request, 'user');
  if (!session) return fail(401, 'auth', 'سجلي دخول الأول');
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(session.ref).first();
  if (!user) return fail(401, 'auth', 'سجلي دخول الأول');

  if (path === '/api/logout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(session.tokenHash).run();
    return json({ ok: true });
  }

  if (path === '/api/me' && method === 'GET') {
    const pending = await env.DB.prepare("SELECT id FROM requests WHERE user_id = ? AND status = 'pending'").bind(user.id).first();
    return json({ ok: true, email: user.email, pending: !!pending, me: statusOf(user, Date.now()) });
  }

  if (path === '/api/pay-request' && method === 'POST') {
    const data = await body(request);
    const planId = parseInt(data.plan_id, 10);
    const plan = await env.DB.prepare('SELECT id, name, days, price FROM plans WHERE id = ? AND active = 1').bind(planId).first();
    if (!plan) return fail(400, 'bad_plan', 'اختاري باقة');
    const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND status = 'pending'").bind(user.id).first();
    if (pending.n >= 3) return fail(429, 'too_many', 'عندك طلبات معلقة كتير. استني التأكيد');
    const methodName = clean(data.method, 80);
    const payer = clean(data.payer, 80);
    const contact = clean(data.contact, 120);
    const ref = clean(data.reference, 120);
    if (!payer) return fail(400, 'bad_payer', 'اكتبي اسمك');
    if (!contact) return fail(400, 'bad_contact', 'اكتبي رقم تواصل');
    await env.DB.prepare(
      "INSERT INTO requests (user_id, plan_id, plan_name, days, price, method, payer, contact, reference, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)"
    ).bind(user.id, plan.id, plan.name, plan.days, plan.price, methodName, payer, contact, ref, Date.now()).run();
    return json({ ok: true });
  }

  const st = statusOf(user, Date.now());
  if ((path === '/api/ai-text' || path === '/api/ai-image') && method === 'POST') {
    if (st.status !== 'trial' && st.status !== 'active') return fail(403, 'locked', 'الاشتراك منتهي');
    if (!env.AI) return fail(503, 'noai', 'الذكاء الاصطناعي لسه متوصلش بالموقع');
    return path === '/api/ai-text' ? handleAiText(env, request, user) : handleAiImage(env, request, user);
  }
  if (path === '/api/covers' && method === 'GET') {
    if (st.status !== 'trial' && st.status !== 'active') return fail(403, 'locked', 'الاشتراك منتهي');
    const rows = await env.DB.prepare('SELECT id, title FROM covers WHERE active = 1 ORDER BY sort, id').all();
    return json({ ok: true, covers: rows.results });
  }
  const coverImg = path.match(/^\/api\/cover-image\/(\d+)$/);
  if (coverImg && method === 'GET') {
    if (st.status !== 'trial' && st.status !== 'active') return fail(403, 'locked', 'الاشتراك منتهي');
    const row = await env.DB.prepare('SELECT url FROM covers WHERE id = ? AND active = 1').bind(parseInt(coverImg[1], 10)).first();
    if (!row) return fail(404, 'none', 'الغلاف مش موجود');
    let upstream;
    try {
      upstream = await fetch(row.url, { headers: { accept: 'image/*' }, redirect: 'follow' });
    } catch (e) {
      return fail(502, 'fetch', 'مقدرتش أحمّل صورة الغلاف');
    }
    const type = upstream.headers.get('content-type') || '';
    if (!upstream.ok || !type.startsWith('image/')) return fail(502, 'fetch', 'رابط الغلاف مش صورة');
    const buf = await upstream.arrayBuffer();
    if (buf.byteLength > 8 * 1024 * 1024) return fail(413, 'big', 'الصورة كبيرة');
    return new Response(buf, { headers: { 'content-type': type, 'cache-control': 'private, max-age=3600' } });
  }

  return fail(404, 'none', 'مش موجود');
}

async function handleAdmin(env, request, path, ip) {
  const method = request.method;

  if (path === '/api/admin/state' && method === 'GET') {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM admins').first();
    return json({ ok: true, setup: row.n === 0 });
  }

  if (path === '/api/admin/setup' && method === 'POST') {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM admins').first();
    if (row.n > 0) return fail(403, 'done', 'الكنترول متظبط قبل كده');
    const data = await body(request);
    const username = clean(data.username, 40).toLowerCase();
    const password = String(data.password || '');
    if (username.length < 3) return fail(400, 'bad_user', 'اسم المستخدم 3 حروف على الأقل');
    if (password.length < 10) return fail(400, 'bad_password', 'الباسورد لازم 10 حروف على الأقل');
    const res = await env.DB.prepare('INSERT INTO admins (username, pass) VALUES (?, ?)')
      .bind(username, await hashPassword(password)).run();
    const token = await createSession(env, 'admin', res.meta.last_row_id);
    return json({ ok: true, token });
  }

  if (path === '/api/admin/login' && method === 'POST') {
    const data = await body(request);
    const username = clean(data.username, 40).toLowerCase();
    const key = 'admin:' + ip;
    if (await throttled(env, key)) return fail(429, 'slow_down', 'محاولات كتير. جربي كمان 15 دقيقة');
    const admin = await env.DB.prepare('SELECT * FROM admins WHERE username = ?').bind(username).first();
    if (!admin || !(await checkPassword(String(data.password || ''), admin.pass))) {
      await noteFailure(env, key);
      return fail(401, 'bad_login', 'اسم المستخدم أو الباسورد غلط');
    }
    await clearFailures(env, key);
    return json({ ok: true, token: await createSession(env, 'admin', admin.id) });
  }

  const session = await sessionOf(env, request, 'admin');
  if (!session) return fail(401, 'auth', 'سجلي دخول الكنترول');
  const db = env.DB;

  if (path === '/api/admin/logout' && method === 'POST') {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(session.tokenHash).run();
    return json({ ok: true });
  }

  if (path === '/api/admin/password' && method === 'POST') {
    const data = await body(request);
    const admin = await db.prepare('SELECT * FROM admins WHERE id = ?').bind(session.ref).first();
    if (!admin || !(await checkPassword(String(data.current || ''), admin.pass))) return fail(401, 'bad_login', 'الباسورد الحالي غلط');
    const next = String(data.next || '');
    if (next.length < 10) return fail(400, 'bad_password', 'الباسورد الجديد 10 حروف على الأقل');
    const username = clean(data.username, 40).toLowerCase() || admin.username;
    if (username.length < 3) return fail(400, 'bad_user', 'اسم المستخدم 3 حروف على الأقل');
    await db.prepare('UPDATE admins SET username = ?, pass = ? WHERE id = ?').bind(username, await hashPassword(next), admin.id).run();
    await db.prepare("DELETE FROM sessions WHERE kind = 'admin' AND token_hash != ?").bind(session.tokenHash).run();
    return json({ ok: true });
  }

  if (path === '/api/admin/overview' && method === 'GET') {
    const now = Date.now();
    const requests = await db.prepare(
      "SELECT r.id, r.plan_name, r.days, r.price, r.method, r.payer, r.contact, r.reference, r.created_at, u.email FROM requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' ORDER BY r.id DESC LIMIT 100"
    ).all();
    const users = await db.prepare('SELECT id, email, created_at, sub_end, suspended FROM users ORDER BY id DESC LIMIT 300').all();
    const list = users.results.map((u) => Object.assign({}, u, { status: statusOf(u, now).status }));
    const methods = await db.prepare('SELECT * FROM payment_methods ORDER BY sort, id').all();
    const contacts = await db.prepare('SELECT * FROM contact_numbers ORDER BY sort, id').all();
    const plans = await db.prepare('SELECT * FROM plans ORDER BY sort, days').all();
    const covers = await db.prepare('SELECT * FROM covers ORDER BY sort, id').all();
    return json({ ok: true, now, requests: requests.results, users: list, methods: methods.results, contacts: contacts.results, plans: plans.results, covers: covers.results });
  }

  let m = path.match(/^\/api\/admin\/request\/(\d+)\/(approve|reject)$/);
  if (m && method === 'POST') {
    const id = parseInt(m[1], 10);
    const req = await db.prepare("SELECT * FROM requests WHERE id = ? AND status = 'pending'").bind(id).first();
    if (!req) return fail(404, 'none', 'الطلب مش موجود أو اتعامل معاه');
    const now = Date.now();
    if (m[2] === 'reject') {
      await db.prepare("UPDATE requests SET status = 'rejected', decided_at = ? WHERE id = ?").bind(now, id).run();
      return json({ ok: true });
    }
    const data = await body(request);
    let days = parseInt(data.days, 10);
    if (!(days > 0)) days = req.days;
    if (days > 3660) return fail(400, 'bad_days', 'المدة كبيرة');
    const user = await db.prepare('SELECT sub_end FROM users WHERE id = ?').bind(req.user_id).first();
    const base = Math.max(now, user ? user.sub_end : 0);
    await db.batch([
      db.prepare('UPDATE users SET sub_end = ? WHERE id = ?').bind(base + days * DAY, req.user_id),
      db.prepare("UPDATE requests SET status = 'approved', decided_at = ?, days = ? WHERE id = ?").bind(now, days, id),
    ]);
    return json({ ok: true });
  }

  m = path.match(/^\/api\/admin\/user\/(\d+)\/(extend|suspend|unsuspend|delete)$/);
  if (m && method === 'POST') {
    const id = parseInt(m[1], 10);
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    if (!user) return fail(404, 'none', 'المستخدم مش موجود');
    if (m[2] === 'extend') {
      const data = await body(request);
      const days = parseInt(data.days, 10);
      if (!(days > 0) || days > 3660) return fail(400, 'bad_days', 'اكتبي عدد أيام صحيح');
      const base = Math.max(Date.now(), user.sub_end || 0);
      await db.prepare('UPDATE users SET sub_end = ? WHERE id = ?').bind(base + days * DAY, id).run();
    } else if (m[2] === 'suspend' || m[2] === 'unsuspend') {
      await db.prepare('UPDATE users SET suspended = ? WHERE id = ?').bind(m[2] === 'suspend' ? 1 : 0, id).run();
      if (m[2] === 'suspend') await db.prepare("DELETE FROM sessions WHERE kind = 'user' AND ref_id = ?").bind(id).run();
    } else {
      await db.batch([
        db.prepare("DELETE FROM sessions WHERE kind = 'user' AND ref_id = ?").bind(id),
        db.prepare('DELETE FROM requests WHERE user_id = ?').bind(id),
        db.prepare('DELETE FROM users WHERE id = ?').bind(id),
      ]);
    }
    return json({ ok: true });
  }

  const tables = {
    methods: { table: 'payment_methods', fields: { name: 80, number: 120, note: 300 } },
    contacts: { table: 'contact_numbers', fields: { label: 80, number: 60 } },
    plans: { table: 'plans', fields: { name: 80, price: 40 }, ints: ['days'] },
    covers: { table: 'covers', fields: { title: 80, url: 800 } },
  };
  m = path.match(/^\/api\/admin\/(methods|contacts|plans|covers)(?:\/(\d+)(?:\/(delete))?)?$/);
  if (m && method === 'POST') {
    const def = tables[m[1]];
    const data = await body(request);
    const cols = [];
    const vals = [];
    for (const f of Object.keys(def.fields)) {
      cols.push(f);
      vals.push(clean(data[f], def.fields[f]));
    }
    for (const f of def.ints || []) {
      const n = parseInt(data[f], 10);
      if (!(n > 0) || n > 3660) return fail(400, 'bad_days', 'اكتبي عدد أيام صحيح');
      cols.push(f);
      vals.push(n);
    }
    cols.push('active');
    vals.push(data.active === 0 || data.active === false ? 0 : 1);
    cols.push('sort');
    vals.push(parseInt(data.sort, 10) || 0);
    if (m[1] === 'covers') {
      if (!/^https?:\/\//i.test(String(vals[1]))) return fail(400, 'bad_url', 'الرابط لازم يبدأ بـ https://');
    }
    if (m[1] === 'methods' && !vals[0]) return fail(400, 'bad_name', 'اكتبي اسم طريقة الدفع');
    if (m[1] === 'contacts' && !vals[1]) return fail(400, 'bad_number', 'اكتبي الرقم');
    if (m[1] === 'plans' && !vals[0]) return fail(400, 'bad_name', 'اكتبي اسم الباقة');
    if (m[2] && m[3] === 'delete') {
      await db.prepare('DELETE FROM ' + def.table + ' WHERE id = ?').bind(parseInt(m[2], 10)).run();
    } else if (m[2]) {
      const sets = cols.map((c) => c + ' = ?').join(', ');
      await db.prepare('UPDATE ' + def.table + ' SET ' + sets + ' WHERE id = ?').bind(...vals, parseInt(m[2], 10)).run();
    } else {
      const marks = cols.map(() => '?').join(', ');
      await db.prepare('INSERT INTO ' + def.table + ' (' + cols.join(', ') + ') VALUES (' + marks + ')').bind(...vals).run();
    }
    return json({ ok: true });
  }

  return fail(404, 'none', 'مش موجود');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (!env.DB) return fail(503, 'nodb', 'قاعدة بيانات الكنترول لسه متوصلتش');
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    try {
      if (path.startsWith('/api/admin/')) return await handleAdmin(env, request, path, ip);
      return await handleUser(env, request, path, ip);
    } catch (e) {
      return fail(500, 'server', 'حصل خطأ في السيرفر. جربي تاني');
    }
  },
};
