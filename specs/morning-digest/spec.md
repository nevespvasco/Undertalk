# Spec: Morning digest

- Status: implemented; the Settings panel and notification not yet checked in a running Electron app (see the PR)
- Related: issue #92 (part of #70), `src/brain/digest.js`, `docs/adr/0008-morning-digest.md`, `specs/your-day/spec.md`

## Goal

At a time the person chooses, a notification says how many meetings and things wait for them; clicking opens Your day. Optionally the
digest is *proposed* for the Obsidian daily note and as a Slack message to themselves, to be approved in the Inbox.

## Done when

- [x] Setting `digest` (`enabled` false, `time`, `weekdaysOnly`, `obsidian` false, `dailyNote`, `slack` false, `slackUser`, `lastDay`); validated.
- [x] `isDue`: once per day after the set time; weekends skipped when asked; a late wake-up runs it once; `lastDay` is saved before the run (`test/digest.test.js`).
- [x] The notification text is counts only; the event carries no title or line.
- [x] Obsidian: only the `<!-- undertalk:day -->` block is written; existing note kept, missing note and folder created, paths outside the vault refused.
- [x] Slack: proposed only with a member id; sent with the app token to that id; text is counts plus lines of shareable sources only.
- [x] Nothing outside the app happens without an approved action; refused when the source's grant does not allow it.
- [x] An empty day notifies and proposes nothing.
- [x] en + pt strings.
- [ ] Checked in the running app (Settings › AI panel; the notification on Linux/macOS/Windows).
- Error: a failing proposal publishes `digest.failed` and never stops the notification. Loading: no UI waits on it.

## Out of scope

- A standing approval for Obsidian/Slack (ADR 0008). Choosing the vault's own daily-note plugin format beyond `YYYY MM DD` tokens.

## Test plan

- `node --test --test-concurrency=1 test/digest.test.js` (fake clock, temp vault, simulated Slack fetch).
- Manual: switch it on with a time one minute ahead; the notification arrives once; click opens Today.
