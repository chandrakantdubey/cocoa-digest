import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { buildDigest } from './lib/digest.js';
import { chat } from './lib/llm.js';
import { config, connected } from './lib/gateway.js';
import { assertPublic } from './lib/net.js';
import { mailReady, sendDigest } from './lib/mail.js';
import { ttsReady, digestAudio } from './lib/tts.js';
import { latestDigest, getDigest, listDigests, getSetting, setSetting, addEvent, recentEvents, eventCount } from './lib/db.js';

const css = readFileSync(new URL('./public/style.css', import.meta.url));
const PORT = process.env.PORT || 3000;
const COOLDOWN_MS = 10 * 60 * 1000;

// Owner token: created on first start, never printed. Read it with `cat data/admin_token`.
mkdirSync('data', { recursive: true });
if (!existsSync('data/admin_token')) writeFileSync('data/admin_token', crypto.randomBytes(24).toString('hex'), { mode: 0o600 });
const TOKEN = readFileSync('data/admin_token', 'utf8').trim();
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isAdmin = (req) => {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)cd_admin=([a-f0-9]+)/);
  return !!m && same(m[1], TOKEN);
};

// Effective config: file defaults, overridden by what the owner saved in /admin.
const cfg = () => ({
  ...config,
  topics: getSetting('topics', config.topics),
  sources: [...config.sources, ...getSetting('feeds', []).map((f) => ({ name: f.name, type: 'rss', url: f.url, cap: 4 }))],
});

let running = false, lastRun = 0, lastError = '', lastEmailed = 0;
const askLog = [];
const ASK_LIMIT = 20; // per hour for the whole app, since the URL is public

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? esc(u) : '#');

async function run(scheduled = false) {
  if (running) return false;
  running = true; lastRun = Date.now(); lastError = '';
  try {
    const r = await buildDigest(cfg());
    console.log('[run]', r);
    if (r.id && ttsReady()) digestAudio(getDigest(r.id)).catch((e) => console.error('[tts] pre-render failed', e.message));
    const email = getSetting('email', '');
    if (scheduled && r.id && email && getSetting('emailDaily', false) && mailReady()) {
      await sendDigest(getDigest(r.id), email); lastEmailed = r.id; console.log('[mail] sent', r.id);
    }
  } catch (e) { lastError = e.message; console.error('[run] failed', e); }
  finally { running = false; }
  return true;
}

async function ask(question, admin) {
  const now = Date.now();
  while (askLog.length && now - askLog[0] > 3600e3) askLog.shift();
  if (askLog.length >= ASK_LIMIT) throw new Error('The elves are resting. Try again in a while.');
  const d = latestDigest();
  if (!d) throw new Error('Brew a digest first.');
  askLog.push(now);
  if (admin) addEvent({ type: 'ask', text: question });
  const ctx = d.sections.flatMap((s) => s.items.map((i) => `- ${i.title} (${i.source}, ${i.url}): ${i.blurb}`)).join('\n');
  const { out } = await chat(config.models, [
    { role: 'system', content: "You answer questions about today's digest using ONLY the items below. If the digest does not cover it, say so. Be brief, cite item titles, never invent details.\n\nDIGEST:\n" + ctx },
    { role: 'user', content: question },
  ]);
  return out.trim();
}

function layout(inner, { refresh = false, admin = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="8">' : ''}<title>${esc(config.title)}</title><link rel="stylesheet" href="/style.css"></head><body>
<div class="snow" aria-hidden="true"></div>${inner}</body></html>`;
}

function header(admin) {
  const topics = cfg().topics;
  return `<header><div class="lights" aria-hidden="true">${'<i></i>'.repeat(14)}</div><h1>🎅 ${esc(config.title)} 🦌</h1>
<marquee class="mq" scrollamount="4">🎄 ~*~ SEASON'S GREETINGS FROM YOUR PERSONAL SPRITE ~*~ 🧦 NOW WITH 100% MORE COCOA ☕ ~*~ 🎁</marquee>
<p>Topics: ${topics.map(esc).join(' · ')}</p>
<form method="post" action="/run"><button ${running ? 'disabled' : ''}>Brew a fresh digest</button></form>
<p class="nav"><a href="/admin">${admin ? '⚙ Owner settings' : '🔑 Owner login'}</a></p></header>`;
}

function page(d, admin) {
  const history = listDigests().map((h) => `<a href="/d/${h.id}">${esc(new Date(h.created_at).toUTCString().slice(0, 22))}</a>`).join('');
  const all = d ? d.sections.flatMap((s) => s.items) : [];
  const nice = all.filter((i) => i.vibe !== 'naughty').length;
  const body = d
    ? (d.headline ? `<h2 class="headline">${esc(d.headline)}</h2>` : '')
      + `<p class="intro">${esc(d.intro)}</p>`
      + (all.some((i) => i.vibe) ? `<p class="score">😇 ${nice} nice &nbsp; 😈 ${all.length - nice} naughty</p>` : '')
      + (ttsReady() ? `<div class="listen"><button type="button" id="listen" data-id="${d.id}">🎧 Listen to this digest</button><audio id="player" controls hidden></audio><span id="lmsg"></span></div>` : '')
      + (d.trythis ? `<aside class="try"><b>🛠 Try this today:</b> ${esc(d.trythis.idea)} <a href="${safeUrl(d.trythis.url)}" target="_blank" rel="noopener">(${esc(d.trythis.title)})</a></aside>` : '')
      + d.sections.map((s) => `<section><h2>${esc(s.heading)}</h2>${s.items.map((i) => `
        <article class="${i.vibe === 'naughty' ? 'naughty' : 'nice'}"><a class="out" data-title="${esc(i.title)}" data-source="${esc(i.source)}" href="${safeUrl(i.url)}" rel="noopener" target="_blank">${esc(i.title)}</a>
        <span class="src">${esc(i.source)}</span>${i.vibe ? `<span class="vibe">${i.vibe === 'naughty' ? '😈 Naughty' : '😇 Nice'} · hype ${'🔥'.repeat(i.hype || 1)}</span>` : ''}<p>${esc(i.blurb)}</p></article>`).join('')}</section>`).join('')
      + `<p class="meta">Written by ${esc(d.model)} via OpenRouter, through a Sprites connector.</p>`
    : '<p class="intro">No digest yet. Press the button to brew the first one.</p>';
  const state = running ? '<p class="meta">Brewing...</p>' : lastError ? `<p class="err">${esc(lastError)}</p>` : '';
  const script = `<script>
document.getElementById('ask')?.addEventListener('submit',async e=>{e.preventDefault();const a=document.getElementById('ans');a.textContent='Thinking...';
const r=await fetch('/api/ask',{method:'POST',body:JSON.stringify({question:e.target.q.value})});const j=await r.json();a.textContent=j.answer||j.error;});
document.getElementById('listen')?.addEventListener('click',async e=>{const b=e.target,m=document.getElementById('lmsg'),p=document.getElementById('player');
b.disabled=true;m.textContent=' Recording the elf voice...';const r=await fetch('/audio/'+b.dataset.id+'.mp3');
if(!r.ok){m.textContent=' '+(await r.text());b.disabled=false;return;}p.src=URL.createObjectURL(await r.blob());p.hidden=false;m.textContent='';p.play();});
${admin ? "document.querySelectorAll('a.out').forEach(a=>a.addEventListener('click',()=>navigator.sendBeacon('/api/event',JSON.stringify({title:a.dataset.title,source:a.dataset.source}))));" : ''}
</script>`;
  return layout(`${header(admin)}${state}<main>${body}
${d ? `<section class="ask"><h2>Ask the digest</h2><form id="ask"><input name="q" maxlength="500" placeholder="Which of these matters most for agent builders?" required><button>Ask</button></form><div id="ans" class="answer"></div></section>` : ''}
</main><nav class="history">${history}</nav>${script}`, { refresh: running, admin });
}

function adminPage(msg = '') {
  const feeds = getSetting('feeds', []).map((f) => `${f.name} | ${f.url}`).join('\n');
  const st = (ok, label) => `<li>${ok ? '✅' : '⬜'} ${label}</li>`;
  return layout(`${header(true)}<main class="admin"><h2>Owner settings</h2>${msg ? `<p class="meta">${esc(msg)}</p>` : ''}
<ul class="status">${st(true, 'OpenRouter connector (model)')}${st(ttsReady(), 'Deepgram connector (audio)')}${st(mailReady(), 'Resend connector (email)')}</ul>
<p class="meta">🧠 Memory: ${eventCount()} events recorded (opened links and questions). They tilt the next digest toward your taste.</p>
<form method="post" action="/admin/save">
<label>Topics (one per line)<textarea name="topics" rows="4" maxlength="600">${esc(cfg().topics.join('\n'))}</textarea></label>
<label>Extra RSS or Atom feeds (one per line, <code>Name | https://url</code>, up to 10)<textarea name="feeds" rows="4" maxlength="2000">${esc(feeds)}</textarea></label>
<label>Email for the daily digest<input name="email" type="email" maxlength="200" value="${esc(getSetting('email', ''))}"></label>
<label class="chk"><input name="daily" type="checkbox" ${getSetting('emailDaily', false) ? 'checked' : ''}> Email me every morning's digest</label>
<button>Save</button></form>
<form method="post" action="/admin/send"><button ${mailReady() ? '' : 'disabled'}>📧 Email me the latest digest now</button></form>
<form method="post" action="/logout"><button>Log out</button></form></main>`, { admin: true });
}

const loginPage = (msg = '') => layout(`${header(false)}<main class="admin"><h2>Owner login</h2>${msg ? `<p class="err">${esc(msg)}</p>` : ''}
<p class="meta">The owner token is in <code>data/admin_token</code> on the Sprite.</p>
<form method="post" action="/login"><label>Token<input name="token" type="password" autocomplete="off" required></label><button>Log in</button></form></main>`);

async function body(req, limit = 8000) {
  let raw = '';
  for await (const c of req) { raw += c; if (raw.length > limit) throw Object.assign(new Error('Too large'), { code: 413 }); }
  return raw;
}
const form = async (req) => Object.fromEntries(new URLSearchParams(await body(req)));

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const admin = isAdmin(req);
  const send = (code, type, data, headers = {}) => { res.writeHead(code, { 'content-type': type, ...headers }); res.end(data); };
  const html = (data, code = 200, h = {}) => send(code, 'text/html; charset=utf-8', data, h);
  const redirect = (to, h = {}) => { res.writeHead(303, { location: to, ...h }); res.end(); };
  const json = (o, code = 200) => send(code, 'application/json', JSON.stringify(o));
  try {
    const { method } = req, path = url.pathname;
    if (method === 'GET' && path === '/style.css') return send(200, 'text/css', css);
    if (method === 'GET' && path === '/') return html(page(latestDigest(), admin));
    if (method === 'GET' && path.startsWith('/d/')) {
      const d = getDigest(Number(path.slice(3)));
      return d ? html(page(d, admin)) : send(404, 'text/plain', 'Not found');
    }
    if (method === 'GET' && path === '/api/latest') return json(latestDigest());
    if (method === 'GET' && /^\/audio\/\d+\.mp3$/.test(path)) {
      const d = getDigest(Number(path.match(/\d+/)[0]));
      if (!d) return send(404, 'text/plain', 'Not found');
      try { return send(200, 'audio/mpeg', await digestAudio(d)); }
      catch (e) { console.error('[tts]', e.message); return send(502, 'text/plain', 'Audio failed: ' + e.message.slice(0, 120)); }
    }
    if (method === 'POST' && path === '/run') {
      if (!running && (admin || Date.now() - lastRun > COOLDOWN_MS)) run(false);
      return redirect('/');
    }
    if (method === 'POST' && path === '/api/ask') {
      try {
        const q = String(JSON.parse(await body(req, 4000)).question || '').trim().slice(0, 500);
        if (!q) return json({ error: 'Ask something' }, 400);
        return json({ answer: await ask(q, admin) });
      } catch (e) { return json({ error: e.message }); }
    }
    if (method === 'POST' && path === '/api/event') {
      if (!admin) return send(204, 'text/plain', '');
      const e = JSON.parse(await body(req, 2000));
      addEvent({ type: 'click', title: String(e.title || '').slice(0, 200), source: String(e.source || '').slice(0, 60) });
      return send(204, 'text/plain', '');
    }
    if (path === '/admin' && method === 'GET') return html(admin ? adminPage() : loginPage());
    if (path === '/login' && method === 'POST') {
      const t = String((await form(req)).token || '').trim();
      if (t.length !== TOKEN.length || !same(t, TOKEN)) return html(loginPage('Wrong token.'), 401);
      return redirect('/admin', { 'set-cookie': `cd_admin=${TOKEN}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=2592000` });
    }
    if (path === '/logout' && method === 'POST') return redirect('/', { 'set-cookie': 'cd_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0' });
    if (path.startsWith('/admin/') && method === 'POST') {
      if (!admin) return html(loginPage('Please log in.'), 401);
      const f = await form(req);
      if (path === '/admin/save') {
        const topics = (f.topics || '').split('\n').map((s) => s.trim().slice(0, 60)).filter(Boolean).slice(0, 8);
        const feeds = []; const problems = [];
        for (const line of (f.feeds || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 10)) {
          const [name, u] = line.split('|').map((s) => s.trim());
          try { await assertPublic(u); feeds.push({ name: (name || new URL(u).hostname).slice(0, 40), url: u }); }
          catch (e) { problems.push(`${line.slice(0, 40)}: ${e.message}`); }
        }
        const email = (f.email || '').trim();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.push('Invalid email');
        if (topics.length) setSetting('topics', topics);
        setSetting('feeds', feeds);
        setSetting('email', problems.includes('Invalid email') ? '' : email);
        setSetting('emailDaily', f.daily === 'on');
        return html(adminPage(problems.length ? 'Saved with problems: ' + problems.join('; ') : 'Saved.'));
      }
      if (path === '/admin/send') {
        const email = getSetting('email', ''), d = latestDigest();
        if (!email || !d) return html(adminPage('Save an email address and brew a digest first.'));
        try { await sendDigest(d, email); return html(adminPage('Sent to ' + email)); }
        catch (e) { return html(adminPage('Email failed: ' + e.message)); }
      }
    }
    send(404, 'text/plain', 'Not found');
  } catch (e) {
    console.error(e);
    send(e.code === 413 ? 413 : 500, 'text/plain', e.code === 413 ? 'Too large' : 'Server error');
  }
}).listen(PORT, '0.0.0.0', () => console.log(`Cocoa Digest on :${PORT}`));

// Daily schedule. The Sprite may be asleep at the hour, so also catch up on wake.
setInterval(() => {
  const d = latestDigest();
  const age = d ? Date.now() - new Date(d.created_at).getTime() : Infinity;
  if (new Date().getUTCHours() >= config.dailyHourUtc && age > 20 * 3600 * 1000) run(true);
}, 60 * 1000);
