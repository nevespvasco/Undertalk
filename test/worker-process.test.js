'use strict';
// src/core/worker-process.js: the parent's handle on a worker process (the speech engine, the two speaker workers), and
// src/core/worker-channel.js: the worker's side. Inside Electron the worker is a utilityProcess (the app's own Node, no
// ELECTRON_RUN_AS_NODE, so the runAsNode fuse can be off); anywhere else (tests, the headless server) it is a forked process. The
// parents use the same few things of a child process either way: pid, send(msg, cb), kill(), connected, exitCode / signalCode and the
// events message, exit and error.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnWorker, lowerPriority, asBuffers } = require('../src/core/worker-process');

const ECHO = path.join(__dirname, 'fixtures', 'echo-worker.js');
const once = (em, ev, ms = 8000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`no ${ev}`)), ms); em.once(ev, (...a) => { clearTimeout(t); res(a); }); });
const next = (w, pred, ms = 8000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('no matching message')), ms); const on = (m) => { if (pred(m)) { clearTimeout(t); w.off('message', on); res(m); } }; w.on('message', on); });

// ---- a forked worker (where there is no Electron) ----
test('a forked worker: messages both ways keep their Buffers, the environment arrives, and its exit is reported', async () => {
  const w = spawnWorker(ECHO, { env: { ...process.env, WB_TEST_VALUE: 'hello' } });
  await next(w, (m) => m.t === 'ready');
  assert.equal(typeof w.pid, 'number');
  assert.equal(w.connected, true);
  const sent = Buffer.from([1, 2, 3, 4]);
  w.send({ t: 'echo', buf: sent, n: 7, label: 'x' });
  const back = await next(w, (m) => m.t === 'echoed');
  assert.deepEqual([back.isBuffer, back.len, back.n, back.label], [true, 4, 7, 'x']);
  assert.ok(Buffer.isBuffer(back.back) && back.back.equals(sent));
  w.send({ t: 'env' });
  assert.equal((await next(w, (m) => m.t === 'env')).value, 'hello');
  w.send({ t: 'exit', code: 3 });
  const [code] = await once(w, 'exit');
  assert.equal(code, 3);
  assert.equal(w.exitCode, 3);
  assert.equal(w.connected, false);
});

test('kill() ends a forked worker, and send() to one that is gone fails through its callback, never as an uncaught error', async () => {
  const w = spawnWorker(ECHO);
  w.on('error', () => {});
  await next(w, (m) => m.t === 'ready');
  w.kill();
  const [code, sig] = await once(w, 'exit');
  assert.ok(code !== 0 || sig, `it ended (code ${code}, signal ${sig})`);
  const failed = await new Promise((resolve) => { try { w.send({ t: 'echo', buf: Buffer.alloc(1) }, (err) => resolve(!!err)); } catch { resolve(true); } });
  assert.equal(failed, true);
});

// ---- the worker as an Electron utilityProcess (a stand-in: the real one is exercised by scripts/verify-workers-electron.js) ----
class FakeUtility extends EventEmitter {
  constructor() { super(); this.sent = []; this.pid = 4242; this.killed = false; }
  postMessage(m) { if (this.killed) throw new Error('the process is gone'); this.sent.push(m); }
  kill() { this.killed = true; setImmediate(() => this.emit('exit', 0)); return true; }
}
const fakeElectron = (child, { ready = true } = {}) => { const calls = []; return { calls, app: { isReady: () => ready }, utilityProcess: { fork: (mod, args, opts) => { calls.push({ mod, args, opts }); return child; } } }; };

test('as a utilityProcess: started with the environment and a name, messages go through postMessage and come back as Buffers', async () => {
  const child = new FakeUtility();
  const electron = fakeElectron(child);
  const w = spawnWorker(ECHO, { env: { A: '1' }, name: 'speech', electron });
  assert.equal(electron.calls.length, 1);
  assert.equal(electron.calls[0].mod, ECHO);
  assert.equal(electron.calls[0].opts.env.A, '1');
  assert.equal(electron.calls[0].opts.serviceName, 'speech');
  assert.equal(electron.calls[0].opts.stdio, 'inherit');
  assert.equal(electron.calls[0].opts.env.ELECTRON_RUN_AS_NODE, undefined, 'no run-as-node: that is what lets the fuse be off');
  assert.equal(w.pid, 4242);
  w.send({ t: 'echo', n: 1 });
  assert.deepEqual(child.sent, [{ t: 'echo', n: 1 }]);
  const got = next(w, (m) => m.t === 'segment');
  child.emit('message', { t: 'segment', pcm: new Uint8Array([9, 8, 7]), embedding: new Float32Array([0.5]), text: 'hi' });   // structured clone turned the Buffer into a Uint8Array
  const m = await got;
  assert.ok(Buffer.isBuffer(m.pcm) && [...m.pcm].join() === '9,8,7');
  assert.ok(m.embedding instanceof Float32Array && !Buffer.isBuffer(m.embedding), 'other typed arrays are left as they are');
  assert.equal(m.text, 'hi');
});

test('as a utilityProcess: exit is reported like a child process\'s, send() after it fails through the callback, kill() is passed on', async () => {
  const child = new FakeUtility();
  const w = spawnWorker(ECHO, { electron: fakeElectron(child) });
  assert.equal(w.connected, true);
  assert.equal(w.exitCode, null);
  const exited = once(w, 'exit');
  child.emit('exit', 5);
  const [code, sig] = await exited;
  assert.deepEqual([code, sig, w.exitCode, w.signalCode, w.connected], [5, null, 5, null, false]);
  const err = await new Promise((resolve) => w.send({ t: 'x' }, (e) => resolve(e)));
  assert.ok(err instanceof Error);
  const w2 = spawnWorker(ECHO, { electron: fakeElectron(new FakeUtility()) });
  assert.equal(w2.kill('SIGKILL'), true);   // a utilityProcess has one way to end: any signal asks for it
});

test('a send that the process refuses is an error in the callback, and a worker that fails to start is an error event', async () => {
  const child = new FakeUtility();
  const w = spawnWorker(ECHO, { electron: fakeElectron(child) });
  child.killed = true;     // postMessage now throws
  assert.ok(await new Promise((resolve) => w.send({ t: 'x' }, resolve)) instanceof Error);
  const boom = new FakeUtility();
  const w3 = spawnWorker(ECHO, { electron: fakeElectron(boom) });
  const err = once(w3, 'error');
  boom.emit('error', 'FatalError', 'location', 'report');       // Electron's "error" event of a utility process
  assert.match(String((await err)[0].message), /FatalError|failed/i);
});

test('inside Electron before the app is ready a worker is refused, never forked: with runAsNode off that would start a second copy of the app', () => {
  assert.throws(() => spawnWorker(ECHO, { electron: fakeElectron(new FakeUtility(), { ready: false }) }), /before the app is ready/);
});

test('the runAsNode fuse is off, and nothing in the app starts its own binary as Node', () => {
  const fs = require('node:fs');
  const cfg = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8');
  assert.match(cfg, /^\s+runAsNode: false\s*$/m);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const users = [...walk(path.join(__dirname, '..', 'src')), ...walk(path.join(__dirname, '..', 'electron'))].filter((f) => f.endsWith('.js'))
    .filter((f) => /ELECTRON_RUN_AS_NODE/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(path.join(__dirname, '..'), f).split(path.sep).join('/')).sort();
  // worker-process.js: the fork used outside the Electron main process (the tests, the headless server); legacy-secrets.js deletes it for its helper
  assert.deepEqual(users, ['electron/legacy-secrets.js', 'src/core/worker-process.js']);
});

test('asBuffers: only a plain Uint8Array at the top of a message becomes a Buffer', () => {
  const f = new Float32Array(2);
  const out = asBuffers({ pcm: new Uint8Array([1, 2]), buf: Buffer.from([3]), f, s: 'x', n: 1, nested: { u: new Uint8Array(1) }, nul: null });
  assert.ok(Buffer.isBuffer(out.pcm) && Buffer.isBuffer(out.buf));
  assert.equal(out.f, f);
  assert.ok(!Buffer.isBuffer(out.nested.u), 'messages are flat: nothing below the top is touched');
  assert.equal(asBuffers(null), null);
  assert.equal(asBuffers('text'), 'text');
});

test('lowerPriority: applied at once for a process that has a pid, and when a utilityProcess has spawned for one that has not', async () => {
  const os = require('node:os');
  const real = os.setPriority; const calls = [];
  os.setPriority = (pid, n) => calls.push([pid, n]);
  try {
    const child = new FakeUtility();
    child.pid = undefined;                                        // a utilityProcess has no pid until it has spawned
    const w = spawnWorker(ECHO, { electron: fakeElectron(child) });
    lowerPriority(w, 10);
    assert.deepEqual(calls, []);
    child.pid = 77; child.emit('spawn');
    assert.deepEqual(calls, [[77, 10]]);
    const now = new FakeUtility();
    lowerPriority(spawnWorker(ECHO, { electron: fakeElectron(now) }), 5);
    assert.deepEqual(calls[1], [4242, 5]);
    os.setPriority = () => { throw new Error('not allowed'); };
    assert.doesNotThrow(() => lowerPriority(spawnWorker(ECHO, { electron: fakeElectron(new FakeUtility()) }), 5));
  } finally { os.setPriority = real; }
});
