'use strict';
// Run with Electron itself (a main script):  electron scripts/verify-workers-electron.js [modelsDir]
// Proves, in the real thing, that the speech engine and the two speaker workers run as Electron utility processes (src/core/worker-process.js)
// without ELECTRON_RUN_AS_NODE, and still do their work: transcribe, embed voices, and diarize (with sherpa and with the app's own pipeline).
// Needs the speech, voice and segmentation models (npm run models, or the app's own models folder). Exit 0 = all of it worked.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app } = require('electron');

const ROOT = path.join(__dirname, '..');
const dir = process.argv.find((a, i) => i > 0 && fs.existsSync(a) && fs.statSync(a).isDirectory()) || process.env.WB_MODELS_DIR || path.join(os.homedir(), '.config', 'Undertalk', 'models');

app.whenReady().then(async () => {
  const out = { electron: process.versions.electron, runAsNodeInParent: process.env.ELECTRON_RUN_AS_NODE || null, checks: {} };
  const check = (name, ok, detail) => { out.checks[name] = { ok: !!ok, ...(detail !== undefined ? { detail } : {}) }; };
  try {
    const { AsrEngine } = require('../src/asr/engine');
    const { Models } = require('../src/asr/models');
    const { wavToPcm16 } = require('../src/audio/pcm');
    const { diarize } = require('../src/speakers/diarizer');
    const { diarizeOwned } = require('../src/speakers/owned');
    const { transcribePcm } = require('../src/recording/import');
    const m = new Models(dir);
    const model = m.resolve('auto');
    if (!model || !m.vadInstalled() || !m.speakerInstalled() || !m.segmentationInstalled()) throw new Error(`models are missing in ${dir}`);
    const speakerModel = m.speakerPath();
    const wav = process.env.WB_VERIFY_WAV || path.join(ROOT, 'test', 'fixtures', 'speech-0.wav');
    const pcm = wavToPcm16(fs.readFileSync(wav));

    // 1. the speech engine, as a utility process
    const engine = new AsrEngine({ speakerModel: () => speakerModel, segmentationModel: () => m.segmentationPath() });
    const t0 = Date.now();
    await engine.start(model, { vadPath: m.vadPath(), threads: 2, speakerModel });
    out.engineStartMs = Date.now() - t0;
    const utilities = app.getAppMetrics().filter((p) => p.type === 'Utility');
    out.utilityProcesses = utilities.map((p) => `${p.name || p.serviceName || '?'} (pid ${p.pid})`);
    check('the speech engine is an Electron utility process', utilities.some((p) => p.pid === engine.live.child.pid), { enginePid: engine.live.child.pid, name: utilities.find((p) => p.pid === engine.live.child.pid)?.name });
    const text = await engine.transcribe(pcm);
    check('it transcribes', typeof text === 'string' && text.trim().length > 0, text.slice(0, 60));
    const segs = await transcribePcm(engine, pcm);
    check('the live path (voice activity, recognizer, voice embedding) gives segments with embeddings', segs.length > 0 && segs.every((s) => s.embedding?.length > 0), { segments: segs.length, dims: segs[0]?.embedding?.length });
    check('audio and embeddings arrive as the types the app expects', segs.every((s) => s.embedding instanceof Float32Array || Array.isArray(s.embedding) || ArrayBuffer.isView(s.embedding)));
    engine.stop();

    // 2. the sherpa diarization worker (one process per call)
    const common = { pcm, segmentation: m.segmentationPath(), embedding: speakerModel, threads: 2 };
    const sherpa = await diarize({ ...common });
    check('the diarization worker answers', Array.isArray(sherpa.turns) && sherpa.turns.length > 0 && Array.isArray(sherpa.voices) && sherpa.voices.length > 0, { turns: sherpa.turns.length, voices: sherpa.voices.length });
    check('a voice comes back as numbers (centroid)', sherpa.voices.every((v) => v.centroid && v.centroid.length > 0), sherpa.voices[0]?.centroid?.length);

    // 3. the app's own speaker pipeline (onnxruntime-node), one shot
    const owned = await diarizeOwned({ ...common });
    check('the owned speaker pipeline answers', Array.isArray(owned.turns) && owned.turns.length > 0 && Array.isArray(owned.voices), { turns: owned.turns.length, voices: owned.voices.length });
  } catch (e) { check('nothing threw', false, String(e && e.stack || e).split('\n').slice(0, 4).join(' | ')); }
  const failed = Object.entries(out.checks).filter(([, c]) => !c.ok).map(([k]) => k);
  console.log('VERIFY_WORKERS ' + JSON.stringify(out, null, 1));
  console.log(failed.length ? `VERIFY_FAILED ${failed.join('; ')}` : 'VERIFY_OK');
  app.exit(failed.length ? 1 : 0);
});
