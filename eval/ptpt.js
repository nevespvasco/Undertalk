#!/usr/bin/env node
'use strict';
// The European Portuguese (PT-PT) multi-speaker set: which recordings belong to it, whether it meets the bar the issue set,
// and its numbers per configuration (WER, cpWER, ORC-WER, overlap) from the results files eval/run.js saves.
//
//   node eval/ptpt.js                 coverage of .eval/data/pt-pt-* and the table from the newest .eval/results/*.json
//   node eval/ptpt.js results.json    the table from a given results file
//
// The audio is never committed (see eval/ptpt/README.md for how to build the set). Recordings are folders named pt-pt-*
// in .eval/data, made by `node eval/prepare.js --local-set <folder>` (or --local one at a time).
const fs = require('node:fs');
const path = require('node:path');

const PT_PREFIX = 'pt-pt-';
const isPtPt = (name) => String(name).startsWith(PT_PREFIX);

// recordings: [{ name, seconds, channels: ['mic','system'], speakers }] -> what is still missing against the acceptance bar
// (>= 1 hour, >= 5 conversations, two-channel and single-channel both present).
function coverage(recs) {
  const seconds = recs.reduce((a, r) => a + r.seconds, 0);
  const two = recs.filter((r) => r.channels.length >= 2).length, one = recs.filter((r) => r.channels.length === 1).length;
  const missing = [];
  if (seconds < 3600) missing.push(`${((3600 - seconds) / 60).toFixed(0)} more minutes of audio (at least 1 hour)`);
  if (recs.length < 5) missing.push(`${5 - recs.length} more conversations (at least 5 conversations)`);
  if (!two) missing.push('a two-channel (mic + system) recording');
  if (!one) missing.push('a single-channel recording');
  return { recordings: recs.length, hours: Math.round((seconds / 3600) * 100) / 100, twoChannel: two, singleChannel: one, speakers: [...new Set(recs.map((r) => r.speakers))].sort(), missing, ok: !missing.length };
}

// results rows of eval/run.js -> one row per config over the PT-PT recordings, WER-type numbers weighted by reference words.
function report(results) {
  const by = new Map();
  for (const r of results) if (isPtPt(r.recording)) { if (!by.has(r.config)) by.set(r.config, []); by.get(r.config).push(r); }
  const wavg = (rows, k) => { const have = rows.filter((x) => x[k] != null); const n = have.reduce((a, x) => a + x.refWords, 0); return n ? have.reduce((a, x) => a + x[k] * x.refWords, 0) / n : null; };
  return [...by].map(([config, rows]) => {
    const o = rows.map((x) => x.overlapLoss).filter(Boolean);
    const sum = (k) => o.reduce((a, x) => a + (x[k] || 0), 0);
    const words = rows.reduce((a, x) => a + x.refWords, 0);
    const overlapWords = sum('overlapWords');
    return {
      config, recordings: rows.length, refWords: words,
      wer: wavg(rows, 'wer'), cpwer: wavg(rows, 'cpwer'), orcwer: wavg(rows, 'orcwer'), wder: wavg(rows, 'wder'),
      overlapShareWords: words ? overlapWords / words : null,
      overlapWords, lostShare: overlapWords ? sum('lostWords') / overlapWords : null, misattributedShare: overlapWords ? sum('misattributedWords') / overlapWords : null,
    };
  });
}

const pct = (x) => (x == null ? 'n/a' : (100 * x).toFixed(1));
function table(rows) {
  const out = ['| Config | Recordings | Words | WER | cpWER | ORC-WER | WDER | Overlapped words | Lost in overlap | Misattributed in overlap |', '|---|---|---|---|---|---|---|---|---|---|'];
  for (const r of rows) out.push(`| ${r.config} | ${r.recordings} | ${r.refWords} | ${pct(r.wer)} | ${pct(r.cpwer)} | ${pct(r.orcwer)} | ${pct(r.wder)} | ${pct(r.overlapShareWords)} % | ${pct(r.lostShare)} % | ${pct(r.misattributedShare)} % |`);
  return out.join('\n');
}

function recordings(dataDir) {
  if (!fs.existsSync(dataDir)) return [];
  return fs.readdirSync(dataDir).filter(isPtPt).sort().map((name) => {
    const ref = JSON.parse(fs.readFileSync(path.join(dataDir, name, 'ref.json'), 'utf8'));
    return { name, seconds: Math.max(0, ...ref.words.map((w) => w.end)), channels: Object.keys(ref.channels), speakers: new Set(ref.words.map((w) => w.speaker)).size };
  });
}

module.exports = { PT_PREFIX, isPtPt, coverage, report, table, recordings };

if (require.main === module) {
  const ROOT = path.join(__dirname, '..');
  const cov = coverage(recordings(path.join(ROOT, '.eval', 'data')));
  console.log(`PT-PT set: ${cov.recordings} recordings, ${cov.hours} h, ${cov.twoChannel} two-channel, ${cov.singleChannel} single-channel`);
  console.log(cov.ok ? 'meets the bar (>= 1 h, >= 5 conversations, both channel layouts)' : `below the bar, still missing: ${cov.missing.join('; ')}`);
  const dir = path.join(ROOT, '.eval', 'results');
  const file = process.argv[2] || (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f)).pop() : null);
  const rows = file ? report(JSON.parse(fs.readFileSync(file, 'utf8'))) : [];
  console.log(rows.length ? `\n${table(rows)}` : '\nno PT-PT results yet: node eval/run.js --set pt-pt');
}
