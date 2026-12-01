# Spec: Keep a project note up to date (Obsidian or Notion)

- Status: done
- Owner: —
- Related: [ADR 0011](../../docs/adr/0011-writes-outside-the-app.md), [ADR 0004](../../docs/adr/0004-project-sources.md), issue #103, `docs/access.md`

## Goal

A person can ask Undertalk to keep one marked block of a project note (a note in their vault, or a callout on a Notion page) up to date
with the project's meetings, decisions, open promises and people, and every update waits for their approval with the exact change shown.

## Done when

- [x] ADR 0011 covers writing to the vault and to Notion; defaults: off per project and per source, one approval per update, no standing "keep updated" rule.
- [x] No target chosen = off. A target is chosen on the project page (`PUT /api/projects/:id/note`); the source's grant must also list `vault.projectNote` / `notion.projectNote` (access sheet).
- [x] Only the block between `<!-- undertalk:project -->` and `<!-- /undertalk:project -->` changes in Markdown; byte-for-byte tests with CRLF, a byte-order mark, no trailing newline, text after the block; damaged or duplicated markers are refused.
- [x] Notion: one callout block titled "Undertalk · name" is managed; the rest of the page is untouched (tested against a fake Notion).
- [x] Meetings are linked with the file names the Obsidian export uses (`undertalk_id` lookup, else `slugFileName`).
- [x] Facts only, no AI, no `- [ ]` checkboxes (they would become tasks).
- [x] Notion never gets a meeting (or its decisions and promises) from a source kept on this computer; checked again when the write runs.
- [x] Already up to date: not proposed; already so when run: success without a write. Undo proposes the previous block (or removes the block).
- [x] File changed since the proposal: not written, says why.
- [x] Access log entry per write (never the words). en + pt strings.
- [ ] Empty: a project with nothing yet gets a block with only its heading. Error: a proposal that cannot be made says why (no target, grant off, markers damaged, note changed). Loading: n/a.

## Out of scope

- A schedule or "keep updated" rule that approves by itself (rejected in ADR 0011).
- Reading the note back, or AI wording; two-way sync.
- A refresh when the remote Notion block was deleted by hand: stop and choose the page again.

## Constraints

- Privacy / access: Obsidian stays on this computer; Notion receives only shareable meetings' titles, accepted decisions and open promises with owners. Transcripts never.
- Platforms: plain `fs`; only exercised on Linux.
- Size: at most 8 meetings, 10 decisions, 10 promises, 12 people.

## Plan

1. `src/brain/project-note.js` (block, render, diff), migration v41 `project_notes`, `Projects.note/setNote`.
2. `src/brain/actions-projectnote.js` (two handlers), Notion client block helpers.
3. Routes, project page panel, access sheet, docs.

## Test plan

- Automated: `node --test --test-concurrency=1 test/project-note.test.js test/project-note-app.test.js`.
- Manual (UI): not run in a window; routes tested against the real app. The project page panel is a few lines of markup.
