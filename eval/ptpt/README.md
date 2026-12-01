# European Portuguese (PT-PT) multi-speaker set

Nobody has published numbers for European Portuguese multi-talker transcription (`reports/Multi speaker transcription systems.md`), so this set is how Undertalk tracks it. **The audio is not in the repo.** This page says how to build the set and what it has to contain; `node eval/ptpt.js` says how far the data on this machine is from that.

## What the set must hold

- At least 5 conversations and at least 1 hour of audio in all.
- Two-channel calls (your microphone on `mic.*`, the other people on `system.*`) and single-microphone in-person meetings, both present.
- 3-5 speakers per conversation, 10-20 minutes each, spoken in European Portuguese.
- Real overlap. Do not edit it out: it is reported separately.

## Where the audio comes from

Two sources are acceptable; check before using either.

1. **A public PT-PT corpus** whose licence allows evaluation use. Quote the licence in the PR that adds it. Looked at on 2026-12-01 and rejected: VoxPopuli (CC0) has no Portuguese in its transcribed-speech configs; LibriSpeech/MLS Portuguese are mostly Brazilian; Common Voice needs a login and is single-speaker clips; the CETEMPúblico/C-ORAL-ROM corpora are not free to redistribute or are licensed. If you know a better one, add it as a fetch recipe in `eval/prepare.js` (like `ami()`), not as committed audio.
2. **Consented recordings.** Every participant gives written consent that the audio and transcript may be kept for evaluation. Keep the consent with the recordings, not in the repo. Audio stays on your machine (`.eval/` is git-ignored).

## Building it

One folder per conversation, named whatever you like, inside a parent folder:

```text
pt-set/
  reuniao-1/
    mic.wav            (any format ffmpeg reads; optional)
    system.wav         (optional; at least one of the two)
    ref.tsv            start<TAB>end<TAB>speaker<TAB>text, in seconds, one line per utterance
  chamada-2/ ...
```

A corrected transcript exported from Undertalk works as `ref.tsv`. Overlapping utterances are simply lines whose times overlap. Words inside an utterance are spread by character count, so word times are exact per utterance and approximate inside it (the same as `libri-call`).

```bash
node eval/prepare.js --local-set pt-set      # builds .eval/data/pt-pt-reuniao-1, pt-pt-chamada-2, ...
node eval/ptpt.js                            # coverage against the bar above
node eval/run.js --set pt-pt                 # configs online and diarize+refine, only the pt-pt-* recordings
node eval/ptpt.js                            # the table below, from the newest results file
```

## What is reported

For each config, over all `pt-pt-*` recordings (WER-type numbers weighted by reference words):

- **WER** (speaker-agnostic), **cpWER**, **ORC-WER**, **WDER**: see `eval/README.md`.
- **Overlapped words**: the share of reference words whose midpoint lies where two or more speakers are active.
- **Lost in overlap**: of those words, the share deleted or recognised as another word.
- **Misattributed in overlap**: of those words, the share recognised correctly but given to the wrong speaker (best one-to-one speaker mapping, as in WDER).

`eval/run.js` prints the same three overlap numbers per recording for every set, so AMI and libri-call show them too. Nothing existing changed: the AMI and libri-call WER, WDER, cpWER, tcpWER and ORC-WER are computed exactly as before (libri-call WER 25.6 reproduced on 2026-12-01).

## Baseline

No baseline yet: the set has not been recorded. When it is, paste the table from `node eval/ptpt.js` here with the date, the speech model (Parakeet TDT 0.6B v3 is the one whose card says its Portuguese data is European) and the number of recordings.
