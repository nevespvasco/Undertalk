'use strict';
// The tray menu as data (electron/tray-menu.js): "Check for updates" is there only where updates work, and the recording item
// follows the recording. The updater is loaded after the window and the tray exist, so the menu is rebuilt once it is ready.
const test = require('node:test');
const assert = require('node:assert/strict');
const { trayMenu } = require('../electron/tray-menu');

const on = { open() {}, toggleRecording() {}, toggleDictation() {}, checkForUpdates() {}, quit() {} };
const labels = (t) => t.filter((x) => x.label).map((x) => x.label);

test('tray menu: "Check for updates" appears only when updates are set up', () => {
  assert.deepEqual(labels(trayMenu({ recording: false, dictationEnabled: true, updates: false, on })), ['Open Undertalk', 'Start a new recording', 'Toggle dictation', 'Quit']);
  assert.deepEqual(labels(trayMenu({ recording: false, dictationEnabled: true, updates: true, on })), ['Open Undertalk', 'Start a new recording', 'Toggle dictation', 'Check for updates', 'Quit']);
});

test('tray menu: the recording item and the dictation item follow the state', () => {
  const t = trayMenu({ recording: true, dictationEnabled: false, updates: false, on });
  assert.ok(labels(t).includes('Stop recording'));
  assert.equal(t.find((x) => x.label === 'Toggle dictation').enabled, false);
});

test('tray menu: each item calls its action', () => {
  const calls = [];
  const spy = Object.fromEntries(Object.keys(on).map((k) => [k, () => calls.push(k)]));
  for (const item of trayMenu({ recording: false, dictationEnabled: true, updates: true, on: spy })) item.click?.();
  assert.deepEqual(calls, ['open', 'toggleRecording', 'toggleDictation', 'checkForUpdates', 'quit']);
});
