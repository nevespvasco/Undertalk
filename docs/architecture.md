# Architecture

```
electron/app-log.js     the app log writer (batched appends, one in flight; flushed synchronously at exit)
electron/backend.js     the one door from main.js to the app: an allowlist of commands, a snapshot for the few synchronous reads, the event types main uses, listen/close (inline today; specs/backend-process)
electron/main.js        window, tray, notifications, global dictation shortcut, loopback capture handler, floating recorder window (electron/float.js, widget-preload.js; page in ui/widget.*)
src/server/app.js       composition root (no HTTP): stores + services + platform adapter
src/server/http.js      local HTTP API + SSE on 127.0.0.1 (random port, per-launch token cookie, Host/Origin checks, CSP)
src/core/               SQLite (node:sqlite, FTS5), notes, spaces, settings, templates, account
src/jobs/               durable background work: a jobs table (queue.js) and its runner with lanes; the steps after a recording
                        run here and resume after a quit (docs/adr/0001-brain-data-model.md)
src/agents/             work handed to Grok (xAI): the Responses client (`xai-responses.js`), the loop that may only suggest (`grok.js`: proposals
                        with origin "grok"), the runs table (`runs.js`) and the service that checks access and runs the job (`service.js`;
                        docs/adr/0033-grok-agent.md)
src/items/              sources and items (one row per thing from any source, updated in place, tombstoned when gone); sensitivity rule
src/connectors/         folder / Obsidian vault reader (pointer mode: files stay the originals; tasks and daily-note days in `meta`, `tasks.js`) and the manager that scans and watches; a folder holding several vaults is read as one source per vault (`specs/obsidian-vaults`)
                        `slack-auth.js`: "Sign in with Slack" for the user token, through the person's own Slack app (PKCE, fixed loopback port; docs/adr/0021-slack-oauth.md)
src/telegram/          what a Telegram chat is, whichever way it was read: its key (u / g / c), its type and the person's settings for it (`chats.js`); the reader of Telegram Desktop's export is `src/connectors/telegram-export.js`, the source is `src/connectors/telegram.js` (docs/adr/0029-telegram.md)
src/brain/asks.js       asks made to me in Slack DMs / mentions and GitHub comments, suggested as tasks with their quote (docs/adr/0012-ask-suggestions.md)
src/brain/task-links.js the same task from two sources shown once: issue references, similarity, verdicts (docs/adr/0013-task-dedup.md)
src/graph/              people as entities: identities (e-mail, voice, name), merge proposals, reversible merges, mentions (also Slack and GitHub accounts, and which accounts are the user's own: `src/connectors/identities.js`)
src/access/             the grant rule over one source row (`grants.js`) and the Access module every path asks (`index.js`): may this meeting, item or source be read, shown to the AI server in use, served over MCP, exported or acted on (docs/adr/0002-access-grants.md, docs/adr/0028-access-module.md)
src/audit/              the AI-run ledger: every AI call, and whether it left this computer (never the text)
src/asr/                model catalog/installer, ASR worker process (VAD + recognizer + voice embeddings + optional streaming drafts); the live worker is unloaded after 10 idle minutes and warmed when a call is detected (docs/adr/0036-unload-idle-speech-worker.md)
src/recording/          recording manager (channels, timeline, echo removal, speaker labels), audio import
src/speakers/           online voice clustering, cluster merging, voice profiles, after-recording refinement (pitch + timbre, refine.js)
src/audio/features.js   acoustic voice features: pitch, MFCC timbre, brightness
src/llm/                OpenAI-compatible streaming client, prompts, map-reduce summary, retrieval for chat, structured insights
src/llm/builtin/        the built-in text AI (ADR 0010): catalog, resumable installer, llama.cpp server process (start on use, stop when idle)
src/search/             the chunk index and embedder, live search of connected services (live.js), internet research for the brief (web.js, docs/adr/0020-web-research.md, docs/adr/0022-free-web-search.md, docs/adr/0025-people-social-web.md, docs/adr/0026-meetup-event-page.md, docs/adr/0027-confirmed-web-profiles.md)
src/knowledge/          tags, action items, snippets, topics + correlation graph, glossary, people, analytics, unified search,
                        offline keyphrase topics, import orchestration, export renderers (Markdown/HTML/SRT/VTT/JSON)
src/importers/          file detection and parsers (VTT, SRT, TXT, Markdown, JSON, DOCX, HTML, CSV) + a small ZIP reader
src/brain/               what the app does with what it knows; `actions*.js` are the proposals that reach outside (approved one by one), `writes.js` / `vault-write.js` the shared write helpers (docs/adr/0011-writes-outside-the-app.md)
src/integrations/       Notion, Linear, Obsidian, webhooks, and the service that sends meetings out / brings them in; task-targets.js sends action items one by one to Linear, GitHub, Notion, Obsidian or a webhook
src/meetings/           iCalendar parser (RRULE/TZ/overrides), Google Calendar (OAuth loopback + PKCE), meeting detector
src/core/chat-settings.js  settings by asking in Ask (docs/adr/0030-settings-from-chat.md): the allowlist, the local matcher, the AI's checked pick, apply with undo
src/dictation/          dictate → transcribe → corrections → paste → history; keys.js (hold / double-tap), hold.js (key events → start/stop), fixes.js (learned corrections), vocabulary.js (words for the recognizer), history.js (Dictations); a second key saves what is said to Ideas instead of typing it (`Dictation.as('idea')`, docs/adr/0018-idea-voice-capture.md)
src/platform/           per-OS adapters (table below)
ui/                     the interface (vanilla ES modules, no build step): app shell, views/, ⌘K palette, i18n (en, pt);
                        the web panel shared by the brief, a meeting's note and a person's page: web-results.js (pure rendering) + web-panel.js (state, handlers);
                        navigation = four doors (Today, Ask, Library, Setup) in ui/nav.js, each page behind exactly one
                        two workspaces (docs/adr/0024-insights-workspace.md): Studio = the doors; Insights = no side menu, widgets
                        (ui/insights-layout.js) around a "now" card and a search-and-ask bar. That middle is ui/ask-stage.js, also the whole
                        Ask page (#/chat); the widgets and what their buttons do are in ui/views/insights.js
                        files open beside Insights (docs/adr/0032-files-beside-insights.md): ui/file-panel.js (tabs, finder, viewers, find,
                        resizer) over the pure state in ui/file-tabs.js; the server side is GET /api/items/:id/file and POST /api/files/preview
```

## Platform adapters

Only three things differ per OS. Everything else is shared.

| | Linux | macOS | Windows |
|---|---|---|---|
| System audio | PipeWire: `pw-record` on the default output's monitor | Renderer `getDisplayMedia` + Electron loopback (ScreenCaptureKit, macOS 13+) | Renderer `getDisplayMedia` + Electron loopback (WASAPI loopback) |
| Microphone | `pw-record`, echo-cancelled by PipeWire when possible, see [echo cancellation](echo-cancellation.md) | Renderer `getUserMedia` (Chromium processing, see [echo cancellation](echo-cancellation.md)) | Renderer `getUserMedia` (Chromium processing, see [echo cancellation](echo-cancellation.md)) |
| Microphone in use | `pw-dump` input streams | `pmset -g assertions` (heuristic) | Capability Access Manager registry (`LastUsedTimeStop = 0`) |
| Dictation paste | `xclip` + XTest helper (X11), `wl-copy` + `wtype` (wlroots Wayland) | `osascript` keystroke (needs Accessibility) | `SendKeys` Ctrl+V |

**Honest status:** everything was developed and tested on Linux (X11, PipeWire). The macOS and Windows adapters are written and their parsers are unit-tested, and the Windows and macOS packages were assembled from Linux. They have not yet been run on a real Mac or Windows machine.
