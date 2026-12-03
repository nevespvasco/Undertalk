'use strict';
// Run with Electron itself (a main script):  electron scripts/verify-brokered-worker.js [modelsDir]
// Proves, in the real thing, the worker seam used to run the server in its own process: the speech worker is started with WB_ATTACH_PORT=1,
// is handed one end of a MessageChannelMain, and the unmodified AsrEngine drives it through a PortWorker given to setWorkerSpawner.
// Needs the speech model (npm run models, or the app's own models folder). Exit 0 = it transcribed through the port.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app, utilityProcess, MessageChannelMain } = require('electron');

const ROOT = path.join(__dirname, '..');
const dir = process.argv.find((a, i) => i > 0 && fs.existsSync(a) && fs.statSync(a).isDirectory()) || process.env.WB_MODELS_DIR || path.join(os.homedir(), '.config', 'Undertalk', 'models');

app.whenReady().then(async () => {
  const out = { electron: process.versions.electron, checks: {} };
  const check = (name, ok, detail) => { out.checks[name] = { ok: !!ok, ...(detail !== undefined ? { detail } : {}) }; };
  try {
    const { PortWorker, setWorkerSpawner } = require('../src/core/worker-process');
    const { AsrEngine } = require('../src/asr/engine');
    const { Models } = require('../src/asr/models');
    const { wavToPcm16 } = require('../src/audio/pcm');
    const m = new Models(dir);
    const model = m.resolve('auto');
    if (!model || !m.vadInstalled()) throw new Error(`the speech models are missing in ${dir}`);
    const pcm = wavToPcm16(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'speech-0.wav')));

    // the normal way first: what the brokered answer must equal
    const plain = new AsrEngine({});
    await plain.start(model, { vadPath: m.vadPath(), threads: 2 });
    const want = await plain.transcribe(pcm);
    plain.stop();

    // main starts the worker (as it would for the backend) and brokers a port
    let started = null;
    setWorkerSpawner((script, { env, name }) => {
      const { port1, port2 } = new MessageChannelMain();
      const proc = utilityProcess.fork(script, [], { env: { ...env, WB_ATTACH_PORT: '1' }, serviceName: name, stdio: 'inherit' });
      proc.once('spawn', () => proc.postMessage({ t: '__attach' }, [port2]));
      started = proc;
      return new PortWorker(port1, { pid: undefined, events: true, kill: () => proc.kill() });
    });
    const engine = new AsrEngine({});
    await engine.start(model, { vadPath: m.vadPath(), threads: 2 });
    const got = await engine.transcribe(pcm);
    check('the worker is a utility process started with WB_ATTACH_PORT', !!started && started.pid > 0, { pid: started?.pid });
    check('it transcribes through the port, to the same text as the normal way', got === want && got.trim().length > 0, got.slice(0, 50));
    engine.stop();
    const exited = await new Promise((r) => { const t = setTimeout(() => r(false), 4000); started.once('exit', () => { clearTimeout(t); r(true); }); });
    check('stopping the engine ends that process', exited);
    setWorkerSpawner(null);
  } catch (e) { check('nothing threw', false, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
  const failed = Object.entries(out.checks).filter(([, c]) => !c.ok).map(([k]) => k);
  console.log('VERIFY_BROKERED ' + JSON.stringify(out, null, 1));
  console.log(failed.length ? `VERIFY_FAILED ${failed.join('; ')}` : 'VERIFY_OK');
  app.exit(failed.length ? 1 : 0);
});
