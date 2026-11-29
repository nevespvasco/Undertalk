'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { HoldKey } = require('../src/dictation/keys');

test('hold: starts on press, stops on release after the hold time', () => {
  const k = new HoldKey();
  assert.equal(k.down(0), 'start');
  assert.equal(k.down(100), null);        // key repeat
  assert.equal(k.up(1200), 'stop');
  assert.equal(k.listening, false);
});

test('one short tap listens a moment and then cancels: nothing is typed', () => {
  const k = new HoldKey();
  assert.equal(k.down(0), 'start');
  assert.equal(k.up(80), null);
  assert.equal(k.pending(80), 351);
  assert.equal(k.tick(200), null);        // still waiting for a second tap
  assert.equal(k.tick(431), 'cancel');
  assert.equal(k.pending(431), null);
  assert.equal(k.down(2000), 'start');    // a fresh press works
});

test('double tap keeps listening until the next press', () => {
  const k = new HoldKey();
  assert.equal(k.down(0), 'start');
  assert.equal(k.up(80), null);
  assert.equal(k.down(200), null);        // second tap: still the same recording
  assert.equal(k.up(280), null);
  assert.equal(k.tick(1000), null);       // locked: no timeout
  assert.equal(k.listening, true);
  assert.equal(k.down(5000), 'stop');
  assert.equal(k.up(5060), null);         // letting go of the stopping press does not lock again
  assert.equal(k.listening, false);
  assert.equal(k.down(6000), 'start');
});

test('a second tap that comes too late is a new press', () => {
  const k = new HoldKey();
  k.down(0); k.up(80);
  assert.equal(k.down(600), 'restart');
  assert.equal(k.up(1500), 'stop');
});

test('a long press right after a double tap session ends is a plain hold', () => {
  const k = new HoldKey();
  k.down(0); k.up(50); k.down(150); k.up(200); k.down(900); k.up(950);
  assert.equal(k.listening, false);
  assert.equal(k.down(1000), 'start');
  assert.equal(k.up(2000), 'stop');
});
