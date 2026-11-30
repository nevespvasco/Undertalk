# Core ASR models for high-accuracy transcription (state as of late November 2026)

Reading notes for the report writer:
- I could not open the live Hugging Face Open ASR Leaderboard (JS-rendered). The October 2026 leaderboard numbers below come from two third-party blogs that quote it (apidog, 17 Nov 2026; pinggy, 15 Oct 2026). The March 2026 numbers come from the leaderboard's own paper (arXiv v4) and are primary.
- The leaderboard changed between March and October 2026: RTFx hardware moved from an A100 to an H200, and the dataset set appears to have changed (9 English sets incl. URGENT24 and "Monsoon English", "Open ASR subset" of Earnings22/VoxPopuli). **Do not compare WER or RTFx across the two snapshots.** Compare only within one snapshot.
- "Vendor" = number reported by the model's own maker. "Leaderboard" = run by the HF leaderboard harness (semi-independent: vendors often submit their own runs through the shared code).

## 1. Which models lead public leaderboards today, and with what WER/RTFx?

### Takeaway
As of the 28 Oct 2026 leaderboard update, the best open-weight models sit in a tight 5.3-6.2% average-WER band (Nemotron 3.5 Transcribe, Qwen3-ASR-1.7B, Granite Speech 5.0, Cohere Transcribe, Canary-Qwen, Parakeet TDT 0.6B), all eight places above them are closed APIs, and Whisper large-v3 has fallen to about 41st at 7.16%. Parakeet TDT 0.6B v2/v3 is within about 0.7-0.9 WER points of the top while being 7-13x faster than the speech-LLMs on the same GPU.

### Cited Findings

**Open ASR Leaderboard, English short-form, snapshot 28 Oct 2026 (read 29 Oct 2026; RTFx on NVIDIA H200) - third-party transcription of the leaderboard**
- Open-weight ranking: Nemotron 3.5 Transcribe 30B-A4B 5.33% / RTFx 462 (rank 9 overall); Qwen3-ASR-1.7B 5.40% / 819 (rank 11); IBM Granite Speech 5.0 2B 5.68% / 545 (rank 12); Cohere Transcribe (03-2026) 5.77% / 902 (rank 14); TheStage AI Whisper large-v3-turbo 5.91% / 1,177 (rank 17); Canary-Qwen 2.5B 5.94% / 862 (rank 21); Parakeet TDT 0.6B versions 5.98-6.18% (ranks 24-31); Voxtral Small 24B 6.38% (rank 35); Whisper large-v3 7.16% (rank 41). All eight models above Nemotron are closed commercial APIs. — [apidog, 17 Nov 2026](https://apidog.com/blog/best-open-source-speech-to-text-models/)
- Same leaderboard, 9 Oct 2026 update (H200): Zoom Scribe v2 Pro (closed) 4.70%; Qwen3-ASR-1.7B 5.40% / 819; Cohere Transcribe 5.77% / 902; Canary-Qwen 5.94% / 862; Granite Speech 4.1 2B 5.96% / 545; Parakeet TDT 0.6B v2 6.02% / 5,988; Parakeet TDT 0.6B v3 6.18% / 6,132; Granite Speech 5.0 470M TurboCTC 6.38% / 21,174 (highest RTFx on the board, English-only); Voxtral Small 24B 6.38% / 101; Whisper large-v3 7.16% / 470; Whisper large-v3-turbo 7.64% / 794; VibeVoice-ASR 8.16% / 216; Voxtral Mini 4B Realtime 8.44% / 103; Nemotron 3.5 ASR Streaming 0.6B 9.75% / 1,343. — [pinggy, 15 Oct 2026](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Leading open models are separated by under one WER point, and throughput varies by more than an order of magnitude; averages hide domain differences (Granite beats Nemotron on AMI: 6.96% vs 7.78%). — [apidog, 17 Nov 2026](https://apidog.com/blog/best-open-source-speech-to-text-models/)

**Open ASR Leaderboard paper v4, snapshot 27 Mar 2026 (RTFx on A100 80GB, batch 64) - primary source, older**
- English short-form avg WER / RTFx: Cohere Transcribe 5.42 / 525; Zoom Scribe v1 (closed) 5.47; Granite Speech 4.0 1B 5.52 / 280; Canary-Qwen 2.5B 5.63 / 418; Granite 3.3 8B 5.76 / 145; Qwen3-ASR-1.7B 5.76 / 148; ElevenLabs Scribe v2 (closed) 5.83; Phi-4 Multimodal 6.02 / 151; Parakeet TDT 0.6B v2 6.05 / 3,390; AssemblyAI Universal 3 Pro (closed) 6.21; Parakeet TDT 0.6B v3 6.32 / 3,330; Canary 1B 6.50 / 235; Voxtral Small 24B 6.62 / 54; CrisperWhisper 6.67 / 84; Canary 1B v2 7.15 / 749; Distil-Whisper large-v3.5 7.21 / 202; Parakeet CTC 1.1B 7.40 / 2,730; Whisper large-v3 7.44 / 146; Whisper large-v3-turbo 7.83 / 200; Omnilingual ASR LLM 7B v2 8.14 / 66; FastConformer CTC Large 8.96 / 6,400. — [Open ASR Leaderboard paper v4, 30 Mar 2026](https://arxiv.org/html/2510.06961v4)
- Long-form English avg WER / RTFx (Mar 2026): ElevenLabs Scribe v2 7.32; AssemblyAI U3 Pro 8.34; Speechmatics Enhanced 8.80; RevAI Fusion 9.54 (all closed); Cohere Transcribe 9.73 / 418; Parakeet TDT 0.6B v3 10.7 / 1,000; Whisper large-v3-turbo 11.0 / 148; Canary-Qwen 11.2 / 16.1; Whisper large-v3 11.2 / 68.6; Distil-large-v3.5 11.7 / 156; Parakeet CTC 1.1B 12.9 / 2,790; Parakeet CTC 0.6B 13.7 / 4,383. — [Open ASR Leaderboard paper v4](https://arxiv.org/html/2510.06961v4)
- Kyutai STT 2.6B-en averaged 6.40 WER at RTFx 88 and ranked 9th in the v3 (Dec 2025) table. — [Open ASR Leaderboard paper v3](https://arxiv.org/html/2510.06961v3)
- The top TDT model ranked 10th and the best CTC model 34th in March 2026; the paper notes absolute RTFx is hardware-dependent and only comparable within its own setup. — [Open ASR Leaderboard paper v4](https://arxiv.org/html/2510.06961v4)

**Model facts (model cards; vendor-reported unless noted)**
- **Nemotron 3.5 Transcribe 30B-A4B** (NVIDIA, released 28 Oct 2026): 34B total / ~4.3B active params, Mamba-2-Transformer MoE LLM plus a 600M ASR encoder and ~99M Sortformer-based speaker encoder; 40 languages; OpenMDW-1.1 (commercial use allowed); recordings up to 1 hour; needs 1x H100 80GB (BF16), or RTX 5090 with NVFP4 weights, L40S 48GB with FP8; offline only, no streaming. Vendor 9-dataset English mean 4.71% (AMI 7.81, Earnings22 subset 5.29, GigaSpeech 7.18, LS clean 1.09, LS other 2.60, SPGI 1.91, URGENT24 11.00, VoxPopuli subset 1.84). RTFx ~260-410 batched on one H100; headline 2,238x uses serving optimisations not yet open-sourced. — [Nemotron 3.5 Transcribe model card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
- **Qwen3-ASR-1.7B / 0.6B** (Alibaba, paper 29 Jan 2026): Apache-2.0; 30 languages incl. Portuguese plus 22 Chinese dialects; built on Qwen3-Omni; vendor WER LibriSpeech 1.63 / 3.38, GigaSpeech 8.45, TED-LIUM 4.50, VoxPopuli 9.15; leaderboard-harness AMI 10.56; served via vLLM; the 0.6B variant claims 2000x throughput at concurrency 128. — [Qwen3-ASR-1.7B model card](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)
- **IBM Granite Speech 5.0 2B** (released 20 Oct 2026): Apache-2.0; 16-layer Conformer encoder + Q-Former + granite-4.0-1b LLM; EN, FR, DE, ES, PT, JA; ~390k training hours; GGUF Q8_0 ~3.3 GB, Ollama, LiteRT-LM, mlx-audio builds; segments up to ~2 min, split longer audio with VAD; no timestamps. — [Granite Speech 5.0 2B model card](https://huggingface.co/ibm-granite/granite-speech-5.0-2b)
- **Granite Speech 4.1 2B** (29 Apr 2026): Apache-2.0, 6 languages; only the `-plus` variant gives word timestamps and speaker labels. **Granite Speech 5.0 470M TurboCTC**: Apache-2.0 (an `-nc` sibling is CC-BY-NC-SA), English-only, aimed at edge. — [pinggy, 15 Oct 2026](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- **Cohere Transcribe** (03-2026): 2B, FastConformer encoder + Transformer decoder, 14 languages, Apache-2.0 with gated download; no timestamps, no diarization, no automatic language detection; LibriSpeech 0.97 / 2.05, VoxPopuli 5.38. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/); [apidog](https://apidog.com/blog/best-open-source-speech-to-text-models/); [leaderboard paper v4](https://arxiv.org/html/2510.06961v4)
- **Parakeet TDT 0.6B v3** (NVIDIA, 14 Aug 2025): 0.6B, FastConformer + TDT, CC-BY-4.0, 25 European languages with automatic language detection, punctuation and capitalisation, min 2 GB RAM to load. Leaderboard English: AMI 11.31, Earnings22 11.42, GigaSpeech 9.59, LS clean 1.93, LS other 3.59, SPGI 3.97, TED-LIUM 2.75, VoxPopuli 6.14, avg 6.34, RTFx 3,333. — [Parakeet TDT 0.6B v3 model card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
- **Parakeet TDT 0.6B v2**: English-only, CC-BY-4.0, word and segment timestamps, up to 24 min per pass. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- **Canary-Qwen 2.5B** (NVIDIA, 17 Jul 2025): CC-BY-4.0, English-only, AMI 10.18, Earnings22 10.42, GigaSpeech 9.41, LS 1.60 / 3.10, SPGI 1.90, TED-LIUM 2.72, VoxPopuli 5.66, mean 5.63, RTFx 418; trained on max 40 s audio. — [Canary-Qwen 2.5B model card](https://huggingface.co/nvidia/canary-qwen-2.5b)
- **Whisper large-v3 / turbo / distil-large-v3.5** (MIT; turbo 809M, distil 756M). Short-form WER (distil-whisper's evaluation, 2025): large-v3 AMI 15.95, Earnings22 11.29, GigaSpeech 10.02, LS 2.01 / 3.91, TED-LIUM 3.86, SPGI 2.94, avg 7.14; turbo AMI 16.13, Earnings22 11.63, avg 7.25; distil-v3.5 AMI 14.63, Earnings22 11.29, avg 7.10. Distil-v3.5 is ~1.46x turbo's short-form speed. — [distil-large-v3.5 model card](https://huggingface.co/distil-whisper/distil-large-v3.5)
- Whisper large-v3-turbo cuts the decoder from 32 to 4 layers, needs ~6 GB VRAM in PyTorch, has a 574 MB q5_0 GGML build, and is not trained for translation. Artificial Analysis lists Whisper large-v3 at 4.1% on fal.ai and 10.1% on Replicate, showing how much the serving stack moves the number. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- **Voxtral Small 24B**: Apache-2.0, 8 languages, ~55 GB GPU memory (bf16). **Voxtral Mini 3B**: ~9.5 GB. **Voxtral Mini 4B Realtime**: Apache-2.0, 13 languages, delay 240 ms-2.4 s. **VibeVoice-ASR** (Microsoft, Jan 2026): MIT, 8.7B, 50+ languages, up to 60 min per pass, outputs speaker + time + text, hotwords supported. **Omnilingual ASR** (Meta, Nov 2025): Apache-2.0, 1,600+ languages, 300M-7B, standard variants cap clips at 40 s. **Moonshine**: MIT (some non-English checkpoints non-commercial), 34M-245M, CPU streaming. **Whistle** (Cactus Compute, 2 Oct 2026): Apache-2.0, 16.9 MB, 7 European languages, accuracy published only as charts. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Current runtime versions (Oct 2026): vLLM 0.31.0 (serves Qwen3-ASR, Cohere Transcribe, Granite, Voxtral, Whisper), whisper.cpp 1.9.5 (Whisper GGML, plus Parakeet via parakeet-cli), faster-whisper 1.2.1, NeMo Speech 3.0.0, sherpa-onnx 1.13.8 (Whisper, Parakeet, Moonshine, SenseVoice). A fresh `pip install faster-whisper` pulls PyAV 19, which breaks 1.2.1; pin `av<19`. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)

### Inferences
- Cohere Transcribe is 5.42% in March 2026 and 5.77% in October 2026, and Qwen3-ASR-1.7B moves the other way (5.76 to 5.40). This is consistent with a changed dataset mix or normalisation between leaderboard versions, not a model change. Rankings are only meaningful within one snapshot.
- Nemotron's vendor numbers for Earnings22 (5.29) and VoxPopuli (1.84) are far below every older model's score on those sets (10-11 and 5-6). The "(Open ASR subset)" label suggests a re-cut or cleaned test set in the newer leaderboard, so these cannot be set beside the older Parakeet/Whisper/Canary per-dataset numbers.
- For a practical shortlist the field has split into two groups: speech-LLMs of 2B-34B parameters at the top (GPU-bound), and 0.5-0.6B CTC/TDT models (Parakeet, Granite TurboCTC) less than one point behind at 10-40x the throughput.

### Gaps
- Live leaderboard not read directly; per-dataset October 2026 numbers for Qwen3-ASR, Granite 5.0, Cohere, Parakeet and Whisper were not obtainable (Granite's card publishes them only as images).
- No reliable 2026 numbers found for SenseVoice/Paraformer/FunASR, Dolphin, OWSM, Canary-1B-Flash or Moonshine on the Open ASR sets.
- Artificial Analysis speech-to-text rankings were not retrieved beyond the single Whisper data point.
- "TheStage AI Whisper large-v3 turbo" (5.91%, RTFx 1,177) is an optimised third-party build; I found no detail on what it changes or its licence.

## 2. Speech-LLM models vs transducer/CTC/encoder-decoder on conversational meeting audio vs read speech

### Takeaway
On read speech every modern model is at 1-2% (clean) and 2-4% (other), so the choice barely matters; the gap opens on meetings, where the newest speech-LLMs reach about 7-8% on AMI against 10-11% for Parakeet/Canary-Qwen/Qwen3-ASR and about 15-16% for Whisper large-v3. On long-form audio, however, the older speech-LLMs lose their lead and a 0.6B TDT model matches or beats them.

### Cited Findings
- AMI vs LibriSpeech test-clean, by model (sources and dates differ; see notes above):
  - Granite Speech 5.0 2B (speech-LLM): AMI 6.96 (leaderboard, Oct 2026). — [apidog](https://apidog.com/blog/best-open-source-speech-to-text-models/)
  - Nemotron 3.5 Transcribe (speech-LLM): AMI 7.81, LS clean 1.09, LS other 2.60 (vendor, Oct 2026). — [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
  - Canary-Qwen 2.5B (speech-LLM): AMI 10.18, Earnings22 10.42, LS 1.60 / 3.10 (2025). — [Canary-Qwen card](https://huggingface.co/nvidia/canary-qwen-2.5b)
  - Qwen3-ASR-1.7B (speech-LLM): AMI 10.56, LS 1.63 / 3.38 (early 2026). — [Qwen3-ASR card](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)
  - Parakeet TDT 0.6B v3 (transducer): AMI 11.31, Earnings22 11.42, LS 1.93 / 3.59 (2025). — [Parakeet v3 card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
  - Whisper large-v3 (encoder-decoder): AMI 15.95, Earnings22 11.29, LS 2.01 / 3.91; turbo AMI 16.13; distil-large-v3.5 AMI 14.63 (2025). — [distil-large-v3.5 card](https://huggingface.co/distil-whisper/distil-large-v3.5)
- Leaderboard authors' conclusion (Mar 2026): Conformer/FastConformer encoders with Transformer or LLM decoders give the best English short-form WER; CTC and TDT decoders are much faster but less accurate. — [Open ASR Leaderboard paper v4](https://arxiv.org/html/2510.06961v4)
- CTC and TDT decoders deliver roughly 10-100x higher throughput for slightly higher error, and are suggested for meetings, lectures and podcasts in batch. — [HF blog, 21 Nov 2025](https://huggingface.co/blog/open-asr-leaderboard)
- Long-form reverses the picture for first-generation speech-LLMs: Canary-Qwen scores 11.2% at RTFx 16.1 on long-form, behind Parakeet TDT v3 (10.7%, RTFx 1,000) and level with Whisper large-v3 (11.2%); closed APIs lead by a clear margin (7.3-9.5%). — [Open ASR Leaderboard paper v4](https://arxiv.org/html/2510.06961v4)
- Canary-Qwen was trained on clips of at most 40 s and 1024 tokens; accuracy may degrade beyond that. Granite Speech 5.0 is specified for segments up to ~2 min. — [Canary-Qwen card](https://huggingface.co/nvidia/canary-qwen-2.5b); [Granite 5.0 card](https://huggingface.co/ibm-granite/granite-speech-5.0-2b)
- Nemotron 3.5 is the first open speech-LLM built for hour-long input: long-form mean 10.98% (CORAAL 13.39, Earnings21 7.57, Earnings22 11.99) vs 13.37% for Parakeet TDT v3 on the same vendor benchmark, processed in 55-minute chunks with 5 s overlap. — [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
- Real meeting conditions (vendor, speaker-attributed cpWER, which includes speaker errors): AMI headset 10.29%, AMI single distant mic 17.34%, NOTSOFAR-1 headset 14.94%, NOTSOFAR-1 single-channel distant 25.91%, CALLHOME 11.50%, Mixer 6 14.80%; mean 15.80% vs 16.83% for DiCoW v3.3 + DiariZen. — [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
- Noise robustness: Parakeet v3 average WER rises from 6.34 (clean) to 7.12 at 10 dB, 8.23 at 5 dB, 11.66 at 0 dB, 19.88 at -5 dB (MUSAN). Canary-Qwen on LibriSpeech clean with white noise: 2.41 at 10 dB, 4.08 at 5 dB, 9.83 at 0 dB, 30.60 at -5 dB. Qwen3-ASR vendor internal sets: 16.07 on accented English dialogue, 16.17 on "ExtremeNoise". — [Parakeet v3 card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3); [Canary-Qwen card](https://huggingface.co/nvidia/canary-qwen-2.5b); [Qwen3-ASR card](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)
- Benchmark over-fitting warning: an August 2026 study found 6 of 11 models omitted a word that the reference transcript had left out; the recommendation is to test ~50 clips of your own audio. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- A May 2026 position paper argues state-of-the-art ASR claims need stronger evidence than leaderboard averages. — [arXiv 2605.17273](https://arxiv.org/pdf/2605.17273)

### Inferences
- The distant-microphone penalty is large even for the best model: Nemotron's cpWER goes from 10.3% (headset) to 17.3% (single distant mic) on AMI and from 14.9% to 25.9% on NOTSOFAR-1. Leaderboard "AMI" scores in the 7-16% range should be read as close-talk numbers; a laptop microphone in a room will be worse.
- Whisper's weakness is specifically conversational: it is within 0.1-0.5 points of Parakeet on LibriSpeech and Earnings22 but about 4.6 points worse on AMI.
- Speech-LLM gains on meetings come with length limits (40 s, 2 min) for all but Nemotron and VibeVoice-ASR, so in practice they need VAD segmentation, and their quality then depends on the segmenter.

### Gaps
- No CHiME-6/7/8 single-model WER found for the current open models.
- No independent (non-vendor) replication of Nemotron 3.5's meeting or long-form numbers yet; the model is one month old.
- Per-dataset AMI/Earnings22 for Cohere Transcribe and Granite 5.0 Earnings22 not found in text form.

## 3. Accuracy/speed trade-offs for CPU-only and on-device use

### Takeaway
The realistic CPU-class choices are Parakeet TDT 0.6B (int8 ONNX, roughly 18-30x real time on a desktop CPU), Whisper turbo/distil through whisper.cpp or faster-whisper, and the tiny streaming models (Moonshine, Whistle); int8 quantisation costs essentially no accuracy when done properly. The top speech-LLMs are GPU-only, except Granite Speech 5.0 2B, which ships ~3 GB quantised builds.

### Cited Findings
- int8 ONNX quantisation is close to lossless: on NVIDIA's 0.6B streaming model, FP32 ONNX 8.03% WER vs int8 8.01% at 48% smaller size (2.47 GB to 1.28 GB); int4 costs ~0.17 points for a 73% size cut (0.67 GB); quantised variants ran slightly faster than FP32 on CPU (RTFx ~7.2 on a 32-core AMD EPYC 7V12). A pitfall: integer-arithmetic ConvInteger/MatMulInteger execution degraded WER to 10.14%. — [Microsoft CoreAI, arXiv 2604.14493, 16 Apr 2026](https://arxiv.org/html/2604.14493v1)
- Parakeet TDT 0.6B v3 int8 via ONNX Runtime: RTF ~0.054 (about 18x real time) on the project's benchmark set, ~29.7x on an Intel i7-12700KF (third-party project's own numbers). — [parakeet-tdt-0.6b-v3-fastapi-openai](https://github.com/groxaxo/parakeet-tdt-0.6b-v3-fastapi-openai)
- sherpa-onnx documents int8 NeMo transducer (Parakeet) models and targets Android, iOS and Raspberry Pi; it also runs Whisper, Moonshine and SenseVoice. — [sherpa-onnx NeMo transducer docs](https://csukuangfj.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html); [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Parakeet runs outside NeMo through sherpa-onnx, parakeet-mlx (Apple Silicon) and whisper.cpp's parakeet-cli; it is not served by vLLM. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Whisper large-v3-turbo on whisper.cpp: 0.85 s for an 11 s clip on an M3 Pro (warm); q5_0 GGML file is 574 MB. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Using Parakeet offline models in a chunked/streaming fashion is costly: Parakeet TDT v3 goes from 6.32% (batch) to 12.83% at a 2.4 s delay, a 1.7-2.0x degradation, whereas a cache-aware streaming model degrades only 1.03x (7.28% at 0.56 s delay). — [arXiv 2604.14493](https://arxiv.org/html/2604.14493v1)
- Granite Speech 5.0 2B has GGUF Q8_0 (~3.3 GB), Ollama (3.2 GB), LiteRT-LM (2.8 GB) and mlx-audio builds and can run on CPU via transformers. — [Granite 5.0 card](https://huggingface.co/ibm-granite/granite-speech-5.0-2b)
- Small CPU streaming models: Moonshine tiny v2 reaches first token in 22.8 ms on an M4 Pro; Whistle 11.1 ms vs 73.2 ms for Whisper base. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Moonshine v2 (Feb 2026) is a streaming-encoder design for latency-critical on-device use. — [Moonshine v2 paper](https://arxiv.org/html/2602.12241v1)
- Distil-Whisper chunked decoding (25 s chunks) is up to 9x faster than sequential decoding; sequential is up to 0.5% WER more accurate. — [distil-large-v3.5 card](https://huggingface.co/distil-whisper/distil-large-v3.5)
- Nemotron 3.5 Transcribe has a GGML runtime that works on native Windows, but its smallest supported GPU configuration is an RTX 5090 with NVFP4 weights. — [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)

### Inferences
- For a CPU-only desktop app, Parakeet TDT 0.6B v3 int8 is the best accuracy-per-second option found: it is ~1 point better than Whisper large-v3 on the leaderboard average, ~4.6 points better on AMI, and an order of magnitude faster on the same hardware class.
- The gap between the best GPU model and Parakeet on meeting audio (about 7-8% vs 11% AMI) is the price of staying on CPU; Granite Speech 5.0 2B quantised is the only top-tier model that is plausibly runnable locally without a large GPU, but no CPU speed figure was found for it.

### Gaps
- No matched-hardware benchmark found comparing sherpa-onnx Parakeet int8, whisper.cpp large-v3-turbo and faster-whisper int8 on the same CPU. The numbers above are from different machines and are not comparable to each other.
- No published CPU RTF for Granite Speech 5.0 2B GGUF, Granite 5.0 TurboCTC 470M, or Qwen3-ASR-0.6B.
- No CoreML-specific accuracy/speed figures retrieved; no runtime RAM figures (only on-disk sizes).

## 4. Multilingual coverage and quality, including European Portuguese

### Takeaway
Portuguese is well served (3-6% WER on public benchmarks) by Nemotron 3.5, Voxtral, Whisper large-v3, Cohere Transcribe, Parakeet v3, Granite and Qwen3-ASR, but almost every public Portuguese test set is Brazilian, so there is no trustworthy European Portuguese number for any model. Parakeet TDT v3 is the one model whose card says its Portuguese training data is European.

### Cited Findings
- Multilingual track, Portuguese WER (Mar 2026; the track covers only DE, FR, IT, ES, PT): ElevenLabs Scribe v2 2.83 (closed); AssemblyAI U3 Pro 3.63 (closed); Voxtral Small 24B 4.40; Whisper large-v3 4.96; Speechmatics 4.97 (closed); Phi-4 Multimodal 5.12; Omnilingual LLM 7B v2 5.18; Cohere Transcribe 5.60; Parakeet TDT v3 6.16; Qwen3-ASR-1.7B 6.29; Canary 1B v2 6.33. Five-language averages: Voxtral Small 3.70, Cohere 3.83, Phi-4 4.41, Canary 1B v2 4.60, Whisper large-v3 4.81, Parakeet v3 4.81 (RTFx 1,720 vs 111 for Whisper), Qwen3-ASR 5.11. — [Open ASR Leaderboard paper v4](https://arxiv.org/html/2510.06961v4)
- Parakeet TDT v3 Portuguese (vendor): FLEURS 4.76, MLS 7.50, CoVoST 3.96. The card states its training data uses European Portuguese while most benchmarks use Brazilian Portuguese, which may partly explain differences. — [Parakeet v3 card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
- Parakeet v3 quality varies widely across its 25 languages: FLEURS WER 3.00 (it), 3.45 (es), 4.76 (pt), 5.04 (de), 5.15 (fr), but 18.41 (da), 20.70 (el), 22.84 (lv), 24.03 (sl). — [Parakeet v3 card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
- Nemotron 3.5 Transcribe lists "Portuguese (Portugal, Brazil)" as one "Leading" entry: FLEURS 3.01, CoVoST2 3.01, multilingual leaderboard mean 4.06; 7-language leaderboard mean 4.62 vs 6.49 for Qwen3-ASR-1.7B (vendor). It does not report European Portuguese separately. Norwegian is nominally supported but scores 63.76% on FLEURS. — [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
- A community Portuguese fine-tune of Parakeet v3 reports Common Voice 17 WER falling from 15.86% to 10.71% (variant of the test data not stated). — [desert-ant-labs/voz](https://huggingface.co/desert-ant-labs/voz)
- Coverage: Whisper 99 languages; Omnilingual ASR 1,600+; Qwen3-ASR 30 + 22 Chinese dialects; Nemotron 40; Parakeet v3 and Canary 1B v2 25 European; Cohere 14; Voxtral Small 8; Granite 6 (EN, FR, DE, ES, PT, JA). — [leaderboard paper v4](https://arxiv.org/html/2510.06961v4); [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Among open models, broader language coverage tends to cost English accuracy (Parakeet v3 vs v2: 6.32 vs 6.05; Canary 1B v2 vs 1B: 7.15 vs 6.50). Models with 1,000+ languages trail language-specific encoders. — [leaderboard paper v4](https://arxiv.org/html/2510.06961v4); [HF blog, Nov 2025](https://huggingface.co/blog/open-asr-leaderboard)
- Qwen3-ASR language identification averages 97.9% vs 94.1% for Whisper large-v3 (vendor). Cohere Transcribe has no automatic language detection. — [Qwen3-ASR card](https://huggingface.co/Qwen/Qwen3-ASR-1.7B); [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)

### Inferences
- A Common Voice Portuguese WER of 15.86% for stock Parakeet v3 against 4-7% on FLEURS/MLS/CoVoST shows how far read-benchmark numbers sit from crowd-sourced audio in the same language.
- For European Portuguese the only sound approach is a small in-house test set; the published Portuguese ranking (Voxtral, Whisper large-v3 ahead of Parakeet v3) may not hold for pt-PT given Parakeet's stated training bias towards it.

### Gaps
- No public benchmark result isolating European Portuguese found for any model.
- No Portuguese conversational/meeting WER found for any model.
- October 2026 multilingual-track table (now apparently 7 languages) not retrieved.

## 5. Word-level timestamps: native vs forced alignment

### Takeaway
Parakeet TDT gives word, segment and character timestamps natively from the transducer; Whisper gives segment timestamps natively and needs cross-attention DTW (CrisperWhisper) or an external aligner (WhisperX) for words; most speech-LLMs give none and need a separate aligner, with Nemotron 3.5 and Granite 4.1 `-plus` as exceptions.

### Cited Findings
- Parakeet TDT 0.6B v3: word, segment and character timestamps enabled by default. — [Parakeet v3 card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
- A converted Parakeet v3 build measured word starts off by 83 ms and ends by 95 ms on average against a forced aligner (English evaluation, third party). — [desert-ant-labs/voz](https://huggingface.co/desert-ant-labs/voz)
- Whisper / Distil-Whisper: `return_timestamps=True` returns segment-level timestamps. — [distil-large-v3.5 card](https://huggingface.co/distil-whisper/distil-large-v3.5)
- WhisperX produces word timestamps by forced phoneme alignment (wav2vec2) after Whisper transcription. — [WhisperX paper](https://www.arxiv.org/pdf/2303.00747)
- CrisperWhisper (2024) improves word timing by adjusting the tokenizer and applying DTW to decoder cross-attention; it scored best on segmentation metrics in clean and noisy conditions, and WhisperX degraded more under noise, attributed to wav2vec2's weaker noise robustness. — [CrisperWhisper paper](https://arxiv.org/html/2408.16589v1)
- CrisperWhisper 2.0 (vendor-reported, not independently verified): mean absolute word-boundary error on TIMIT 29.6 ms vs WhisperX 64.8 ms, NeMo forced aligner 60.0 ms, Canary 85.5 ms; ~41 ms claimed on conversational speech. — [CrisperWhisper 2.0 card](https://huggingface.co/nyralabs/CrisperWhisper2.0_large)
- Qwen3-ASR needs the separate Qwen3-ForcedAligner-0.6B: 11 languages, up to 5 minutes of speech, average alignment error 42.9 ms (MFA-labelled), 52.9 ms (concatenated 300 s audio), 32.4 ms (human-labelled) (vendor). Not available in streaming mode. — [Qwen3-ASR card](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)
- Nemotron 3.5 Transcribe: word timestamps from bundled CTC heads, returned with speaker tags; not available with DFlash2 speculative decoding; one recording per request. No accuracy figure published. — [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
- No timestamps: Cohere Transcribe, Granite Speech 5.0 2B (only Granite 4.1 `-plus` has word timestamps and speaker labels). Canary-Qwen's card does not mention timestamps. VibeVoice-ASR outputs speaker, time and text. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/); [Granite 5.0 card](https://huggingface.co/ibm-granite/granite-speech-5.0-2b); [Canary-Qwen card](https://huggingface.co/nvidia/canary-qwen-2.5b)

### Inferences
- Parakeet's ~80-95 ms word-boundary error is adequate for assigning words to diarization turns but coarser than a good forced aligner (30-65 ms). Where precise speaker-boundary assignment matters, a forced-alignment pass still helps.
- Whether Qwen3-ForcedAligner's 11 languages include Portuguese was not confirmed; if not, timestamps for Portuguese from Qwen3-ASR would need a different aligner.

### Gaps
- No independent benchmark found comparing native Parakeet TDT timestamps with WhisperX and CrisperWhisper on the same data.
- No timestamp accuracy figures for Portuguese or for noisy meeting audio.

## 6. Known limitations: hallucination, short utterances, long-form chunking, context/hotword biasing

### Takeaway
Hallucination on silence and non-speech is best documented for Whisper but is not unique to it: speech-LLMs hallucinate more relative to their WER than encoder-only models, and even the newest (Nemotron, Cohere) carry explicit warnings; a VAD in front of the recogniser remains standard. Prompt-based hotword biasing is now a clear advantage of the speech-LLM class (Granite, Nemotron, VibeVoice), while long-form handling is the main practical differentiator between models.

### Cited Findings
**Hallucination**
- Long-form Whisper decoding shows three recurring failures: silence-region hallucination, repetition loops and content omission. Whisper-CD (March 2026), a training-free contrastive decoding method using an all-zero silent input as the negative, cuts WER by up to 24.3 points on CORAAL. — [Whisper-CD, arXiv 2603.06193](https://arxiv.org/html/2603.06193)
- "Careless Whisper" found 1.4% of audio segments yielded a hallucinated sequence in its AphasiaBank test data. — [Careless Whisper, arXiv 2402.08021](https://arxiv.org/pdf/2402.08021.pdf)
- Silence injection amplifies Whisper's accent bias up to 4.64x through demographically selective hallucination; hallucination type depends on architecture (April 2026). — [arXiv 2604.21276](https://arxiv.org/html/2604.21276v1)
- WER hides hallucination. WER / hallucination-error-rate pairs: on LibriSpeech, whisper-large-v3 2.2 / 0.3, wav2vec2 6.5 / 0.0, Qwen2-Audio 2.0 / 0.7; on medical conversation (Primock57), whisper-large-v3 19.2 / 4.5, Qwen2-Audio 25.5 / 22.8, SeamlessM4T 44.5 / 27.4. Encoder-only models have the lowest hallucination-to-WER ratio; hallucination correlates strongly with distribution shift (0.91); white noise raises WER and hallucination ~142% for Whisper/Seamless, pitch/time changes ~242%. (June 2025; covers older speech-LLMs only.) — [arXiv 2502.12414](https://arxiv.org/html/2502.12414v2)
- Cohere Transcribe is "eager to transcribe, even non-speech sounds", so a VAD is recommended. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/)
- Nemotron 3.5: rare generation loops can occur and a post-processing guardrail is recommended; errors include hallucinated speech, wrong language choice and speaker attribution errors; supplied context can push output towards incorrect terms. — [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
- Canary-Qwen emits 138.1 characters per minute on 48 hours of MUSAN non-speech audio (vendor's hallucination-on-noise metric). — [Canary-Qwen card](https://huggingface.co/nvidia/canary-qwen-2.5b)
- IBM states that whether smaller models hallucinate more "remains uncertain"; Granite ignores malformed prompts and falls back to transcription. — [Granite 5.0 card](https://huggingface.co/ibm-granite/granite-speech-5.0-2b)

**Short utterances and vocabulary**
- Parakeet v3 is "not recommended for word-for-word or incomplete sentences" because accuracy depends on context, and words absent from training data are unlikely to be recognised. — [Parakeet v3 card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
- Canary-Qwen is English-only and may spuriously transcribe other languages. — [Canary-Qwen card](https://huggingface.co/nvidia/canary-qwen-2.5b)

**Long-form strategies and limits**
- Parakeet TDT v3: up to 24 min in one pass with full attention (A100 80GB), up to 3 hours with local attention (`att_context_size=[256, 256]`). — [Parakeet v3 card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
- Whisper: 30 s receptive field; sequential decoding (with `condition_on_prev_tokens=False`) vs 25 s chunked decoding, up to 0.5% WER apart and up to 9x apart in speed. Long-form WER (sequential, 2025): turbo Earnings21 9.84, Earnings22 13.32, Rev16 12.82, TED-LIUM 3.07. — [distil-large-v3.5 card](https://huggingface.co/distil-whisper/distil-large-v3.5)
- Per-model caps: Canary-Qwen 40 s; Omnilingual standard variants 40 s; Granite 5.0 ~2 min (VAD split advised); Qwen3-ForcedAligner 5 min; VibeVoice-ASR 60 min; Nemotron 3.5 1 hour / 65,536 tokens (55-minute chunks with 5 s overlap beyond that). — [Canary-Qwen card](https://huggingface.co/nvidia/canary-qwen-2.5b); [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/); [Granite 5.0 card](https://huggingface.co/ibm-granite/granite-speech-5.0-2b); [Qwen3-ASR card](https://huggingface.co/Qwen/Qwen3-ASR-1.7B); [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
- The leaderboard authors list domain fine-tuning, context size, chunking strategy and disfluency handling as possible (unconfirmed) reasons closed systems lead on long-form. — [leaderboard paper v4](https://arxiv.org/html/2510.06961v4)

**Context / hotword biasing**
- Granite Speech 5.0: keyword lists of up to 2,000 entries passed in the prompt ("Keywords: ..."); F1 gains reported only as images. — [Granite 5.0 card](https://huggingface.co/ibm-granite/granite-speech-5.0-2b)
- Nemotron 3.5: context terms in the prompt. ContextASR-Bench WER 3.33 to 1.71 with fine context (named-entity WER 12.21 to 2.20); Contextual Earnings22 12.54 to 9.58 with local context, keyword F1 73.01 to 97.09. — [Nemotron card](https://huggingface.co/nvidia/nemotron-3.5-transcribe-30b-a4b)
- VibeVoice-ASR supports hotwords. Qwen3-ASR's card does not mention context biasing. — [pinggy](https://pinggy.io/amp/blog/best_open_source_self_hosted_speech_to_text_models/); [Qwen3-ASR card](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)

### Inferences
- CTC/TDT models (Parakeet) are structurally less prone to fluent invented text than autoregressive decoders, consistent with the encoder-only result above, but I found no 2026 study measuring Parakeet's hallucination rate directly; treat this as likely, not proven.
- For a CPU pipeline built on Parakeet, vocabulary biasing is the weak point: no prompt mechanism exists, and the card warns unseen words are unlikely to be recognised. Whisper's `initial_prompt` and the speech-LLMs' keyword prompts are the alternatives, at higher compute cost.

### Gaps
- No source retrieved on Parakeet/NeMo hotword boosting (e.g. phrase boosting in decoding) or on sherpa-onnx hotword support for transducers; I could not confirm current support.
- No head-to-head silence-hallucination comparison of Whisper vs Parakeet vs 2026 speech-LLMs found.
- Whisper `initial_prompt` behaviour, faster-whisper VAD filter defaults and WhisperX batching details were not sourced in this pass.
- The August 2026 "benchmark fitting" study is cited only second-hand via pinggy; the original was not located.
