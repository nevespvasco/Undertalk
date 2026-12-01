# Spec: Export ideas to an Obsidian folder

- Status: in progress
- Owner: Vasco
- Related: issue #108 (part of #73), `docs/adr/0016-ideas-to-obsidian.md`, `docs/adr/0005-ideas.md`, `docs/adr/0008-idea-groups.md`, `docs/integrations.md`, `src/integrations/ideas-export.js`, `test/ideas-obsidian.test.js`

## Goal

Ideas (one, a selection, or all, kept up to date) become Markdown notes in a folder of your Obsidian vault, with links to their project, topic and person, in the same style as the meeting export.

## Done when

- [x] **Off by default** (Integrations > Obsidian > "Write my ideas into the vault"), and nothing is written until you **choose the folder** for ideas (inside the vault; nothing outside it, `..` and absolute or drive paths are refused).
- [x] One note per idea. Frontmatter: `title`, `created`, `updated`, `origin`, `status` (open / promoted / archived), `projects` and `topics` as `[[links]]`, `people` when the idea has an author, `undertalk_idea_id`. Body: the idea, its source link (and thread context), who wrote it, "Came up before" with links to earlier ideas in its group and earlier meetings with the same words.
- [x] Export one idea ("To Obsidian"), several, or all open and promoted ("Export all to Obsidian"; archived ones are left out). Each refused idea comes back with the reason.
- [x] Re-export updates the same file (found by `undertalk_idea_id`, so a retitled idea is the same note), never a duplicate. What you wrote below the `<!-- undertalk:end -->` marker is kept. A file that is not ours is never overwritten (the new one gets (2), (3)...).
- [x] Respects `can(...)`: an idea taken from a source is written only when that source allows export (`can(source, 'export')`: a private source keeps its ideas out), is still readable, and the source still exists. Meetings linked under "Came up before" follow the same rule.
- [x] "Keep up to date" (`ideasAuto`) goes through the auto-export path (an event on every change, like meetings after enhancing) and only writes **your own words** (typed, spoken); ideas from Slack or meetings are only written when you export them. Nothing is written when the master switch is off.
- [x] Tests on a temp vault folder (`test/ideas-obsidian.test.js`).
- [x] en + pt strings. Empty: nothing to export is an empty result. Error: a refusal is a toast with the reason (off / no folder / outside the vault / source keeps it here). Loading: n/a.
- [ ] Deleting an idea does not delete its note, and archiving updates `status` only on the next write (the vault is only ever written to, never cleaned).

## Out of scope

- Reading ideas back from the vault; two-way sync.
- Deleting notes in the vault.

## Constraints

- Privacy / access: writing into the vault is an outside-the-app write (vaults are often synced elsewhere): opt-in, chosen folder, `can(...)`. The window title kept with a spoken idea is written only if it was kept (ADR 0006).
- Platforms: file paths with `path`; the folder name is checked for Windows drive paths too. Run on Linux only.
- Performance / size: one walk of the ideas folder per batch (heads of 8 KB).

## Plan

1. Failing tests on a temp vault.
2. `ideas-export.js`, `ObsidianVault.writeIdea` / `ideaIndex`, `Integrations.exportIdeas` / `autoExportIdea`, `ideas.changed` event, route.
3. Integrations > Obsidian settings, Ideas page buttons.

## Test plan

- Automated: `node --test --test-concurrency=1 test/ideas-obsidian.test.js test/integrations.test.js test/ideas.test.js`
- Manual (UI): Integrations > Obsidian: set the vault, switch on "Write my ideas", choose "Ideas", Save; Library > Ideas: "To Obsidian" on one idea, open the note in Obsidian.
