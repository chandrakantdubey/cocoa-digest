import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { config, connected, gw } from './gateway.js';

export const ttsReady = () => connected('deepgram');
mkdirSync('data/audio', { recursive: true });
const inflight = new Map();

const clean = (s = '') => s.replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim();

function script(d) {
  const lines = [`${clean(d.headline || 'Your Cocoa Digest')}.`, clean(d.intro)];
  if (d.trythis) lines.push(`Try this today. ${clean(d.trythis.idea)}`);
  for (const i of d.sections.flatMap((s) => s.items).slice(0, 8)) lines.push(`${clean(i.title)}. ${clean(i.blurb)}`);
  return lines.join(' ').slice(0, 7000);
}

function chunks(text, max = 1800) {
  const out = []; let cur = '';
  for (const sentence of text.match(/[^.!?]+[.!?]*\s*/g) || [text]) {
    if ((cur + sentence).length > max) { if (cur) out.push(cur); cur = sentence.slice(0, max); } else cur += sentence;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

async function speak(text) {
  const r = await fetch(`${gw('deepgram')}/v1/speak?model=${encodeURIComponent(config.voice)}&encoding=mp3`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }), signal: AbortSignal.timeout(120000),
  });
  if (!r.ok) throw new Error(`Deepgram: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return Buffer.from(await r.arrayBuffer());
}

// Generate once per digest, then serve the cached file.
export function digestAudio(d) {
  if (!ttsReady()) return Promise.reject(new Error('Deepgram connector is not set up'));
  const file = `data/audio/${Number(d.id)}.mp3`;
  if (existsSync(file)) return Promise.resolve(readFileSync(file));
  if (!inflight.has(d.id)) {
    inflight.set(d.id, (async () => {
      const parts = [];
      for (const c of chunks(script(d))) parts.push(await speak(c));
      const buf = Buffer.concat(parts);
      writeFileSync(file, buf);
      return buf;
    })().finally(() => inflight.delete(d.id)));
  }
  return inflight.get(d.id);
}
