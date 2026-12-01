# ADR 0009 — Ideas into the Obsidian vault: opt-in, chosen folder, and the source's grant

- Status: accepted (2026-12-01)
- Related: issue #108, `specs/idea-obsidian-export/spec.md`, `docs/adr/0002-access-grants.md`, `docs/adr/0005-ideas.md`

## Context

Ideas are private notes kept in the app's database (ADR 0005). Writing them as files into an Obsidian vault puts their text outside the app, often into a folder that is synced elsewhere. Some ideas are the person's own words; others were copied from a source (a Slack message, ADR 0007) whose grant says how far its content may travel.

## Decision

1. **Opt-in, off by default, a chosen folder.** `obsidian.ideasExport` is false until switched on, and `obsidian.ideasFolder` is empty until the person chooses one. Either missing, nothing is written. The folder is confined to the vault by the same check as the meeting export (no `..`, no absolute or drive paths, no symlink out).
2. **`can(...)` decides per idea.** An idea with a source is written only when `can(source, 'export')` is true (a source that keeps its content on this computer, the default for private sources, keeps its ideas out), the source still exists and may still be read. "Came up before" links to meetings only for meetings whose source allows export. An idea in the person's own words has no source and needs nothing more.
3. **Keep up to date is narrower than export.** `obsidian.ideasAuto` writes, on every change (an `ideas.changed` event, like meetings after enhancing), only ideas in the person's own words (typed, spoken). What came from a Slack message or a meeting line is written only when the person exports it. The auto path is quiet when anything is off or refused.
4. **Update in place, never overwrite what is not ours, never delete.** A note is found by `undertalk_idea_id` in its frontmatter and rewritten; what the person wrote below `<!-- undertalk:end -->` is kept. A file without our id is never touched. Nothing is ever deleted from the vault: deleting or archiving an idea leaves its note.
5. **No migration.** The file is found by scanning the ideas folder (one walk per batch), so no path is stored on the idea.

## Consequences

- An idea from a private source needs that source's access changed before it can be exported: the refusal says so.
- A note can become stale if its idea is deleted or the vault note is renamed outside the app (renames are fine: found by id).
- Alternative rejected: storing the vault path on each idea (a migration, and wrong after the person moves the file).
