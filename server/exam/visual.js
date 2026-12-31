// Shared by the explain and study pages: diagrams, quick quizzes and reading files
const box = (cls, ...kids) => { const c = el('div', cls); c.append(...kids.filter(Boolean)); return c; };
const btn = (text, fn, cls) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; };
function diagram(d) {
  const kids = i => { if (!i.children || !i.children.length) return null; const k = box('kids'); i.children.forEach(c => k.append(el('span', '', c))); return k; };
  const wrap = box(d.kind === 'tree' ? 'tree' : 'flow');
  d.items.forEach((i, n) => {
    if (d.kind === 'tree') return wrap.append(box('branch', el('b', '', i.label), kids(i)));
    wrap.append(box('node', el('div', '', i.label), kids(i)));
    if (n < d.items.length - 1) wrap.append(el('div', 'arrow', '↓'));
  });
  if (d.kind === 'cycle') wrap.append(el('div', 'arrow', '↻'), el('small', '', 'and back to: ' + d.items[0].label));
  return box('card', el('h2', '', '🗺️ ' + (d.title || 'Diagram')), wrap);
}
function quizCards(questions, onDone) {
  let score = 0, done = 0;
  return questions.map((q, i) => {
    const c = box('card', el('p', '', (i + 1) + '. ' + q.text)), why = el('p', 'muted');
    const buttons = q.options.map((o, n) => btn(o, () => {
      buttons.forEach((b, k) => { b.disabled = true; if (q.options[k] === q.answer) b.classList.add('good'); });
      if (o === q.answer) score++; else buttons[n].classList.add('bad');
      why.textContent = q.why || q.explanation || ''; drawMath(why);
      if (++done === questions.length && onDone) onDone(score, done);
    }, 'pick'));
    c.append(...buttons, why); return c;
  });
}
const script = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Could not load the PDF reader. Check your internet.')); document.head.append(s); });
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/';
// A photo becomes a picture for the AI. A PDF gives its text, or a picture of the page if it was scanned.
async function readFile(file, pageNo) {
  if (!file) return {};
  if (file.type !== 'application/pdf') return { image: await photo(file, 1600, 0.82) };
  if (!window.pdfjsLib) await script(PDFJS + 'pdf.min.js');
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const from = Math.min(Math.max(pageNo || 1, 1), doc.numPages), to = pageNo ? from : Math.min(doc.numPages, 8);
  let text = '';
  for (let n = from; n <= to && text.length < 7000; n++) text += (await (await doc.getPage(n)).getTextContent()).items.map(i => i.str).join(' ') + '\n';
  if (text.replace(/\s/g, '').length > 60) return { text: text.slice(0, 7000) };
  const page = await doc.getPage(from), size = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: 1500 / Math.max(size.width, size.height) });
  const canvas = document.createElement('canvas'); canvas.width = viewport.width; canvas.height = viewport.height;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return { image: canvas.toDataURL('image/jpeg', 0.82) };
}
const say = (text, voice) => {
  if (!window.speechSynthesis) return false;
  const u = new SpeechSynthesisUtterance(text.replace(/\$/g, '')); u.lang = 'en-GB'; u.rate = 0.95; if (voice) u.pitch = voice;
  speechSynthesis.speak(u); return u;
};
// Ask the app around this page to do something (open the payment page, a material...)
const toApp = msg => parent !== window && parent.postMessage(msg, '*');
// Links can be copied by paid accounts only
async function copyLink(path, button) {
  const old = button.textContent, show = t => { button.textContent = t; setTimeout(() => button.textContent = old, 3500); };
  try {
    if (!(await api('/api/learn/paid')).paid) return show('🔒 Pay to copy links');
    const link = (boot.app || 'https://exam-made-easy-gce-online-tuitions.vercel.app') + path;
    try { await navigator.clipboard.writeText(link); show('✅ Link copied'); }
    catch (e) { window.prompt('Copy this link', link); }
  } catch (e) { show(e.message); }
}

// Reading help: bigger text, strong contrast and more space between lines. Kept on this phone.
(() => {
  const read = () => { try { return JSON.parse(localStorage.kxRead || '{}'); } catch (e) { return {}; } };
  const apply = o => { const c = document.documentElement.classList; c.toggle('big-text', !!o.big); c.toggle('contrast', !!o.contrast); c.toggle('spaced', !!o.spaced); };
  apply(read());
  const panel = box('help-panel'); panel.hidden = true;
  for (const [k, label] of [['big', 'Bigger text'], ['contrast', 'Strong contrast'], ['spaced', 'More line space']]) {
    const b = btn(label, () => { const o = read(); o[k] = !o[k]; try { localStorage.kxRead = JSON.stringify(o); } catch (e) {} apply(o); }, 'alt');
    panel.append(b);
  }
  const open = btn('Aa', () => { panel.hidden = !panel.hidden; }, 'help-btn'); open.setAttribute('aria-label', 'Reading help');
  document.body.append(panel, open);
})();
// Makes a PDF on the phone: each block is photographed and placed on A4 pages
async function makePdf(blocks, name, footer) {
  const cdn = 'https://cdnjs.cloudflare.com/ajax/libs/';
  if (!window.html2canvas) await script(cdn + 'html2canvas/1.4.1/html2canvas.min.js');
  if (!window.jspdf) await script(cdn + 'jspdf/2.5.1/jspdf.umd.min.js');
  const pdf = new jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true }), W = 190, H = 272;
  let y = 10;
  const foot = () => { pdf.setFontSize(9); pdf.setTextColor(110); pdf.text(footer, 105, 291, { align: 'center' }); };
  for (const node of blocks) {
    if (!node.offsetHeight) continue;
    const shot = await html2canvas(node, { scale: 1.6, useCORS: true, backgroundColor: '#ffffff', logging: false });
    const full = shot.height * W / shot.width;
    if (y > 10 && y + Math.min(full, H) > 282) { foot(); pdf.addPage(); y = 10; }
    const slice = Math.floor(H * shot.width / W);
    for (let top = 0; top < shot.height; top += slice) {
      if (top) { foot(); pdf.addPage(); y = 10; }
      const c = document.createElement('canvas'); c.width = shot.width; c.height = Math.min(slice, shot.height - top);
      c.getContext('2d').drawImage(shot, 0, -top);
      const h = c.height * W / c.width;
      pdf.addImage(c.toDataURL('image/jpeg', 0.85), 'JPEG', 10, y, W, h); y += h + 3;
    }
  }
  foot(); pdf.save(name.replace(/[^\w\s-]+/g, '').trim().slice(0, 60) + '.pdf');
}
