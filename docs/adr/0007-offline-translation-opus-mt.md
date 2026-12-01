# 0007: No bundled machine-translation model (Opus-MT) for now

- Status: accepted (2026-12-01)
- Related: issue #86, `spikes/opus-mt/`, `docs/plans.md` § E, `src/llm/translate.js`

## Context

Translation (`src/llm/translate.js`) uses the AI server the user configured, local or remote. `docs/plans.md` named an optional local machine-translation model as a later option: Opus-MT/Marian through onnxruntime, so a transcript could be translated with no LLM, faster and on weaker machines. NLLB was ruled out (CC BY-NC).

The spike (`spikes/opus-mt/README.md`) ran Opus-MT through `@huggingface/transformers` on top of onnxruntime-node 1.31.1 on 40 English and 23 Portuguese lines and compared it with `qwen3:8b` through ollama.

- **onnxruntime is already there.** `onnxruntime-node` 1.31.1 is an app dependency (the owned speaker pipeline runs segmentation with it) and `electron-builder.yml` already packages it per OS. Reusing sherpa-onnx's bundled onnxruntime is not possible: it is loaded inside `sherpa-onnx.node`, with no API to run another model. So the runtime cost per OS is zero; the cost is the JavaScript around it: a SentencePiece tokenizer for Marian and a decode loop (transformers.js is Apache-2.0 but pins its own onnxruntime-node; it works with an `overrides` entry to 1.31.1, but is a large new dependency).
- **Size and memory.** Small Marian models: 113 MB each, int8, per direction and per language family; about 350-570 ms per line on a 32-thread desktop CPU; the process held 0.7-0.8 GB. The dedicated big en→pt model: 516 MB, 1.5 GB, 620 ms. Speed was no better than the local LLM on a machine with a GPU; weaker machines were not measured.
- **Quality for Portuguese is the problem.** The multilingual small `en-ROMANCE` model produced a mix of Spanish, Catalan and Italian for English→Portuguese. The dedicated tc-big en→pt model is fluent but Brazilian-leaning with no European Portuguese option. pt→en with the small model is decent but dropped a name, mistranslated "ata", and mangled "Undertalk". None of the models keeps a glossary term or a name as written; the LLM path does, which is a feature just shipped (#113).
- **Coverage.** One model per direction (or family). Several chosen target languages and "translate to any language" (what the note page offers today) would mean a download per pair; the only dedicated en→pt model found as ONNX is a third-party export.
- **Licences.** Helsinki-NLP model cards on Hugging Face, as read on 2026-12-01: `opus-mt-tc-big-en-pt` "license: cc-by-4.0"; `opus-mt-ROMANCE-en` and `opus-mt-en-ROMANCE` "license: apache-2.0" (the issue said CC BY 4.0 for all of them). CC BY 4.0 requires attribution, which the app could show in Settings and its licence notices. The ONNX exports used (Xenova, Douglasrambo) repeat the same licences. Libraries: transformers.js Apache-2.0, onnxruntime-node MIT.
- **Supply chain.** The ONNX files come from third-party Hugging Face accounts. Shipping would mean doing and publishing our own export with pinned hashes, as `scripts/fetch-models.js` does for the speech models.

## Decision

Do not ship a local machine-translation model now. Translation stays on the configured AI server; a user without a cloud model can point it at a local one (ollama or llama.cpp), which covers every language pair, honours the glossary and names, and was as fast as Marian in the spike on a GPU.

## Consequences

- No new dependency, download, migration or packaging change. `docs/plans.md` says why and when to look again.
- Revisit when one of these changes: (a) a measured need on CPU-only machines where a local LLM is too slow to translate live; (b) a multilingual MT model with European Portuguese and a way to protect terms (placeholders or constrained decoding) at a small size; (c) real PT-PT meeting transcripts (#82) to measure against, with reference translations, instead of reading outputs by hand. A follow-up issue is not opened: the build plan would be `scripts/fetch-models.js` entries, a JS tokenizer plus decode module behind the same interface `Translator` uses for the LLM, term protection, and attribution in the licence notices.
- The spike code stays in `spikes/opus-mt/` with its raw outputs so the comparison can be repeated.
