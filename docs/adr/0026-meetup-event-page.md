# ADR 0026 — One Meetup event page may be opened on Search

- Status: accepted
- Spec: `specs/web-research/spec.md` ("Meetup event page")
- Extends: ADR 0023, ADR 0025

## Context

"Search the web" for a public meetup often returned a Meetup **directory** (`meetup.com/find/…`) instead of the
event. Speakers and hosts live on the event page, and Meetup-synced calendar invites usually list no attendees, so
the person searches never ran. Opening every search result would break the five-request budget and the "shown, never
fetched" rule from ADR 0020.

## Decision

On the same **Search** click:

1. Prefer a Meetup **event** URL already on the calendar (`url`, then `description`, then `location`), tracking
   parameters stripped — including via the note's `eventUid` when Linked has no Meetup link yet.
2. Otherwise, take the first `/…/events/<id>` URL among the search results (shown or left out).
3. Else, when search already returned Meetup **noise** (find, topics, other non-event pages — which are dropped, not
   shown as "left out"), **one** GET of `meetup.com/<slug>/` where `<slug>` is the cleaned title as a hyphenated
   slug (needs two words). Read an `/events/<id>` link from that HTML. Soft-fail if the group is missing or has no
   matching event. Do not open random group homes from the search hits.
4. At most **one** GET of that Meetup **event** URL. Parse host names lightly (`__NEXT_DATA__` `eventHosts`, then
   JSON-LD `Person` organizer/performer). Soft-fail: search results still show.
5. Spend remaining query slots (of five) on those names as person searches (ADR 0025 scoring). Names with no slot
   become `suggestedPeople` for Edit searches.
6. Meeting suggestions use the title (+ place/year). A Meetup lean in the query only returned directories we drop.

The access log records `web.fetch` with the host only (`meetup.com: ok|failed`), never the URL path or names.

Rejected: fetching every result; summarising the page; storing hosts; auto-fetch when the brief opens; other event
sites in this change (same hook can grow later).

## Consequences

- Calendar `url` and a short `description` now reach `POST /api/brief` so a Meetup link on the invite is usable.
- Up to two Meetup GETs on Search when Brave only returns directories (group slug, then event); Wikipedia fallback is
  unchanged.
- Meetup HTML shape can change; a failed parse leaves the brief with search results only.
