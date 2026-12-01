# Spec: Group similar ideas, bring old ideas back

- Status: in progress
- Owner: Vasco
- Related: issue #107 (part of #73), `docs/adr/0015-idea-groups.md`, `docs/adr/0005-ideas.md`, `src/brain/ideas.js`, `src/brain/idea-similarity.js`, `src/brain/day.js`, `test/ideas-groups.test.js`

## Goal

Ten variants of "offline mode" read as one theme with ten mentions, and an old idea comes back, once, when something new (a meeting, a note, project activity) strongly relates to it.

## Done when

- [x] Similar ideas are **suggested** as a group (never grouped on their own): offline by words (content words, English and Portuguese, plurals folded, tf-idf cosine); by embeddings when an embedding server **on this computer** is set; any other server, or a failure, means words.
- [x] A suggestion can be accepted ("Group them": the group shows "N mentions"), dismissed ("Not the same": those ideas are not suggested together again), and an idea can be taken out of a group ("Take out": it is not suggested with the others again; a group of two is dissolved).
- [x] Resurfacing: an open idea older than 30 days that relates strongly to what is new (today's calendar events, meetings and notes of the last two days, what is new in a project) is shown once on Your day ("You had this idea on 3 March") and on the project page. Related to a project's activity: the project page; any activity: Your day.
- [x] Rate-limited: at most N a day (setting `ideaResurfacePerDay`, default 3, 0 = never; a select on the Ideas page). The same list is shown however often the page is opened that day; each idea is shown once, ever.
- [x] "Not again" on a resurfaced idea: never brought back (`resurface_off`); it can be allowed again through the API.
- [x] Private ideas follow their source's grants: an idea taken from a Slack source is neither grouped nor brought back when the source may no longer be read (`none` / `metadata`), is gone, or the idea's channel / person / words are on the never-read list.
- [x] Tests with fixed vectors and fixed texts (`test/ideas-groups.test.js`).
- [x] The optional day narration never sees ideas (the line has no fact and is marked private).
- [x] en + pt strings. Empty: no suggestions and no group means no panel; no old idea means no section. Error: a refused call is a toast. Loading: n/a (local calls).
- [ ] Similarity is lexical offline: it finds shared key words, not paraphrases ("work offline" and "offline mode" score low). Embeddings are the better path.
- [ ] Grouping by theme names beyond "the shortest idea".

## Out of scope

- Merging the text of ideas; deleting duplicates.
- Making ideas readable by search, Ask or MCP (ADR 0005).

## Constraints

- Privacy / access: ideas never leave this computer; vectors are only asked of a server on this computer; nothing of an idea goes into the narration.
- Platforms: no platform-specific code.
- Performance / size: at most 400 open ideas compared (pairwise) per request; vectors are cached in memory.

## Plan

1. Failing tests: words, vectors, accept / dismiss / split, grants, resurfacing and its limits, Your day, API.
2. Migration v43, `idea-similarity.js`, `Ideas` methods, Day section, routes.
3. Ideas page panel and select, Your day line, project page panel.

## Test plan

- Automated: `node --test --test-concurrency=1 test/ideas-groups.test.js test/ideas.test.js test/day.test.js`
- Manual (UI): Library > Ideas with a few variants: "Group them", "Take out"; Today with an idea older than 30 days and a new note about it: the "An old idea, back" line, "Not again".
