# ADR 0028 — One Access module answers every grant question, and nothing runs without it

- Status: accepted
- Extends: ADR 0002 (access grants), ADR 0011 (writes outside the app)

## Context

ADR 0002 made `can(source, op)` (`src/access/grants.js`) the one rule for what a source may give. The rule stayed one place,
but the questions around it did not. Asking "may this meeting go to the AI server?" meant finding the meeting's source, reading the
server in use and calling `can`; that was written four times (`mayShare` in `app.js`, `allowedFor` for MCP, the task list's
`shared`, the export check). "Is this source on at all?" was typed by hand in nine places, and "may this action run?" lived in
`app.js`. Six constructors defaulted to `mayShare = () => true`, and two modules (`AiService`, `Translator`) allowed everything
when the closure was never assigned. A source row with no read level counted as `'part'` in the connectors and `'all'` in
`grants.js`. The write kinds that may never be automatic (`WRITE_KINDS`) were a hand-kept list in `src/brain`, which made
`src/access` depend on `src/brain`.

## Decision

1. **`src/access/index.js` is the module everything asks.** `new Access({ items, notes, llmConfig, providerOf })` has three
   methods: `may(op, kind, id, opts)` (kind `note`, `item` or `source`), `mayAct(kind, args)` and `visible(source)`. It reads the AI
   server in use on every question and caches nothing, so narrowing a grant takes effect at once (docs/access.md).
2. **`grants.js` stays the rule over one source row** (`can`, `grantOf`, `levelOf`, `blockedReason`, `grantColumns`,
   `WRITE_KINDS`). Only code that is handed a source row and acts on it (connectors, live-search adapters, `search/live.js`,
   `importers/mbox.js`, the item store) may require it; `test/access-seam.test.js` fails for any other file.
3. **Fail closed.** `AiService`, `Translator`, `Briefs`, `ProjectPages`, `Days`, `Digest`, `Timeline`, `ProjectSuggestions`,
   `Ideas`, `Asks`, `Actions`, `McpProposals` and the MCP reader take `access` as a required constructor argument and throw without
   it. The `() => true` defaults and the property assignments in `app.js` are gone.
4. **One default read level.** A source row with no (or an unknown) level reads as `'all'`, as the stored column does; no source reads
   nothing. `levelOf` and `blockedReason` moved from `src/connectors/chat.js` into `grants.js`.
5. **`WRITE_KINDS` lives in `grants.js`**, and each write handler says `writes: true`; `test/access-write-kinds.test.js` fails when
   the two disagree.
6. **No behaviour changed.** `test/access-parity.test.js` answers about 1,500 questions (every read level × AI reach × MCP × active /
   paused / expired source, items with their own reach, meetings with and without a source, ids that do not exist) and compares them with
   `test/fixtures/access-parity.txt`, which was recorded from the old separate checks before they were removed.

Left as they were on purpose, each for its own decision:

- a paused source is still read by `can()`; only `visible()` hides it (whether "paused" should mean "not used anywhere" is a separate, deliberate change);
- a meeting with no source is allowed to MCP and export even when its id does not exist, but to an AI server only if the note exists;
- an action with no `sourceId` is allowed when no source of that service exists, or when any source of it allows it;
- embedding is checked against the chat AI server, not the embedder's own target;
- SQL pre-filters (`task-links.js`, the `meta LIKE` scans in `tasks.js` and `day.js`) stay, with the grant check applied to each row.

## Consequences

- One place to change and to test for "may this leave?" A new consumer takes `access`; a forgotten one is a crash at start-up, not a leak.
- Tests that build these classes pass an `Access` (`accessFor(db)` in `test/helpers.js`).
- `app.mayShare(kind, id)` remains as a one-line shortcut for `access.may('ai.remote', kind, id)`.
- Rejected: caching grants inside Access (a stale answer after the person narrows access); folding redaction and the AI-run ledger in
  (they already work in one place, `scheduler.onRun`).
