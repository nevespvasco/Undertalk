'use strict';
// Typing dictated text into the focused app on Linux: the clipboard the app really has (Electron's, which answers nothing
// when it writes) and the shortcut held while text is typed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const linux = require('../src/platform/linux');
const { toKeysyms, modMask } = require('../src/dictation/accelerator');
const { ROOT } = require('./helpers');

// a stand-in for the X11 helper: records how it was called and succeeds
function fakeHelper(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-helper-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'calls.txt'), bin = path.join(dir, 'helper.sh');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 });
  return { bin, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
}

test('paste: the app\'s own clipboard writes without answering, and the keystroke is still sent', { skip: process.platform !== 'linux' }, async (t) => {
  const h = fakeHelper(t);
  let clip = 'before';
  const electronLike = { read: () => clip, write: (x) => { clip = x; } };   // returns undefined, as Electron's clipboard does
  const p = linux.create({ x11Helper: h.bin, env: { DISPLAY: ':0' }, clipboard: electronLike });
  const r = await p.paste('dictated words', { restore: false });
  assert.deepEqual(r, { ok: true, method: 'xtest' }, 'this used to stop at "could not write to the clipboard", so nothing was ever typed');
  assert.equal(clip, 'dictated words');
  assert.equal(h.calls().length, 1);
  assert.match(h.calls()[0], /^paste/);
  const refuses = linux.create({ x11Helper: h.bin, env: { DISPLAY: ':0' }, clipboard: { read: () => '', write: () => false } });
  assert.equal((await refuses.paste('x', { restore: false })).ok, false, 'a clipboard that says no is still a failure');
});

test('hold to talk: the helper is asked to own the shortcut (key code and modifier mask)', { skip: process.platform !== 'linux' }, (t) => {
  assert.equal(modMask(toKeysyms('CommandOrControl+F2')), 4);
  assert.equal(modMask(toKeysyms('CommandOrControl+Shift+Space')), 5);
  assert.equal(modMask(toKeysyms('Alt+Super+D')), 72);
  assert.equal(modMask(toKeysyms('F9')), 0);
  const spawned = [];
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() {} });
  const p = linux.create({ x11Helper: '/nowhere/helper', env: { DISPLAY: ':0' } });
  const seen = [];
  const l = p.keys.listen((ev) => seen.push(ev), { grab: { code: 68, mask: 4 }, spawnFn: (cmd, args) => { spawned.push(args); return child; } });
  assert.deepEqual(spawned, [['listen', 'grab', '68', '4']]);
  child.stdout.emit('data', 'D 68 0\nU 68 0\n');
  assert.deepEqual(seen, [{ down: true, code: 68, repeat: false }, { down: false, code: 68, repeat: false }]);
  l.stop();
});

// The real helper in a private X display: while the shortcut is held, a paste reaches the focused window and the shortcut
// itself never does.
const helper = path.join(ROOT, 'build', 'x11', 'undertalk-x11');
const have = (c) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0;
test('live: with the shortcut held, Ctrl+V still reaches the focused window and the shortcut is swallowed', { skip: process.platform !== 'linux' ? 'not Linux' : !fs.existsSync(helper) ? 'helper not built (npm run build:x11)' : !have('xvfb-run') || !have('xev') ? 'needs xvfb-run and xev' : false, timeout: 45000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hold-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'run.sh');
  fs.writeFileSync(script, `#!/bin/bash
xev -geometry 1280x1024+0+0 -event keyboard > "${dir}/xev.txt" 2>&1 &
X=$!
"${helper}" listen grab "$("${helper}" keycode F2)" 4 xtest > "${dir}/listen.txt" 2>/dev/null &
L=$!
sleep 1
"${helper}" fake Control_L down
"${helper}" fake F2 down
sleep 2
cp "${dir}/listen.txt" "${dir}/held.txt"
"${helper}" paste
sleep 0.3
"${helper}" fake F2 up
"${helper}" fake Control_L up
sleep 0.3
kill $X $L
`, { mode: 0o755 });
  const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x1024x24', script], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  const xev = fs.readFileSync(path.join(dir, 'xev.txt'), 'utf8');
  const events = [...xev.matchAll(/^(KeyPress|KeyRelease) event[\s\S]*?state (0x[0-9a-f]+),[\s\S]*?\(keysym 0x[0-9a-f]+, (\w+)\)/gm)].map((m) => `${m[1]} ${m[3]} ${m[2]}`);
  assert.ok(events.includes('KeyPress v 0x4'), `the window got Ctrl+V while the shortcut was held: ${events.join(', ')}`);
  assert.ok(!events.includes('KeyPress F2 0x4'), 'the shortcut itself never reached the window');
  const heard = fs.readFileSync(path.join(dir, 'listen.txt'), 'utf8');
  assert.match(heard, /^D \d+ 0$/m);
  assert.match(heard, /^U \d+ 0$/m, 'and the app still hears the key go down and up');
  // Held for two seconds, the key auto-repeats (25 times a second here). Every repeat used to take the keyboard again, which on
  // a real desktop kept the X server so busy that windows stopped being redrawn until the first paste. One press, one grab.
  const grabs = (fs.readFileSync(path.join(dir, 'held.txt'), 'utf8').match(/^G /gm) || []).length;
  assert.equal(grabs, 1, `the shortcut took the keyboard once in two seconds of holding, not on every repeat (${grabs})`);
  assert.ok(!events.some((e) => /NoSymbol/.test(e)), `the key used to end the repeat never reached the window: ${events.join(', ')}`);
});
