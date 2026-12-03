# CONTEXT.md

Business and product glossary for Undertalk. Use these words in specs, ADRs, PRs and code comments so people and agents mean the same thing.

For module layout see `docs/architecture.md`. For access rules see `docs/access.md`.

## Product

| Term | Meaning |
|---|---|
| Undertalk | Local-first meeting notepad (formerly WhisperBrain). Audio and notes stay on this computer unless the user sends text to an LLM they chose. |
| Note | In the current schema, usually a meeting (recording + notes + transcript). Broader “items” are being added beside it. |
| Meeting | A recorded call or imported transcript treated as a note/item of kind meeting. |
| Today / Ask / Library / Setup | The four main doors in the UI (`ui/nav.js`). |
| Studio / Insights | The two workspaces (`workspace` setting). Studio: the four doors, for recording, importing, setting up and writing. Insights: one calm page with no side menu — chosen widgets on each side, a “now” card, and a bar that searches as you type and asks the AI on Enter (`ui/views/insights.js`, `specs/insights-workspace`). |
| Ask stage | The middle of Insights — the “now” card, the conversation and the search-and-ask bar (`ui/ask-stage.js`). The Ask page is the same stage without the widgets. A sentence like “turn on Translate meetings” is answered there and changes the setting (`specs/ask-settings`). |
| Widget | One small block on Insights (clock, this month, action items, meetings per week, top topics…), placed by the person: `insightsLayout`, `ui/insights-layout.js`. |
| File panel | The panel that takes the place of the right widgets on Insights while files are open: a tab per file (a Library file or one picked on this computer), a finder, a find box inside text files, a PDF in the browser's own viewer (`ui/file-panel.js`, `specs/insights-files`). |
| Floating window / widget | Small always-on-top recorder / assistant UI (`ui/widget.*`, `electron/float.js`). |
| Dictation | Hold or tap a shortcut → speech → paste at the caret. Separate from meeting recording. |
| Idea | One short note of your own (typed, voice, Slack or a meeting line), linked to a project and a topic and kept only on this computer. Promotable to a task or a project. |
| Briefing | Project or client material (PDF, Word, Markdown) the live assistant may use while recording. |
| Your day | The facts-only morning digest at the top of Today (`src/brain/day.js`): meetings, what waits on you, what is owed, project changes, items to review. Optional AI narration cites numbered facts only. |
| Project page | The living page of a project: what changed since your last visit, what is open, people, timeline by source, optional AI status from its facts (`src/brain/project-page.js`). |
| Project suggestion | A project the Inbox proposes from structure that already exists (vault folders, project notes, Notion project rows, active repositories); accept, edit or dismiss (`src/brain/project-suggestions.js`). |
| Morning digest | Your day brought to the person at a set time (`src/brain/digest.js`): a counts-only notification, plus optional *proposed* copies to the Obsidian daily note and a Slack message to themselves, each approved in the Inbox (ADR 0008). |
| Wrap up the day | The evening view (`Days.wrapUp`, `src/brain/day.js`): done, promised today, still open (can move to tomorrow as a reminder only), decisions, meetings with no summary. Optional counts-only notification. |
| Prompter | On-screen speaking aid driven by notes / briefings. |

## Speech and speakers

| Term | Meaning |
|---|---|
| ASR | Automatic speech recognition (on-device via sherpa-onnx). |
| Me / Them | Two recording channels: microphone vs system (or tab) audio. |
| Voice print | Embedding of a voice used to cluster and recognise speakers. |
| Diarization | Deciding who spoke when (live clustering, then after-stop refinement). |
| Speaker label | Display name or “Speaker N” / Me / Them on a segment. |
| Draft captions | Streaming partial words shown while someone is still speaking; replaced by the final ASR text. |
| Echo cancellation | Removing the other side’s audio from the mic channel (PipeWire helper on Linux; Chromium processing elsewhere). |

## Knowledge and brain

| Term | Meaning |
|---|---|
| Item | One captured thing from one source (meeting, file, mail thread, …). |
| Chunk | Searchable span of an item (paragraph or transcript window). |
| Entity / Identity | A person (or similar) plus how we recognise them (email, voice, Discord id, name). |
| Assertion | A decision, commitment, task, fact or idea derived from content. |
| Promise / commitment | Something someone said they would do; may need user acceptance. |
| Task (list) | One row of the Tasks page: a promise of mine, a meeting action item of mine, a task typed by hand, a checkbox line from Obsidian or an item assigned on GitHub. A view over its sources; only hand-typed tasks and per-task state are stored (`docs/adr/0003-task-list.md`). |
| Write-back (outside write) | An action that changes something outside Undertalk (a line of a vault file, a Notion block, a Slack message). Off per source until switched on, one approval each, shown first, logged; never automatic (`docs/adr/0011-writes-outside-the-app.md`). |
| Project note | The one note (Obsidian file or Notion page) where Undertalk may keep a marked block of a project's facts up to date; no target = off; every refresh is approved (`specs/project-note/spec.md`). |
| Merged task | The same task seen in two sources, drawn as one row with both sources. A view: nothing in either task changes, and it can be split again. Certain when both point at the same GitHub or Linear issue; otherwise only proposed in the Inbox (`docs/adr/0013-task-dedup.md`). |
| Ask (suggestion) | Something someone asked of me in a Slack DM or mention or a GitHub comment, offered in the Inbox as a possible task with the exact words it rests on and who asked. Becomes a task only when accepted (`docs/adr/0012-ask-suggestions.md`). |
| Provenance | Where a derived row came from (item, span, quote, actor, model). |
| Edge | Typed link between entities and items (attended, mentions, …). |
| Glossary (in-app) | Terms extracted or saved for a person/project — not this file. |
| AI run / ledger | Record that an AI call happened and whether text left the machine (not the text itself). |

## Access and privacy

| Term | Meaning |
|---|---|
| Source | A connected origin of data (Gmail account, folder, Notion, …) with its own grants. |
| Grant | What that source may give: read level, actions, AI reach, live search, MCP, retention. |
| Read level | `none` · `metadata` · `part` · `all` — how much of a source may be read. |
| AI reach | `local` · `ask` · `any` — whether content may go to local-only, after ask, or any configured LLM. |
| Private | User intent that content must not leave; enforced through grants / `can(...)`. |
| Access (module) | The one module every path asks before reading, showing to an AI server, serving over MCP, exporting or acting: `may(op, kind, id)`, `mayAct(kind, args)`, `visible(source)` in `src/access/index.js`. A module that needs it is given it and fails without it (`docs/adr/0028-access-module.md`). |
| `can(...)` | The rule inside Access: one function in `src/access/grants.js` over one source row. Only code that holds a source row (connectors, live-search adapters, the item store) requires it; everything else asks Access. |
| Proposal from MCP | A task, reminder or action an outside program suggested over MCP (off per program by default); waits in the Inbox as "proposed by <program>" and does nothing until approved. |
| MCP (Undertalk server) | Read-only tools (search, people, promises, tasks, projects, the day) so other apps can query the brain; never private sources, never unaccepted promises. |

## Integrations (product sense)

| Term | Meaning |
|---|---|
| Connector | Code that scans or watches a source (folder, vault, mail). |
| Integration | Export or sync path (Notion, Linear, Obsidian, webhooks, calendar). |
| Action | Proposed side effect (e.g. create a Linear issue) that runs only after Inbox approval. |
| Chat key | How a Telegram chat is named, the same whatever read it: `u<id>` a person, `g<id>` a basic group, `c<id>` a supergroup or channel. One item per chat key per day. |
| Agent run | One request to an agent (Grok) that you started with Send on the exact text shown: what was sent, what came back, and the suggestions it left in the Inbox. It can only suggest. |

## Engineering process (in this repo)

| Term | Meaning |
|---|---|
| Spec | Technical “how and when done” doc under `specs/`, versioned with the code. |
| ADR | Short record of a technical decision in `docs/adr/`. |
| Skill | Reusable agent recipe in `skills/`. |
| Characterization test | Test that pins what the code does today before changing it. |
| Fragile area | Path listed in `AGENTS.md` where mistakes are costly; tests before edits. |

## Naming tips

- Prefer **meeting** / **note** as the product does; say **item** when talking about the newer general model.
- Prefer **grant** / **AI reach** over vague “permissions” or “sensitivity” in new writing (sensitivity still exists in the DB during the transition).
- Prefer **on-device** for ASR; **local LLM** vs **remote LLM** for text models.
