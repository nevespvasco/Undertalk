# Spec: Post a meeting's summary to Slack (approved action)

- Status: done (Slack mentions wait for #87)
- Owner: —
- Related: [ADR 0011](../../docs/adr/0011-writes-outside-the-app.md), [ADR 0004](../../docs/adr/0004-project-sources.md), issue #110, `docs/integrations.md`

## Goal

After a meeting has a summary, the person can propose posting it (summary, accepted decisions, accepted promises with owners) to the Slack
channel bound to the meeting's project, or to a channel they name. The exact message waits in the Inbox; it is posted only on approval.

## Done when

- [x] ADR 0011 covers this new outbound path for meeting content; defaults: off per Slack source (`slack.postMeeting` in its access sheet), one approval per post, never automatic.
- [x] "Post to Slack…" on the meeting page (only when a Slack source allows it and the meeting has a summary); the channel is prefilled from the project's Slack binding (#98).
- [x] The proposal's text is the posted text (Slack mrkdwn); asserted against a simulated Slack server. Links are not unfurled.
- [x] No transcript, no meeting from a source kept on this computer: refused when proposing and again when running.
- [x] Grant checked when proposing and when running; narrowing it after proposing stops the post.
- [x] Mentions of people only when their Slack account is known: that link (#87) is not in yet, so names are plain words and `& < >` are escaped (a title cannot ping a room).
- [x] Idempotent: the same summary to the same channel is not proposed twice, and a run that finds it posted does nothing; undo proposes `chat.delete` of the message and allows posting again.
- [x] Optional per project: after a meeting is enhanced, PROPOSE the post to the bound channel (once per meeting and channel). Off by default.
- [x] Access log entry per post and per delete (channel name, never the words). `docs/integrations.md` and `docs/access.md` updated; en + pt.
- [ ] Empty: no summary yet = no button, and the API says "enhance it first". Error: Slack's answer is shown (`not_in_channel`, `missing_scope`) and nothing is remembered as posted. Loading: n/a.

## Out of scope

- Threads, replies, editing a posted message, other chat services (Discord, Teams).
- @-mentioning people (needs #87), and posting with a user token.
- Posting automatically; any "always post" setting.

## Constraints

- Privacy / access: needs the person's own Slack app (`chat:write`, bot in the channel). Only the summary the person sees, accepted decisions and promises, leave the computer.
- Size: Slack's 4000-character limit; a longer summary is shortened with an ellipsis in the preview itself.

## Plan

1. `src/brain/actions-slack.js` (handler, mrkdwn), routes, note-page button, project switch, access sheet.
2. Docs.

## Test plan

- Automated: `node --test --test-concurrency=1 test/slack-post-meeting.test.js test/slack-post-meeting-app.test.js` (simulated Slack server).
- Manual (UI): not run in a window; the routes are tested against the real app. Not tried against real Slack.
