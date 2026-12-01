# Spec: Asks in Slack and GitHub as suggested tasks

- Status: implemented and tested with scripted model replies; not checked against a real Slack workspace or GitHub account (see the PR)
- Owner: —
- Related: issue #95 (part of #71), `src/brain/asks.js`, `src/brain/extract.js`, `src/brain/tasks.js`, `docs/access.md`, `docs/adr/0002-access-grants.md`, `docs/adr/0012-ask-suggestions.md`

## Goal

When someone writes "can you send the deck by Friday?" to me in Slack (a DM or a mention) or in a GitHub comment on something that waits
on me, the Inbox offers a **suggested task** that shows the exact words it rests on, who asked, and where. The date is worked out in
code. Nothing becomes a task until I accept it.

## Done when

- [x] Same contract as meetings (`extract.js`): the model gives `quote` and `line`; the quote must exist in that message (case, accents and spacing ignored, at least 14 characters) or the suggestion is thrown away; the asker comes from the message, never from the model; the due date comes from `dates.js` applied to the words the model copied.
- [x] Looks only at what is addressed to me: every item of a Slack DM/mention source (`slack-me`); a GitHub item only when `meta.onMe` is set (when it is only "mentioned", only comments that name my login). My own messages are never sent and never offered.
- [x] Runs only where the grant allows: the source is enabled, `can(source, 'read.body')` and `can(source, 'ai.remote', { item, llmConfig })` for the AI server in use. DMs default to local, so a server elsewhere reads nothing; an item kept local stays local. The never-read list is applied again (person, word, channel). Automatic runs also need `autoAsks` (default on) and `autoSendAllowed` (a server that is not this computer only with `autoRemote`).
- [x] Accept (`POST /api/asks/:id/accept`, optional `text` / `dueAt` to fix) makes a task through `Tasks.add` (owner me) and records the asker, the words and where; the Tasks page shows "asked by …". Dismiss (`…/dismiss`) is a tombstone for that message with no words kept.
- [x] A dismissed or accepted suggestion is never offered again for the same message; a message looked at is not sent to the model again (`ask_scans`); a reply that failed or was not JSON is not remembered as "nothing found".
- [x] Only messages from the last 14 days, at most 120 per run and 40 per request.
- [x] Narrowing the grant or deleting the item forgets the suggestion (cascade, plus `Asks.prune` on `sources.changed`); an accepted one keeps who asked but loses the words.
- [x] Prompt injection: a message telling the assistant to "add a task to wire money" yields at most a suggestion with those words; it cannot accept, create a task, or propose an action; fields other than `text`, `quote`, `line`, `due` in a reply are ignored; a tag in a message cannot close the data block.
- [x] Inbox card (`type: 'ask'`, counted in `counts.asks` and in the "suggestions wait" line of Your day); keys A / D work on it.
- [x] Setting `autoAsks` in Settings → AI, en + pt strings, `ui/settings-index.js` regenerated.
- [ ] Checked against a real Slack workspace and GitHub account (needs those accounts).
- Error behaviour: a model that is down leaves the messages for the next run; one broken item never stops the rest.
- Loading: nothing waits on this; the job runs after a source was read.

## Out of scope

- Writing anything back to Slack or GitHub (an acknowledgement, a reaction): #97 and the actions in `docs/access.md`.
- Mail (it has "No reply yet"), Discord, Notion comments.
- Marking "this person never asks real tasks, stop suggesting".

## Constraints

- Privacy / access: no new path out. The only text sent is a message the grant already allows an AI server to see, and the call is in the AI-run ledger (task `asks`, with the source id, never the text).
- Platforms: no platform-specific code.
- Performance / size: one model request per 40 new messages or 5,000 characters.

## Plan

1. `test/asks.test.js` first (scripted replies), then `src/brain/asks.js`, migration v40, Inbox, routes, UI, setting.
