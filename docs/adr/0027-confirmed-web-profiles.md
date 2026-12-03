# ADR 0027 — One web panel everywhere, and a profile is kept only when you say "This is them"

- Status: accepted
- Spec: `specs/web-research/spec.md` ("One panel everywhere")
- Extends: ADR 0020, ADR 0023, ADR 0025

## Context

The brief's web card grew by accretion: every search was a heading with its raw words, every person's results were one long
list, and the likely profiles (ADR 0025) were ordinary rows with a line of signals under each. With four people it was a wall
of text. It also existed only inside the brief dialog, although the same question — "who is this, what are they doing
publicly?" — comes up on a person's page, on a meeting's note and when looking at the calendar. And a profile you recognise as
theirs was thrown away the moment the dialog closed.

## Decision

- **One panel, three hosts.** `ui/web-results.js` renders (tabs per subject; profiles as chips; posts; pages; the words sent
  folded into "How this was searched") and `ui/web-panel.js` runs it (composer, search, failure states, keeping a profile).
  The brief, a meeting's note page and a person's page mount the same panel; the calendar's event rows open the brief.
- **Two plain routes for the panel.** `POST /api/web/suggest` works the searches out locally and sends nothing;
  `POST /api/web/search` sends exactly the ticked searches, on that click, and logs the same wordless `web.search` line.
  The brief keeps `POST /api/brief { web: true }`, so what was found still feeds "Short note".
- **A profile is kept only on a click.** "This is them" stores the profile as an `account` identity (`linkedin:ana-silva`,
  `github:ana`, `x:ana`, `bsky:ana.bsky.social`) on a person already known. It never creates a person, never moves an account
  that is someone else's (409, naming them), and the person's page lists what is kept, each with Remove
  (`DELETE /api/people/:key/profiles/:account`). Storing is local; nothing is sent.
- **Kept profiles are marked in later answers** (`keptBy`), so "Saved" shows without asking again and a profile that is
  already another person's is said, not offered.

Rejected: keeping "very likely" profiles automatically (the score is a hint, not proof, and a namesake kept silently is hard
to notice); a separate table for web profiles (the identity table already holds platform accounts and merges/undo already
understand it); per-host copies of the panel (three diverging behaviours for one privacy-sensitive flow).

## Consequences

- An `account` identity is a strong identifier: a wrong "This is them" can later attract the wrong merge proposals or match
  the wrong GitHub author in the connector (`src/connectors/identities.js`). The answer is the click itself, the visible list
  with Remove on the person's page, and the 409 on conflict. Merging stays a proposal the person decides.
- The Meetup event page, the quoted-words filter and the wordless log are unchanged; the panel only changes how they show.
- Platform marks are plain text badges (in, GH, X, Bs), drawn from the address; a platform missing from the small table
  degrades to a globe, never to an error.
