# ADR 0012 — Asks in chat and comments are suggested tasks with their quote

- Status: accepted (2026-12-01)
- Issue: #95 (part of #71)

## Context

Slack DMs and mentions (`slack-me`) and GitHub items waiting on me (`meta.onMe`) are read into items. People ask things there ("can you
send the deck by Friday?"). Meetings already have the contract for this: the model proposes, the quote is checked in code, a person
accepts (`src/brain/extract.js`, `assertions.js`). A chat message is riskier than a meeting transcript: anyone can write one, it may be
about something private, and a DM is kept on this computer by default.

## Decision

- **Same contract, own table.** `src/brain/asks.js` reuses `locate` / `fold` from `extract.js`. Suggestions live in `task_suggestions`
  (migration **v40**), not in `assertions`: an ask rests on a message of an *item* (no note, no segment), and `assertions` is read by the
  Promises page, reminders and MCP. Accepting calls `Tasks.add` (owner me), so the task list stays the one place tasks live.
- **What may be read is decided before any text leaves.** The source must be enabled and pass `can(source, 'read.body')` and
  `can(source, 'ai.remote', { item, llmConfig })`; the item's own reach counts; the never-read list is applied again. A DM source is
  `aiReach: local` by default, so only a server on this computer ever sees it. Automatic runs also need `autoAsks` and, for a server
  that is not this computer, `autoRemote` (as for meetings).
- **Messages are data.** A system prompt says so, tags cannot close the block (`neutralizeTags`), the reply is reduced to `text`,
  `quote`, `line`, `due`, the asker is read from the message, and nothing the model says can accept, create a task or propose an action.
- **One look per message.** `ask_scans` remembers which messages were sent (a failed or unparsable reply is not remembered). A dismissed
  suggestion keeps its key and no words, so it is not offered again for the same message.
- **Forgetting.** Both tables cascade from `items`. Narrowing the grant (`dropBodies`) leaves the item without text, and `Asks.prune`
  (on `sources.changed`) deletes the suggestions that rested on it and blanks the words of accepted ones. The task, the person's own
  text, stays.

## Consequences

- A new, small table pair; the next migration must use a number above v40 (open PRs #136, #137 and #139 also claim v39 to v41: whoever merges second
  renumbers, see the PR).
- Tasks made from an ask carry `meta.asker`, `meta.quote` and a link to the item (read from the table; `Tasks.list` does one extra query).
- Suggestions are not served over MCP (manual tasks are not `shareable`), and are not part of the day's narration (only a count in
  "suggestions wait").

## Rejected alternatives

- **Reuse `assertions` with a null note.** Would surface in Promises, reminders and MCP rules written for meetings, and needs `item_id`
  and `msg_key` columns anyway.
- **Let the model name the asker or the date.** Models get both wrong; both come from the message and from code.
- **Run on every item of every source.** An ask has to be addressed to me; only DM/mention sources and issues waiting on me qualify.
