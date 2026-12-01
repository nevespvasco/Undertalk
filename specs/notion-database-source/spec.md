# Spec: Follow a Notion database as a source

- Status: done (connector and API tested; the setup dialog was not exercised against a real or simulated Notion in a running app)
- Owner: —
- Related: issue #102 (part of #72), `docs/services.md`, `docs/access.md`, `docs/adr/0002-access-grants.md`

## Goal

The person picks a Notion database ("Projects", "Tasks") in Folders & vaults, maps its properties, previews five rows, and its rows
become items kept up to date. Read-only: nothing is ever written to Notion.

## Done when

- [x] Source kind `notion-db` (`src/connectors/notion-db.js`); no migration (source kinds are not constrained in SQL)
- [x] Mapping: title → name · status / select / checkbox → open or done (a status's "Complete" group, or `doneValues`) · date → due ·
      people → owner (matched to known people by e-mail) · relation → project
- [x] Setup in Folders & vaults: pick database, role (tasks / projects), map properties, preview 5 rows (`POST /api/sources/check`)
- [x] Incremental sync by `last_edited_time` (oldest first, so a stopped run keeps its place); a full pass once a day tombstones
      rows Notion no longer lists (deleted / archived); `Retry-After` honoured and requests paced (~3/s)
- [x] Grants as other sources: `metadata` keeps title, status, due, no text and no owners; `part`/`all` add properties and owners;
      `none` / expired read nothing; the never-read list is applied before anything is stored; AI reach and MCP follow the source row
- [x] Tests against a simulated Notion API: status, select, checkbox, date, people, relation, pagination, archived rows, 429
- [x] `docs/services.md` and `docs/integrations.md` updated; en + pt strings
- [x] Empty / no-data: "No rows yet." in the preview. Error: no Notion key → 412 with the way to connect it; unknown database → the Notion message
- [ ] Loading / in-progress: n/a beyond "Reading…"

## Out of scope

- Writing to Notion; page bodies of rows (only properties are read)
- Binding a project to a database (project bindings stay as in ADR 0004); rows feed suggestions (#99) and tasks later
- More than 5,000 rows per database

## Constraints

- Privacy / access: no new way to read; the grant of the source row decides, as for every connector
- Platforms: none specific
- Performance / size: 100 rows per request, ~3 requests per second

## Test plan

- Automated: `test/notion-db.test.js`
- Manual (UI): Folders & vaults → Notion database → Add a database…
