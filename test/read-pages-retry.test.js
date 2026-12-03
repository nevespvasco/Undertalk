'use strict';
// test/support/read-pages.js starts one browser for twelve tests (test/meet-web-platforms.test.js shares its answer). A browser that is
// slow to start on a loaded machine (a starved core took about 45 s, the same as the wait) or does not start at all failed all twelve at
// once. A start that timed out is now tried once more with a fresh browser; anything else (no browser, a page that threw) is not retried.
const test = require('node:test');
const assert = require('node:assert/strict');
const { withRetry, TIMEOUT_MESSAGE } = require('./support/read-pages');

const timeout = () => Object.assign(new Error(`${TIMEOUT_MESSAGE}: [browser log]`), { retryable: true });

test('a start that timed out is tried again, and the second answer is used', async () => {
  const calls = [];
  const out = await withRetry(async (attempt) => { calls.push(attempt); if (attempt === 1) throw timeout(); return { ok: attempt }; });
  assert.deepEqual(out, { ok: 2 });
  assert.deepEqual(calls, [1, 2]);
});

test('an answer on the first try is not asked for twice', async () => {
  let calls = 0;
  assert.deepEqual(await withRetry(async () => { calls++; return 'fine'; }), 'fine');
  assert.equal(calls, 1);
});

test('what is not a timeout is not retried: no browser, a failing page', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new Error('no browser'); }), /no browser/);
  assert.equal(calls, 1);
});

test('a browser that never reports fails after the last try, with the last browser\'s log', async () => {
  const seen = [];
  await assert.rejects(withRetry(async (attempt) => { seen.push(attempt); throw Object.assign(new Error(`${TIMEOUT_MESSAGE}: log of try ${attempt}`), { retryable: true }); }, { attempts: 2 }),
    (e) => /log of try 2/.test(e.message));
  assert.deepEqual(seen, [1, 2]);
});

test('attempts can be raised, and 1 means no retry', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw timeout(); }, { attempts: 1 }));
  assert.equal(calls, 1);
  calls = 0;
  assert.equal(await withRetry(async () => { calls++; if (calls < 3) throw timeout(); return 'third time'; }, { attempts: 3 }), 'third time');
});
