# Spike: offline translation with Opus-MT (Marian) through onnxruntime

Answers issue #86; the decision is `docs/adr/0007-offline-translation-opus-mt.md`. Not part of the app: its own `package.json`, nothing imports it.

```bash
cd spikes/opus-mt
npm install                      # @huggingface/transformers 3.7.6; the override pins onnxruntime-node to the app's 1.31.1
node bench.mjs --dtype q8        # en->pt and en->es (Xenova/opus-mt-en-ROMANCE), pt->en (Xenova/opus-mt-ROMANCE-en); also asks ollama qwen3:8b
node bench.mjs --only en-pt-big  # Helsinki-NLP/opus-mt-tc-big-en-pt as exported by Douglasrambo/opus-mt-tc-big-en-pt-onnx
```

Needs `.eval/data/libri-call` (`node eval/prepare.js`) and, for the LLM column, ollama with `qwen3:8b` (skip it with `--no-llm`). Model files are downloaded into `cache/` (git-ignored). `results-*.json` hold every source line, the Marian output and the LLM output.

## Lines

- English: 40 sentences from the libri-call reference (read LibriSpeech prose, lower-cased and capitalised like a recognizer's lines). AMI's server answered HTTP 503 on 2026-12-01, so the meeting-style English lines of `eval/README.md` were not available. These sentences are literary, so they are harder than meeting talk.
- Portuguese: 13 lines of the written PT dialogues in `eval/naming-transcripts.json` (invented) and 10 hand-written meeting lines. No real PT-PT meeting transcript exists in the repo yet (issue #82).

## Measured (2026-12-01, Linux x64, 32 threads, int8 `*_quantized.onnx`, greedy, one line at a time, warm)

| Pair | Model | Median per line | Load | Process RSS after | Model files (int8) |
|---|---|---|---|---|---|
| en→pt | opus-mt-en-ROMANCE, `>>pt_PT<<` | 568 ms | 1.0 s | 767 MB | 113 MB |
| pt→en | opus-mt-ROMANCE-en | 347 ms | 19.5 s (first download) | 676 MB | 113 MB |
| en→es | opus-mt-en-ROMANCE, `>>es<<` | 483 ms | 0.4 s | 778 MB | 113 MB |
| en→pt | opus-mt-tc-big-en-pt (`>>por<<`) | 619 ms | (download 117 s) | 1,559 MB | 516 MB |
| same lines | ollama qwen3:8b, no thinking, 76 % on an RTX 3070 Ti | 0.5-1.1 s | already loaded | (8 GB model) | 5.2 GB |

RSS is the whole Node process, so it includes the runtime (about 150-250 MB) and, for the small models, was measured after earlier pairs had run in the same process. The LLM ran mostly on a GPU; on a CPU-only laptop it would be several times slower, and the Marian numbers on a weaker CPU were not measured either.

## Quality (read by hand, no reference translations)

- **en→es** (small model): fluent, a few literal slips (`"restorative"` → *refrigerante*). Usable.
- **en→pt with the multilingual small model: not usable.** With `>>pt_PT<<` the output mixes Spanish, Catalan and Italian ("papà amante marido", "compuso un gosit per ella", "o coraèr … virginitè"); every one of the first 12 lines had foreign or invented words. The multilingual `en-ROMANCE` model is simply weak for Portuguese.
- **en→pt with the dedicated tc-big model**: fluent and about as good as the LLM on these lines, with Brazilian choices ("seu", "presidiário"); no way to ask for European Portuguese (the card lists one `por` target).
- **pt→en** (small model): good on short meeting lines, but a person's name was dropped for a pronoun ("Marta … she" → "her"), "ata" became *binder*, "Undertalk" became *The Under-Tall's*, "tu marcas" → *you'll mark*. The LLM kept names and the product name and picked *minutes*.
- Neither Marian model can be told to keep a glossary term or a name as written (the LLM path already can: `src/llm/translate.js`).
