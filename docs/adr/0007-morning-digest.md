# ADR 0007 — Morning digest: approve each time, counts in the notification

- Status: accepted (2026-12-01)
- Issue: #92

## Context

"Your day" (`src/brain/day.js`) is shown when the app is opened. The digest brings it to the person at a set time, and can copy it
into the Obsidian daily note or to a Slack DM. Writing into the vault breaks the folder connector's promise that nothing is
written there; a Slack message makes content leave the machine (`docs/access.md`).

## Decision

1. **Notification: counts only.** The event `digest.ready` carries `{ meetings, waiting, owed, review }` and nothing else; the
   Electron shell turns it into "3 meetings, 4 things waiting on you". No title, name or line ever reaches the notification.
2. **Off by default, one switch per destination** (`digest.enabled`, `digest.obsidian`, `digest.slack`). No migration: a settings key.
3. **Approve each time.** The digest never writes or sends by itself. It *proposes* an action (`obsidian.daily`, `slack.post`,
   `origin: 'digest'`) in the Inbox (`src/brain/actions.js`) showing the exact text; only an approval runs it, with those
   arguments. The proposal is refused when the source's grant does not allow the action (`can(src, 'action.slack.post')`).
   A *standing* approval ("always send") is **not** built: it is a separate decision to take if people ask for it.
4. **Private sources are not sent.** The Slack text is counts plus only the lines whose own source passes `mayShare`
   (the grant, `src/access/grants.js`). Calendar events, reminders and hand-made promises have no grant and are counts only.
   The Obsidian copy stays on this computer and carries every line with a link back.
5. **Obsidian: only the marked block.** Text goes between `<!-- undertalk:day -->` and `<!-- /undertalk:day -->`: replaced when
   present, else appended; a missing note (and folder) is created containing only the block. Paths are confined to the vault
   (`ObsidianVault.resolve`, symlinks followed).
6. **Slack: your own app token, your own id.** `slack.post` to the member id in `digest.slackUser` (validated as `U…`/`W…`),
   which Slack delivers as the app's DM with that person. Never a channel.
7. **Once a day, survives restarts and sleep.** A one-minute check runs the digest when the set time has passed and
   `digest.lastDay` is not today; `lastDay` is saved *before* anything is built, so a crash or a second look never repeats it, and a
   laptop that slept through the time runs it once on waking.

## Consequences

- A person who wants it every morning without a click cannot have it yet for Obsidian/Slack (the notification works at once).
- The Inbox shows one pending proposal per destination per day; unanswered ones expire after a week like any proposal.
