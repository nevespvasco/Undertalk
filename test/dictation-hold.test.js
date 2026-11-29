'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { HoldController } = require('../src/dictation/hold');
const { toKeysyms } = require('../src/dictation/accelerator');

const CODES = { key: [65], mods: [[37, 105], [50, 62]] };   // Space; Control_L/R; Shift_L/R

function rig() {
  const calls = [];
  let clock = 0;
  const timers = [];
  const dictation = {
    start: async () => { calls.push('start'); },
    stop: async () => { calls.push('stop'); },
    cancel: () => { calls.push('cancel'); },
  };
  const c = new HoldController({ dictation, codes: CODES, now: () => clock, setTimer: (fn, ms) => { const t = { fn, at: clock + ms }; timers.push(t); return t; }, clearTimer: (t) => { if (t) t.dead = true; } });
  const at = (ms) => { clock = ms; for (const t of timers) if (!t.dead && !t.fired && t.at <= clock) { t.fired = true; t.fn(); } };
  const key = (down, code, repeat = false) => c.onKey({ down, code, repeat });
  return { c, calls, at, key };
}

test('the accelerator becomes keysyms', () => {
  assert.deepEqual(toKeysyms('CommandOrControl+Shift+Space'), { mods: [['Control_L', 'Control_R'], ['Shift_L', 'Shift_R']], key: 'space' });
  assert.deepEqual(toKeysyms('Alt+F9'), { mods: [['Alt_L', 'Alt_R']], key: 'F9' });
  assert.equal(toKeysyms('Control+;'), null);
  assert.equal(toKeysyms('A+B'), null);
});

test('hold the chord: listens while it is down, stops when the key is let go', () => {
  const { calls, at, key } = rig();
  at(0); key(true, 37); key(true, 50);
  assert.deepEqual(calls, []);               // modifiers alone do nothing
  at(100); key(true, 65);
  assert.deepEqual(calls, ['start']);
  at(200); key(true, 65, true);              // auto-repeat
  at(1500); key(false, 65);
  assert.deepEqual(calls, ['start', 'stop']);
  key(false, 50); key(false, 37);
  assert.deepEqual(calls, ['start', 'stop']);
});

test('letting go of a modifier first also ends the hold, once', () => {
  const { calls, at, key } = rig();
  key(true, 105); key(true, 62); at(0); key(true, 65);
  at(900); key(false, 105);
  assert.deepEqual(calls, ['start', 'stop']);
  at(950); key(false, 65);
  assert.deepEqual(calls, ['start', 'stop']);
});

test('the key without its modifiers is not dictation', () => {
  const { calls, key, at } = rig();
  at(0); key(true, 65); at(500); key(false, 65);
  assert.deepEqual(calls, []);
});

test('one short tap starts and then cancels by itself after the double-tap window', () => {
  const { calls, at, key } = rig();
  key(true, 37); key(true, 50);
  at(0); key(true, 65);
  at(60); key(false, 65);
  assert.deepEqual(calls, ['start']);
  at(500);
  assert.deepEqual(calls, ['start', 'cancel']);
});

test('double tap keeps listening; the next press stops it', () => {
  const { calls, at, key } = rig();
  key(true, 37); key(true, 50);
  at(0); key(true, 65); at(60); key(false, 65);
  at(200); key(true, 65); at(260); key(false, 65);
  at(2000);
  assert.deepEqual(calls, ['start']);        // no timeout, no second start
  at(5000); key(true, 65); at(5050); key(false, 65);
  assert.deepEqual(calls, ['start', 'stop']);
});

test('a failing start is reported', async () => {
  const errors = [];
  const c = new HoldController({ dictation: { start: async () => { throw new Error('no model'); }, stop: async () => {}, cancel() {} }, codes: CODES, onError: (e) => errors.push(e.message) });
  c.onKey({ down: true, code: 37 }); c.onKey({ down: true, code: 50 }); c.onKey({ down: true, code: 65 });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(errors, ['no model']);
});

test('press to start, press to stop: each press of the chord toggles, releases and repeats do nothing', () => {
  const calls = [];
  const dictation = { toggle: async () => { calls.push('toggle'); }, start: async () => { calls.push('start'); }, stop: async () => { calls.push('stop'); }, cancel: () => { calls.push('cancel'); } };
  const c = new HoldController({ dictation, mode: 'toggle', codes: CODES });
  const key = (down, code, repeat = false) => c.onKey({ down, code, repeat });
  key(true, 37); key(true, 50); key(true, 65);
  assert.deepEqual(calls, ['toggle']);
  key(true, 65, true); key(false, 65); key(false, 50); key(false, 37);
  assert.deepEqual(calls, ['toggle'], 'nothing on release or repeat');
  key(true, 65);
  assert.deepEqual(calls, ['toggle'], 'the key without its modifiers is not the shortcut');
  key(false, 65); key(true, 37); key(true, 50); key(true, 65);
  assert.deepEqual(calls, ['toggle', 'toggle']);
});

test('Esc while dictating drops it: nothing is typed, and the key starts fresh the next time', () => {
  const calls = [];
  const dictation = { state: 'idle', start: async () => { calls.push('start'); dictation.state = 'listening'; }, stop: async () => { calls.push('stop'); dictation.state = 'idle'; }, cancel: () => { calls.push('cancel'); dictation.state = 'idle'; } };
  const c = new HoldController({ dictation, codes: { ...CODES, cancel: [9] } });
  const key = (down, code) => c.onKey({ down, code });
  key(true, 9); key(false, 9);
  assert.deepEqual(calls, [], 'Esc on its own is nothing');
  key(true, 37); key(true, 50); key(true, 65);
  assert.deepEqual(calls, ['start']);
  key(true, 9);
  assert.deepEqual(calls, ['start', 'cancel']);
  key(false, 65); key(false, 50); key(false, 37); key(false, 9);
  assert.deepEqual(calls, ['start', 'cancel'], 'letting go afterwards does not stop (and type) what was dropped');
  key(true, 37); key(true, 50); key(true, 65);
  assert.deepEqual(calls, ['start', 'cancel', 'start']);
});
