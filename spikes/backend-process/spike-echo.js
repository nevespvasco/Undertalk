'use strict';
// S0 spike: answers every message at once. Run by main either as a plain child (messages on parentPort) or handed a port by main.
const port = process.parentPort;
let out = null;
port.on('message', (e) => {
  if (e.ports && e.ports.length) { out = e.ports[0]; out.on('message', (m) => out.postMessage(m.data)); out.start(); return; }
  port.postMessage(e.data);
});
