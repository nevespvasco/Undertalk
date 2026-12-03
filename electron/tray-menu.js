'use strict';
// The tray menu as plain data, so what it offers is tested without Electron. electron/main.js gives it the actions.
// recording: a recording is running. dictationEnabled: the setting. updates: automatic updates are set up on this installation.
function trayMenu({ recording, dictationEnabled, updates, on }) {
  return [
    { label: 'Open Undertalk', click: on.open },
    { label: recording ? 'Stop recording' : 'Start a new recording', click: on.toggleRecording },
    { label: 'Toggle dictation', click: on.toggleDictation, enabled: !!dictationEnabled },
    ...(updates ? [{ label: 'Check for updates', click: on.checkForUpdates }] : []),
    { type: 'separator' },
    { label: 'Quit', click: on.quit },
  ];
}

module.exports = { trayMenu };
