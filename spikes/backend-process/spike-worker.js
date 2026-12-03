'use strict';
// S0 spike: the real speech worker (src/asr/worker.js) talking over a port main handed in instead of its own parentPort.
// (process.parentPort cannot be redefined, so the channel module's export is replaced before the worker loads: this is the "attach by
// port" seam of stage S2, done here from outside.)
process.parentPort.once('message', (e) => {
  const attached = e.ports[0];
  attached.start();
  require('../../src/core/worker-channel').parentChannel = () => ({
    on: (handler) => attached.on('message', (ev) => handler(ev.data)),
    send: (m) => attached.postMessage(m),
    onDisconnect: (fn) => attached.on('close', fn),
  });
  require('../../src/asr/worker.js');
});
