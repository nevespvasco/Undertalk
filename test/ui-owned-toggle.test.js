'use strict';
// Real browser: Settings → Audio. Where the owned speaker pipeline cannot run (an Intel Mac), the "Analyse speakers while
// recording" switch is off and cannot be turned on, with a line saying why; elsewhere it is an ordinary switch.
// Skipped where there is no headless Chromium (test/support/cdp.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');
const { browserMissing, launch } = require('./support/cdp');

const skip = browserMissing() || false;

async function boot(t, available) {
  const dataDir = tmpDir('wb-ui-');
  const app = createApp({ dataDir, version: 'test', detect: false });
  await app.ready;
  app.recording.ownedAvailable = () => available;
  app.settings.update({ setupSeen: true, speakerDetection: true, speakerDiarize: true, speakerPipeline: 'owned' });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  const b = await launch();
  t.after(async () => { b.close(); await srv.close(); app.close(); await app.settled; fs.rmSync(dataDir, { recursive: true, force: true }); });
  await b.goto(`http://127.0.0.1:${port}/?token=${token}#/settings/audio`);
  await b.waitFor(`!!document.querySelector('#set-pipeline')`, 15000);
  return { app, b };
}

test('Settings: no owned pipeline on this machine → the switch is off, disabled, and says why', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t, false);
  assert.equal(await b.evaluate(`document.querySelector('#set-pipeline').disabled`), true);
  assert.equal(await b.evaluate(`document.querySelector('#set-pipeline').checked`), false);
  assert.match(await b.evaluate(`document.querySelector('#set-pipeline').closest('.set-row').textContent`), /Not available on this computer/);
});

test('Settings: the owned pipeline is available → an ordinary switch, on', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t, true);
  assert.equal(await b.evaluate(`document.querySelector('#set-pipeline').disabled`), false);
  assert.equal(await b.evaluate(`document.querySelector('#set-pipeline').checked`), true);
  assert.doesNotMatch(await b.evaluate(`document.querySelector('#set-pipeline').closest('.set-row').textContent`), /Not available on this computer/);
});
