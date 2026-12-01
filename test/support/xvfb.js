'use strict';
// Waits until an Xvfb display started by a live test accepts connections, instead of sleeping a fixed time: on a busy CI runner
// Xvfb can take longer than a second, and a browser started before it is up exits at once ("Missing X server"), so the test
// then waits its whole budget for a page that never opened.
const fs = require('node:fs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForDisplay(display, { timeoutMs = 15000 } = {}) {
  const socket = `/tmp/.X11-unix/X${String(display).replace(/^:/, '')}`;
  for (const end = Date.now() + timeoutMs; Date.now() < end;) {
    if (fs.existsSync(socket)) return true;
    await sleep(100);
  }
  return false;
}

module.exports = { waitForDisplay };
