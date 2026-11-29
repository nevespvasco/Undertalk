'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { learn, apply, FixStore } = require('../src/dictation/fixes');
const { open } = require('../src/core/db');
const { Bus } = require('../src/core/events');

test('learn: a mis-heard term is a pair that is used at once', () => {
  assert.deepEqual(learn('open whisper brain now', 'open WhisperBrain now'), [{ from: 'whisper brain', to: 'WhisperBrain', confident: true }]);
  const [fix] = learn('send it to ana silva today', 'send it to Ana Silva today');
  assert.equal(fix.from, 'ana silva');
  assert.equal(fix.confident, true);
});

test('learn: rewording and short-word swaps teach nothing certain', () => {
  assert.deepEqual(learn('this is a test', 'this is the test'), []);                 // one short word for another
  assert.deepEqual(learn('i like the red one', 'we prefer something quite different'), []); // a rewrite
  const [w] = learn('we should ship it today', 'we must ship it today');
  assert.equal(w.confident, false);                                                   // a different word: waits for a second time
  assert.deepEqual(learn('same words here', 'same words here'), []);
});

test('apply: whole words only, case-insensitive on what was heard, longest first', () => {
  const fixes = [{ id: 1, from: 'whisper brain', to: 'WhisperBrain' }, { id: 2, from: 'brain', to: 'Brain' }];
  const r = apply('Open Whisper  Brain and the brainstorm', fixes);
  assert.equal(r.text, 'Open WhisperBrain and the brainstorm');
  assert.deepEqual(r.used, [1]);
});

test('FixStore: a doubtful pair becomes active when the same edit is made twice; by hand wins', () => {
  const bus = new Bus(); const events = []; bus.subscribe((e) => events.push(e.type));
  const store = new FixStore({ db: open(':memory:'), bus });
  store.learnFrom('we should ship it today', 'we must ship it today');
  assert.deepEqual(store.active(), []);
  store.learnFrom('we should ship it tomorrow', 'we must ship it tomorrow');
  assert.deepEqual(store.active().map((f) => [f.from, f.to]), [['should', 'must']]);
  store.add('Should', 'shall');
  store.learnFrom('we should go', 'we need go');
  assert.deepEqual(store.active().map((f) => [f.from, f.to]), [['Should', 'shall']]);
  assert.throws(() => store.add('', 'x'), /Write what is heard/);
  assert.ok(events.includes('dictation.fixes.changed'));
  const id = store.list()[0].id;
  assert.equal(store.remove(id), true);
  assert.equal(store.list().length, 0);
});
