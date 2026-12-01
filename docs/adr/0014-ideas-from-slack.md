# ADR 0014 — Ideas from Slack: a reaction is the grant, the source's grant still decides what may be read

- Status: accepted (2026-12-01)
- Related: issue #106, `specs/idea-slack-reactions/spec.md`, `docs/adr/0002-access-grants.md`, `docs/adr/0005-ideas.md`

## Context

Reacting to a Slack message with an emoji should save it to Ideas. That needs a new read (`reactions.list`, scope `reactions:read`, with a **user** token: Slack answers with the reactions of the token's own user), and it copies the text of messages into the private Ideas table. The Slack source already has a grant (what may be read, a "never read" list), and direct messages are reserved for issue #88, which is not built.

## Decision

1. **Off by default, opt-in** (`slack.ideaReactions`). The emoji is configurable (`slack.ideaEmoji`).
2. **The source's grant decides, as for any read.** The capture runs for each Slack source and obeys it: nothing at `none` / `metadata`; at `part` only the listed channels; at `all` the channels the user is in; the "never read" list (channels, people, words) is applied before the text is saved. An expired or disabled source reads nothing. The user choosing to react to a message is the trigger, not a grant: it never widens what a source may read.
3. **No direct messages.** Only channels returned by `conversations.list` as public or private are read. DMs and group DMs wait for #88's user-token grant.
4. **Read-only.** Only `reactions.list`, `reactions.get`, `conversations.replies` and the lists the channel sync already uses. The test fails on any other request.
5. **Migration v42**: the ideas table gets `source_id`, `source_ref` (unique key `slack:<source>:<channel>:<ts>`), `source_uri`, `source_label`, `source_context`, `source_state` and `person_id`. Additive. Deleting the source or the person sets the link to null and keeps the idea.
6. **Removing the reaction keeps the idea** and sets `source_state = 'reaction-removed'`; reacting again clears it. A "still there?" check (`reactions.get`) is made for an idea missing from the recent list, so an idea older than the look-back is not marked by mistake.
7. **Look-back**: the 500 most recent reactions per run (5 pages of 100). A reaction on a very old message is seen because Slack lists reactions by when they were made. A reaction older than the 500 most recent is not seen until it is made again.
8. **The author is a person**: `slack:<team>:<user>` as the platform account of an entity. The account pattern now allows a second colon.

## Consequences

- The text of a message the person marked is copied out of the source into an idea. Removing the source does not remove the idea (it is the person's own note now); deleting the idea does.
- Needs a user token with `reactions:read`. The app is still the user's own Slack app.
- The simulated Slack server proves the logic; it has not been run against the real Slack.
