'use strict';
// How alike two short texts are, for grouping ideas and for bringing an old idea back (docs/adr/0008-idea-groups.md).
// Two ways, the same answer shape (a number from 0 to 1, higher is more alike):
//   words       offline: content words (stop words out, plurals folded), weighted by how rare they are among the texts compared
//               (tf-idf), cosine. English and Portuguese, like topics (src/knowledge/keyphrases.js). Crude on purpose: it finds ideas that
//               share their key words, and the person decides.
//   embeddings  when an embedding server on THIS computer is set (the caller decides, src/server/app.js): cosine of unit vectors.
// Pure: no database, no network. The caller passes the texts and, optionally, vectors made for them.
const kp = require('../knowledge/keyphrases');

const WORDS_GROUP = 0.45;       // two ideas this alike say the same thing (words)
const WORDS_BACK = 0.35;        // an old idea this alike to what is going on now is worth showing again (words)
const VECTOR_GROUP = 0.8;       // the same, for embeddings
const VECTOR_BACK = 0.7;

const stem = (w) => (w.length > 4 ? kp.phraseKey(w) : w);

// the terms of a text: its content-word stems
function terms(text) {
  const words = kp.fold(String(text || '')).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !kp.STOP.has(w) && !/^\d+$/.test(w)).map(stem);
  const out = new Map();
  const add = (k) => out.set(k, (out.get(k) || 0) + 1);
  words.forEach(add);
  return out;
}

// idf over the texts being compared, so a word every idea shares ("app") counts for little and a rare one ("offline") for a lot
function weigh(termMaps) {
  const df = new Map();
  for (const m of termMaps) for (const k of m.keys()) df.set(k, (df.get(k) || 0) + 1);
  const n = termMaps.length;
  return termMaps.map((m) => {
    const v = new Map();
    let norm = 0;
    for (const [k, c] of m) { const w = (1 + Math.log(c)) * (1 + Math.log((n + 1) / df.get(k))); v.set(k, w); norm += w * w; }
    return { v, norm: Math.sqrt(norm) };
  });
}
function cosineWords(a, b) {
  if (!a.norm || !b.norm) return 0;
  let dot = 0;
  const [small, big] = a.v.size < b.v.size ? [a.v, b.v] : [b.v, a.v];
  for (const [k, w] of small) { const o = big.get(k); if (o) dot += w * o; }
  return dot / (a.norm * b.norm);
}
function cosineVectors(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length && i < b.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

// -> { score(i, j), mode: 'words' | 'embeddings', group, back } for the given texts. `vectors` (one per text, same order) switches to embeddings.
function comparer(texts, vectors = null) {
  if (vectors && vectors.length === texts.length && vectors.every((v) => v && v.length)) {
    return { mode: 'embeddings', group: VECTOR_GROUP, back: VECTOR_BACK, score: (i, j) => cosineVectors(vectors[i], vectors[j]) };
  }
  const w = weigh(texts.map(terms));
  return { mode: 'words', group: WORDS_GROUP, back: WORDS_BACK, score: (i, j) => cosineWords(w[i], w[j]) };
}

// Groups of alike texts: the connected pieces of "alike enough" (at least `min` members, at most `max`), as lists of indexes.
// `apart(i, j)` says two must never be joined (the person said they are not the same).
function clusters(texts, { vectors = null, apart = () => false, min = 2, max = 20, threshold } = {}) {
  const cmp = comparer(texts, vectors);
  const limit = threshold ?? cmp.group;
  const parent = texts.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const pairs = [];
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) { const s = cmp.score(i, j); if (s >= limit && !apart(i, j)) pairs.push([s, i, j]); }
  pairs.sort((a, b) => b[0] - a[0]);   // the strongest links first, so a size cap keeps the closest ones together
  const size = new Map();
  for (const [, i, j] of pairs) {
    const a = find(i), b = find(j);
    if (a === b) continue;
    const members = (size.get(a) || 1) + (size.get(b) || 1);
    if (members > max) continue;
    // every member of one side must be allowed with every member of the other
    const side = (r) => texts.map((_, k) => k).filter((k) => find(k) === r);
    const A = side(a), B = side(b);
    if (A.some((x) => B.some((y) => apart(x, y)))) continue;
    parent[a] = b; size.set(b, members);
  }
  const groups = new Map();
  texts.forEach((_, i) => { const r = find(i); (groups.get(r) || groups.set(r, []).get(r)).push(i); });
  return [...groups.values()].filter((g) => g.length >= min);
}

module.exports = { terms, comparer, clusters, WORDS_GROUP, WORDS_BACK, VECTOR_GROUP, VECTOR_BACK };
