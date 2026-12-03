'use strict';
// The worker's side of the channel to the process that started it (src/core/worker-process.js is the parent's side). A worker is an
// Electron utilityProcess inside the app (messages come through process.parentPort) and a forked Node process everywhere else (tests, the
// headless server: process.send / process.on('message')). The messages are the same plain objects either way.
// attachable(parent, { events }): the channel of a worker whose real peer is not its parent but a port the parent sends in a message
// ({ t: '__attach' } with one port): the backend process talks to the worker directly while the main process only started it. Until
// the port arrives, what the worker sends waits and nothing from the parent reaches the handlers; after it, only the port is used.
// parent: { on('message', (e) => ...), postMessage }. events: the attached port gives { data } (MessagePortMain) rather than the data.
function attachable(parent, { events = true } = {}) {
  let port = null;
  const handlers = [], closers = [], outbox = [];
  const feed = (m) => { for (const h of handlers) h(m); };
  parent.on('message', (e) => {
    if (e.data && e.data.t === '__attach' && e.ports && e.ports[0]) {
      if (port) return;
      port = e.ports[0];
      port.on('message', (ev) => feed(events ? ev.data : ev));
      port.on('close', () => { for (const c of closers) c(); });
      port.start?.();
      for (const m of outbox.splice(0)) port.postMessage(m);
    }
    // anything else from the parent is not for the worker once it is attached; before that only the attach message is expected
  });
  parent.on('close', () => { if (!port) for (const c of closers) c(); });
  return {
    on: (handler) => handlers.push(handler),
    send: (m) => { if (port) port.postMessage(m); else outbox.push(m); },
    onDisconnect: (fn) => closers.push(fn),
    get attached() { return !!port; },
  };
}

function parentChannel() {
  const port = process.parentPort;
  if (port && process.env.WB_ATTACH_PORT === '1') return attachable(port);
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

module.exports = { parentChannel, attachable };
