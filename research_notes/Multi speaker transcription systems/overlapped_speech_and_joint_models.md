# Overlapped / concurrent speech and speaker-attributed ASR (state as of late Nov 2026)

Reading notes for the writer:
- Metric glossary used below: **cpWER** = concatenated minimum-permutation WER (speaker-attributed, penalises wrong speaker); **tcpWER** = time-constrained cpWER (also penalises wrong timing; collar usually 5 s); **ORC-WER / tcORC-WER** = speaker-agnostic WER (words right, speaker ignored); **uWER** = utterance-wise WER; **cpCER** = character version (Mandarin).
- "SC" = single-channel (one mono recording), "MC" = multi-channel (microphone array). "Oracle" = ground-truth diarization given to the system; "real" = diarization estimated by a model.
- Items marked "(search snippet only)" come from a search-result summary and were not read in the primary source; treat as lower confidence.
- Numbers from different papers are not directly comparable (different test subsets, collars, text normalisation).

## 1. Source separation + ASR (CSS, TF-GridNet, PixIT / pyannote speech-separation-ami, target-speaker extraction): does it help or hurt on real meetings?

### Takeaway
Separation-then-ASR gives real but modest gains on single-channel real meetings (about 14-19% relative cpWER on AMI-SDM with PixIT, most of it from better speaker attribution, only 3.5-5.4% relative on speaker-agnostic WER for Whisper), and in the CHiME-8 NOTSOFAR-1 challenge the CSS-first pipelines lost to diarization-first pipelines. Known artifacts are cross-talk leakage, mixed speech inside "separated" streams, hallucination on silent separated channels, and stitching errors across short windows.

### Cited Findings
- PixIT (Kalda et al., 2024; pyannote) trains diarization and separation jointly on real single-channel meeting data. On AMI-SDM (SC, real diarization, no ASR fine-tuning), cpWER with Whisper large-v2: 38.3% (pyannote 3.1 diarization + ASR on mixture) -> 35.7% (PixIT diarization) -> 31.7% (ASR on PixIT separated sources, -17.2% relative). Whisper small.en 39.6 -> 33.9; medium.en 38.8 -> 32.8; NeMo Conformer-large 48.9 -> 39.4 (-19.4%). — [PixIT, arXiv 2403.02288](https://arxiv.org/html/2403.02288v2)
- Same paper, speaker-agnostic uWER on AMI-SDM, original audio vs separated: Whisper large-v2 35.4 -> 33.8 (-4.5%), medium.en 37.1 -> 35.1 (-5.4%), small.en 37.6 -> 36.3 (-3.5%), NeMo Conformer 49.3 -> 41.6 (-15.6%). So for Whisper, separation adds little to the words themselves; the gain is mostly in who-said-what. — [PixIT, arXiv 2403.02288](https://arxiv.org/html/2403.02288v2)
- On AliMeeting channel 1 (SC, Mandarin, much more overlap), cpCER with Whisper large-v2: 65.1% (pyannote 3.1) -> 48.3% (PixIT separation), -25.8% relative; the authors attribute the larger gain to the higher overlap. — [PixIT, arXiv 2403.02288](https://arxiv.org/html/2403.02288v2)
- PixIT artifacts and limits: without WavLM features and without leakage removal, cpWER was 50.1% (29.1% worse than baseline) because cross-talk leaks into the other speaker's stream and gets transcribed twice; zeroing a source when its speaker is inactive brings it to 36.2%, and adding WavLM to 32.8%. The model handles at most 3 simultaneous speakers per 5 s window (authors: under 1% of 5 s windows have more than three), uses 5 s windows with 500 ms step, and stitches windows by clustering speaker embeddings, which is threshold-sensitive. Settings tuned for cpWER raise missed speech (DER 25.3% vs 17.7% when tuned for DER on AMI-SDM). — [PixIT, arXiv 2403.02288](https://arxiv.org/html/2403.02288v2)
- The released pipeline `pyannote/speech-separation-ami-1.0` was trained on AMI-SDM with pyannote.audio 3.3.2 (`pip install pyannote.audio[separation]==3.3.2`), is gated (user must accept conditions for it and for `separation-ami-1.0`), and the underlying chunk model takes 5 s of 16 kHz mono and outputs diarization + separation for up to 3 speakers. The card itself points to pyannoteAI for production use. (search snippet only) — [HF: pyannote/speech-separation-ami-1.0](https://huggingface.co/pyannote/speech-separation-ami-1.0); [HF: pyannote/separation-ami-1.0](https://huggingface.co/pyannote/separation-ami-1.0)
- NOTSOFAR-1 (CHiME-8, 2024) summary: baseline-style CSS -> ASR -> diarization systems improved a lot over the baseline but did not match diarization -> separation -> ASR systems; best CSS-based result was NPU-TEA at 18.7% tcpWER (MC, eval) versus 10.8% for the winner. The organisers hypothesise CSS was held back by being trained only on simulated mixtures and never fine-tuned on real meetings. — [NOTSOFAR-1 summary, arXiv 2501.17304](https://arxiv.org/html/2501.17304v2)
- In MC systems, guided source separation (GSS, a diarization-guided mask-based beamformer) remained the dominant separation method; the winner's neural alternative was 3-4% relatively worse than GSS and only became competitive in single-channel. — [NOTSOFAR-1 summary, arXiv 2501.17304](https://arxiv.org/html/2501.17304v2)
- CHiME-7/8 DASR review (2025): all teams relied on GSS; DNN front-ends were used only alongside GSS (for initialisation or refinement). — [CHiME-7/8 DASR review, arXiv 2507.18161](https://arxiv.org/html/2507.18161v2)
- NJU-AALab's NOTSOFAR-1 single-channel entry used TF-GridNet CSS + Whisper large-v2 + diarization: tcpWER 33.5% eval / 36.4% dev, 3rd in the SC track. They note Whisper hallucinates text on silent frames of separated channels, so VAD must be applied to separator output first. (system detail from search snippet; ranking and eval number confirmed in the summary paper) — [Hu et al., CHiME 2024](https://www.isca-archive.org/chime_2024/hu24_chime.pdf); [NOTSOFAR-1 summary](https://arxiv.org/html/2501.17304v2)
- Research on LibriCSS (simulated overlap replayed in a room, SC): TF-GridNet + mixture encoder reported state-of-the-art single-microphone ORC-WER (about 5.6% with Transformer LM vs 5.8% for TS-SEP); a single-channel TF-GridNet CSS pipeline (4 s windows, 2 s overlap) with diarization after separation also reported state-of-the-art ORC-WER, but noted that imperfect separation leaves sentences with mixed speech. (search snippet only; numbers flagged as messy by the search tool) — [Vieting et al., arXiv 2309.08454](https://arxiv.org/html/2309.08454v2); [von Neumann et al., arXiv 2309.16482](https://arxiv.org/abs/2309.16482v2)
- Separation quality metrics and ASR quality are not reliably correlated: jointly fine-tuning a TF-GridNet separator with the recogniser lowered separation metrics while improving WER; a "mixture encoder" (feeding the original mixture alongside the separated stream) was proposed specifically to counter separation artifacts. (search snippet only) — [Exploring the Integration of Speech Separation and Recognition with SSL, arXiv 2307.12231](https://arxiv.org/pdf/2307.12231); [arXiv 2309.08454](https://arxiv.org/html/2309.08454v2)
- DiCoW paper's "input masking" baseline (multiply the audio by the target speaker's activity before plain Whisper) gave tcpWER 52.8% on AMI-SDM and 61.6% on NOTSOFAR-1 eval-small with oracle diarization, versus 17.6% / 19.7% when the same diarization is injected inside the model, and the authors say input masking introduces artifacts. — [DiCoW, arXiv 2501.00114](https://arxiv.org/html/2501.00114)

### Inferences
- For a single-channel recording, a separation front-end is a second-best option today: it gives roughly 15-25% relative speaker-attributed gains over "diarize + plain Whisper", but conditioning the recogniser on diarization (section 2) roughly halves error instead and avoids the artifacts.
- Separation is most worth it when overlap is heavy (AliMeeting-style discussion) and when the ASR model is weak on mixtures (NeMo Conformer gained far more than Whisper).
- A separation model trained only on synthetic mixtures should be expected to underperform on real meetings; PixIT's value is precisely that it trains on real data.

### Gaps
- No sourced numbers were collected in this session for SepFormer, MossFormer2, Conv-TasNet, TIGER, SepReformer, or WeSep/target-speaker-extraction front-ends feeding Whisper on real meeting data (AMI / NOTSOFAR). Their published results are overwhelmingly on synthetic fully-overlapped benchmarks (WSJ0-2mix, Libri2Mix); I found no reliable source measuring their effect on ASR WER in real meetings.
- Licences and compute cost of those separation checkpoints (SpeechBrain, ClearerVoice-Studio, Asteroid, WeSep) were not verified.
- The licence text of `pyannote/speech-separation-ami-1.0` was not read (the page is gated).

## 2. Multi-talker / speaker-attributed ASR models (SOT, TS-ASR, DiCoW, NVIDIA multitalker Parakeet, speech-LLMs)

### Takeaway
The approach with the best published single-channel real-meeting results and runnable open weights in 2026 is diarization-conditioned target-speaker ASR: BUT's DiCoW family (Whisper large-v3-turbo conditioned on per-frame diarization masks) and NVIDIA's streaming multitalker Parakeet (Sortformer activity -> "speaker kernels"). Fully end-to-end "who said what" speech-LLMs and SOT models exist but still trail these on real meetings, and all of the best systems remain bounded by diarization quality.

### Cited Findings

**DiCoW (BUT Speech@FIT; Whisper + diarization conditioning)**
- Method: for each target speaker, each frame gets Silence / Target / Non-target / Overlap (STNO) probabilities from a diarizer; four STNO-specific affine transforms per encoder layer (FDDT) steer Whisper toward that speaker. No speaker embeddings or enrollment audio are needed. Base is Whisper large-v3-turbo; the model is run once per speaker. — [DiCoW, arXiv 2501.00114](https://arxiv.org/html/2501.00114)
- Original paper (Dec 2024/2025), all SC. tcpWER with oracle diarization: AMI-SDM 17.6%, NOTSOFAR-1 eval-small 19.7%, Libri2Mix test-clean 6.9% / test-both 15.9%, LibriCSS 8.8%. With real diarization (DiariZen): AMI-SDM 25.0%, NOTSOFAR-1 33.5%, Libri2Mix 8.4% / 20.6%, LibriCSS 11.0%. Speaker-agnostic tcORC-WER barely moves between oracle and real (AMI 16.7 -> 18.2; NOTSOFAR 19.1 -> 22.6), i.e. the extra error is attribution, not word recognition. — [DiCoW, arXiv 2501.00114](https://arxiv.org/html/2501.00114)
- For scale: vanilla Whisper on the same long-form multi-speaker audio scored 220% tcpWER on AMI-SDM and 260% on NOTSOFAR-1 in that paper's setup (it has no speaker notion). — [DiCoW, arXiv 2501.00114](https://arxiv.org/html/2501.00114)
- DiariZen DER in that paper (0 s collar): AMI-SDM 17.3%, NOTSOFAR-1 22.0%, LibriCSS 5.5%. — [DiCoW, arXiv 2501.00114](https://arxiv.org/html/2501.00114)
- Stated limitations: performance depends heavily on diarization; cost scales with speaker count (one pass per speaker); fully overlapped speech with several dominant speakers remains hard; trained only with ground-truth diarization; single-speaker accuracy is close to Whisper but slightly worse on some sets (e.g. TED-LIUM 5.0 vs 4.3 WER at beam 5). — [DiCoW, arXiv 2501.00114](https://arxiv.org/html/2501.00114)
- DiCoW v3.3 model card: 0.9B parameters, licence CC-BY-4.0, based on Whisper large-v3-turbo. tcpWER (5 s collar, real DiariZen diarization, SC): AMI-SDM 18.7% (v1: 21.4%), NOTSOFAR-1 small-SC 26.6% (v1: 29.8%), Libri2Mix-both 9.7% (v1: 21.6%), LibriSpeechMix-2 3.1% (v1: 17.9%). Changes: FDDT before positional embeddings, less suppressive init, STNO noise injection and SpecAugment for robustness to imperfect diarization. Input is 30 s audio + 4-channel STNO mask; loaded via `AutoModelForSpeechSeq2Seq` with `trust_remote_code=True`; a Gradio app in the repo does diarization + masks automatically. Card warns that with more than two fully overlapping speakers the model may fail to identify the target. — [HF: BUT-FIT/DiCoW_v3_3](https://huggingface.co/BUT-FIT/DiCoW_v3_3); code: [github.com/BUTSpeechFIT/DiCoW](https://github.com/BUTSpeechFIT/DiCoW), training: [github.com/BUTSpeechFIT/TS-ASR-Whisper](https://github.com/BUTSpeechFIT/TS-ASR-Whisper)
- SE-DiCoW (Polok et al., 27 Jan 2026, accepted ICASSP 2026): fixes the case where STNO masks are nearly identical for two fully overlapping speakers by automatically picking an "enrollment" segment from elsewhere in the same conversation where the target is most active, fed by cross-attention in each encoder layer. Reports a 52.4% relative macro-averaged tcpWER reduction over the original DiCoW on the EMMA MT-ASR benchmark. — [SE-DiCoW, arXiv 2601.19194](https://arxiv.org/abs/2601.19194)
- A BUT-maintained public leaderboard for multi-talker ASR (EMMA) exists. — [HF Space: BUT-FIT/EMMA_leaderboard](https://huggingface.co/spaces/BUT-FIT/EMMA_leaderboard)
- NOTSOFAR-1 challenge (2024): the BUT/JHU target-speaker-ASR entry (the precursor of DiCoW) ranked only 5th-6th on tcpWER (SC 40.1%, MC 24.9%) but had speaker-agnostic tcORC-WER of 27.2% SC / 15.6% MC, better than most CSS systems in the MC track, i.e. it got the words but lost on attribution/diarization. — [NOTSOFAR-1 summary, arXiv 2501.17304](https://arxiv.org/html/2501.17304v2)

**SOT (serialized output training) on top of DiCoW**
- SA-DiCoW (Kocour et al., Oct 2025): runs the DiCoW encoder once per speaker, concatenates the per-speaker embeddings, and one shared Whisper decoder emits a single serialized transcript with speaker and timestamp tokens (joint decoding of all speakers). About 918M trainable parameters. With oracle diarization, cpWER: Libri2Mix 3.9% (DiCoW 4.8%), Libri3Mix 18.0% (DiCoW 32.1%), but on real meetings it is worse: NOTSOFAR-1 21.0% vs 18.0% for DiCoW, AMI-SDM 18.1% vs 16.3%, AMI-IHM-mix 14.4% vs 13.1%. Prior systems in the same table: Cornell et al. (SLIDAR) AMI-SDM 21.1% / IHM-mix 11.5%; Li et al. AMI-SDM 21.2%. Real-diarization results are not reported. Code: `BUTSpeechFIT/SOT-DiCoW`. — [SA-DiCoW, arXiv 2510.03723](https://arxiv.org/html/2510.03723v2)

**NVIDIA multitalker Parakeet + Sortformer**
- `nvidia/multitalker-parakeet-streaming-0.6b-v1`: 600M-parameter streaming model (Fast-Conformer/NEST encoder, based on Nemotron-Speech-Streaming). Learnable "speaker kernels" generated from the diarizer's per-speaker speech-activity output are injected at the pre-encode layer; no enrollment. One model instance per speaker, each fed the same mixture, so each transcribes fully overlapped speech for its own speaker. Licence: NVIDIA Open Model License. Input: mono 16 kHz. Output: SegLST. — [HF: nvidia/multitalker-parakeet-streaming-0.6b-v1](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1)
- Reported cpWER with real Streaming Sortformer v2 diarization at 1.12 s latency: AMI IHM (3-4 speakers) 21.26%, AMI SDM 37.44% (SC far-field), CH109 two-speaker telephone 15.81%, Mixer 6 two-speaker 23.81%. Latency is configurable from 0.08 s to 1.12 s. Single-speaker mode stays close to the base model (e.g. LibriSpeech test-clean 2.19). — [HF: nvidia/multitalker-parakeet-streaming-0.6b-v1](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1)
- Runs via NeMo (`speech_to_text_multitalker_streaming_infer.py` or the `SpeakerTaggedASR` class) paired with `diar_streaming_sortformer_4spk-v2.1`; the paired diarizer handles up to 4 speakers. — [HF: nvidia/multitalker-parakeet-streaming-0.6b-v1](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1)
- "Nemotron 3 Diarization" (NVIDIA + BUT co-author, arXiv 9 Nov 2026): successor to Streaming Sortformer supporting 8 speakers (up from 4), pure-Transformer encoder with 10 ms output resolution, 2.8x less training memory, up to 6.4x inference throughput; claims state-of-the-art DER on DIHARD III and CALLHOME and, when used to condition DiCoW, state-of-the-art tcpWER on the single-microphone conditions of AMI and NOTSOFAR-1. Training code open source; weights under the OpenMDW-1.1 licence. — [Nemotron 3 Diarization, arXiv 2611.12246](https://arxiv.org/abs/2611.12246)

**Speech-LLMs that emit speaker-attributed text**
- Dixtral (BUT, June 2026 preprint): Voxtral Mini 3B (Ministral 3B LLM) with its Whisper encoder replaced by the DiCoW diarization-conditioned encoder. cpWER with real DiariZen diarization, SC: NOTSOFAR-1 29.1%, AMI-SDM 19.8%, Mixer6 14.4%. Same table: DiCoW v3.3 26.6% / 18.6% / 11.9%; VibeVoice(-ASR) 35.8% / 33.7% / 16.0%; Voxtral Mini Transcribe v2 54.4% / 42.3% / 19.4%; Gemini 3.0 Flash 39.1% / 56.3% / 58.3%. So the dedicated DiCoW model still beats the LLM-based variants and general-purpose multimodal LLMs on speaker-attributed error. Code at `BUTSpeechFIT/Dixtral`; weight release/licence not stated. (Table headers were partly garbled in extraction; values listed are those confirmed by the paper text.) — [Dixtral, arXiv 2606.18134](https://arxiv.org/html/2606.18134)
- SpeakerLM (Alibaba Tongyi, AAAI 2026): multimodal LLM doing end-to-end diarization + recognition with optional speaker registration; evaluated in cpCER/saCER (Mandarin-centred), claims to beat cascaded baselines. (search snippet only) — [SpeakerLM, arXiv 2508.06372](https://arxiv.org/html/2508.06372v3)
- JEDIS-LLM (Nov 2025): speech-LLM trained on short clips that does zero-shot streamable joint ASR + diarization on long audio; reports better cpWER than Sortformer and Meta-Cat baselines on AMI and CH109, and notes that word-level speaker tagging causes excessive speaker-label splits. (search snippet only) — [arXiv 2511.16046](https://arxiv.org/html/2511.16046v1)
- Diarization-aware multi-speaker ASR via LLM (June 2025): cpWER 31.6% on AliMeeting Eval. (search snippet only; note AliMeeting is normally scored in characters) — [arXiv 2506.05796](https://arxiv.org/html/2506.05796v1)
- Other 2026 speech-LLM work: G-STAR (Mar 2026) adds a speaker-tracking module for meeting-length timestamped speaker-attributed transcripts and reports beating VibeVoice-ASR; TagSpeech (ACL 2026) jointly predicts text, speaker labels and timestamps; Tawara et al. (Mar 2026) state that Gemini was then the only LLM-based system natively supporting long-form multi-talker transcription with speaker attribution. (search snippet only) — [G-STAR, arXiv 2603.10468](https://arxiv.org/html/2603.10468v1); [TagSpeech, arXiv 2601.06896](https://arxiv.org/pdf/2601.06896v1); [Tawara et al., arXiv 2603.22709](https://arxiv.org/html/2603.22709v1)

### Inferences
- The field has converged on "diarize first, then condition the recogniser on the diarization" rather than "separate first" or "one model does everything" for real meetings. Both the BUT and NVIDIA lines use frame-level speaker activity (not voice embeddings) as the conditioning signal, and in Nov 2026 the two were combined (NVIDIA diarizer + BUT DiCoW).
- Joint/serialized decoding helps on synthetic fully-overlapped mixtures but not yet on real meetings (SA-DiCoW worse than DiCoW on AMI and NOTSOFAR).
- The gap between oracle and real diarization (AMI-SDM 17.6% vs 25.0% tcpWER in the first DiCoW paper; later 18.7% with real diarization for v3.3) shows diarization quality is the main lever, and the newer versions were explicitly trained to tolerate diarization noise.
- Compute for these approaches scales linearly with the number of speakers (one encoder pass or model instance per speaker), which matters for on-device use.

### Gaps
- The exact tcpWER numbers from the Nemotron 3 Diarization + DiCoW paper (Nov 2026) could not be extracted (PDF did not decode; a search snippet showed oracle-diarization DiCoW v3.3 tcpWER values of 11.72/15.27 and 8.78/15.45 with ambiguous column mapping, so I am not reporting them as facts).
- SE-DiCoW per-dataset numbers and whether SE-DiCoW weights are released were not confirmed.
- No sourced 2026 results were collected for Microsoft t-SOT, Meta/Google multi-talker models, Rev Reverb, Sortformer + Canary (MT-Canary), or MT-LLM; I cannot say where they stand relative to DiCoW.
- No evidence was found of independent third-party replication of DiCoW / multitalker Parakeet numbers on non-benchmark recordings (e.g. video calls), nor multilingual (e.g. Portuguese) multi-talker results.
- Real-time factor / GPU memory for DiCoW and multitalker Parakeet are not stated on their model cards.

## 3. Benchmark results (CHiME-6/7/8, NOTSOFAR-1, AMI, LibriCSS, AliMeeting, Libri2Mix) and single- vs multi-channel

### Takeaway
On real meetings the best challenge systems reach about 11% tcpWER with a 7-microphone array but only about 22% with one channel (NOTSOFAR-1, 2024), and open single-channel models with real diarization sit around 19% tcpWER on AMI-SDM and 27% on NOTSOFAR-1 in 2026. Dinner-party audio (CHiME-6) stays above 30% even for the best multi-channel ensembles.

### Cited Findings
- NOTSOFAR-1 eval set, CHiME-8 (2024), real diarization. **Single-channel track**: USTC-NERCSLIP 22.2% tcpWER (17.7% tcORC-WER), NPU-TEA 30.0%, NJU-AALab 33.5%, NAIST 36.6%, BUT/JHU 40.1% (27.2% tcORC), baseline 41.4%. **Multi-channel track** (7-mic circular array): USTC-NERCSLIP 10.8% (9.5% tcORC), STCON 13.8%, NTT 15.9%, NPU-TEA 18.7%, NAIST 23.0%, BUT/JHU 24.9%, baseline 28.3%. — [NOTSOFAR-1 summary, arXiv 2501.17304](https://arxiv.org/html/2501.17304v2)
- Single-channel is 51% relatively worse than multi-channel on tcpWER (22.2 vs 10.8) and 46% worse on speaker-agnostic tcORC-WER (17.7 vs 9.5); the organisers also report MC systems handle debate-style overlapping speech much better than SC systems. (Note: the paper's own Table 6 swaps the two numbers; Tables 2/3 and the text agree with the assignment given here.) — [NOTSOFAR-1 summary, arXiv 2501.17304](https://arxiv.org/html/2501.17304v2)
- Winning recipe: diarization (overlap detector, CSS, speaker embeddings, clustering, NSD-MS2S target-speaker VAD) -> GSS separation -> fine-tuned "Enhanced Whisper". ASR adaptation alone took dev tcpWER from 16.57% to 9.87%. DER was a weak predictor of tcpWER. All top systems used TS-VAD-style diarization and speaker counting was a key focus. — [NOTSOFAR-1 summary, arXiv 2501.17304](https://arxiv.org/html/2501.17304v2)
- USTC's own report gives 22.989% tcpWER on NOTSOFAR-1 Dev-set-2 for the single-channel track. (search snippet only) — [USTC-NERCSLIP system, arXiv 2409.02041](https://arxiv.org/html/2409.02041v2)
- CHiME-7/8 DASR review (2025): even for the best systems tcpWER on CHiME-6 remains above 30%; NOTSOFAR-1 best about 11%, worst about 70%; state-of-the-art speaker-attributed WER on AMI is "still above ~20% without oracle diarization"; with oracle diarization, tcpWER improves notably on CHiME-6 but only slightly on DiPCo and Mixer 6; speaker-counting errors propagate through the whole pipeline; most top systems rely on impractical ensembling; test-time adaptation and LLM post-processing gave only marginal gains at high compute cost. One top system (NTT small) has a reported real-time factor of 2.46 (the paper elsewhere says "more than 22", unreconciled). — [CHiME-7/8 DASR review, arXiv 2507.18161](https://arxiv.org/html/2507.18161v2)
- NTT's geometry-independent CHiME-8 DASR system: 21.3% macro tcpWER on the dev set (57% relative better than baseline); an updated version claims 63% relative improvement. (search snippet only) — [NTT, arXiv 2409.05554](https://arxiv.org/html/2409.05554v1); [NTT, arXiv 2502.09859](https://arxiv.org/html/2502.09859v2)
- AMI-SDM (single distant mic), open models, SC:
  - DiCoW v1: tcpWER 17.6% oracle / 25.0% real diarization (2024-25). — [arXiv 2501.00114](https://arxiv.org/html/2501.00114)
  - DiCoW v3.3: tcpWER 18.7% with real DiariZen diarization (Jan 2026). — [HF: BUT-FIT/DiCoW_v3_3](https://huggingface.co/BUT-FIT/DiCoW_v3_3)
  - DiCoW cpWER 16.3% oracle; SA-DiCoW 18.1%; SLIDAR 21.1%; Li et al. 21.2% (Oct 2025). — [arXiv 2510.03723](https://arxiv.org/html/2510.03723v2)
  - NVIDIA multitalker Parakeet streaming: cpWER 37.44% real diarization, 1.12 s latency. — [HF model card](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1)
  - pyannote 3.1 + Whisper large-v2 cascade: cpWER 38.3%; PixIT separation + Whisper large-v2: 31.7% (2024). — [PixIT](https://arxiv.org/html/2403.02288v2)
- AMI-IHM-mix (sum of headset mics, i.e. clean but overlapped): DiCoW 13.1% cpWER oracle; SA-DiCoW 14.4%; SLIDAR 11.5%. NVIDIA multitalker Parakeet on AMI IHM: 21.26% cpWER, real diarization, streaming. — [arXiv 2510.03723](https://arxiv.org/html/2510.03723v2); [HF model card](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1)
- NOTSOFAR-1 small SC subset, open models: DiCoW v1 19.7% oracle / 33.5% real (tcpWER); DiCoW v3.3 26.6% real (tcpWER); Dixtral 29.1% real (cpWER). — [arXiv 2501.00114](https://arxiv.org/html/2501.00114); [HF: DiCoW_v3_3](https://huggingface.co/BUT-FIT/DiCoW_v3_3); [Dixtral](https://arxiv.org/html/2606.18134)
- LibriCSS (SC): DiCoW tcpWER 8.8% oracle / 11.0% real; cpWER 5.6% oracle / 8.5% real. — [arXiv 2501.00114](https://arxiv.org/html/2501.00114)
- Libri2Mix / Libri3Mix (synthetic fully-overlapped, SC): DiCoW v3.3 tcpWER 9.7% on Libri2Mix-both with real diarization; SA-DiCoW cpWER 3.9% (2-spk) and 18.0% (3-spk) with oracle diarization, DiCoW 32.1% on 3-spk. — [HF: DiCoW_v3_3](https://huggingface.co/BUT-FIT/DiCoW_v3_3); [arXiv 2510.03723](https://arxiv.org/html/2510.03723v2)
- AliMeeting (Mandarin), SC channel 1: pyannote 3.1 + Whisper large-v2 cpCER 65.1%; PixIT separation 48.3%. M2MeT 2.0 uses cpCER as its metric. — [PixIT](https://arxiv.org/html/2403.02288v2); [M2MeT 2.0, arXiv 2309.13573](https://arxiv.org/html/2309.13573v1)

### Inferences
- A rough ladder for single-channel real meetings, speaker-attributed error: naive cascade (pyannote + Whisper) about 38% -> separation front-end about 32% -> diarization-conditioned Whisper about 19-25% -> same with oracle diarization about 16-18% (AMI-SDM, different papers and metrics, indicative only).
- Multiple microphones roughly halve the error on the same meetings; a desktop app with only a mono mix cannot reach the 11% class of results, but per-participant channels (section 7) sidestep the problem differently.
- Benchmark winners are heavy ensembles with domain fine-tuning; the open single models are within a few points of the best single-channel challenge result on NOTSOFAR-1 (26.6% vs 22.2%, different subsets, so only indicative).

### Gaps
- Per-team, per-scenario tcpWER tables for CHiME-7 and CHiME-8 DASR (CHiME-6, DiPCo, Mixer 6) are in figures of the review and could not be extracted as numbers; the official macro-average winner figures were not confirmed.
- MISP challenge results and M2MeT 2.0 winning cpCER were not retrieved.
- No CHiME-9 / 2026 challenge results on this task were found or searched specifically; I cannot confirm whether a newer challenge has superseded NOTSOFAR-1 numbers.
- AMI-MDM (multi-distant-mic with beamforming) speaker-attributed numbers for the same open models were not found.

## 4. How much speech overlaps, and how much of the error is due to overlap?

### Takeaway
In benchmark meeting data, overlapped speech is roughly 14-30% of the audio (two-person interviews about 14%, business meetings about 17-30%, dinner parties about 25-44%, heated Mandarin meetings 35-42%), though AMI is reported anywhere from under 10% to 19% depending on annotation. I found no clean, recent decomposition of "share of total WER caused by overlap"; the best evidence is indirect.

### Cited Findings
- Evaluation-split statistics from the CHiME-7/8 review (share of time with overlap / silence / single speaker): CHiME-6 26.7% overlap (dev 43.5%), 21.3% silence, 52.0% single; DiPCo 24.9% (dev 30.6%), 9.4%, 65.7%; Mixer 6 13.9% (dev 19.5%), 2.4%, 83.6%; NOTSOFAR-1 29.6% (dev 16.7%), 5.6%, 64.7%. — [CHiME-7/8 DASR review, arXiv 2507.18161](https://arxiv.org/html/2507.18161v2)
- AliMeeting: average overlap ratio 42.27% (train) and 34.76% (eval). (search snippet only) — [M2MeT system paper, arXiv 2203.16834](https://arxiv.org/pdf/2203.16834v1)
- M2MeT 2.0's corpus table lists AMI's overlap rate as under 10%, AISHELL-4 19%, LibriCSS 0-40% (by design). Another source lists AMI at 19%. The figures conflict because the rate depends on annotation policy and on whether it is measured over time or over speech. (search snippet only) — [M2MeT 2.0, arXiv 2309.13573](https://arxiv.org/html/2309.13573v1); contradicted by [arXiv 2505.23207](https://arxiv.org/pdf/2505.23207)
- A general figure cited in the overlap-detection literature: overlapped speech is usually 10-20% of total speech time in multi-party meetings. (search snippet only) — [arXiv 2505.23207](https://arxiv.org/pdf/2505.23207)
- CHiME-5 analysis (2019, older hybrid ASR, no enhancement): WER rises monotonically with the utterance's overlap share, from about 48% (0-20% overlap) to about 90% (80-100% overlap) on dev. (search snippet only) — [arXiv 1909.12208](https://arxiv.org/pdf/1909.12208)
- Indirect modern evidence that overlap hurts attribution more than recognition: for DiCoW, moving from oracle to real diarization raises tcpWER by 7-14 points (AMI 17.6 -> 25.0, NOTSOFAR 19.7 -> 33.5) while speaker-agnostic tcORC-WER rises only 1.5-3.5 points. — [DiCoW, arXiv 2501.00114](https://arxiv.org/html/2501.00114)
- PixIT attributes its larger gain on AliMeeting (-25.8% relative cpCER) than on AMI (-17.2% relative cpWER) to AliMeeting's higher overlap. — [PixIT](https://arxiv.org/html/2403.02288v2)
- NOTSOFAR-1 hashtag analysis: transient noise and laughter had the largest effect on both SC and MC systems; debate-style overlap is where MC systems most clearly beat SC systems. — [NOTSOFAR-1 summary, arXiv 2501.17304](https://arxiv.org/html/2501.17304v2)
- pyannote's own framing: speech-to-text models often struggle with overlapped speech and short backchannels. (search snippet only) — [pyannote blog: community-1](https://pyannote.ai/blog/community-1)

### Inferences
- Benchmark meetings are in-room recordings; remote video calls are likely to have less overlap than a dinner party, but I have no sourced figure for calls. For a call-recording app the relevant overlap is mostly short backchannels ("yeah", "mm-hm") and turn-taking collisions rather than sustained simultaneous speech.
- Because word recognition degrades much less than attribution, the practical damage of overlap in a single-channel pipeline is mainly (a) words given to the wrong speaker and (b) the quieter speaker's words being dropped.

### Gaps
- No reliable source found for overlap percentage in real video/phone calls (Zoom/Teams/Meet) as opposed to in-room benchmark corpora.
- No source found that splits a modern system's WER into overlapped vs non-overlapped regions on AMI or NOTSOFAR-1 (the NOTSOFAR-1 per-hashtag results are only in figures).
- The 2019 CHiME-5 overlap-bin numbers predate Whisper-class models and should not be taken as current magnitudes.

## 5. What popular practical pipelines (WhisperX, pyannote + Whisper, NeMo) do in overlap regions

### Takeaway
Cascades such as WhisperX produce one word stream and give each word to exactly one speaker, so in overlap one speaker's words are usually lost or misattributed; pyannote now ships an "exclusive" diarization output that deliberately removes overlap to make this assignment cleaner rather than to recover the second speaker.

### Cited Findings
- WhisperX's README states that overlapping speech is not handled particularly well by Whisper nor WhisperX. (search snippet only) — [github.com/m-bain/whisperx](https://github.com/m-bain/whisperx)
- WhisperX's `assign_word_speakers` assigns each word the single speaker whose diarization segment has the largest time intersection with the word. (search snippet only, shown via a derived implementation) — [Whisper-WebUI diarize_pipeline.py](https://huggingface.co/spaces/soiz1/Whisper-WebUI/blob/main/modules/diarize/diarize_pipeline.py)
- WhisperX issue (2023): Whisper emits one token per timestamp so it cannot transcribe simultaneous dialogue even though diarization can report several speakers at once; a user workaround is to favour whoever started first, which misattributes some words; a maintainer suggested running speech separation only on overlapping segments. (search snippet only) — [whisperX issue #9](https://github.com/m-bain/whisperX/issues/9)
- pyannote `speaker-diarization-community-1` (CC-BY-4.0, gated) returns both a regular diarization and `output.exclusive_speaker_diarization`, a version with no overlapping turns, described as backported from the commercial model to simplify reconciling fine-grained diarization timestamps with imprecise transcription timestamps. (search snippet only) — [HF: pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1); [pyannote blog](https://pyannote.ai/blog/community-1)
- The pyannoteAI API exposes the same idea as an `exclusive` flag / `exclusiveDiarization` field: each segment has exactly one speaker, intended for STT output that handles overlap poorly. (search snippet only) — [pyannoteAI docs: diarization + ASR merge](https://docs.pyannote.ai/tutorials/diarization-asr-merge)
- A research paper's baseline evaluation says the off-the-shelf pyannote model supports at most 2 overlapping speakers (secondary report, not the model card). (search snippet only) — [arXiv 2603.04809](https://arxiv.org/pdf/2603.04809)
- Measured cost of the cascade on AMI-SDM: pyannote 3.1 diarization + Whisper large-v2 gives 38.3% cpWER versus 31.7% with separation and about 19-25% for diarization-conditioned Whisper (sections 1-3). — [PixIT](https://arxiv.org/html/2403.02288v2)
- Whisper run naively on long multi-speaker audio is unusable for speaker-attributed output (220% tcpWER on AMI-SDM in the DiCoW paper's setup), and Whisper hallucinates on silent or near-silent segments, which matters when a pipeline feeds it gated/separated audio. — [DiCoW](https://arxiv.org/html/2501.00114); [Hu et al., CHiME 2024](https://www.isca-archive.org/chime_2024/hu24_chime.pdf)
- NeMo now has a native overlap-capable path: the multitalker Parakeet model with Streaming Sortformer transcribes each speaker separately from the same mixture (section 2), unlike a plain NeMo ASR + diarization cascade. — [HF: nvidia/multitalker-parakeet-streaming-0.6b-v1](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1)

### Inferences
- What is lost in a standard cascade during overlap: the quieter speaker's words (Whisper tends to transcribe the dominant voice), short backchannels, and correct attribution of words near turn boundaries. Exclusive diarization makes the output tidier, not more complete.
- "Detect overlap, then re-decode only those regions with a multi-talker model or separator" is a recognised design (suggested by the WhisperX maintainer, and used by the NOTSOFAR-1 winner, whose diarizer starts with an overlap detector), but I found no off-the-shelf open tool that packages it.

### Gaps
- I did not read the WhisperX source or README directly in this session; the behaviour is reported via search snippets and a derived implementation.
- No quantitative measurement found of how many words WhisperX drops in overlap regions specifically.
- Behaviour of classic NeMo cascades (MSDD/Sortformer + Parakeet/Canary without the multitalker model) in overlap was not verified.

## 6. What a developer can run today: code, licences, compute, single-channel vs multi-mic

### Takeaway
Runnable single-channel options with public weights are DiCoW v3.3 (CC-BY-4.0), NVIDIA multitalker Parakeet streaming (NVIDIA Open Model License), and pyannote's PixIT separation pipeline (gated); the challenge-winning recipes (GSS, TS-VAD ensembles) need microphone arrays and are research-grade.

### Cited Findings

| Approach | Status | Input needed | Licence / access | Notes | Source |
|---|---|---|---|---|---|
| DiCoW v3.3 (Whisper large-v3-turbo + diarization conditioning) | Open weights + inference code + Gradio app | Single channel + a diarizer (DiariZen used) | Weights CC-BY-4.0; code licence not verified | 0.9B params; one pass per speaker; 30 s windows; needs `trust_remote_code` | [HF card](https://huggingface.co/BUT-FIT/DiCoW_v3_3) |
| SE-DiCoW | Paper Jan 2026 (ICASSP 2026); release not confirmed | Single channel + diarizer | Not confirmed | Fixes fully-overlapped case via self-enrollment | [arXiv 2601.19194](https://arxiv.org/abs/2601.19194) |
| SA-DiCoW (SOT) | Research code (`BUTSpeechFIT/SOT-DiCoW`), oracle-diarization results only | Single channel + diarizer | Not verified | Worse than DiCoW on real meetings | [arXiv 2510.03723](https://arxiv.org/html/2510.03723v2) |
| Dixtral (speech-LLM) | Research code; weights not confirmed | Single channel + diarizer | Not stated | Also does QA/summaries on multi-speaker audio | [arXiv 2606.18134](https://arxiv.org/html/2606.18134) |
| NVIDIA multitalker Parakeet streaming 0.6B + Streaming Sortformer | Open weights, NeMo script | Single channel, mono 16 kHz | NVIDIA Open Model License | 600M params per speaker instance; streaming 0.08-1.12 s latency; paired diarizer max 4 speakers | [HF card](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1) |
| Nemotron 3 Diarization (8 speakers) | Paper 9 Nov 2026; training code open, weights announced | Single channel | OpenMDW-1.1 (weights) | Intended as conditioning for DiCoW / multitalker ASR | [arXiv 2611.12246](https://arxiv.org/abs/2611.12246) |
| pyannote speech-separation-ami-1.0 (PixIT) | Open pipeline, gated download | Single channel | Gated; licence text not read | Max 3 simultaneous speakers; trained on AMI-SDM only; pyannote.audio 3.3.2 | [HF card](https://huggingface.co/pyannote/speech-separation-ami-1.0) |
| pyannote speaker-diarization-community-1 (exclusive diarization) | Open, gated | Single channel | CC-BY-4.0 | Does not transcribe overlap; makes cascades cleaner | [HF card](https://huggingface.co/pyannote/speaker-diarization-community-1) |
| GSS + TS-VAD + fine-tuned Whisper (CHiME winners) | Research pipelines, ensembles | Microphone array | Various | Described by the challenge review as far from practical | [arXiv 2507.18161](https://arxiv.org/html/2507.18161v2) |

- Community ports exist for the NVIDIA multitalker model outside NeMo: a GGUF conversion for a `transcribe.cpp` runtime and a Rust crate (`parakeet-rs`, which has a `multitalker` module). (search snippet only; quality not verified) — [HF: handy-computer/multitalker-parakeet-streaming-0.6b-v1-gguf](https://huggingface.co/handy-computer/multitalker-parakeet-streaming-0.6b-v1-gguf); [docs.rs parakeet-rs](https://docs.rs/crate/parakeet-rs/0.3.5/source/src/multitalker.rs)
- Compute indications: the ESPnet CHiME-7/8 baseline's WavLM-based ASR trains in under three days on 22 RTX 3090 GPUs; a top CHiME-8 system has a reported real-time factor above 2. — [arXiv 2507.18161](https://arxiv.org/html/2507.18161v2)
- DiCoW and the NVIDIA model both scale compute with number of speakers (per-speaker pass / instance). — [arXiv 2501.00114](https://arxiv.org/html/2501.00114); [HF card](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1)

### Inferences
- For a desktop app that already runs Whisper/Parakeet-class models locally, DiCoW (Whisper-turbo-sized, per-speaker passes) and multitalker Parakeet (600M, streaming) are the two realistic local candidates; both add a diarizer dependency.
- The NVIDIA Open Model License and OpenMDW-1.1 are described by their publishers as permissive, but neither is a standard OSI licence and should be read before commercial bundling; CC-BY-4.0 on DiCoW weights requires attribution.

### Gaps
- No verified numbers for inference speed, memory, or CPU-only feasibility of DiCoW or multitalker Parakeet; no ONNX/WebGPU export of DiCoW was found or searched for.
- Licences of the DiCoW / TS-ASR-Whisper / DiariZen code repositories were not checked; DiariZen's weights licence in particular should be verified before commercial use.
- No sourced information on open-source licences and maintained checkpoints for ESPnet, WeSep, Asteroid, or SpeechBrain separation models was gathered.

## 7. Practical tricks: separate channels per participant, overlap detection + re-decoding, exclusive diarization

### Takeaway
The most reliable way to "solve" overlap in a product is to avoid mixing in the first place: capture each participant (or at least microphone vs system audio) as its own stream and transcribe streams independently; conferencing platforms and meeting-bot vendors expose per-participant audio for exactly this reason. Where only a mono mix exists, use diarization-conditioned ASR, or at minimum exclusive diarization for clean attribution.

### Cited Findings
- Recall.ai's "Perfect Diarization" requests a separate audio stream per participant (Zoom, Microsoft Teams, Google Meet; not Webex) and transcribes each stream instead of the mixed track; the vendor says this improves speaker attribution especially when people talk over each other. Real-time separate streams cost roughly 1.8x normal transcription credits. (search snippet only; vendor documentation, i.e. a claim by the seller) — [Recall.ai docs: Perfect Diarization](https://docs.recall.ai/v1.10/docs/perfect-diarization)
- Recall's per-participant real-time audio is delivered over websocket as mono 16-bit PCM at 16 kHz; screen-share audio is excluded from the per-participant streams. (search snippet only) — [Recall.ai docs: separate audio per participant](https://docs.recall.ai/docs/how-to-get-separate-audio-per-participant-realtime)
- Zoom Realtime Media Streams (RTMS) sends individual participant audio streams, diarized transcripts and participant metadata; Zoom's native Windows/macOS Meeting SDKs expose per-speaker raw audio, while the Web SDK did not as of a 2023 forum reply. (search snippet only; the Web SDK statement is dated) — [Zoom developer blog: RTMS](https://developers.zoom.us/blog/realtime-media-streams-enterprise); [Zoom devforum](https://devforum.zoom.us/t/separate-audio-streams-for-web-sdk/81174)
- Microsoft Teams has no user-facing export of one audio file per participant according to a Tech Community thread (no official answer surfaced). (search snippet only) — [Microsoft Tech Community](https://techcommunity.microsoft.com/t5/microsoft-teams/is-it-possible-to-export-multi-channel-audio-in-teams-a/m-p/1820178)
- Benchmark evidence that separate/clean channels matter: on the same meetings, AMI headset-mix (IHM) versus single distant mic (SDM) cpWER is 21.26% vs 37.44% for NVIDIA multitalker Parakeet and 13.1% vs 16.3% for DiCoW (oracle diarization). — [HF model card](https://huggingface.co/nvidia/multitalker-parakeet-streaming-0.6b-v1); [arXiv 2510.03723](https://arxiv.org/html/2510.03723v2)
- Exclusive diarization (pyannote community-1 / pyannoteAI `exclusive`) is the supported trick for aligning word timestamps to one speaker per instant. (search snippet only) — [pyannote blog](https://pyannote.ai/blog/community-1); [pyannoteAI docs](https://docs.pyannote.ai/tutorials/diarization-asr-merge)
- Overlap detection as a first stage is part of the NOTSOFAR-1 winner's diarization pipeline (Conformer overlap detector before CSS and TS-VAD). — [NOTSOFAR-1 summary](https://arxiv.org/html/2501.17304v2)
- Separation applied only to overlapping segments was suggested by a WhisperX maintainer as worth trying (a suggestion, not a measured result). (search snippet only) — [whisperX issue #9](https://github.com/m-bain/whisperX/issues/9)
- When gating or separating audio before Whisper, apply VAD to the processed streams to avoid hallucinated text on silence, and remove cross-talk leakage by zeroing a stream when its speaker is inactive (PixIT: 34.1% -> 32.8% cpWER with WavLM; 50.1% -> 36.2% without). — [Hu et al., CHiME 2024](https://www.isca-archive.org/chime_2024/hu24_chime.pdf); [PixIT](https://arxiv.org/html/2403.02288v2)
- Self-enrollment trick (SE-DiCoW): use the diarization to find a clean stretch of each speaker elsewhere in the same recording and use it as a reference when decoding fully-overlapped regions. — [arXiv 2601.19194](https://arxiv.org/abs/2601.19194)

### Inferences
- For a local recorder, capturing microphone and system audio as two separate tracks already removes the most common overlap case in calls (the local user talking over a remote participant): each track can be transcribed independently and merged by timestamp, with diarization needed only inside the system-audio track. Residual issues are echo/bleed of the remote audio into the mic (needs echo cancellation or headphones) and overlaps among remote participants, which remain a single-channel problem.
- Per-participant streams from the platform give near-perfect attribution without any diarization model, but require a platform SDK/bot rather than passive local capture.
- A staged design is defensible on the evidence: separate tracks where available -> exclusive diarization + standard ASR as baseline -> diarization-conditioned ASR (DiCoW or multitalker Parakeet) on the mixed track, or only on regions flagged as overlapped, to recover the second speaker.

### Gaps
- No independent (non-vendor) measurement found of accuracy gains from per-participant streams versus mixed audio.
- No sourced benchmark of the "mic track + system-audio track" two-channel approach, nor of echo-bleed effects on transcription, was found; the inference above is from first principles and from the IHM-vs-SDM gap.
- No published evaluation was found of "overlap detection then selective re-decoding" as a standalone open-source recipe.
- Current (2026) status of per-participant audio in the Zoom Web SDK, Google Meet Media API and Teams was not verified against first-party documentation.
