# Spec: The living project page

- Status: done (builder tested; page checked at desktop and phone width against the real HTTP server in the in-app browser, not Electron)
- Owner: —
- Related: issue #100 (part of #72), `docs/adr/0004-project-sources.md`, `docs/access.md`; stacked on #99 and #121 (tasks)

## Goal

The project page shows a project at a glance: what changed, what is open, who is involved, a timeline across the bound sources, a quiet
signal, and an optional AI status paragraph that cites only facts on the page.

## Done when

- [x] Builder `src/brain/project-page.js` (`GET /api/projects/:id/overview`) returns sections, each line with its source: changed, open (questions asked in ≥2 meetings, my and others' promises, tasks, blocked PRs), people, timeline (filterable by source kind in the page), quiet
- [x] "Since my last visit" stored per project (`POST /api/projects/:id/visit`, `index_meta`, no migration); the first visit shows the last 7 days
- [x] Sources switched off, expired or set to "nothing" leave the timeline and the changes; metadata-only items show titles only (as stored)
- [x] AI status off by default (setting `projectStatus`); `POST /api/projects/:id/status` gives facts that may go to the server in use (`mayShare`), what has no grant only to a server on this computer; only cited numbers survive; the AI-run ledger records task `project-status` with the sources carried
- [x] Merged pull requests: the GitHub item meta now says `merged` (re-reads once)
- [x] Speed: 200 meetings and 1,000 items: ~25 ms for the overview on the dev machine (`test/project-page.test.js` asserts < 1.5 s)
- [x] en + pt strings; settings toggle
- [x] Empty: "Nothing new." / "None." lines. Error: unknown project 404
- [ ] Decisions "not yet made": approximated by questions asked in at least two of the latest 15 meetings (same words, Jaccard ≥ 0.5); no dedicated question extraction

## Out of scope

- Slack message authors in People (Slack items hold no per-person data); Linear and Notion-row timelines beyond what is already stored

## Test plan

- Automated: `test/project-page.test.js`
- Manual (UI): Projects → a project; desktop and 375 px width; filter the timeline; Settings → "Write a status…"
