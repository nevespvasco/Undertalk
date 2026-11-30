# Skill: open a pull request

Pinned recipe for agents (and people) opening a PR in Undertalk.
Version: 1 (2026-11-30).

## Before you open

1. Read `AGENTS.md` (fragile areas, ADR triggers) and the relevant spec under `specs/` if one exists.
2. Branch from `develop` (default) unless told otherwise.
3. Keep the change focused. Prefer a failing test first for behaviour changes.
4. Run locally:
   - `npm run lint`
   - `npm test` (or the specific `test/*.test.js` files you touched)
   - If you changed speaker attribution: `node eval/run.js`
5. Update in the **same** commit/PR as the code:
   - spec under `specs/` when criteria changed
   - ADR when an ADR trigger applies
   - `CONTEXT.md` for new durable terms

## Open the PR

1. Push the branch to `origin`.
2. Base branch: `develop` unless the task says otherwise.
3. Fill `.github/pull_request_template.md` completely — do not leave “How tested” empty.
4. Title: plain English that matches the user-facing change (same tone as commit headlines in `CONTRIBUTING.md`).
5. Body: short What / Why; link `specs/<slug>/spec.md` and any ADR paths.

## After CI

- If lint or tests fail, fix forward on the same branch; do not “fix later”.
- If review asks for a behaviour change, update the spec checklist in the same follow-up commit.

## Do not

- Open a PR with no test plan on a behaviour change
- Rewrite migrations or access grants without reading the linked ADRs
- Claim macOS/Windows verification from Linux-only runs
