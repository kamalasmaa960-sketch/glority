// editor.js — the multi-page design editor (Fabric.js), autosave to IndexedDB,
// layers, history, zoom, export PNG/JPG/PDF. Plain ES module, no build step.
import {
  getProject, updateProject, getPages, savePage, addPage, deletePage,
  duplicatePage, movePage, refreshProjectSize,
} from './db.js';
import { t, toggleLang, getLang, applyLang } from './i18n.js';
import { pickPdfPages } from './pdf-import.js';
import { renderPageImage, parseRanges } from './pdfutil.js';
import { initAI } from './ai-tools.js';
import { renderEquationPng, equationDialog, tableDialog, tableDataDialog, chartDialog, makeExtraShape } from './insert-tools.js';

const $ = (sel) => document.querySelector(sel);
const PERSIST_PROPS = ['name', 'locked', '_adj', '_origSrc', '_latex', '_table', '_chart', 'link', '_icon'];
const MM = 96 / 25.4;

const projectId = new URLSearchParams(location.search).get('project');
let project = null;
let pages = [];
let currentPage = null;
let canvas = null;
let zoom = 1;
let tool = 'select';
let saving = false;
let saveTimer = null;
let history = [];
let historyIndex = -1;
let loadingState = false;
let erasing = false;
let naming = { counters: {} };

// ---------- small UI helpers ----------

let toastTimer = null;
function toast(message, isError) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('toast-error', Boolean(isError));
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function confirmDialog(title, text) {
  return new Promise((resolve) => {
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    $('#dialog-confirm').hidden = false;
    const ok = $('#confirm-ok');
    const cancel = $('#confirm-cancel');
    const done = (v) => { $('#dialog-confirm').hidden = true; ok.onclick = cancel.onclick = null; resolve(v); };
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
  });
}

function promptDialog(title, initial) {
  return new Promise((resolve) => {
    $('#prompt-title').textContent = title;
    const input = $('#prompt-input');
    input.value = initial || '';
    $('#dialog-prompt').hidden = false;
    setTimeout(() => input.focus(), 50);
    const ok = $('#prompt-ok');
    const cancel = $('#prompt-cancel');
    const done = (v) => { $('#dialog-prompt').hidden = true; ok.onclick = cancel.onclick = input.onkeydown = null; resolve(v); };
    ok.onclick = () => done(input.value.trim() || null);
    cancel.onclick = () => done(null);
    input.onkeydown = (e) => { if (e.key === 'Enter') done(input.value.trim() || null); };
  });
}

let openMenu = null;
function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }
document.addEventListener('click', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); });
function showMenu(anchorRect, items) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'menu-pop';
  items.forEach((item) => {
    const btn = document.createElement('button');
    btn.textContent = item.label;
    if (item.danger) btn.classList.add('menu-danger');
    btn.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); item.onClick(); });
    menu.appendChild(btn);
  });
  document.body.appendChild(menu);
  menu.style.top = Math.min(window.innerHeight - items.length * 48 - 20, anchorRect.bottom + 6) + 'px';
  menu.style.left = Math.max(8, Math.min(window.innerWidth - 208, anchorRect.left - 100)) + 'px';
  openMenu = menu;
}

// ---------- theme / language ----------

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('es-theme', theme);
}
applyTheme(localStorage.getItem('es-theme') || 'light');

// ---------- canvas setup ----------

function pagePx() {
  return { w: Math.round(project.widthMm * MM), h: Math.round(project.heightMm * MM) };
}

function applyZoom() {
  const { w, h } = pagePx();
  canvas.setZoom(zoom);
  canvas.setDimensions({ width: Math.round(w * zoom), height: Math.round(h * zoom) });
  canvas.requestRenderAll();
  $('#zoom-label').textContent = Math.round(zoom * 100) + '%';
}

function fitZoom() {
  const area = $('#canvas-area');
  const { w, h } = pagePx();
  zoom = Math.min((area.clientWidth - 60) / w, (area.clientHeight - 60) / h, 2);
  zoom = Math.max(0.15, zoom);
  applyZoom();
}

$('#btn-zoom-in').addEventListener('click', () => { zoom = Math.min(4, zoom * 1.2); applyZoom(); });
$('#btn-zoom-out').addEventListener('click', () => { zoom = Math.max(0.15, zoom / 1.2); applyZoom(); });

// ---------- naming / layers ----------

function baseName(obj) {
  if (obj.name) return obj.name;
  const kind = obj.type === 'i-text' || obj.type === 'textbox' ? 'objectText'
    : obj.type === 'path' ? 'objectDrawing'
    : obj.type === 'group' || obj.type === 'activeSelection' ? 'objectGroup'
    : obj.type === 'image' ? 'objectImage' : 'objectShape';
  naming.counters[kind] = (naming.counters[kind] || 0) + 1;
  obj.name = t(kind) + ' ' + naming.counters[kind];
  return obj.name;
}

// ---------- history ----------

function pushHistory() {
  if (loadingState || !currentPage) return;
  const json = JSON.stringify(canvas.toJSON(PERSIST_PROPS));
  if (history[historyIndex] === json) return;
  history = history.slice(0, historyIndex + 1);
  history.push(json);
  if (history.length > 50) history.shift();
  historyIndex = history.length - 1;
  scheduleSave();
}

function restoreHistory(json) {
  loadingState = true;
  canvas.loadFromJSON(json, () => {
    canvas.getObjects().forEach((o) => { if (o.locked) lockObject(o, true); });
    canvas.renderAll();
    loadingState = false;
    syncLayers();
    syncProps();
  });
}

function undo() {
  if (historyIndex <= 0) return;
  historyIndex -= 1;
  restoreHistory(history[historyIndex]);
}
function redo() {
  if (historyIndex >= history.length - 1) return;
  historyIndex += 1;
  restoreHistory(history[historyIndex]);
}
$('#btn-undo').addEventListener('click', undo);
$('#btn-redo').addEventListener('click', redo);
document.addEventListener('keydown', (e) => {
  const editing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  const inText = canvas && canvas.getActiveObject() && canvas.getActiveObject().isEditing;
  if (editing || inText) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  if ((e.key === 'Delete' || e.key === 'Backspace') && canvas.getActiveObject()) { e.preventDefault(); deleteActive(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') { copyActive(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') { pasteClipboard(); }
});

// ---------- save ----------

function setSaveState(state) {
  const el = $('#save-status');
  el.classList.toggle('error', state === 'error');
  el.textContent = state === 'saving' ? t('saving') : state === 'error' ? t('saveFailed') : t('saved');
}

function scheduleSave() {
  setSaveState('saving');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 800);
}

async function saveNow() {
  if (saving || !currentPage) return;
  saving = true;
  setSaveState('saving');
  try {
    const json = JSON.stringify(canvas.toJSON(PERSIST_PROPS));
    const thumb = canvas.toDataURL({ format: 'jpeg', quality: 0.45, multiplier: 0.12 / zoom });
    currentPage.json = json;
    currentPage.thumb = thumb;
    await savePage(currentPage);
    await updateProject(projectId, {});
    const size = await refreshProjectSize(projectId);
    project.sizeBytes = size;
    project.thumb = thumb;
    await updateProject(projectId, { thumb });
    setSaveState('saved');
  } catch (error) {
    setSaveState('error');
    toast(t('saveFailed'), true);
  } finally {
    saving = false;
  }
}

// ---------- page loading ----------

function setPageBackground(page) {
  return new Promise((resolve) => {
    if (!page.background) { canvas.setBackgroundImage(null, () => resolve()); return; }
    const { w, h } = pagePx();
    fabric.Image.fromURL(page.background, (img) => {
      canvas.setBackgroundImage(img, () => resolve(), {
        scaleX: w / img.width,
        scaleY: h / img.height,
      });
    }, { crossOrigin: 'anonymous' });
  });
}

async function loadPage(page) {
  clearTimeout(saveTimer);
  if (currentPage && currentPage.id !== page.id) await saveNow();
  currentPage = page;
  history = [];
  historyIndex = -1;
  loadingState = true;
  naming = { counters: {} };
  canvas.clear();
  canvas.backgroundColor = '#ffffff';
  await setPageBackground(page);
  const done = () => {
    canvas.getObjects().forEach((o) => { baseName(o); if (o.locked) lockObject(o, true); });
    canvas.renderAll();
    loadingState = false;
    pushHistory();
    syncLayers();
    syncProps();
    renderPagesBar();
  };
  if (page.json) {
    canvas.loadFromJSON(page.json, done);
  } else {
    done();
  }
}

// ---------- tools ----------

const DEFAULT_FONT = 'Cairo';

function setTool(next) {
  tool = next;
  document.querySelectorAll('.editor-toolbar .tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === next));
  canvas.isDrawingMode = next === 'draw';
  canvas.selection = next === 'select';
  canvas.skipTargetFind = next === 'eraser' || next === 'draw';
  if (next === 'draw') {
    canvas.freeDrawingBrush.color = drawState.color;
    canvas.freeDrawingBrush.width = drawState.size;
  }
  canvas.discardActiveObject();
  canvas.requestRenderAll();
  syncProps();
}

document.querySelectorAll('.editor-toolbar .tool').forEach((btn) => {
  btn.addEventListener('click', () => {
    const name = btn.dataset.tool;
    if (name === 'text') { togglePop('#pop-text', btn); return; }
    if (name === 'shapes') { togglePop('#pop-shapes', btn); return; }
    if (name === 'image') { $('#img-input').click(); return; }
    if (name === 'insert') { togglePop('#pop-insert', btn); return; }
    setTool(name);
  });
});

function togglePop(sel, anchorBtn) {
  const pop = $(sel);
  const wasHidden = pop.hidden;
  document.querySelectorAll('.tool-pop').forEach((p) => { p.hidden = true; });
  if (!wasHidden) return;
  pop.hidden = false;
  const rect = anchorBtn.getBoundingClientRect();
  const rtl = document.documentElement.dir === 'rtl';
  const popWidth = 160;
  pop.style.top = Math.min(window.innerHeight - 240, Math.max(8, rect.top - 8)) + 'px';
  pop.style.left = (rtl ? Math.max(8, rect.left - popWidth - 8) : Math.min(window.innerWidth - popWidth - 8, rect.right + 8)) + 'px';
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('.tool-pop-anchor')) document.querySelectorAll('.tool-pop').forEach((p) => { p.hidden = true; });
});

const drawState = { color: '#7c5cbf', size: 6 };

function addTextObject(kind) {
  const { w, h } = pagePx();
  const presets = {
    title: { fontSize: 44, fontWeight: 800, text: t('newTitle') },
    subtitle: { fontSize: 30, fontWeight: 700, text: t('newSubtitle') },
    paragraph: { fontSize: 18, fontWeight: 400, text: t('newParagraph') },
    textbox: { fontSize: 22, fontWeight: 400, text: t('newText') },
  };
  const preset = presets[kind] || presets.textbox;
  const obj = new fabric.Textbox(preset.text, {
    left: w * 0.12,
    top: h * 0.12,
    width: w * 0.6,
    fontFamily: DEFAULT_FONT,
    fontSize: preset.fontSize,
    fontWeight: preset.fontWeight,
    fill: '#241a38',
    textAlign: getLang() === 'ar' ? 'right' : 'left',
    direction: getLang() === 'ar' ? 'rtl' : 'ltr',
    lineHeight: 1.4,
    splitByGrapheme: true,
  });
  canvas.add(obj);
  canvas.setActiveObject(obj);
  setTool('select');
  canvas.setActiveObject(obj);
  obj.enterEditing();
  obj.selectAll();
  canvas.requestRenderAll();
}

$('#pop-text').querySelectorAll('button').forEach((btn) => {
  btn.addEventListener('click', () => { document.querySelectorAll('.tool-pop').forEach((p) => { p.hidden = true; }); addTextObject(btn.dataset.text); });
});

function starPoints(cx, cy, spikes, outerR, innerR) {
  const pts = [];
  let rot = -Math.PI / 2;
  const step = Math.PI / spikes;
  for (let i = 0; i < spikes; i++) {
    pts.push({ x: cx + Math.cos(rot) * outerR, y: cy + Math.sin(rot) * outerR });
    rot += step;
    pts.push({ x: cx + Math.cos(rot) * innerR, y: cy + Math.sin(rot) * innerR });
    rot += step;
  }
  return pts;
}

function addShape(kind) {
  const { w, h } = pagePx();
  const cx = w / 2;
  const cy = h / 2;
  const common = { fill: '#b79ae0', stroke: '#7c5cbf', strokeWidth: 0, originX: 'center', originY: 'center', left: cx, top: cy };
  let obj = null;
  const s = Math.min(w, h) * 0.3;
  if (kind === 'rect') obj = new fabric.Rect(Object.assign({}, common, { width: s * 1.5, height: s, rx: 10, ry: 10 }));
  else if (kind === 'square') obj = new fabric.Rect(Object.assign({}, common, { width: s, height: s }));
  else if (kind === 'circle') obj = new fabric.Circle(Object.assign({}, common, { radius: s / 2 }));
  else if (kind === 'ellipse') obj = new fabric.Ellipse(Object.assign({}, common, { rx: s * 0.75, ry: s / 2 }));
  else if (kind === 'triangle') obj = new fabric.Triangle(Object.assign({}, common, { width: s, height: s }));
  else if (kind === 'diamond') obj = new fabric.Polygon([{ x: 0, y: -s / 2 }, { x: s / 2, y: 0 }, { x: 0, y: s / 2 }, { x: -s / 2, y: 0 }], common);
  else if (kind === 'star') obj = new fabric.Polygon(starPoints(0, 0, 5, s / 2, s / 4.4), common);
  else if (kind === 'line') obj = new fabric.Line([-s / 2, 0, s / 2, 0], { left: cx, top: cy, originX: 'center', originY: 'center', stroke: '#7c5cbf', strokeWidth: 4, fill: '' });
  else if (kind === 'arrow') {
    const line = new fabric.Line([-s / 2, 0, s / 2 - 14, 0], { stroke: '#7c5cbf', strokeWidth: 4 });
    const head = new fabric.Triangle({ width: 22, height: 22, fill: '#7c5cbf', left: s / 2 - 14, top: 0, originX: 'center', originY: 'center', angle: 90 });
    obj = new fabric.Group([line, head], { left: cx, top: cy, originX: 'center', originY: 'center' });
  } else {
    obj = makeExtraShape(kind, s, common);
  }
  if (obj) {
    canvas.add(obj);
    canvas.setActiveObject(obj);
    setTool('select');
    canvas.setActiveObject(obj);
    canvas.requestRenderAll();
  }
}

$('#pop-shapes').querySelectorAll('button').forEach((btn) => {
  btn.addEventListener('click', () => { document.querySelectorAll('.tool-pop').forEach((p) => { p.hidden = true; }); addShape(btn.dataset.shape); });
});

// ---------- icons and links ----------

function normalizeLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return null;
  if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'mailto:' + v;
  if (/^\+?[\d\s-]{7,}$/.test(v)) return 'tel:' + v.replace(/[\s-]/g, '');
  if (/\./.test(v) && !/\s/.test(v)) return 'https://' + v;
  return null;
}

function whatsappLink(raw) {
  let d = String(raw || '').replace(/[^\d]/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0') && d.length === 11) d = '20' + d.slice(1);
  return 'https://wa.me/' + d;
}

async function editLink(obj, mode) {
  const title = mode === 'wa' ? t('waPrompt') : t('linkPrompt');
  const v = await promptDialog(title, mode === 'wa' ? '' : (obj.link || ''));
  if (v == null) return;
  const link = mode === 'wa' ? whatsappLink(v) : normalizeLink(v);
  if (!link) { toast(t('linkInvalid'), true); return; }
  obj.set('link', link);
  canvas.requestRenderAll();
  pushHistory();
  scheduleSave();
  syncProps();
}

function removeLink(obj) {
  obj.set('link', null);
  canvas.requestRenderAll();
  pushHistory();
  scheduleSave();
  syncProps();
}

function iconParts(obj) { return obj.getObjects ? obj.getObjects() : [obj]; }

function recolorIcon(obj, color) {
  iconParts(obj).forEach((p) => {
    if (obj._icon === 'brand') p.set('fill', color);
    else p.set('stroke', color);
  });
  obj.dirty = true;
  canvas.requestRenderAll();
}

function iconColorOf(obj) {
  const p = iconParts(obj)[0];
  return (obj._icon === 'brand' ? p.fill : p.stroke) || '#1f2937';
}

function insertIcon(kind, item, iconsMod) {
  const svg = iconsMod.iconSvg(kind, item);
  fabric.loadSVGFromString(svg, (objs, opts) => {
    const g = fabric.util.groupSVGElements(objs, opts);
    const { cx, cy } = centerPos();
    const sc = 140 / Math.max(g.width || 24, g.height || 24);
    g.set({ scaleX: sc, scaleY: sc, left: cx + (canvas.getObjects().length % 5) * 22, top: cy + (canvas.getObjects().length % 5) * 22, originX: 'center', originY: 'center', name: item[1] });
    g._icon = kind === 'brand' ? 'brand' : 'line';
    canvas.add(g);
    setTool('select');
    canvas.setActiveObject(g);
    canvas.requestRenderAll();
    scheduleSave();
  });
}

async function openIconDialog() {
  const mod = await import('./icons.js');
  const back = document.createElement('div');
  back.className = 'dialog-backdrop';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.style.cssText = 'max-width:560px;width:94vw;max-height:84vh;overflow:auto';
  const h = document.createElement('h2');
  h.textContent = t('icons');
  const tabs = document.createElement('div');
  tabs.style.cssText = 'display:flex;gap:8px;margin:8px 0';
  const note = document.createElement('p');
  note.className = 'dialog-sub';
  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(74px,1fr));gap:8px';
  const close = document.createElement('button');
  close.className = 'btn';
  close.textContent = t('close');
  close.style.marginTop = '10px';
  const show = (kind) => {
    grid.innerHTML = '';
    note.textContent = kind === 'brand' ? t('brandNote') : '';
    (kind === 'brand' ? mod.BRANDS : mod.GENERIC).forEach((item) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = item[1];
      b.dataset.icon = item[0];
      b.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 4px;border:1px solid #e3dcf5;border-radius:10px;background:#fff;cursor:pointer;font-size:11px;color:#1f2937';
      const prev = document.createElement('span');
      prev.style.cssText = 'width:34px;height:34px;display:block';
      prev.innerHTML = mod.iconSvg(kind, item).replace('width="240" height="240"', 'width="34" height="34"');
      const name = document.createElement('span');
      name.textContent = item[1];
      b.appendChild(prev);
      b.appendChild(name);
      b.addEventListener('click', () => { back.remove(); insertIcon(kind, item, mod); });
      grid.appendChild(b);
    });
    [...tabs.children].forEach((x) => { x.style.background = x.dataset.kind === kind ? '#7c5cbf' : '#fff'; x.style.color = x.dataset.kind === kind ? '#fff' : '#1f2937'; });
  };
  [['brand', t('brandIcons')], ['line', t('genericIcons')]].forEach(([kind, label]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.kind = kind;
    b.textContent = label;
    b.style.cssText = 'padding:8px 14px;border:1px solid #7c5cbf;border-radius:10px;cursor:pointer;font-weight:700';
    b.addEventListener('click', () => show(kind));
    tabs.appendChild(b);
  });
  close.addEventListener('click', () => back.remove());
  back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
  box.append(h, tabs, note, grid, close);
  back.appendChild(box);
  document.body.appendChild(back);
  show('brand');
}

// ---------- insert: equation, table, chart ----------

function centerPos() {
  const { w, h } = pagePx();
  return { cx: w / 2, cy: h / 2, w, h };
}

async function insertEquation(latex, target) {
  try {
    const { dataUrl, w, h } = await renderEquationPng(latex);
    const { cx, cy } = centerPos();
    fabric.Image.fromURL(dataUrl, (img) => {
      img.set({ left: (target && target.left) || cx, top: (target && target.top) || cy, originX: 'center', originY: 'center', scaleX: 1, scaleY: 1 });
      img._latex = latex;
      img._origSrc = dataUrl;
      if (target) {
        const idx = canvas.getObjects().indexOf(target);
        canvas.remove(target);
        canvas.add(img);
        if (idx >= 0) img.moveTo(idx);
      } else {
        canvas.add(img);
      }
      canvas.setActiveObject(img);
      setTool('select');
      canvas.setActiveObject(img);
      canvas.requestRenderAll();
      scheduleSave();
    }, { crossOrigin: 'anonymous' });
  } catch (error) {
    toast(t('equationError'), true);
  }
}

function placeGroup(group, target) {
  const { cx, cy } = centerPos();
  if (target) {
    group.set({ left: target.left, top: target.top, angle: target.angle || 0 });
    group.setCoords();
    const idx = canvas.getObjects().indexOf(target);
    canvas.remove(target);
    canvas.add(group);
    if (idx >= 0) group.moveTo(idx);
  } else {
    group.set({ left: cx - group.width / 2, top: cy - group.height / 2 });
    group.setCoords();
    canvas.add(group);
  }
  setTool('select');
  canvas.setActiveObject(group);
  canvas.requestRenderAll();
  pushHistory();
  scheduleSave();
}

function buildTable(data) {
  const rows = data.length;
  const cols = data[0].length;
  const { w } = centerPos();
  const tableW = Math.min(w * 0.8, cols * 150);
  const cellW = tableW / cols;
  const cellH = Math.max(44, Math.min(cellW * 0.45, 60));
  const made = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      made.push(new fabric.Rect({
        left: (cols - 1 - c) * cellW, top: r * cellH, width: cellW, height: cellH,
        fill: r === 0 ? '#efe7fb' : '#ffffff', stroke: '#b79ae0', strokeWidth: 1,
      }));
      made.push(new fabric.Textbox(String(data[r][c] || ''), {
        left: (cols - 1 - c) * cellW + 6, top: r * cellH + cellH / 2 - 12,
        width: cellW - 12, fontSize: 20, fontFamily: DEFAULT_FONT, fill: '#241a38', textAlign: 'center',
        fontWeight: r === 0 ? '700' : '400',
      }));
    }
  }
  const group = new fabric.Group(made, { subTargetCheck: false });
  group._table = data.map((row) => row.slice());
  return group;
}

function insertTable(rows, cols, target) {
  const data = Array.from({ length: rows }, () => new Array(cols).fill(''));
  placeGroup(buildTable(data), target);
}

function editTable(obj) {
  tableDataDialog(obj._table, (data) => {
    const g = buildTable(data);
    // keep the user's chosen width and cell height
    g.set({ scaleX: obj.getScaledWidth() / g.width, scaleY: obj.scaleY || 1 });
    placeGroup(g, obj);
  });
}

const CHART_COLORS = ['#7c5cbf', '#b79ae0', '#5f3fa3', '#d43d5a', '#2f9d74', '#e0a23f', '#4f8fd4', '#8a6bd6'];

function buildChart(type, labels, values) {
  const { w } = centerPos();
  const cx = 0;
  const cy = 0;
  const chartW = w * 0.72;
  const chartH = chartW * 0.62;
  const x0 = cx - chartW / 2;
  const y0 = cy + chartH / 2;
  const made = [];
  const max = Math.max(...values, 1);
  if (type === 'bar' || type === 'line') {
    made.push(new fabric.Line([x0, y0, x0 + chartW, y0], { stroke: '#7c5cbf', strokeWidth: 2 }));
    made.push(new fabric.Line([x0, y0, x0, y0 - chartH], { stroke: '#7c5cbf', strokeWidth: 2 }));
    const slot = chartW / values.length;
    values.forEach((v, i) => {
      const bh = (v / max) * (chartH - 20);
      if (type === 'bar') {
        made.push(new fabric.Rect({
          left: x0 + i * slot + slot * 0.15, top: y0 - bh, width: slot * 0.7, height: bh,
          fill: CHART_COLORS[i % CHART_COLORS.length],
        }));
      } else {
        made.push(new fabric.Circle({ left: x0 + i * slot + slot / 2 - 5, top: y0 - bh - 5, radius: 5, fill: CHART_COLORS[i % CHART_COLORS.length] }));
        if (i > 0) {
          const prevH = (values[i - 1] / max) * (chartH - 20);
          made.push(new fabric.Line([x0 + (i - 1) * slot + slot / 2, y0 - prevH, x0 + i * slot + slot / 2, y0 - bh], { stroke: '#7c5cbf', strokeWidth: 3 }));
        }
      }
      made.push(new fabric.Textbox(labels[i], { left: x0 + i * slot, top: y0 + 8, width: slot, fontSize: 16, fontFamily: DEFAULT_FONT, fill: '#241a38', textAlign: 'center' }));
    });
  } else if (type === 'pie') {
    const total = values.reduce((a, b) => a + b, 0);
    const r = chartH / 2;
    const pcx = cx - chartW / 4;
    let angle = -90;
    values.forEach((v, i) => {
      const sweep = (v / total) * 360;
      const a1 = (angle * Math.PI) / 180;
      const a2 = ((angle + sweep) * Math.PI) / 180;
      const x1 = pcx + r * Math.cos(a1);
      const y1 = cy + r * Math.sin(a1);
      const x2 = pcx + r * Math.cos(a2);
      const y2 = cy + r * Math.sin(a2);
      const large = sweep > 180 ? 1 : 0;
      made.push(new fabric.Path(`M ${pcx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`, { fill: CHART_COLORS[i % CHART_COLORS.length] }));
      made.push(new fabric.Rect({ left: cx + chartW / 4 + 10, top: cy - chartH / 2 + i * 30, width: 16, height: 16, fill: CHART_COLORS[i % CHART_COLORS.length] }));
      made.push(new fabric.Textbox(labels[i], { left: cx + chartW / 4 + 34, top: cy - chartH / 2 + i * 30 - 4, width: chartW / 4 - 40, fontSize: 16, fontFamily: DEFAULT_FONT, fill: '#241a38' }));
      angle += sweep;
    });
  }
  const group = new fabric.Group(made, { subTargetCheck: false });
  group._chart = { type, labels: labels.slice(), values: values.slice() };
  return group;
}

function insertChart(type, labels, values, target) {
  const g = buildChart(type, labels, values);
  if (target) g.set({ scaleX: target.scaleX || 1, scaleY: target.scaleY || 1 });
  placeGroup(g, target);
}

function editChart(obj) {
  chartDialog((type, labels, values) => insertChart(type, labels, values, obj), (msg) => toast(msg, true), obj._chart);
}

$('#pop-insert').querySelectorAll('button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tool-pop').forEach((p) => { p.hidden = true; });
    const kind = btn.dataset.insert;
    if (kind === 'equation') equationDialog((latex) => insertEquation(latex));
    if (kind === 'table') tableDialog(insertTable);
    if (kind === 'chart') chartDialog(insertChart, (msg) => toast(msg, true));
    if (kind === 'icons') openIconDialog();
  });
});

// ---------- eraser: removes objects under the stroke ----------

function eraseAt(pointer) {
  const r = Math.max(12, drawState.size * 1.6);
  const targets = canvas.getObjects().filter((obj) => {
    if (obj.locked || obj.visible === false) return false;
    const rect = obj.getBoundingRect(true, true);
    const nx = Math.max(rect.left, Math.min(pointer.x, rect.left + rect.width));
    const ny = Math.max(rect.top, Math.min(pointer.y, rect.top + rect.height));
    const dx = pointer.x - nx;
    const dy = pointer.y - ny;
    return dx * dx + dy * dy <= r * r;
  });
  if (targets.length) {
    targets.forEach((obj) => canvas.remove(obj));
    canvas.requestRenderAll();
  }
}

// ---------- image studio: add, adjust, masks, crop ----------

$('#img-input').addEventListener('change', async () => {
  const file = $('#img-input').files && $('#img-input').files[0];
  $('#img-input').value = '';
  if (!file) return;
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  fabric.Image.fromURL(dataUrl, (img) => {
    const { w, h } = pagePx();
    const maxW = w * 0.6;
    const maxH = h * 0.6;
    const scale = Math.min(maxW / img.width, maxH / img.height, 1);
    img.set({ left: (w - img.width * scale) / 2, top: (h - img.height * scale) / 2, scaleX: scale, scaleY: scale });
    img._origSrc = dataUrl;
    canvas.add(img);
    canvas.setActiveObject(img);
    setTool('select');
    canvas.setActiveObject(img);
    canvas.requestRenderAll();
    toast(t('imageAdded'));
  }, { crossOrigin: 'anonymous' });
});

function imageAdj(obj) {
  if (!obj._adj) obj._adj = { b: 0, c: 0, s: 0 };
  return obj._adj;
}

function applyImageFilters(obj) {
  const adj = imageAdj(obj);
  const F = fabric.Image.filters;
  obj.filters = [];
  if (adj.b) obj.filters.push(new F.Brightness({ brightness: adj.b / 100 }));
  if (adj.c) obj.filters.push(new F.Contrast({ contrast: adj.c / 100 }));
  if (adj.s) obj.filters.push(new F.Saturation({ saturation: adj.s / 100 }));
  obj.applyFilters();
  canvas.requestRenderAll();
}

function applyMask(obj, kind) {
  if (kind === 'none') { obj.clipPath = null; canvas.requestRenderAll(); pushHistory(); return; }
  const r = obj.getBoundingRect(true, true);
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const w = r.width;
  const h = r.height;
  let clip = null;
  if (kind === 'circle') {
    clip = new fabric.Circle({ radius: Math.min(w, h) / 2, left: cx, top: cy, originX: 'center', originY: 'center' });
  } else if (kind === 'round') {
    clip = new fabric.Rect({ width: w, height: h, rx: Math.min(w, h) * 0.12, ry: Math.min(w, h) * 0.12, left: cx, top: cy, originX: 'center', originY: 'center' });
  } else if (kind === 'star' || kind === 'heart') {
    const pts = kind === 'star' ? maskStarPoints(10, Math.min(w, h) / 2, Math.min(w, h) / 4.4) : heartPoints(Math.min(w, h) / 2);
    clip = new fabric.Polygon(pts, { left: cx, top: cy, originX: 'center', originY: 'center' });
  }
  if (!clip) return;
  clip.absolutePositioned = true;
  obj.clipPath = clip;
  canvas.requestRenderAll();
  pushHistory();
}

function maskStarPoints(spikes, outerR, innerR) {
  const pts = [];
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (Math.PI * i) / spikes - Math.PI / 2;
    pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
  }
  return pts;
}

function heartPoints(size) {
  const pts = [];
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 24) {
    const x = 16 * Math.pow(Math.sin(a), 3);
    const y = -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a));
    pts.push({ x: (x / 16) * size, y: (y / 16) * size });
  }
  return pts;
}

// rectangle crop with an on-canvas frame
let cropState = null; // { obj, box }

function makeCropShape(kind, r) {
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const m = Math.min(r.width, r.height);
  const base = {
    fill: 'rgba(124,92,191,0.12)', stroke: '#7c5cbf', strokeWidth: 2, strokeDashArray: [7, 5],
    cornerColor: '#7c5cbf', cornerStyle: 'circle', cornerSize: 20, touchCornerSize: 44, transparentCorners: false,
    borderColor: '#7c5cbf', lockRotation: true, name: '__crop', excludeFromExport: true,
  };
  let shape;
  if (kind === 'circle') {
    shape = new fabric.Ellipse(Object.assign({ rx: m / 2, ry: m / 2, left: cx, top: cy, originX: 'center', originY: 'center' }, base));
  } else if (kind === 'round') {
    shape = new fabric.Rect(Object.assign({ width: r.width, height: r.height, rx: m * 0.12, ry: m * 0.12, left: r.left, top: r.top }, base));
  } else if (kind === 'star' || kind === 'heart') {
    const pts = kind === 'star' ? maskStarPoints(10, m / 2, m / 4.4) : heartPoints(m / 2);
    shape = new fabric.Polygon(pts, Object.assign({ left: cx, top: cy, originX: 'center', originY: 'center', objectCaching: false }, base));
  } else {
    shape = new fabric.Rect(Object.assign({ width: r.width, height: r.height, left: r.left, top: r.top }, base));
  }
  shape.setControlsVisibility({ mtr: false });
  return shape;
}

function startCrop(obj, kind) {
  if (cropState) cancelCrop();
  if (obj.angle) { obj.set('angle', 0); obj.setCoords(); }
  if (!obj._origSrc) obj._origSrc = obj.getSrc();
  obj.clipPath = null;
  const r = obj.getBoundingRect(true, true);
  const box = makeCropShape(kind || 'rect', r);
  cropState = { obj, box };
  obj.set({ selectable: false, evented: false });
  canvas.add(box);
  canvas.setActiveObject(box);
  canvas.requestRenderAll();
  syncProps();
}

function endCrop() {
  if (!cropState) return;
  const { obj, box } = cropState;
  canvas.remove(box);
  obj.set({ selectable: true, evented: true });
  cropState = null;
  canvas.setActiveObject(obj);
  canvas.requestRenderAll();
  syncProps();
}

function cancelCrop() { endCrop(); }

function confirmCrop() {
  if (!cropState) return;
  const { obj, box } = cropState;
  try {
    const br = box.getBoundingRect(true, true);
    const or = obj.getBoundingRect(true, true);
    const ix = Math.max(br.left, or.left);
    const iy = Math.max(br.top, or.top);
    const iw = Math.min(br.left + br.width, or.left + or.width) - ix;
    const ih = Math.min(br.top + br.height, or.top + or.height) - iy;
    if (iw < 4 || ih < 4) { toast(t('cropOutside'), true); return; }
    const sx = Math.abs(obj.scaleX) || 1;
    const sy = Math.abs(obj.scaleY) || 1;
    // position inside the image in its own pixels (mirror when the image is flipped)
    let nx = (ix - or.left) / sx;
    let ny = (iy - or.top) / sy;
    const nw = iw / sx;
    const nh = ih / sy;
    const mirX = Boolean(obj.flipX) !== (obj.scaleX < 0);
    const mirY = Boolean(obj.flipY) !== (obj.scaleY < 0);
    if (mirX) nx = obj.width - nx - nw;
    if (mirY) ny = obj.height - ny - nh;
    const el = obj._originalElement || obj._element;
    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.round(nw));
    off.height = Math.max(1, Math.round(nh));
    const ctx = off.getContext('2d');
    ctx.drawImage(el, nx, ny, nw, nh, 0, 0, off.width, off.height);
    const finish = (maskCanvas) => {
    if (maskCanvas) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(maskCanvas, 0, 0, off.width, off.height);
      ctx.globalCompositeOperation = 'source-over';
    }
    const newSrc = off.toDataURL('image/png');
    fabric.Image.fromURL(newSrc, (img) => {
      obj.setElement(img.getElement());
      obj.set({ left: ix, top: iy, width: off.width, height: off.height, cropX: 0, cropY: 0, scaleX: sx, scaleY: sy, flipX: mirX, flipY: mirY, clipPath: null });
      obj.dirty = true;
      obj.setCoords();
      endCrop();
      pushHistory();
      scheduleSave();
      toast(t('cropDone'));
    });
    };
    if (box.type === 'rect' && !box.rx) finish(null);
    else {
      box.clone((c) => {
        c.set({ left: c.left - ix, top: c.top - iy, fill: '#000', stroke: '#000', strokeDashArray: null, opacity: 1 });
        const sc = new fabric.StaticCanvas(null, { width: Math.max(1, Math.round(iw)), height: Math.max(1, Math.round(ih)) });
        sc.add(c);
        sc.renderAll();
        finish(sc.getElement());
      });
    }
  } catch (error) {
    console.error(error);
    toast(t('cropFailed'), true);
  }
}

function syncCropBar() {
  const bar = $('#crop-bar');
  if (!bar) return;
  const active = Boolean(cropState || freeCropTarget);
  bar.hidden = !active;
  if (!active) return;
  $('#crop-bar-hint').textContent = cropState ? t('cropHint') : t('cropFreeHint');
  const ok = $('#crop-ok');
  ok.textContent = t('confirmCrop');
  ok.hidden = !cropState;
  $('#crop-cancel').textContent = t('cancelCrop');
  $('#editor-panel').classList.remove('open');
}

$('#crop-ok').addEventListener('click', confirmCrop);
$('#crop-cancel').addEventListener('click', () => {
  if (cropState) cancelCrop();
  else if (freeCropTarget) {
    const obj = freeCropTarget;
    freeCropTarget = null;
    canvas.isDrawingMode = false;
    obj.set({ selectable: true, evented: true });
    canvas.setActiveObject(obj);
    syncProps();
  }
});

// free crop: draw a closed shape over the image, it becomes the mask
let freeCropTarget = null;

function startFreeCrop(obj) {
  freeCropTarget = obj;
  obj.set({ selectable: false, evented: false });
  canvas.discardActiveObject();
  canvas.isDrawingMode = true;
  canvas.freeDrawingBrush.color = 'rgba(124,92,191,0.6)';
  canvas.freeDrawingBrush.width = 2;
  toast(t('cropFreeHint'));
  syncProps();
}

function finishFreeCrop(path) {
  const obj = freeCropTarget;
  freeCropTarget = null;
  canvas.isDrawingMode = false;
  canvas.freeDrawingBrush.color = drawState.color;
  canvas.freeDrawingBrush.width = drawState.size;
  if (obj) {
    if (!obj._origSrc) obj._origSrc = obj.getSrc();
    obj.set({ selectable: true, evented: true });
    cropState = { obj, box: path };
    confirmCrop();
    if (cropState) cancelCrop();
    return;
  }
  syncProps();
}


function restoreOriginal(obj) {
  if (!obj._origSrc) return;
  fabric.Image.fromURL(obj._origSrc, (img) => {
    obj.setElement(img._element || img.getElement());
    obj._adj = { b: 0, c: 0, s: 0 };
    obj.filters = [];
    obj.clipPath = null;
    const { w, h } = pagePx();
    const scale = Math.min((w * 0.6) / img.width, (h * 0.6) / img.height, 1);
    obj.set({ scaleX: scale, scaleY: scale });
    obj.setCoords();
    canvas.requestRenderAll();
    pushHistory();
    scheduleSave();
    syncProps();
  }, { crossOrigin: 'anonymous' });
}

function imagePropsPanel(panel, obj) {
  panel.appendChild(propRow(t('adjustments'), (() => {
    const wrap = document.createElement('div');
    wrap.className = 'adj-sliders';
    const adj = imageAdj(obj);
    [['brightness', 'b'], ['contrast', 'c'], ['saturation', 's']].forEach(([key, field]) => {
      const row = document.createElement('label');
      row.className = 'adj-row';
      const name = document.createElement('span');
      name.textContent = t(key);
      const input = document.createElement('input');
      input.type = 'range';
      input.min = -100;
      input.max = 100;
      input.value = adj[field];
      input.dataset.adj = field;
      input.addEventListener('input', () => { adj[field] = Number(input.value); applyImageFilters(obj); });
      input.addEventListener('change', () => { pushHistory(); scheduleSave(); });
      row.appendChild(name);
      row.appendChild(input);
      wrap.appendChild(row);
    });
    return wrap;
  })()));

  panel.appendChild(propRow(t('masks'), (() => {
    const wrap = document.createElement('div');
    wrap.className = 'prop-btns mask-btns';
    [['maskCircle', 'circle'], ['maskRound', 'round'], ['maskStar', 'star'], ['maskHeart', 'heart'], ['removeMask', 'none']].forEach(([key, kind]) => {
      wrap.appendChild(miniBtn(t(key), () => (kind === 'none' ? applyMask(obj, 'none') : startCrop(obj, kind)), false, t(key)));
    });
    return wrap;
  })()));

  panel.appendChild(propRow(t('imageTools'), (() => {
    const wrap = document.createElement('div');
    wrap.className = 'prop-btns';
    wrap.appendChild(miniBtn(t('cropRect'), () => startCrop(obj, 'rect')));
    wrap.appendChild(miniBtn(t('cropFree'), () => startFreeCrop(obj)));
    if (obj._latex) wrap.appendChild(miniBtn(t('editEquation'), () => equationDialog((latex) => insertEquation(latex, obj), obj._latex)));
    wrap.appendChild(miniBtn(t('flipH'), () => { obj.set('scaleX', -(obj.scaleX || 1)); obj.setCoords(); canvas.requestRenderAll(); pushHistory(); scheduleSave(); }));
    if (obj._origSrc) wrap.appendChild(miniBtn(t('restoreOriginal'), () => restoreOriginal(obj)));
    return wrap;
  })()));
}

// ---------- selection / object ops ----------

function lockObject(obj, locked) {
  obj.locked = locked;
  obj.set({ selectable: !locked, evented: !locked, lockMovementX: locked, lockMovementY: locked, hasControls: !locked });
}

function deleteActive() {
  const active = canvas.getActiveObjects();
  if (!active.length) return;
  active.forEach((o) => canvas.remove(o));
  canvas.discardActiveObject();
  canvas.requestRenderAll();
}

let clipboard = null;
function cloneObj(obj) {
  return new Promise((resolve, reject) => {
    try {
      obj.clone((cloned) => resolve(cloned), PERSIST_PROPS);
    } catch (error) { reject(error); }
  });
}
async function copyActive() {
  const obj = canvas.getActiveObject();
  if (!obj) return;
  clipboard = await cloneObj(obj);
}
async function pasteClipboard() {
  if (!clipboard) return;
  const cloned = await cloneObj(clipboard);
  cloned.set({ left: (cloned.left || 0) + 24, top: (cloned.top || 0) + 24, evented: true });
  if (cloned.type === 'activeSelection') {
    cloned.canvas = canvas;
    cloned.forEachObject((o) => canvas.add(o));
  } else {
    canvas.add(cloned);
  }
  canvas.setActiveObject(cloned);
  canvas.requestRenderAll();
}

function groupActive() {
  const sel = canvas.getActiveObject();
  if (!sel || sel.type !== 'activeSelection') return;
  sel.toGroup();
  canvas.requestRenderAll();
  pushHistory();
  syncLayers();
}
function ungroupActive() {
  const group = canvas.getActiveObject();
  if (!group || group.type !== 'group') return;
  group.toActiveSelection();
  canvas.requestRenderAll();
  pushHistory();
  syncLayers();
}

function alignActive(mode) {
  const obj = canvas.getActiveObject();
  if (!obj) return;
  const { w, h } = pagePx();
  const rect = obj.getBoundingRect(true, true);
  const z = canvas.getZoom();
  // positions are in canvas coordinates (page px)
  if (mode === 'left') obj.set('left', obj.left - rect.left);
  if (mode === 'right') obj.set('left', obj.left + (w - (rect.left + rect.width)));
  if (mode === 'centerH') obj.set('left', obj.left + (w / 2 - (rect.left + rect.width / 2)));
  if (mode === 'top') obj.set('top', obj.top - rect.top);
  if (mode === 'bottom') obj.set('top', obj.top + (h - (rect.top + rect.height)));
  if (mode === 'centerV') obj.set('top', obj.top + (h / 2 - (rect.top + rect.height / 2)));
  obj.setCoords();
  canvas.requestRenderAll();
  pushHistory();
}

function reorderActive(dir) {
  const obj = canvas.getActiveObject();
  if (!obj) return;
  if (dir === 'front') canvas.bringToFront(obj);
  else if (dir === 'back') canvas.sendToBack(obj);
  else if (dir === 'forward') canvas.bringForward(obj);
  else if (dir === 'backward') canvas.sendBackwards(obj);
  canvas.requestRenderAll();
  pushHistory();
  syncLayers();
}

// ---------- properties panel ----------

function propRow(labelText, control) {
  const group = document.createElement('div');
  group.className = 'prop-group';
  const label = document.createElement('div');
  label.className = 'prop-label';
  label.textContent = labelText;
  const row = document.createElement('div');
  row.className = 'prop-row';
  (Array.isArray(control) ? control : [control]).forEach((c) => row.appendChild(c));
  group.appendChild(label);
  group.appendChild(row);
  return group;
}

function numInput(value, onChange, min, max) {
  const input = document.createElement('input');
  input.type = 'number';
  input.value = Math.round(value * 100) / 100;
  if (min !== undefined) input.min = min;
  if (max !== undefined) input.max = max;
  input.addEventListener('change', () => onChange(Number(input.value)));
  return input;
}

function colorInput(value, onChange) {
  const input = document.createElement('input');
  input.type = 'color';
  input.value = toHex(value || '#7c5cbf');
  input.addEventListener('input', () => onChange(input.value));
  return input;
}

function toHex(color) {
  if (!color) return '#7c5cbf';
  if (color.startsWith('#')) return color.length === 4 ? '#' + [...color.slice(1)].map((c) => c + c).join('') : color.slice(0, 7);
  const match = color.match(/\d+/g);
  if (!match) return '#7c5cbf';
  return '#' + match.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('');
}

function miniBtn(label, onClick, active, titleText) {
  const btn = document.createElement('button');
  btn.className = 'mini-btn' + (active ? ' active' : '');
  btn.textContent = label;
  if (titleText) btn.title = titleText;
  btn.addEventListener('click', onClick);
  return btn;
}

function setProp(props, redraw) {
  const targets = canvas.getActiveObjects();
  if (!targets.length) return;
  targets.forEach((obj) => {
    if (obj.type === 'activeSelection') {
      obj.forEachObject((o) => o.set(props));
    }
    obj.set(props);
    if (obj.dirty !== undefined) obj.dirty = true;
  });
  canvas.requestRenderAll();
  if (redraw !== false) pushHistory();
}

function syncProps() {
  syncCropBar();
  const panel = $('#panel-props');
  panel.innerHTML = '';
  const obj = canvas && canvas.getActiveObject();
  if (cropState) {
    const hint = document.createElement('div');
    hint.className = 'prop-empty';
    hint.textContent = t('cropHint');
    panel.appendChild(hint);
    const wrap = document.createElement('div');
    wrap.className = 'prop-btns';
    wrap.appendChild(miniBtn(t('confirmCrop'), confirmCrop));
    wrap.appendChild(miniBtn(t('cancelCrop'), cancelCrop));
    panel.appendChild(propRow(t('cropRect'), wrap));
    return;
  }
  if (freeCropTarget) {
    const hint = document.createElement('div');
    hint.className = 'prop-empty';
    hint.textContent = t('cropFreeHint');
    panel.appendChild(hint);
    return;
  }
  if (obj && (obj._table || obj._chart)) {
    const wrap = document.createElement('div');
    wrap.className = 'prop-btns';
    wrap.appendChild(miniBtn(obj._table ? 'تعديل الجدول' : 'تعديل البيانات', () => (obj._table ? editTable(obj) : editChart(obj))));
    panel.appendChild(propRow(obj._table ? 'جدول' : 'رسم بياني', wrap));
    const hint = document.createElement('div');
    hint.className = 'prop-empty';
    hint.textContent = 'اسحبي الشكل من أي مكان لتحريكه، والدوائر على الحواف للتكبير والتصغير.';
    panel.appendChild(hint);
  }
  if (tool === 'draw') {
    panel.appendChild(propRow(t('brushColor'), colorInput(drawState.color, (v) => { drawState.color = v; canvas.freeDrawingBrush.color = v; })));
    panel.appendChild(propRow(t('brushSize'), numInput(drawState.size, (v) => { drawState.size = Math.max(1, v); canvas.freeDrawingBrush.width = drawState.size; }, 1, 80)));
    return;
  }
  if (tool === 'eraser') {
    panel.appendChild(propRow(t('brushSize'), numInput(drawState.size, (v) => { drawState.size = Math.max(2, v); }, 2, 80)));
    return;
  }
  if (!obj) {
    const empty = document.createElement('div');
    empty.className = 'prop-empty';
    empty.textContent = t('emptyLayers');
    panel.appendChild(empty);
    return;
  }

  const isText = obj.type === 'textbox' || obj.type === 'i-text';
  const single = obj.type !== 'activeSelection';

  if (obj.type === 'image' && single) {
    imagePropsPanel(panel, obj);
  }

  if (isText) {
    const fontSel = document.createElement('select');
    ['Cairo', 'Arial', 'Times New Roman', 'Courier New'].forEach((f) => {
      const opt = document.createElement('option');
      opt.value = f;
      opt.textContent = f;
      fontSel.appendChild(opt);
    });
    fontSel.value = obj.fontFamily || 'Cairo';
    fontSel.addEventListener('change', () => setProp({ fontFamily: fontSel.value }));
    panel.appendChild(propRow(t('font'), fontSel));
    panel.appendChild(propRow(t('fontSize'), numInput(obj.fontSize || 22, (v) => setProp({ fontSize: Math.max(6, v) }), 6, 400)));
    panel.appendChild(propRow(t('textColor'), colorInput(obj.fill, (v) => setProp({ fill: v }, false) + pushHistory())));
    const styles = document.createElement('div');
    styles.className = 'prop-btns';
    styles.appendChild(miniBtn('B', () => setProp({ fontWeight: (obj.fontWeight === 'bold' || obj.fontWeight >= 700) ? 'normal' : 'bold' }), obj.fontWeight === 'bold' || obj.fontWeight >= 700, 'Bold'));
    styles.appendChild(miniBtn('I', () => setProp({ fontStyle: obj.fontStyle === 'italic' ? 'normal' : 'italic' }), obj.fontStyle === 'italic', 'Italic'));
    styles.appendChild(miniBtn('U', () => setProp({ underline: !obj.underline }), obj.underline, 'Underline'));
    panel.appendChild(propRow(t('font'), styles));
    const aligns = document.createElement('div');
    aligns.className = 'prop-btns';
    aligns.appendChild(miniBtn('⇥', () => setProp({ textAlign: 'right' }), obj.textAlign === 'right', t('alignRight')));
    aligns.appendChild(miniBtn('≡', () => setProp({ textAlign: 'center' }), obj.textAlign === 'center', t('alignCenter')));
    aligns.appendChild(miniBtn('⇤', () => setProp({ textAlign: 'left' }), obj.textAlign === 'left', t('alignLeft')));
    panel.appendChild(propRow(t('align'), aligns));
    panel.appendChild(propRow(t('lineHeight'), numInput(obj.lineHeight || 1.4, (v) => setProp({ lineHeight: Math.max(0.6, v) }), 0.6, 4)));
    const dirRow = document.createElement('div');
    dirRow.className = 'prop-btns';
    dirRow.appendChild(miniBtn('RTL', () => setProp({ direction: 'rtl', textAlign: 'right' }), obj.direction !== 'ltr', t('rtl')));
    dirRow.appendChild(miniBtn('LTR', () => setProp({ direction: 'ltr', textAlign: 'left' }), obj.direction === 'ltr', t('ltr')));
    panel.appendChild(propRow(t('direction'), dirRow));
  } else if (single && obj._icon) {
    panel.appendChild(propRow(t('iconColor'), colorInput(iconColorOf(obj), (v) => recolorIcon(obj, v))));
  } else if (single && obj.type !== 'image') {
    panel.appendChild(propRow(t('fill'), colorInput(obj.fill, (v) => setProp({ fill: v }, false) + pushHistory())));
    panel.appendChild(propRow(t('stroke'), colorInput(obj.stroke || '#7c5cbf', (v) => setProp({ stroke: v, strokeWidth: obj.strokeWidth || 2 }, false) + pushHistory())));
    panel.appendChild(propRow(t('strokeWidth'), numInput(obj.strokeWidth || 0, (v) => setProp({ strokeWidth: Math.max(0, v) }), 0, 40)));
    if (obj.type === 'rect') {
      panel.appendChild(propRow('↔', numInput(obj.rx || 0, (v) => setProp({ rx: Math.max(0, v), ry: Math.max(0, v) }), 0, 200)));
    }
  }

  if (single) {
    const lw = document.createElement('div');
    lw.className = 'prop-btns';
    lw.appendChild(miniBtn(obj.link ? t('editLink') : t('addLink'), () => editLink(obj, 'url')));
    lw.appendChild(miniBtn(t('waLink'), () => editLink(obj, 'wa')));
    if (obj.link) lw.appendChild(miniBtn(t('removeLink'), () => removeLink(obj)));
    panel.appendChild(propRow(t('link'), lw));
    if (obj.link) {
      const lh = document.createElement('div');
      lh.className = 'prop-empty';
      lh.dir = 'ltr';
      lh.textContent = obj.link;
      panel.appendChild(lh);
    }
  }

  panel.appendChild(propRow(t('opacity'), numInput((obj.opacity == null ? 1 : obj.opacity) * 100, (v) => setProp({ opacity: Math.min(100, Math.max(0, v)) / 100 }), 0, 100)));

  if (single) {
    const rect = obj.getBoundingRect(true, true);
    panel.appendChild(propRow(t('positionSize'), [
      numInput(obj.left, (v) => { obj.set('left', v); obj.setCoords(); canvas.requestRenderAll(); pushHistory(); }),
      numInput(obj.top, (v) => { obj.set('top', v); obj.setCoords(); canvas.requestRenderAll(); pushHistory(); }),
      numInput(rect.width, (v) => { const sx = v / (rect.width || 1); obj.set('scaleX', (obj.scaleX || 1) * sx); obj.setCoords(); canvas.requestRenderAll(); pushHistory(); }, 1),
      numInput(rect.height, (v) => { const sy = v / (rect.height || 1); obj.set('scaleY', (obj.scaleY || 1) * sy); obj.setCoords(); canvas.requestRenderAll(); pushHistory(); }, 1),
    ]));
    panel.appendChild(propRow(t('rotation'), numInput(obj.angle || 0, (v) => { obj.set('angle', v); obj.setCoords(); canvas.requestRenderAll(); pushHistory(); })));
  }

  const ops = document.createElement('div');
  ops.className = 'prop-btns';
  ops.appendChild(miniBtn('⧉', async () => { await copyActive(); await pasteClipboard(); }, false, t('copy')));
  ops.appendChild(miniBtn(obj.locked ? '🔓' : '🔒', () => { lockObject(obj, !obj.locked); canvas.discardActiveObject(); canvas.requestRenderAll(); pushHistory(); syncProps(); syncLayers(); }, false, obj.locked ? t('unlock') : t('lock')));
  ops.appendChild(miniBtn(obj.visible === false ? '🚫' : '👁', () => { obj.visible = obj.visible === false; canvas.discardActiveObject(); canvas.requestRenderAll(); pushHistory(); syncProps(); syncLayers(); }, false, obj.visible === false ? t('show') : t('hide')));
  ops.appendChild(miniBtn('🗑', () => deleteActive(), false, t('delete')));
  panel.appendChild(propRow(t('tools'), ops));

  const align = document.createElement('div');
  align.className = 'prop-btns';
  align.appendChild(miniBtn('⇤', () => alignActive('left'), false, t('alignLeft')));
  align.appendChild(miniBtn('↔', () => alignActive('centerH'), false, t('alignCenter')));
  align.appendChild(miniBtn('⇥', () => alignActive('right'), false, t('alignRight')));
  align.appendChild(miniBtn('⤒', () => alignActive('top')));
  align.appendChild(miniBtn('⬍', () => alignActive('centerV'), false, t('alignCenter')));
  align.appendChild(miniBtn('⤓', () => alignActive('bottom')));
  panel.appendChild(propRow(t('alignObjects'), align));

  const order = document.createElement('div');
  order.className = 'prop-btns';
  order.appendChild(miniBtn('↑', () => reorderActive('forward'), false, t('forward')));
  order.appendChild(miniBtn('↓', () => reorderActive('backward'), false, t('backward')));
  order.appendChild(miniBtn('⇑', () => reorderActive('front'), false, t('toFront')));
  order.appendChild(miniBtn('⇓', () => reorderActive('back'), false, t('toBack')));
  panel.appendChild(propRow(t('layers'), order));

  const grp = document.createElement('div');
  grp.className = 'prop-btns';
  grp.appendChild(miniBtn(t('group'), () => groupActive()));
  grp.appendChild(miniBtn(t('ungroup'), () => ungroupActive()));
  panel.appendChild(propRow(t('group'), grp));
}

// ---------- layers panel ----------

function syncLayers() {
  const list = $('#layers-list');
  list.innerHTML = '';
  const objects = canvas ? canvas.getObjects().slice().reverse() : [];
  $('#layers-empty').hidden = objects.length > 0;
  const active = canvas ? canvas.getActiveObjects() : [];
  objects.forEach((obj) => {
    const row = document.createElement('div');
    row.className = 'layer-row' + (active.includes(obj) ? ' selected' : '') + (obj.visible === false ? ' layer-hidden' : '');
    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = baseName(obj);
    name.title = t('layerName');
    name.addEventListener('dblclick', () => {
      const input = document.createElement('input');
      input.value = obj.name || '';
      name.textContent = '';
      name.appendChild(input);
      input.focus();
      const commit = () => { obj.name = input.value.trim() || obj.name; syncLayers(); pushHistory(); };
      input.addEventListener('blur', commit);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); });
    });
    name.addEventListener('click', () => {
      if (obj.locked) return;
      canvas.setActiveObject(obj);
      canvas.requestRenderAll();
      syncLayers();
      syncProps();
    });
    const eye = document.createElement('button');
    eye.className = 'icon-btn';
    eye.innerHTML = obj.visible === false
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3l18 18M10 5.5A10 10 0 0 1 21 12a10 10 0 0 1-3 5.5M6 6.5A10 10 0 0 0 3 12a10 10 0 0 0 8 5.5"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12a10 10 0 0 1 20 0 10 10 0 0 1-20 0z"/><circle cx="12" cy="12" r="3"/></svg>';
    eye.title = obj.visible === false ? t('show') : t('hide');
    eye.addEventListener('click', (e) => { e.stopPropagation(); obj.visible = obj.visible === false; canvas.requestRenderAll(); pushHistory(); syncLayers(); });
    const lock = document.createElement('button');
    lock.className = 'icon-btn';
    lock.innerHTML = obj.locked
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0"/></svg>';
    lock.title = obj.locked ? t('unlock') : t('lock');
    lock.addEventListener('click', (e) => { e.stopPropagation(); lockObject(obj, !obj.locked); canvas.discardActiveObject(); canvas.requestRenderAll(); pushHistory(); syncLayers(); syncProps(); });
    row.appendChild(name);
    row.appendChild(eye);
    row.appendChild(lock);
    list.appendChild(row);
  });
}

$('#tab-props').addEventListener('click', () => {
  $('#tab-props').classList.add('active');
  $('#tab-layers').classList.remove('active');
  $('#panel-props').hidden = false;
  $('#panel-layers').hidden = true;
});
$('#tab-layers').addEventListener('click', () => {
  $('#tab-layers').classList.add('active');
  $('#tab-props').classList.remove('active');
  $('#panel-props').hidden = true;
  $('#panel-layers').hidden = false;
});
$('#btn-panel').addEventListener('click', () => $('#editor-panel').classList.toggle('open'));

// ---------- pages bar ----------

function renderPagesBar() {
  const bar = $('#pages-bar');
  bar.querySelectorAll('.page-thumb').forEach((el) => el.remove());
  pages.forEach((page) => {
    const thumb = document.createElement('div');
    thumb.className = 'page-thumb' + (currentPage && page.id === currentPage.id ? ' active' : '');
    thumb.draggable = true;
    thumb.dataset.pageId = page.id;
    thumb.dataset.index = page.index;
    if (page.thumb) {
      const img = document.createElement('img');
      img.src = page.thumb;
      img.alt = '';
      img.draggable = false;
      thumb.appendChild(img);
    }
    const num = document.createElement('span');
    num.className = 'page-num';
    num.textContent = page.index + 1;
    const menuBtn = document.createElement('button');
    menuBtn.className = 'page-menu-btn';
    menuBtn.textContent = '⋮';
    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      showMenu(menuBtn.getBoundingClientRect(), [
        { label: t('duplicatePage'), onClick: async () => { await duplicatePage(page.id); pages = await getPages(projectId); await loadPage(pages.find((p) => p.index === page.index + 1)); } },
        { label: t('deletePage'), danger: true, onClick: async () => {
          if (pages.length <= 1) return;
          const ok = await confirmDialog(t('deletePage'), t('deletePageWarning'));
          if (!ok) return;
          const wasCurrent = currentPage && currentPage.id === page.id;
          if (wasCurrent) { clearTimeout(saveTimer); currentPage = null; }
          await deletePage(page.id);
          pages = await getPages(projectId);
          if (wasCurrent) await loadPage(pages[Math.min(page.index, pages.length - 1)]);
          else renderPagesBar();
        } },
      ]);
    });
    thumb.appendChild(num);
    thumb.appendChild(menuBtn);
    thumb.addEventListener('click', async () => {
      if (currentPage && currentPage.id === page.id) return;
      const fresh = await getPages(projectId);
      pages = fresh;
      await loadPage(fresh.find((p) => p.id === page.id));
    });
    thumb.addEventListener('dragstart', (e) => {
      thumb.classList.add('dragging');
      e.dataTransfer.setData('text/plain', String(page.index));
      e.dataTransfer.effectAllowed = 'move';
    });
    thumb.addEventListener('dragend', () => thumb.classList.remove('dragging'));
    thumb.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
    thumb.addEventListener('drop', async (e) => {
      e.preventDefault();
      const from = Number(e.dataTransfer.getData('text/plain'));
      const to = page.index;
      if (Number.isFinite(from) && from !== to) {
        await movePage(projectId, from, to);
        pages = await getPages(projectId);
        renderPagesBar();
      }
    });
    bar.appendChild(thumb);
  });
}

$('#btn-add-page').addEventListener('click', async () => {
  const page = await addPage(projectId);
  await updateProject(projectId, {});
  pages = await getPages(projectId);
  await loadPage(page);
});

$('#btn-import-pdf-pages').addEventListener('click', async () => {
  const picked = await pickPdfPages();
  if (!picked) return;
  await saveNow();
  toast(t('importingPages'));
  try {
    let last = null;
    for (const n of picked.selected) {
      const img = await renderPageImage(picked.pdf, n, 2);
      const page = await addPage(projectId);
      page.background = img.dataUrl;
      page.thumb = img.dataUrl;
      await savePage(page);
      last = page;
    }
    await refreshProjectSize(projectId);
    pages = await getPages(projectId);
    await loadPage(last);
    toast(t('importDone'));
  } catch (error) {
    toast(t('importFailed'), true);
  }
});

// ---------- export ----------

$('#ex-format').addEventListener('change', () => {
  $('#ex-quality-field').hidden = $('#ex-format').value === 'png';
});
$('#ex-scope').addEventListener('change', () => {
  $('#ex-range-field').hidden = $('#ex-scope').value !== 'range';
});

function exportTargets(scope) {
  if (scope === 'all') return pages;
  if (scope === 'range') {
    const indices = parseRanges($('#ex-range').value, pages.length);
    if (!indices) { toast(t('badRange'), true); return null; }
    return indices.map((i) => pages[i]).filter(Boolean);
  }
  return [currentPage];
}
$('#btn-export').addEventListener('click', () => { $('#dialog-export').hidden = false; });
$('#ex-cancel').addEventListener('click', () => { $('#dialog-export').hidden = true; });

function download(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function safeName() {
  return (project.name || 'ebook').replace(/[\\/:*?"<>|]/g, '-');
}

function collectLinks(cv) {
  return cv.getObjects().filter((o) => o.link && o.visible !== false && o.name !== '__crop').map((o) => {
    const r = o.getBoundingRect(true, true);
    return { x: r.left, y: r.top, w: r.width, h: r.height, url: o.link };
  });
}

async function renderPage(page, format, quality) {
  if (currentPage && page.id === currentPage.id) {
    return { url: canvas.toDataURL({ format: format === 'jpg' ? 'jpeg' : 'png', quality: quality || 0.92, multiplier: 2 / zoom, left: 0, top: 0, width: pagePx().w, height: pagePx().h }), links: collectLinks(canvas) };
  }
  const off = document.createElement('canvas');
  const offCanvas = new fabric.Canvas(off, { width: pagePx().w, height: pagePx().h, backgroundColor: '#ffffff' });
  if (page.background) {
    await new Promise((resolve) => {
      fabric.Image.fromURL(page.background, (img) => {
        offCanvas.setBackgroundImage(img, () => resolve(), {
          scaleX: pagePx().w / img.width,
          scaleY: pagePx().h / img.height,
        });
      }, { crossOrigin: 'anonymous' });
    });
  }
  await new Promise((resolve) => {
    if (page.json) offCanvas.loadFromJSON(page.json, resolve);
    else resolve();
  });
  const url = offCanvas.toDataURL({ format: format === 'jpg' ? 'jpeg' : 'png', quality: quality || 0.92, multiplier: 2 });
  const links = collectLinks(offCanvas);
  offCanvas.dispose();
  return { url, links };
}

async function renderPageDataUrl(page, format, quality) {
  return (await renderPage(page, format, quality)).url;
}


$('#ex-go').addEventListener('click', async () => {
  const scope = $('#ex-scope').value;
  const format = $('#ex-format').value;
  const quality = Number($('#ex-quality').value) || 0.92;
  $('#dialog-export').hidden = true;
  toast(t('exporting'));
  await saveNow();
  try {
    if (format === 'pdf') {
      const { jsPDF } = window.jspdf;
      const wMm = project.widthMm;
      const hMm = project.heightMm;
      const doc = new jsPDF({ orientation: wMm > hMm ? 'landscape' : 'portrait', unit: 'mm', format: [wMm, hMm] });
      const targets = exportTargets(scope);
      if (!targets) return;
      for (let i = 0; i < targets.length; i++) {
        const { url, links } = await renderPage(targets[i], 'jpg', quality);
        if (i > 0) doc.addPage([wMm, hMm], wMm > hMm ? 'landscape' : 'portrait');
        doc.addImage(url, 'JPEG', 0, 0, wMm, hMm);
        const kx = wMm / pagePx().w;
        const ky = hMm / pagePx().h;
        links.forEach((l) => doc.link(l.x * kx, l.y * ky, l.w * kx, l.h * ky, { url: l.url }));
      }
      doc.save(safeName() + '.pdf');
    } else {
      const targets = exportTargets(scope);
      if (!targets) return;
      for (const page of targets) {
        const url = await renderPageDataUrl(page, format, quality);
        download(url, safeName() + '-' + (page.index + 1) + '.' + format);
      }
    }
    toast(t('exportDone'));
  } catch (error) {
    toast(t('saveFailed'), true);
  }
});

// ---------- canvas events ----------

function bindCanvasEvents() {
  canvas.on('after:render', (opt) => {
    const ctx = opt && opt.ctx;
    if (!ctx || ctx !== canvas.contextContainer) return;
    canvas.getObjects().forEach((o) => {
      if (!o.link || o.visible === false || o.name === '__crop') return;
      const r = o.getBoundingRect();
      const x = r.left + 10;
      const y = r.top + 10;
      ctx.save();
      ctx.fillStyle = '#7c5cbf';
      ctx.beginPath();
      ctx.arc(x, y, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x - 3.5, y + 3.5);
      ctx.lineTo(x + 3.5, y - 3.5);
      ctx.moveTo(x - 1, y - 4);
      ctx.lineTo(x + 3.5, y - 3.5);
      ctx.lineTo(x + 4, y + 1);
      ctx.stroke();
      ctx.restore();
    });
  });
  canvas.on('object:added', () => { if (!loadingState) { pushHistory(); syncLayers(); } });
  canvas.on('object:modified', () => { if (!loadingState) { pushHistory(); syncLayers(); } });
  canvas.on('object:removed', () => { if (!loadingState) { pushHistory(); syncLayers(); } });
  canvas.on('selection:created', () => { syncProps(); syncLayers(); });
  canvas.on('selection:updated', () => { syncProps(); syncLayers(); });
  canvas.on('selection:cleared', () => { syncProps(); syncLayers(); });
  canvas.on('text:changed', () => { if (!loadingState) scheduleSave(); });
  canvas.on('mouse:down', (opt) => {
    if (tool === 'eraser') {
      erasing = true;
      const p = canvas.getPointer(opt.e);
      eraseAt(p);
    }
  });
  canvas.on('mouse:move', (opt) => {
    if (erasing && tool === 'eraser') {
      const p = canvas.getPointer(opt.e);
      eraseAt(p);
    }
  });
  canvas.on('mouse:up', () => {
    if (erasing) { erasing = false; pushHistory(); }
  });
  canvas.on('mouse:dblclick', (opt) => {
    const o = opt.target;
    if (!o || cropState || freeCropTarget) return;
    if (o._table) editTable(o);
    else if (o._chart) editChart(o);
    else if (o._latex) equationDialog((latex) => insertEquation(latex, o), o._latex);
  });
  canvas.on('path:created', (opt) => {
    if (freeCropTarget && opt.path) finishFreeCrop(opt.path);
  });
}

// ---------- topbar ----------

$('#btn-back').addEventListener('click', async () => {
  await saveNow();
  location.href = './';
});
$('#project-title').addEventListener('click', async () => {
  const name = await promptDialog(t('renameProject'), project.name);
  if (name) {
    project = await updateProject(projectId, { name });
    $('#project-title').textContent = project.name;
    document.title = project.name + ' — Glority';
  }
});

function updateOnlineState() {
  const banner = $('#offline-banner');
  if (navigator.onLine) banner.hidden = true;
  else { banner.hidden = false; banner.textContent = t('offlineNow'); }
}
window.addEventListener('online', updateOnlineState);
window.addEventListener('offline', updateOnlineState);

window.addEventListener('beforeunload', () => {
  if (saveTimer) {
    clearTimeout(saveTimer);
    // best-effort synchronous save is not possible with IndexedDB; the debounce is short on purpose
  }
});

// ---------- init ----------

async function init() {
  if (!projectId) { location.href = './'; return; }
  project = await getProject(projectId);
  if (!project) { location.href = './'; return; }
  document.title = project.name + ' — Glority';
  $('#project-title').textContent = project.name;

  try {
    await document.fonts.load('16px Cairo');
    await document.fonts.load('700 16px Cairo');
  } catch (e) { /* font fallback still works */ }

  const { w, h } = pagePx();
  // big round handles that sit outside the object, easy to grab with a finger
  fabric.Object.prototype.set({
    cornerSize: 22, touchCornerSize: 48, cornerStyle: 'circle', transparentCorners: false,
    cornerColor: '#7c5cbf', cornerStrokeColor: '#ffffff', borderColor: '#7c5cbf',
    borderScaleFactor: 2, padding: 8,
  });
  canvas = new fabric.Canvas('canvas', {
    width: w,
    height: h,
    backgroundColor: '#ffffff',
    preserveObjectStacking: true,
    stopContextMenu: true,
    fireRightClick: false,
  });
  window.__canvas = canvas;
  bindCanvasEvents();
  setTool('select');

  pages = await getPages(projectId);
  if (!pages.length) {
    await addPage(projectId);
    pages = await getPages(projectId);
  }
  await loadPage(pages[0]);
  fitZoom();
  updateOnlineState();
  applyLang();
  window.addEventListener('resize', () => { /* keep current zoom on rotate */ });
}

init();


// ---------- ready-made covers (managed from the control panel) ----------

function coverFetch(path) {
  return fetch(path, { headers: { authorization: 'Bearer ' + (localStorage.getItem('es_token') || '') }, cache: 'no-store' });
}

$('#btn-covers').addEventListener('click', async () => {
  const back = document.createElement('div');
  back.style.cssText = 'position:fixed;inset:0;z-index:5000;background:rgba(20,10,40,.55);display:flex;align-items:center;justify-content:center;padding:12px;direction:rtl';
  const box = document.createElement('div');
  box.style.cssText = 'background:#fff;color:#2a2340;border-radius:16px;max-width:560px;width:100%;max-height:85vh;overflow:auto;padding:16px;font-family:Cairo,system-ui,sans-serif';
  box.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:18px">اختاري غلاف</b><button id="cov-close" class="btn btn-ghost">إغلاق</button></div><p id="cov-msg" style="font-size:13px;color:#6c6486">جاري التحميل...</p><div id="cov-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:10px"></div>';
  back.appendChild(box);
  document.body.appendChild(back);
  const close = () => back.remove();
  box.querySelector('#cov-close').onclick = close;
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  const msg = box.querySelector('#cov-msg');
  const grid = box.querySelector('#cov-grid');
  try {
    const res = await coverFetch('/api/covers');
    const data = await res.json();
    if (!data.ok) { msg.textContent = data.error || 'مقدرتش أحمّل الأغلفة'; return; }
    if (!data.covers.length) { msg.textContent = 'مفيش أغلفة متاحة لسه.'; return; }
    msg.textContent = 'دوسي على غلاف عشان يتضاف كصفحة جديدة في أول الكتاب. تقدري تضيفي أكتر من غلاف.';
    data.covers.forEach((cv) => {
      const cell = document.createElement('button');
      cell.style.cssText = 'border:1px solid #cfc6e6;border-radius:10px;background:#faf8ff;padding:6px;cursor:pointer;font:inherit;color:inherit';
      cell.innerHTML = '<div style="height:130px;background:#eee;border-radius:6px;overflow:hidden"><img alt="" style="width:100%;height:100%;object-fit:cover"></div><div style="font-size:12px;margin-top:4px"></div>';
      cell.lastChild.textContent = cv.title || '';
      grid.appendChild(cell);
      let blobUrl = null;
      coverFetch('/api/cover-image/' + cv.id).then((r) => (r.ok ? r.blob() : null)).then((b) => {
        if (!b) return;
        blobUrl = URL.createObjectURL(b);
        cell.querySelector('img').src = blobUrl;
        cell._blob = b;
      }).catch(() => {});
      cell.onclick = async () => {
        if (!cell._blob) { toast('الصورة لسه بتحمل أو مش متاحة', true); return; }
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = () => reject(r.error);
          r.readAsDataURL(cell._blob);
        });
        close();
        await saveNow();
        const page = await addPage(projectId, -1);
        await updateProject(projectId, {});
        pages = await getPages(projectId);
        await loadPage(page);
        fabric.Image.fromURL(dataUrl, (img) => {
          const { w, h } = pagePx();
          const scale = Math.max(w / img.width, h / img.height);
          img.set({ left: (w - img.width * scale) / 2, top: (h - img.height * scale) / 2, scaleX: scale, scaleY: scale });
          img._origSrc = dataUrl;
          canvas.add(img);
          canvas.sendToBack(img);
          canvas.renderAll();
          saveNow().then(() => { refreshProjectSize(projectId); renderPagesBar(); });
          toast('تمت إضافة الغلاف');
        });
      };
    });
  } catch (e) {
    msg.textContent = 'مفيش اتصال. الأغلفة محتاجة إنترنت.';
  }
});


// ---------- AI panel (text, images, covers, chat) ----------

async function addCoverPageFromDataUrl(dataUrl) {
  await saveNow();
  const page = await addPage(projectId, -1);
  await updateProject(projectId, {});
  pages = await getPages(projectId);
  await loadPage(page);
  fabric.Image.fromURL(dataUrl, (img) => {
    const { w, h } = pagePx();
    const scale = Math.max(w / img.width, h / img.height);
    img.set({ left: (w - img.width * scale) / 2, top: (h - img.height * scale) / 2, scaleX: scale, scaleY: scale });
    img._origSrc = dataUrl;
    canvas.add(img);
    canvas.sendToBack(img);
    canvas.renderAll();
    saveNow().then(() => { refreshProjectSize(projectId); renderPagesBar(); });
    toast('تمت إضافة الغلاف');
  });
}

initAI({
  getCanvas: () => canvas,
  pagePx,
  scheduleSave,
  toast,
  getLang,
  defaultFont: DEFAULT_FONT,
  addCoverPage: addCoverPageFromDataUrl,
});
