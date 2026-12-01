# Spec: Wrap up the day

- Status: implemented; the view and notification not yet checked in a running Electron app (see the PR)
- Related: issue #93 (part of #70), `src/brain/day.js` (`WRAP`, `Days.wrapUp`), `src/brain/digest.js`, `specs/your-day/spec.md`, `specs/morning-digest/spec.md`

## Goal

The evening counterpart of Your day: a short view of what got done, what you promised today, what is still open (with "move to
tomorrow"), what was decided, and which meetings have no summary yet. Optionally a counts-only notification at a set time.

## Done when

- [x] `Days.wrapUp()` returns `{ sections, empty }` built from `WRAP` (pure functions of the day's records, like the morning's `SECTIONS`); an empty section is left out.
- [x] Sections: `done` (promises closed today), `promised` (accepted today, mine, with who and when), `open` (today's list not done), `decisions` (accepted today), `noSummary` (finished meetings of today without a summary, each opening the meeting to enhance it).
- [x] "Move to tomorrow" (`POST /api/day/wrap/move`) only creates or moves a reminder for 09:00 tomorrow (`Reminders.defer`); the promise, the vault, GitHub and Linear are never edited. Moving twice moves the same reminder.
- [x] Notification at a set time (`digest.wrap`, off by default; `digest.wrapTime` 17:30): once a day, counts only, also after a sleep.
- [x] en + pt strings.
- [ ] Checked in the running app (`#/wrapup`; the evening notification).
- Error: an unknown promise is 404; nothing to move is 400. Empty: "Nothing to wrap up today."

## Out of scope

- PRs merged and reviews given today: no GitHub-on-me source is in the app yet; each lands later as one more entry in `WRAP`.
- Tasks from Obsidian/Linear closed today (the same: a later entry).

## Test plan

- `node --test --test-concurrency=1 test/day.test.js test/digest.test.js`
- Manual: Today › Your day › "Wrap up the day"; "Move to tomorrow" shows a reminder in the Inbox's upcoming list.
