# ADR 0023 — The brief shows its web searches before sending them, and sends sharper ones

- Status: accepted
- Spec: `specs/web-research/spec.md` ("Searches you can see and change")
- Extends: ADR 0020, ADR 0022

## Context

"Research on the internet" sent the bare meeting title and each bare name. For "Pombal AI Talks #1" every engine
answered with any "AI talks" (US–China talks, COP31, NVIDIA GTC); Brave's past-month filter made it news-only. The
person could neither see nor change what went out, and nothing checked whether a result was about the meeting at all.

## Decision

- **Shown before sent.** "Search the web" opens a composer listing the exact searches; the person can change, untick
  or add them, and only **Search** sends anything. The words sent are shown again above each group of results.
- **Sharper suggestions, worked out locally** (`suggestQueries` in `src/search/web.js`): the title without its
  numbering as a quoted phrase, plus the place from the calendar event's location and the year; each person as their
  quoted name plus their company's mail domain. This sends two things the old button did not: **the event's place**
  and **the attendee's mail domain**. Both are visible in the composer before sending; free-mail domains are never
  added (they say nothing about a person), you are never searched for, and a person known only by an address is left
  unticked.
- **Off-topic results left out, not deleted.** A result missing any quoted word is put behind a count the person can
  open. Plain, unquoted searches are taken as typed.
- **Brave without a date filter.** The page about an event is usually older than a month.

Rejected: asking the AI to write the searches (a model call before every search, and the person still could not see
why a result appeared); filtering without showing the hidden ones (a wrong filter would silently empty the card).

## Consequences

- What leaves the machine is now whatever the composer shows, which may include the event's place, the year and a
  company domain. The access log still records only that a search went out, never the words.
- Quoted searches are stricter: a small event may get "Nothing about this on the public web" where it used to get noise.
  The person can loosen the words in the composer.
- `POST /api/brief` accepts `location` and `queries`, and returns `webSuggest` with every brief.
