# ADR 0033 — Hand work to Grok on a click, and let it only suggest

- Status: accepted
- Spec: `specs/grok-agent/spec.md`
- Extends: ADR 0002 (access grants), ADR 0011 (writes outside the app), ADR 0017 (proposals from outside programs), ADR 0026 (one Access module)

## Context

People want to give a task to an AI that can look things up and come back with an answer: "find a price for this", "what is the
status of that", "is this already done?". Undertalk already talks to Grok (xAI) as one of the AI servers in Settings, but that path
is a chat: the one AI server in Settings answers questions about meetings, streams text, and cannot call tools. It is also a single,
global choice: using Grok for a task would mean changing the AI server for everything else.

Sending a task or an action item to a service the person does not run is the case ADR 0011 rule 4 and ADR 0002 are about: what leaves
the computer must be what the person saw, from sources that allow it. An agent that can also act would make that worse, so the
design has to say what Grok may do, not only what it may be told.

## Decision

1. **A run is started by a click on the exact text shown.** From a task, an action item or a typed request, the sheet shows
   what will be sent (`POST /api/grok/preview`); "Send" starts the run (`POST /api/grok/runs`). Nothing starts a run by itself, no rule,
   no schedule, no "after every meeting". Off by default (`settings.grok.enabled`).
2. **What may leave is judged as for any remote AI server.** `access.may('ai.remote', 'note', id, { toRemote: true, confirmed: true })`.
   `toRemote` matters: with it, a local chat model in Settings does not make xAI look local. `confirmed` is the click on the text: a
   source that is set to "ask" is asked by that sheet. A task I typed is my own words; one made from a meeting follows that
   meeting's source; any other task follows the `shareable` flag its own source already computes against a remote server. The
   meeting summary is added only when ticked and allowed. The check runs again when the job sends, and the text must still be what was
   shown, or nothing is sent.
3. **Grok can only suggest.** Its tools are xAI's own `web_search` and `x_search` (switchable) and three function tools:
   `propose_task`, `propose_reminder` and, for a task, `propose_task_done`. Each becomes an ordinary proposal (`Actions.propose`, origin
   `grok`) that waits in the Inbox with its exact words. It is told so, and it is never told what the person decided. `propose_task_done`
   takes no task key: it can only name the task it was given. The limits are those of MCP clients (20 an hour, 30 waiting). No tool
   returns data: it cannot read more of the person's notes (see Rejected).
4. **Placeholders go out, real values come back.** With "hide emails, phone numbers and keys" on (the default), `Redactor` replaces them
   in what is sent, and restores them in the answer and in each suggestion before anyone reads it.
5. **A run is a row.** Migration v45 adds `agent_runs`: the exact text sent (`sent`), the answer, its sources, the cost xAI reports, the
   Inbox proposals it made, and why it failed. A run that was running when the app stopped is marked failed at the next start, before
   the job queue resumes, so the text is never sent a second time without a new click. A failed attempt is not retried (a retry would
   send and spend again): the person sends it again.
6. **Its own client and lane.** `src/agents/xai-responses.js` speaks xAI's Responses API (`POST /v1/responses`, flat function tools,
   `previous_response_id`) with plain `fetch`; the chat client in `src/llm/client.js` is untouched. Runs go in their own job lane
   (`remote`) with a ten-minute deadline, so they do not wait behind the live assistant. The key is `settings.grok.apiKey`, or the AI
   key when the AI provider is already xAI.
7. **Recorded.** Each run adds one access-log entry (`op: ai.remote`, the kind of subject and the run id; never the words).

## Consequences

- No new dependency. One migration (v45) and one new settings object (`grok`).
- A task from a vault or GitHub that its source keeps on this computer cannot be sent, and the sheet says why. So does an action
  item of such a meeting.
- `sent` is the text the person approved. When placeholders are on, what xAI received had them in place of the hidden values.
- xAI's tool calls (web and X search) are billed by xAI; the cost it reports is shown on the run. Nothing caps spending here beyond
  the number of rounds per run (`maxTurns`, 1 to 10).
- The server-side tools are enabled by name (`web_search`, `x_search`). xAI's reference was inconsistent about which are supported on
  the Responses endpoint when this was written: the "Save & test" button sends one plain request, not a search. If a tool is
  refused, the run fails with xAI's message and the toggle can be switched off.

## Rejected

- **Put tool calls into `LlmClient`.** The chat path is shared by summaries, translation and the live assistant, and drops everything
  but text on purpose. An agent loop with side effects does not belong behind it.
- **Let Grok read the person's notes during a run** (`search_notes`, `get_note`). Useful, but it turns "what I chose to send" into
  "whatever the agent asks for", and each read would need its own grant and log. Revisit with a decision of its own.
- **Let a Grok suggestion run without approval, or "always for this kind".** ADR 0011 rule 2: nothing automatic.
- **Another AI server for everything else.** Grok is one agent the person reaches for, not the server that answers their meetings.
