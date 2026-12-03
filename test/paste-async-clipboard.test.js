'use strict';
// Electron 45's clipboard answers with promises. The macOS and Windows paste read and wrote it without waiting, so the keystroke could
// run before the text was on the clipboard, and "put back what was there" wrote a Promise. Here the clipboard is slow to answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const darwin = require('../src/platform/darwin');
const win32 = require('../src/platform/win32');

const later = () => new Promise((r) => setImmediate(r));
function slowClipboard(log, initial = 'what was there') {
  let value = initial;
  return {
    read: async () => { log.push('read:start'); await later(); await later(); log.push('read:done'); return value; },
    write: async (t) => { log.push(`write:${typeof t === 'string' ? t : typeof t}:start`); await later(); await later(); value = t; log.push(`write:${typeof t === 'string' ? t : typeof t}:done`); return true; },
    get value() { return value; },
  };
}

for (const [name, mod, method] of [['macOS', darwin, 'osascript'], ['Windows', win32, 'sendkeys']]) {
  test(`${name} paste: the text is on the clipboard before the keystroke, and what was there comes back`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const log = [];
    const clipboard = slowClipboard(log);
    const p = mod.create({ clipboard, run: async () => { log.push('keystroke'); return ''; } });
    const r = await p.paste('hello');
    assert.deepEqual(r, { ok: true, method });
    assert.deepEqual(log, ['read:start', 'read:done', 'write:hello:start', 'write:hello:done', 'keystroke']);
    assert.equal(clipboard.value, 'hello');
    t.mock.timers.tick(400);
    await later(); await later(); await later();
    assert.equal(clipboard.value, 'what was there', 'the old text is written back (a string, not a promise)');
  });

  test(`${name} paste: no restore when asked not to, and a failed keystroke leaves the text on the clipboard`, async () => {
    const log = [];
    const clipboard = slowClipboard(log);
    const failing = mod.create({ clipboard, run: async () => null });
    const r = await failing.paste('x', { restore: false });
    assert.equal(r.ok, false);
    assert.equal(r.method, 'clipboard');
    assert.equal(clipboard.value, 'x');
    assert.ok(!log.includes('read:start'), 'nothing was read when not restoring');
  });
}
