# ADR 0022 — Free web search with no key: your own SearXNG, and Wikipedia when the chosen service does not answer

- Status: accepted
- Spec: `specs/web-research/spec.md`
- Extends: ADR 0020

## Context

ADR 0020 made DuckDuckGo the no-key default for the brief's "Research on the internet". In practice DuckDuckGo's
html page answers automated questions with HTTP 202 (a bot check) often enough that the section is mostly a warning.
The other two providers need something the person may not have: a Brave Search key, or an AI server that can search.
Every public search engine (Google, Bing, Startpage, Mojeek, Qwant, Brave's site) blocks scripted questions the same
way, so swapping DuckDuckGo for another one only changes who refuses.

## Decision

- **SearXNG** (`webSearch.provider = 'searxng'`, `webSearch.searxngUrl`, default `http://localhost:8080`): an
  open-source metasearch engine the person runs themself. It is asked `GET <url>/search?q=…&format=json`, needs no
  key, and spreads questions over several engines, so it is refused far less. Its JSON format is off by default; a
  403 is reported as exactly that, with the `settings.yml` change to make. Any `http(s)` address is accepted, and the
  button's hint names it, because that address is where the names go.
- **Wikipedia** (`'wikipedia'`): its official REST search (`/w/rest.php/v1/search/page`), no key, with a User-Agent
  that names the app as Wikimedia asks. In Portuguese it asks pt.wikipedia first and English when that found nothing.
- **Wikipedia as the fallback** (`webSearch.wikipediaFallback`, on by default): a question the chosen service did not
  answer (an error, a refusal, unreachable) is asked of Wikipedia. The chosen service's failure is still shown, as a
  note rather than "could not search", and the credit line names who actually answered. The button's hint says
  Wikipedia is asked when the service does not answer, so the click still says where names may go.
- The access log records the fallback question like any other (`wikipedia: n results (fallback)`), never the words.

## Consequences

- With the defaults, a click that DuckDuckGo refuses still shows something for well-known people, companies and
  events. For everyone else Wikipedia finds nothing, and the brief says "nothing turned up" from Wikipedia.
- A name can now reach Wikimedia when the chosen service fails. That happens only on the click, the hint says so, and
  the fallback can be turned off in Settings → AI → Internet research.
- SearXNG is only as good as the engines it asks and its own limiter; a public instance usually has JSON off or a
  strict limiter, so the setting is framed as "on my computer".
- Neither SearXNG nor Wikipedia has been tried against the real service from this codebase's tests: they run against
  simulated answers, like the other providers (`docs/access.md`).

## Rejected alternatives

- **Scraping another engine's page (Bing, Startpage, Mojeek, Google).** Same bot checks as DuckDuckGo and against
  their terms; it would fail the same way.
- **DuckDuckGo's Instant Answer API (`api.duckduckgo.com`).** Official and keyless, but it returns short abstracts
  (mostly from Wikipedia) and no web results; asking Wikipedia directly gives more for the same privacy cost.
- **Public SearXNG instances by default.** Most turn JSON off or rate-limit hard, and sending names to a stranger's
  server by default is worse than to Wikimedia.
- **Spacing DuckDuckGo's questions out and retrying.** Makes the click slower and still gets refused; left as is.
