# Spec: Your day

- Status: in progress (UI not yet checked in a running Electron app; see the PR)
- Owner: —
- Related: issue #91 (part of #70), `src/brain/day.js`, `src/brain/brief.js`, `src/brain/review.js`, `docs/access.md`, `docs/adr/0002-access-grants.md`

## Goal

The top of Today opens with **Your day**: today's meetings, what waits on you, what is owed to you, what changed in your projects since
yesterday, and how many suggestions wait for review. Every line is a fact that opens its source. An optional short AI narration may only
cite those numbered facts.

## Done when

- [x] `Days.build()` (`src/brain/day.js`) returns `{ sections: [{ id, lines }], empty }`; each line has `{ text, source: { kind, id, uri } }`; each section is its own function in `SECTIONS`, so a new source is one more entry.
- [x] Sections: `meetings` (with the brief one click away and free gaps of 30+ min between them), `waiting` (my promises due today or overdue, Inbox no-reply threads, reminders that came due), `owed` (others' overdue promises to me), `projects` (new meetings, accepted decisions, notes per project since yesterday 00:00), `review` (count of Inbox suggestions).
- [x] Empty / no-data behaviour: a section with no lines is not returned; with nothing connected `empty` is true and Today shows no "Your day" panel. A section that throws is left out, the rest stay. Unconnected sources are absent, never a prompt to connect.
- [x] Narration (`dayNarration`, off by default): ≤ 110 words, cites `[n]`; citations of numbers not given are removed; an answer citing nothing is dropped.
- [x] Privacy: a fact about a meeting or item goes to the model only if `mayShare(kind, id)` says so (`can(src, 'ai.remote')`); facts with no grant of their own (calendar events, reminders, hand-made promises) go only to a server on this computer (`isThisComputer`). If nothing may go, no call is made. The page itself still shows everything.
- [x] The call is in the AI-run ledger (task `day-digest`, with the ids of the sources it carried, never the text).
- [x] Works with only a calendar (or nothing) connected.
- [x] en + pt strings.
- [ ] Checked in the running app at desktop and phone width (see PR).
- Error behaviour: `/api/day` never fails because one source does; the narration endpoint returns `{ narrative: null }` on any error.
- Loading: the facts load with the page; the narration arrives later from `POST /api/day/narrate` and the facts never wait for it.

## Out of scope

- Done: sections `github` (review asked, assigned, my blocked pull request) and `slack` (asks addressed to me nobody answered; title only, no message text), each one more entry in `SECTIONS`; tests in `test/links-day-ideas.test.js`. Obsidian tasks are in the task list.
- Choosing which hour counts as the start of the working day for free time.

## Constraints

- Privacy / access: no new grant and no new path out; narration reuses `mayShare` exactly as `brief.js` does.
- Platforms: no platform-specific code.
- Performance / size: `projects.members` runs once per project (as the Inbox already does); lines per kind per project are capped at 3.

## Plan

1. Tests per section, the nothing-connected case and the private-source rule (`test/day.test.js`).
2. `src/brain/day.js`, wired in `app.js`, `GET /api/day`, `POST /api/day/narrate`, setting `dayNarration`.
3. Panel at the top of `ui/views/home.js`, strings, Settings › AI toggle.

## Test plan

- Automated: `node --test --test-concurrency=1 test/day.test.js`
- Manual (UI): Today with a calendar and some promises → the panel lists them, links open meeting / mail / Inbox, "Prepare" opens the brief; narrow window → one column; empty install → no panel.
