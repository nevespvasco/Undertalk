# Spec: Capture an idea by voice

- Status: in progress
- Owner: Vasco
- Related: issue #105 (part of #73), `docs/adr/0018-idea-voice-capture.md`, `docs/adr/0005-ideas.md`, `specs/ideas/spec.md`, `src/dictation/dictation.js`, `test/dictation-idea.test.js`

## Goal

Hold a second global shortcut, say the idea, let go: it is saved to Ideas (origin "voice") instead of being typed where the cursor is, and a small confirmation shows the words with Undo.

## Done when

- [x] Settings → Dictation has "Shortcut for ideas by voice". Empty means off; it is empty until the person sets it, and it never takes the dictation shortcut's keys.
- [x] The same engine, vocabulary and learned corrections are used. Same reliability rules: the microphone opens before the engine is ready, nothing said is lost, the microphone stays open a moment after the key is let go (`test/dictation-idea.test.js`).
- [x] The text is saved with origin `voice`; nothing is typed, copied or added to Dictations.
- [x] The window title is saved with the idea only when "Remember the window an idea was said in" is on (off by default); when off the window is not even asked about.
- [x] Confirmation: an in-app toast with the text, "Undo" (deletes the idea) and "Open"; a system notification when the app is in the background.
- [x] Hold to talk / double-tap / press-start-press-stop work as for dictation (same `HoldController`), Escape drops the take.
- [x] The idea key never ends a dictation that is running, and the dictation key never ends an idea take.
- [x] Empty: nothing heard, nothing saved, no toast. Error: the same error toast as dictation (no model installed, microphone failure). Loading: the indicator shows the take, as for dictation.
- [ ] The indicator window says "Idea" instead of showing as a dictation (not done: it looks the same today).

## Out of scope

- Choosing a project or topic while speaking (do it in Ideas afterwards).
- Spoken commands ("new idea ...") on the dictation key.

## Constraints

- Privacy / access: an idea is private and stays on this computer (ADR 0005). The window title is stored only on opt-in. Nothing is sent to a model.
- Platforms: tested on Linux X11 (the hold key helper) with the same synthetic-audio approach as `test/dictation-live.test.js`. macOS and Windows run the same code through the platform adapters (toggle mode only: no hold helper there) and were **not run** there.
- Performance / size: one extra column on `ideas`; no extra model or process.

## Plan

1. Failing tests: an idea take, the window title opt-in, reliability, key isolation, settings.
2. `Dictation.as('idea')`, `saveIdea`; migration v39 (`ideas.source_app`).
3. Second key slot in `electron/main.js`; settings and toast in the UI.

## Test plan

- Automated: `node --test --test-concurrency=1 test/dictation-idea.test.js test/dictation-live.test.js test/dictation-hold.test.js test/ideas.test.js test/settings-index.test.js`
- Manual (UI, Linux X11): Settings → Dictation, set "Shortcut for ideas by voice", Save; hold it in another app and speak; let go. The toast shows the words with Undo, Library → Ideas lists it with origin Voice, nothing was typed.
