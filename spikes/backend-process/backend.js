'use strict';
// S0 spike: the backend as an Electron utility process. NOT product code. See spikes/backend-process/README.md.
// Talks to the main process over process.parentPort; everything it is asked is a { id, cmd, ... } message answered with { id, ... }.
const path = require('node:path');
const cp = require('node:child_process');
const ROOT = path.join(__dirname, '..', '..');
const port = process.parentPort;
const reply = (id, data) => port.postMessage({ id, ...data });
const pctl = (a, q) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];
let workerPort = null;
const pending = new Map();
let nextId = 1;
const ask = (m) => new Promise((resolve) => { const id = 'b' + nextId++; pending.set(id, resolve); port.postMessage({ id, ...m }); });

const commands = {
  // P1: what loads in this process
  async p1() {
    const out = { resourcesPath: process.resourcesPath || null, electron: process.versions.electron, node: process.versions.node, type: process.type };
    try { const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:', { allowExtension: true }); require('sqlite-vec').load(db); db.enableLoadExtension(false); out.sqliteVec = db.prepare('select vec_version() as v').get().v; db.close(); } catch (e) { out.sqliteVec = 'FAILED ' + e.message; }
    try { const s = require('sherpa-onnx-node'); out.sherpa = typeof s.OfflineRecognizer; } catch (e) { out.sherpa = 'FAILED ' + e.message; }
    try { const o = require('onnxruntime-node'); out.onnxruntime = typeof o.InferenceSession; } catch (e) { out.onnxruntime = 'FAILED ' + e.message; }
    return out;
  },
  // P3: one second of synchronous SQLite work in this process (main measures its own timer drift meanwhile)
  blockSqlite({ ms }) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    db.exec('create table t(a integer, b text)');
    const end = Date.now() + ms; let n = 0;
    while (Date.now() < end) { db.exec("insert into t values (1, hex(randomblob(64)))"); n++; if (n % 2000 === 0) db.exec("select count(*) from t where b like '%AB%'"); }
    db.close();
    return { rows: n };
  },
  // P6: clipboard round trips that main answers
  async clipboard({ n }) {
    const t = [];
    for (let i = 0; i < n; i++) { const s = process.hrtime.bigint(); await ask({ cmd: 'clipboard.read' }); t.push(Number(process.hrtime.bigint() - s) / 1e6); }
    return { p50: pctl(t, 0.5), p99: pctl(t, 0.99), max: Math.max(...t), n };
  },
  // P5: stand-ins for what the backend starts: a native capture helper (child of the backend) and a worker (child of main)
  spawnHelper() {
    const c = cp.spawn('sleep', ['300'], { stdio: 'ignore' });
    return { helperPid: c.pid, pid: process.pid };
  },
  pid() { return { pid: process.pid }; },
  async holdWorker() { const b = await ask({ cmd: 'worker.port', script: 'spikes/backend-process/spike-echo.js', name: 'held-spike' }); b.port.start(); globalThis.held = b.port; return { workerPid: b.pid }; },
  // P2 (transport): round trips of a 20 ms audio chunk (640 bytes) to an echo worker, over a port main brokered
  async echoBrokered({ n }) {
    const b = await ask({ cmd: 'worker.port', script: 'spikes/backend-process/spike-echo.js', name: 'echo-spike' });
    const p = b.port; p.start();
    const buf = Buffer.alloc(640);
    const t = [];
    await new Promise((resolve) => {
      let i = 0, s = 0n;
      p.on('message', () => { t.push(Number(process.hrtime.bigint() - s) / 1e6); if (++i >= n) resolve(); else { s = process.hrtime.bigint(); p.postMessage({ i, pcm: buf }); } });
      s = process.hrtime.bigint(); p.postMessage({ i, pcm: buf });
    });
    return { p50: pctl(t, 0.5), p99: pctl(t, 0.99), max: Math.max(...t), n };
  },
  // P2: the speech worker is started by main and handed to this process as a port; the unmodified AsrEngine drives it
  async transcribePort({ model, vadPath, wav, direct }) {
    const { wavToPcm16 } = require(path.join(ROOT, 'src/audio/pcm'));
    const fs = require('node:fs');
    const wp = require(path.join(ROOT, 'src/core/worker-process'));
    const { EventEmitter } = require('node:events');
    const { asBuffers } = wp;
    class PortWorker extends EventEmitter {
      constructor(p, pid) { super(); this.p = p; this.pid = pid; this.exitCode = null; this.signalCode = null; this.connected = true; p.on('message', (e) => this.emit('message', asBuffers(e.data))); p.on('close', () => { this.connected = false; this.exitCode = 0; this.emit('exit', 0, null); }); p.start(); }
      send(m, cb) { try { this.p.postMessage(m); cb?.(null); return true; } catch (e) { cb?.(e); return false; } }
      kill() { port.postMessage({ cmd: 'kill-worker' }); }
    }
    const brokered = await ask({ cmd: 'worker.port', script: 'src/asr/worker.js', name: 'speech-spike' });
    workerPort = brokered.port;
    wp.spawnWorker = () => new PortWorker(workerPort, brokered.pid);   // the seam S2 would add: engine.js reads spawnWorker at require time
    const { AsrEngine } = require(path.join(ROOT, 'src/asr/engine'));
    const engine = new AsrEngine({});
    const t0 = Date.now();
    await engine.start(model, { vadPath, threads: 2 });
    const startMs = Date.now() - t0;
    const pcm = wavToPcm16(fs.readFileSync(wav));
    const times = []; let text = '';
    for (let i = 0; i < 6; i++) { const s = Date.now(); text = await engine.transcribe(pcm); times.push(Date.now() - s); }
    engine.stop();
    return { text, startMs, times };
  },
};

port.on('message', async (e) => {
  const m = e.data;
  if (m && m.id && pending.has(m.id) && !m.cmd) { const r = pending.get(m.id); pending.delete(m.id); r({ ...m, port: e.ports?.[0] }); return; }
  if (m && m.id && pending.has(m.id) && m.cmd === undefined) return;
  try { reply(m.id, { ok: true, ...(await commands[m.cmd](m)) }); } catch (err) { reply(m.id, { ok: false, error: String(err && err.stack || err) }); }
});
port.postMessage({ ready: true });
