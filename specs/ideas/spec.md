# Spec: Ideas

- Status: in progress
- Owner: Vasco
- Related: issue #104, `docs/adr/0005-ideas.md`, `src/brain/ideas.js`, `ui/views/ideas.js`, `test/ideas.test.js`

## Goal

You can jot an idea in one line, keep all of them in one list, link each to a project and a topic, and turn one into a project (or mark it to become a task) without it ever leaving this computer.

## Done when

- [x] An idea has text, an origin (typed / voice / slack / meeting), a status (open / promoted / dropped), an optional project and an optional topic.
- [x] Add through the API (`POST /api/ideas`) and the quick-add box in Library › Ideas.
- [x] Edit, link and unlink a project / topic, archive and reopen, delete.
- [x] Promote to a project: the project is created from the idea and the idea points at it.
- [x] Promote to a task: recorded as `promoted` with `promoted_kind = task`; the task itself is created once the task list exists.
- [x] Not readable by search, Ask, the AI or MCP (not an item; ADR 0005).
- [x] en + pt strings.
- [x] Empty: the list says there are no ideas and where to type one. Error: a refused call shows the message as a toast. Loading: n/a (a local call).
- [ ] Suggested project / topic links accepted with one click.
- [ ] "Came up before" list (meetings, notes, other ideas).
- [ ] ⌘K "New idea", "Save as idea" on a meeting line.
- [ ] Promote to a real task (needs the task list, #94).
- [x] Export to an Obsidian folder (`specs/idea-obsidian-export/spec.md`, #108).
- [x] Group similar ideas and bring old ones back (`specs/idea-groups/spec.md`, #107).
- [x] Capture from Slack: messages you react to with :bulb: (`specs/idea-slack-reactions/spec.md`, #106).
- [x] Capture by voice with a second dictation shortcut (`specs/idea-voice-capture/spec.md`, #105).

## Out of scope

- Search, ⌘K and Ask over ideas (would need a grant; see the ADR).
- Several projects or topics per idea.

## Constraints

- Privacy / access: local only; never sent to a model, never exposed over MCP.
- Platforms: no platform-specific code.
- Performance / size: the list is capped at 1,000 rows per call.

## Plan

1. Migration v38 and `src/brain/ideas.js` with tests.
2. `/api/ideas` routes.
3. Ideas view, nav entry, Portuguese strings.
4. Follow-ups: the unchecked items above.

## Test plan

- Automated: `node --test --test-concurrency=1 test/ideas.test.js`
- Manual (UI): Library › Ideas: add an idea, link a project, "Make a task", "Make a project" (opens the project), Archive and Reopen from the Archived tab.
