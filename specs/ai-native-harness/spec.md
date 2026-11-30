# Spec: AI-native repo harness (foundation)

- Status: done
- Owner: engineering
- Related: `AGENTS.md`, `CONTEXT.md`, `docs/architecture.md`, `docs/adr/`

## Goal

Anyone cloning the repo — person or agent — finds shared instructions, a domain glossary, a place for specs, a PR template and a recipe for opening PRs, without Notion/Slack or task-ID gates.

## Done when

- [x] `AGENTS.md` covers stack, commands, where things live, fragile areas, ADR triggers, when to stop
- [x] `CONTEXT.md` defines product and domain terms used in this codebase
- [x] `specs/` exists with a README, a `_template/`, and this example spec
- [x] `.github/pull_request_template.md` asks for what/why, how tested, docs/ADR
- [x] `skills/open-pr.md` describes opening a PR the Undertalk way
- [x] README documentation table links the new harness files
- [ ] Empty / no-data: n/a (docs only)
- [ ] Error: n/a
- [ ] Loading: n/a

## Out of scope

- Notion or Slack integration
- Task IDs in branches or PRs
- CODEOWNERS and approval rules in GitHub settings
- CI checks for IDs, ADR warnings or PR size

## Constraints

- Keep files short; point at existing docs instead of copying them
- Match Undertalk’s plain-English style (`CONTRIBUTING.md`)
- No new runtime dependencies

## Plan

1. Add `AGENTS.md` and `CONTEXT.md` from the real module map and access/ADR docs
2. Add `specs/` template + this spec
3. Add PR template and `skills/open-pr.md`
4. Link from README (and a short pointer in `CONTRIBUTING.md`)

## Test plan

- Automated: none (documentation)
- Manual: open each new file from a fresh clone path listed in `AGENTS.md` “Where things live”
