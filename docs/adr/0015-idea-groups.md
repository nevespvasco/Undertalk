# ADR 0015 — Idea groups and resurfacing: suggested, local, and following the source's grant

- Status: accepted (2026-12-01)
- Related: issue #107, `specs/idea-groups/spec.md`, `docs/adr/0005-ideas.md`, `docs/adr/0014-ideas-from-slack.md`

## Context

Issue #107 asks to group ideas that say the same thing and to bring an old idea back when something new relates to it, using embeddings when configured and words otherwise. ADR 0005 keeps ideas private: no AI call, Ask answer, search result or MCP tool reads them. An embedding call is an AI call. The issue also says private ideas follow their source's grants.

## Decision

1. **Suggest, never force.** Groups are only made when the person accepts a suggestion. The pairs they said are not the same (dismissed, or taken out of a group) are remembered (`idea_apart`) and never suggested together again.
2. **Embeddings only from a server on this computer.** The text of an idea is embedded only when an embedding model is set **and** its server is this computer (`isThisComputer`, the same test the rest of the app uses); otherwise, and when the call fails, words are compared (`src/brain/idea-similarity.js`). So an idea never goes to a remote server, which keeps ADR 0005's promise: the only AI that may read an idea is one on this computer, and only for this comparison. Vectors are cached in memory, not stored.
3. **Ideas from a source follow its grant.** An idea with a source (ADR 0014) is neither grouped nor brought back when the source is gone, may not be read at `none` / `metadata`, or lists the idea's channel, person or words as never-read.
4. **Resurfacing is rare, once and dismissible.** An open idea older than 30 days that relates strongly to what is new is shown once, at most `ideaResurfacePerDay` (default 3, 0 = never) a day, on Your day and on the project page; "Not again" (`resurface_off`) stops it for good. What was shown and for what is kept (`idea_resurfaced`) so the same list is shown all day.
5. **Never in the narration.** The Your day line for an idea has no `fact` and is marked `private`; `factsOf` skips it, so the optional AI narration never carries an idea, local or not.
6. **Migration v43**: `idea_groups`, `idea_apart`, `idea_resurfaced`, and `ideas.group_id` / `ideas.resurface_off`. Additive.

## Consequences

- Offline similarity is lexical: it groups ideas that share key words and misses paraphrases. With a local embedding model it is better. This is shown in the spec as a known limit.
- What an idea is compared with (a meeting's title, summary and the start of its notes) is only read on this computer.
- Alternative rejected: storing vectors for ideas (a second copy of private text in another form, to purge when a grant changes).
