# Spec: Obsidian vaults, one by one

- Status: done
- Owner: —
- Related: `src/connectors/folder.js`, `src/connectors/manager.js` (`addObsidian`), `docs/access.md`

## Goal

When the Obsidian folder set in Integrations holds several vaults (say `~/Documents/Obsidian/Work` and `.../Social`), each vault
is read as a source of its own, and Notes & files shows what each vault holds, folder by folder. Before this, connecting
Obsidian only wrote into the vault, and "Read its notes" lumped every vault into one source and left out the vault whose name
matched the meetings folder.

## Done when

- [x] `findVaults(folder)` lists the vaults inside a folder (folders with their own `.obsidian`, two levels down), with their
      note counts; `POST /api/sources/check` returns them as `vaults`
- [x] `POST /api/sources/obsidian { path, meetingsFolder }` adds one source per vault (or one for a single vault); notes in the
      outer folder, outside every vault, become one more source that excludes the vaults; folders already read come back in
      `already`, nothing is added twice
- [x] The meetings folder is excluded only from the vault it lies inside, never as a whole vault (meetings Undertalk wrote are
      skipped anyway by their `undertalk_id` frontmatter)
- [x] A note in a vault inside a bigger source links to its own vault (`obsidian://open?vault=Work&file=…`)
- [x] `GET /api/items/folders?source=` lists a source's top folders with counts; `GET /api/items?source=&folder=` narrows to one
      (`''` = the top of the vault); the folder name is matched literally
- [x] Notes & files: a chip per vault or folder with its count, then a chip per top folder of the one picked
- [x] Integrations › Obsidian says that it only writes, with a "Read my notes" button; Sources shows each vault found
- [x] Empty / no-data behaviour: no sources → the existing "No notes yet" empty state; a vault with no folders shows no folder row
- [x] Error behaviour: a missing folder → 400 "The folder does not exist"
- [ ] Loading / in-progress behaviour: n/a (a new source is scanned as a job, as before)

## Out of scope

- A folder tree deeper than the top level of a vault
- Moving an existing source that covers several vaults into one source per vault (remove it and read again)

## Constraints

- Privacy / access: same grants as any folder source; nothing new is read beyond what the person adds
- Platforms: paths are compared after `realpath`; only exercised on Linux
- Performance / size: `findVaults` walks each vault once to count notes; only on a check or when adding

## Test plan

- Automated: `test/obsidian-vaults.test.js`
- Manual (UI): Integrations › Obsidian › Read my notes; then Notes & files: one chip per vault, pick one, pick a folder
