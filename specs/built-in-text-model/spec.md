# Spec: Built-in text model (download, run, manage)

- Status: in progress (#80 done; the "Built-in" provider is #81)
- Owner: —
- Related: issues #79, #80, #81 (part of #67), `docs/adr/0007-built-in-text-model.md`

## Goal

A text model Undertalk can download, run and remove by itself, so summaries and notes work with no external AI server. #80 is the
download, the process and the Setup/Models page; using it as an AI provider is #81.

## Done when (#80)

- [x] Catalog (`src/llm/builtin/catalog.js`) with size, licence, RAM needed and a one-line reason; shown in Settings → Models & performance
- [x] Download resumable (`.part` + Range), verified by pinned SHA-256, stored under `<data>/models/text`; removing the last model also removes the program, so the disk is freed
- [x] The program starts on first use, stops after idle (`textAi.keepReady`: always / recent / never), and is not started without the memory for it (more while recording)
- [x] Setup check: "AI server" offers a one-click download of the built-in model next to the Ollama commands
- [x] "Measure the built-in AI" times it (tokens/s) and keeps the result next to the model
- [x] Listens on `127.0.0.1` only, with a secret key on every request, so a request with a foreign `Host`/`Origin` is answered 401
- [x] Tests use a fake program and a local file server; no network in `node --test` (`test/builtin-text-ai.test.js`)
- [x] Error behaviour: unsupported system 412, not downloaded / low memory / port busy say what to do
- [x] Loading behaviour: download progress bar in Setup and in the Models page

## Out of scope

- Using the model as the AI provider, the context budget from the server, quick-model role: #81
- GPU builds; macOS and Windows verification (only Linux x64 was exercised)

## Constraints

Fixed port `11437` (the Settings → AI address must not change between runs). The key is `<data>/models/text/.key` (mode 600).
