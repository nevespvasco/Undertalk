# Spec: European Portuguese multi-speaker evaluation set

- Status: in progress (tooling done; the recordings themselves are not)
- Owner: —
- Related: issue #82 (part of #68), `eval/ptpt/README.md`, `eval/README.md`

## Goal

Speaker-attributed accuracy in PT-PT is a number we can track, with overlap reported on its own, without touching the pipeline.

## Done when

- [x] `node eval/prepare.js --local-set <folder>` builds one `pt-pt-*` recording per sub-folder (two-channel and single-channel both supported)
- [x] `node eval/run.js --set pt-pt` runs only those recordings, by default with `online` and `diarize+refine`
- [x] Every run reports WER, cpWER, ORC-WER (already there) plus the share of overlapped words and the share lost / misattributed inside overlap (`overlapLoss` in `eval/metrics.js`), per recording; `node eval/ptpt.js` aggregates the PT-PT recordings per config
- [x] `node eval/ptpt.js` says what the set still lacks against the bar (1 h, 5 conversations, both channel layouts)
- [x] Existing AMI and libri-call numbers unchanged (libri-call WER 25.6 reproduced)
- [ ] At least 1 hour over at least 5 conversations recorded or sourced, with licence/consent — **blocked on data**: no public PT-PT multi-speaker corpus with a usable licence was found (see `eval/ptpt/README.md`); needs consented recordings
- [ ] Baseline numbers in `eval/README.md` for each installed speech model — follows the data
- Empty / no-data behaviour: `--set pt-pt` without recordings fails with a pointer to the README; `eval/ptpt.js` prints the coverage gap and "no PT-PT results yet".

## Out of scope

- Any change to ASR, diarization or speaker code.

## Constraints

- Privacy: audio and consent never committed; `.eval/` is git-ignored.
- Platforms: Node only; ffmpeg for `--local-set` conversion.

## Test plan

- Automated: `test/eval-metrics.test.js` (overlapLoss), `test/eval-ptpt.test.js` (set membership, coverage, aggregation)
- Manual: `node eval/run.js --only libri-call --configs online` prints the new overlap columns; WER 25.6 as in the README.
