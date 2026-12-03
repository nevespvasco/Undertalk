'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { reopenDue, quiet, timeline } = require('./support/live-retry');

test('the page is opened again only when the extension is up and the page has said nothing for a while', () => {
  assert.equal(reopenDue({ reachedAt: null, meetingAt: null, reopens: 0, now: 60000 }), false, 'extension never reached the app: reopening a page will not help');
  assert.equal(reopenDue({ reachedAt: 1000, meetingAt: 3000, reopens: 0, now: 60000 }), false, 'the call was heard');
  assert.equal(reopenDue({ reachedAt: 1000, meetingAt: null, reopens: 0, now: 8000 }), false, 'not long enough yet');
  assert.equal(reopenDue({ reachedAt: 1000, meetingAt: null, reopens: 0, now: 9000 }), true);
});

test('each further reopen waits longer, and there are at most two', () => {
  assert.equal(reopenDue({ reachedAt: 1000, meetingAt: null, reopens: 1, now: 9000 }), false);
  assert.equal(reopenDue({ reachedAt: 1000, meetingAt: null, reopens: 1, now: 17000 }), true);
  assert.equal(reopenDue({ reachedAt: 1000, meetingAt: null, reopens: 2, now: 99000 }), false);
});

test('browser noise is dropped and what is left is kept', () => {
  const raw = '[1:1:ERROR:bus.cc(407)] Failed to connect to the bus\n[2:2:ERROR:object_proxy.cc(576)] dbus call failed\n\nERROR: extension failed to load: manifest\n';
  assert.equal(quiet(raw), 'ERROR: extension failed to load: manifest');
});

test('the timeline keeps the first time of each event', () => {
  const t = timeline(1000);
  t.mark('spawn', 1000); t.mark('reached', 2500); t.mark('reached', 9000);
  assert.deepEqual(t.events, [[0, 'spawn'], [1500, 'reached']]);
  assert.equal(t.has('reached'), true);
  assert.equal(t.has('meeting'), false);
});
