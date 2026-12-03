'use strict';
// The seams for running the server in its own process (docs/adr/0037 once S4 lands): a worker can be reached through a port the main
// process brokered (PortWorker), a spawner can replace how workers start, and a worker can take a port from its parent as its channel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { MessageChannel } = require('node:worker_threads');
const { PortWorker, setWorkerSpawner, spawnWorker } = require('../src/core/worker-process');
const { attachable } = require('../src/core/worker-channel');

const once = (em, ev) => new Promise((r) => em.once(ev, r));

test('PortWorker: messages go both ways, a Uint8Array comes back as a Buffer, the callback of send is called', async () => {
  const { port1, port2 } = new MessageChannel();
  const w = new PortWorker(port1, { pid: 4242 });
  assert.equal(w.pid, 4242);
  assert.equal(w.connected, true);
  port2.on('message', (m) => port2.postMessage({ echo: m.t, pcm: new Uint8Array([1, 2, 3]) }));
  const got = once(w, 'message');
  await new Promise((resolve, reject) => w.send({ t: 'hi' }, (e) => (e ? reject(e) : resolve())));
  const m = await got;
  assert.equal(m.echo, 'hi');
  assert.ok(Buffer.isBuffer(m.pcm), 'audio is a Buffer again');
  port2.close();
  w.port.close();
});

test('PortWorker: a closed port is an exit, once; sending after it is reported through the callback, never thrown', async () => {
  const { port1, port2 } = new MessageChannel();
  const w = new PortWorker(port1, { pid: 1 });
  const exits = [];
  w.on('exit', (...a) => exits.push(a));
  port2.close();
  await once(w, 'exit');
  w.markExited(1); // already over: no second event
  assert.deepEqual(exits, [[0, null]]);
  assert.equal(w.connected, false);
  const err = await new Promise((r) => w.send({ t: 'late' }, r));
  assert.equal(err.code, 'ERR_IPC_CHANNEL_CLOSED');
});

test('PortWorker: kill asks whoever started the worker; markExited says it is gone', async () => {
  const { port1 } = new MessageChannel();
  let killed = 0;
  const w = new PortWorker(port1, { pid: 7, kill: () => { killed++; } });
  w.kill();
  assert.equal(killed, 1);
  const exited = once(w, 'exit');
  w.markExited(null);
  assert.deepEqual(await exited, 0);
  port1.close();
});

test('a spawner replaces how workers start, through any reference to spawnWorker, and null puts it back', () => {
  const calls = [];
  const fake = new EventEmitter();
  setWorkerSpawner((script, opts) => { calls.push([script, opts.name]); return fake; });
  try {
    const { spawnWorker: viaDestructure } = require('../src/core/worker-process');   // what src/asr/engine.js does at load
    assert.equal(viaDestructure('/x/worker.js', { name: 'speech-main' }), fake);
    assert.equal(spawnWorker('/y.js'), fake);
    assert.deepEqual(calls, [['/x/worker.js', 'speech-main'], ['/y.js', '']]);
  } finally { setWorkerSpawner(null); }
  assert.notEqual(spawnWorker('/nonexistent-worker.js', { electron: null }), fake, 'after null, a worker starts its own way');
});

// a parent as a utilityProcess gives it: events with { data, ports }
function fakeParent() {
  const em = new EventEmitter();
  return { em, on: (ev, fn) => em.on(ev, fn), postMessage: (m) => em.emit('sent', m) };
}
// the attached port, as MessagePortMain gives it: events with { data }
function fakePort() {
  const em = new EventEmitter();
  return { em, on: (ev, fn) => em.on(ev, fn), start() {}, postMessage: (m) => em.emit('out', m) };
}

test('attachable channel: what the worker sends before the port arrives waits, then goes to the port; messages come from the port only', () => {
  const parent = fakeParent();
  const ch = attachable(parent);
  const got = [];
  ch.on((m) => got.push(m));
  ch.send({ t: 'ready' });
  const port = fakePort();
  const sent = [];
  port.em.on('out', (m) => sent.push(m));
  parent.em.emit('message', { data: { t: 'something else' }, ports: [] });   // not an attach: ignored
  assert.equal(ch.attached, false);
  parent.em.emit('message', { data: { t: '__attach' }, ports: [port] });
  assert.equal(ch.attached, true);
  assert.deepEqual(sent, [{ t: 'ready' }], 'the queued message went to the port');
  ch.send({ t: 'segment' });
  assert.deepEqual(sent, [{ t: 'ready' }, { t: 'segment' }]);
  port.em.emit('message', { data: { t: 'feed', pcm: 1 } });
  parent.em.emit('message', { data: { t: 'feed', pcm: 'from the parent' }, ports: [] });
  assert.deepEqual(got, [{ t: 'feed', pcm: 1 }], 'after the attach the parent is not listened to');
});

test('attachable channel: the port closing is a disconnect; a second attach is ignored', () => {
  const parent = fakeParent();
  const ch = attachable(parent);
  let closed = 0;
  ch.onDisconnect(() => { closed++; });
  const a = fakePort(), b = fakePort();
  parent.em.emit('message', { data: { t: '__attach' }, ports: [a] });
  parent.em.emit('message', { data: { t: '__attach' }, ports: [b] });
  const sent = [];
  b.em.on('out', (m) => sent.push(m));
  ch.send({ t: 'x' });
  assert.deepEqual(sent, [], 'the first port stays the channel');
  a.em.emit('close');
  assert.equal(closed, 1);
});

test('attachable channel: a parent that goes away before any attach is a disconnect', () => {
  const parent = fakeParent();
  const ch = attachable(parent);
  let closed = 0;
  ch.onDisconnect(() => { closed++; });
  parent.em.emit('close');
  assert.equal(closed, 1);
});
