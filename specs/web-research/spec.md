# Spec: Internet research in the meeting brief

- Status: done (unit + route tests pass; the brief's web section checked in the running app (headless server, browser
  pane) for every state: results, partial failure, all failed, nothing found, provider not set up; light and dark).
  Editable searches and the rebuilt dialog: see "Searches you can see and change" below
- Owner: —
- Related: `docs/access.md`, `docs/adr/0020-web-research.md`, `docs/adr/0022-free-web-search.md`, `docs/adr/0023-editable-web-searches.md`, `docs/adr/0025-people-social-web.md`, `docs/adr/0027-confirmed-web-profiles.md`, `docs/adr/0026-meetup-event-page.md`, `src/brain/brief.js`, `src/search/live.js`

## Goal

Before a meeting, the brief can look beyond what is on the machine: "Search the web" (first called "Research on the
internet") searches the public web for the meeting and each person coming, and shows what it finds next to what Undertalk already knows —
so a meeting like "Pombal AI Talks #1" with strangers in it is no longer an empty page.

## Done when

- [x] A "Research on the internet" button in the brief (next to "Look in my mail now") asks the configured web-search
  provider for the meeting title and each attendee's name (at most 4 people), never by itself: nothing leaves the
  machine until the button is clicked, and the button's hint says exactly what is sent and to whom
- [x] Three providers, chosen in Settings → AI ("Internet research"): **DuckDuckGo** (no key, default), **Brave
  Search** (the person's own API key, kept as a secret), and **my AI server** (only when the configured provider can
  search the web: OpenRouter, xAI, OpenAI API — otherwise it says so and cannot be picked)
- [x] Results are shown as their own section, each line opening the page it came from (`http(s)` links only) and
  marked as found on the web; the Brave provider asked for the last month (`freshness=pm`, since dropped: see below); DuckDuckGo has no date
  filter, so no recency is promised there
- [x] Web findings join the brief's facts (ref kind `web`, pointing at the page), so "Write it as a short note" can
  cite them like any other fact; the citation opens the page, not a note
- [x] Duplicates (same link) collapse; a provider error (no key, unreachable, rate-limited) is shown as a message,
  never as an exception; results are never stored, never indexed, never turned into items
- [x] A search that never got an answer is never shown as "nothing found" or "found by": when every question failed the
  section is one warning with the reason said once, **Try again** and **Search settings** (straight to the Internet research
  panel); when some failed, what came back is shown with a warning naming who could not be searched (`test/web-results.test.js`)
- [x] Results are grouped under who they are about ("About this meeting", then each person), each a row with the page's
  title, its site and a two-line snippet; the button shows "Searching the web…" while the dialog stays open
- [x] The access log records that a question went out (`web.search`, provider and how many results), never the words
- [x] Two more providers that need no key: **SearXNG** run by the person (address in Settings, default
  `http://localhost:8080`, asked for JSON; a 403 says to turn JSON on in its `settings.yml`, an unreachable address says
  so) and **Wikipedia** (official REST search, a User-Agent naming the app; pt.wikipedia first in Portuguese, then English)
- [x] **Wikipedia when the chosen service does not answer** (on by default, a switch in Settings): each question that
  failed is asked of Wikipedia; the brief shows a note ("DuckDuckGo did not answer, so Wikipedia was asked instead", the
  reason once, Try again) instead of "could not search", and credits who answered ("Searched with DuckDuckGo and
  Wikipedia"); the button's hint says Wikipedia may be asked; the fallback question is logged (`test/web-research.test.js`,
  `test/web-results.test.js`)
- [x] en + pt strings

### Searches you can see and change (the "AI talks" results)

The bare title "Pombal AI Talks #1" brought back any "AI talks" (US–China talks, COP31, NVIDIA GTC), and Brave's
past-month filter made it news-only.

- [x] **Search the web** opens a composer first: one row per search (tick, who it is about, the words in a field),
  "Add a search", and **Search**; nothing is sent before Search is pressed. At most 5 searches at once
  (`test/web-results.test.js`)
- [x] The suggestions are worked out locally and come with every brief (`webSuggest`): the title without its numbering
  (`#1`, `Ep. 3`, `(2/4)`, "Invitation:", emoji) as a quoted phrase, plus the place from the event's location when it is a
  place (not a link or a call service, not already in the title) and the year; each person as their quoted name plus
  their company's mail domain (never a free-mail domain) and a lean towards public profiles (see "People, not namesakes"); a person known only by an email address is listed unticked with
  why; you are never suggested (`test/web-research.test.js`)
- [x] `POST /api/brief { web: true, queries }` sends exactly the ticked searches, trimmed and capped (200 characters, 5)
- [x] A result whose title, snippet and link do not contain every quoted word (accents and case aside) is left out
  behind a count per search ("2 results that do not mention “Pombal AI Talks” were left out · Show"); a search with
  nothing quoted is not filtered
- [x] Results are grouped by search, each group showing the exact words sent; the card updates in place (no dialog
  reopening); "Edit searches" goes back to the composer with your words kept
- [x] "Clear" drops an answer that was not what you wanted (nothing is stored, so nothing else to undo): the panel goes back to its
  search button, your searches stay for the next try and kept profiles stay kept. Not on the brief, whose short note already
  holds what was found (`ui/web-panel.js`, `test/ui-browser.test.js`)
- [x] Brave: no date filter; Brave and SearXNG titles and snippets lose their markup (`<strong>`)
- [x] The brief dialog rebuilt: a line with date, time, place and how many people; one action bar (Short note, Check
  mail now, Search the web) with the explanations as tooltips; cards only when they have something (Project, Who is
  coming, Open promises, Decided so far, Mail with them, Related notes — not the note of this very meeting); the short
  note appears only once asked for; one footer line

### People, not namesakes

One search per person still. The suggestion leans towards public profiles (LinkedIn, GitHub, X, Bluesky) without a
second request. What comes back is read locally: the same profile is one row (tracking parameters, `www` and old
`twitter.com` links collapse), and it is called theirs only with corroboration.

- [x] A person with a real name is suggested as their quoted name, their company domain when it is not free mail, and
  `site:` alternatives for LinkedIn, GitHub, X and Bluesky. A name that would pass 200 characters keeps name and
  company and drops the lean. An email alone stays unticked and unleaned (`test/web-research.test.js`)
- [x] Likely profiles are listed first. **Very likely the same person**: the profile address is exactly their name and
  (the company is on the page or the name is in the title), or the company is on the page and the name is in the title,
  or the same profile came back from another search. **Possibly the same person**: only the company, or only the
  address. The line says which. A LinkedIn page with the same name and neither signal stays an ordinary link
- [x] A post is marked as a post, and as theirs on the same corroboration. When the provider sent a date (Brave
  `page_age`, SearXNG `publishedDate`) the line says how long ago. No date, no age. An unknown site is a page
- [x] The same canonical profile found by two searches is one row, under the person, and that repetition is one of the
  signals. A search that fails does not drop what another search returned
- [x] The short note's facts include the "very likely" / "possibly" sentence, so a citation can say it. Nothing is stored
- [x] en + pt strings

### Meetup event page

Public meetups often have no calendar attendees. The real event page has the hosts; directory pages do not.

- [x] The brief receives the calendar `url` and a short `description` (capped); a Meetup `/…/events/<id>` link there
  is normalised (tracking stripped) and shown in the composer (`test/web-research.test.js`)
- [x] Meeting suggestions use the title (+ place/year); Meetup pages that are not `/…/events/<id>` (find, topics,
  other groups) are dropped, not listed as left out. The event URL comes from the invite (url or description), a
  search hit, the note's calendar `eventUid`, or — when search already hit Meetup noise — one GET of the group page
  guessed from the title slug
- [x] On the same Search click, at most one GET of that Meetup event page (plus at most one group-page GET for slug
  discovery). Hosts from the event page fill remaining query slots as person searches; overflow becomes
  `suggestedPeople` for Edit searches. Soft-fail leaves search results only. Logged as `web.fetch` without the path
  (`docs/adr/0026-meetup-event-page.md`)
- [x] en + pt strings

## Out of scope

- Searching the web automatically when a brief opens, or on a schedule
- Opening arbitrary result pages or summarising them; keeping results as items
- Web search in Ask or ⌘K (only the brief)
- Luma / Eventbrite parsers (Meetup event URLs first)

## Constraints

- Privacy / access: names and the meeting title leave the machine only on an explicit click (the "Look in my mail
  now" pattern). The AI-server provider sends them to the configured AI server only. Results are public data and
  carry no grant; when phrased by the AI they go only where the brief's other facts may go. One Meetup event page
  may be fetched on that same click when its URL is already on the invite or already in the search results
- Platforms: plain `fetch` (Node ≥ 24), no new dependency
- Performance / size: at most 5 questions per research (1 title + 4 people), one HTTP request each, sent together
  (plus up to two Wikipedia requests for a question that falls back, plus at most one Meetup event page GET)

## Plan

1. `src/search/web.js`: `WebResearch` with one method per provider; `available()` for the settings panel and the
   button's hint; `research(event)` building the questions, asking, de-duplicating and logging
2. Settings: `webSearch: { provider, braveApiKey }` (object key, `braveApiKey` a secret); the picker in Settings → AI
3. Brief: `Briefs.build(event, { web: true })` adds `web`; `factsOf` numbers web lines with a `web` ref; the route
   passes `web` through and the narrate request repeats it
4. UI: the button and the results section in `ui/brief.js`; the picker panel in Settings; i18n
5. ADR 0020, `docs/access.md` paragraph, settings index rebuilt

## Test plan

- Automated: `test/web-research.test.js` (failing first): each provider against a fake `fetch` (Brave JSON, DuckDuckGo
  HTML, the AI server's search flags per provider), availability rules, de-duplication, error surfacing, brief
  integration (`{ web: true }` adds the section; facts cite pages), the access log line, and the HTTP route
  (`GET /api/web-search`, `POST /api/brief { web: true }`, secret masking) against a stubbed Brave
- Manual (UI): a calendar event with strangers → brief → "Research on the internet" → linked results below the local
  facts; Settings → AI → pick Brave without a key → the button explains what is missing
