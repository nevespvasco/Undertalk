# ADR 0003 — One task list: a view over the sources, plus one small table

- Status: accepted (2026-12-01)
- Issue: #94 (part of #71)

## Context

What a person still has to do is spread over places that each keep their own words and their own "done": promises I accepted
(`assertions`, kind `commitment`), reminders, a meeting's action items, checkbox lines in an Obsidian vault (PR #116, `meta.tasks`),
and GitHub items waiting on me (PR #115, `meta.onMe`). They want one list: filter, group by when it is due, tick it.

Two shapes are plausible: a **view** over the sources, or a **tasks table** that each source feeds, with provenance per row.
The owner left the choice to us. Constraints: what a private source holds must not be copied somewhere with weaker rules
(`docs/adr/0002-access-grants.md`), and migration numbers are global (`src/core/db.js`).

## Decision

**A view in code, plus one small table for what no source holds.**

- `src/brain/tasks.js` defines a tiny **source adapter**: `{ id, label, collect(), complete?(), reopen?() }`. `collect()` returns
  tasks with a stable `ref`; the key of a task is `source:ref` (for a line of a file, `taskRef(path, line)` hashes the path and the
  words, not the line number). Adapters: **promises** (accepted or done commitments that are mine) and **obsidian** (checkbox lines in `items.meta.tasks`, read live, never copied). **github** (`meta.onMe`: a review asked, assigned to me, my blocked pull request) is a third adapter, read live and done here only. **action** (a meeting's action items, mine or nobody's) is a fourth: the words stay in `action_items`, ticking one is `Knowledge.updateAction`, so the Action items page, the meeting and this list agree; one from a meeting follows that meeting's source, as a promise does. Reminders can follow the same way.
- Migration **v36** adds one table, `tasks(key, source, text, due_at, state, until_at, …)`. It holds (a) tasks typed by hand
  (`source = 'manual'`, the only rows with `text`) and (b) per-task state for any source: `done` (here), `snoozed` (until a time),
  `dismissed`. For a task from a source `text` stays NULL: **source text is never copied**.
- **Done.** A task Undertalk owns (a promise) is ticked through its owner (`Assertions.decide`), so the Promises page and the list
  never disagree and no row is written. A task from outside is "done here only" until a later change writes it back
  (#97); the row says so. A source that reports a task done wins: it shows as done "in the source".
- **Access.** Each task has `shareable`. The app's own screen sees everything; any other audience (`mcp`, `ai-remote`) sees only
  shareable tasks, and an unknown audience sees nothing. A promise from a meeting is shareable only when that meeting's source passes
  both `can(src, 'ai.remote')` and `can(src, 'mcp')`; hand-typed tasks are not shareable until a person says so (no such switch
  yet). Nothing in this change serves the list over MCP or to an AI: the audiences exist so that whoever adds that must pass one.
- **State outlives the source.** State for a task that vanished from its source is kept but never listed, so a line that comes
  back (same words, same file) keeps its state. A changed line is a new task.

## Consequences

- No second copy of a private note's words; a source that is switched off or narrowed simply stops contributing, and its tasks
  disappear from the list at once. Only the state keys stay, and they carry no text.
- Each source keeps its own meaning of "done". The cost is that "done here" for outside tasks can drift from the source until
  write-back exists; the list says so on the row.
- Listing is computed on request (promises are at most a few hundred). A source whose `collect()` is slow or fails does not hide
  the rest (errors are swallowed per source).
- Migration v36 is the first user of the number after v35; branches that add migrations must be rebased so numbers stay unique.

## Rejected alternatives

- **A tasks table every source feeds** (one row per task with provenance). Simple to query and filter, but it copies text out of
  private sources into a store the access grants do not govern, needs sync and tombstone logic per source, and makes "done" two
  truths (the row and the source). Revisit only if a source can be queried too slowly to list live.
- **No table, state in each source.** Impossible for outside tasks we cannot write to yet, and for hand-typed tasks.
- **Fold hand-typed tasks into `assertions` as commitments.** They are not meeting claims with a quote and an owner; it would
  put them into briefs, the Inbox and MCP, which the person did not ask for.
