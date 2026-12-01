# ADR 0006 — MCP read tools for tasks, projects and the day

- Status: accepted (2026-12-01)
- Issue: #111 (part of #74)

## Context

The MCP server (`src/mcp/server.js`) serves meetings, notes, people, accepted promises and decisions, each by its source's `mcp` grant,
over a database it opens read-only. Tasks (ADR 0003), project bindings (ADR 0004) and Your day (`src/brain/day.js`) are computed by the app's
own classes, which were written for the app's screen and can write (for example `Entities.resolve` records identities). ADR 0003 left
the `mcp` audience of the task list unused "so that whoever adds that must pass one".

## Decision

- **Reuse the app's classes, filter again at the door.** `src/mcp/work.js` builds `Tasks`, `Projects` and `Days` over the reader's read-only
  connection, with a lookup-only `Entities` (no identity is written). What they return is checked again with `BrainReader.allowed()`:
  meetings and notes by their source's MCP grant, bindings by the source's own grant.
- **Tasks** use the `mcp` audience: only tasks that say `shareable`. A promise from a meeting needs that meeting's source to allow MCP;
  a vault task needs both `ai.remote` and `mcp`; tasks typed by hand have no grant and are not served.
- **The day** is served as facts without narration. A line is kept only when its `ref` is a meeting or note that MCP may serve, or a
  promise typed with no meeting (the user's own, as `open_commitments` already does). Reminders, calendar events and the count of
  suggestions have no grant of their own (the count would reveal that something unaccepted exists), so they are not served.
- **Default no.** Anything of a kind `work.js` does not know is dropped, so a new section in `day.js` serves nothing over MCP until
  someone decides what its grant is.
- Tools need schema 37 (tasks, bindings); the older tools keep working on schema 19.

## Consequences

- One definition of "a task", "a project" and "the day" for the app and for MCP; a change there reaches MCP, filtered.
- Calendar events are not in `get_my_day` (the database does not hold them).
- A new write path in one of the reused classes would be refused by the read-only connection, and the call would fail loudly in a test
  rather than write quietly; keep the lookup-only `Entities` in step if `Assertions.meId` changes.

## Rejected alternatives

- **Re-implement the queries in the MCP reader.** Two definitions that drift apart; the app's tests would not cover MCP's.
- **Serve the day through the app's HTTP API.** Needs the app to be running and a token; the MCP server works with the app closed.
