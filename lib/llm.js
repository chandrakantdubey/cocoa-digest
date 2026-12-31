// Calls OpenRouter through the Sprites connector gateway. No API key exists on this Sprite.
const BASE = process.env.GATEWAY_URL ||
  'http://sprite.internal/v1/gateway/openrouter/dsx8rHRzLz4mw6C8QZJurA/v1';

async function once(model, messages) {
  const r = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages, temperature: 0.3 }),
    signal: AbortSignal.timeout(150000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`${model}: ${r.status} ${j.error?.message || ''}`.trim());
  const text = j.choices?.[0]?.message?.content;
  if (!text) throw new Error(`${model}: empty response`);
  return text;
}

export async function chat(models, messages, validate = (t) => t) {
  const errors = [];
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const out = validate(await once(model, messages));
        return { model, out };
      } catch (e) {
        errors.push(e.message);
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
  }
  throw new Error('All models failed: ' + errors.join(' | '));
}
