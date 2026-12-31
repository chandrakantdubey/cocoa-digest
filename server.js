import http from 'node:http';
import { readFileSync } from 'node:fs';
import { buildDigest } from './lib/digest.js';
import { chat } from './lib/llm.js';
import { latestDigest, getDigest, listDigests } from './lib/db.js';

const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url)));
const css = readFileSync(new URL('./public/style.css', import.meta.url));
const PORT = process.env.PORT || 3000;
const COOLDOWN_MS = 10 * 60 * 1000;

const askLog = [];
const ASK_LIMIT = 20; // per hour, whole app, since the URL is public
async function ask(question) {
  const now = Date.now();
  while (askLog.length && now - askLog[0] > 3600e3) askLog.shift();
  if (askLog.length >= ASK_LIMIT) throw new Error('The elves are resting. Try again in a while.');
  const d = latestDigest();
  if (!d) throw new Error('Brew a digest first.');
  askLog.push(now);
  const ctx = d.sections.flatMap((s) => s.items.map((i, n) => `- ${i.title} (${i.source}, ${i.url}): ${i.blurb}`)).join('\n');
  const { out } = await chat(config.models, [
    { role: 'system', content: 'You answer questions about today\'s digest using ONLY the items below. If the digest does not cover it, say so. Be brief, cite item titles, never invent details.\n\nDIGEST:\n' + ctx },
    { role: 'user', content: question },
  ]);
  return out.trim();
}

let running = false;
let lastRun = 0;
let lastError = '';

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? esc(u) : '#');

async function run() {
  if (running) return false;
  running = true; lastRun = Date.now(); lastError = '';
  try { console.log('[run]', await buildDigest(config)); }
  catch (e) { lastError = e.message; console.error('[run] failed', e); }
  finally { running = false; }
  return true;
}

function page(d) {
  const history = listDigests().map((h) =>
    `<a href="/d/${h.id}">${esc(new Date(h.created_at).toUTCString().slice(0, 22))}</a>`).join('');
  const all = d ? d.sections.flatMap((s) => s.items) : [];
  const nice = all.filter((i) => i.vibe !== 'naughty').length;
  const body = d
    ? (d.headline ? `<h2 class="headline">${esc(d.headline)}</h2>` : '')
      + `<p class="intro">${esc(d.intro)}</p>`
      + (all.some((i) => i.vibe) ? `<p class="score">😇 ${nice} nice &nbsp; 😈 ${all.length - nice} naughty</p>` : '')
      + (d.trythis ? `<aside class="try"><b>🛠 Try this today:</b> ${esc(d.trythis.idea)} <a href="${safeUrl(d.trythis.url)}" target="_blank" rel="noopener">(${esc(d.trythis.title)})</a></aside>` : '')
      + d.sections.map((s) => `
      <section><h2>${esc(s.heading)}</h2>${s.items.map((i) => `
        <article class="${i.vibe === 'naughty' ? 'naughty' : 'nice'}"><a href="${safeUrl(i.url)}" rel="noopener" target="_blank">${esc(i.title)}</a>
        <span class="src">${esc(i.source)}</span>
        ${i.vibe ? `<span class="vibe">${i.vibe === 'naughty' ? '😈 Naughty' : '😇 Nice'} · hype ${'🔥'.repeat(i.hype || 1)}</span>` : ''}<p>${esc(i.blurb)}</p></article>`).join('')}</section>`).join('')
      + `<p class="meta">Written by ${esc(d.model)} via OpenRouter, through a Sprites connector.</p>`
    : '<p class="intro">No digest yet. Press the button to brew the first one.</p>';
  const state = running ? '<p class="meta">Brewing...</p>' : lastError ? `<p class="err">${esc(lastError)}</p>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${running ? '<meta http-equiv="refresh" content="8">' : ''}<title>${esc(config.title)}</title><link rel="stylesheet" href="/style.css"></head><body>
<div class="snow" aria-hidden="true"></div>
<header><div class="lights" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><h1>🎅 ${esc(config.title)} 🦌</h1><marquee class="mq" scrollamount="4">🎄 ~*~ SEASON'S GREETINGS FROM YOUR PERSONAL SPRITE ~*~ 🧦 NOW WITH 100% MORE COCOA ☕ ~*~ 🎁</marquee><p>Topics: ${config.topics.map(esc).join(' · ')}</p>
<form method="post" action="/run"><button ${running ? 'disabled' : ''}>Brew a fresh digest</button></form>${state}</header>
<main>${body}
${d ? `<section class="ask"><h2>Ask the digest</h2><form id="ask"><input name="q" maxlength="500" placeholder="Which of these matters most for agent builders?" required><button>Ask</button></form><div id="ans" class="answer"></div></section>
<script>document.getElementById('ask').onsubmit=async e=>{e.preventDefault();const a=document.getElementById('ans');a.textContent='Thinking...';
const r=await fetch('/api/ask',{method:'POST',body:JSON.stringify({question:e.target.q.value})});const j=await r.json();a.textContent=j.answer||j.error;};</script>` : ''}</main><nav class="history">${history}</nav></body></html>`;
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, type, data) => { res.writeHead(code, { 'content-type': type }); res.end(data); };
  try {
    if (req.method === 'GET' && url.pathname === '/style.css') return send(200, 'text/css', css);
    if (req.method === 'GET' && url.pathname === '/') return send(200, 'text/html; charset=utf-8', page(latestDigest()));
    if (req.method === 'GET' && url.pathname.startsWith('/d/')) {
      const d = getDigest(Number(url.pathname.slice(3)));
      return d ? send(200, 'text/html; charset=utf-8', page(d)) : send(404, 'text/plain', 'Not found');
    }
    if (req.method === 'GET' && url.pathname === '/api/latest') return send(200, 'application/json', JSON.stringify(latestDigest()));
    if (req.method === 'POST' && url.pathname === '/api/ask') {
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 4000) return send(413, 'application/json', '{"error":"Too long"}'); }
      try {
        const q = String(JSON.parse(raw).question || '').trim().slice(0, 500);
        if (!q) return send(400, 'application/json', '{"error":"Ask something"}');
        return send(200, 'application/json', JSON.stringify({ answer: await ask(q) }));
      } catch (e) { return send(200, 'application/json', JSON.stringify({ error: e.message })); }
    }
    if (req.method === 'POST' && url.pathname === '/run') {
      if (!running && Date.now() - lastRun > COOLDOWN_MS) run();
      res.writeHead(303, { location: '/' }); return res.end();
    }
    send(404, 'text/plain', 'Not found');
  } catch (e) { console.error(e); send(500, 'text/plain', 'Server error'); }
}).listen(PORT, '0.0.0.0', () => console.log(`Cocoa Digest on :${PORT}`));

// Daily schedule. The Sprite may be asleep at the hour, so also catch up on wake.
setInterval(() => {
  const now = new Date();
  const d = latestDigest();
  const age = d ? Date.now() - new Date(d.created_at).getTime() : Infinity;
  if (now.getUTCHours() >= config.dailyHourUtc && age > 20 * 3600 * 1000) run();
}, 60 * 1000);
