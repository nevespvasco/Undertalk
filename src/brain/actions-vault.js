'use strict';
// Actions that change a file in the user's vault or folder (docs/adr/0011-writes-outside-the-app.md). Same rules as src/brain/actions.js:
// proposed with the exact change, run only when approved, with exactly those arguments. The grant of the source must list the kind
// (off by default), and it is checked when proposing and again when running.
//
// vault.checkTask: tick (or untick) one task line. Applied only if the file is still what Undertalk read and the line is still
// the line that was shown; otherwise nothing is written and the proposal says why. One line, one checkbox (and the Tasks plugin's done
// date where that format is in use); the rest of the file is the same bytes. Written atomically.
const path = require('node:path');
const { atomicWrite, diffText, isoDay } = require('./writes');
const { setTaskState, usesTasksFormat, readVaultFile, lineHash, fileHash, lineOf } = require('./vault-write');

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const VAULT_KINDS = ['obsidian', 'folder'];

function vaultOf(items, sourceId) {
  const source = items.source(sourceId);
  if (!source || !VAULT_KINDS.includes(source.kind)) throw err('That is not a vault or a folder of notes.', 404);
  const root = String(source.config?.path || '');
  if (!root) throw err('No folder is set for this source.', 409);
  return { source, root };
}

const HANDLERS = {
  'vault.checkTask': {
    label: 'Obsidian vault',
    provider: 'vault',
    writes: true,   // changes something outside Undertalk (docs/adr/0011-writes-outside-the-app.md, WRITE_KINDS in src/access/grants.js)
    ready: ({ items }) => items.sources().some((s) => VAULT_KINDS.includes(s.kind) && s.enabled),
    // input: { itemId, line, done }; expectLine: for an undo, the line as it must be now (the stored copy is older than our own write)
    build({ itemId, line, done, expectLine } = {}, deps) {
      const { items } = deps;
      const n = Number(line);
      if (!Number.isInteger(n) || n < 1) throw err('Say which line of the note.');
      const item = items.item(itemId);
      if (!item || item.deletedAt) throw err('That note is not here any more.', 404);
      const { source, root } = vaultOf(items, item.sourceId);
      if (!item.path) throw err('That note has no file.', 409);
      const f = readVaultFile(root, item.path);
      if (expectLine == null && fileHash(f.bytes) !== item.hash) throw err('The note changed since Undertalk read it. Wait a moment for it to be read again, then try again.', 409);
      const stamp = done && usesTasksFormat(f.text, n) ? isoDay(deps.now ? deps.now() : Date.now()) : null;
      const cur = lineOf(f.text, n);
      if (expectLine != null && cur !== String(expectLine)) throw err('The line is not what it was when it was changed, so it is not changed back.', 409);
      const r = setTaskState(f.text, n, !!done, { stamp });
      if (!r.changed) throw err(done ? 'That task is already ticked in the note.' : 'That task is already open in the note.', 409);
      const where = `${source.name || 'Vault'} › ${f.rel} › line ${n}`;
      const verb = done ? 'Tick' : 'Untick';
      return {
        title: `${verb} “${r.before.replace(/^\s*(?:[-*+]|\d+[.)])\s+\[.\]\s+/, '').slice(0, 80)}” in ${f.rel}`,
        args: { sourceId: source.id, itemId: item.id, relPath: f.rel, line: n, done: !!done, stamp, before: r.before, after: r.after, lineHash: lineHash(r.before), fileHash: fileHash(f.bytes), preview: diffText(where, r.before, r.after) },
      };
    },
    // Re-reads the file first. The same file bytes as when it was shown, or the line already as wanted (nothing to do), or nothing is written.
    async run(args, deps) {
      const { items } = deps;
      const { root } = vaultOf(items, args.sourceId);
      const item = items.item(args.itemId);
      const abs = item?.path || path.join(root, args.relPath);
      const f = readVaultFile(root, abs);
      if (f.rel !== args.relPath) throw err('The note moved since it was shown, so it was not changed.', 409);
      if (lineOf(f.text, args.line) === args.after) return { path: args.relPath, line: args.line, changed: false, before: args.before, after: args.after };   // already so: done, nothing to write
      if (fileHash(f.bytes) !== args.fileHash) throw err('The note changed since this was shown, so nothing was written. Propose it again.', 409);
      if (lineHash(lineOf(f.text, args.line) ?? '') !== args.lineHash) throw err('The line changed since this was shown, so nothing was written.', 409);
      const r = setTaskState(f.text, args.line, !!args.done, { stamp: args.stamp || null });
      if (!r.changed) return { path: args.relPath, line: args.line, changed: false, before: args.before, after: args.after };
      if (r.after !== args.after) throw err('The edit is not the one that was shown, so nothing was written.', 409);
      atomicWrite(f.abs, Buffer.from(r.text, 'utf8'));
      try { deps.rescan?.(args.sourceId); } catch { /* the watcher will see it */ }
      return { path: args.relPath, line: args.line, changed: true, before: args.before, after: args.after };
    },
    // the access log line: where, never the words
    logDetail: (args) => `line ${args.line} ${args.done ? 'ticked' : 'unticked'}`,
    // the opposite edit, as the input of a new proposal (the person approves it like any other)
    reverse: (args, result) => (result?.changed ? { itemId: args.itemId, line: args.line, done: !args.done, expectLine: result.after } : null),
  },
};

module.exports = { HANDLERS, VAULT_KINDS };
