'use strict';
// The worker's side of the channel to the process that started it (src/core/worker-process.js is the parent's side). A worker is an
// Electron utilityProcess inside the app (messages come through process.parentPort) and a forked Node process everywhere else (tests, the
// headless server: process.send / process.on('message')). The messages are the same plain objects either way.
function parentChannel() {
  const port = process.parentPort;
  if (port) {
    return {
      on: (handler) => port.on('message', (e) => handler(e.data)),
      send: (m) => port.postMessage(m),
      onDisconnect: (fn) => port.on('close', fn),
    };
  }
  return {
    on: (handler) => process.on('message', handler),
    send: (m) => process.send(m),
    onDisconnect: (fn) => process.on('disconnect', fn),
  };
}

module.exports = { parentChannel };
