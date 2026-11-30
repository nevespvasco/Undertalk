# Specs

Technical documents: **how** something is built and **when it is done**.
They live in the repo so they are versioned with the code and reviewed in the same PR.

Product “what and why” can stay elsewhere; the spec is what engineering and agents implement against.

## Layout

```
specs/<short-slug>/
  spec.md          # required
  notes.md         # optional implementation notes
```

Use a short kebab-case slug (`add-live-draft-toggle`, `access-grant-expiry`). Copy `_template/` to start.

## When to write one

- New user-visible behaviour, or a behaviour change with several acceptance paths
- Anything that needs empty / error / loading (or offline) states spelled out
- Work that will be more than one PR, so later PRs can point at the same criteria

Skip for tiny bugfixes where a failing test is enough.

## Rules

- Criteria must be testable (or manually checkable in the running app).
- Update the spec in the same PR as the code when the plan changes.
- Link related ADRs and docs; do not duplicate `CONTEXT.md` definitions.
