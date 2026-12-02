# ADR 0029 — Telegram: the chats you tick, from an export or a signed-in account

- Status: accepted. The **export reader** ships first (no new dependency); the **account reader** and its dependency (gramjs) come in the next
  steps and this ADR is updated when they do.
- Spec: `specs/telegram/spec.md`. A new source kind `telegram` (`src/connectors/telegram.js`). No migration.

## Context

Telegram holds a person's closest conversations. The owner wants all of them available (DMs, groups, channels), with a choice of which
ones come in and settings per chat. A Telegram *bot* only sees chats it was added to, so "all my conversations" needs either the person's
own account or Telegram Desktop's export file.

## Decision

1. **Off unless added; an allowlist.** Nothing is read until a source of kind `telegram` exists, and then only from the chats ticked in
   `config.chats[<key>].on`. Every chat that is seen is remembered (name, type, last message) so it can be ticked later, but its messages are
   not read. Chats of a type can join on their own only if the person switched that on (`config.autoInclude`, all off by default).
2. **One chat key for both readers.** `u<id>` a person, `g<id>` a basic group, `c<id>` a supergroup or channel (`src/telegram/chats.js`). The
   account API's `-100<id>` and the export's bare id are the same key, so the same chat is the same chat whichever way it came.
3. **The grant decides the most; a chat can only be stricter.** The source starts at `metadata` (who wrote, when, how many; no text),
   private, `ai_reach` local, MCP off (`defaultGrant`). Per chat: `text: 'metadata'` keeps only who and when whatever the source allows, and
   `ai: 'local'` keeps that chat's items on this computer even under a source set to "any AI". The second is `items.ai_reach`, which
   `grants.reachOf` already makes the stricter of item and source, so no new path around Access and no change to `can(...)`.
4. **How far back is per chat** (7 days, 30 days, 90 days, 1 year, all; default 30 days). Narrowing it forgets the older days.
5. **Purged, not tombstoned.** An unticked chat, a chat put on the never-read list, and days beyond how far back are purged (a tombstone keeps
   the text), as in ADR 0006. The never-read list applies before anything is stored.
6. **The export reader reads files in place** (Telegram Desktop → Export Telegram data → "Machine-readable JSON": a folder with
   `result.json`, the file, or a ZIP). It makes the same day items as the account reader. An export that has not changed (modified time and
   size, level, chat settings and never list unchanged) is not read again. Photos and files are not read: a message that has one becomes a
   placeholder such as `[photo]` or `[voice 0:12]`.
7. **Nothing is sent to Telegram.** There are no actions; the source only reads.

### Planned, with the account reader (not in this step)

- The `telegram` npm package (gramjs, MTProto) is shipped, loaded lazily, behind one seam (`src/telegram/client.js`) so tests never reach the
  network. The person registers their own `api_id` / `api_hash` at my.telegram.org, as for their own Slack app. The session string, the hash
  and the login code never go to the log; the 2-step password is typed in the app, handed to the client and not stored. Secrets are sealed
  like the other tokens.
- Live updates while the app runs, a Live switch, and **Read now**.
- Voice notes transcribed **on this computer** (ASR engine), only for chats where the person turned it on; files read as documents.

## Rejected

- **A bot token**: it sees only chats it was added to, which is not "all my conversations".
- **Reading every chat and filtering with the never list**: the privacy line would be a blocklist; an allowlist fails closed.
- **The HTML export**: not machine-readable; the JSON export is documented and stable.
- **A table per message**: chat is one item per chat per day like Slack and Discord, so search, access and retention work unchanged.

## Consequences

- Revoking works with the existing purge path. `docs/services.md` lists what is read and stored.
- A chat's AI reach is on the day items, so changing it needs a read to apply (an export re-read, or **Read now**).
- The export reader is tested on files that follow the documented layout, not on every Telegram Desktop version; the account reader will not
  have been tried against the real Telegram until the owner signs in.
- Only checked on Linux.
