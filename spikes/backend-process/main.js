'use strict';
// S0 spike, run with:  npx electron spikes/backend-process/main.js [modelsDir]   (xvfb-run -a on a machine without a display)
// NOT product code: it measures what the server-move design (docs in the Round 2 plan) rests on. Prints one RESULT line of JSON.
const { app, utilityProcess, MessageChannelMain, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const cp = require('node:child_process');
const ROOT = path.join(__dirname, '..', '..');
const dir = process.argv.find((a, i) => i > 1 && fs.existsSync(a) && fs.statSync(a).isDirectory()) || path.join(os.homedir(), '.config', 'Undertalk', 'models');
const pctl = (a, q) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const out = { electron: process.versions.electron, checks: {} };
  const kids = new Set();
  const backend = utilityProcess.fork(path.join(__dirname, 'backend.js'), [], { serviceName: 'backend-spike', stdio: 'inherit' });
  const waiting = new Map(); let seq = 1;
  const call = (m) => new Promise((resolve) => { const id = 'm' + seq++; waiting.set(id, resolve); backend.postMessage({ id, ...m }); });
  let backendExit = null;
  backend.on('exit', (c) => { backendExit = Date.now(); });
  const spawned = [];
  backend.on('message', async (m) => {
    if (m.ready) return;
    if (m.id && waiting.has(m.id) && !m.cmd) { waiting.get(m.id)(m); waiting.delete(m.id); return; }
    if (m.cmd === 'clipboard.read') { const text = await clipboard.readText(); backend.postMessage({ id: m.id, text }); return; }
    if (m.cmd === 'worker.port') {
      const { port1, port2 } = new MessageChannelMain();
      const w = utilityProcess.fork(path.join(ROOT, m.script.startsWith('spikes') ? m.script : 'spikes/backend-process/spike-worker.js'), [], { serviceName: m.name, stdio: 'inherit' });
      spawned.push(w); kids.add(w);
      w.once('spawn', () => { w.postMessage({ attach: true }, [port2]); backend.postMessage({ id: m.id, pid: w.pid }, [port1]); });
      return;
    }
    if (m.cmd === 'kill-worker') { spawned.forEach((w) => w.kill()); }
  });
  await new Promise((r) => { const t = setTimeout(() => r(console.log('SPIKE backend never said ready')), 8000); backend.once('message', () => { clearTimeout(t); r(); }); });   // ready

  try {
    // P1
    const p1 = await call({ cmd: 'p1' });
    out.p1 = p1;
    out.checks.P1 = !!p1.resourcesPath && /^\d/.test(String(p1.sqliteVec).replace(/^v/, '')) && p1.sherpa === 'function' && p1.onnxruntime === 'function';

    // P3: the main process's timer while the backend does one second of synchronous SQLite, and while main itself does
    const drift = async (work) => {
      const gaps = []; let last = process.hrtime.bigint();
      const iv = setInterval(() => { const n = process.hrtime.bigint(); gaps.push(Number(n - last) / 1e6 - 10); last = n; }, 10);
      await sleep(300); await work(); await sleep(300); clearInterval(iv);
      return { p99DriftMs: Math.round(pctl(gaps, 0.99) * 10) / 10, maxDriftMs: Math.round(Math.max(...gaps) * 10) / 10 };
    };
    out.p3 = { backendProcess: await drift(() => call({ cmd: 'blockSqlite', ms: 1000 })) };
    out.p3.inline = await drift(async () => { const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:'); db.exec('create table t(a, b)'); const end = Date.now() + 1000; while (Date.now() < end) db.exec("insert into t values (1, hex(randomblob(64)))"); });
    out.checks.P3 = out.p3.backendProcess.p99DriftMs < 50;

    // P6: clipboard reverse call
    await clipboard.writeText('spike');
    out.p6 = await call({ cmd: 'clipboard', n: 500 });
    out.checks.P6 = out.p6.p99 < 5;

    // P2 transport: direct (main <-> utility) against brokered (backend <-> utility), same echo worker, 640-byte chunks
    const direct = await new Promise((resolve) => {
      const e = utilityProcess.fork(path.join(__dirname, 'spike-echo.js'), [], { stdio: 'inherit' }); kids.add(e);
      const t = []; const n = 5000; let i = 0, s = 0n; const buf = Buffer.alloc(640);
      e.on('message', () => { t.push(Number(process.hrtime.bigint() - s) / 1e6); if (++i >= n) { e.kill(); resolve({ p50: pctl(t, 0.5), p99: pctl(t, 0.99), max: Math.max(...t), n }); } else { s = process.hrtime.bigint(); e.postMessage({ i, pcm: buf }); } });
      e.once('spawn', () => { s = process.hrtime.bigint(); e.postMessage({ i, pcm: buf }); });
    });
    const brokered = await call({ cmd: 'echoBrokered', n: 5000 });
    out.p2transport = { direct, brokered, p50DeltaMs: +(brokered.p50 - direct.p50).toFixed(3), p99DeltaMs: +(brokered.p99 - direct.p99).toFixed(3) };
    out.checks.P2transport = out.p2transport.p50DeltaMs <= 10 && out.p2transport.p99DeltaMs <= 50;

    // P2 transcription through the brokered port, with the unmodified AsrEngine, against the same engine started the normal way
    const { Models } = require(path.join(ROOT, 'src/asr/models'));
    const m = new Models(dir); const model = m.resolve('auto');
    const wav = path.join(ROOT, 'test/fixtures/speech-0.wav');
    if (model && m.vadInstalled()) {
      const viaBackend = await call({ cmd: 'transcribePort', model, vadPath: m.vadPath(), wav });
      const { AsrEngine } = require(path.join(ROOT, 'src/asr/engine'));
      const { wavToPcm16 } = require(path.join(ROOT, 'src/audio/pcm'));
      const engine = new AsrEngine({}); await engine.start(model, { vadPath: m.vadPath(), threads: 2 });
      const pcm = wavToPcm16(fs.readFileSync(wav)); const times = []; let text = '';
      for (let k = 0; k < 6; k++) { const s = Date.now(); text = await engine.transcribe(pcm); times.push(Date.now() - s); }
      engine.stop();
      out.p2transcribe = { identical: viaBackend.text === text, text: text.slice(0, 50), viaBackendMs: viaBackend.times, directMs: times };
      out.checks.P2transcribe = viaBackend.ok !== false && viaBackend.text === text;
    } else out.p2transcribe = 'skipped: no speech model';

    // P5: SIGKILL the backend; what is left?
    const h = await call({ cmd: 'spawnHelper' });
    const held = await call({ cmd: 'holdWorker' });   // a worker the backend holds a port to, as it would hold the speech engine's
    const wpids = [held.workerPid].filter(alive);
    const t0 = Date.now();
    process.kill(h.pid, 'SIGKILL');
    while (backendExit === null && Date.now() - t0 < 5000) await sleep(20);
    // main's supervisor part: it forked the workers for the backend, so it ends them when the backend is gone
    if (!process.env.SPIKE_NO_SUPERVISE) spawned.forEach((w) => { try { w.kill(); } catch { /* gone */ } });
    await sleep(2000 - Math.min(2000, Date.now() - t0));
    out.p5 = { backendGoneMs: backendExit ? backendExit - t0 : null, workersAliveBefore: wpids.length, workersAliveAfter2s: wpids.filter(alive).length, nativeHelperStillAlive: alive(h.helperPid) };
    out.checks.P5 = out.p5.workersAliveAfter2s === 0;   // the helper is recorded, not gated: see README
    try { process.kill(h.helperPid, 'SIGKILL'); } catch { /* gone */ }
  } catch (e) { out.error = String(e && e.stack || e); out.checks.nothingThrew = false; }
  const failed = Object.entries(out.checks).filter(([, v]) => !v).map(([k]) => k);
  console.log('RESULT ' + JSON.stringify(out, null, 1));
  console.log(failed.length ? 'SPIKE_FAILED ' + failed.join(', ') : 'SPIKE_OK');
  for (const k of kids) { try { k.kill(); } catch { /* gone */ } }
  app.exit(failed.length ? 1 : 0);
});
