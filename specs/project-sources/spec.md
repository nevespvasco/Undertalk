# Spec: Project sources

- Status: done
- Owner: —
- Related: issue #98, `docs/adr/0003-project-sources.md`, `docs/adr/0002-access-grants.md`

## Goal

A project can say where its work lives (Slack channels, repositories, a vault or folder, Notion pages, a Linear team), so what is
already kept from there shows up in the project, marked as bound, without widening any access.

## Done when

- [x] `project_bindings` table (migration v36); both FKs cascade
- [x] `Projects.bind / unbind / bindings`; `GET|POST /api/projects/:id/bindings`, `DELETE /api/projects/:id/bindings/:bid`
- [x] `members()` includes bound items and meetings, each marked `matchedBy: 'binding' | 'words'`
- [x] Project page: panel to add/remove bindings, picking only from connected sources; "bound" chip; en + pt strings
- [x] Empty / no-data behaviour: a binding to a source with nothing kept shows nothing; "None yet."
- [x] Error behaviour: unknown source 404, bad selector 400, duplicate 409, unbindable source kind 400
- [x] A removed source's bindings vanish without errors; removing a binding or project deletes no item
- [x] A binding never changes any grant (test compares the grant before/after)
- [ ] Loading / in-progress behaviour: n/a

## Out of scope

- Calendar-event patterns, tags, Notion database views
- Reading or syncing anything because of a binding

## Constraints

- Privacy / access: pointer only; consumers keep filtering with `mayShare` / `visible`
- Platforms: none specific
- Performance / size: up to 200 items per binding

## Plan

1. Migration + `Projects` methods 2. routes 3. panel

## Test plan

- Automated: `test/project-sources.test.js`
- Manual (UI): project page → "Where its work lives" → add / remove (checked in the in-app browser against the real HTTP server, not Electron)
