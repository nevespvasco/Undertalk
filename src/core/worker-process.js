'use strict';
// The parent's handle on a worker process: the speech engine (src/asr/engine.js) and the two speaker workers (src/speakers/). Inside
// Electron a worker is a utilityProcess: the app's own Node, started by Electron itself, so nothing needs ELECTRON_RUN_AS_NODE and the
// runAsNode fuse (which lets any local process run code with the app's identity by setting that variable) can be off. Anywhere else (the
// tests, the headless server) it is a forked Node process, as before. Either way the handle offers what the parents use of a child
// process: pid, send(msg, cb), kill(), connected, exitCode / signalCode, and the events message, exit, error and spawn.
// The worker's own side is ./worker-channel.js.
const { EventEmitter } = require('node:events');
const { fork } = require('node:child_process');
const os = require('node:os');

// Structured clone (utilityProcess) turns a Buffer into a plain Uint8Array; a forked process with 'advanced' serialization keeps it.
// The messages are flat objects whose audio is a Buffer, so a plain Uint8Array at the top of a message becomes a Buffer again.
function asBuffers(m) {
  if (!m || typeof m !== 'object') return m;
  let out = m;
  for (const k of Object.keys(m)) {
    const v = m[k];
    if (v instanceof Uint8Array && !Buffer.isBuffer(v)) { if (out === m) out = { ...m }; out[k] = Buffer.from(v.buffer, v.byteOffset, v.byteLength); }
  }
  return out;
}

class UtilityWorker extends EventEmitter {
  constructor(proc) {
    super();
    this.proc = proc;
    this.exitCode = null;
    this.signalCode = null;
    this.connected = true;
    proc.on('spawn', () => this.emit('spawn'));
    proc.on('message', (m) => this.emit('message', asBuffers(m)));
    proc.on('exit', (code) => {
      if (this.exitCode !== null) return;
      this.exitCode = code ?? 0;
      this.connected = false;
      this.emit('exit', this.exitCode, null);
    });
    // Electron's own "this process had to be ended" event: (type, location, report)
    proc.on('error', (type) => this.emit('error', new Error(`the worker failed (${type})`)));
  }

  get pid() { return this.proc.pid; }

  // like ChildProcess.send: a message to a process that cannot take it is reported through cb (or as an 'error' event without one), never thrown
  send(message, cb) {
    try {
      if (!this.connected) throw Object.assign(new Error('the worker has exited'), { code: 'ERR_IPC_CHANNEL_CLOSED' });
      this.proc.postMessage(message);
    } catch (e) {
      if (cb) process.nextTick(cb, e); else process.nextTick(() => this.emit('error', e));
      return false;
    }
    if (cb) process.nextTick(cb, null);
    return true;
  }

  // a utilityProcess has one way to end: whatever signal is asked for
  kill() { return this.proc.kill(); }
}

function electronApi(electron) {
  if (electron !== undefined) return electron;                 // tests hand one in (or null)
  if (!process.versions.electron) return null;
  try { const e = require('electron'); return e && typeof e === 'object' ? e : null; } catch { return null; }   // as plain Node (ELECTRON_RUN_AS_NODE) it is a path
}

// modulePath: the worker's script. env: its environment. name: shown in Electron's process list (app.getAppMetrics()).
function spawnWorker(modulePath, { env = process.env, name = '', electron } = {}) {
  const el = electronApi(electron);
  if (el?.utilityProcess) {                                     // the Electron main process
    // Never a fork here: with the runAsNode fuse off, forking the app's own binary would start a second copy of the app.
    if (!el.app?.isReady?.()) throw new Error('A worker process cannot be started before the app is ready.');
    const { ELECTRON_RUN_AS_NODE, ...clean } = env;              // not needed in a utility process, and not passed on
    return new UtilityWorker(el.utilityProcess.fork(modulePath, [], { env: clean, ...(name ? { serviceName: name } : {}), stdio: 'inherit' }));
  }
  // Not the Electron main process: plain Node (the tests, the headless server), or Electron running as Node on purpose
  const childEnv = { ...env };
  if (process.versions.electron) childEnv.ELECTRON_RUN_AS_NODE = '1';
  return fork(modulePath, [], { env: childEnv, execPath: process.execPath, serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
}

// A worker that must not get in the way of the app (imports, dictation, speaker analysis) runs at a lower priority. A utilityProcess has
// no pid until it has spawned, so this waits for that.
function lowerPriority(worker, niceness) {
  const apply = () => { try { os.setPriority(worker.pid, niceness); } catch { /* not allowed here: the normal priority */ } };
  if (worker.pid) apply(); else worker.once('spawn', apply);
}

module.exports = { spawnWorker, lowerPriority, asBuffers, UtilityWorker };
