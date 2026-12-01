# ADR 0017 — MCP clients may propose into the Inbox, never run

- Status: proposed (needs a human decision on the defaults below, per AGENTS.md "what AI may send / change")
- Issue: #109 (part of #74)

## Context

The MCP server is read-only by construction: it opens the database read-only and `docs/services.md` promised "no tool that writes".
An agent connected over MCP (Claude Code, Claude Desktop) can now read tasks, projects and the day (ADR 0006) and the user will want it to
say "you should add this task" or "send this to Linear". The Inbox already has the right shape for that: a proposal with its exact
text, shown to the user, run only on approval (`src/brain/actions.js`, ADR 0001/0002). The risk is that text from an outside program
(possibly steered by a prompt injected into a note it read) now reaches the user's screen, and that a flood buries real items.

## Decision

- **Off by default, on per program.** Setting `mcpProposers`: names of MCP clients (the `clientInfo.name` they send) that may propose.
  For any other client the three tools are not listed and a call is "unknown tool". Switched in Access & privacy.
- **The server still never writes to the database.** A call leaves one small JSON file in `<data>/mcp-proposals/` (mode 0600, 16 KB,
  at most 50 waiting). The running app picks the files up (`src/brain/mcp-proposals.js`), re-checks everything as if from nobody (client
  still switched on, rate, grants) and makes an ordinary proposal through `Actions.propose`, with `origin = "mcp:<client>"`. A closed app
  simply receives them when it opens (files older than 7 days, the life of a proposal, are dropped).
- **The same `build()` as the UI.** `propose_action` is limited to `linear.issue`, `webhook.post` and `obsidian.note`, made from an
  accepted promise: the agent chooses *which* promise, the handler writes the text. A task or reminder goes through two small local
  handlers (`task.add`, `reminder.add`, `src/brain/actions-local.js`) that validate their input and show the exact words.
- **Grants twice.** When the call is made and again in the app: the source a task is "based on" and the meeting behind a promise must be
  servable over MCP (`can(source, 'mcp')`), and `Actions.allowed` is asked when proposing and when running, as for any action.
- **Attribution and control.** The Inbox card says "Proposed by <client>"; *Reject all from <client>* rejects what waits.
- **Limits.** 20 proposals per client per hour, 30 waiting; excess is dropped and written to the access log (`mcp.dropped`, count and
  client, never the text).
- **Defaults to confirm by a human.** The numbers above, the expiry (7 days), the allow-list of action kinds, and "name on trust" (below).

## Consequences

- An outside program can put words in front of the user, never change anything by itself. A prompt injection that makes an agent
  propose "send everything to X" yields at most a card the user reads and rejects; reading through `search` creates nothing (tested).
- The client name is self-declared, so the switch tells programs apart rather than authenticating them. Anything that can run the
  server can already read the data folder; a stronger identity would need a token handed to the client at setup.
- The app must be open for a proposal to appear; the agent is told so.
- `docs/services.md`'s "no tool that writes" becomes "the server writes nothing itself".

## Rejected alternatives

- **Open the database read-write in the MCP server.** Loses the strongest guarantee of the server and its schema/locking story.
- **Call the app's HTTP API.** Needs the per-run token and a running app; a file is simpler, survives the app being closed and is auditable.
- **Let `propose_action` take free-form arguments.** The text would be the agent's; limiting it to promise-based handlers keeps the words the user's.
- **On by default for known clients.** A new way for outside text to reach the user should be a decision, not a surprise.
