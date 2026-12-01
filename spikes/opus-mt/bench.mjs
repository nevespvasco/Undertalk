// node bench.mjs [--dtype q8|fp32] [--n 40]
// Translates the spike's lines with Opus-MT (Marian) through onnxruntime (transformers.js) and with the local LLM (ollama qwen3:8b),
// prints per-line time, load time, peak RSS and the size of the model files, and writes results-<dtype>.json for reading.
import fs from 'node:fs';
import { pipeline, env } from '@huggingface/transformers';
import { englishLines, portugueseLines } from './lines.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const dtype = arg('--dtype', 'q8'), N = Number(arg('--n', 40));
env.cacheDir = './cache';
const en = englishLines(N), pt = portugueseLines();
const PAIRS = [
  { id: 'en-pt', model: 'Xenova/opus-mt-en-ROMANCE', prefix: '>>pt_PT<< ', lines: en, target: 'European Portuguese', source: 'English' },
  { id: 'pt-en', model: 'Xenova/opus-mt-ROMANCE-en', prefix: '', lines: pt, target: 'English', source: 'European Portuguese' },
  { id: 'en-pt-big', model: 'Douglasrambo/opus-mt-tc-big-en-pt-onnx', prefix: '>>por<< ', lines: en, target: 'European Portuguese', source: 'English' }, // Helsinki-NLP/opus-mt-tc-big-en-pt (CC BY 4.0), exported to ONNX by a third party
  { id: 'en-es', model: 'Xenova/opus-mt-en-ROMANCE', prefix: '>>es<< ', lines: en, target: 'Spanish', source: 'English' },
];
const rss = () => Math.round(process.memoryUsage().rss / 1048576);
const dirSize = (d) => { let n = 0; for (const f of fs.readdirSync(d, { withFileTypes: true })) n += f.isDirectory() ? dirSize(`${d}/${f.name}`) : fs.statSync(`${d}/${f.name}`).size; return n; };

async function llm(source, target, text) {
  const t0 = performance.now();
  const r = await fetch('http://localhost:11434/api/chat', { method: 'POST', body: JSON.stringify({ model: 'qwen3:8b', stream: false, think: false, options: { temperature: 0 },
    messages: [{ role: 'system', content: `Translate the user's meeting line from ${source} to ${target}. Reply with the translation only.` }, { role: 'user', content: text }] }) });
  const j = await r.json();
  return { text: j.message.content.trim(), ms: performance.now() - t0 };
}

const only = arg('--only', '');
const out = {};
for (const p of PAIRS.filter((x) => !only || only.split(',').includes(x.id))) {
  const tl = performance.now();
  const tr = await pipeline('translation', p.model, { dtype });
  const loadMs = performance.now() - tl;
  await tr(p.prefix + p.lines[0], { max_new_tokens: 128 }); // warm up
  const rows = [];
  for (const line of p.lines) {
    const t0 = performance.now();
    const [{ translation_text }] = await tr(p.prefix + line, { max_new_tokens: 128, num_beams: 1 });
    const mt = { text: translation_text, ms: performance.now() - t0 };
    rows.push({ src: line, marian: mt, llm: process.argv.includes('--no-llm') ? null : await llm(p.source, p.target, line) });
  }
  const med = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const sum = { pair: p.id, model: p.model, dtype, lines: rows.length, loadMs: Math.round(loadMs), marianMedianMs: Math.round(med(rows.map((r) => r.marian.ms))), llmMedianMs: rows[0].llm ? Math.round(med(rows.map((r) => r.llm.ms))) : null, rssMB: rss() };
  console.log(JSON.stringify(sum));
  out[p.id] = { sum, rows };
  await tr.dispose?.();
}
const cache = './cache';
console.log('model files on disk (all dtypes downloaded so far), MB:', Math.round(dirSize(cache) / 1048576));
fs.writeFileSync(`results-${dtype}${only ? '-' + only : ''}.json`, JSON.stringify(out, null, 1));
