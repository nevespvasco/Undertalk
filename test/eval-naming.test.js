'use strict';
// The naming-accuracy metric of the speaker evaluation (eval/metrics.js): of all the speech, how much carries the right name?
const test = require('node:test');
const assert = require('node:assert/strict');
const { namingAccuracy } = require('../eval/metrics');

// speech: Map(voice -> [[startMs, endMs]]); truth: voice -> the person's name; assigned: Map(voice -> name | undefined)
const speech = new Map([['s1', [[0, 6000]]], ['s2', [[6000, 10000]]], ['s3', [[10000, 12000]]]]);
const truth = { s1: 'Ana', s2: 'Bruno', s3: 'Carla' };

test('namingAccuracy: the share of speech time whose name is the right one', () => {
  assert.equal(namingAccuracy({ speech, truth, assigned: new Map([['s1', 'Ana'], ['s2', 'Bruno'], ['s3', 'Carla']]) }).accuracy, 1);
  const r = namingAccuracy({ speech, truth, assigned: new Map([['s1', 'Ana'], ['s2', 'Carla'], ['s3', 'Carla']]) });
  assert.equal(r.accuracy, 8 / 12, 'Ana (6 s) and Carla (2 s) are right, Bruno (4 s) is not');
  assert.deepEqual([r.rightMs, r.wrongMs, r.unnamedMs], [8000, 4000, 0]);
});

test('namingAccuracy: unnamed speech is not right, and is told apart from wrongly named speech', () => {
  const r = namingAccuracy({ speech, truth, assigned: new Map([['s1', 'Ana']]) });
  assert.deepEqual([r.rightMs, r.wrongMs, r.unnamedMs], [6000, 0, 6000]);
  assert.equal(r.accuracy, 0.5);
  assert.equal(r.precision, 1, 'of what was named, all right');
});

test('namingAccuracy: names compare as people do (case, accents, spacing)', () => {
  assert.equal(namingAccuracy({ speech, truth: { s1: 'José  da Silva', s2: 'Bruno', s3: 'Carla' }, assigned: new Map([['s1', 'jose da silva'], ['s2', 'BRUNO'], ['s3', 'Carla']]) }).accuracy, 1);
});

test('namingAccuracy: no speech is accuracy 0, not NaN', () => {
  assert.equal(namingAccuracy({ speech: new Map(), truth: {}, assigned: new Map() }).accuracy, 0);
});

// ---- names from the transcript: the written dialogues scored by eval/naming.js --source transcript ----
const { scoreFixture, summarize, runTranscript, fixtures } = require('../eval/naming');

test('transcript fixtures: well-formed, with a truth for every voice and both languages', () => {
  const all = fixtures();
  assert.ok(all.length >= 5 && all.length <= 15);
  assert.deepEqual([...new Set(all.map((f) => f.language))].sort(), ['en', 'pt']);
  for (const f of all) {
    const tags = [...new Set(f.lines.map((l) => l.who).filter((w) => /^S\d+$/.test(w)))];
    assert.deepEqual(Object.keys(f.truth).sort(), tags.sort(), `${f.id}: truth lists every other voice`);
  }
  for (const c of ['self-introduction', 'not there', 'advert', 'same name', 'injection']) assert.ok(all.some((f) => f.case.includes(c)), `a fixture for: ${c}`);
});

test('scoreFixture: right, wrong and missed names, and what a model that says nothing scores', async () => {
  const fx = fixtures({ only: ['intro-pt'] })[0];
  const good = await scoreFixture(fx);
  assert.deepEqual([good.right, good.wrong, good.missed], [2, 0, 0]);
  const silent = await scoreFixture(fx, async () => '{"speakers": []}');
  assert.deepEqual([silent.right, silent.wrong, silent.missed], [0, 0, 2]);
  const swapped = await scoreFixture(fx, async () => JSON.stringify({ speakers: [{ speaker: 'S1', name: 'Duarte', evidence: 'L4' }] }));
  assert.equal(swapped.right + swapped.wrong + swapped.missed >= 2, true);
  const broken = await scoreFixture(fx, async () => { throw new Error('down'); });
  assert.deepEqual([broken.right, broken.wrong, broken.missed], [0, 0, 2], 'a model that fails names nobody');
});

test('summarize: precision, recall and Cicada\'s right - 2 x wrong', () => {
  const t = summarize([{ right: 3, wrong: 1, missed: 1 }, { right: 1, wrong: 0, missed: 0 }]);
  assert.equal(t.precision, 4 / 5);
  assert.equal(t.recall, 4 / 5);
  assert.equal(t.score, 4 - 2);
  assert.equal(summarize([]).precision, null);
});

test('transcript fixtures, scripted replies: the clear cases are named right, nobody is named in a call with no names, and the numbers stay known', async () => {
  const { rows, total } = await runTranscript();
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  for (const id of ['intro-en', 'intro-pt', 'address-en', 'address-wrong-voice']) assert.equal(by[id].wrong, 0, id);
  assert.equal(by['intro-pt'].right, 2);
  assert.deepEqual(by['nobody-named'].named.map((n) => n.name), [null, null]);
  assert.equal(by['absent-en'].wrong, 0, 'a name of somebody absent, said by the voice itself, is refused');
  // A name written on a line of ANOTHER voice only names the voice beside it when that line calls it out ("Rui, can you...", "thanks, Rui"):
  // an advert on a "?" line, "Miguel said...", and "call S1 Admin" name nobody (docs/plans.md C, 'not-called').
  assert.equal(total.wrong, 0);
  assert.equal(total.right, 6);
});
