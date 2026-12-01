# ADR 0003 — Slack: what is addressed to me (DMs, mentions, asks with no reply)

- Status: accepted (2026-12-01)
- Scope: issue #88. A new source kind `slack-me` (`src/connectors/slack-me.js`). No migration.

## Context

The Slack source reads the channels the person lists, through the token of their own Slack app. Direct messages are the most private thing
Slack holds, and the person's own words and other people's words are in them. They are also where most "can you look at this?" asks arrive,
and where an ask can go unanswered. The owner asked for the conservative design.

## Decision

1. **Off unless added.** Nothing is read until a source of kind `slack-me` exists. There is no switch that turns it on for existing sources.
2. **A user token (`xoxp-`), added on purpose** (`Settings.slack.userToken`, sealed like the other keys). The app's own token is never used,
   not even when it looks like a user token: a bot token cannot read a person's DMs, and borrowing one would blur whose data this is.
   Scopes: `im:history`, `mpim:history`, `im:read`, `mpim:read` (DMs and group DMs), `channels:history`, `groups:history`,
   `channels:read`, `groups:read` (the mentions), `users:read`.
3. **DMs by allowlist.** A DM or group DM is read only when its id is in `config.conversations`. The others are never asked for
   (the test counts the requests). Un-ticking one purges what was kept of it (`purgeItem`, not a tombstone: a tombstone keeps the text).
4. **Mentions only where Undertalk already reads.** `@me` is looked for in the channels of the person's enabled Slack sources (listed
   ones, or every channel they are in for an `all` source), never in other channels.
5. **The grant decides the rest.** The source starts at `metadata` (who wrote, when, how many; no text), `private`, `ai_reach` local, `mcp` off
   (`defaultGrant`, applied by `SourceManager.addRemote`). Raising it to `part`/`all` is the person's decision in the access sheet. `all`
   never widens the allowlist. Every consumer goes through `can(...)` as for any source, so nothing from these items reaches a non-local
   model or MCP unless that grant says so. Setting the level to `none` purges the items (`setGrant` → `purgeSource`); removing the source does too.
6. **The never-read list applies before anything is stored** (conversation, person, word), on the DM source and on the channel's own Slack
   source for mentions. A DM with a person on the list is not requested at all.
7. **Asks with no reply** are a flag on the day item, not a new table: `meta.awaitingReply` and `meta.awaiting: [{ ref, at, who }]`.
   - DM / group DM: the messages from others after my last message, once the newest is older than `windowHours` (default 48, 1–120).
   - Mention in a channel: a message that mentions me with no later message of mine in its thread.
   - Recomputed every run over the last 7 days; a flag older than that is cleared, never left looking pending. It needs no text, so it works at `metadata`.
   - It cannot tell a question from a statement; it says "nobody answered", nothing more.

## Rejected

- **`search.messages` (`search:read`)** for mentions: one call is cheap, but it searches the whole workspace, which breaks "only where already read",
  and it is rate-limited harder.
- **Reading every DM and filtering with the never list**: the privacy line would be a blocklist; an allowlist fails closed.
- **Reusing the bot token / the Slack source**: a bot cannot read DMs, and a user token under the same source would let a channel
  source silently become a DM source.
- **A table for asks** (migration v29): a flag on the item is enough for the Inbox and `can()` already guards the item.
- **Reading thread text at `metadata`**: thread replies are fetched only to learn whether I answered (author and time); nothing of them is stored.

## Consequences

- Revoking works with the existing purge path; `docs/services.md` lists the scopes and what is stored.
- Slack's user-token rate limits apply: 7 days of history per ticked DM and per mention channel on every 15-minute run. A 429 is waited out when short.
- Not tried against real Slack (needs a workspace): scope names and field shapes are from the documentation.
