# ADR 0005 — Ideas: a small table of the person's own notes, kept local

- Status: accepted (2026-12-01)
- Related: issue #104, `specs/ideas/spec.md`, `docs/adr/0001-brain-data-model.md`, `docs/adr/0002-access-grants.md`

## Context

Issue #104 asks for one list of ideas, linked to projects and topics, that can become a task or a project. It suggested storing an
idea as an `items` row so that search, ⌘K, Ask and grants work for free, and asked for an ADR if a new table was needed.

An item belongs to a *source*, and a source's access grant decides what search, Ask, MCP and the AI may read from it. An idea is not
imported from anywhere: it is the person's own text, often private ("what if we replace Ana's team"). Putting it in `items` would
make it reachable by every path that reads items the moment someone widens a grant, with no one having chosen that for ideas.

## Decision

1. **A new table, `ideas`** (migration v38: v36 is the task list and v37 project sources, merged first; the table is appended after them). Columns: `text`, `origin`
   (`typed`, `voice`, `slack`, `meeting`), `status` (`open`, `promoted`, `dropped`), optional `project_id` and `topic_id` (each
   `ON DELETE SET NULL`, so deleting a project never deletes an idea), `promoted_kind` and `promoted_to`, and timestamps. Additive;
   no existing table changes.
2. **Private by default, no grant.** Ideas are not items, are not indexed, and no AI call, Ask answer, search result or MCP tool reads
   them. Only `src/brain/ideas.js` and `/api/ideas` (the local, token-protected API used by the app) touch the table. Making ideas
   readable by Ask, search or MCP is a later, deliberate change that must go through `can(...)` with its own grant and a new ADR.
3. **Promotion is a status plus a reference.** Promoting to a *project* creates the project (named by the idea) and stores its id in
   `promoted_to`, and links the idea to it. Promoting to a *task* only records `status = promoted`, `promoted_kind = task` and leaves
   `promoted_to` empty: the task list is built separately, and when it lands it should create the task and fill `promoted_to` (and
   may backfill earlier rows with `promoted_kind = 'task' AND promoted_to IS NULL`). A promoted idea cannot be promoted again; it can
   be deleted.
4. **One topic, one project.** An idea links to at most one of each, chosen by the person from the lists that already exist. Linking
   several, and suggesting links (from project keywords, topics, earlier meeting lines), are left for later.
5. **Dropped, not deleted.** "Archive" sets `dropped` so the idea can be reopened; Delete removes the row.

## Consequences

- Ideas will not show up in ⌘K or Ask, which the issue wanted. That is the price of keeping them private by default; the choice is
  reversible later by adding a grant, whereas the opposite (exposing and then withdrawing) is not.
- Because they are not items, they are not in the search index, so there is nothing to purge when access changes.
- The origins `voice`, `slack` and `meeting` exist in the schema, but only `typed` is produced by the app today; other features
  (capture from a meeting line, dictation, Slack) will pass their origin to `POST /api/ideas`.
- Alternative rejected: an `items` row of kind `idea` under an "Ideas" source (the issue's suggestion), because of point 2 above.

Amended by ADR 0015: an embedding model **on this computer** may compare ideas (to suggest groups and to bring old ones back); no remote server ever does.
