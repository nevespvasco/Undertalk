# ADR 0025 — A person's web results are read as profiles, posts and namesakes

- Status: accepted
- Spec: `specs/web-research/spec.md` ("People, not namesakes")
- Extends: ADR 0023

## Context

"Search the web" returned a list of links that mention the name. For "Ana Silva" that is mostly other people. The
brief could not say which links are her profiles, which are posts, or why one link was more credible than another.
Fetching each result, or sending a second search per person, would spend the budget of five requests and send more
than the composer shows.

## Decision

Still **one search per person**, on the click, words visible first. The suggestion adds a lean towards public
profiles — `(company OR site:linkedin.com/in OR site:github.com OR site:x.com OR site:twitter.com OR site:bsky.app)` —
so a profile can come back even when the page never writes the mail domain. A name that would pass 200 characters
keeps name and company and drops the lean.

What came back is judged **on this machine**, from the title, the excerpt and the link. No extra request, nothing
stored, no fingerprint of anyone.

- **One page, one row.** Tracking parameters are dropped. `www`, a country host (`pt.linkedin.com`) and `twitter.com`
  fold into one canonical profile.
- **A profile is theirs only with corroboration.** The company (the mail domain, or its first label as its own word)
  is on the page, or the profile address is exactly the name (`ana-silva`, `anasilva`). The social site's own host
  does not count: every X profile lives on x.com. Neither signal: the link stays an ordinary result, namesake included.
- **Very likely** when the address matches and (the company is there or the name is in the title), or the company is
  there and the name is in the title, or another search returned the same profile. **Possibly** when only one of the
  two corroborations holds. The brief shows the level and the signals.
- **A post is a post.** Theirs on the same corroboration. Age is shown only when the provider sent a date (Brave
  `page_age`, SearXNG `publishedDate`). DuckDuckGo's html page has no date, so it promises none.
- **A failed search changes nothing else.** An unknown site is a page.

Rejected: a second query per person for "recent posts" (it breaks the five-request budget; recency stays whatever the
provider already dated); opening the profile pages; sending the pages anywhere but the brief's existing facts; any
browser fingerprint, beacon or telemetry. The resemblance to fingerprinting libraries is the method only — many weak
signals, none trusted alone — applied to pages, not to devices.

## Consequences

- Person searches now include site names and the company domain, still only after Search, still logged without the
  words. Wikipedia as a fallback receives that longer question and may answer worse; the brief already says when the
  fallback was used.
- "Very likely" is evidence, not identity. Two people can share a name and a handle; the signals are on the line so a
  wrong one can be seen and the search edited.
- More recent posts than the provider's first page would take more requests. Not taken.
