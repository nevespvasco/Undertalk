'use strict';
// The owned speaker pipeline needs onnxruntime-node's native binding, which has no build for an Intel Mac. There the app must
// quietly use the sherpa pipeline (the one that always worked), not raise four "Cannot find module" errors per recording.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { open } = require('../src/core/db');
const { Bus } = require('../src/core/events');
const { Notes } = require('../src/core/notes');
const { Settings } = require('../src/core/settings');
const { Speakers } = require('../src/speakers/store');
const { RecordingManager } = require('../src/recording/manager');
const { ownedAvailable } = require('../src/speakers/owned');
const { tmpDir } = require('./helpers');

test('ownedAvailable: true only when onnxruntime-node has a binding for this platform and arch', () => {
  const root = tmpDir('wb-ort-');
  const bin = (p, a) => { fs.mkdirSync(path.join(root, 'bin', 'napi-v6', p, a), { recursive: true }); fs.writeFileSync(path.join(root, 'bin', 'napi-v6', p, a, 'onnxruntime_binding.node'), ''); };
  bin('darwin', 'arm64'); bin('linux', 'x64');
  assert.equal(ownedAvailable({ root, platform: 'darwin', arch: 'arm64' }), true);
  assert.equal(ownedAvailable({ root, platform: 'linux', arch: 'x64' }), true);
  assert.equal(ownedAvailable({ root, platform: 'darwin', arch: 'x64' }), false, 'an Intel Mac has none');
  assert.equal(ownedAvailable({ root: path.join(os.tmpdir(), 'wb-no-such-ort'), platform: 'linux', arch: 'x64' }), false);
  assert.equal(typeof ownedAvailable(), 'boolean', 'the real probe answers for this machine');
  fs.rmSync(root, { recursive: true, force: true });
});

class FakeEngine extends EventEmitter {
  configured = []; async start() {} feed() {} async flush() {} reset() {}
  configure(o) { this.configured.push(o); }
}

function rig(t, { available }) {
  const db = open(':memory:');
  const bus = new Bus();
  const events = [];
  bus.subscribe((e) => events.push(e));
  const notes = new Notes(db, bus), settings = new Settings(db, bus), speakers = new Speakers(db, bus);
  settings.update({ speakerDetection: true, speakerDiarize: true, speakerRefine: false, speakerSplitLive: true, speakerPipeline: 'owned' });
  const spoolDir = tmpDir('wb-own-');
  t.after(() => fs.rmSync(spoolDir, { recursive: true, force: true }));
  const engine = new FakeEngine();
  const models = { resolve: () => ({ id: 'm' }), vadInstalled: () => true, vadPath: () => '/vad', speakerInstalled: () => true, speakerPath: () => '/spk', segmentationInstalled: () => true, segmentationPath: () => '/seg' };
  const mgr = new RecordingManager({ notes, engine, models, settings, platform: { capture: { mic: 'renderer', system: 'renderer' } }, bus, speakers, spoolDir, diarization: {}, ownedAvailable: () => available });
  const followed = [];
  mgr.followSpool = (a, ch) => { followed.push(ch); };
  return { notes, settings, engine, mgr, events, followed };
}

test('owned pipeline unavailable (Intel Mac): no live follower, no live turn splitting, no owned runner, no error toast', async (t) => {
  const r = rig(t, { available: false });
  assert.equal(r.mgr.ownedPipeline(r.settings.all()), false);
  const n = r.notes.create({});
  await r.mgr.start(n.id, { system: false });
  r.mgr.pushPcm(n.id, 'mic', Buffer.alloc(32000));
  assert.deepEqual(r.followed, [], 'nothing follows the spool');
  assert.equal(r.engine.configured.at(-1).splitTurns, false);
  assert.equal(r.mgr.ownedWillDiarize(), false, 'the acoustic description pass stays, as it is for sherpa');
  assert.equal(r.events.filter((e) => e.type === 'recording.warning').length, 0);
  await r.mgr.stop().catch(() => {});
});

test('owned pipeline available (Linux, Apple Silicon, Windows): behaves as before', async (t) => {
  const r = rig(t, { available: true });
  assert.equal(r.mgr.ownedPipeline(r.settings.all()), true);
  const n = r.notes.create({});
  await r.mgr.start(n.id, { system: false });
  r.mgr.pushPcm(n.id, 'mic', Buffer.alloc(32000));
  assert.deepEqual(r.followed, ['mic']);
  assert.equal(r.engine.configured.at(-1).splitTurns, true);
  assert.equal(r.mgr.ownedWillDiarize(), true);
  r.mgr.active.live = null;
  await r.mgr.stop().catch(() => {});
});

test('a person who chose the sherpa pipeline never gets the owned one, whatever the probe says', async (t) => {
  const r = rig(t, { available: true });
  r.settings.update({ speakerPipeline: 'sherpa' });
  assert.equal(r.mgr.ownedPipeline(r.settings.all()), false);
});
