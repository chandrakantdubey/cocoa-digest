import { safeFetch } from './net.js';
const UA = 'cocoa-digest/1.0 (+https://fly.io)';
const decode = (s = '') =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
   .replace(/<[^>]+>/g, ' ')
   .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
   .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
   .replace(/\s+/g, ' ').trim();
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
};

async function get(url) {
  const r = await safeFetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.text();
}

async function fetchRss(src) {
  const xml = await get(src.url);
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  return blocks.slice(0, src.cap || 5).map((b) => {
    const href = b.match(/<link[^>]*href="([^"]+)"/i);
    return {
      source: src.name,
      title: decode(tag(b, 'title')),
      url: href ? href[1] : decode(tag(b, 'link')),
      snippet: decode(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content')).slice(0, 300),
    };
  }).filter((i) => i.title && i.url);
}

async function fetchHn(src) {
  const j = JSON.parse(await get('https://hn.algolia.com/api/v1/search?tags=' + (src.tags || 'front_page') + '&hitsPerPage=' + (src.cap || 7) * 2));
  return j.hits.filter((h) => h.title).slice(0, src.cap || 7).map((h) => ({
    source: src.name,
    title: h.title,
    url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
    snippet: `${h.points} points, ${h.num_comments} comments`,
  }));
}

export async function fetchAll(sources) {
  const results = await Promise.allSettled(
    sources.map((s) => (s.type === 'hn' ? fetchHn(s) : fetchRss(s))),
  );
  const items = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') items.push(...r.value);
    else console.error(`[feeds] ${sources[i].name} failed: ${r.reason.message}`);
  });
  return items;
}

// Fetch a readable excerpt of an article so summaries rest on real text.
export async function fetchExcerpt(url, max = 1500) {
  try {
    const r = await safeFetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok || !/html|text/.test(r.headers.get('content-type') || '')) return '';
    let html = (await r.text()).slice(0, 400000);
    html = html.replace(/<(script|style|nav|header|footer|aside|svg)[\s\S]*?<\/\1>/gi, ' ');
    const paras = (html.match(/<p[\s>][\s\S]*?<\/p>/gi) || []).map(decode).filter((p) => p.length > 60);
    return paras.join(' ').slice(0, max);
  } catch { return ''; }
}
