import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';

mkdirSync('data', { recursive: true });
const db = new DatabaseSync('data/digest.db');
db.exec(`
CREATE TABLE IF NOT EXISTS digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  model TEXT,
  intro TEXT,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS seen (url TEXT PRIMARY KEY, seen_at TEXT NOT NULL);
`);

export const saveDigest = (d) =>
  db.prepare('INSERT INTO digests (created_at, model, intro, body) VALUES (?,?,?,?)')
    .run(new Date().toISOString(), d.model, d.intro, JSON.stringify({ sections: d.sections, headline: d.headline, trythis: d.trythis })).lastInsertRowid;

const parse = (r) => {
  if (!r) return r;
  const b = JSON.parse(r.body);
  return { ...r, ...(Array.isArray(b) ? { sections: b } : b) };
};
export const latestDigest = () => parse(db.prepare('SELECT * FROM digests ORDER BY id DESC LIMIT 1').get());
export const getDigest = (id) => parse(db.prepare('SELECT * FROM digests WHERE id=?').get(id));
export const listDigests = () => db.prepare('SELECT id, created_at, model FROM digests ORDER BY id DESC LIMIT 30').all();

export const isSeen = (url) => !!db.prepare('SELECT 1 FROM seen WHERE url=?').get(url);
export const markSeen = (urls) => {
  const st = db.prepare('INSERT OR IGNORE INTO seen (url, seen_at) VALUES (?,?)');
  const now = new Date().toISOString();
  for (const u of urls) st.run(u, now);
};
