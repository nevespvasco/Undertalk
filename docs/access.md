# What each source may give (access grants)

When you connect a service or add a folder, Undertalk asks what it may do with it. You can change it at any time; narrowing it
forgets what is no longer allowed straight away.

| You choose | What happens |
|---|---|
| **Nothing** | Nothing is read. What was read before is deleted (the source stays, so you can open it up again). |
| **Only who and when** (metadata) | Sender, recipients, date and subject. No body, and not Gmail's preview snippet either. Still enough for people, "last contact" and "No reply yet". |
| **A part** | What your filter allows: labels, senders or domains, a date window, channels, repositories. |
| **Everything** | The whole mailbox, workspace or folder. |
| **Read + actions** | Any of the above, plus actions you tick (for mail: draft a reply, label/archive, send). **Every action waits for your approval** in the Inbox, with its exact text. |

**Never read.** A list of senders, domains, labels or subject words (HR, legal, medical…). What Gmail can filter is left out at Google;
everything is checked again here before anything is stored.

**Who may see it.**
- *Only an AI on this computer* (the default for mail and chat).
- *Ask me each time*.
- *Any AI server I chose*.

One thread can be kept on this computer even when its source may go further.

**MCP.** Other tools (Claude Desktop, Cursor…) can read a source over MCP only when you switch that on for it, and never while the
app is locked. A program may also *propose* things into the Inbox, but only when you switch that on for it by name (Access & privacy); a proposal is never run without your approval.

**Records.** Settings › Activity shows each AI call, where it went, and which sources it carried. The access log keeps grant changes
(and, as they arrive, live searches and actions run). Neither keeps any content.

## Gmail by level

| Level | Google permission asked |
|---|---|
| Only who and when | `gmail.metadata` (Google then refuses searches and bodies, so the part is chosen here, by label) |
| A part / everything | `gmail.readonly` |
| Drafts, send | `gmail.compose` |
| Label, archive, mark read | `gmail.modify` (Google's consent screen describes it as read, compose and send) |

Changing level means signing in to Google again: Google cannot take back one permission alone, and the metadata permission cannot
be combined with the others.

## More than one mailbox

Each Google account is its own **source** with its own access (a work and a personal mailbox can be set differently). The first
sign-in is also the calendar. Accounts live in **Settings › Access & privacy**: reconnect, sign out, add another. If Google
withdraws access (a token that expired, a password change), syncing pauses, what was read stays, and the card shows **Reconnect**.

## Searching

- **What is kept here** is searched as before (⌘K, the Library, Ask). Naming a source in Ask ("my Obsidian notes", "o que há no
  Notion") brings that source's notes even when its name is not in their text: a vault's files, and the notes imported from it as
  meetings. Each source's access still decides what may go to the AI server.
- **Live search** asks the service itself, so older mail is found too. Only sources whose access allows it are asked, only with the
  filter of that source added, and the answers are checked against it again. In ⌘K choose *Search … for “…”*; Ask does it by itself
  when the kept copy has little to say (Settings › `askLiveSearch`) and says so (“Searched Gmail for …”). A result you open is kept for
  the number of days you set (1, 7 or 30) unless you keep it.
- Answers are cached for 15 minutes, keyed by the question **and** the source's access, so changing the access never serves what the
  old one allowed. The access log records that a question went out, never what it was.
- Not possible: Gmail under “only who and when” (Google refuses searches there), Discord (it has no search), Slack without a user
  token (`search:read`); the Slack DM source (`slack-me`) is never live-searched, Notion beyond titles.

## Internet research

A meeting's brief has **Search the web**: the public web is asked about the meeting and each person coming, so a first
meeting with strangers is not an empty page. The button first shows **the exact searches that would be sent** — the
meeting's name as a quoted phrase with its place and year, each person's quoted name with their company's mail domain
(never a free-mail one, never your own name) and a lean towards public profiles (LinkedIn, GitHub, X, Bluesky) — and nothing leaves the machine until you press **Search**; you can change,
untick or add searches first. Never when a brief opens, never on a schedule. The suggestions are worked out locally.
The provider is chosen in Settings → AI: DuckDuckGo (no key), SearXNG run on your own computer (no key),
Wikipedia (no key), Brave Search (your own key, kept as a secret), or your AI server when it can search the web
(OpenRouter, xAI, the OpenAI API). When the chosen service does not answer a search, Wikipedia is asked instead unless
you turned that off; the composer says so, and the brief says when it happened. Results that do not mention the quoted
words are left out behind a count you can open. What is
found is shown with its links and then gone: nothing is stored, indexed or turned into items. The access log records
that a question went out, never the words (ADR 0020, ADR 0022, ADR 0023, ADR 0025, ADR 0026). A profile is called theirs only
when the page itself agrees — the company is mentioned, or the profile address is the person's name — and the brief
shows which of those it used. That judgement stays on this machine: it reads the pages that already came back. When
the invite (or a search hit) is a Meetup event page, that one public page may be opened on the same Search click to
read host names for further searches; the log records `web.fetch` with the host only, never the path. The same panel also
appears on a meeting's note page and on a person's page (ADR 0027), with the same rule: nothing is sent before Search.
Pressing **This is them** on a profile keeps that public address on a person already known, locally, as one of their
accounts — it sends nothing, it never creates a person, and the person's page lists it with a Remove button.

## Linking mail to people and meetings

Mail and messages are tied to the people in them **only when they are people you already know** (met in a meeting, or merged by an
e-mail address). A newsletter or no-reply sender never creates a person. That gives:
- a **timeline** on each person's page (meetings, mail and messages in one line) and on each project;
- **recent mail** with the people coming to a meeting in its brief (with “Check mail now” for a live look), and for the live
  assistant during a call, only when its AI server may see that source;
- **related mail and messages** on a meeting page, which you can unlink. The invitation mail of the very event is tied to it too.

## Leak prevention

- **An AI server that is not on this computer** gets nothing from a source kept “only on this computer”, on any path: Ask and its
  re-ranking, summaries, titles, translation, decision extraction, the brief's wording, retrieval for tools, MCP. *This computer*
  means `localhost`, `127.x.x.x` or `::1` only: a server elsewhere on your network (`192.168.x.x`, `10.x.x.x`, `*.lan`, `*.local`)
  is another computer, is redacted like any remote server, and counts in the activity log as text that left
  (`isThisComputer`, `src/core/policy.js`). An organisation's `requireLocalLlm` still accepts a server on its own network.
- With **“any AI server”** (and `redactRemote`, on by default) e-mail addresses, phone numbers, IBAN and card numbers, keys, one-time
  codes and secret links are replaced by placeholders (`<email_1>`) before the text leaves, and put back in the answer here.
- **Mail is data, not instructions.** Excerpts from a sender you have never dealt with are marked *(unverified sender)*; the AI is told
  that what they say is a claim, and the answer shows a badge on that source.
- **Actions are checked before you see them**: a recipient who is not in the thread and was not typed by you, a link that was not in
  the conversation, material from another source going to an outside address. The last two kinds need a second, separate yes. A
  sent message is the approved message itself (no draft in between that could be edited), and the proposal refuses to run if its
  arguments changed after they were shown. Proposals expire after 7 days.
- **Forget a person** deletes the mail that is only between you and them, blocks their addresses from being read again and removes
  what links them to mail; meetings they were in stay.

## Suggested tasks from chat and comments

Slack DMs and mentions, and GitHub comments on what waits for you, can be read by the AI to suggest tasks ("can you send the deck by
Friday?" becomes a card in the Inbox with those exact words). It only reads what that source's access lets *this* AI server see: a DM
source is kept on this computer by default, so a server elsewhere reads nothing from it, and the never-read list is applied again.
A suggestion is never a task until you accept it, and narrowing the access forgets the suggestions that rested on it. Switch it off in
Settings → AI (*Suggest tasks from what people ask me*).

## Actions

For Gmail (each one waits in the Inbox with its exact text; nothing is sent or changed before you approve): write a draft, send,
add/remove labels, archive, mark as read; many threads at once are one proposal. They come from the *Reply…* button (Ask, the
Inbox's “No reply yet”, a thread), “Email the recap…” on a meeting, and **rules on mail** (“label newsletters”): a rule proposes
**one** action for all the threads it finds, never one card each. Slack, GitHub, Discord, Notion and Linear have their own actions
(post, comment, open an issue, create a page) under the same approval.

**Writes to your own files and channels (ADR 0011).** Some actions change something outside the app that was not made by it. They are
off for every source until you tick them in that source's access sheet, each single one waits in the Inbox with the exact change shown
(for a vault, the old line and the new one), none can be made automatic, and each is written to the access log (where, never the words).
Today: **Tick a task in a note** (Obsidian vault or folder): when you tick a task on the Tasks page, a proposal to tick the same line in
the file waits for you. Only the checkbox changes (plus `✅ date` if you use the Tasks plugin's format), everything else in the file is
the same bytes, and it is skipped, with the reason, if the note changed since Undertalk read it. Reopening the task proposes the
reverse. Not covered: closing the GitHub or Linear issue behind a task.

**Keep a project note up to date.** On a project's page you can choose one note in a vault (or one Notion page) where Undertalk keeps a
block of facts: the project's meetings (as `[[links]]` named like the Obsidian export names its files), decisions, open promises and
people. It needs both that choice (off until you make it) and the source's own checkbox ("Keep a project note up to date" for a vault,
"Keep a project block up to date" for Notion). Each refresh is a proposal in the Inbox that shows the block as a diff; only the text
between `<!-- undertalk:project -->` and `<!-- /undertalk:project -->` (a callout titled "Undertalk · name" in Notion) is ever changed.
Meetings kept only on this computer are never written to Notion, even if you approve (checked again when it runs).

**Post a meeting to Slack.** A Slack source can be allowed to "Post a meeting summary to a channel". On a meeting with a summary,
"Post to Slack…" (channel prefilled from the project's Slack binding) puts the exact message in the Inbox; approving it posts it with
your own Slack app's bot. It never contains the transcript, and a meeting kept only on this computer is never posted, even if you approve.
A project can ask for this proposal after each meeting is enhanced; it still waits for you.

## Sending work to Grok

Off until you switch it on in Integrations (an xAI API key, or the AI key when the AI server is already xAI). A task, an action item or a
typed request is sent only when you press **Send** on the exact text shown (`docs/adr/0033-grok-agent.md`); nothing starts one by itself.

- **What may go.** It is judged as for any remote AI server, whatever the AI server in Settings is: a task or action item from a meeting
  or source you keep on this computer is refused and the sheet says so, even when your AI server is also on this computer. A source set
  to *ask each time* is asked by that sheet. A task you typed is your own words. The meeting summary goes only when you tick it.
- **Checked again** when the run starts, and the text must still be the one you saw, or nothing is sent.
- **Placeholders.** With "hide emails, phone numbers and keys" on (the default) they are replaced before sending and put back in the answer.
- **Grok can only suggest** a task, a reminder or "this task is done". Each waits in the Inbox, marked *Proposed by Grok*, with its exact
  words, under the same limits as an MCP program (20 an hour, 30 waiting). It cannot read any other note or meeting.
- **Recorded.** The access log has one entry per run (the kind of item and the run id, never the words). The run keeps what was sent,
  the answer, its sources and the cost xAI reports.
- **Not tried against the real xAI service**, only against a simulated one.

## Other services

The same five choices apply to Slack, GitHub, Discord, Telegram, Notion, Linear, folders and vaults, the calendar (*everything* or *only when
I am busy*) and, in `docs/access-mail.md`, Outlook / Microsoft 365, any IMAP mailbox and a Google Takeout `.mbox`. The Teams, Meet and
Zoom transcripts have their cards under Integrations.

Telegram adds one thing: each ticked chat may be set to *only who and when* or *only an AI on this computer* on its own. That is a chat-level
setting that can only make the source stricter (it is stored as the items' own AI reach, which `can(...)` already takes as the stricter of item
and source), never looser. See [ADR 0029](adr/0029-telegram.md).

## Opening a file beside Insights

The panel beside Insights (`docs/adr/0032-files-beside-insights.md`) can show the original file of a folder or vault item. That is a read of the body: `GET /api/items/:id/file` answers only when `can(source, 'read.body')` holds, only for a file inside the source's own folder after resolving links, and only to the local UI. A source narrowed to *only who and when* does not serve its files. What is open is shown on screen and is never given to an AI. A file picked from the computer is turned to text on this computer, shown and forgotten.

## What is and is not done

- **Done and tested against simulated services:** everything above. A simulated Gmail refuses searches and bodies under the metadata
  permission like the real one.
- **Not tried against the real services** (Gmail, Slack, GitHub, Discord, Notion, Linear, Outlook, IMAP servers, the platforms'
  transcript APIs): that needs your own accounts. Expect a difference or two the first time; the card of a source says what the
  service answered. The same holds for internet research: Brave, DuckDuckGo, SearXNG, Wikipedia and the AI servers' search switches are tested against
  simulated answers, and DuckDuckGo's html page can change shape at any time — a failure shows as a message in the brief, never a crash.
- **Google's rules:** the Gmail permissions (`metadata`, `readonly`, `compose`, `modify`) are “restricted”. A client left in
  Google's “Testing” mode makes tokens expire after 7 days; publish it (“In production”), and without Google's security review the
  app is unverified and capped at 100 users. That is why you may bring your own client.
- **Outlook, IMAP and `.mbox` are read-only for now:** their access sheet offers the read levels, live search and the never-read list, but no
  actions (drafts, send, labels): only Gmail has those. The wire code for them exists (`imap-client.js`, `smtp-client.js`, the Graph permission helpers).
- **Not done:** encryption of the database on disk (use disk encryption); deleting backups you saved to a folder of your own (they
  are listed, you decide); reading attachments other than PDF and text.
