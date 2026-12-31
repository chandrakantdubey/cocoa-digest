import { fetchAll, fetchExcerpt } from './feeds.js';
import { chat } from './llm.js';
import { saveDigest, isSeen, markSeen, recentEvents } from './db.js';

function extractJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < 0) throw new Error('no JSON in response');
  return JSON.parse(text.slice(start, end + 1));
}

export async function buildDigest(config) {
  const all = await fetchAll(config.sources);
  const seenUrls = new Set();
  const fresh = all.filter((i) => !seenUrls.has(i.url) && seenUrls.add(i.url) && !isSeen(i.url))
    .slice(0, config.maxItems);
  if (!fresh.length) return { empty: true };

  // Memory: what the owner opened and asked about recently.
  const clicks = recentEvents('click', 15).map((e) => `${e.title} (${e.source})`);
  const asks = recentEvents('ask', 8).map((e) => e.text);
  const history = clicks.length || asks.length
    ? `\nReader history, use it to tilt picks and tone toward their taste but never mention it:\nRecently opened: ${clicks.join('; ') || 'none'}\nRecently asked: ${asks.join('; ') || 'none'}\n` : '';

  // Pass 1: choose the best items by title.
  const list = fresh.map((it, n) => `${n}. [${it.source}] ${it.title}`).join('\n');
  let picks;
  try {
    const r = await chat(config.models, [{ role: 'user', content:
`Reader interests: ${config.topics.join(', ')}.${history}
From the numbered items pick the 12 most interesting, preferring variety across sources and surprising or substantive stories over press releases. Never pick more than 2 from the same source.
Respond with ONLY JSON: {"picks":[3,7,...]}

${list}` }], (t) => {
      const j = extractJson(t);
      const ids = [...new Set(j.picks)].filter((n) => fresh[n]);
      if (ids.length < 4) throw new Error('too few picks');
      return ids.slice(0, 12);
    });
    picks = r.out;
  } catch (e) {
    console.error('[digest] pick pass failed, using first items:', e.message);
    picks = fresh.slice(0, 12).map((_, n) => n);
  }

  // Fetch real article text for the picks, so blurbs rest on the article.
  const chosen = await Promise.all(picks.map(async (n) => {
    const it = fresh[n];
    const isFeedText = it.snippet.length > 120;
    const excerpt = isFeedText ? it.snippet : (await fetchExcerpt(it.url)) || it.snippet;
    return { ...it, excerpt };
  }));

  // Pass 2: write the digest from the real text.
  const items = chosen.map((it, n) => `#${n} [${it.source}] ${it.title}\nTEXT: ${it.excerpt || '(no text available)'}`).join('\n\n');
  const prompt = `You write "Cocoa Digest", a witty daily briefing in the voice of a cheerful, slightly cheeky holiday elf who is also a sharp engineer. Reader interests: ${config.topics.join(', ')}.${history}
Use ONLY facts from each item's TEXT or title. Never invent details. If TEXT is missing, keep the blurb short and say what the title claims.
Group items into 2 to 4 sections with fun short headings. For every item write ONE punchy sentence (max 30 words) that says what it is and why a builder should care. Add:
- "vibe": "nice" if it has real substance (useful, novel, well evidenced), "naughty" if it is hype, fluff, doom, or a red flag.
- "hype": integer 1 to 5, how much hype versus substance (5 = pure hype).
Also write:
- "headline": one spicy line of 12 words or fewer capturing the day.
- "intro": two warm sentences with a light cocoa flavor.
- "trythis": {"id": item number, "idea": "one concrete 20-minute thing the reader could try today"}.
Respond with ONLY JSON:
{"headline":"...","intro":"...","trythis":{"id":0,"idea":"..."},"sections":[{"heading":"...","items":[{"id":0,"blurb":"...","vibe":"nice","hype":2}]}]}

ITEMS:
${items}`;

  let model, sections, intro, headline, trythis;
  try {
    const res = await chat(config.models, [{ role: 'user', content: prompt }], (t) => {
      const j = extractJson(t);
      if (!Array.isArray(j.sections) || !j.sections.length) throw new Error('bad shape');
      return j;
    });
    const j = res.out;
    model = res.model; intro = j.intro; headline = j.headline;
    sections = j.sections.map((s) => ({
      heading: s.heading,
      items: (s.items || []).filter((i) => chosen[i.id]).map((i) => ({
        source: chosen[i.id].source, title: chosen[i.id].title, url: chosen[i.id].url,
        blurb: i.blurb, vibe: i.vibe === 'naughty' ? 'naughty' : 'nice',
        hype: Math.min(5, Math.max(1, Number(i.hype) || 3)),
      })),
    })).filter((s) => s.items.length);
    const t = chosen[j.trythis?.id];
    if (t && j.trythis.idea) trythis = { title: t.title, url: t.url, idea: j.trythis.idea };
  } catch (e) {
    console.error('[digest] write pass failed, using plain list:', e.message);
    model = 'none (plain list)';
    intro = 'The cocoa machine is out of marshmallows, so here is the unsorted list.';
    sections = [{ heading: 'Fresh finds', items: chosen.map((i) => ({ ...i, blurb: i.excerpt.slice(0, 160), vibe: 'nice', hype: 3 })) }];
  }

  markSeen(sections.flatMap((s) => s.items.map((i) => i.url)));
  const id = saveDigest({ model, intro, headline, trythis, sections });
  return { id, model, items: sections.reduce((n, s) => n + s.items.length, 0) };
}
