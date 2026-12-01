# ADR 0010 — Built-in text model: llama.cpp sidecar + Qwen3-4B-Instruct-2507

- Status: accepted (2026-12-01)
- Issue: #79 (spike). Built by #80 (download and run) and #81 (the "Built-in" provider). Part of #67.

## Context

Undertalk's summaries, action items, topics, decisions and term cards need a text model. Today that means the person installs
Ollama, or pastes an API key, or signs in a CLI. A fresh install has no AI until they do. We want a model the app can download
itself, run on this computer, and use through the OpenAI-compatible client that already exists (`src/llm/client.js`).

Measured with `spikes/text-model-bench.js` (numbers below). Machine: Ryzen 9 5950X (16 cores / 32 threads), 31 GB RAM, Linux,
CPU only, other work running at the same time. "4 threads" rows (`-t 4`) stand in for a mid-range laptop. Prompt: the app's own
sections (summary, decisions with a quote, action items with owner and date, topics, terms) over a hand-written 13-turn
meeting in English and in Portuguese, and over the same meeting stretched to about 4,500 words (about 5,900 tokens, roughly a
30-minute meeting). Context 16,384, one slot, thinking off.

## Decision

**1. Runtime: the `llama.cpp` `llama-server` binary, run as a sidecar process on `127.0.0.1`.** Licence MIT ("Copyright (c)
2023-2026 The ggml authors", `LICENSE` in the release archive). Release `b12900` ships per-OS builds: Linux x64 22 MB, Linux
x64 Vulkan 36 MB, macOS arm64 16 MB, macOS x64 12 MB, Windows x64 CPU 24 MB (CUDA builds are 200+ MB and are not used). It
exposes `/v1/chat/completions` and `/health`, so the existing client works unchanged, and a crash or out-of-memory kill takes
down the sidecar, not the app. The binary is **downloaded with the model** (pinned build tag and SHA-256 per OS, same installer
as speech models) and is not part of the installer: the installer does not grow, there is no native module in the asar, and
nothing needs `asarUnpack`. The cost is that macOS and Windows binaries must be signed/notarised or fetched in a way the OS
accepts; that is #80's packaging note and has **not** been exercised outside Linux.

**2. Default model: Qwen3-4B-Instruct-2507, Q4_K_M GGUF (2.5 GB).** Licence Apache-2.0 (full text in the model repository),
which allows redistribution and commercial use. It is the smallest model tested that followed the section format, wrote the
Portuguese notes in Portuguese, copied decision quotes verbatim and got owners and dates right.

**3. Quick/light option: Qwen3-1.7B Q4_K_M (1.3 GB).** For machines under about 8 GB RAM and for the "quick text model" role
(titles, term cards). Not recommended for summaries: in the Portuguese test it answered in English and changed "Monday" to
"Tuesday". **Larger optional model: Qwen3-8B Q4_K_M (5.0 GB).** Apache-2.0. Needs about 10 GB RAM at 16k context and ran at
about 8 tokens/s here; in the one test it did not beat the 4B (Portuguese notes under English headings), so it is optional,
not a recommendation to everyone.

**4. Default context 16,384 tokens**, one request at a time. A 30-minute meeting is about 5,900 tokens of prompt, so it fits;
longer meetings are already split by the context budget (`src/llm/budget.js`), which #81 feeds from the server's `/props`
(`n_ctx`). Memory at that context: 6.2 GB for the 4B, 3.8 GB for the 1.7B, 10.2 GB for the 8B (resident, whole process).

**5. The server listens on `127.0.0.1` only**, on the fixed port 11437 (the address in Settings → AI must stay the same), with
`--no-webui` and `--api-key` set to a secret kept in the data folder, so a request from a web page or another program (any foreign
`Host`/`Origin`) is answered 401. It is started on first use and stopped after idle (#80). It counts as "this computer" for every access grant and the AI-run ledger (#81).

### Numbers

| Model (Q4_K_M) | File | RSS @16k | EN 13-turn: time, gen t/s | PT 13-turn: time | ~6k-token meeting: prefill t/s, gen t/s, total | Quality notes |
|---|---|---|---|---|---|---|
| Gemma 3 1B it | 0.8 GB | 1.1 GB | 9.7 s, 41 | 12.5 s | 467, 42, 24 s | Answered the Portuguese meeting in English, invented "€15" and "two weeks"; decisions without quotes. Rejected. |
| Qwen3-1.7B | 1.3 GB | 3.8 GB | 11.5 s, 32 | 12.6 s | 342, 17, 40 s | Sections right in English; Portuguese answered in English, wrong weekday. Light option only. |
| Llama 3.2 3B Instruct | 2.0 GB | 5.3 GB | 21.3 s, 15 | 29.2 s | 179, 3.5, 128 s | Portuguese fine, but "quotes" were attributions without the real line, thin terms. Slower in this run. |
| **Qwen3-4B-Instruct-2507** | 2.5 GB | 6.2 GB | 24.5 s, 14 | 34.4 s | 142, 8.5, 96 s | Correct sections, owners, dates, verbatim decision quotes, Portuguese in Portuguese. **Default.** |
| Qwen3-8B | 5.0 GB | 10.2 GB | 34.0 s, 8.5 | 31.6 s | 90, 6.5, 95 s | Good English; Portuguese under English headings, fewer decisions. Optional. |
| Qwen3-1.7B, `-t 4` | | 3.7 GB | 30.0 s, 15 | 30.9 s | 76, 6.2, 135 s | As above, on four threads. |
| Qwen3-4B-Instruct-2507, `-t 4` | | 6.5 GB | 32.7 s, 14 | 37.8 s | 37, 6.3, 220 s | As above, on four threads. |

The long-meeting timings share the machine with other builds and are noisy (Llama 3B's 3.5 t/s generation and the 8B's total are
not trustworthy); read them as order of magnitude. Honest summary: **on a 4-thread budget a 30-minute summary with the default
model takes about 3.5 minutes** and runs in the background, which the app already allows for summaries.

### Not measured

- The effect on live transcription when both run. The built-in model is not started while the machine is short of memory for
  the speech engine (#80) and should run at lower priority; a real measurement belongs in #80's "Measure on this computer".
- GPU (Vulkan, Metal). Metal is on in the macOS arm64 build and should be much faster; not exercised here. CPU-only is the
  floor we design for.
- macOS and Windows behaviour of any kind.

## Rejected

- **`node-llama-cpp` in process.** Works with the same engine but is a native module with per-OS prebuilt binaries inside the
  asar (`asarUnpack`, signing of each `.node`), adds a dependency that ships with the app, and an out-of-memory or a native
  crash kills Electron's main process. The sidecar is the same engine behind a stable HTTP API with isolation for free.
- **Bundling the binary in the installer.** Adds 12–36 MB to every download for people who use Ollama or a key.
- **Ollama bundled.** A much larger, separately versioned service with its own model store and update cycle.
- **Gemma 3 1B / Llama 3.2 3B.** Quality (above); Gemma and Llama licences also restrict use, so redistribution needs terms
  checked and shown, which Apache-2.0 does not.
- **CUDA/ROCm/OpenVINO builds.** 100–280 MB, and one binary per vendor; Vulkan can be offered later where it helps.

## Consequences

- No new npm dependency. Two new downloadable artefacts (binary per OS, GGUF), each with a pinned SHA-256, handled by the
  speech-model installer pattern. A llama.cpp build is pinned by tag and bumped on purpose.
- The model files are 1.3–5 GB: Setup must show size, RAM and licence before download (#80).
- Quality is below a cloud model. The README and Settings say so; the person can still pick another provider (#81).
- Packaging notes for the sidecar (where it is unpacked, signing, macOS quarantine, Windows Defender) are written with #80.

## Licences checked

- llama.cpp: MIT, `LICENSE` file in the release archive (`b12900`), quoted above.
- Qwen3-4B-Instruct-2507 and Qwen3-1.7B / Qwen3-8B: Apache License 2.0 (`LICENSE` in the Qwen repositories; GGUF quantisations by
  bartowski, same licence). Download SHA-256 of the files measured: 4B `2fde00ce…464e`, 1.7B `72c5c3cb…250b24fb`,
  8B `54fffa05…cccd`. #80 pins the full digests.
