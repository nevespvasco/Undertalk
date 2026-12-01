# Spec: MCP read tools for tasks, projects and today's digest

- Status: done (automated; not tried against a real Claude Desktop)
- Owner: —
- Related: issue #111 (part of #74), `src/mcp/work.js`, `src/mcp/server.js`, `docs/mcp.md`, `docs/adr/0019-mcp-work-tools.md`, `docs/adr/0003-task-list.md`, `docs/adr/0004-project-sources.md`

## Goal

An agent connected over MCP can answer "what's on my plate?" and "what's the status of Atlas?" from Undertalk, with the same privacy as the
tools that already exist: nothing from a private source, nothing unaccepted, every item with its source.

## Done when

- [x] `list_tasks` (`status` open/done/all, `dueBefore`, `project` id or name, `source`, `limit` ≤ 100) lists the tasks of `Tasks.list({ audience: 'mcp' })`: accepted promises that are mine and checkbox tasks from a vault. Each has `id`, `title`, `source`, `status`, `due`, `meeting`, `uri`.
- [x] `list_projects` and `get_project` (by `id` or `name`) give bindings, meetings, notes, accepted decisions and open promises of a project.
- [x] `get_my_day` gives the facts of Your day (`Days.build`), no narration, each line with its `source`.
- [x] Private-source filtering is tested for each tool (`test/mcp-work.test.js`): a source with MCP off or kept local contributes no task, meeting, note, binding, decision, promise or day line, and switching a source off takes effect on the next call.
- [x] Not shared at all: tasks typed by hand, reminders, calendar events, the count of waiting suggestions, suggestions.
- [x] Empty / no-data behaviour: an empty list, a day with no sections; an unknown project is `Not found.` (an unknown project filter on `list_tasks` gives nothing).
- [x] Error behaviour: a database older than schema 37 says to open Undertalk once; a locked app serves nothing, as for every tool.
- [x] `docs/mcp.md` lists the tools with one example question each for Claude Desktop.

## Out of scope

- Any tool that writes (#109).
- Calendar events in `get_my_day` (they come from the app's calendar connection, not from the database the server reads).
- Narration (`dayNarration`): MCP gets facts only; the caller's model phrases them.

## Constraints

- Privacy / access: every item is checked with the reader's `allowed()` (`can(source, 'mcp')`); a binding by the source's own grant. A line or task of a kind the code does not know is dropped (default no). See ADR 0019.
- Platforms: none.
- Performance / size: limits on every list (tasks 100, project notes and meetings 20, decisions 20, promises 30).

## Plan

1. Tests for each tool and each private-source rule (`test/mcp-work.test.js`), failing first.
2. `src/mcp/work.js` over the read-only connection, wired in `src/mcp/server.js`.
3. `docs/mcp.md`, ADR 0019.

## Test plan

- Automated: `node --test --test-concurrency=1 test/mcp-work.test.js test/mcp.test.js`
- Manual: add the server to Claude Desktop and ask the example questions in `docs/mcp.md` (not done here).
