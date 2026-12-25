// Ken Excel Academy — AI Test & Assignment Maker. Mount with: require('./exam')(app);
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');

const PROMPT = `You copy a school question paper from a page image into JSON. You are a careful typist, not an author.
Return ONLY a JSON object: {"title": string, "items": [ {"type": "mcq"|"true_false"|"one_word"|"written"|"instruction", "number": string, "text": string, "options": [string], "marks": number|null, "answer": string, "has_figure": boolean} ]}
Rules:
- Keep EXACTLY the order on the page. Copy the numbering as printed, e.g. "1", "2(a)", "iii".
- Copy wording, numbers, signs and symbols exactly. Never solve, simplify, correct or reorder anything.
- Write all mathematics as LaTeX between single dollar signs, e.g. $\\frac{3}{4}x^{2} - 5 = 0$, $\\sqrt{16}$, $3 \\times 10^{8}$, $H_{2}SO_{4}$. Backslashes must be escaped for JSON. Write a money dollar sign as \\$.
- "mcq": put each choice in options, without its letter. "instruction": section headings and instructions.
- "answer": only if the answer is visibly marked on the page, otherwise "".
- "has_figure": true if the question depends on a diagram, graph or picture.
- If something cannot be read, write [unclear]. Never guess.
- "title": the paper's printed title, or "".`;

// Double any backslash that would otherwise corrupt LaTeX (\frac, \times, \theta...)
function parseAI(s) {
  s = s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1);
  s = s.replace(/\\\\|\\(?:n(?![a-z])|["\/]|u[0-9a-fA-F]{4})|\\/g, m => (m.length > 1 ? m : '\\\\'));
  return JSON.parse(s);
}

const TYPES = ['mcq', 'true_false', 'one_word', 'written', 'instruction'];
const str = (v, n) => String(v == null ? '' : v).slice(0, n);
function cleanItems(items) {
  return (Array.isArray(items) ? items : []).slice(0, 200).map(q => ({
    type: TYPES.includes(q.type) ? q.type : 'written',
    number: str(q.number, 12),
    text: str(q.text, 4000),
    options: (Array.isArray(q.options) ? q.options : []).slice(0, 8).map(o => str(o, 600)),
    marks: Number(q.marks) > 0 ? Number(q.marks) : null,
    answer: str(q.answer, 600),
    has_figure: !!q.has_figure,
    figure: /^data:image\/jpeg;base64,/.test(q.figure || '') && q.figure.length < 300000 ? q.figure : ''
  }));
}

function makeModel() {
  return mongoose.models.ExamPaper || mongoose.model('ExamPaper', new mongoose.Schema({
    slug: { type: String, unique: true },
    kind: String, title: String, subject: String, duration: String, due: String,
    items: Array
  }, { timestamps: true }));
}

module.exports = function mountExam(app, opts = {}) {
  const Paper = opts.Model || makeModel();
  const r = express.Router();
  const json = express.json({ limit: '8mb' });

  // Tutor routes are locked. Pass {requireTutor} to use your own login instead.
  const requireTutor = opts.requireTutor || ((req, res, next) => {
    const want = process.env.EXAM_TUTOR_KEY || '';
    const got = String(req.get('x-tutor-key') || '');
    const ok = want.length >= 8 && got.length === want.length &&
      crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
    if (ok) return next();
    res.status(401).json({ error: want.length >= 8 ? 'Wrong tutor key' : 'Set EXAM_TUTOR_KEY (8+ characters) on the server' });
  });
  const safe = fn => (req, res) => fn(req, res).catch(e => {
    console.error('[exam]', e.message);
    res.status(500).json({ error: 'Server error. Check the server logs.' });
  });

  r.get('/new', (req, res) => res.sendFile(path.join(__dirname, 'builder.html')));
  r.get('/s/:slug', (req, res) => res.sendFile(path.join(__dirname, 'sheet.html')));
  r.get('/common.js', (req, res) => res.sendFile(path.join(__dirname, 'common.js')));

  r.post('/api/read-page', requireTutor, json, safe(async (req, res) => {
    const image = req.body.image || '';
    if (!/^data:image\/jpeg;base64,/.test(image)) return res.status(400).json({ error: 'No page image received' });
    if (!process.env.GROQ_API_KEY) return res.status(500).json({ error: 'GROQ_API_KEY is not set on the server' });
    const ai = await fetch(process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.GROQ_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b',
        temperature: 0,
        max_completion_tokens: 4500,
        reasoning_effort: 'none',
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: image } }] }]
      }),
      signal: AbortSignal.timeout(90000)
    });
    const data = await ai.json().catch(() => ({}));
    if (ai.status === 429) return res.status(429).json({ error: 'AI limit reached', wait: Number(ai.headers.get('retry-after')) || 60 });
    if (!ai.ok) return res.status(502).json({ error: 'AI error: ' + str(data.error && data.error.message || ai.status, 300) });
    const choice = data.choices && data.choices[0];
    if (!choice) return res.status(502).json({ error: 'AI sent no answer. Try again.' });
    if (choice.finish_reason === 'length') return res.status(422).json({ error: 'This page has too much text. Upload it as two halves.' });
    let out;
    try { out = parseAI(choice.message.content); }
    catch { return res.status(502).json({ error: 'AI reply was not readable. Try this page again.' }); }
    res.json({ title: str(out.title, 200), items: cleanItems(out.items) });
  }));

  const fields = b => ({
    kind: b.kind === 'Assignment' ? 'Assignment' : 'Test',
    title: str(b.title, 200) || 'Untitled', subject: str(b.subject, 80),
    duration: str(b.duration, 40), due: str(b.due, 40), items: cleanItems(b.items)
  });

  r.post('/api/papers', requireTutor, json, safe(async (req, res) => {
    const p = fields(req.body);
    if (!p.items.length) return res.status(400).json({ error: 'No questions to save' });
    const slug = crypto.randomBytes(6).toString('base64url');
    await Paper.create({ ...p, slug });
    res.json({ slug });
  }));
  r.put('/api/papers/:slug', requireTutor, json, safe(async (req, res) => {
    const p = await Paper.findOneAndUpdate({ slug: String(req.params.slug) }, fields(req.body));
    if (!p) return res.status(404).json({ error: 'Not found' });
    res.json({ slug: req.params.slug });
  }));
  r.get('/api/papers', requireTutor, safe(async (req, res) => {
    res.json(await Paper.find({}, 'slug kind title subject createdAt').sort({ createdAt: -1 }).limit(100).lean());
  }));
  r.get('/api/papers/:slug/full', requireTutor, safe(async (req, res) => {
    const p = await Paper.findOne({ slug: String(req.params.slug) }).lean();
    p ? res.json(p) : res.status(404).json({ error: 'Not found' });
  }));
  r.delete('/api/papers/:slug', requireTutor, safe(async (req, res) => {
    await Paper.deleteOne({ slug: String(req.params.slug) });
    res.json({ ok: true });
  }));
  // Public: answers are never sent
  r.get('/api/public/:slug', safe(async (req, res) => {
    const p = await Paper.findOne({ slug: String(req.params.slug) }).lean();
    if (!p) return res.status(404).json({ error: 'This paper was not found' });
    const { kind, title, subject, duration, due } = p;
    res.json({ kind, title, subject, duration, due, items: p.items.map(({ answer, ...q }) => q) });
  }));

  app.use('/exam', r);
};
module.exports.parseAI = parseAI;
