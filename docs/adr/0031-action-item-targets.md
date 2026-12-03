# 0031 — Action items go to the task tool the person uses

- Status: accepted (2026-12-02)
- Related: [ADR 0011](0011-writes-outside-the-app.md), [ADR 0002](0002-access-grants.md), `specs/action-item-targets/spec.md`

## Context

Action items could only be sent to Linear. Notion, Obsidian and webhooks took a whole meeting, not its tasks, and GitHub had no
export at all. People keep their tasks in different places, so "send to Linear" was a dead end for most.

## Decision

One list of targets in `src/integrations/task-targets.js`: Linear, GitHub issues, a Notion database, a tasks note in an Obsidian
vault, a webhook. Each says whether it is ready and where it writes, and sends one task per open item. `Integrations.sendActions`
does the rest the same way for all: the `export` grant check of the meeting, the choice of items (open, not sent yet, optionally
only some), marking each item the moment it is sent (`ext_kind`, `ext_id`, `ext_url`) so a failure half-way keeps what was done,
and a link on the meeting. `POST /api/notes/:id/send` with `mode: 'actions'` is the only entry; nothing runs by itself.

This is the *explicit export* class of ADR 0011 (a person clicks "Send to…" and sees the destination in the menu), like exporting a
meeting to Notion today, not the *proposal* class that waits in the Inbox. The reasons: the person chooses the tool and the exact
items on the page they click from, there is no AI in between, and one click per tool is the whole point. What keeps it safe:

- A meeting kept on this computer is refused for every target (`can(source, 'export')`), as before.
- **Obsidian** only appends. The lines go under the meeting's heading in one note, the rest of the file is kept byte for byte, in
  the file's own line ending, with an atomic write; the path is confined to the vault and must end in `.md`. The default note is
  `<meetings folder>/Tasks.md`.
- **Notion** gets a write path of its own. A source that *follows* a Notion database stays read-only. Only the title, a due date and
  an owner (as text) are filled, and only for properties the person named and that still exist with the right type. The status is
  left to the database's default.
- **GitHub** needs a token that may create issues; the repository is `owner/name`, validated, and set by the person.
- **Webhook** sends one signed post with every item; the item then remembers which webhook took it (there is no address to link).
- Where each tool writes is chosen once by the person ("Where tasks go") and kept in the settings; it is never taken from a request.

## Consequences

- Nothing is retried or undone from here: a created issue or row is the person's to close or delete in that tool. An item that was
  sent is not sent again, even if the issue is deleted there.
- Linear's code moved into the same table without changing what it sends. `POST …/send` with `target: 'linear', mode: 'actions'`
  still answers with `issues`, and now also `sent`.
- Another tool (Todoist, a different tracker) is one more entry in `TARGETS`.
- Not tried against the real services: the tests use fakes for Linear, GitHub, Notion and the webhook, and a temporary vault for
  Obsidian. Only Linux was exercised.
