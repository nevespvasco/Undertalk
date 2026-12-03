'use strict';
// The writer behind <userData>/logs/app.log. Every console.log / warn / error of the app (and the warnings of the pages) goes through it,
// and the main process is also the HTTP server, so a blocking write per line (appendFileSync) stalled everything else while it ran.
// Lines written in the same moment are joined into one append, one append is in flight at a time (so the order is kept), and a write
// that fails (disk full) is dropped: the log must never be what stops the app. `flushSync` is for exit, where an async write would be lost.
// Pure Node (fs injectable), so it is tested without Electron.

function createLogWriter(file, fs = require('node:fs')) {
  let queue = [];
  let writing = false;
  let scheduled = false;
  let waiters = [];

  const idle = () => { if (!writing && !scheduled && !queue.length) for (const done of waiters.splice(0)) done(); };
  const pump = () => {
    if (writing) return;
    if (!queue.length) { idle(); return; }
    writing = true;
    const text = queue.join('');
    queue = [];
    fs.appendFile(file, text, () => { writing = false; pump(); });
  };

  return {
    write(line) {
      queue.push(line);
      if (scheduled) return;
      scheduled = true;
      setImmediate(() => { scheduled = false; pump(); });
    },
    // resolves when everything written so far has reached the file (a write that failed counts as done: it is dropped)
    drain() { return new Promise((done) => { waiters.push(done); idle(); }); },
    flushSync() {
      if (!queue.length) return;
      const text = queue.join('');
      queue = [];
      try { fs.appendFileSync(file, text); } catch { /* disk full: keep going */ }
    },
  };
}

module.exports = { createLogWriter };
