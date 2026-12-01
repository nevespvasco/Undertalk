# Spec: Suggest projects from what exists

- Status: done (logic and API tested; Inbox card not exercised in a running app)
- Owner: —
- Related: issue #99 (part of #72), `docs/adr/0004-project-sources.md`, `docs/access.md`; stacked on #102 (Notion database rows)

## Goal

Instead of typing projects in, the Inbox proposes them from structure the person already has, with the bindings and words it would use
and how much it would gather.

## Done when

- [x] `src/brain/project-suggestions.js`: origins = vault top-level folders (≥3 notes, ignoring templates/attachments/…), notes typed or tagged project, open rows of a `notion-db` source with role projects, GitHub repositories with ≥3 items in 90 days
- [x] Same name from several origins is one suggestion carrying all bindings (folder `Atlas` + `acme/atlas`)
- [x] Inbox card `project-suggestion`, calm (no notification), at most 5 (largest first); count in `inbox.counts()`
- [x] Accept (`POST /api/inbox/project-suggestion/:id/accept`) creates the project with bindings; only name and words may be edited, bindings come from what was found; dismiss (`…/dismiss`) is remembered (and so is an accepted one) in `index_meta`; no migration
- [x] Existing projects (same name ignoring case/punctuation) and dismissed ones are not offered
- [x] Access: only stored items are looked at; sources with read level none, paused or expired suggest nothing
- [x] Empty: no card. Error: accepting a vanished suggestion → 404
- [x] Tests with fake vault, fake Notion database and fake GitHub items

## Out of scope

- Linear projects and recurring calendar events (no stored data for them yet)
- Reading anything new from a service

## Test plan

- Automated: `test/project-suggestions.test.js`
- Manual (UI): Inbox → "A project you may have"
