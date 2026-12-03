# Integrations

How to connect Undertalk to calendars and other tools.

- **Google Calendar**: Integrations → Google Calendar. Either sign in (create a *Desktop app* OAuth client in Google Cloud with the Calendar API enabled; paste its client ID and secret) or paste the calendar's *secret address in iCal format*.
- **Notion**: create an internal integration at notion.so/my-integrations, share the target page or database with it, paste the secret, pick the page.
  - **Follow a database** (Folders & vaults → Connect a service → Notion database): pick a database shared with the integration, say which property is the status, due date, owner (people) and project (relation), preview five rows, choose the access. Read-only; see `docs/services.md`.
- **Linear**: Settings → Security & access → Personal API keys; paste the key and choose a team.
- **Grok** (xAI): Integrations → Grok. Paste an xAI API key from [console.x.ai](https://console.x.ai) (or leave it empty when your AI server is already xAI), switch it on, press *Save & test*. Then the sparkle button on a task or action item, or *Ask Grok…* on Tasks, opens a sheet with the exact text; *Send to Grok* starts a run. The answer, its sources and its cost appear under the task; anything Grok suggests waits in the Inbox. Web and X search can be switched off, and each request is at most 1 to 10 paid rounds with xAI. See `docs/access.md`.
- **Discord**: [Developer Portal](https://discord.com/developers/applications) → New Application → Bot → Reset Token. Paste the token and your own user ID (Discord: Settings → Advanced → Developer Mode, then right-click your name → Copy User ID) in Integrations → Discord, press *Save & test* and open the invite link to add the bot to your server (needs View Channel and Connect; no privileged intents). While you are in a voice channel and record, the bot joins, listens to each person separately and leaves when you stop; your own voice stays on the microphone channel. Everyone in the call can see the bot, so tell them you are recording. The test joins your call for 8 seconds and reports who it heard and whether the call is end-to-end encrypted.
- **Obsidian** and **Notion** can also keep one marked block of a project note up to date (meetings, decisions, open promises, people), off by default and only after you approve each update; see `docs/access.md`.
- **Slack**: besides posting a message you write, a meeting's summary, accepted decisions and action items can be posted to the project's channel ("Post to Slack…" on the meeting), off by default and only after you approve the exact message. It needs your own Slack app with `chat:write` and the bot in the channel. See `docs/access.md`.
- **Obsidian**: point it at your vault folder. Notes go to `Meetings/` (configurable) with frontmatter and `[[wikilinks]]` to people and topics.
  - **Ideas** (off by default; switch on "Write my ideas into the vault" and choose a folder): one note per idea with `created`, `origin`, `status`, `projects`, `topics` and `people` as links, its source link and "Came up before". Export one, some or all from Library > Ideas; a re-export updates the same note and keeps what you wrote below `<!-- undertalk:end -->`. An idea from a source you keep on this computer is not written until that source allows export. "Keep my ideas up to date" writes only your own (typed or spoken) ideas by itself.
- **Webhooks**: Integrations → Webhooks → *Add webhook*: a name, the URL, an optional secret, and *Send automatically* (after a meeting is enhanced). Each POST carries JSON, signed when there is a secret. What a receiver gets is below.

## Action items as tasks

On the Action items page (and on a meeting's action list) **Send to…** puts the open action items into the task tool you use, one task each. It only ever happens on your click, and an item that was sent shows where it went and is not sent again.

| Tool | What it does | Where it goes |
|---|---|---|
| Linear | One issue per item, the owner matched to a Linear user, the due date kept | The team chosen in Integrations → Linear |
| GitHub | One issue per item, with the meeting, owner and due date in its text | The repository chosen in *Where tasks go* (needs a token that may create issues there) |
| Notion | One row per item. The title always; the due date and owner only where you named a property of that kind. The status is the database's own default | The database chosen in *Where tasks go* |
| Obsidian | `- [ ] task (owner) 📅 date` lines under the meeting's heading in one note. Nothing already in the note is changed | `Meetings/Tasks.md`, or the note chosen in *Where tasks go* |
| Webhook | One signed `actions.exported` post with every item (below) | The webhook you pick, or the only one |

A meeting that comes from a source you keep on this computer is not sent anywhere (docs/access.md). Decision: [ADR 0031](adr/0031-action-item-targets.md).

All tokens and secrets stay in the local database and are never sent to the UI.

## Receiving webhooks

Undertalk sends one `POST` per event, with `Content-Type: application/json` and `User-Agent: Undertalk`.

| Header | Value |
|---|---|
| `X-Undertalk-Event` | The event name, the same as `event` in the body |
| `X-Undertalk-Signature` | Only with a secret: `sha256=` and the HMAC-SHA256 of the **exact request body** with the secret as key, in lowercase hex |

Both are also sent as `X-WhisperBrain-Event` / `X-WhisperBrain-Signature`, their names before the rename.

**Verifying.** Compute the HMAC over the raw bytes you received, before any JSON parsing (parsing and serialising again changes the bytes), and compare in constant time:

```js
const crypto = require('node:crypto');
const ok = (rawBody, secret, header) => {
  const want = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex'));
  const got = Buffer.from(String(header || ''));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
};
```

The body carries no timestamp or nonce, so the signature does not protect against a replayed request; de-duplicate on `meeting.id` if that matters. A request is sent once: there are no retries, a 3xx is not followed (use the final address), and a non-2xx answer or no answer within 15 s is shown as an error in the app.

**Events.**

- `meeting.exported`: a meeting was sent (by hand, or automatically after it was enhanced).

  ```json
  {
    "event": "meeting.exported",
    "meeting": {
      "id": "…", "title": "Planning", "createdAt": 1764583200000, "startedAt": 1764583200000, "endedAt": 1764585000000, "durationMs": 1800000,
      "attendees": [{ "name": "Ana", "email": "ana@example.com" }], "people": ["Me", "Ana"], "tags": [], "topics": ["Budget"],
      "source": "…", "platform": "meet", "userName": "…",
      "summary": "…", "body": "your own notes", "insights": null,
      "actionItems": [{ "text": "Send the budget", "owner": "Ana", "due": "Friday", "done": false }],
      "transcript": [{ "label": "Ana", "startMs": 0, "endMs": 4200, "text": "…", "translation": "" }],
      "translation": null, "glossary": [{ "term": "…", "definition": "…" }], "links": [{ "kind": "…", "url": "…", "title": "…" }],
      "speakers": [],
      "markdown": "# Planning\n\n…"
    }
  }
  ```

  Times are milliseconds since 1970. `markdown` is the whole meeting as one Markdown document (summary, notes, action items, topics, transcript).
- `actions.exported`: you sent a meeting's open action items to this webhook (Action items → Send to…): `{ "event": "actions.exported", "meeting": { "id", "title" }, "items": [{ "id", "text", "owner", "due" }] }`; `due` is `YYYY-MM-DD` or empty.
- `promise.accepted`: you approved sending a promise to this webhook (Promises → send to *A webhook*): `{ "event": "promise.accepted", "kind", "text", "owner", "to", "due", "dueAt", "quote", "meeting" }`, where `meeting` is the meeting's title.
- `test`: the *Test* button: `{ "event": "test", "sentAt": "<ISO date>" }`.
