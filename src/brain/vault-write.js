'use strict';
// The one edit Undertalk makes to a vault file: the checkbox of one task line (docs/adr/0008-writes-outside-the-app.md). Everything
// else in the file stays byte for byte: line endings (CRLF or LF, per line), a byte-order mark, tabs, the last line without a newline.
// The file is handled as text only to find the line; the text is UTF-8 or the file is refused.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TASK = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX\-/])(\]\s+)(.*)$/s;   // the same shape src/connectors/tasks.js reads
const DONE_DATE = /(\s)?✅️?[ ]\d{4}-\d{2}-\d{2}/;
const TASKS_MARKS = /[📅⏳🛫✅❌➕🔺⏫🔼🔽⏬🔁]/u;
const MAX_FILE = 5 * 1024 * 1024;

const lineHash = (line) => crypto.createHash('sha256').update(String(line).replace(/\r$/, '')).digest('hex').slice(0, 32);
const fileHash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);   // what src/connectors/folder.js keeps as the item's hash
const err = (message, status = 409) => Object.assign(new Error(message), { status });

// The line numbered `n` (1-based) of a text, without its line ending (a trailing \r stays out of the way), or null.
const lineOf = (text, n) => { const l = String(text).split('\n')[n - 1]; return l == null ? null : l.replace(/\r$/, ''); };

// Does this person use the Obsidian Tasks plugin's format here? Their line already carries one of its marks, or another task in the file
// has a done date. Then ticking also writes "✅ YYYY-MM-DD", the way the plugin does.
function usesTasksFormat(text, n) {
  const line = lineOf(text, n) || '';
  return TASKS_MARKS.test(line) || /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\].*✅️?[ ]\d{4}-\d{2}-\d{2}/m.test(text);
}

// setTaskState(text, n, done, { stamp }) -> { text, changed, before, after }
//   before/after are the line without its ending. changed is false when the line already is what is wanted (nothing to write).
//   stamp: 'YYYY-MM-DD' to add as the done date when ticking (and none is there); unticking removes a done date.
function setTaskState(text, n, done, { stamp = null } = {}) {
  const lines = String(text).split('\n');
  const raw = lines[n - 1];
  if (raw == null) throw err(`Line ${n} is not a task.`, 409);
  const cr = raw.endsWith('\r') ? '\r' : '';
  const body = cr ? raw.slice(0, -1) : raw;
  const m = TASK.exec(body);
  if (!m) throw err(`Line ${n} is not a task any more.`, 409);
  const cur = m[2];
  if (cur === '-') throw err('That task was cancelled in the note; it cannot be ticked.', 409);
  const isDone = cur === 'x' || cur === 'X';
  if (isDone === done) return { text: String(text), changed: false, before: body, after: body };
  let rest = m[4];
  if (done && stamp && !DONE_DATE.test(rest)) { const t = /^(.*?)(\s*)$/s.exec(rest); rest = `${t[1]} ✅ ${stamp}${t[2]}`; }
  if (!done) rest = rest.replace(DONE_DATE, '');
  const after = `${m[1]}${done ? 'x' : ' '}${m[3]}${rest}`;
  lines[n - 1] = after + cr;
  return { text: lines.join('\n'), changed: true, before: body, after };
}

// Open the file of an item for writing: it must be a regular file (not a link) that really is inside the vault folder, and UTF-8.
// -> { abs, rel, bytes, text }
function readVaultFile(root, abs) {
  let realRoot, real;
  try { realRoot = fs.realpathSync(path.resolve(root)); } catch { throw err('The vault folder is not there.', 409); }
  try { real = fs.realpathSync(abs); } catch { throw err('That note is not in the vault any more.', 409); }
  if (fs.lstatSync(abs).isSymbolicLink()) throw err('That note is a link; it is not changed.', 409);
  if (!(real === realRoot || real.startsWith(realRoot + path.sep))) throw err('That file is not inside the vault.', 400);
  const st = fs.lstatSync(real);
  if (!st.isFile()) throw err('That is not a file.', 409);
  if (st.size > MAX_FILE) throw err('That note is too big to edit.', 409);
  const bytes = fs.readFileSync(real);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw err('That note is not UTF-8 text, so it is not changed.', 409); }
  return { abs: real, rel: path.relative(realRoot, real).split(path.sep).join('/'), bytes, text };
}

module.exports = { setTaskState, usesTasksFormat, readVaultFile, lineHash, fileHash, lineOf };
