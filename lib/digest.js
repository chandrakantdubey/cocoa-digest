import { fetchAll } from './feeds.js';
import { chat } from './llm.js';
import { saveDigest, isSeen, markSeen } from './db.js';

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

  const list = fresh.map((it, n) => `${n}. [${it.source}] ${it.title} :: ${it.snippet}`).join('\n');
  const prompt = `You curate a daily research digest for someone interested in: ${config.topics.join(', ')}.
Below are numbered items. Pick the 12 or fewer most relevant and interesting, group them into 2 to 4 sections with short headings, and write a one-sentence blurb per item saying why it matters.
Strict rule: use ONLY facts present in the item's title and description. Never invent features, quotes, or claims. If an item has little detail (for example only a title and a points count), write a short blurb that restates what the title says and why it might interest this reader, without adding specifics.
Also write a warm two-sentence "intro" with a light holiday cocoa flavor.
Respond with ONLY JSON, no markdown fences, in this shape:
{"intro":"...","sections":[{"heading":"...","items":[{"id":0,"blurb":"..."}]}]}

ITEMS:
${list}`;

  let model, sections, intro;
  try {
    const res = await chat(config.models, [{ role: 'user', content: prompt }], (t) => {
      const j = extractJson(t);
      if (!Array.isArray(j.sections) || !j.sections.length) throw new Error('bad shape');
      return j;
    });
    model = res.model;
    intro = res.out.intro;
    sections = res.out.sections.map((s) => ({
      heading: s.heading,
      items: (s.items || []).filter((i) => fresh[i.id]).map((i) => ({ ...fresh[i.id], blurb: i.blurb })),
    })).filter((s) => s.items.length);
  } catch (e) {
    console.error('[digest] LLM failed, using plain list:', e.message);
    model = 'none (plain list)';
    intro = 'The cocoa machine is out of marshmallows, so here is the unsorted list.';
    sections = [{ heading: 'Fresh finds', items: fresh.slice(0, 15).map((i) => ({ ...i, blurb: i.snippet })) }];
  }

  const used = sections.flatMap((s) => s.items.map((i) => i.url));
  markSeen(used);
  const id = saveDigest({ model, intro, sections });
  return { id, model };
}
