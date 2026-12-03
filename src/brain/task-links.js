'use strict';
// The same task from two sources shows once (docs/adr/0013-task-dedup.md). The task list stays a view: two tasks that are the same task are
// drawn as ONE row with both sources, and nothing under it is changed or deleted, so a merge can always be split again.
//
//   certain   two tasks point at the same GitHub or Linear issue (a vault line holding the issue's link, a promise Undertalk exported to
//             Linear / GitHub, whose action knows the target). Applied by itself and shown ("also in Linear"). Found again on every look,
//             so nothing is stored for it; a split is stored as a "rejected" pair.
//   proposed  alike words + the same owner + close dates, from different sources. Only ever PROPOSED (Inbox, both texts side by side);
//             accepting stores an "accepted" pair, rejecting a "rejected" one.
// task_links holds only task keys and a verdict, never a word of a task (migration v44).

const DAY = 86_400_000;
const CLOSE_DAYS = 3;          // two dates further apart than this are not the same task
const MIN_SCORE = 0.6;

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ---------- references ----------

// A link to an issue, as the one reference both sides can agree on: github:owner/repo#n (a pull request shares its number space),
// linear:ABC-12. Anything else (a document, a web page) is not a reference: two tasks that merely mention the same page are not the same task.
function refOf(url) {
  const s = String(url || '');
  let m = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/(?:issues|pull)\/(\d+)/i.exec(s);
  if (m) return `github:${m[1]}/${m[2]}#${m[3]}`.toLowerCase();
  m = /^https?:\/\/linear\.app\/[^/\s]+\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)/i.exec(s);
  if (m) return `linear:${m[1].toUpperCase()}`;
  return null;
}

// every reference in a piece of text, once each, in order
function refsIn(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/https?:\/\/[^\s<>)\]"']+/g)) {
    const r = refOf(m[0].replace(/[.,;:!?]+$/, ''));
    if (r && !out.includes(r)) out.push(r);
  }
  return out;
}

// The reference of a task Undertalk exported (the action that made the issue says where it went)
function refOfResult(result) {
  if (!result) return null;
  const r = refOf(result.url);
  if (r) return r;
  return /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(String(result.identifier || '')) ? `linear:${String(result.identifier).toUpperCase()}` : null;
}

const LABEL = { github: 'GitHub', linear: 'Linear' };
// An issue that says it is finished: GitHub closed, Linear in a finished state
const externalDone = (kind, meta) => (kind === 'github' ? String(meta?.state).toLowerCase() === 'closed' : /^(done|completed|closed|shipped|released)$/i.test(String(meta?.state || '').trim()));

// ---------- alike ----------

const STOP = new Set(['the', 'a', 'an', 'to', 'for', 'of', 'and', 'or', 'on', 'in', 'at', 'by', 'with', 'my', 'me', 'it', 'is', 'be', 'do', 'o', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'para', 'por', 'ao', 'e', 'em', 'no', 'na']);
const tokens = (s) => [...new Set(fold(s).split(' ').filter((w) => w.length > 1 && !STOP.has(w)))];
const same = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

// 0..1: how much of the words two texts share (a word and its longer form count as one)
function similar(a, b) { return similarTokens(tokens(a), tokens(b)); }
// the same, over words already taken out of the texts (a caller comparing one text with many does that once per text)
function similarTokens(x, y) {
  if (!x.length || !y.length) return 0;
  const used = new Set();
  let m = 0;
  for (const w of x) { const i = y.findIndex((v, k) => !used.has(k) && same(w, v)); if (i >= 0) { used.add(i); m++; } }
  return m / (x.length + y.length - m);
}

// ---------- the verdicts ----------

class TaskLinks {
  constructor({ db, now = () => Date.now() }) { Object.assign(this, { db, now }); }

  pair(a, b) { return a < b ? [a, b] : [b, a]; }

  // Map('a\nb' -> 'accepted' | 'rejected')
  stored() {
    try { return new Map(this.db.prepare('SELECT a, b, kind FROM task_links').all().map((r) => [`${r.a}\n${r.b}`, r.kind])); } catch { return new Map(); }   // an older database has no table
  }

  verdict(stored, a, b) { return stored.get(this.pair(a, b).join('\n')) || null; }

  set(a, b, kind) {
    const [x, y] = this.pair(a, b);
    this.db.prepare('INSERT INTO task_links (a, b, kind, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (a, b) DO UPDATE SET kind = excluded.kind, created_at = excluded.created_at').run(x, y, kind, this.now());
  }

  // the issues Undertalk has read for these references: [{ ref, kind, label, href, title, done }]
  externals(refs) {
    const out = [];
    for (const ref of new Set(refs)) {
      const [kind, id] = ref.split(/:(.+)/);
      if (!LABEL[kind]) continue;
      let r;
      try {
        r = this.db.prepare(`SELECT i.uri, i.title, i.meta FROM items i JOIN sources s ON s.id = i.source_id
          WHERE s.kind = ? AND s.enabled = 1 AND s.read_level <> 'none' AND i.kind = 'issue' AND i.deleted_at IS NULL AND ${kind === 'github' ? 'lower(i.external_id)' : 'upper(i.external_id)'} = ? LIMIT 1`).get(kind, id);
      } catch { r = null; }
      if (!r) continue;
      let meta = {}; try { meta = JSON.parse(r.meta || '{}'); } catch { /* none */ }
      out.push({ ref, kind, label: LABEL[kind], href: r.uri || '', title: r.title || '', done: externalDone(kind, meta) });
    }
    return out;
  }
}

module.exports = { TaskLinks, refOf, refsIn, refOfResult, similar, similarTokens, tokens, externalDone, CLOSE_DAYS, MIN_SCORE, DAY, fold, LABEL };
