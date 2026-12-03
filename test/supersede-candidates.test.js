'use strict';
// Supersession.candidates (src/brain/supersede.js) compares every accepted decision with the older ones. /api/state asks for it through the
// Inbox count, on the app's main process, so its cost lands on every start and refresh: it took 98 ms for 300 decisions because it
// read and split the text of the older decision again for every pair. It splits each text once now; what it answers must not change.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Supersession, words } = require('../src/brain/supersede');

const MIN_SHARED = 3, MIN_JACCARD = 0.5;
// the algorithm as it was, kept here as the reference
function reference(sup, limit = 5) {
  const decisions = sup.assertions.list({ state: 'accepted', kind: 'decision', limit: 300 });
  const out = [];
  for (let i = 0; i < decisions.length && out.length < limit; i++) {
    const d = decisions[i], dw = words(d.text);
    if (dw.size < MIN_SHARED) continue;
    for (const e of decisions.slice(i + 1)) {
      if (e.occurredAt >= d.occurredAt || e.supersedes === d.id || d.supersedes === e.id) continue;
      const ew = words(e.text);
      const shared = [...dw].filter((w) => ew.has(w));
      const jac = shared.length / new Set([...dw, ...ew]).size;
      if (shared.length < MIN_SHARED || jac < MIN_JACCARD) continue;
      if (sup.db.prepare('SELECT 1 FROM index_meta WHERE key = ?').get(sup.key(e.id, d.id))) continue;
      out.push({ older: e, newer: d, shared: shared.slice(0, 6), score: Math.round(jac * 100) / 100 });
      break;
    }
  }
  return out;
}

const VOCAB = 'pricing launch hiring budget roadmap vendor contract security review migration database onboarding support quarter customer invoice'.split(' ');
function rng(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296; }
function decisions(n, seed) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const len = 2 + Math.floor(r() * 9);
    const text = Array.from({ length: len }, () => VOCAB[Math.floor(r() * VOCAB.length)]).join(' ');
    // newest first, with some equal times and some links, which the comparison must skip
    return { id: `d${i}`, text, occurredAt: 1_000_000 - Math.floor(i / 7) * 1000, supersedes: r() < 0.05 && i > 0 ? `d${i - 1}` : null };
  });
}
const make = (list, rejected = new Set()) => new Supersession({
  db: { prepare: () => ({ get: (key) => (rejected.has(key) ? { 1: 1 } : undefined) }) },
  assertions: { list: () => list },
});

test('it answers exactly what it answered before, for many random sets of decisions (links, equal times, short texts, rejected pairs)', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const list = decisions(10 + (seed * 7) % 90, seed);
    const sup = make(list, seed % 3 === 0 ? new Set([`supersede:no:d3:d1`, `supersede:no:d5:d2`]) : new Set());
    for (const limit of [1, 5, 50]) assert.deepEqual(sup.candidates(limit), reference(sup, limit), `seed ${seed}, limit ${limit}`);
  }
});

test('the words that are shared come in the newer decision\'s order, at most six', () => {
  const list = [
    { id: 'new', text: 'pricing launch budget roadmap vendor contract security review', occurredAt: 20, supersedes: null },
    { id: 'old', text: 'security review contract vendor roadmap budget launch pricing', occurredAt: 10, supersedes: null },
  ];
  const [c] = make(list).candidates();
  assert.deepEqual(c.shared, words(list[0].text) && [...words(list[0].text)].filter((w) => words(list[1].text).has(w)).slice(0, 6));
  assert.equal(c.shared.length, 6);
  assert.equal(c.score, 1);
});

test('each decision\'s text is read once, not once for every pair (a 300-decision list was 45,000 reads)', () => {
  let reads = 0;
  const list = Array.from({ length: 300 }, (_, i) => ({
    id: `d${i}`, occurredAt: 1_000_000 - i, supersedes: null,
    get text() { reads++; return `decision ${i} wxa${i} wxb${i} wxc${i} wxd${i} wxe${i}`; },   // nothing in common: every pair is looked at
  }));
  const out = make(list).candidates();
  assert.deepEqual(out, []);
  assert.ok(reads <= 2 * list.length, `read ${reads} times for ${list.length} decisions`);
});
