'use strict';
// A worker for test/worker-process.test.js: answers over the parent channel, the way the speech and speaker workers do.
const { parentChannel } = require('../../src/core/worker-channel');
const ch = parentChannel();
ch.on((m) => {
  if (m.t === 'echo') ch.send({ t: 'echoed', isBuffer: Buffer.isBuffer(m.buf), len: m.buf.length, back: m.buf, n: m.n, label: m.label });
  else if (m.t === 'exit') process.exit(m.code);
  else if (m.t === 'env') ch.send({ t: 'env', value: process.env.WB_TEST_VALUE || null });
});
ch.onDisconnect(() => process.exit(0));
ch.send({ t: 'ready' });
