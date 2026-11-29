'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/core/db');
const { Bus } = require('../src/core/events');
const { DictationHistory } = require('../src/dictation/history');
const { FixStore } = require('../src/dictation/fixes');

function rig() {
  const db = open(':memory:'), bus = new Bus(), events = [];
  bus.subscribe((e) => events.push(e.type));
  let t = 1000;
  const fixes = new FixStore({ db, bus });
  return { db, events, fixes, h: new DictationHistory({ db, bus, fixes, now: () => (t += 10) }) };
}

test('history: add, list newest first, count, paginate', () => {
  const { h, events } = rig();
  for (let i = 1; i <= 5; i++) h.add({ text: `note number ${i}`, durationMs: 1200, app: 'Notes', pasted: i % 2 === 1, pasteMethod: 'xtest' });
  assert.equal(h.add({ text: '   ' }), null);
  const page = h.list({ limit: 2 });
  assert.deepEqual(page.items.map((x) => x.text), ['note number 5', 'note number 4']);
  assert.equal(page.more, true);
  assert.equal(page.total, 5);
  const next = h.list({ limit: 2, before: page.items[1].id });
  assert.deepEqual(next.items.map((x) => x.text), ['note number 3', 'note number 2']);
  assert.equal(h.list({ limit: 10 }).more, false);
  assert.ok(events.includes('dictations.changed'));
  assert.equal(page.items[0].pasted, true);
  assert.equal(page.items[0].app, 'Notes');
});

test('history: search ignores accents and case, matches a prefix', () => {
  const { h } = rig();
  h.add({ text: 'Reunião com a Ana sobre o orçamento' });
  h.add({ text: 'buy milk' });
  assert.deepEqual(h.list({ q: 'reuniao' }).items.map((x) => x.text), ['Reunião com a Ana sobre o orçamento']);
  assert.equal(h.list({ q: 'orça' }).items.length, 1);
  assert.equal(h.list({ q: 'zzz' }).items.length, 0);
  assert.equal(h.list({ q: '"*(' }).items.length, 0);   // punctuation is not search syntax
});

test('history: an edit is kept, found by its new words, and teaches a correction', () => {
  const { h, fixes } = rig();
  const a = h.add({ text: 'open whisper brain now' });
  const b = h.update(a.id, 'open WhisperBrain now');
  assert.equal(b.text, 'open WhisperBrain now');
  assert.equal(b.rawText, 'open whisper brain now');
  assert.ok(b.editedAt);
  assert.equal(h.list({ q: 'whisperbrain' }).items.length, 1);
  assert.equal(h.list({ q: 'whisper brain' }).items.length, 0);   // the old words left the index
  assert.deepEqual(fixes.active().map((f) => f.to), ['WhisperBrain']);
  assert.throws(() => h.update(a.id, '  '), /empty/);
  assert.equal(h.update(999, 'x'), null);
});

test('history: remove and clear', () => {
  const { h, db } = rig();
  const a = h.add({ text: 'one' }); h.add({ text: 'two' });
  assert.equal(h.remove(a.id), true);
  assert.equal(h.remove(a.id), false);
  assert.equal(h.list({ q: 'one' }).items.length, 0);
  assert.equal(h.clear(), 1);
  assert.equal(h.count(), 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM dictation_fts WHERE dictation_fts MATCH 'two'").get().n, 0);
});
