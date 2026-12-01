# Undertalk as an MCP server

Other tools (Claude Code, Claude Desktop, Cursor, a launcher) can ask your brain a question. The server is **read-only**: it opens the database in read-only mode, so it cannot change anything, and it never shares anything from a source you marked **private** (the one on the other end may be a remote model). Promises and decisions are shared only once **you accepted** them.

```bash
claude mcp add undertalk -- node /path/to/undertalk/scripts/mcp-server.js
```

Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "undertalk": { "command": "node", "args": ["/path/to/undertalk/scripts/mcp-server.js"] } } }
```

Undertalk must have been opened once on this version, so that the database is up to date.

**Which data folder it reads.** `--data` is optional. Without it the server uses, in this order: `$UNDERTALK_DATA` (or the older `$WHISPERBRAIN_DATA`) when set; the desktop app's folder, when it holds `undertalk.sqlite`; the headless server's folder (`~/.local/share/undertalk`). It only looks: it never moves or renames a folder. Pass `--data <folder>` to read another one (a copy, a second profile).

| System | The desktop app's data folder |
|---|---|
| Linux | `~/.config/Undertalk` (or `$XDG_CONFIG_HOME/Undertalk`) |
| macOS | `~/Library/Application Support/Undertalk` |
| Windows | `%APPDATA%\Undertalk` |

Only the Linux path has been run against the real server. The macOS and Windows paths are Electron's standard folder for an app called Undertalk, and are covered by tests with made-up folders, not tried on those systems. If the server says `unable to open database file`, it did not find the database: open the app once, or pass `--data`.

| Tool | What it does |
|---|---|
| `search` | Meetings and notes by words (and by meaning when an embedding model is set up), with where each excerpt comes from |
| `get_note` | The text of one note or file, or a meeting's summary |
| `list_people` / `get_person` | Who you have met, how they are known, recent meetings, promises open with them |
| `open_commitments` | What you owe, what others owe you |
| `recent_decisions` | Decisions you accepted, newest first |

The transport is stdio (one JSON message per line). There is no tool that writes.
