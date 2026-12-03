# Spike S0: can the server and database run in a utility process?

Throwaway code (not shipped: `spikes/` is not in `electron-builder.yml`). It checks the assumptions under the plan to move the local server, `createApp` and the SQLite database out of Electron's main process (the "Round 2 plan", item 6). Run it with:

```bash
xvfb-run -a npx electron spikes/backend-process/main.js --no-sandbox   # needs the speech model: WB_MODELS_DIR or ~/.config/Undertalk/models
```

It prints one `RESULT` JSON and `SPIKE_OK` or `SPIKE_FAILED P…`. Files: `main.js` (stands in for the main process: forks the backend and the workers, brokers `MessageChannelMain` ports, answers clipboard calls, supervises), `backend.js` (the utility process), `spike-worker.js` (the real `src/asr/worker.js` over a handed-in port), `spike-echo.js` (echo worker for transport timing).

## Result on Linux x64 (Electron 45.5.0, Node 24.22.3, real speech model)

| Check | Gate | Measured | |
|---|---|---|---|
| **P1** what loads in a utility process | `process.resourcesPath` set; `node:sqlite` + `sqlite-vec`, `sherpa-onnx-node`, `onnxruntime-node` load | all four load; `resourcesPath` is the Electron resources folder; sqlite-vec v0.1.9 | pass |
| **P3** main stays responsive during synchronous SQLite | main timer drift p99 < 50 ms | **0.2 ms** with a 1 s synchronous SQLite loop in the backend; **997.7 ms** for the same loop run in main | pass |
| **P6** reverse call (clipboard) | p99 < 5 ms | p50 0.11 ms, p99 0.21 ms (500 calls) | pass |
| **P2** transport of audio-sized messages (640 B, 5000 round trips) | brokered within +10 ms p50 / +50 ms p99 of direct | direct p50 0.040 / p99 0.069 ms; brokered p50 0.035 / p99 0.062 ms (no cost) | pass |
| **P2** transcription through a brokered port, unmodified `AsrEngine` | identical text | identical; per-call 455-486 ms against 455-475 ms direct | pass |
| **P5** backend `SIGKILL` | no orphan worker within 2 s | backend gone in 7 ms; the worker it held is gone within 2 s **only because main ends it**. Without that (`SPIKE_NO_SUPERVISE=1`) the worker survives | pass, supervisor required |

## What the spike found that the plan did not say

- **A native helper started by the backend survives its `SIGKILL`** (`sleep 300` stands in for `pw-record`, the key listener and the like): it is re-parented and keeps running. Either main starts the helpers on the backend's behalf (as for workers) or each helper must end itself when its stdin or its parent goes. This goes into S5 (the sweep of orphaned helpers), and is the reason that stage needs a human review.
- **`process.parentPort` cannot be redefined** in a utility process (`Cannot redefine property`), so a worker that is handed a port needs `worker-channel.js` to take the channel from outside (the S2 seam). The spike replaces the module export for this; S2 does it properly.
- **Electron 45's `clipboard` methods return promises** (`readText()`, `writeText()`). `src/platform/darwin.js:100` and `win32.js:109` call them unawaited, which is stage S1.

## Not covered by this spike (stated, not hidden)

- The 10-minute two-channel live feed from the plan: transport cost was measured with 5000 chunk round trips (a 20 ms chunk each, so 100 s of audio) and one real transcription path instead, both showing no extra cost. The live path adds nothing in the backend's direction beyond the same port.
- `process.resourcesPath` and the native add-ons were checked from the source tree on Linux, not from a packaged build, and not on macOS or Windows.
- No renderer, window or HTTP server is involved; this checks the process model only.

Decision: the gate passes (P1, P2, P3, P5, P6), so the staged move continues.
