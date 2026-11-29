'use strict';
// "Learn how I speak": the pairs heard -> meant that a person's own edits teach, and the code that finds and applies them.
// learn() and apply() are pure; FixStore keeps the pairs (table dictation_fixes).

const MAX_SIDE_WORDS = 3;      // a replacement of more than this many words is a rewrite, not a mis-hearing
const MAX_HUNKS = 3;           // an edit that touches more places than this is a rewrite too
const MAX_CHANGED = 0.5;       // ... and so is one that changes more than half the words
const MAX_LEN = 80;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

const words = (t) => String(t || '').match(WORD) || [];
const keyOf = (s) => words(s).join(' ').toLowerCase();
const lettersOf = (s) => String(s).replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

function editDistance(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

// Longest common subsequence of two word lists -> the stretches where they differ, as { from: [...], to: [...] }.
function hunks(a, b) {
  const n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0, cur = null;
  const flush = () => { if (cur) { out.push(cur); cur = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { flush(); i++; j++; continue; }
    cur ||= { from: [], to: [] };
    if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) cur.from.push(a[i++]);
    else cur.to.push(b[j++]);
  }
  flush();
  return out;
}

// What an edit teaches. [{ from, to, confident }]: a replacement of a few words by a few words. `confident` = it looks like
// a mis-heard name or term (sounds alike, is joined or split, gains a capital or digit), so it is used at once; the others
// (a different word altogether) wait until the same edit is made twice, so one reworded sentence never becomes a rule.
function learn(raw, edited) {
  const a = words(raw), b = words(edited);
  if (!a.length || !b.length) return [];
  const hs = hunks(a, b);
  if (!hs.length || hs.length > MAX_HUNKS) return [];
  const rewrite = hs.reduce((n, h) => n + Math.max(h.from.length, h.to.length), 0) / Math.max(a.length, b.length) > MAX_CHANGED;   // most of it changed: only a mis-heard term counts
  const out = [];
  for (const h of hs) {
    if (!h.from.length || !h.to.length || h.from.length > MAX_SIDE_WORDS || h.to.length > MAX_SIDE_WORDS) continue;
    const from = h.from.join(' '), to = h.to.join(' ');
    if (from === to || from.length > MAX_LEN || to.length > MAX_LEN) continue;
    const fl = lettersOf(from), tl = lettersOf(to);
    if (fl.length < 2 || !tl.length) continue;
    // one short word swapped for another ("a" -> "o") is wording, not recognition
    if (h.from.length === 1 && h.to.length === 1 && fl.length < 4 && fl !== tl) continue;
    const shaped = /[\p{Lu}\d]/u.test(to.slice(1)) || (/^\p{Lu}/u.test(to) && !/^\p{Lu}/u.test(from));
    const alike = fl === tl || editDistance(fl, tl) / Math.max(fl.length, tl.length) <= 0.34;
    const confident = alike || (shaped && h.from.length > 1);
    if (rewrite && !confident) continue;
    out.push({ from, to, confident });
  }
  return out;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The text with every active pair applied: whole words only, case does not matter for what was heard, longer pairs first.
// Returns { text, used: [fixId...] }.
function apply(text, fixes) {
  let out = String(text || '');
  const used = [];
  for (const f of [...fixes].sort((x, y) => y.from.length - x.from.length)) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${f.from.split(/\s+/).map(esc).join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu');
    let hit = false;
    out = out.replace(re, () => { hit = true; return f.to; });
    if (hit && f.id != null) used.push(f.id);
  }
  return { text: out, used };
}

const invalid = (m) => Object.assign(new Error(m), { status: 400 });

class FixStore {
  constructor({ db, bus }) { this.db = db; this.bus = bus; }
  changed() { this.bus?.publish('dictation.fixes.changed', {}); }

  list() {
    return this.db.prepare('SELECT id, from_text AS "from", to_text AS "to", seen, hits, active, source, created_at AS createdAt FROM dictation_fixes ORDER BY active DESC, hits DESC, id DESC')
      .all().map((r) => ({ ...r, active: !!r.active }));
  }
  active() { return this.list().filter((f) => f.active); }

  // By hand: heard -> meant, active at once.
  add(from, to) {
    from = String(from ?? '').trim(); to = String(to ?? '').trim();
    const key = keyOf(from);
    if (!key || !to) throw invalid('Write what is heard and what it should be.');
    if (from.length > MAX_LEN || to.length > MAX_LEN) throw invalid('Too long.');
    if (key === keyOf(to) && from === to) throw invalid('Both sides are the same.');
    this.db.prepare(`INSERT INTO dictation_fixes (from_text, from_key, to_text, seen, active, source, created_at) VALUES (?, ?, ?, 1, 1, 'manual', ?)
      ON CONFLICT(from_key) DO UPDATE SET to_text = excluded.to_text, from_text = excluded.from_text, active = 1, source = 'manual'`).run(from, key, to, Date.now());
    this.changed();
    return this.list().find((f) => keyOf(f.from) === key);
  }

  remove(id) { const ok = this.db.prepare('DELETE FROM dictation_fixes WHERE id = ?').run(Number(id)).changes > 0; if (ok) this.changed(); return ok; }

  // From an edited dictation. The same pair seen again, or one that looks like a mis-heard term, becomes active.
  learnFrom(raw, edited) {
    const found = learn(raw, edited);
    const now = Date.now();
    for (const f of found) {
      const key = keyOf(f.from);
      const cur = this.db.prepare('SELECT id, to_text, seen, source FROM dictation_fixes WHERE from_key = ?').get(key);
      if (cur?.source === 'manual') continue;   // what was written by hand is not overruled by an edit
      if (!cur) this.db.prepare("INSERT INTO dictation_fixes (from_text, from_key, to_text, seen, active, source, created_at) VALUES (?, ?, ?, 1, ?, 'learned', ?)").run(f.from, key, f.to, f.confident ? 1 : 0, now);
      else if (cur.to_text === f.to) this.db.prepare('UPDATE dictation_fixes SET seen = seen + 1, active = 1 WHERE id = ?').run(cur.id);
      else this.db.prepare('UPDATE dictation_fixes SET to_text = ?, seen = 1, active = ? WHERE id = ?').run(f.to, f.confident ? 1 : 0, cur.id);
    }
    if (found.length) this.changed();
    return found;
  }

  hit(ids) {
    if (!ids?.length) return;
    const st = this.db.prepare('UPDATE dictation_fixes SET hits = hits + 1 WHERE id = ?');
    for (const id of ids) st.run(id);
  }
}

module.exports = { learn, apply, hunks, keyOf, FixStore, MAX_LEN };
