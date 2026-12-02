# Spec: Tasks (one list across sources)

- Status: in progress (promises, hand-typed tasks, Obsidian, GitHub "on me" and ideas promoted to a task done; meeting action items done; reminders are an adapter still to add)
- Owner: —
- Related: [ADR 0003](../../docs/adr/0003-task-list.md), issue #94, #71, `docs/access.md`

## Goal

One **Tasks** page under Today that gathers what is left to do from every source, grouped Today / This week / Later / No date, so a
person ticks things in one place and always knows where each one came from.

## Done when

- [x] ADR with the decision and the rejected alternative.
- [x] `GET /api/tasks` lists my accepted promises and hand-typed tasks; filters: source, project, date group, owner, status.
- [x] Tasks page under Today (nav): groups, filters, add by hand, snooze until tomorrow, dismiss, tick, Done tab; en + pt.
- [x] Each row opens its source (`href`) and says where its done state lives (in the source / done here only).
- [x] Ticking a promise closes it in Promises too (same `Assertions.decide`); a task from outside is "done here only".
- [x] A source adapter interface (`src/brain/tasks.js`) small enough that the Obsidian and GitHub adapters are a few lines each.
- [x] Private sources: tasks have `shareable`; non-UI audiences get only shareable ones; unknown audience gets nothing; no MCP tool added.
- [x] Obsidian adapter (`meta.tasks`, #116): live over vault items, done here only, shareable only by both grants.
- [x] GitHub (`meta.onMe`: review asked, assigned, my blocked pull request) as the `github` adapter; done here only, GitHub is never written. Test: `test/links-day-ideas.test.js`.
- [x] An idea promoted to a task adds a hand-typed task and remembers its key in `promoted_to`.
- [x] Meeting action items: the ones that are mine or nobody's are tasks (`actionItemAdapter`); ticking one ticks the action item; a meeting kept on this computer stays on the app's own screen.
- [x] Home's "To do" panel is this list (the six due soonest), not only action items; ticking there goes through the same `done` / `reopen` routes (checked in `test/ui-browser.test.js`).
- [ ] Reminders — follow-up.
- [ ] Linear assigned issues — follow-up (read-only).
- [ ] Empty: "Nothing here" with a hint; Error: a failing source is skipped, the rest is shown; Loading: page draws once data arrives.

## Out of scope

- Writing "done" back to Obsidian / GitHub / Linear (#97).
- An MCP tool or AI access to the list.
- Recurring tasks, sub-tasks, priorities.

## Constraints

- Privacy / access: source text is never copied into the `tasks` table (only hand-typed text); see ADR 0003.
- Platforms: no platform-specific code.
- Performance: computed per request over at most a few hundred rows.

## Plan

1. `src/brain/tasks.js` (adapters, keys, groups, state) + migration v36.
2. Routes in `src/server/routes-brain.js`; wire in `src/server/app.js`.
3. `ui/views/tasks.js`, nav entry, pt strings.

## Test plan

- Automated: `node --test --test-concurrency=1 test/tasks.test.js` (keys, groups, state, privacy, routes, translations).
- Manual (UI): served the real app (`createApp` + `createServer`) with sample data and opened `#/tasks` in a browser: groups drawn, ticking a promise moved it out of the list. Not checked in Electron itself, nor in Portuguese, nor on macOS/Windows.
