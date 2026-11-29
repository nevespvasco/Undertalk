'use strict';
// Which text model to use for the small quick tasks, and why. Pure: it reads what the server has, what the ledger knows and the
// settings, and decides; it starts and loads nothing.
//
// Most of what the AI does here needs the model the person chose: enhanced notes, chat, the live assistant, decisions,
// translation, who is speaking from a picture. Four small jobs do not: a meeting title, a term card, turning a sentence into a rule
// and ordering excerpts (short prompt, no thinking, a few hundred tokens out). Those can run on a smaller model, which answers
// sooner and holds less memory. But two models only help if they do not push each other out of memory, and the app cannot see
// the server's memory. So the rule is deliberately conservative, and when it cannot be sure it says so and changes nothing:
//
//   - only an Ollama server on this computer (the only one that lists sizes); any other server: the person chooses by hand;
//   - a main model has to be chosen (an empty setting means "the server's first", which this cannot see);
//   - the quick model must be a text model of at most half the main model's size, and must never have been cut off while thinking;
//   - of those, the largest wins (the best answers a small model can give).
//
// llmAdvice({...}) -> { mode, tasks, quick: { pick, auto, source, reason, differs }, candidates: [{ name, sizeMB, verdict, why }] }

const QUICK_TASKS = ['title', 'term-card', 'rules', 'rerank'];
const MAX_SHARE = 0.5;   // the quick model's size, at most this share of the main model's

// server: { ollama, local, provider } (provider: src/llm/providers.js). main: the model chosen in the settings ('' = none). models: LlmClient.describeModels() or null.
// stats: AiRuns.stats(); settings: the whole settings object.
function llmAdvice({ server = {}, main = '', models = null, stats = [], settings = {} } = {}) {
  const mode = settings.modelChoice === 'suggest' ? 'suggest' : 'auto';
  const setting = settings.llm?.quickModel ?? 'auto';
  const base = { mode, tasks: QUICK_TASKS, candidates: [] };
  const result = (pick, auto, source, reason, candidates = []) => ({ ...base, candidates, quick: { pick, auto, source, reason, differs: auto !== null && auto !== pick } });

  // a choice by hand always wins (even a model this cannot judge)
  if (setting === '') return result(null, null, 'manual', { code: 'same-as-main' });
  if (setting !== 'auto') return result(setting, setting, 'manual', { code: 'chosen' });

  // a company's cloud that names a small fast model of its own (Claude: Haiku): that is the quick model, whatever the main one is
  const own = server.provider?.kind === 'http' && server.provider.group === 'key' ? server.provider.quickModel : null;
  if (own) {
    if (!main || main === own) return result(null, null, 'auto', { code: 'one-model', main, others: 0 });
    return result(mode === 'suggest' ? null : own, own, mode === 'suggest' ? 'suggest' : 'auto', { code: 'provider-quick', quick: own, main });
  }
  if (!server.ollama || !server.local) return result(null, null, 'auto', { code: 'manual-only', ollama: !!server.ollama, local: !!server.local });
  if (!models) return result(null, null, 'auto', { code: 'cannot-list' });
  if (!main) return result(null, null, 'auto', { code: 'no-main-model' });
  const mainInfo = models.find((m) => m.name === main);
  if (!mainInfo?.sizeMB) return result(null, null, 'auto', { code: 'main-unknown', main });

  const cutoff = new Set(stats.filter((s) => s.cutoffs > 0).map((s) => s.model));
  const candidates = models.filter((m) => m.name !== main).map((m) => {
    if (m.embedding) return { name: m.name, sizeMB: m.sizeMB, verdict: 'no', why: { code: 'embedding-model' } };
    if (!m.sizeMB) return { name: m.name, sizeMB: null, verdict: 'no', why: { code: 'size-unknown' } };
    if (cutoff.has(m.name)) return { name: m.name, sizeMB: m.sizeMB, verdict: 'no', why: { code: 'thinking-cutoff' } };
    if (m.sizeMB > mainInfo.sizeMB * MAX_SHARE) return { name: m.name, sizeMB: m.sizeMB, verdict: 'no', why: { code: 'not-much-smaller', mainMB: mainInfo.sizeMB } };
    return { name: m.name, sizeMB: m.sizeMB, verdict: 'ok', why: { code: 'fits', mainMB: mainInfo.sizeMB } };
  });
  const best = candidates.filter((c) => c.verdict === 'ok').sort((a, b) => b.sizeMB - a.sizeMB)[0] || null;
  if (!best) return result(null, null, 'auto', { code: 'one-model', main, mainMB: mainInfo.sizeMB, others: candidates.length }, candidates);
  const reason = { code: 'smaller', quick: best.name, quickMB: best.sizeMB, main, mainMB: mainInfo.sizeMB };
  // in "only suggest" nothing is applied: the pick is shown and the person applies it
  return result(mode === 'suggest' ? null : best.name, best.name, mode === 'suggest' ? 'suggest' : 'auto', reason, candidates);
}

// The model a task runs on when it is a quick one and a quick model applies, else null (the main model).
function quickFor(task, advice) {
  if (!QUICK_TASKS.includes(task)) return null;
  return advice?.quick?.pick || null;
}

module.exports = { llmAdvice, quickFor, QUICK_TASKS, MAX_SHARE };
