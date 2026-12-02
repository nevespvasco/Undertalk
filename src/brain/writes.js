'use strict';
// What every write OUTSIDE the app shares (docs/adr/0011-writes-outside-the-app.md): the atomic file write and a small diff to show
// before approval. (The list of kinds that can never run by themselves is WRITE_KINDS in src/access/grants.js; each handler says
// `writes: true`, and test/access-write-kinds.test.js fails when the two disagree.) Pure helpers; nothing here decides who may write (that is
// `can(source, 'action.<kind>')` in src/access/grants.js, checked when a proposal is made and again when it runs).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Replace a file with `bytes`: write beside it, flush, rename over it, keep its permissions. A crash leaves the old file or the new one,
// never half of one. The temporary name starts with a dot and ends in .tmp, so no scan or sync ever reads it as a note.
function atomicWrite(abs, bytes) {
  const dir = path.dirname(abs);
  const tmp = path.join(dir, `.${path.basename(abs)}.undertalk-${crypto.randomBytes(4).toString('hex')}.tmp`);
  const mode = fs.statSync(abs).mode & 0o777;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    fs.writeSync(fd, bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, abs);
  } catch (e) {
    if (fd != null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
    try { fs.unlinkSync(tmp); } catch { /* nothing to remove */ }
    throw e;
  }
}

// The change as a person reads it: "-" the old line, "+" the new one, under a heading saying where.
const diffText = (where, before, after) => `${where}\n\n- ${before.replace(/^\uFEFF/, '')}\n+ ${after.replace(/^\uFEFF/, '')}`;   // a byte-order mark is not something to read

const isoDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

module.exports = { atomicWrite, diffText, isoDay };
