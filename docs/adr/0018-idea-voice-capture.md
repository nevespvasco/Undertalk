# ADR 0018 — Idea by voice: a second dictation key, and one optional column

- Status: accepted (2026-12-01)
- Related: issue #105, `specs/idea-voice-capture/spec.md`, `docs/adr/0005-ideas.md`

## Context

Issue #105 asks for a separate shortcut that saves what is said to Ideas instead of typing it. The recognizer, vocabulary, corrections and the "nothing said is lost" rules of dictation must be reused. The issue also asks to record the active window title "only if the user allows it". An idea has no place for that today, so a column is needed (migration).

## Decision

1. **Same `Dictation`, a target per take.** `Dictation.as('idea')` returns a driver with the same `start / stop / toggle / cancel / state` as the dictation itself, so `HoldController` and the key helper work unchanged. The take's `target` is `idea`: nothing is typed or put on the clipboard, nothing goes to Dictations, and at the end the text is added with `Ideas.add({ origin: 'voice' })`. A key only ends a take that it began.
2. **Migration v39: `ideas.source_app TEXT NOT NULL DEFAULT ''`.** Additive. Filled only when `dictation.ideaSaveApp` is on (default off); when it is off the window is not even asked about (`platform.activeWindowTitle` is not called), so nothing is read and then discarded.
3. **Off until set.** `dictation.ideaHotkey` is empty by default, and is ignored when it equals the dictation shortcut or while dictation is switched off.
4. **No new access.** The idea is created through the Ideas module only; nothing new reads ideas (ADR 0005 point 2).

## Consequences

- The window title can contain private words (a document name). It lives in the same table as the idea, is shown next to it in Ideas, and is never read by search, Ask or MCP, like the idea itself.
- Two key helpers may run at once on Linux X11 (one per shortcut).
- Alternative rejected: a mode switch on the single dictation key (a modifier or a setting that flips between "type" and "idea"): easy to get wrong, and a spoken idea must never be typed into the wrong window by mistake.
