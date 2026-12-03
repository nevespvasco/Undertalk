# 0037 — The local server and database move to their own process, in stages

## Context

The Electron main process runs the windows, the tray and the global shortcuts, and it also runs `createApp` and the local server: every SQLite call is synchronous on that thread. A migration, a large query or a slow request therefore freezes the interface (a one-second synchronous SQLite loop slipped the main loop by 997.7 ms in the S0 spike). The speech and speaker work already moved to utility processes (ADR 0036 and the runAsNode fuse change); the server and database are the main thing left on the main thread.

## Decision

Move `createApp` and the HTTP/SSE server into an Electron `utilityProcess`, in stages behind a flag (`WB_BACKEND=inline|process`, default `inline`), with the design and done criteria in `specs/backend-process/spec.md`. Start with a throwaway spike (S0, `spikes/backend-process/`) and go on only if it passes; it did, on Linux: main's timer drift fell from 997.7 ms to 0.2 ms, a reverse clipboard call costs about 0.2 ms, workers reached through a brokered port transcribe identically with no measurable extra cost.

Rejected: keeping everything in main and chunking the database work (the synchronous API makes that a rewrite of every store); `worker_threads` inside main (no separate crash domain, and the native add-ons stay in the main process); running the backend as a forked Node (the runAsNode fuse is off, so a fork of the app's binary starts a second app).

Linux only becomes the default in the last stage; macOS and Windows stay `inline` until a person has tried them on real hardware.

## Consequences

- Nothing changes for a person until the flag flips. S0 to S2 shipped without it (no behaviour change; S1 fixes the macOS and Windows paste, which did not wait for Electron's promise-based clipboard).
- Main starts the workers and hands the backend a port (`utilityProcess.fork` exists only in main), and main ends them when the backend dies.
- Native helpers started by the backend outlive a `SIGKILL` of it: a stage of its own (S5) handles that, with a human review.
- A new failure mode appears (the backend crashing) and needs a supervisor, restart limits and recovery of a recording from its spool.
- Not verified on macOS or Windows at all so far: the spike ran on Linux only.
