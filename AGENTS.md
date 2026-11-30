# AGENTS.md

Short instructions for people and coding agents working in this repo.
Details live in the linked docs; keep this file small.

## Stack

- Node ≥ 24 (`.nvmrc`), plain JavaScript (CommonJS in `src/` / `electron/`, ES modules in `ui/`)
- Electron 45 desktop shell; local HTTP API on `127.0.0.1`
- SQLite (`node:sqlite`) for all app data
- On-device speech via sherpa-onnx; LLM is whatever the user configures (local or remote)
- Tests: `node:test` (~1,200). Lint: ESLint (`no-undef` error, unused vars warn)

## Commands

```bash
nvm use
npm ci
npm start          # app from the source tree
npm test           # full suite
npm run lint
npm run models     # fetch speech/speaker models into ./.models
```

One test file: `node --test --test-concurrency=1 test/<name>.test.js`.
Speaker-attribution changes: also run `node eval/run.js` (see `eval/README.md`).
More setup: `CONTRIBUTING.md`. What skips where: `docs/testing.md`.

## Where things live

| Need | Look here |
|---|---|
| Module map | `docs/architecture.md` |
| Domain words | `CONTEXT.md` |
| Technical decisions | `docs/adr/` |
| Feature how / done criteria | `specs/` |
| How we contribute | `CONTRIBUTING.md` |
| Agent recipes | `skills/` |

Do not invent a second place for the same fact. If you learn something durable about the system, put it in one of the rows above in the same PR as the code.

## How work should look

1. Prefer a failing test first, then the fix (`CONTRIBUTING.md`).
2. For non-trivial behaviour, write or update a short spec under `specs/<slug>/` with testable done criteria.
3. Touching UI: say how you checked it (app running, which view). There is no web preview environment.
4. Docs and ADRs change in the same PR as the code they describe.
5. Commit messages: plain-English headline for the person using the app, blank line, short why/what.

## Fragile areas — slow down here

Before changing these, read the linked doc and add or extend tests that pin today’s behaviour if coverage is thin:

| Area | Why it is fragile | Start here |
|---|---|---|
| Access grants / what may leave the machine | Privacy mistakes are silent and costly | `src/access/`, `docs/access.md`, `docs/adr/0002-access-grants.md`, `test/access.test.js` |
| SQLite migrations | Version numbers are global; colliding migrations break upgrades | `src/core/db.js`, `docs/adr/0001-brain-data-model.md` |
| ASR / speakers / diarization | Easy to “improve” numbers while breaking real calls | `src/asr/`, `src/speakers/`, `eval/`, `docs/testing.md` |
| Meeting-name capture (a11y / extension) | Selectors are mostly untested on real Meet/Teams/Zoom/Discord | `docs/meeting-names.md`, `extension/` |
| OAuth / connectors | Built-in clients are empty under `node --test`; use fakes | `src/integrations/`, `src/connectors/` |
| Packaging / Electron fuses | Unsigned builds and sandbox rules differ by OS | `docs/packaging.md`, `electron-builder.yml` |

## When to write an ADR

Add `docs/adr/NNNN-short-slug.md` (next free number) when the change does any of:

- new dependency that ships with the app
- database migration or data-model shape
- auth, access grants, or what AI may read / send
- new native helper or packaging/signing behaviour
- a choice that rejects a plausible alternative you might revisit

Template: Context → Decision → Consequences. Keep it short. Link it from the PR.

## When to stop and ask

Stop and ask a human before:

- sending meeting, mail or chat content to a non-local model by default
- weakening an access grant or skipping `can(...)` checks
- renumbering or rewriting migrations that may already have run
- claiming macOS/Windows behaviour that was only exercised on Linux
- deleting or rewriting user data without a tested rollback path
- large refactors with no failing test that defines “done”

## Skills

Reusable recipes live in `skills/`. Start with `skills/open-pr.md` when opening a pull request.
