// The app passes the login and subject list in the address after "#"
const boot = (() => {
  const h = new URLSearchParams(location.hash.slice(1));
  try {
    if (h.get('t')) sessionStorage.examToken = h.get('t');
    if (h.get('s')) sessionStorage.examSubjects = h.get('s');
  } catch (e) {}
  const read = (k) => { try { return sessionStorage[k] || ''; } catch (e) { return ''; } };
  let subjects = [];
  try { subjects = JSON.parse(h.get('s') || read('examSubjects')) || []; } catch (e) {}
  let token = h.get('t') || read('examToken');
  try { token = token || localStorage.getItem('pms_t') || ''; } catch (e) {}
  let app = h.get('app') || '';
  try { if (app) sessionStorage.kxApp = app; else app = sessionStorage.kxApp || ''; } catch (e) {}
  const out = { token, subjects, app, kind: h.get('kind') || '', tab: h.get('tab') || '', open: h.get('open') || '' };
  if (location.hash) history.replaceState(null, '', location.pathname);
  return out;
})();
async function api(path, method, body) {
  const get = path.startsWith('/api/') ? path : '/exam/api' + path;
  const r = await fetch(get, { method: method || 'GET', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + boot.token }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => ({ error: 'Server returned ' + r.status }));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Failed'), { status: r.status, wait: d.wait });
  return d;
}
// First tap asks, second tap does it
function sure(button, ask) {
  if (button.dataset.armed) { delete button.dataset.armed; button.textContent = button.dataset.label; return true; }
  button.dataset.armed = '1'; button.dataset.label = button.textContent; button.textContent = ask;
  setTimeout(() => { if (button.dataset.armed) { delete button.dataset.armed; button.textContent = button.dataset.label; } }, 5000);
  return false;
}
function shrink(source, w, h, max, quality) {
  const s = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}
async function photo(file, max, q) {
  // Older iPhones have no createImageBitmap
  const b = window.createImageBitmap ? await createImageBitmap(file)
    : await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(file); });
  return shrink(b, b.width, b.height, max, q);
}
// Draws the professional sheet. Text goes in with textContent, then KaTeX draws the maths.
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function drawMath(node) {
  if (window.renderMathInElement) renderMathInElement(node, {
    delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }],
    throwOnError: false
  });
}
function drawSheet(box, p) {
  box.textContent = '';
  const head = el('header');
  head.append(el('h1', '', 'KEN EXCEL ACADEMY'), el('h2', '', (p.subject ? p.subject + ' — ' : '') + p.title));
  const total = p.items.reduce((s, q) => s + (q.marks || 0), 0);
  head.append(el('p', 'meta', [p.kind, p.duration && 'Time: ' + p.duration, p.due && 'Due: ' + p.due, total && 'Total: ' + total + ' marks'].filter(Boolean).join('   |   ')));
  head.append(el('p', 'who', 'Name: ______________________   Class: ________   Date: ________'));
  box.append(head);
  for (const q of p.items) {
    if (q.type === 'instruction') { box.append(el('p', 'instruction', q.text)); continue; }
    const d = el('section', 'q');
    d.append(el('b', 'num', q.number ? q.number + '.' : ''));
    const body = el('div', 'body');
    const line = el('div', 'text', q.text);
    if (q.marks) line.append(el('span', 'marks', ' [' + q.marks + ']'));
    body.append(line);
    if (q.figure) { const i = el('img', 'figure'); i.src = q.figure; body.append(i); }
    if (q.type === 'mcq') q.options.forEach((o, n) => {
      const row = el('div', 'opt');
      row.append(el('span', 'bubble', String.fromCharCode(65 + n)), el('span', '', o));
      body.append(row);
    });
    if (q.type === 'true_false') {
      const row = el('div', 'tf');
      for (const w of ['True', 'False']) { const s = el('span', 'opt'); s.append(el('span', 'bubble'), el('span', '', w)); row.append(s); }
      body.append(row);
    }
    if (q.type === 'one_word') body.append(el('div', 'blank', 'Answer:'));
    if (q.type === 'written') for (let n = 0; n < Math.min(Math.max((q.marks || 2) * 2, 4), 16); n++) body.append(el('div', 'ruled'));
    d.append(body); box.append(d);
  }
  drawMath(box);
}
const SHEET_CSS = `
.sheet{background:#fff;color:#000;max-width:800px;margin:0 auto;padding:24px;font:16px/1.5 "Times New Roman",serif}
.sheet header{text-align:center;border-bottom:3px double #000;margin-bottom:16px}
.sheet h1{font-size:20px;margin:0}.sheet h2{font-size:18px;margin:4px 0}.sheet .meta{margin:4px 0}
.sheet .who{text-align:left;margin:14px 0 8px}
.sheet .instruction{font-weight:bold;white-space:pre-wrap}
.sheet .q{display:flex;gap:8px;margin:14px 0;break-inside:avoid}
.sheet .num{min-width:34px}.sheet .body{flex:1;min-width:0}.sheet .text{white-space:pre-wrap;overflow-wrap:anywhere}
.sheet .marks{float:right;font-weight:bold}.sheet .figure{max-width:100%;max-height:320px;margin-top:8px}
.sheet .opt{display:flex;align-items:center;gap:10px;margin:7px 0}
.sheet .bubble{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:1.5px solid #000;border-radius:50%;font-size:13px}
.sheet .tf{display:flex;gap:40px}.sheet .blank{margin-top:18px;border-bottom:1px solid #000;max-width:360px}
.sheet .ruled{height:30px;border-bottom:1px solid #888}
@page{size:A4;margin:14mm}
@media print{body{background:#fff!important;margin:0;padding:0}.noprint{display:none!important}.sheet{padding:0;max-width:none}}`;
document.head.append(el('style', '', SHEET_CSS));
