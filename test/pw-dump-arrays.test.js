'use strict';
// pw-dump prints more than one JSON array when the graph changes while it runs: the full list, and a short one for each object that
// went away ([{ "id": 99, "info": null }]), after it or before it (seen with two applications playing: about 1 dump in 100). JSON.parse
// refuses that, pwDump() (src/platform/linux.js) then answers "nothing", and a capture of one application silently became a capture of
// the whole output: other applications' audio in the transcript. test/live-per-app.test.js flaked on exactly this.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parsePwDump } = require('../src/platform/linux');
const { fixture } = require('./helpers');

const text = fs.readFileSync(fixture('pw-dump.json'), 'utf8');
const objs = JSON.parse(text);
const streams = objs.filter((o) => o.type === 'PipeWire:Interface:Node' && o.info?.props?.['media.class'] === 'Stream/Output/Audio');
const gone = (id) => JSON.stringify([{ id, info: null }], null, 2) + '\n';

test('a normal dump parses as before', () => {
  const p = parsePwDump(text);
  assert.ok(p.sinks.length > 0);
  assert.deepEqual(parsePwDump(objs), p, 'an already parsed list too');
});

test('a removal printed after the list takes that object out of it', () => {
  assert.ok(streams.length > 0, 'the fixture has an application playing');
  const victim = streams[0];
  const before = parsePwDump(text).outputStreams;
  const after = parsePwDump(text + gone(victim.id)).outputStreams;
  assert.equal(after.length, before.length - 1);
  assert.ok(!after.some((s) => s.nodeName === victim.info.props['node.name']), 'the stream that went away is not offered');
});

test('a removal printed before the list (of something not in it) changes nothing', () => {
  assert.deepEqual(parsePwDump(gone(99999) + text), parsePwDump(text));
});

test('several removals, and whitespace between the arrays, are fine', () => {
  const ids = streams.slice(0, 2).map((s) => s.id);
  const p = parsePwDump(`${text}\n\n${gone(ids[0])}  ${gone(ids[1] ?? 99998)}`);
  assert.equal(p.outputStreams.length, Math.max(0, parsePwDump(text).outputStreams.length - ids.length));
});

test('brackets inside strings do not end an array early', () => {
  const tricky = JSON.stringify([{ id: 1, type: 'PipeWire:Interface:Core', info: { props: { 'media.name': 'a ] [ b "]" \\" ]' } } }], null, 2);
  assert.doesNotThrow(() => parsePwDump(tricky + '\n' + gone(2)));
});

test('output that is not arrays of objects is still refused, so pwDump() answers "nothing" as before', () => {
  assert.throws(() => parsePwDump(text + 'oops'), SyntaxError);
  assert.throws(() => parsePwDump(text + '{"id":1}'), SyntaxError);
  assert.throws(() => parsePwDump('[ {"id": 1'), SyntaxError, 'cut off');
});
