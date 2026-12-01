# Spec: Project brief before a meeting, and "where you left off"

- Status: done (builders tested; UI modules syntax-checked, not exercised in a running app)
- Owner: —
- Related: issue #101 (part of #72), `docs/adr/0002-access-grants.md`, `docs/adr/0004-project-sources.md`, `docs/access.md`; builds on #100 (the living project page) and the meeting brief (`src/brain/brief.js`)

## Goal

Before a project meeting, the brief says where the project stands. When you open a project after a week or more away, a small card says where you left off.

## Done when

- [x] `ProjectPages.matchEvent(event)`: an event belongs to a project when its title contains one of the project's words, or equals the title of one of the project's meetings (recurring meeting). The longest matching word wins; no match gives no project section
- [x] `ProjectPages.forEvent(event)` returns the project section: last project meeting, last accepted decisions, open promises (mine / owed to me), what changed since the last project meeting (that meeting itself and older ones are not news), blocked pull requests. It reads the same facts as the project page, so sources switched off, expired or set to "nothing" leave it
- [x] `Briefs.build` adds `project`; `factsOf` numbers its lines like the rest of the brief, each with a place to open it; no AI is needed to build any of it
- [x] AI wording (`narrate`) follows the existing rule: facts from a meeting or item go only if `mayShare` allows; a fact with no grant of its own (ref kind `local`) goes only to a server on this computer (`local`)
- [x] "Where you left off" (`overview().whereWasI`): only when the project was opened before, 7 or more days ago, and there is something to say: my last words in one of its meetings (microphone channel), my open items, what others did since. Facts only, each linked. Opening the page marks the visit, so it shows once; the card can be dismissed
- [x] Empty: an event with no project has no section; a project with nothing in it says "Nothing recorded in this project yet." and does not make the brief non-empty; a project with no activity has no card
- [x] en + pt strings

## Out of scope

- Matching events by attendees or calendar ids; a project chosen by hand for an event
- Writing the card with an AI

## Test plan

- Automated: `test/project-brief.test.js`
- Manual (UI): Today or a calendar event of a project → "Before" brief shows the project section; open a project last visited 7+ days ago → card, then reload → gone
