import { config, connected, gw } from './gateway.js';

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const link = (u) => (/^https?:\/\//i.test(u) ? esc(u) : '#');

export const mailReady = () => connected('resend');

export async function sendDigest(d, to) {
  if (!mailReady()) throw new Error('Resend connector is not set up');
  const items = d.sections.map((s) => `<h3 style="color:#c1121f">${esc(s.heading)}</h3>` + s.items.map((i) =>
    `<p><a href="${link(i.url)}"><b>${esc(i.title)}</b></a> <small>${esc(i.source)} ${i.vibe === 'naughty' ? '😈' : '😇'}</small><br>${esc(i.blurb)}</p>`).join('')).join('');
  const html = `<div style="font-family:Georgia,serif;max-width:600px;margin:auto">
<h1 style="color:#0b6e34">☕ ${esc(d.headline || config.title)}</h1><p><i>${esc(d.intro)}</i></p>
${d.trythis ? `<p style="background:#ffd60a;padding:10px;border-radius:8px"><b>🛠 Try this today:</b> ${esc(d.trythis.idea)}</p>` : ''}
${items}<p><a href="${esc(config.siteUrl)}">Open the full digest</a></p></div>`;
  const text = `${d.headline || config.title}\n\n${d.intro}\n\n` + d.sections.flatMap((s) => s.items.map((i) => `- ${i.title}: ${i.blurb}\n  ${i.url}`)).join('\n');
  const r = await fetch(`${gw('resend')}/emails`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: config.emailFrom, to: [to], subject: `☕ ${d.headline || 'Your Cocoa Digest'}`.slice(0, 150), html, text }),
    signal: AbortSignal.timeout(30000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Resend: ${r.status} ${j.message || j.error?.message || ''}`.trim());
  return j.id;
}
