# ADR 0013 — The same task from two sources is one row, and the merge is a view

- Status: accepted (2026-12-01)
- Issue: #96 (part of #71)

## Context

The task list (ADR 0003) is a view over sources that keep their own words and their own "done". A meeting's promise exported to Linear,
and a vault line that holds a GitHub issue's link, are the same task seen twice. People merges already work as proposals that a person
accepts and can undo (`src/graph/entities.js`).

## Decision

- **A merge is a view, not an edit.** `Tasks.list` draws tasks that are the same task as one row (its first member by rank: promise, then
  hand-made, then other sources) with `merged: { members, also, conflict }`. No task, source or state is changed by merging, so splitting
  restores both exactly. `list({ merge: false })` is the list as it is underneath, and what every state change (done, snooze, dismiss) acts on.
- **Certain links need no guess.** A task may carry `refs`, the issues it points at (`refOf`: GitHub issue or pull request, Linear
  identifier). A vault task gets them from the links in its line; a promise gets them from the done `linear.issue` / `github.issue`
  action whose result names the target. Tasks that share a reference are one row; a reference to an issue Undertalk has read adds
  "also in GitHub / Linear" with that issue's state. These links are found again on every look and are not stored. Web pages and
  documents are not references.
- **Uncertain pairs are proposals.** Different sources, same owner, dates within 3 days (or one missing), at least 60% of the words alike.
  They go to the Inbox with both texts and are merged only when accepted (`task_links`, `accepted`).
- **Split is remembered.** `task_links` (migration **v41**) stores only two task keys and `accepted` or `rejected`. Splitting writes
  `rejected` for the pair, which also overrides a certain link and keeps the pair from being proposed again.
- **Done.** Any member (or the linked issue) done makes the row done and names it; members that disagree set `conflict`. A tick acts on
  the first member only, so nothing is written to the other source (writing back is #97).
- **Privacy.** For audiences other than the app's screen only shareable tasks are collected before grouping, so a private member is never
  named in a row, and "also in" (which reveals an issue exists) is only for the screen.

## Consequences

- One definition of "a task" for the app, the Day and MCP; they all get one row for one task.
- A second source's task shows as a line under the row, not a row of its own, until it is split.
- The next migration must use a number above v41 (open PRs #136, #137 and #139 also claim v39 to v41: whoever merges second renumbers).
- GitHub and Linear issues are not task sources yet; an issue is only ever "also in" a task that points at it.

## Rejected alternatives

- **Write the link into the sources** (a comment in the vault line, a label on the issue): changes things that are not Undertalk's.
- **Store merged tasks as one new row**: copies source text into a second store (ADR 0003 refuses) and makes a split lossy.
- **Merge by similarity automatically**: wrong merges are silent and hide a real task.
