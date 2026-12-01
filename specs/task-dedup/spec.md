# Spec: The same task from two sources shows once

- Status: implemented and tested; stacked on `specs/ask-suggestions` (migration v44, after v40 there and the numbers reserved by other PRs); not checked against a real Linear or GitHub account (see the PR)
- Owner: —
- Related: issue #96 (part of #71), `src/brain/task-links.js`, `src/brain/tasks.js`, `docs/adr/0003-task-list.md`, `docs/adr/0013-task-dedup.md`

## Goal

An action item from Tuesday's meeting and the Linear issue created from it, or a vault `- [ ]` that mirrors a GitHub issue, show as **one
task with two sources**. Certain links are applied by themselves and shown; uncertain pairs are only proposed. Every merge can be split
again, and nothing is deleted from any source.

## Done when

- [x] Certain links first, applied without asking and shown ("also in Linear" / "also in GitHub"): two tasks that point at the same GitHub or Linear issue (a vault line that holds the issue's link; a promise whose `linear.issue` / `github.issue` action is done, which knows its target) are one row; a task that points at an issue Undertalk has read says "also in" it with the link.
- [x] Only issue links count as references (`refOf`): a document or page mentioned by two tasks does not make them one.
- [x] Uncertain pairs (`Tasks.proposals`): different sources, the same owner, dates within 3 days (or one missing), at least 60% of the words alike (`similar`). Offered in the Inbox (`same-task` card, `counts.sameTask`) with both texts side by side; never merged silently.
- [x] Accept (`POST /api/task-links {a, b, decision: 'accept'}`) merges; reject (`'reject'`) is final for that pair.
- [x] Unmerge (`POST /api/tasks/:key/unmerge`, a button on the merged row) restores both tasks exactly as each was alone (the list is a view and nothing in a task is changed). The pair is remembered as "not the same": it stays split on the next look and is not proposed again. A split certain link works the same way. Joining them again is possible.
- [x] Done state: when one member (or the linked issue) says done, the merged row is done and names which source (`done.source`, `done.sourceLabel`); `merged.conflict` is true when members disagree, and the row says so. Unmerge shows each one's own state. A tick acts on the first member only.
- [x] Group, filters and search look at every member: a filter by source or words finds the merged row from any of its sources.
- [x] Privacy: for any audience other than the app's own screen (MCP, a remote AI) a member that is not shareable is not part of the row and is not named; "also in" is only for the app's own screen.
- [x] Only keys and a verdict are stored (`task_links`, migration v44): no word of a task. A pair whose task is not there any more waits, harmlessly.
- [x] en + pt strings.
- [ ] Checked against a real Linear or GitHub account (needs those accounts).
- Error behaviour: unknown task keys are 404; a bad decision is 400; unmerging a task that is not merged is 409; a missing `task_links` table (older database) means no links.
- Loading: nothing is slower in a way a person would see: the pairs are compared in memory (at most 300 open tasks).

## Out of scope

- Writing a task's done state back to the other source (#97).
- A GitHub or Linear *task source* (issues assigned to me as tasks of their own): an issue is shown as "also in" a task today, not as a task.
- Merging tasks of the same source, or more than the first 300 open tasks, or comparing more than the first member's words.

## Constraints

- Privacy / access: no new path out; MCP only ever sees shareable members.
- Platforms: no platform-specific code.

## Plan

1. `test/task-links.test.js` first, then `src/brain/task-links.js`, `Tasks.merged / proposals / link / reject / unmerge`, migration v44, Inbox card, routes, UI.
