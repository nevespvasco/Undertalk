# Connecting services

Folders & vaults → **Connect a service**. What each source may read, who may see it and which actions it may propose is its **access grant** (see [access.md](access.md)). Today everything is **read-only**, the keys are kept sealed on this computer, and what is read is **private by default**: only an AI on this computer may ever see it (change it per source). A copy of the text is kept so it can be searched; removing a source forgets that copy and touches nothing at the service.

| Service | What you give it | What is read | Notes |
|---|---|---|---|
| **GitHub** | A personal access token with read access to the repositories | Issues and pull requests with their comments, one item each | Only what changed since the last run (`since`); every 15 min |
| **Slack** | The token of **your own** Slack app (`channels:history`, `channels:read`, `users:read`, and `groups:history` for private channels) | Channels you list, one item per channel per day, replies included | An app of your own is not under the limits Slack put on shared apps. A short `Retry-After` is waited out; a long one stops the run until the next |
| **Slack, for me** | A Slack **user** token (`xoxp-`) you add yourself (never the app's token): `im:history`, `mpim:history`, `im:read`, `mpim:read`, `channels:history`, `groups:history`, `channels:read`, `groups:read`, `users:read` | Only the DMs and group DMs you tick, and @mentions of you in the channels your Slack source already reads | Off until you add it. Starts at *only who and when*, private, on this computer, not on MCP. Un-ticking or revoking deletes what was kept. Never-read list applies first. [ADR 0006](adr/0006-slack-dms.md) |
| **Discord** | Your own bot token (the same as the voice feature), View Channel + Read Message History, Message Content intent on | Channels you list, one item per channel per day | Your own server only. Personal accounts and unofficial clients are never used |
| **Gmail** | Google sign-in from *Add a mailbox* (the permissions follow the access you choose: `gmail.metadata`, `gmail.readonly`, plus `gmail.compose` / `gmail.modify` for drafts, send, labels); several mailboxes are fine | Threads matching your search and the source's grant (labels any-of, never-read list); at the metadata level only who/when/subject | Incremental by `historyId` with every change type (added, deleted, labels), so Trash/Spam/archive propagate; a long history or first listing continues across runs without skipping; a stale history (404) starts again and tombstones what left the window |
| **Notion database** | The Notion key in Integrations, and the database shared with it (••• → Connections) | The rows of one database, one item each: title, status (open/done), due date, owner (matched to people by e-mail) and project, as you map them. Role: tasks or projects. Read-only | Only rows edited since the last run (`last_edited_time`); once a day a full pass tombstones deleted rows; ~3 requests/s, `Retry-After` honoured; up to 5,000 rows. At *only who and when* no text and no owners are kept |
| **Notion / Linear** | The keys already in Integrations | Pages and issues you **already imported**, read again every 6 h | Nothing new is pulled in by itself |

**What the e-mail connector adds to the Inbox:** a thread where you wrote last, asked something, and nobody answered for 3 to 30 days ("No reply yet"). Nothing is sent: it can be opened, turned into a reminder, or dismissed.

**Project suggestions.** The Inbox offers, calmly (no notification, at most five at a time), projects found in what is already kept: a top-level vault folder with at least 3 notes, a note whose front matter says `type: project` (for notes read after this feature; older ones need a re-read) or that is tagged `#project`, the open rows of a Notion database set as *Projects*, and a repository with at least 3 items in the last 90 days. The same name found twice (folder `Atlas`, repository `acme/atlas`) is one suggestion with both bindings. Accepting creates the project and its bindings (only the name and words can be edited); dismissing is remembered. Sources set to read nothing, paused or expired suggest nothing. Linear teams and recurring calendar events are not used yet.
**What Slack, for me adds to the Inbox:** a message addressed to you (a DM you ticked, or a mention) that you have not answered within the window you set (48 h by default). It is a flag on the day's item (`awaitingReply`), recomputed over the last 7 days, and works at *only who and when*. Nothing is sent.

**The project page** (`#/project/<id>`) lists what changed since your last visit to that project (first time: the last 7 days), what is open (questions asked again in several meetings, promises mine and owed to me, tasks, pull requests labelled blocked), the people involved (meetings, GitHub) and a timeline filterable by source. Only what is already kept, and only from sources that are on. An optional AI status paragraph (Settings, off by default) restates only these facts: what a source's grant keeps local never goes to a server elsewhere, and the call is in the AI-run ledger.

**Project brief and "where you left off".** When a calendar event's title carries one of a project's words, or is the title of one of its meetings (a recurring meeting), the meeting brief gains a project section: the decisions, open promises (yours and owed to you), what changed since the project's last meeting, and blocked pull requests, each numbered and linked to its source. It is built from the same facts as the project page, so sources that are off, expired or set to "nothing" are left out. If you ask for the brief to be written as a short note, a fact whose meeting or item may not leave this computer goes only to an AI server on this computer, and a fact with no grant of its own is treated the same way. Opening a project after 7 or more days away shows a card once (dismissible): the last thing you said in one of its meetings, your open items, and what others did since. No AI is involved in it.

**Discord data package.** Import the ZIP Discord sends when you request your data (Folders & vaults): the messages you wrote, one item per channel per day, private by default.

**Scanned PDFs** are read by OCR where `pdftoppm` and `tesseract` are installed (setting `ocrLanguages`, default `por+eng`); otherwise they are kept as PDFs with no text and the note says what to install.

**Approved actions.** An action that reaches outside (a Linear issue, a webhook you set up in Integrations, or a note written into your Obsidian vault, each made from a promise you accepted) is *proposed* and waits in the Inbox with its exact text. It runs only when you approve it, with exactly what you saw. Nothing the AI reads (an e-mail, a transcript) can run one; the MCP server has no tool that writes.

## What has and has not been tested

### GitHub: what is waiting on you

After the normal read, the GitHub connector asks the Search API (`@me` is whoever the token belongs to) for four things and flags the matching items with `meta.onMe`:

| `onMe` | What |
|---|---|
| `review` | open pull requests where your review is requested |
| `assigned` | open issues and pull requests assigned to you |
| `mine-blocked` | your own open, non-draft pull requests with a merge conflict, changes requested, or a failing check (`meta.blockedBy`: `conflicts`, `changes-requested`, `failing-checks`; at most 30 looked at per run) |
| `mentioned` | mentions of you in the last N days (`mentionDays` in the source config, 1–30; off by default) |

REST search was chosen over GraphQL: one call per category, and a fine-grained token with read access to issues, pull requests and checks is enough. A flag is cleared at the next run when the review is given, the assignee changes, or the thing is merged or closed; the item itself stays. The grant applies: below "all" only the repositories listed on the source are looked at, "titles only" stores no text, and the never-read list is applied first. A token that may not search makes the run fail with a message saying which permission is missing.

The connectors are tested against **simulated servers** that follow each service's documented API (`test/services.test.js`): cursors, one item per thread or per day, rate limits, bad tokens, tombstones, privacy. They have **not** been run against the real GitHub, Slack, Discord or Google, which needs your own accounts. Expect to meet a difference or two the first time (a scope name, a field a real server sends differently); the error shown on the source card says what the service answered.
