# ADR 0011 — Writes outside the app: off by default, one approval per write, shown before it happens

- Status: accepted (2026-12-01)
- Issues: #97 (tick a task at its source), #103 (keep a project note up to date), #110 (post a meeting's summary to Slack); parts of #71, #72, #74

## Context

Until now Undertalk read from the outside and wrote only to services the person had pointed it at for one named job (a Linear issue,
a webhook, a new Obsidian note, a Gmail draft). Three planned features change files or messages that were never Undertalk's:
the checkbox on a line of a note in a vault (#97), a marked block in a project note in Obsidian or Notion (#103), and a meeting
summary posted to a Slack channel others read (#110). The folder connector promised "nothing is written to your files". These are
not meeting notes the person asked to export; they alter things other people, other tools and the person's own notes depend on, and
a mistake (a private line in a channel, an edited sentence) cannot be taken back by deleting a row here.

The decisions below were made for the owner (the issues asked for "a human decision on defaults"); each is easy to loosen later by
a new ADR, and hard to tighten after people rely on it.

## Decision

Every write outside the app follows the same seven rules. The code that enforces them is shared (`src/brain/actions.js`,
`src/brain/writes.js`, `src/access/grants.js`); a feature only adds a handler.

1. **Off by default, switched on per source.** A write kind (`vault.checkTask`, later `vault.projectNote`, `notion.projectNote`,
   `slack.postMeeting`) is allowed only when the grant of the source it would touch lists it in `actions`
   (`can(source, 'action.<kind>')`, ADR 0002). A new, an existing and an imported source all start with none. Connecting a service
   or reading a folder never turns a write on; the access sheet has one checkbox per kind, under "Read + actions".
2. **Never automatic.** Each single write is a proposal in the Inbox that waits for a yes. There is no "always for this vault" and
   no standing rule that approves for the person: `grantColumns` refuses to put a write kind in `autoActions`
   (`WRITE_KINDS` in `src/brain/writes.js`). A rule or an AI may at most *propose*; proposals still expire after 7 days.
   *Rejected:* "always for this vault" (one wrong approval, silently repeated); revisit with a per-source switch and a daily cap
   if people ask for it.
3. **The exact change is shown before approval.** A handler's `build()` computes the new content and puts the readable change
   in `args.preview` (a "-/+" line for the vault; the exact message or block for the others). The Inbox shows that text, and the
   proposal refuses to run if its arguments changed after they were shown (`args_hash`, ADR 0002).
4. **Checked twice: when proposed and when run.** `can(...)` is asked when the proposal is made and again on approval, so
   narrowing a grant stops a proposal that is waiting. What leaves the machine is also checked against the sensitivity of what
   it was made from (`mayShare` / `can(source, 'export')` or the generic guards of `src/access/guards.js`): content from a source kept
   on this computer is never written to a destination that is not this computer (a Slack channel, Notion), even when the person
   approves, unless a later ADR adds a second, separate yes for it. Meeting content is never sent to a non-local destination by default.
5. **Safe to retry; undoable where it can be.** A write names the state it wants, not the step: ticking a box already ticked, or
   posting the same block twice, changes nothing and says so. A write that changes the person's own file is applied only if the
   file is still the one that was read (content hash) *and* the line is still the line that was shown (line hash); otherwise
   nothing is written and the proposal says why. A handler may give `reverse(args, result)`; `Actions.undo(id)` then proposes the
   opposite edit (itself a proposal that waits for approval). A message in a channel cannot be unsent here, and the proposal says so.
6. **Written carefully.** Files are replaced atomically (temporary file beside it, flush, rename; permissions kept); only the bytes
   of the one edit change (line endings, a byte-order mark and every other line stay); a file that is not UTF-8, is a link, or is
   outside the vault folder is refused.
7. **Recorded.** Each run adds an entry to the access log (`op: action.run`, source id, the kind and where: a line number, a
   channel, a note — never the words that were written). The log's retention and "no content" rule from ADR 0002 are unchanged.

## Applied so far

- `vault.checkTask` (#97, `specs/task-write-back/`): the checkbox of one line.
- `vault.projectNote` and `notion.projectNote` (#103, `specs/project-note/`): one marked block of a project note, or one callout on a
  Notion page. Per project there is also a target (`project_notes`, no row = off) on top of the source's grant. A standing "keep it
  updated" rule was **rejected**: each refresh is its own proposal. For Notion, meetings from a source kept on this computer are left
  out and re-checked at run time.
- `slack.postMeeting` (#110, `specs/slack-post-meeting/`): a meeting's summary, accepted decisions and accepted promises to a channel.
  The destination is not this computer, so rule 4 is strict: a meeting from a source kept on this computer is refused at proposal
  and at run, and nothing but what the person sees on the meeting (never the transcript) is in the text. "Auto-propose after
  enhancing" is allowed for a project because it only makes a proposal.

## Consequences

- A person who never touches the access sheet gets exactly the behaviour of today. A tick in Tasks stays "done here".
- Each write feature is one handler plus a checkbox; reviewers read the handler's `build()` (what is shown) and `run()` (what is
  done, and what it re-checks).
- Approving many small writes is slow by design. If that becomes the complaint, the answer is a per-source batch ("tick these 5
  tasks" as one proposal, like Gmail's many threads), not automatic runs.
- The README no longer says "nothing is written to your vault" without a qualification: only the lines named above, only after
  approval, only when switched on.
- Not covered: writing to GitHub or Linear to close the issue behind a task (#97 "later"); it will be a new handler under the same rules.
