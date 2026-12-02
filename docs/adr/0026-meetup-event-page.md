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

On the same **Search** click, at most **one** GET of a Meetup **event** URL (`/…/events/<id>`):

1. Prefer a link already on the calendar event (`url`, then `description`, then `location`), tracking parameters
   stripped.
2. Otherwise, take the first such URL among the search results that came back.
3. Parse host names lightly (`__NEXT_DATA__` `eventHosts`, then JSON-LD `Person` organizer/performer). Soft-fail:
   search results still show.
4. Spend remaining query slots (of five) on those names as person searches (ADR 0025 scoring). Names with no slot
   become `suggestedPeople` for Edit searches.
5. Meetup `/find/…` directory hits are hidden even when the title words appear in the snippet.
6. Meeting suggestions lean with `site:meetup.com` when no event page is already known.

The access log records `web.fetch` with the host only (`meetup.com: ok|failed`), never the URL path or names.

Rejected: fetching every result; summarising the page; storing hosts; auto-fetch when the brief opens; other event
sites in this change (same hook can grow later).

## Consequences

- Calendar `url` and a short `description` now reach `POST /api/brief` so a Meetup link on the invite is usable.
- One extra HTTP request on Search when an event page is known or found; Wikipedia fallback is unchanged.
- Meetup HTML shape can change; a failed parse leaves the brief with search results only.
