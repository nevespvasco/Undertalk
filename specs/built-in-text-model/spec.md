# Spec: Built-in text model (download, run, manage)

- Status: done (#79 ADR, #80 download and run, #81 provider)
- Owner: —
- Related: issues #79, #80, #81 (part of #67), `docs/adr/0010-built-in-text-model.md`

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

## Done when (#81)

- [x] Provider `builtin` (`src/llm/providers.js`, group `builtin`): fixed loopback address, no key of the person's; the settings keep the address and clear any key
- [x] Local for every grant and for the AI-run ledger (`isThisComputer`; a built-in quick task is recorded as local even with a cloud main AI)
- [x] Context budget read from the running program (`/props`), the catalog's context while it is not running (it is not started to ask)
- [x] Quick-task role: `llm.quickModel = "builtin:<id>"` runs titles, term cards, rules and ordering on the built-in model while another provider does the rest
- [x] Fresh install with nothing configured and nothing answering on Ollama's address: the built-in model becomes the AI once downloaded; Ollama, a key or a subscription is never switched
- [x] Settings → AI: "Built-in (on this computer)" with its state; Setup check ready when downloaded, one click otherwise
- [x] README Quick start: Ollama is optional
- [x] Tests: `test/builtin-provider.test.js` (selection, local classification, fresh-install default, budget, quick role)

## Out of scope

- Two programs at once: only one built-in model runs at a time, so the quick role is used only when the main AI is another provider
- GPU builds; macOS and Windows verification (only Linux x64 was exercised)

## Constraints

Fixed port `11437` (the Settings → AI address must not change between runs). The key is `<data>/models/text/.key` (mode 600).
