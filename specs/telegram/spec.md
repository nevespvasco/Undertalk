# Spec: Telegram chats

- Status: in progress (step 1 of 3: export reader, per-chat settings, chat picker)
- Owner: Vasco
- Related: [ADR 0029](../../docs/adr/0029-telegram.md), [ADR 0006](../../docs/adr/0006-slack-dms.md), [docs/access.md](../../docs/access.md), [docs/services.md](../../docs/services.md)

## Goal

Bring the person's Telegram conversations (DMs, groups, channels) into Undertalk: they choose exactly which chats, and each chat has its own
settings for how far back to read, how much to keep and whether an AI off this computer may ever see it. Two ways in: Telegram Desktop's
export, and (later) a signed-in account that keeps up live.

## Done when

Step 1: export, settings, picker
- [x] An export (folder, `result.json` or ZIP) lists its chats (no text) to tick, and is added as a source with the person's choices.
- [x] Only ticked chats are read; the rest are never stored. Unticking forgets what was kept of a chat.
- [x] A new source starts at *only who and when*, private, AI reach local, MCP off.
- [x] Per chat: how far back (default 30 days), text or only who and when, and "only an AI on this computer" that stays local even under a source set to "any AI".
- [x] A chat can only be stricter than its source, never looser.
- [x] The never-read list (a chat, a person, a word) applies before storing; a chat put on it later is forgotten.
- [x] New chats of a type join on their own only when asked; a chat the person unticked is not brought back.
- [x] One item per chat per day; a newer export updates the same days; an unchanged export is not read again.
- [x] The same chat has the same key from an export and from an account.
- [x] Chat picker with tabs (all, DMs, groups, channels), search, "tick those shown", per-chat settings, "set several at once", and a list of chats again later through **Chats…** on the source.
- [ ] Empty / no-data behaviour: an export with no chats says so in the card (a message in the UI; not covered by an automated test).
- [x] Error behaviour: a missing path, a ZIP/folder with no `result.json`, an HTML export and an oversized export each give a plain message.
- [ ] Loading / in-progress behaviour: the existing "Reading…" state of the source card (a very large export may take a while; not measured).

Step 2: account reader (next)
- [ ] Sign in with the person's own `api_id` / `api_hash`, phone, code and optional 2-step password; the session is sealed; log out wipes it.
- [ ] The same chats and settings, read from the account; chats listed with their names to tick; FloodWait waited out when short.
- [ ] Telegram accounts attached to people already known.

Step 3: live and media (after)
- [ ] Live while the app runs, with a Live switch and **Read now**.
- [ ] Voice notes transcribed on this computer, per chat, off by default; PDFs and text files as documents.

## Out of scope

- Sending messages or any other action in Telegram.
- Photos, videos and stickers beyond a placeholder. Secret chats (not reachable by the API).
- Merging an export source and an account source of the same chat: both may exist side by side.

## Constraints

- Privacy / access: an allowlist; the grant decides the most; a chat is only ever stricter; purge, not tombstone; every reader goes through the source's grant (`can(...)`, `reachOf`). Not claimed beyond what the tests prove.
- Platforms: checked on Linux only.
- Performance / size: an export over 400 MB or 300,000 messages is refused with a message; chats remembered per source are capped at 2,000.

## Plan

1. Export reader and the connector core `syncChats`, shared by both readers (`src/connectors/telegram.js`, `telegram-export.js`, `src/telegram/chats.js`).
2. Per-chat AI reach through `saveDays` (`src/connectors/chat.js`).
3. Routes (`POST /api/telegram/export/scan`, `POST /api/sources/telegram-export`), the card on *Folders & vaults* and the chat picker (`ui/telegram-chats.js`).
4. Account reader and live updates (next steps).

## Test plan

- Automated: `test/telegram-export.test.js` (parsing, keys, size, ZIP), `test/telegram.test.js` (ticking, levels, per-chat settings, never list, history, auto-include, unchanged export, HTTP), `test/services.test.js` (the kind is listed).
- Manual (UI): *Setup → Folders & vaults → Telegram*: give an export folder, **Choose chats…**, tick two, open one chat's settings, continue, check the card says "2 of 5 chats are read", then **Chats…** again and tick another.
  Checked in the app (headless server, throwaway data folder, the built-in browser) on Linux with a made-up export.
