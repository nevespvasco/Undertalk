'use strict';
// After-recording speaker diarization, the pure half (no I/O, no models).
//
// While recording, each VAD utterance gets one voice embedding and one speaker, so a turn change without a pause, or
// two people talking at once, all goes to one person. After Stop the ASR worker runs a real diarization pass over each
// channel's spooled audio (pyannote segmentation-3.0 + the voice model, see ../asr/worker.js) and returns speaker
// turns. This module turns those turns into labels:
//   - toTimeline: spool positions -> note timeline (pauses make the spool and the timeline drift apart),
//   - assignWords: each stored word goes to the speaker whose turn overlaps it most, with ~200 ms of slack for word
//     timing errors near turn boundaries,
//   - mapSpeakers: the final speakers take over the live ids by time overlap (Hungarian), so names the user typed
//     during the meeting stay attached,
//   - planChannel: which stored utterances keep their speaker, change it, or are cut where the speaker changes.
const { hungarian } = require('./hungarian');

const RATE_PER_MS = 16;     // samples per millisecond at 16 kHz
const MIN_WORD_MS = 40;     // a word with no duration is treated as this long around its time
const OVERLAP_SHARE = 0.3;  // a word is "overlapped" when a second speaker covers at least this share of it
const SNAP_MAX_WORDS = 2;   // a stray run of at most this many words…
const SNAP_MAX_MS = 1000;   // …and this long, between two words of one speaker, may snap back to that speaker

const overlapMs = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

// Diarization turns are in seconds of spooled audio. stretches: [{ at: spool sample where a stretch of audio starts,
// ms: where that stretch starts on the note timeline }] (one per start/resume). A turn that runs across a pause is cut
// in two. -> [{ startMs, endMs, speaker }] sorted by start.
function toTimeline(turns, stretches) {
  const st = [...stretches].sort((a, b) => a.at - b.at);
  const out = [];
  for (const t of turns) {
    const s = Math.round(t.start * 16000), e = Math.round(t.end * 16000);
    for (let k = 0; k < st.length; k++) {
      const from = st[k].at, to = k + 1 < st.length ? st[k + 1].at : Infinity;
      const a = Math.max(s, from), b = Math.min(e, to);
      if (b <= a) continue;
      out.push({ startMs: Math.round(st[k].ms + (a - from) / RATE_PER_MS), endMs: Math.round(st[k].ms + (b - from) / RATE_PER_MS), speaker: t.speaker });
    }
  }
  return out.sort((x, y) => x.startMs - y.startMs || x.endMs - y.endMs);
}

// words: [{ startMs, endMs }] on the timeline; turns: [{ startMs, endMs, speaker }].
// -> [{ speaker, overlap }] in the order of `words` (speaker null when there are no turns at all).
function assignWords(words, turns, { tolerance = 200 } = {}) {
  const span = (w) => {
    if (w.endMs - w.startMs >= MIN_WORD_MS) return [w.startMs, w.endMs];
    const mid = (w.startMs + w.endMs) / 2;
    return [mid - MIN_WORD_MS / 2, mid + MIN_WORD_MS / 2];
  };
  const out = words.map((w) => {
    const [s, e] = span(w);
    const cover = new Map();
    let nearest = null, gapBest = Infinity;
    for (const t of turns) {
      const o = overlapMs(s, e, t.startMs, t.endMs);
      if (o > 0) { cover.set(t.speaker, (cover.get(t.speaker) || 0) + o); continue; }
      const gap = t.startMs >= e ? t.startMs - e : s - t.endMs;
      if (gap < gapBest) { gapBest = gap; nearest = t.speaker; }
    }
    if (!cover.size) return { speaker: nearest, overlap: false }; // a word in a gap goes to the closest turn
    const ranked = [...cover].sort((a, b) => b[1] - a[1]);
    return { speaker: ranked[0][0], overlap: ranked.length > 1 && ranked[1][1] >= OVERLAP_SHARE * (e - s) };
  });

  // Word timings are off by 100-200 ms near turn boundaries. A short run of words between two words of the same
  // speaker snaps back to that speaker when, with the boundaries moved by `tolerance`, that speaker covers most of it.
  // A real backchannel ("yeah") sits clear of the other speaker's turns and is left alone.
  const order = words.map((_, i) => i).sort((a, b) => words[a].startMs - words[b].startMs || a - b);
  for (let k = 1; k < order.length - 1; k++) {
    const x = out[order[k]].speaker;
    const y = out[order[k - 1]].speaker;
    if (x === y || y === null) continue;
    let end = k;
    while (end + 1 < order.length && out[order[end + 1]].speaker === x && end - k + 1 < SNAP_MAX_WORDS + 1) end++;
    if (end - k + 1 > SNAP_MAX_WORDS || end + 1 >= order.length || out[order[end + 1]].speaker !== y) continue;
    const [s] = span(words[order[k]]), [, e] = span(words[order[end]]);
    if (e - s > SNAP_MAX_MS) continue;
    let covered = 0;
    for (const t of turns) if (t.speaker === y) covered += overlapMs(s, e, t.startMs - tolerance, t.endMs + tolerance);
    if (covered >= 0.5 * (e - s)) for (let i = k; i <= end; i++) out[order[i]].speaker = y;
  }
  return out;
}

const idNumber = (id, prefix) => (String(id).startsWith(prefix) ? Number(String(id).slice(prefix.length)) || 0 : 0);

// The final speakers take over the live ids they overlap most in time, one to one, so a name typed during the
// meeting stays with the voice it was typed for. live: [{ speakerId, startMs, endMs }] (the stored utterances, with
// the speaker the live pass gave them); turns: [{ speaker, startMs, endMs }]. usedIds: ids already taken in this
// note (new speakers get fresh numbers after them).
// -> { map: Map(finalSpeaker -> speakerId), born: [speakerId] }
function mapSpeakers(live, turns, { prefix = 's', usedIds = [] } = {}) {
  const finals = [...new Set(turns.map((t) => t.speaker))];
  const ids = [...new Set(live.map((l) => l.speakerId).filter(Boolean))];
  const ov = finals.map((f) => ids.map((id) => {
    let s = 0;
    for (const t of turns) if (t.speaker === f) for (const l of live) if (l.speakerId === id) s += overlapMs(t.startMs, t.endMs, l.startMs, l.endMs);
    return s;
  }));
  const pick = ids.length ? hungarian(ov.map((row) => row.map((x) => -x))) : new Int32Array(finals.length).fill(-1);
  let next = Math.max(0, ...usedIds.map((id) => idNumber(id, prefix)), ...ids.map((id) => idNumber(id, prefix))) + 1;
  const map = new Map(), born = [];
  // new speakers are numbered in order of first appearance
  const firstAt = (f) => Math.min(...turns.filter((t) => t.speaker === f).map((t) => t.startMs));
  for (const fi of finals.map((_, i) => i).sort((a, b) => firstAt(finals[a]) - firstAt(finals[b]))) {
    const j = pick[fi];
    if (j >= 0 && ov[fi][j] > 0) map.set(finals[fi], ids[j]);
    else { const id = `${prefix}${next++}`; map.set(finals[fi], id); born.push(id); }
  }
  return { map, born };
}

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Where a speaker change may sit inside an utterance. The diarization's turns flicker by 0.2-1 s around a real change, and
// sometimes with no change at all, and every word follows them: on real calls over half the cuts landed mid-sentence ("My" |
// "parent profile?", "We can do" | "it next week"). People hand over at a pause or at the end of a sentence, so:
//   1. each change moves to the best word boundary within SHIFT_MS of where the turns put it (a pause counts up to 800 ms, a
//      sentence end adds 400 and a comma 150, so a long pause beats punctuation that has none), as long as both parts keep at least one word;
//   2. a fragment (at most FRAG_WORDS words, or shorter than FRAG_MS) that is not a sentence of its own joins the part it
//      shares a sentence with, smallest first, until nothing changes. A real one-word reply ("Yeah.") is a sentence and stays.
//      A sentence is bounded by its punctuation, a pause of PAUSE_MS or more (not every model writes punctuation), or the
//      edges of the utterance.
const SHIFT_MS = 700;
const PAUSE_MS = 300;
const FRAG_WORDS = 2;
const FRAG_MS = 800;
const endsSentence = (w) => /[.?!…]["')\]]*$/.test(String(w || ''));
const endsClause = (w) => /[,;:—–]["')\]]*$/.test(String(w || ''));

// How good a cut just before word i is (words: [[text, startMs, endMs], ...]). A long pause outweighs punctuation with none.
function boundaryScore(words, i) {
  const prev = words[i - 1][0];
  const gap = Math.max(0, words[i][1] - words[i - 1][2]);
  return (endsSentence(prev) ? 400 : endsClause(prev) ? 150 : 0) + Math.min(gap, 800);
}

// words: [[text, startMs, endMs], ...] (any common origin); labels: speaker per word. -> new labels (same length)
function tidyLabels(words, labels) {
  const n = words.length;
  const out = labels.slice();
  if (n < 2) return out;
  const runs = () => {
    const r = [];
    for (let i = 0; i < n; i++) { if (!r.length || out[i] !== out[r[r.length - 1].from]) r.push({ from: i, to: i }); else r[r.length - 1].to = i; }
    return r;
  };
  const score = (i) => boundaryScore(words, i);
  // 1. each change moves to the best boundary near it
  let r = runs();
  for (let k = 1; k < r.length; k++) {
    const at = r[k].from;
    const t = words[at][1];
    let best = at, bestScore = score(at);
    for (let i = r[k - 1].from + 1; i <= r[k].to; i++) {
      if (i === at || Math.abs(words[i][1] - t) > SHIFT_MS) continue;
      const sc = score(i);
      if (sc > bestScore) { best = i; bestScore = sc; }
    }
    if (best === at) continue;
    const a = out[r[k - 1].from], b = out[at];
    for (let i = r[k - 1].from; i <= r[k].to; i++) out[i] = i < best ? a : b;
    r = runs();
  }
  // 2. fragments join the part they share a sentence with
  const boundary = (i) => endsSentence(words[i - 1][0]) || words[i][1] - words[i - 1][2] >= PAUSE_MS; // a sentence may begin at word i
  for (let guard = 0; guard < n; guard++) {
    r = runs();
    if (r.length < 2) break;
    let changed = false;
    // the smallest fragment first: of "The same" | "time." it is "time." that joins, not the other way round
    const order = r.map((_, k) => k).sort((x, y) => (r[x].to - r[x].from) - (r[y].to - r[y].from) || (words[r[x].to][2] - words[r[x].from][1]) - (words[r[y].to][2] - words[r[y].from][1]));
    for (const k of order) {
      if (changed) break;
      const { from, to } = r[k];
      if (to - from + 1 > FRAG_WORDS && words[to][2] - words[from][1] >= FRAG_MS) continue;
      const startsSentence = from === 0 || boundary(from);
      const closes = to === n - 1 || boundary(to + 1);
      if (startsSentence && closes) continue;
      const prev = k > 0 ? r[k - 1] : null, next = k + 1 < r.length ? r[k + 1] : null;
      let into;
      if (prev && !startsSentence) into = prev;          // it finishes the sentence before it
      else if (next && !closes) into = next;             // it starts the sentence after it
      else into = !prev ? next : !next ? prev : (prev.to - prev.from >= next.to - next.from ? prev : next);
      for (let i = from; i <= to; i++) out[i] = out[into.from];
      changed = true;
    }
    if (!changed) break;
  }
  return out;
}

// Cut one stored utterance where its words change speaker. seg: { startMs, endMs, text, words: [[word, startMs,
// endMs], ...] relative to the segment start }; labels: speaker per word. -> [{ startMs, endMs, text, words,
// speakerId }] (one part when the speaker does not change), or null when the words do not spell the text (then the
// caller labels the utterance as a whole).
function splitByWords(seg, labels) {
  const words = seg.words || [];
  if (!words.length || squash(words.map((w) => w[0]).join(' ')) !== squash(seg.text)) return null;
  const parts = [];
  for (let i = 0; i < words.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.speakerId === labels[i]) { last.w.push(words[i]); continue; }
    parts.push({ speakerId: labels[i], w: [words[i]] });
  }
  return parts.map((p, k) => {
    const startMs = k === 0 ? seg.startMs : seg.startMs + p.w[0][1];
    const endMs = k === parts.length - 1 ? seg.endMs : seg.startMs + parts[k + 1].w[0][1];
    const off = startMs - seg.startMs;
    return { startMs, endMs, text: p.w.map((w) => w[0]).join(' '), words: p.w.map(([t, s, e, o]) => (o ? [t, s - off, e - off, 1] : [t, s - off, e - off])), speakerId: p.speakerId };
  });
}

// Plan the relabelling of one channel. segments: the utterances of this recording on this channel, [{ id, startMs,
// endMs, text, speakerId, words }]; turns: timeline turns. -> { map, born, changes: [{ id, parts }] } where `parts`
// replaces the utterance (only utterances that change are listed), plus `words`/`overlapped` counts.
// exclusive: optional timeline turns with one speaker per moment (the owned pipeline's); when given, each word goes
// to the speaker that dominates that moment, while `turns` (overlap included) still flag overlapped words.
// tidy: move cuts to pauses and sentence ends and keep fragments with their sentence (tidyLabels); false = cut where the turns say.
function planChannel({ segments, turns, exclusive = null, prefix = 's', usedIds = [], tolerance = 200, tidy = true }) {
  const { map, born } = mapSpeakers(segments, turns, { prefix, usedIds });
  const changes = [];
  let nWords = 0, overlapped = 0;
  for (let seg of segments) {
    const words = (seg.words || []).map(([, s, e]) => ({ startMs: seg.startMs + s, endMs: seg.startMs + e }));
    let parts = null;
    let flagChanged = false;
    if (words.length) {
      const got = assignWords(words, turns, { tolerance });
      if (exclusive?.length) assignWords(words, exclusive, { tolerance }).forEach((x, i) => { if (x.speaker !== null) got[i].speaker = x.speaker; });
      nWords += got.length;
      overlapped += got.filter((g) => g.overlap).length;
      // an overlapped word (two people talking at once) carries a fourth element, 1; redone from scratch on every pass
      const flagged = seg.words.map(([t, s, e], i) => (got[i].overlap ? [t, s, e, 1] : [t, s, e]));
      flagChanged = flagged.some((w, i) => (w[3] || 0) !== (seg.words[i][3] || 0));
      seg = { ...seg, words: flagged };
      // a word with no turn near it keeps the label of its neighbours (or the utterance's own)
      const labels = got.map((g) => (g.speaker === null ? null : map.get(g.speaker)));
      for (let i = 0; i < labels.length; i++) if (!labels[i]) labels[i] = labels[i - 1] || labels.find(Boolean) || seg.speakerId;
      parts = splitByWords(seg, tidy ? tidyLabels(seg.words, labels) : labels);
      if (!parts) parts = [{ ...pick(seg), speakerId: majority(words, labels) || seg.speakerId }];
    } else {
      const cover = new Map();
      for (const t of turns) { const o = overlapMs(seg.startMs, seg.endMs, t.startMs, t.endMs); if (o > 0) cover.set(t.speaker, (cover.get(t.speaker) || 0) + o); }
      const best = [...cover].sort((a, b) => b[1] - a[1])[0];
      parts = [{ ...pick(seg), speakerId: best ? map.get(best[0]) : seg.speakerId }];
    }
    if (parts.length > 1 || parts[0].speakerId !== seg.speakerId || flagChanged) changes.push({ id: seg.id, parts });
  }
  return { map, born, changes, words: nWords, overlapped };
}

const pick = (seg) => ({ startMs: seg.startMs, endMs: seg.endMs, text: seg.text, words: seg.words || null });

function majority(words, labels) {
  const dur = new Map();
  words.forEach((w, i) => { if (labels[i]) dur.set(labels[i], (dur.get(labels[i]) || 0) + Math.max(1, w.endMs - w.startMs)); });
  return [...dur].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

// The stretches where `speaker` talks alone, longest first, up to `maxSec` in all (each at least `minSec`): the audio
// a voice print and a pitch for that speaker are taken from. turns: [{ start, end, speaker }] in seconds.
// -> [[start, end], ...] in seconds
function soloStretches(turns, speaker, { maxSec = 30, minSec = 0.5 } = {}) {
  const others = turns.filter((t) => t.speaker !== speaker).map((t) => [t.start, t.end]).sort((a, b) => a[0] - b[0]);
  const solo = [];
  for (const t of turns) {
    if (t.speaker !== speaker) continue;
    let cur = [[t.start, t.end]];
    for (const [a, b] of others) {
      if (b <= t.start || a >= t.end) continue;
      cur = cur.flatMap(([s, e]) => [[s, Math.min(e, a)], [Math.max(s, b), e]].filter(([x, y]) => y > x));
    }
    solo.push(...cur);
  }
  solo.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
  const out = [];
  let total = 0;
  for (const [s, e] of solo) {
    if (e - s < minSec || total >= maxSec) continue;
    const take = Math.min(e - s, maxSec - total);
    out.push([s, s + take]);
    total += take;
  }
  return out;
}

module.exports = { toTimeline, assignWords, mapSpeakers, splitByWords, tidyLabels, boundaryScore, planChannel, soloStretches };
