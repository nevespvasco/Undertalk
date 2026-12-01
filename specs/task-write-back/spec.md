# Spec: Tick a task at its source (Obsidian first)

- Status: done for Obsidian and plain folders; GitHub and Linear are follow-ups
- Owner: —
- Related: [ADR 0008](../../docs/adr/0008-writes-outside-the-app.md), [ADR 0003](../../docs/adr/0003-task-list.md), issue #97, `docs/access.md`

## Goal

When a person ticks a task in Undertalk that is a checkbox line of a note in their vault, Undertalk can also tick that line in the
file, but only if they switched that on for the vault and approve the exact change.

## Done when

- [x] ADR 0008 and the defaults: off, per source, one approval per tick, never automatic.
- [x] New action `vault.checkTask`; allowed only when the source's grant lists it; the access sheet has the checkbox for vaults and folders.
- [x] Ticking in Tasks still marks "done here" immediately; where the grant allows it, a proposal also waits in the Inbox with a "-/+" diff.
- [x] Only the checkbox (and `✅ YYYY-MM-DD` when the line or the file uses the Tasks plugin format) changes; byte-for-byte tests with CRLF, a byte-order mark, tabs, nested and numbered lists, the same task text twice, a last line without a newline.
- [x] File changed since it was read (proposal) or since it was shown (approval) → nothing is written, the error says why.
- [x] Already in the wanted state → success without a write (idempotent).
- [x] Undo: `POST /api/outbound/:id/undo` proposes the reverse edit; reopening a task that is done in the file does the same.
- [x] Atomic write (temporary file + rename), file mode kept; links, non-UTF-8 files and paths outside the vault are refused.
- [x] Access log entry per write (kind and line number, never the words).
- [x] `docs/access.md` and README updated; en + pt strings.
- [ ] GitHub issue / Linear issue write-back — later, same rules.
- [ ] Empty / no-data behaviour: a task whose source has no grant shows no proposal and nothing changes.
- [ ] Error behaviour: a proposal that cannot be made (the note changed) says so in a message; the tick here stands.
- [ ] Loading: n/a.

## Out of scope

- "Always for this vault" (rejected in ADR 0008).
- Editing task text, dates or priority; moving or creating files.
- Recurring tasks (the Tasks plugin's `🔁`): the done date is added, the next occurrence is not created.

## Constraints

- Privacy / access: nothing leaves the machine; the source's grant decides; the log keeps no text.
- Platforms: plain Node `fs`; rename over an open file is atomic on Linux and macOS; on Windows an editor holding the file open can make it fail, which is reported and leaves the file as it was. Only exercised on Linux.
- Performance / size: files over 5 MB are not edited.

## Plan

1. `src/brain/vault-write.js` (the edit), `src/brain/writes.js` (atomic write, diff, never-automatic kinds).
2. `src/brain/actions-vault.js` (handler), `Actions.undo`, `Tasks.writeBack`, routes, access sheet, Inbox preview.
3. Docs.

## Test plan

- Automated: `node --test --test-concurrency=1 test/vault-write.test.js test/vault-write-app.test.js`.
- Manual (UI): not run in a window. The routes the pages call are tested against the real app (`createApp` + `createServer`); the Inbox and Tasks changes are a few lines of markup/strings and were not looked at in a browser or in Electron.
