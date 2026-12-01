# Spec: Ideas from Slack

- Status: in progress
- Owner: Vasco
- Related: issue #106 (part of #73), `docs/adr/0014-ideas-from-slack.md`, `docs/adr/0005-ideas.md`, `docs/services.md`, `src/connectors/slack-ideas.js`, `test/slack-ideas.test.js`

## Goal

React to any Slack message (yours or someone else's) with the idea emoji (default :bulb:) and it shows up in Ideas with a link back to the message, the channel name and who wrote it, without anything ever being written to Slack.

## Done when

- [x] Off until switched on (Sources > Slack > "Save my reactions as ideas"); the emoji is configurable (`slack.ideaEmoji`, a Slack name: `bulb`, `:bulb:` and the emoji itself are accepted).
- [x] Reads with the Slack source, using the user token (`slack.userToken`, scope `reactions:read`; `reactions.list` shows the token owner's own reactions). Read-only: the test fails on any Slack request that is not a read.
- [x] Only what the source's grant allows: at "part" the channels the source lists, at "all" the channels the user is in; "never read" lists (channels, people, words) apply before anything is saved; nothing at "metadata" or "none".
- [x] Direct and group messages are never read here: they need the user token and grant of #88, which is not built. A reaction in a DM is ignored (tested).
- [x] Idea text = the message text (mentions and links made readable). A reply brings its thread parent as context. The author is a person (`slack:<team>:<user>` account, #87). The idea has the link, the channel and an origin of "slack".
- [x] Incremental and idempotent: each run reads the 500 most recent reactions (5 pages of 100), newest reaction first, so a reaction added today to an old message is among them. The same message is one idea however often it is read.
- [x] Removing the reaction does **not** delete the idea: its source is marked "Reaction removed" and the text, edits and links stay. Reacting again clears the mark.
- [x] A Slack error (a missing scope) is reported in the run result and never fails the channel sync.
- [x] en + pt strings. Empty / error / loading: nothing to show is simply no idea; the error is on the source's run result; reading happens in the background sync.
- [ ] Direct messages with #88's grant.
- [ ] A reaction older than the 500 most recent ones is not seen (documented limit).

## Out of scope

- Writing to Slack (no reaction, no reply), ever.
- Channels the Slack app is not in.

## Constraints

- Privacy / access: ideas stay private and local (ADR 0005). The idea text is the one thing copied from a message the grant lets this source read, and only for messages the person marked.
- Platforms: no platform-specific code.
- Performance / size: at most 5 `reactions.list` pages and 25 "is the reaction still there?" calls per run.

## Plan

1. Failing tests against the simulated Slack server.
2. Migration v42, `Ideas.addFromSource`, `src/connectors/slack-ideas.js`, hook at the end of the Slack sync.
3. Settings, Sources toggle, Ideas card (link, context, author, "Reaction removed").

## Test plan

- Automated: `node --test --test-concurrency=1 test/slack-ideas.test.js test/ideas.test.js test/services.test.js test/entities.test.js`
- Manual: not run against a real workspace (needs your own Slack app and a user token with `reactions:read`).
