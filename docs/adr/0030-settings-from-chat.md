# 0030 — Changing settings from Ask

## Context

Ask and Insights were the same chat in two designs, and people expect to tell it "turn on Translate meetings" instead of finding the switch. The AI path has no tool calling (`src/llm/client.js` sends plain messages and reads text; the subscription CLIs run with tools off), and the chat's context holds untrusted text (transcripts, mail, Slack). What a setting can send out of the computer (AGENTS.md: access grants, what may reach a non-local model) makes "the AI decides" the wrong default.

Options: (a) give the model tools; (b) a list of settings with a local matcher, the AI only as a fallback that picks from the list; (c) only link to Settings.

## Decision

(b). `src/core/chat-settings.js` holds an allowlist (`CATALOGUE`) with three tiers: `safe` (applied), `local-ai` (applied only while the AI server is on this computer), `redirect` (never changed: the reply gives the path). The request is read from the person's own sentence, first by a local matcher (English and Portuguese, no AI), and only when that finds nothing but the sentence looks like a short on/off instruction does the AI pick from the list, seeing nothing but that sentence. Its answer is checked against the catalogue again. Changes go through `Settings.update`, so validation and an organisation's locks apply. Each change is kept in the conversation and can be undone with the previous value.

## Consequences

- No migration, dependency or route: `POST /api/chat` answers a matched sentence itself (the `sources` of the stored reply carry the change).
- Every new setting is invisible to chat until someone adds it to `CATALOGUE`; a test checks that each entry is a real setting and each value valid.
- Prompt injection cannot reach settings: nothing from meetings, mail or chat is read as a request, and a meeting's own Chat never changes settings.
- (a) was rejected: no tool calling on the providers we support, and a model steered by a transcript must not hold a pen over privacy settings. (c) was rejected: it makes the person do the work the sentence already described.
- Revisit if a provider-neutral tool-calling layer is added; the tiers would still gate what a tool may touch.
