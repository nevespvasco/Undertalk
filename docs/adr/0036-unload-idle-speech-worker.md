# 0036 — The live speech worker gives its memory back when idle

## Context

The live speech worker is a separate process that holds the speech model, the voice model, the speaker-segmentation model and the voice-activity model. With Parakeet TDT 0.6B v3 and the voice models it is about 840 MB of resident memory (measured here with the real models). Once the first recording started it, it stayed until the app was closed: `src/asr/engine.js` said so ("the live worker stays for the app's lifetime"), while the import and dictation workers were already stopped after 3 and 20 minutes idle. For someone who records a meeting in the morning, that is 840 MB held all day by an app that is usually in the tray.

Every recording already starts the engine (`RecordingManager.ensureEngine` calls `engine.start`, which reuses a running worker or starts one), and the same path restarts it after a crash, a model change or a flush that was not answered. Starting it again is not a new code path. What it costs is time: loading took 1.9 to 2.0 s here, every time.

## Decision

The live worker has an idle limit, 10 minutes by default (`IDLE_MS.live`, `setIdle('live', ms)`; 0 = never). It is never stopped:

- while a recording is in progress, paused ones included (`holdRestart`, set by `RecordingManager`): a paused recording feeds no audio for longer than any limit;
- while audio reached it in the last 10 s, or a request (a flush) is still waiting for its answer;
- on a small machine where it also serves dictation (it has no worker of its own there), for as long as dictation's own setting keeps it: "always" means the live worker stays too, and a limit shorter than the live one does not shorten it.

The stop is deliberate, so it is not reported as an `exit` (which `RecordingManager` takes for a crash and restarts); it emits `idle-stop`. The next `start()` loads a fresh worker; the meeting's vocabulary and live drafts are applied again as after any restart.

To hide the load, `RecordingManager.prepare()` loads the engine when the meeting detector reports `meeting.detected` or `meeting.starting` (wired in `src/server/app.js`), if nothing is running and no recording is in progress.

## Consequences

- About 840 MB back after 10 idle minutes (checked with the real worker: the process is gone, 0 MB).
- The first recording after an unload waits for the model unless it was warmed: about 2 s here. The microphone opens in parallel with the load (`RecordingManager.start`), so part of it is hidden; a call the detector saw is warmed before anyone presses Record. Someone who starts a recording by hand with no call detected, after 10 or more idle minutes, still waits.
- A warm-up for a call that is never recorded loads the model for nothing and unloads it 10 minutes later.
- Not measured: a cold load after the operating system dropped the model files from its cache (a slow disk, or little free memory), and macOS and Windows. The limit is not a setting in the interface yet; if the 2 s matters to someone, the way out is `setIdle('live', 0)` behind a setting, which needs no other change.
- The worker is replaced, not paused: a flush deadline, a crash and this unload all end in the same restart path, which the recording tests already cover.
