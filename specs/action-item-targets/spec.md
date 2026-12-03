# Spec: Send action items to your task tool

- Status: in progress
- Owner: —
- Related: [ADR 0031](../../docs/adr/0031-action-item-targets.md), [ADR 0011](../../docs/adr/0011-writes-outside-the-app.md), `docs/integrations.md`

## Goal

A person sends the open action items of a meeting to Linear, GitHub, Notion, Obsidian or a webhook with one click, and sees where
each one went.

## Done when

- [x] `GET /api/task-targets` says which tools are connected and ready, and where each writes.
- [x] `POST /api/notes/:id/send` with `mode: 'actions'` sends one task per open, unsent item to each of the five targets.
- [x] A sent item remembers its target (`ext_kind`), is not sent twice, and a failure half-way keeps the earlier ones marked.
- [x] A meeting kept on this computer is refused for every target and nothing leaves.
- [x] Obsidian appends under the meeting's heading, keeps the file byte for byte, refuses paths outside the vault and non-Markdown files.
- [x] Notion fills the due date and owner only where the named property exists with the right type; the status is not set.
- [x] The Action items page and a meeting's action list have a "Send to…" menu: ready tools send, a connected tool without a
      destination asks where once, an unconnected one goes to its setup.
- [x] The badge of a sent item shows the tool and links to the task when there is an address.
- [x] Empty / no-data behaviour: nothing to send is a clear message ("no open action items"), and the button goes when every item was sent.
- [x] Error behaviour: a missing token, repository, database or team is a 412 with what to do; a failure in the tool is shown as it came.
- [x] Loading / in-progress behaviour: the menu opens at once; a send shows its result as a message.
- [ ] Checked against the real Linear, GitHub and Notion services and a real Obsidian vault (only fakes and a temporary vault so far).

## Out of scope

- Closing or updating the task in the other tool when the item changes here.
- Sending automatically after a meeting is enhanced.
- Todoist and other trackers (one more entry in `TARGETS`).
- Choosing a Notion status or people property.

## Constraints

- Privacy / access: `export` grant of the meeting's source; the destination comes from the settings, never from a request.
- Platforms: Linux exercised only.
- Performance / size: one request per item (Linear, GitHub, Notion), one write for Obsidian, one post for a webhook.
