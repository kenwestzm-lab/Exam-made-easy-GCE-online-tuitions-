// One AI call, several providers. If one is busy or out of free quota, the next takes over.
const resting = {};

const PROVIDERS = [
  { name: 'Groq', env: 'GROQ_API_KEY', url: () => process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions',
    vision: () => process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b', text: () => process.env.GROQ_TEXT_MODEL || 'openai/gpt-oss-120b',
    extra: (image) => image ? { reasoning_effort: 'none', max_completion_tokens: 4500 } : { reasoning_effort: 'low', max_completion_tokens: 3500 } },
  { name: 'Gemini', env: 'GEMINI_API_KEY', url: () => process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    vision: () => process.env.GEMINI_MODEL || 'gemini-3.8-flash', text: () => process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    extra: () => ({ reasoning_effort: 'low', max_tokens: 12000 }) }
];

const fail = (status, message, wait) => Object.assign(new Error(message), { status, wait });

async function ask({ prompt, image, max }) {
  const ready = PROVIDERS.filter(p => process.env[p.env]);
  let wait = 0, tooLong = false, last = '';
  for (const p of ready) {
    const left = ((resting[p.name] || 0) - Date.now()) / 1000;
    if (left > 0) { wait = wait ? Math.min(wait, left) : left; continue; }
    try {
      const content = image ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: image } }] : prompt;
      const r = await fetch(p.url(), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + process.env[p.env], 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: image ? p.vision() : p.text(), temperature: 0, response_format: { type: 'json_object' }, messages: [{ role: 'user', content }], ...p.extra(image), ...(max && p.name === 'Groq' ? { max_completion_tokens: max } : {}) }),
        signal: AbortSignal.timeout(90000)
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 429) {
        const s = Number(r.headers.get('retry-after')) || 60;
        resting[p.name] = Date.now() + s * 1000; wait = wait ? Math.min(wait, s) : s;
        console.warn('[ai]', p.name, 'limit reached, resting', s, 's'); continue;
      }
      if (!r.ok) throw new Error(r.status + ' ' + JSON.stringify(d).slice(0, 200));
      const c = d.choices && d.choices[0];
      if (c && c.finish_reason === 'length') { tooLong = true; continue; }
      const text = c && c.message && c.message.content;
      if (!text) throw new Error('empty answer');
      return { text: String(text), provider: p.name };
    } catch (e) { last = p.name + ': ' + e.message; console.warn('[ai]', last); }
  }
  // Text-only jobs can also use the app's other backup AIs (OpenRouter, Cerebras, Mistral)
  if (!image && !process.env.AI_POOL_ONLY) {
    try { return { text: await require('./aiFallback').callAI('Reply with one JSON object only.', prompt, [], 2000), provider: 'backup' }; }
    catch (e) { console.warn('[ai] backup:', e.message); }
  }
  if (!ready.length) throw fail(500, 'No AI key is set on the server (GROQ_API_KEY or GEMINI_API_KEY)');
  if (tooLong) throw fail(422, 'This page has too much text. Upload it as two halves.');
  if (wait) throw fail(429, 'AI limit reached', Math.ceil(wait));
  throw fail(502, 'The AI could not answer. Try again.');
}
module.exports = { ask };
