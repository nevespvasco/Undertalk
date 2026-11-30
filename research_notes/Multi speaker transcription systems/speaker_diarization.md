# Speaker diarization: state of the art (as of late November 2026)

Reading notes for the report writer:
- Research date: 2026-11-29. Every number below carries its source date and scoring protocol. "No collar, overlap scored" is the strict protocol; "0.25 s collar" forgives a quarter second around each reference boundary and typically cuts DER by a third to a half (see the EEND-TA rows in Q1, which give both).
- "Vendor" = number published by the organisation that makes the system. "Independent" = published by a third party. A paper by a competitor is marked "third-party, competitor".
- DER numbers from different tables are NOT comparable unless collar, overlap handling, reference labels and test split match. The NVIDIA Nemotron results use forced-aligned reference labels on AMI, AliMeeting and NOTSOFAR-1, which lowers DER against the original annotations.

## 1. Leading open-source systems and their DER on standard benchmarks

### Takeaway
As of November 2026 the top open systems are NVIDIA Nemotron 3 Diarization (Sept 2026, end-to-end, 8 speakers, streaming and offline, commercial-friendly licence), DiariZen-Large-s80-v2 (BUT, hybrid EEND + VBx clustering, non-commercial weights) and pyannote community-1 (CC-BY-4.0, clearly behind both on accuracy); the commercial pyannoteAI Precision-2/3 sit roughly level with DiariZen on public benchmarks. Typical strict-protocol DER on hard meeting and "in the wild" sets is now 10-17% for the best systems against 19-25% for pyannote 3.1.

### Cited Findings

**pyannote (open and commercial) — vendor numbers, table "last updated 2025-09", no collar, overlap scored, fully automatic**

| Benchmark | legacy 3.1 | community-1 | precision-2 (commercial) |
|---|---|---|---|
| AISHELL-4 | 12.2 | 11.7 | 11.4 |
| AliMeeting (channel 1) | 24.5 | 20.3 | 15.2 |
| AMI (IHM) | 18.8 | 17.0 | 12.9 |
| AMI (SDM) | 22.7 | 19.9 | 15.6 |
| AVA-AVD | 49.7 | 44.6 | 37.1 |
| CALLHOME (part 2) | 28.5 | 26.7 | 16.6 |
| DIHARD 3 (full) | 21.4 | 20.2 | 14.7 |
| Ego4D (dev) | 51.2 | 46.8 | 39.0 |
| MSDWild | 25.4 | 22.8 | 17.3 |
| RAMC | 22.2 | 20.8 | 10.5 |
| REPERE (phase 2) | 7.9 | 8.9 | 7.4 |
| VoxConverse (v0.3) | 11.2 | 11.2 | 8.5 |

— [pyannote/speaker-diarization-community-1 model card](https://huggingface.co/pyannote/speaker-diarization-community-1)

- community-1 is CC-BY-4.0, gated on Hugging Face (accept conditions, token), runs with pyannote.audio 4.0, takes mono 16 kHz, and adds an "exclusive speaker diarization" output (one speaker at a time, meant for aligning with transcript timestamps) — [community-1 model card](https://huggingface.co/pyannote/speaker-diarization-community-1)
- pyannoteAI Precision-3 is the newest commercial model (API and on-premises); vendor claims average DER fell from 16.02 (Precision-2) to 14.35 across 15 benchmark datasets, a 10.4% relative drop. No per-dataset table or protocol found. Exact release date not stated — [pyannoteAI changelog](https://www.pyannote.ai/changelog)
- Vendor claims Precision-3 is "34.2% more accurate, on average, than Community-1" and Precision-2 28% more accurate; self-hosted Precision-3 (Enterprise only) has three operating modes with average DER 14.3 (accuracy), 14.9 (balance), 15.5 (speed). Precision-2 is still the API default; Precision-3 is opt-in — [pyannoteAI models docs](https://docs.pyannote.ai/models)

**DiariZen (BUT, Brno) — vendor/author numbers, benchmarks updated 2025-12-09, no collar, no domain adaptation, same clustering hyperparameters for all sets**

| Dataset | pyannote 3.1 | DiariZen-Base-s80 | DiariZen-Large-s80 | DiariZen-Large-s80-v2 |
|---|---|---|---|---|
| AMI-SDM | 22.4 | 15.8 | 14.0 | 13.9 |
| AISHELL-4 | 12.2 | 10.7 | 9.8 | 10.1 |
| AliMeeting far | 24.4 | 14.1 | 12.5 | 10.8 |
| NOTSOFAR-1 (single channel) | - | 20.3 | 17.9 | 16.7 |
| MSDWild | 25.3 | 17.4 | 15.6 | 15.8 |
| DIHARD3 full | 21.7 | 15.9 | 14.5 | 14.5 |
| RAMC | 22.2 | 11.4 | 11.0 | 11.0 |
| VoxConverse | 11.3 | 9.7 | 9.2 | 9.1 |

— [DiariZen GitHub README](https://github.com/BUTSpeechFIT/DiariZen)

- DiariZen code is MIT; model weights are CC BY-NC 4.0 (research and academic use only, no commercial licence granted). Repo changelog: structured-pruning recipes and new models 2025-06-03, v2 benchmarks 2025-12-09, multi-channel WavLM support 2026-01-31 — [DiariZen GitHub README](https://github.com/BUTSpeechFIT/DiariZen)
- DiariZen architecture: structurally pruned WavLM-Large encoder with learned layer weighting, Conformer back end with powerset classification, sliding-window segmentation with overlap-add, speaker embeddings with overlap exclusion, VBx clustering with PLDA scoring. Described as the leading open-source system at time of writing (April 2026) — [DiariZen Explained tutorial, arXiv 2604.21507](https://arxiv.org/abs/2604.21507)
- DiariZen's WavLM-Large is pruned by about 80% (316M to 63M parameters) — [search summary of arXiv 2506.18623 / 2604.21507](https://arxiv.org/html/2506.18623v2)

**NVIDIA Nemotron 3 Diarization (released 2026-09-23; paper 2026-11-09) — vendor numbers. All overlap scored; collar 0 s except CALLHOME Part 2 (0.25 s). Forced-aligned reference labels for AMI, AliMeeting, NOTSOFAR-1; original labels for DIHARD III and CALLHOME**

| System | Latency | DIHARD III | CALLHOME p2 | Ali-Near | Ali-Far | AMI-MHM | AMI-SDM | NSF1-MHM | NSF1-SC |
|---|---|---|---|---|---|---|---|---|---|
| DiariZen (Large-s80-v2) | offline | 14.5 | 14.68 | 16.78 | 10.8* | 15.56 | 13.9* | 14.20 | 16.7* |
| Sortformer v2.1 (4 spk) | 30.4 s | 19.09 | 10.32 | 11.57 | 13.69 | 15.81 | 21.42 | 21.77 | 30.49 |
| Nemotron 3 | 30.4 s | 12.73 | 9.10 | 6.40 | 10.47 | 9.25 | 11.14 | 6.77 | 11.00 |
| Sortformer v2.1 | 1.04 s | 19.60 | 11.31 | 12.47 | 15.58 | 16.36 | 21.73 | 22.12 | 31.81 |
| Nemotron 3 | 1.04 s | 13.18 | 10.29 | 6.59 | 10.80 | 9.48 | 12.80 | 7.70 | 12.77 |
| Sortformer v2.1 | 0.32 s | 19.85 | 12.67 | 13.68 | 16.85 | 17.77 | 23.89 | 23.37 | 32.95 |
| Nemotron 3 | 0.32 s | 13.55 | 11.32 | 7.19 | 11.60 | 10.05 | 12.95 | 8.65 | 14.53 |
| "SOTA 09/2026" per the paper | offline | 14.1 | 10.08 | 8.60* | 10.6* | 11.06* | 13.7* | - | 16.5* |

(* = scored on original annotations, not directly comparable with the forced-aligned rows.) — [Nemotron 3 Diarization paper, arXiv 2611.12246](https://arxiv.org/pdf/2611.12246); same numbers on the [model card](https://huggingface.co/nvidia/nemotron-3-diarization)

- Nemotron 3: 31-layer Transformer with rotary position embeddings, about 99-100M parameters, up to 8 speakers, one checkpoint for offline and streaming, 10 ms output frames, initialised from a NEST self-supervised checkpoint; trained on about 10,000 h real conversation plus about 82,600 h simulated mixtures. Licence: OpenMDW v1.1, stated as ready for commercial use. Runs in NeMo v3.0, NeMo-Speech.cpp and Hugging Face Transformers — [Nemotron 3 model card](https://huggingface.co/nvidia/nemotron-3-diarization)
- NVIDIA claims a new state of the art on DIHARD III and CALLHOME, but explicitly does NOT formally claim it on AMI, AliMeeting and NOTSOFAR-1 because the reference labels differ. NVIDIA calls DiariZen "the strongest offline system" among open baselines — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)

**NVIDIA Streaming Sortformer 4spk-v2 — vendor numbers, overlap scored, collar 0 s for DIHARD III, 0.25 s for CALLHOME-part2 and CH109**

| Latency | Post-proc | DIHARD III <=4 spk | DIHARD III >=5 spk | DIHARD III full | CALLHOME-p2 full | CH109 |
|---|---|---|---|---|---|---|
| 30.4 s | no | 14.63 | 40.74 | 19.68 | 10.50 | 5.03 |
| 30.4 s | yes | 13.45 | 41.40 | 18.85 | 9.54 | 4.61 |
| 10.0 s | yes | 13.75 | 41.41 | 19.10 | 10.15 | 4.80 |
| 1.04 s | yes | 13.24 | 42.56 | 18.91 | 10.70 | 4.88 |
| 0.32 s | yes | 13.44 | 43.73 | 19.28 | 11.38 | 5.27 |

— [nvidia/diar_streaming_sortformer_4spk-v2 model card](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2)

- Streaming Sortformer v2: 117M parameters, FastConformer (17 layers) + Transformer (18 layers), max 4 speakers, CC-BY-4.0, trained mainly on English (2,445 h real + 5,150 h simulated); card lists degradation with 5+ speakers, very long recordings, non-English and noisy audio — [Sortformer v2 model card](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2)

**EEND family (single-model end-to-end) — author numbers from Fano Labs, Sept 2025. Main rows: no collar, overlap scored, no oracle VAD or speaker count. Bracketed rows: 0.25 s collar. Some baseline cells are copied from other papers.**

| Model | AISHELL-4 | Ali-far | Ali-near | AMI-Mix | AMI-SDM | CALLHOME | DIHARD III | RAMC | VoxConverse |
|---|---|---|---|---|---|---|---|---|---|
| VAD+VBx+OSD (modular) | 15.84 | 28.84 | 22.59 | 22.42 | 34.61 | 26.18 | 20.28 | 18.19 | (6.12) |
| DiaPer | 29.0 | 20.7 | 17.8 | 23.9 | 40.7 | 24.16 | 21.1 | 16.1 | (19.1) |
| pyannote 3.1 (from README) | 12.2 | 24.4 | - | 18.8 | 22.4 | 28.4 | 21.7 | 22.2 | 11.3 |
| pyannoteAI (from README, early 2025) | 11.9 | 22.5 | - | 16.6 | 20.9 | 22.2 | 17.2 | 18.4 | 9.4 |
| EEND-M2F | 15.56 | 13.20 | 10.77 | 13.86 | 19.83 | 21.28 | 16.28 | 11.13 | 15.99 |
| EEND-EDA (their re-implementation) | 13.43 | 12.30 | 9.05 | 11.31 | 16.29 | 17.62 | 15.02 | 10.60 | 15.98 |
| EEND-TA | 15.31 | 12.65 | 8.60 | 11.06 | 15.16 | 16.91 | 14.76 | 10.43 | 15.44 |
| EEND-TA, 0.25 s collar | (10.82) | (6.83) | (4.09) | (7.19) | (10.19) | (10.97) | (8.16) | (5.79) | (11.57) |
| EEND-TA + per-dataset fine-tune | 12.21 | 11.41 | 8.55 | 11.04 | 15.33 | 17.24 | 14.49 | 10.55 | 14.29 |
| EEND-TA + FT, 0.25 s collar | (7.54) | (5.16) | (4.07) | (7.15) | (10.27) | (11.09) | (8.11) | (5.96) | (10.41) |

— ["Pushing the Limits of End-to-End Diarization", arXiv 2509.14737](https://arxiv.org/html/2509.14737v1). The fetch tool warned a few cells may be shifted by table extraction; verify against the PDF before quoting an individual cell.

- EEND-TA authors say the model does not reach state of the art on AISHELL-4, CALLHOME or VoxConverse, with most errors there being speaker confusion — [arXiv 2509.14737](https://arxiv.org/html/2509.14737v1)

**Clustering upgrades on pyannote and DiariZen (BUT + NTT, Oct 2025) — no collar; number in brackets is mean speaker-count error**

| System | AMI | AISHELL-4 | AliMeeting | NOTSOFAR | MSDWild | DIHARD3 | RAMC | VoxConverse | Avg |
|---|---|---|---|---|---|---|---|---|---|
| pyannote 3.1 | 22.4 | 12.2 | 24.4 | - | 25.3 | 21.7 | 22.2 | 11.3 | 19.9 |
| pyannote + cVBx | 20.3 | 11.7 | 19.9 | - | 22.8 | 20.2 | 20.8 | 11.2 | 18.1 |
| DiariZen-Large (AHC) | 15.1 (1.06) | 9.9 (1.00) | 15.5 (0.55) | 20.9 (0.59) | 18.6 (0.72) | 15.6 (0.55) | 11.1 (0.12) | 9.5 (1.67) | 14.5 (0.78) |
| DiariZen-Large + cVBx | 13.9 (0.31) | 9.9 (0.25) | 12.4 (0.15) | 17.9 (0.43) | 15.6 (0.41) | 14.6 (0.38) | 11.0 (0.09) | 8.8 (0.98) | 13.0 (0.38) |
| SOTA 06/2025 (reference row) | 15.4 | 10.2 | 12.5 | 19.7 | 17.7 | 15.1 | 10.7 | 9.3 | 13.8 |

— ["VBx for end-to-end neural and clustering-based diarization", arXiv 2510.19572](https://arxiv.org/html/2510.19572)

**3D-Speaker (Alibaba / ModelScope) — vendor numbers, Dec 2024, protocol and collar NOT stated**

| Test | 3D-Speaker | pyannote.audio | DiariZen_WavLM |
|---|---|---|---|
| AISHELL-4 | 10.30 | 12.2 | 11.7 |
| AliMeeting | 19.73 | 24.4 | 17.6 |
| AMI-SDM | 21.76 | 22.4 | 15.4 |
| VoxConverse | 11.75 | 11.3 | 28.39 |

— [3D-Speaker GitHub](https://github.com/modelscope/3D-Speaker). The 28.39 for DiariZen on VoxConverse is contradicted by DiariZen's own 9.1-9.7 ([DiariZen README](https://github.com/BUTSpeechFIT/DiariZen)); it likely reflects an early AMI/AISHELL-only DiariZen checkpoint, but the page does not say.
- 3D-Speaker pipeline: optional overlap detection, VAD, speech segmentation, speaker embedding (CAM++ / ERes2Net family), clustering; Apache-2.0 — [3D-Speaker GitHub](https://github.com/modelscope/3D-Speaker)

**Independent benchmark 1 — ETH Zurich, Sept 2025 (listed at ICML 2026). 0.25 s collar, overlap scored, out-of-the-box settings, 196.6 h over CALLHOME (5 languages), VoxConverse v0.3, AMI, AliMeeting**
- Overall DER: pyannoteAI (Precision-2 API) 11.2%, DiariZen-Large-s80 13.3%. DiariZen reaches 5.2% on VoxConverse; Sortformer v2-streaming 7.0% on AliMeeting — [Benchmarking Diarization Models, arXiv 2509.26177](https://arxiv.org/html/2509.26177v1)
- DER by language (Zho/Eng/Deu/Jpn/Spa): DiariZen 10.1/7.0/11.6/15.6/19.1; Sortformer v2-stream 9.4/14.1/9.6/12.7/21.1; pyannote 3.1 19.8/11.5/19.0/28.8/27.3; pyannoteAI 10.0/6.6/8.3/13.8/14.3 — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1)
- DER by speaker count (1/2/3/4/5+): DiariZen 2.3/11.4/10.3/12.7/7.1; Sortformer v2-stream 4.7/10.4/14.1/13.2/22.7; pyannote 3.1 3.2/19.9/19.8/17.1/10.6; pyannoteAI 2.7/9.9/9.1/10.1/6.6 — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1)

**Independent benchmark 2 (partly vendor) — SDBench, Argmax + UCLA, Aug 2025. No collar, 13 datasets incl. Earnings-21, ICSI, AVA, Ego4D, American-Life-Podcast**
- pyannoteAI API had the lowest DER of six systems (pyannote 3.1, Picovoice Falcon, AWS Transcribe, Deepgram, pyannoteAI, SpeakerKit); Picovoice Falcon the highest but tested only on CALLHOME and AMI-IHM. Per-dataset DER is only in figures, not text. Argmax makes SpeakerKit, one of the tested systems — [SDBench, arXiv 2507.16136](https://arxiv.org/html/2507.16136v2)

**Other independent data points**
- On 22 Indian languages (Oct 2026, no collar) pooled DER was 17.58% for pyannoteAI Precision-2 and 18.31% for DiariZen md-v2 — [Anuvani-Diarization, arXiv 2610.20327](https://arxiv.org/pdf/2610.20327) (from search summary; paper not read in full)
- On the synthetic LibriConvo set, Sortformer reached 11.1% test DER against 24.4% for pyannote 3.1 — [LibriConvo, arXiv 2510.23320](https://arxiv.org/pdf/2510.23320) (search summary)

**Reverb diarization (Rev)**
- reverb-diarization-v2 is a pyannote-based model; Rev reports word-level diarization error (WDER), not DER: 0.046 on Earnings21, 0.078 on rev16, a 22.25% relative WDER gain over pyannote 3.0, across 1.25M tokens in five test suites. Licence listed as "other" — [Revai/reverb-diarization-v2 model card](https://huggingface.co/Revai/reverb-diarization-v2). sherpa-onnx's docs warn Reverb v1 carries a non-commercial licence — [sherpa-onnx diarization models](https://csukuangfj.github.io/sherpa/onnx/speaker-diarization/models.html)

### Inferences
- Ranking on strict-protocol public benchmarks, late 2026: Nemotron 3 (vendor numbers, partly on friendlier labels) >= DiariZen-Large-v2 ~ pyannoteAI Precision-2/3 > EEND-TA > community-1 > pyannote 3.1. Only the DiariZen vs pyannoteAI vs Sortformer v2 ordering has independent confirmation (ETH); Nemotron 3 is too new (two months) to have independent replication.
- The row "pyannote + cVBx" in the BUT paper (18.1 avg) matches the community-1 column of pyannote's own table almost number for number, so most of community-1's gain over 3.1 comes from the clustering change, not a better segmentation model.
- For a commercial product needing self-hosted weights, the licence filter matters more than the last DER point: Nemotron 3 (OpenMDW), Sortformer v2 (CC-BY-4.0), community-1 (CC-BY-4.0) and 3D-Speaker (Apache-2.0) are usable; DiariZen weights (CC BY-NC) and Reverb are not.
- Collar matters hugely: EEND-TA on DIHARD III is 14.76 with no collar and 8.16 with 0.25 s. Any "single-digit DER" claim should be checked for a collar.

### Gaps
- No current DER found for NeMo MSDD, TS-VAD variants (challenge systems), LS-EEND offline numbers from its own paper, FunASR's diarization, or plain ECAPA/TitaNet + spectral clustering pipelines on these benchmarks; they did not surface in 2025-2026 comparisons, which itself suggests they are no longer competitive baselines, but I could not source that.
- No DER on Earnings21 found in text form (SDBench includes it, but only in figures). Reverb reports WDER only.
- No per-dataset table or protocol for Precision-3; only the vendor's 15-dataset average.
- CHiME-8/9, MISP and DIHARD challenge reports were not reviewed. JER (Jaccard error rate) numbers were not found in any of the sources read.
- Nemotron 3 has no independent evaluation yet; the "SOTA 09/2026" reference numbers are the paper's own compilation.

## 2. Modular pipelines vs end-to-end vs hybrids, and where each fails

### Takeaway
The field has converged on two winning designs: hybrid "local end-to-end + global clustering" (pyannote, DiariZen) which handles any number of speakers and long files but is slow and loses accuracy at clustering, and fixed-capacity end-to-end models (Sortformer, Nemotron 3, EEND-TA) which are far faster and better on overlap but have a hard ceiling on speaker count. Classic fully modular pipelines (VAD + x-vectors + VBx) are now clearly behind on overlap-heavy and far-field audio.

### Cited Findings
- Classic modular VAD+VBx+OSD scores 34.61 on AMI-SDM, 28.84 on AliMeeting-far and 26.18 on CALLHOME against 15.16 / 12.65 / 16.91 for single-model EEND-TA (no collar, overlap scored) — [arXiv 2509.14737](https://arxiv.org/html/2509.14737v1)
- Fixed-capacity failure: Streaming Sortformer v2 (4-speaker cap) scores about 13-15% DER on DIHARD III sessions with <=4 speakers but 41-44% on sessions with >=5 speakers (vendor, no collar) — [Sortformer v2 model card](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2)
- Independent confirmation: Sortformer DER rises with speaker count (10.4% at 2 speakers to 22.7% at 5+), whereas DiariZen (7.1% at 5+) and pyannoteAI (6.6% at 5+) stay stable; Sortformer's dominant error is speaker confusion, linked by the authors to the 4-speaker limit — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1)
- Missed speech is the dominant error for all other systems, especially on meetings (AMI, AliMeeting). Missed segments average about 350 ms and segments under 0.5 s are under 5% of errors, so the authors attribute misses mainly to imprecise turn start/end times rather than to short turns — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1)
- Long recordings: the ETH team had to split recordings over 12 minutes at silence gaps to run offline Sortformer on AMI and AliMeeting — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1). Nemotron 3's chunked inference has no maximum duration, but the Sortformer v2 card says it "may degrade on very long recordings" — [Nemotron 3 card](https://huggingface.co/nvidia/nemotron-3-diarization); [Sortformer v2 card](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2)
- Hybrid failure at clustering: short-segment embeddings create spurious extra speakers; filtering embeddings from segments shorter than 2-4 s before clustering and switching AHC to VBx cut DiariZen's average DER from 14.5 to 13.0 and speaker-count error from 0.78 to 0.38. The authors note that filtering below 4 s can discard most speech from less dominant speakers — [arXiv 2510.19572](https://arxiv.org/html/2510.19572)
- The same paper found a bug in pyannote's constrained reassignment step (embeddings from inactive speakers wrongly included) — [arXiv 2510.19572](https://arxiv.org/html/2510.19572)
- Hybrid cost: DiariZen runs about 20x real time on an RTX A6000 against about 45x for pyannote 3.1 and about 210x for Sortformer v2 — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1). NVIDIA measures DiariZen at 20x (batch 1) against 1,340x eager / 4,385x compiled for Nemotron 3 offline on an RTX PRO 5000 Blackwell — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)
- EEND-TA (13.3M parameters) runs at RTF 0.0022 on a Xeon Gold 6330 CPU (about 460x real time) against RTF 0.35 (about 3x real time) for pyannote 3.1 on the same CPU; on an A6000 GPU, 0.00023 vs 0.011 — [arXiv 2509.14737](https://arxiv.org/html/2509.14737v1)
- Language and domain shift: pyannote 3.1 goes from 11.5% on English to 27-29% on Japanese and Spanish CALLHOME (0.25 s collar); Sortformer is worst on English/Spanish telephone but best on German/Japanese — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1)
- Far-field vs near-field: the same model loses 4-7 DER points going from close to distant microphones (Nemotron 3 AliMeeting near 6.40 vs far 10.47; NOTSOFAR-1 MHM 6.77 vs SC 11.00; EEND-TA Ali-near 8.60 vs far 12.65) — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246); [arXiv 2509.14737](https://arxiv.org/html/2509.14737v1)
- End-to-end models depend heavily on simulated training mixtures: removing simulated data was the single largest ablation loss for Nemotron 3 (+2.98 DER offline), and removing self-supervised initialisation cost +1.63 — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)
- A 2026 comparative study cited by NVIDIA found unified speech-LLM models competitive in two-speaker conditions but less robust than modular pipelines as speaker count and overlap increase — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246) (citing Tawara et al., Interspeech 2026; original not read)
- Video/egocentric audio remains unsolved for everyone: best DER on AVA-AVD is 37.1 and on Ego4D 39.0 even for Precision-2 — [community-1 model card](https://huggingface.co/pyannote/speaker-diarization-community-1)

### Inferences
- Failure-mode map: (a) many speakers (>4, or >8 for Nemotron 3) breaks fixed-capacity end-to-end models; hybrids cope. (b) Heavy overlap and far-field break classic modular pipelines and single-label systems; end-to-end and hybrids cope. (c) Unknown speaker count is a clustering problem for hybrids (over-counting from short segments) and a "phantom speaker" problem for end-to-end. (d) Long files favour hybrids and cache-based streaming models; plain offline EEND needs chunking.
- "Similar voices" and "short turns" as specific failure causes have little direct quantitative evidence in the sources read; the ETH analysis actually argues short segments are a minor share of errors, while the BUT analysis shows short segments hurt via poor embeddings (speaker confusion and miscounting), not via missed speech.
- With Nemotron 3 lifting the cap to 8 speakers at very high speed, the practical case for hybrids narrows to recordings with more than 8 speakers and to settings needing the non-NVIDIA stack.

### Gaps
- No controlled study found on similar-voice confusion (e.g. same-gender, family members) for 2025-2026 systems.
- No published results for Nemotron 3 on recordings with more than 8 speakers or multi-hour files; its card's "What does max 8-speaker diarization mean?" section is empty.
- TS-VAD and MSDD failure modes not covered by any source read.

## 3. Strongest speaker-embedding models and how much the choice matters

### Takeaway
On VoxCeleb1-O the best published embedding models are now below 0.3% EER (ReDimNet2-B6, 0.287%, 12.3M parameters), against 0.5-0.9% for the widely deployed ECAPA-TDNN, CAM++ and ERes2Net models; but the evidence says a better verification model does not automatically give better diarization, and clustering and segment handling matter at least as much.

### Cited Findings
- ReDimNet2-B6 reaches 0.287% EER on Vox1-O with 12.3M parameters and 13 GMACs; the family spans B0 (1.1M parameters, 0.33 GMACs) to B6. Paper submitted 2026-03-12, to appear at Interspeech 2026 — [ReDimNet2, arXiv 2603.11841](https://arxiv.org/abs/2603.11841)
- The ReDimNet2 repo lists B6 at 0.29 / 0.52 / 0.99 on Vox1-O / E / H, trained on VoxCeleb2 — [PalabraAI/redimnet2 wiki](https://github.com/PalabraAI/redimnet2/wiki) (from search summary)
- 3D-Speaker's supervised table (vendor): VoxCeleb1-O EER and size — Res2Net 1.56% (4.03M), ResNet34 1.05% (6.34M), ECAPA-TDNN 0.86% (20.8M), ERes2Net-base 0.84% (6.61M), CAM++ 0.65% (7.2M), ERes2NetV2 0.61% (17.8M), ERes2Net-large 0.52% (22.46M). On the harder CN-Celeb set the same models score 6.1-8.0% — [3D-Speaker GitHub](https://github.com/modelscope/3D-Speaker)
- WeSpeaker ships ResNet34/152/221/293 (with large-margin fine-tuned "LM" variants), CAM++, ECAPA512/1024, Gemini DF-ResNet114, ReDimNet2-B6, W2V-BERT 2.0 (also with VoxBlink2 data), and multilingual SimAM-ResNet34/100 trained on VoxBlink2; most have ONNX exports. Models follow the licence of their training data (VoxCeleb: CC BY 4.0) — [WeSpeaker pretrained models](https://github.com/wenet-e2e/wespeaker/blob/master/docs/pretrained.md)
- DiariZen and pyannote community-1 both rely on a WeSpeaker ResNet34-LM trained on VoxCeleb2 with a VoxCeleb2 PLDA; the BUT clustering paper tested only this one extractor — [arXiv 2510.19572](https://arxiv.org/html/2510.19572)
- Direct evidence that verification strength does not equal diarization strength: with identical VAD and clustering, ReDimNet2-B6 applied to 2 s windows (EER 0.44% on Vox1-E) gave 14.79 DER on VoxConverse and 27.97 on RAMC, while a purpose-trained frame-level encoder with far worse EER (1.51%) gave 12.35 and 21.61 (overlap excluded, no collar). The authors: "a stronger verification model is not automatically a better diarizer" — [FASTDIAR, arXiv 2610.02941](https://arxiv.org/pdf/2610.02941)
- Embeddings degrade on short windows: ReDimNet2-B6 goes from 0.34% EER on full utterances to 0.44% on 2 s windows (Vox1-E cleaned) — [arXiv 2610.02941](https://arxiv.org/pdf/2610.02941)
- Clustering change alone (same embeddings) moved DiariZen's average DER by 1.5 points and VoxConverse speaker-count error from 1.67 to 0.98 — [arXiv 2510.19572](https://arxiv.org/html/2510.19572)
- In sherpa-onnx, swapping the embedding model changes speed by about 2.5x (3D-Speaker ERes2Net-base RTF 0.297 vs NeMo TitaNet-small 0.119, one CPU thread) — [sherpa-onnx diarization models](https://csukuangfj.github.io/sherpa/onnx/speaker-diarization/models.html)

### Inferences
- VoxCeleb1-O is saturated (differences of 0.3 vs 0.6% EER are a handful of trials) and is clean, long-utterance, English-heavy; it is a weak predictor of diarization quality on 1-3 s, noisy, overlapped segments. CN-Celeb-style EER (6-8%) is a more honest picture of cross-domain discrimination.
- For diarization, the order of leverage appears to be: segmentation/overlap model, then clustering method and short-segment handling, then embedding model. Embedding choice matters more for speed/size (on-device) and for cross-recording identification than for within-file DER.

### Gaps
- No single study found that swaps embedding models (ECAPA vs CAM++ vs ResNet vs TitaNet vs ReDimNet) inside one modern diarization pipeline and reports DER on standard sets.
- EER for TitaNet-Large, W2V-BERT 2.0 and WavLM-based verification models not retrieved from primary sources; WeSpeaker's page lists the models without EER.
- No independent (non-author) verification of the ReDimNet2 0.287% figure.

## 4. Online/streaming diarization and the gap to offline

### Takeaway
Streaming is no longer much worse than offline for the best model: Nemotron 3 loses only about 0.8-3.5 DER points going from a 30 s buffer to 0.32 s, and at 0.32 s still beats offline DiariZen on directly comparable sets. But it needs a GPU; CPU-friendly streaming systems (diart, LS-EEND, FASTDIAR) are 5-25 DER points worse on hard data.

### Cited Findings
- Nemotron 3, one checkpoint, DER at 30.4 s / 1.04 s / 0.32 s input-buffer latency: DIHARD III 12.73 / 13.18 / 13.55; CALLHOME p2 9.10 / 10.29 / 11.32; AMI-SDM 11.14 / 12.80 / 12.95; NOTSOFAR-1 SC 11.00 / 12.77 / 14.53. Degradation from 30.4 s to 0.32 s is 0.79-3.53 points. The checkpoint works down to 0.08 s buffers with further loss (vendor; protocol as in Q1) — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)
- Streaming Sortformer v2: DIHARD III full 18.85 (30.4 s) vs 19.28 (0.32 s), CALLHOME-p2 9.54 vs 11.38, with post-processing (vendor) — [Sortformer v2 card](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2)
- Nemotron 3 streaming speed on RTX PRO 5000 Blackwell, batch 1, eager/compiled, as multiples of real time: 38/164 at 1.04 s, 12.5/54 at 0.32 s; Sortformer v2.1: 16/42 and 8/21. NVIDIA says the 0.32 s mode supports several parallel sessions per GPU — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)
- Independent-ish head-to-head of open streaming systems at about 1 s latency (Oct 2026, by the FASTDIAR authors, a competitor; collar 0, all reproduced from released checkpoints):

| Model | Latency | CPU RTF (1 thread) | NOTSOFAR all | VoxConverse all | DIHARD3 all | AMI (IHM-mix) | MSDWild (few) | RAMC |
|---|---|---|---|---|---|---|---|---|
| Overlap scored | | | | | | | | |
| diart | 1000 ms | 0.16 | 54.16 | 18.20 | 26.73 | 33.37 | 35.83 | 25.87 |
| LS-EEND | 1000 ms | 0.09 | 45.67 | 39.36 | 21.41 | 21.81 | 31.28 | 32.98 |
| Streaming Sortformer v2.1 | 1040 ms | 1.54 | 27.63 | 20.08 | 20.36 | 30.25 | 23.62 | 25.27 |
| FASTDIAR | 960 ms | 0.19 | 39.63 | 15.07 | 32.57 | 33.36 | 32.61 | 21.61 |
| Overlap excluded | | | | | | | | |
| diart | 1000 ms | 0.16 | 48.01 | 16.12 | 22.04 | 28.79 | 32.06 | 25.87 |
| LS-EEND | 1000 ms | 0.09 | 41.58 | 39.07 | 17.82 | 15.98 | 30.20 | 32.98 |
| Streaming Sortformer v2.1 | 1040 ms | 1.54 | 23.39 | 19.15 | 17.34 | 25.56 | 20.81 | 25.27 |
| FASTDIAR | 960 ms | 0.19 | 21.58 | 12.35 | 26.06 | 22.15 | 24.69 | 21.61 |

— [FASTDIAR, arXiv 2610.02941](https://arxiv.org/pdf/2610.02941). RTF = processing time / audio time on one thread of an AMD Threadripper PRO 5995WX; Sortformer at 1.54 is slower than real time on one CPU thread ("needs a GPU").
- Split at the 4-speaker boundary (overlap scored): Sortformer v2.1 NOTSOFAR 16.89 (<=4) vs 37.49 (>=5), VoxConverse 6.34 vs 24.53, DIHARD3 15.16 vs 41.86. Excluding overlap, Sortformer's DER grows 2.3-4.4x across the boundary against 1.2-1.5x for FASTDIAR — [arXiv 2610.02941](https://arxiv.org/pdf/2610.02941)
- LS-EEND ships one checkpoint per corpus; it leads on its in-domain sets (DIHARD3, AMI) and falls behind on the other four. It handles up to 8 speakers and hour-long recordings with linear complexity — [arXiv 2610.02941](https://arxiv.org/pdf/2610.02941); [LS-EEND, arXiv 2410.06670](https://arxiv.org/pdf/2410.06670)
- FASTDIAR (10.4M parameters) assigns one label per frame, so every overlapped region is a miss; that is its stated main limitation. It trains only on simulated VoxCeleb2 mixtures and LibriHeavyMix — [arXiv 2610.02941](https://arxiv.org/pdf/2610.02941)
- Commercial streaming: pyannoteAI Live-1 runs over WebSocket on 100 ms chunks of 16 kHz mono, claims sub-300 ms latency for speaker labels, supports up to 8 speakers and 5 hours per stream. No DER published — [pyannoteAI models docs](https://docs.pyannote.ai/models)
- Downstream check: with a streaming multi-talker ASR (Multitalker-Parakeet-v1, 1.12 s latency), Nemotron 3 gave tcpWER 13.84 / 21.18 on AMI MHM / SDM against 18.64 / 34.13 with Sortformer v2.1 and 12.66 / 17.79 with oracle diarization (vendor) — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)

### Inferences
- Two tiers of streaming exist in late 2026: GPU-class end-to-end (Nemotron 3, Sortformer) with a small offline gap, and CPU-class (diart, LS-EEND, FASTDIAR) with a large gap on meetings and overlap. Comparing FASTDIAR's table with Q1, CPU streaming systems are roughly 2-3x the DER of the best offline systems on NOTSOFAR and AMI.
- The FASTDIAR table uses original annotations and Sortformer v2.1 only; Nemotron 3 was not in it, so there is no third-party streaming comparison including Nemotron 3 yet.
- Streaming latency figures quoted by NVIDIA are input-buffer latency and exclude compute time.

### Gaps
- No CPU real-time-factor figures published for Nemotron 3 (only GPU). Whether NeMo-Speech.cpp makes it real-time on CPU is not documented in the sources read.
- No DER for pyannoteAI Live-1.
- No current numbers for online TS-VAD or streaming pyannote community-1 (diart uses older pyannote segmentation + embeddings).

## 5. CPU-only and on-device feasibility

### Takeaway
CPU-only offline diarization is practical today: pyannote-style pipelines run at roughly 3-9x real time on one desktop CPU thread via ONNX (sherpa-onnx) or about 3x in PyTorch on a server CPU, and small EEND models run hundreds of times faster than real time on CPU; the catch is that the most accurate models (DiariZen, Nemotron 3) are GPU-oriented and have no published CPU figures.

### Cited Findings
- sherpa-onnx offline diarization, one CPU thread, 56.9 s test file, RTF = time/audio (hardware not stated): pyannote segmentation-3.0 + 3D-Speaker ERes2Net-base 0.297 (fp32) / 0.241 (int8); + NeMo TitaNet-small 0.119 / 0.110. Reverb-v1 segmentation + 3D-Speaker 0.452 / 0.393; + TitaNet 0.202 / 0.170 — [sherpa-onnx diarization models](https://csukuangfj.github.io/sherpa/onnx/speaker-diarization/models.html)
- sherpa-onnx takes either a fixed speaker count (`--clustering.num-clusters`) or a cosine threshold (`--clustering.cluster-threshold`, default 0.5; larger gives fewer speakers); input must be 16 kHz mono 16-bit. The documented tool is offline only (`sherpa-onnx-offline-speaker-diarization`); no streaming diarization or Sortformer support is mentioned on that page — [sherpa-onnx diarization models](https://csukuangfj.github.io/sherpa/onnx/speaker-diarization/models.html)
- pyannote 3.1 (8.1M parameters total for segmentation + embedding) on an Intel Xeon Gold 6330 CPU: RTF 0.35 (about 3x real time) on DIHARD III eval; EEND-TA (13.3M) RTF 0.0022, EEND-M2F 0.0036, EEND-EDA 0.0027 on the same CPU — [arXiv 2509.14737](https://arxiv.org/html/2509.14737v1)
- community-1 "runs on CPU by default" in pyannote.audio 4; no timing given — [community-1 model card](https://huggingface.co/pyannote/speaker-diarization-community-1)
- On Apple silicon (M2 Ultra, float16), Argmax SpeakerKit (built on pyannote v3) is reported 9.6x faster than pyannote v3.1 with comparable DER; pyannote's speed factor in their table is 373-446x real time. Picovoice Falcon was second fastest and had the highest DER (two datasets only). Vendor-run by Argmax — [SDBench, arXiv 2507.16136](https://arxiv.org/html/2507.16136v2)
- Subsampling embedding windows (stride 4) costs 0.01-0.06 absolute DER (i.e. 1-6 points) for 15-38x speedups in SDBench's ablation — [arXiv 2507.16136](https://arxiv.org/html/2507.16136v2)
- CPU streaming, one Threadripper thread: LS-EEND RTF 0.09, diart 0.16, FASTDIAR 0.19 (about 5x real time), Streaming Sortformer v2.1 1.54 (slower than real time) — [arXiv 2610.02941](https://arxiv.org/pdf/2610.02941)
- A community ONNX packaging of a pyannote-style pipeline reports about 1.9x real time on plain CPU and about 1.2 GB memory — [42ailab/Speaker-Diarization-Models card](https://huggingface.co/42ailab/Speaker-Diarization-Models) (from search summary; unverified third-party card)
- Other packagings found: pyannote-rs (Rust, ONNX segmentation-3.0 + embeddings) — [pyannote-rs](https://github.com/doc/pyannote-rs) (URL as returned by search; verify); Nemotron 3 via NeMo-Speech.cpp — [Nemotron 3 card](https://huggingface.co/nvidia/nemotron-3-diarization); Sortformer v2 has GGUF listings — [Sortformer v2 card](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2)
- DiariZen's pruned WavLM (63M parameters) runs about 20x real time on a GPU — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1)

### Inferences
- For an Electron/JS desktop app running in a worker (as in this project), the realistic CPU options are: sherpa-onnx (pyannote segmentation-3.0 + small embedding, about 4-9x real time per thread, pyannote-3.x-level accuracy, i.e. about 19-25% strict DER on hard sets) or a ported small EEND model. Nothing at DiariZen/Nemotron accuracy has a documented CPU or browser/WASM path.
- pyannote segmentation-3.0 weights are MIT-licensed per pyannote's prior releases, but that was not re-verified in this session; check before shipping.
- Embedding extraction, not segmentation, dominates CPU time in modular pipelines (TitaNet-small vs ERes2Net-base changes total RTF 2.5x), so embedding-model size and window stride are the main speed levers.

### Gaps
- No CPU RTF for community-1 under pyannote.audio 4, for DiariZen, or for Nemotron 3.
- No WebAssembly / onnxruntime-web diarization benchmarks found.
- sherpa-onnx hardware for the RTF table is unstated; no DER published for sherpa-onnx's pipeline.
- Whether sherpa-onnx has added Sortformer/Nemotron or streaming diarization since that docs page was written was not checked against its release notes.

## 6. Speaker identification across recordings (enrolment, voice prints)

### Takeaway
Diarization labels are only consistent within one recording; cross-recording identity is a separate step that every system implements the same way: store one embedding ("voiceprint") per known person and match each diarized speaker's embedding against it with a similarity threshold. Only commercial offerings package this; open pipelines leave it to the integrator.

### Cited Findings
- pyannoteAI: enrolment via `/v1/voiceprint` with an audio sample of the person (one voiceprint per person); identification via `/v1/identify`, which diarizes the new file and labels each speaker with an enrolled name or "unknown". pyannoteAI does not keep a voiceprint database: job output is deleted after 24 h and the client must store voiceprints, which remain reusable indefinitely — [pyannoteAI voiceprint tutorial](https://docs.pyannote.ai/tutorials/identification-with-voiceprints)
- `matching.exclusive` defaults to true (one voiceprint cannot match two speakers). The docs warn a voiceprint can match a speaker even when that person is absent, and advise reviewing confidence scores and setting thresholds. Voiceprints are language-agnostic and do not improve diarization accuracy itself — [pyannoteAI voiceprint tutorial](https://docs.pyannote.ai/tutorials/identification-with-voiceprints)
- Voiceprint identification is available for Precision-2 and Precision-3 only, not for community-1 — [pyannoteAI models docs](https://docs.pyannote.ai/models)
- Matching a pooled offline enrolment embedding against streaming frame-level embeddings recovers more than half of the accuracy lost by streaming encoders (EER 1.51% to 0.86%); the authors note enrolment is rarely time-critical, so profiles can be built offline — [arXiv 2610.02941](https://arxiv.org/pdf/2610.02941)
- Cross-domain speaker verification is much harder than VoxCeleb suggests: the same models at 0.5-0.9% EER on VoxCeleb1-O score 6-8% on CN-Celeb — [3D-Speaker GitHub](https://github.com/modelscope/3D-Speaker)
- sherpa-onnx distributes speaker-recognition (embedding) ONNX models usable for enrolment and matching alongside its diarization tool — [sherpa-onnx diarization models](https://csukuangfj.github.io/sherpa/onnx/speaker-diarization/models.html)
- Nemotron 3 / Sortformer output speaker channels ordered by first arrival within a recording; no cross-recording identity mechanism is described — [Nemotron 3 card](https://huggingface.co/nvidia/nemotron-3-diarization)

### Inferences
- End-to-end models (Sortformer, Nemotron 3, EEND-TA) do not expose speaker embeddings, so cross-recording identification with them requires a separate embedding model run over each diarized speaker's non-overlapped speech. Hybrid pipelines (pyannote, DiariZen, sherpa-onnx) already compute per-speaker embeddings and can reuse the cluster centroid as the voiceprint.
- Expect meaningful false matches in real meeting audio: channel/microphone change between enrolment and test is exactly the CN-Celeb-style mismatch where EER is 10x worse than headline numbers. An "unknown" class and a tunable threshold are necessary, as pyannoteAI's own docs warn.
- Voiceprints are biometric data; pyannoteAI's design choice to not retain them shifts storage and consent obligations to the integrator.

### Gaps
- No published accuracy figures (identification error, false-accept rates) for pyannoteAI voiceprints or any open cross-recording identification pipeline on meeting data.
- pyannoteAI's scoring function and default threshold are not documented in the pages read.
- Did not find how much enrolment audio is needed for stable voiceprints in any primary source.

## 7. Speaker counting accuracy, and the collar/overlap settings behind reported numbers

### Takeaway
Counting is still imperfect: the best systems are off by about 0.2-0.4 speakers on average per recording, and counting error grows steeply past 4-5 speakers; Nemotron 3 gets the count exactly right on about 81% of DIHARD III recordings offline. Most 2025-2026 sources now report the strict protocol (no collar, overlap scored), with CALLHOME the standing exception at 0.25 s collar; reference-label choice has become a third hidden variable.

### Cited Findings
- EEND-TA per-speaker-count DER / mean speaker-counting error: 2 spk 9.02 / 0.07; 3 spk 15.02 / 0.40; 4 spk 14.02 / 0.34; 5 spk 23.81 / 1.00; 6 spk 14.55 / 0.97; 7 spk 13.47 / 1.22; 8 spk 18.96 / 1.56. A variant trained for up to 4 speakers is off by 4.19 speakers on 8-speaker recordings — [arXiv 2509.14737](https://arxiv.org/html/2509.14737v1)
- DiariZen-Large with default agglomerative clustering has mean speaker-count error 0.78 averaged over eight datasets (1.67 on VoxConverse, 1.06 on AMI); with constrained VBx and short-segment filtering it drops to 0.38 (0.98 on VoxConverse, 0.31 on AMI) — [arXiv 2510.19572](https://arxiv.org/html/2510.19572)
- Spurious speakers come mostly from embeddings of short segments: a t-SNE analysis shows an extra cluster made almost entirely of short-segment embeddings — [arXiv 2510.19572](https://arxiv.org/html/2510.19572)
- Nemotron 3 speaker-count accuracy on DIHARD III full set is 81.47% at 30.4 s latency (vendor). Its "phantom loss" cuts speaker-count mean absolute error on the pooled evaluation set from 0.222 to 0.157 offline and from 0.491 to 0.270 at 0.32 s latency, with DER unchanged — [Nemotron 3 card](https://huggingface.co/nvidia/nemotron-3-diarization); [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)
- pyannote says community-1 brings significant improvement in speaker counting and assignment over 3.1; no counting metric is published. Users can pass `num_speakers` or `min_speakers`/`max_speakers` — [community-1 model card](https://huggingface.co/pyannote/speaker-diarization-community-1)
- Neither independent benchmark (ETH, SDBench) reports speaker-counting accuracy — [arXiv 2509.26177](https://arxiv.org/html/2509.26177v1); [arXiv 2507.16136](https://arxiv.org/html/2507.16136v2)

**Protocol used by each source cited in these notes**

| Source | Collar | Overlap | Notes |
|---|---|---|---|
| pyannote model card (2025-09) | none | scored | fully automatic, no oracle count |
| DiariZen README (2025-12) | none | not stated (pyannote-style, scored) | single-channel NOTSOFAR, mono AISHELL-4 |
| NVIDIA Sortformer v2 card | 0 s DIHARD III; 0.25 s CALLHOME/CH109 | scored | post-processing tuned on dev splits |
| NVIDIA Nemotron 3 (2026-09/11) | 0 s; 0.25 s CALLHOME | scored | forced-aligned references for AMI, AliMeeting, NOTSOFAR-1 |
| EEND-TA paper (2025-09) | none (0.25 s in brackets) | scored | no oracle VAD/count |
| BUT VBx paper (2025-10) | none | not stated | thresholds tuned on dev |
| ETH benchmark (2025-09) | 0.25 s | scored | out-of-the-box, global DER |
| SDBench (2025-08) | none | not stated | pyannote global aggregation |
| FASTDIAR (2026-10) | 0 s | both scored and excluded | streaming, ~1 s latency |
| 3D-Speaker README (2024-12) | not stated | not stated | |

— sources as linked in each row's section above: [pyannote](https://huggingface.co/pyannote/speaker-diarization-community-1), [DiariZen](https://github.com/BUTSpeechFIT/DiariZen), [Sortformer v2](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2), [Nemotron 3](https://arxiv.org/pdf/2611.12246), [EEND-TA](https://arxiv.org/html/2509.14737v1), [VBx](https://arxiv.org/html/2510.19572), [ETH](https://arxiv.org/html/2509.26177v1), [SDBench](https://arxiv.org/html/2507.16136v2), [FASTDIAR](https://arxiv.org/pdf/2610.02941), [3D-Speaker](https://github.com/modelscope/3D-Speaker)

- Size of the collar effect on identical outputs: EEND-TA drops from 14.76 to 8.16 on DIHARD III, 16.91 to 10.97 on CALLHOME, 15.16 to 10.19 on AMI-SDM and 12.65 to 6.83 on AliMeeting-far when a 0.25 s collar is applied — [arXiv 2509.14737](https://arxiv.org/html/2509.14737v1)
- Reference labels matter: NVIDIA argues the original AMI/AliMeeting/NOTSOFAR-1 annotations label substantial within-segment silences as speech and overestimate speaker activity, so it scores against forced-aligned labels and warns the results are not comparable to others; it calls DER "a highly annotation-style-dependent metric" and uses downstream tcpWER as a cross-check — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)
- On VoxConverse, a gap-filling post-process (0.5 s) tuned to that dataset's labelling convention contributes to the DiariZen gain; one published VoxConverse "SOTA" (4.0, collar) is flagged as potentially biased by tuning on the test set — [arXiv 2510.19572](https://arxiv.org/html/2510.19572); [arXiv 2509.14737](https://arxiv.org/html/2509.14737v1)
- The CHiME-8 NOTSOFAR-1 leaderboard's 22.2% tcpWER is a macro-average, not the pooled figure other papers use — another aggregation trap — [arXiv 2611.12246](https://arxiv.org/pdf/2611.12246)

### Inferences
- A practical rule for readers: with up to about 4 speakers the best systems usually get the count right or are off by one in a minority of files; beyond 5 speakers expect to be off by about one speaker on average, and fixed-capacity models fail outright beyond their cap. Supplying the true count (or a max) when it is known remains worthwhile for hybrid pipelines.
- Part of Nemotron 3's large margin on AMI/AliMeeting/NOTSOFAR (e.g. 6.77 vs DiariZen 14.20 on NSF1-MHM) likely reflects training on tight forced-aligned labels and being scored on the same style, since "missed speech at boundaries" is the dominant error for systems trained on looser labels; the tcpWER gains (DiCoW 10.47 vs 18.57 on NSF1-MHM) show the improvement is nonetheless real downstream.
- When comparing vendor claims, check four things: collar, overlap scored, reference labels, and pooled vs macro averaging.

### Gaps
- No standard, widely reported speaker-counting metric: sources use mean speaker-count error, accuracy, or MAE on different sets, so cross-system comparison of counting is not possible from published data.
- No counting figures for pyannote community-1, Precision-2/3, or Sortformer v2 found in text form.
- JER is essentially absent from 2025-2026 reporting in the sources read.
