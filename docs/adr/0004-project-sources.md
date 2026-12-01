# ADR 0004 — Project sources: a binding is only a pointer

- Status: accepted (2026-12-01)
- Issue: #98

## Context

A project (`src/brain/projects.js`) is a name plus words; what belongs to it is found by word search over meetings and items. Work
often lives somewhere known (a Slack channel, a repository, a vault folder, a Notion page, a Linear team) and words alone miss it.
Binding a project to those places must not become a way around access grants (`docs/adr/0002-access-grants.md`): a source's grant
decides what is read, kept and who may see it.

## Decision

**1. One new table, `project_bindings`** (migration v37, next after #121's v36; 35 existed before): `project_id`, `source_id`, `kind`
(slack · repo · folder · notion · linear), `selector` (channel name or id · `owner/name` · folder path inside the source · page id ·
team key), unique per project/source/selector. Both foreign keys cascade: removing a source or a project removes the pointer
quietly and nothing else.

**2. A binding is a pointer and nothing more.** It reads nothing, fetches nothing, copies nothing and never changes a grant, read
level, filter or `ai_reach`. `Projects.members()` only looks at items and meetings **already stored**, so what the source's grant
did not let in (or forgot after narrowing) is not there, and the existing consumers keep applying `mayShare` / `visible` to each
document exactly as before.

**3. Membership through a binding is computed, never stored.** `members()` adds bound items and meetings to those matched by words
and marks each `matchedBy: 'binding' | 'words'` (binding wins when both match). Deleting the binding takes the items out again;
no item is ever filed or copied into a project.

**4. Only connected sources can be bound**, of kinds slack, github, folder, obsidian, notion, linear. Selectors are checked for
shape (repository `owner/name`, folder without `.`/`..` segments). Matching is on stored fields: `meta.channelId`/`meta.channel`,
`external_id` prefix `owner/name#`, relative path prefix, and the imported meeting's `meta.ref` (Notion page id, Linear identifier
`KEY-…`).

**Rejected.**
- *A JSON column on `projects`*: cannot be joined or cascaded when a source goes away, so dangling selectors would need cleanup code.
- *Writing `project_id` onto items*: copies membership into the item (not reversible by deleting one row, and it would travel with
  exports) and needs a rewrite whenever a source changes.
- *Letting a binding raise a source's read level* ("bind it and it is read"): the exact widening the access plan forbids.
- *Calendar patterns and spaces as binding kinds*: the space is already a project field; calendar is a later issue.

## Consequences

- Existing projects behave exactly as before (a characterization test pins words-only membership).
- Narrowing a source to "none" empties what the project shows from it; the pointer stays and shows again if the grant is opened up.
- A Slack, GitHub or folder source that was never synced shows nothing yet; this is by design.
- Migration and ADR numbers are global (`AGENTS.md`): v36 and ADR 0003 belong to the tasks PR (#121); this one is v37 and 0004.
