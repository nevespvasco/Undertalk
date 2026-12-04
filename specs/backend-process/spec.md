# Spec: the local server and database in their own process

- Status: in progress (stages S0, S1, S2 and S3a are done; S3b onward is not started)
- Related: [ADR 0037](../../docs/adr/0037-backend-process.md), `spikes/backend-process/README.md`, `src/core/worker-process.js`, `src/core/worker-channel.js`

## Goal

`createApp` (every store, SQLite, the recording manager, dictation) and the local HTTP/SSE server run in an Electron `utilityProcess`
instead of the main process, so a long synchronous database step, a migration or a slow request can never freeze the windows, the tray or
the global shortcuts. Windows keep talking to the server over HTTP and SSE exactly as today.

## Design (settled by the S0 spike)

- A backend utility process runs `createApp` + `createServer` (a new `src/server/host.js`). Main keeps what only it can do: windows, tray,
  shortcuts, notifications, `safeStorage`, `systemPreferences`, `desktopCapturer`, the clipboard, `shell`, the updater.
- Main and the backend talk over one private `MessagePort`: an allowlist of commands main may send, a filtered event stream back, and
  reverse calls from the backend (secret box, clipboard, open external, render PDF, capture window, permissions). Errors keep `code` and
  `status`.
- Main's synchronous reads (is a recording on, a setting, the assistant's state for a note) are served from a mirror fed by the event stream.
- `utilityProcess.fork` exists only in the main process, so **main starts every worker for the backend** and brokers a `MessageChannelMain`
  port: the worker and the backend talk directly, main is not in the audio path (S2 built this: `setWorkerSpawner`, `PortWorker`,
  `WB_ATTACH_PORT`).
- A flag `WB_BACKEND=inline|process` (default `inline`) and one facade, `electron/backend.js`, with an inline and a process implementation.

## Done when

- [x] **S0** The spike passes on Linux with the real speech model (`spikes/backend-process/README.md`): modules load in a utility process; main's timer drift during a second of synchronous SQLite is 0.2 ms (997.7 ms inline); a reverse clipboard call is under 0.3 ms p99; port transport and a transcription through a brokered port match the direct path; a worker the backend held is ended by main within 2 s of a backend `SIGKILL`.
- [x] **S1** Paste on macOS and Windows waits for Electron's promise-returning clipboard (PR "Dictation paste on macOS and Windows waits for the clipboard").
- [x] **S2** A worker can be reached through a brokered port (`test/worker-seam.test.js`, `scripts/verify-brokered-worker.js`).
- [x] **S3a** `electron/main.js` reaches the app only through `electron/backend.js` (inline implementation); a test fails if `main.js` contains `core.`; the command allowlist is tested against a real `createApp`; the mirror applies numbered snapshots in order (`test/backend-facade.test.js`). The backend sends a snapshot after every relevant event (S4); until S3b the key listener and the hold driver are live objects handed out by the inline backend.
- [ ] **S3b** The global-key listener and the hold-to-talk controller run in the backend; `keys.register` says whether it handled the key, with a fallback to `globalShortcut`; checked with the real helper under Xvfb on X11.
- [ ] **S4** `src/server/host.js`, the process implementation of the facade and a supervisor behind `WB_BACKEND=process`: log forwarding, a shutdown handshake (the backend acknowledges after `core.settled`; a recording is stopped within 15 s; a hard kill at about 20 s), `SCHEMA_TOO_NEW` reaches the existing dialog, the database is opened only by the backend. The `dist` smoke gets a second pass with `WB_BACKEND=process` on all four targets, informational first, printing the backend pid (not main's), `resourcesPath`, sqlite-vec, that workers are utility processes, and the main loop lag while the backend is blocked on purpose.
- [ ] **S5** A crash supervisor (backoff 1, 2, 5 s; at most 3 restarts per 60 s; then a Quit / Retry dialog) ends the dead generation's workers, keeps the port and token across restarts, sweeps orphaned native helpers, and recovers a recording from its spool. Checked with `kill -9` of the backend in the middle of a recording on Linux. **Needs a human review of the kill and orphan logic.**
- [ ] **S6** Linux defaults to `process` after the S0 numbers hold, the process-mode CI pass is green on all four targets and a Linux soak shows no regression. macOS and Windows stay `inline` until a person has tried them on real hardware (Accessibility paste, Screen Recording, system-audio capture, Windows paste).

## Known risks the stages must handle

- A native helper started by the backend (the PipeWire recorder, the key listener) **survives a `SIGKILL` of the backend** (S0 finding): main must start helpers for the backend, or each helper must end when its stdin or parent goes (S5).
- Workers outlive a dead backend unless main ends them (S0 finding): the supervisor owns that.
- Windows and macOS permission prompts are attributed to the process that asks: a utility process may change what the system dialog says (S6 checklist).

## Out of scope

- Removing the inline mode (a possible S7, after every platform has run in process mode for a release).
- Moving the renderer, the windows or the shortcuts out of main.
