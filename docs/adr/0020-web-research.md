# ADR 0020 — Internet research in the meeting brief, only on a click

- Status: accepted (extended by ADR 0022: SearXNG, Wikipedia and the Wikipedia fallback)
- Spec: `specs/web-research/spec.md`

## Context

The brief before a meeting (`src/brain/brief.js`) is built only from what is on the machine: people you have met,
promises, decisions, related notes, mail. For a first meeting with strangers ("Pombal AI Talks #1") it is an empty
page, exactly when a brief helps most. Searching the public web for the meeting and its people would fill it — but a
name or a meeting title leaving the machine is a privacy decision (`docs/access.md`, ADR 0002), and the app has no
outbound web-search capability at all today.

## Decision

- **A button, never a default.** "Research on the internet" sits in the brief next to "Look in my mail now". Only
  that click sends anything: the meeting's title and each attendee's name (at most four). Nothing is searched when a
  brief opens, on a schedule, or from Ask.
- **One provider, chosen in Settings → AI** (`webSearch.provider`): DuckDuckGo (no key, default; its html endpoint,
  no date filter), Brave Search (the person's own key, kept as a secret; `freshness=pm` for the past month), or the
  configured AI server when it can search through its chat endpoint (OpenRouter's web plugin, xAI live search, the
  OpenAI API's `web_search_options` — `LLM_SEARCH` in `src/search/web.js`). A provider that cannot run (no key, an AI
  server that cannot search) says so in the button's hint instead of asking.
- **Shown, never kept.** Results live only in the brief's response: not stored, not indexed, never items, gone with
  the modal. Each line opens its page (`http(s)` only); the section says who provided it and that nothing was kept.
- **They are facts like any other.** `factsOf` numbers web lines with a `web` ref (the page), so "Write it as a short
  note" can cite them; the citation opens the page. Being public data they may go to any AI server the brief's own
  facts may reach; the query that produced them already left with the click.
- **Logged, wordless.** The access log records `web.search` (provider, how many results, or that it failed), never
  the words asked — the same rule as live search (`src/search/live.js`).

## Consequences

- A name reaches DuckDuckGo/Brave/the AI server only when the person asks, with the hint saying exactly what goes.
- DuckDuckGo's html page is unofficial and may change shape; the parser failing is a shown error, not a crash, and
  the other two providers are unaffected. The last-month promise holds for Brave only.
- The AI-server provider spends one web-enabled model call per question (up to five): the click implies that cost.
- `LlmClient.stream` grew an `extra` option that merges provider-specific fields into the request body; web search
  is its only caller.

## Rejected alternatives

- **Research automatically when a brief opens.** Sends names to the internet by default — against the grant model
  and AGENTS.md's stop-and-ask rule for content leaving the machine.
- **Keep results as expiring items, like a live-search open.** Public pages have no grant to expire with, and
  keeping them would put the open web into ⌘K and Ask retrieval; showing them in place is enough for a brief.
- **A search-source in the access-grant system.** Grants govern sources of *your* data; a public search engine holds
  none, so a per-source grant would say nothing.
