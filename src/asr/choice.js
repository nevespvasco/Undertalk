'use strict';
// Which speech model each feature should use, and why. The meeting's model is the person's setting (`asrModel`); dictation can
// have its own (`dictation.model`); imported audio follows the meetings. This module only DECIDES and EXPLAINS: it reads the
// settings, the installed models and facts about the computer, and starts nothing.
//
// Two rules keep it calm:
//  - It looks only at things that do not change from one minute to the next (the computer's total memory and cores, which
//    models are installed, the settings, measurements made on purpose). Never at free memory: a pick that flapped would make
//    the engine reload a model every time it changed its mind. Free memory stays a runtime gate in the engine.
//  - It never trades accuracy for size without saying so. A model that only knows English is never chosen for someone who
//    dictates in other languages, and is never picked on a guess: only when the person's settings say English.
//
// speechAdvice({...}) -> { mode, features: { meetings, imports, dictation } } where each feature is
//   { pick: <model id|null>, auto: <what the adviser would use>, source: 'manual'|'auto'|'suggest'|'meetings', reason: { code, ...data },
//     alternatives: [{ id, verdict: 'lighter'|'heavier'|'same'|'no', why: { code, ...data } }] }

const { recommend } = require('./models');

const ENGLISH_ONLY = new Set(['parakeet-tdt-110m-en']);
const isMain = (m) => m && m.role !== 'draft';

// Words that make a text English or Portuguese (cheap on purpose; used only to BLOCK narrowing, never to narrow).
const STOP = {
  en: ['the', 'and', 'is', 'are', 'was', 'that', 'this', 'with', 'for', 'you', 'have', 'it', 'of', 'to', 'in', 'on'],
  other: ['não', 'que', 'uma', 'para', 'com', 'dos', 'das', 'é', 'está', 'são', 'mas', 'por', 'como', 'se', 'um', 'el', 'la', 'los', 'les', 'der', 'und', 'ist', 'est', 'une', 'pas', 'nous', 'vous'],
};
function languageHint(texts = []) {
  const words = texts.join(' ').toLowerCase().match(/[\p{L}']+/gu) || [];
  if (words.length < 20) return { known: false, words: words.length, other: 0 };
  const count = (list) => words.filter((w) => list.includes(w)).length;
  const en = count(STOP.en), other = count(STOP.other);
  return { known: true, words: words.length, other: other / words.length, en: en / words.length };
}

// One feature's verdict on a candidate: how it compares with what is picked.
function compare(pick, other, models) {
  const a = models.find((m) => m.id === pick), b = models.find((m) => m.id === other.id);
  if (!b || other.id === pick) return null;
  if (ENGLISH_ONLY.has(other.id) && !ENGLISH_ONLY.has(pick)) return { id: other.id, verdict: 'lighter', why: { code: 'english-only', sizeMB: b.sizeMB, pickMB: a?.sizeMB } };
  if (other.kind === 'whisper') return { id: other.id, verdict: b.sizeMB < (a?.sizeMB || Infinity) ? 'lighter' : 'heavier', why: { code: 'whisper-less-exact', sizeMB: b.sizeMB } };
  return { id: other.id, verdict: b.sizeMB < (a?.sizeMB || Infinity) ? 'lighter' : 'heavier', why: { code: 'other', sizeMB: b.sizeMB } };
}

// models: Models.list() (id, kind, languages, sizeMB, installed, role...). settings: the whole settings object. machine:
// { totalMemMB, cpus }. measured: { [id]: { loadMs, rtf, rssMB } } from the benchmark (optional). history: recent dictated texts.
function speechAdvice({ models = [], settings = {}, machine = {}, measured = {}, history = [] } = {}) {
  const installed = models.filter((m) => m.installed && isMain(m));
  const dict = settings.dictation || {};
  const language = settings.asrLanguage && settings.asrLanguage !== 'auto' ? settings.asrLanguage : null;
  const mode = settings.modelChoice === 'suggest' ? 'suggest' : 'auto';
  const rec = recommend({ totalMemMB: machine.totalMemMB, cpus: machine.cpus, language: language || 'auto' });
  const hint = languageHint(history);
  const byId = (id) => installed.find((m) => m.id === id) || null;

  // the model of the meetings: the person's choice, else the best installed in the order the catalog gives
  const meetingsAuto = byId(rec.main) || installed.find((m) => m.id === settings.asrModel) || installed[0] || null;
  const explicit = settings.asrModel && settings.asrModel !== 'auto' ? byId(settings.asrModel) : null;
  const meetings = explicit || meetingsAuto;
  const meetingsSource = explicit ? 'manual' : 'auto';

  // dictation: what the adviser would use, then what is actually used
  let dictAuto = meetings;
  let dictReason = { code: 'same-as-meetings' };
  const english = language === 'en';
  const lite = byId('parakeet-tdt-110m-en');
  if (meetings && english && lite && !hint.known) {
    dictAuto = lite; dictReason = { code: 'english-light', sizeMB: lite.sizeMB, meetingsMB: meetings.sizeMB };
  } else if (meetings && english && lite && hint.known && hint.other < 0.04) {
    dictAuto = lite; dictReason = { code: 'english-light', sizeMB: lite.sizeMB, meetingsMB: meetings.sizeMB };
  } else if (meetings && lite && ENGLISH_ONLY.has(lite.id) && !english) {
    dictReason = { code: 'multilingual-needed', language: language || 'auto', mixed: hint.known && hint.other >= 0.04, light: lite.sizeMB };
  } else if (meetings && english && lite && hint.known && hint.other >= 0.04) {
    dictReason = { code: 'not-only-english', other: Math.round(hint.other * 100) };
  }
  if (meetings && dictAuto === meetings && dictReason.code === 'same-as-meetings') {
    const m = measured[meetings.id];
    dictReason = m ? { code: 'same-as-meetings-measured', loadMs: m.loadMs, rtf: m.rtf, rssMB: m.rssMB } : { code: 'same-as-meetings', sizeMB: meetings.sizeMB };
  }
  const chosen = dict.model && dict.model !== 'auto' ? byId(dict.model) : null;
  let dictation, dictSource;
  if (chosen) { dictation = chosen; dictSource = 'manual'; }
  else if (mode === 'suggest') { dictation = meetings; dictSource = 'suggest'; }
  else { dictation = dictAuto; dictSource = 'auto'; }

  const alts = (pick) => (pick ? installed.map((m) => compare(pick.id, m, models)).filter(Boolean) : []);
  const feature = (pick, auto, source, reason, extra = {}) => ({ pick: pick ? pick.id : null, auto: auto ? auto.id : null, source, reason, alternatives: alts(pick), ...extra });
  return {
    mode,
    machine: { memGB: rec.machine.memGB, cores: rec.machine.cores, tier: rec.machine.tier },
    features: {
      meetings: feature(meetings, meetingsAuto, meetingsSource, explicit ? { code: 'chosen' } : { code: 'best-for-computer', memGB: rec.machine.memGB, cores: rec.machine.cores }),
      imports: feature(meetings, meetingsAuto, 'meetings', { code: 'follows-meetings' }),
      dictation: feature(dictation, dictAuto, dictSource, chosen ? { code: 'chosen' } : dictReason, { differs: !!dictAuto && !!dictation && dictAuto.id !== dictation.id }),
    },
  };
}

// The model a feature actually uses: the adviser's pick, or a safe fallback when it is not installed (never null while any
// model is installed). `resolve` is Models.resolve; `settings` the settings object; `advice` a speechAdvice() result.
function modelFor(feature, { resolve, settings, advice }) {
  const meetings = resolve(settings.asrModel) || resolve('auto');
  if (feature === 'dictation' && advice) {
    const id = advice.features.dictation.pick;
    const model = id ? resolve(id) : null;
    return { model: model || meetings, live: meetings };
  }
  return { model: meetings, live: meetings };
}

module.exports = { speechAdvice, modelFor, languageHint, ENGLISH_ONLY };
