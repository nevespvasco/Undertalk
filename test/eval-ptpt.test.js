'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { coverage, report, isPtPt, PT_PREFIX } = require('../eval/ptpt');

const rec = (name, secs, channels, speakers) => ({ name, seconds: secs, channels, speakers });

test('only recordings named pt-pt-* belong to the PT-PT set', () => {
  assert.equal(PT_PREFIX, 'pt-pt-');
  assert.ok(isPtPt('pt-pt-call-1'));
  assert.ok(!isPtPt('ami-IS1009a'));
  assert.ok(!isPtPt('libri-call'));
});

test('coverage tells what the PT-PT set still lacks against the issue\'s bar', () => {
  const none = coverage([]);
  assert.equal(none.ok, false);
  assert.ok(none.missing.length >= 3);
  const full = coverage([
    rec('pt-pt-a', 900, ['mic', 'system'], 3), rec('pt-pt-b', 900, ['mic', 'system'], 4), rec('pt-pt-c', 900, ['system'], 3),
    rec('pt-pt-d', 900, ['system'], 5), rec('pt-pt-e', 900, ['mic'], 3),
  ]);
  assert.equal(full.ok, true);
  assert.equal(full.hours, 1.25);
  const short = coverage([rec('pt-pt-a', 1200, ['mic', 'system'], 3), rec('pt-pt-b', 1200, ['system'], 3)]);
  assert.equal(short.ok, false);
  assert.match(short.missing.join(' '), /hour/);
  assert.match(short.missing.join(' '), /5 conversations/);
  const oneKind = coverage(Array.from({ length: 5 }, (_, i) => rec(`pt-pt-${i}`, 1000, ['system'], 3)));
  assert.match(oneKind.missing.join(' '), /two-channel/);
});

test('report averages per config over the PT-PT recordings only, weighted by reference words', () => {
  const row = (recording, config, refWords, o) => ({ recording, config, refWords, wer: 0.2, cpwer: o.cp, orcwer: o.orc, wder: 0.1, overlapLoss: o.loss });
  const results = [
    row('pt-pt-a', 'online', 100, { cp: 0.5, orc: 0.4, loss: { overlapShareTime: 0.1, overlapShareWords: 0.1, overlapWords: 10, lostWords: 4, misattributedWords: 2 } }),
    row('pt-pt-b', 'online', 300, { cp: 0.3, orc: 0.2, loss: { overlapShareTime: 0.05, overlapShareWords: 0.05, overlapWords: 15, lostWords: 3, misattributedWords: 3 } }),
    row('ami-IS1009a', 'online', 999, { cp: 0.9, orc: 0.9, loss: { overlapShareTime: 0, overlapShareWords: 0, overlapWords: 0, lostWords: 0, misattributedWords: 0 } }),
  ];
  const r = report(results);
  assert.deepEqual(r.map((x) => x.config), ['online']);
  assert.equal(r[0].recordings, 2);
  assert.ok(Math.abs(r[0].cpwer - (0.5 * 100 + 0.3 * 300) / 400) < 1e-9);
  assert.ok(Math.abs(r[0].orcwer - (0.4 * 100 + 0.2 * 300) / 400) < 1e-9);
  assert.equal(r[0].overlapWords, 25);
  assert.ok(Math.abs(r[0].lostShare - 7 / 25) < 1e-9);
  assert.ok(Math.abs(r[0].misattributedShare - 5 / 25) < 1e-9);
});
