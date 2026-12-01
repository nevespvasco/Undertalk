# Spec: MCP tools that propose tasks and actions into the Inbox

- Status: in progress (Inbox card and Access panel not yet checked in a running Electron app)
- Owner: —
- Related: issue #109 (part of #74), `docs/adr/0017-mcp-proposals.md` (defaults need a human decision), `src/mcp/propose.js`, `src/mcp/queue.js`, `src/brain/mcp-proposals.js`, `src/brain/actions-local.js`, `docs/mcp.md`

## Goal

A program connected over MCP can suggest a task, a reminder or an action. The suggestion waits in the Inbox as "proposed by <program>" and does nothing until the user approves it.

## Done when

- [x] `propose_task`, `propose_reminder`, `propose_action` exist and are listed only for a client the user switched on (`mcpProposers`); for others they are unknown tools (`test/mcp-propose.test.js`).
- [x] The MCP server writes nothing to the database: a call leaves a request file; the app re-checks and creates the Inbox proposal (`origin = mcp:<client>`).
- [x] Arguments are validated by the handlers' `build()` (`task.add`, `reminder.add`, `linear.issue`, `webhook.post`, `obsidian.note`); grants are checked when proposing and when running (`Actions.allowed`), and a source or promise MCP may not serve is refused at both ends.
- [x] Per client: 20 an hour, 30 waiting; excess dropped and logged without text. A full queue (50) refuses.
- [x] The Inbox card names the client; *Reject all from <client>* works (`Actions.rejectOrigin`, `POST /api/mcp/reject-all`).
- [x] Prompt injection: hostile text read through `search` creates no request; a proposal made from it only waits; a handler runs only through `approve()`.
- [x] `docs/mcp.md`, `docs/access.md`, `docs/services.md` updated; en + pt strings.
- [ ] Inbox card and Access panel checked in the running app.
- Empty / no-data: no client switched on, so nothing is listed and nothing queued.
- Error behaviour: a refused call returns the reason to the agent; a request the app refuses is dropped and logged.
- Loading: the app picks files up every 3 s and at start.

## Out of scope

- Gmail, Slack and the other services' actions over MCP; a token-based client identity.

## Constraints

- Privacy / access: ADR 0017; no new path out, no run without approval.
- Platforms: file modes 0600/0700 are POSIX; on Windows they are ignored (not tried there).
- Performance / size: 16 KB per request, 50 waiting.

## Test plan

- Automated: `node --test --test-concurrency=1 test/mcp-propose.test.js test/mcp.test.js test/mcp-work.test.js`
- Manual: switch a client on in Access & privacy, propose from it, see the card with its name, approve one, "Reject all from" the rest.
