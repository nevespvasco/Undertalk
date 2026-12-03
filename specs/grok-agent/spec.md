# Spec: Send a task to Grok and get its answer back

- Status: done, except the real xAI service and some screens not looked at (see Test plan)
- Owner: —
- Related: [ADR 0033](../../docs/adr/0033-grok-agent.md), [ADR 0011](../../docs/adr/0011-writes-outside-the-app.md), [ADR 0017](../../docs/adr/0017-mcp-proposals.md), `docs/integrations.md`, `docs/access.md`

## Goal

From a task, a meeting's action item or a typed request, the person can hand the work to Grok (xAI), see exactly what will be sent first,
and get the answer back on the task. Grok may suggest follow-ups (a task, a reminder, "this is already done"); they wait in the Inbox and
change nothing until approved.

## Done when

- [x] Off by default; without a key every send says "Connect Grok first". An xAI key already used as the AI server is reused.
- [x] Sending a task, an action item or free text creates a run; the answer, its sources and its cost are kept on the run.
- [x] The text shown before sending is the text kept as `sent` and the text that is sent.
- [x] A task or meeting kept on this computer cannot be sent, even when the AI server in Settings is on this computer (`toRemote`).
- [x] The meeting summary is included only when ticked and allowed.
- [x] Access is checked again when the job sends; a changed text is not sent.
- [x] Every Grok suggestion is an Inbox proposal with origin `grok`, under the MCP limits; nothing happens before approval.
- [x] `propose_task_done` can only name the task Grok was given.
- [x] A failed run is not retried; a run cut off by a quit is marked failed and not sent again by itself.
- [x] Cancel stops a waiting run (never sent) and a working one (answer dropped).
- [x] Placeholders for emails, phone numbers and keys go out and are restored in the answer and in suggestions.
- [x] The access log has one entry per run and none of its words.
- [x] Tasks, action items (meeting page and Actions page) and an "Ask Grok…" entry open the same sheet; Integrations has the Grok card.
- [x] The answer and its sources show under the task or item (Tasks, Actions) and update without reloading; the Inbox says "Proposed by Grok". On a meeting's page the button sends; the answer shows under Action items.
- [x] pt-PT strings for everything new.
- [x] Empty / no-data behaviour: no key → the sparkle buttons are not drawn; the sheet, if opened, says "Connect Grok first" and opens Integrations; no runs → nothing extra shown.
- [x] Error behaviour: "kept on this computer" is explained in the sheet and Send stays off; a failed run shows xAI's reason on the row.
- [x] Loading / in-progress behaviour: a run shows "Waiting for Grok…" with Cancel.

## Out of scope

- Grok reading the person's notes or meetings during a run (needs its own grant; ADR 0033, Rejected).
- Grok sending anything outside the app (Slack, mail, Linear), or running by itself on a schedule.
- Other agents (Claude, OpenAI) behind the same `src/agents/` seam.

## Constraints

- Privacy / access: the sheet's click is the only way anything is sent; `access.may('ai.remote', …, { toRemote: true })`; placeholders on by default; the log keeps no words.
- Platforms: plain `fetch` to `api.x.ai`; only exercised on Linux and against a fake xAI server. Not tried against the real service.
- Performance / size: one run is at most `maxTurns` (1–10) requests; a ten-minute deadline.

## Plan

1. `src/agents/xai-responses.js` (client), `src/agents/grok.js` (the loop), `src/agents/runs.js` + migration v45, `task.done` in `actions-local.js`.
2. `src/agents/service.js` (access, text, job), `src/server/routes-grok.js`, settings `grok`.
3. UI: Integrations card, send sheet, buttons on tasks and action items, run list, Inbox banner.
4. Docs.

## Test plan

- Automated: `node --test --test-concurrency=1 test/xai-responses.test.js test/grok-agent.test.js test/agent-runs.test.js test/grok-routes.test.js`.
- Manual (UI): looked at in a browser against the real app and UI with a simulated xAI (Linux): Tasks with the sparkle button, the sheet and its exact text, a run going from waiting to answered with sources and cost, the Inbox card "Proposed by Grok", the refusal for a meeting kept on this computer, the Integrations card. **Not looked at:** sending a typed request, Cancel from the page, the meeting page's button, the Portuguese screens, narrow windows. **Never run against the real xAI service**: with a real key, send a task, an action item and a typed request, and approve one suggestion and reject another.
