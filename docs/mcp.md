# Undertalk as an MCP server

Other tools (Claude Code, Claude Desktop, Cursor, a launcher) can ask your brain a question. The server is **read-only**: it opens the database in read-only mode, so it cannot change anything, and it never shares anything from a source you marked **private** (the one on the other end may be a remote model). Promises and decisions are shared only once **you accepted** them.

## Before you add it

1. **A copy of the source code.** The server is `scripts/mcp-server.js`, which the installers (`.AppImage`, `.deb`, `.dmg`, `.exe`) do not include. Clone the repository at the version you have installed (Settings → *Version* in the app; the tag is that number with a `v`), for example `git clone --branch v0.12.1 https://github.com/nevespvasco/Undertalk.git`, and use that folder as `/path/to/undertalk` below. Word search needs nothing else; run `npm ci` in it too if you want search by meaning (it loads `sqlite-vec`).
2. **Node.js 24 or newer** on the `PATH` the MCP client starts programs with (`node --version`). Claude Desktop may not see a `node` installed through nvm: then give the full path to `node` as the command.
3. **Undertalk opened once on this version**, so that the database is up to date.
4. **Your data folder (optional).** You do not need to say where it is: without `--data` the server uses, in this order, `$UNDERTALK_DATA` (or the older `$WHISPERBRAIN_DATA`) when set; the desktop app's folder, when it holds `undertalk.sqlite`; the headless server's folder (`~/.local/share/undertalk`). It only looks: it never moves or renames a folder. Pass `--data <folder>` to read another one (a copy, a second profile). The desktop app's folder is:

   | System | The desktop app's data folder |
   |---|---|
   | Linux | `~/.config/Undertalk` (or `$XDG_CONFIG_HOME/Undertalk`) |
   | macOS | `~/Library/Application Support/Undertalk` |
   | Windows | `%APPDATA%\Undertalk` |

   Only the Linux path has been run against the real server. The macOS and Windows paths are Electron's standard folder for an app called Undertalk, and are covered by tests with made-up folders, not tried on those systems. If the server says `unable to open database file`, it did not find the database: open the app once, or pass `--data`.

## Add it

Claude Code:

```bash
claude mcp add undertalk -- node /path/to/undertalk/scripts/mcp-server.js
```

Claude Desktop (`claude_desktop_config.json`, opened from Claude Desktop's Settings → Developer → *Edit Config*; add the `undertalk` entry next to any servers already there, then restart Claude Desktop):

```json
{ "mcpServers": { "undertalk": { "command": "node", "args": ["/path/to/undertalk/scripts/mcp-server.js"] } } }
```

Use full paths in the JSON (no `~`; `which node` gives the full path to use as `command` when Claude Desktop cannot find `node`). To check it works, ask about a meeting you know is there ("what did we decide in the planning meeting?").

## What it serves

| Tool | What it does |
|---|---|
| `search` | Meetings and notes by words (and by meaning when an embedding model is set up), with where each excerpt comes from |
| `get_note` | The text of one note or file, or a meeting's summary |
| `list_people` / `get_person` | Who you have met, how they are known, recent meetings, promises open with them |
| `open_commitments` | What you owe, what others owe you |
| `recent_decisions` | Decisions you accepted, newest first |
| `list_tasks` | Your open tasks across sources (promises you accepted, checkbox tasks from a vault), each with where it comes from. Filters: `status` (open, done, all), `dueBefore` (a date, inclusive), `project` (id or name), `source` (`promise`, `obsidian`), `limit` (up to 100) |
| `list_projects` / `get_project` | Your projects, and one with where its work lives (bindings), its meetings and notes, its decisions and open promises |
| `get_my_day` | The facts of your day (what is due or overdue, what others owe you, what is new in your projects), each with its source. No summary: the model on the other end phrases it |

Questions to try in Claude Desktop:

- `list_tasks`: *"What is on my plate this week?"*, *"What have I promised that is overdue?"*
- `list_projects` / `get_project`: *"What is the status of Atlas?"*, *"Which decisions did we take on Atlas?"*
- `get_my_day`: *"What does my day look like?"*

The work tools need a database that Undertalk has updated to schema 37 (the task list and project sources): open the app once if they say so. Tasks you typed by hand, reminders, calendar events and the count of suggestions waiting in the Inbox are not served (they have no source grant to check), and neither are suggestions you did not accept ([ADR 0006](adr/0006-mcp-work-tools.md)).

The transport is stdio (one JSON message per line). There is no tool that writes.

**What it may read.** Meetings and notes you made in Undertalk are served. Material from a connected source (a folder, mail, Slack…) is served only when that source's access grant allows MCP and the source is not kept on this computer ([access.md](access.md)). While Undertalk is locked, or closed with a lock set, nothing is served: every tool answers *Undertalk is locked. Unlock it in the app first.*
