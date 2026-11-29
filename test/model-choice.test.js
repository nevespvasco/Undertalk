'use strict';
// Which speech model each feature uses and why: pure decisions from the settings, the installed models and the computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { speechAdvice, modelFor, languageHint } = require('../src/asr/choice');
const { Settings } = require('../src/core/settings');
const { open } = require('../src/core/db');

const M = (id, extra = {}) => ({ id, name: id, kind: 'transducer', languages: ['multi'], sizeMB: 465, installed: true, role: 'main', ...extra });
const FULL = [M('parakeet-tdt-0.6b-v3'), M('parakeet-tdt-110m-en', { languages: ['en'], sizeMB: 110 }), M('whisper-base', { kind: 'whisper', sizeMB: 160 }), M('nemotron-3.5-streaming-320ms', { role: 'draft', sizeMB: 453 })];
const BIG = { totalMemMB: 32 * 1024, cpus: 32 };
const SMALL = { totalMemMB: 3 * 1024, cpus: 4 };
const ptText = 'não sei o que isto quer dizer mas vamos ver como é que isto funciona para uma pessoa que fala com os amigos e que não está a pensar nisso';
const enText = 'I think that this is the way it works and you can see that the people have it with them on the table in the kitchen for you';

test('Portuguese and English: the lightest model that is still accurate in both is the multilingual one, and it says so with numbers', () => {
  const a = speechAdvice({ models: FULL, settings: { asrLanguage: 'auto', dictation: { model: 'auto' } }, machine: BIG });
  assert.equal(a.features.meetings.pick, 'parakeet-tdt-0.6b-v3');
  assert.equal(a.features.dictation.pick, 'parakeet-tdt-0.6b-v3');
  assert.equal(a.features.dictation.reason.code, 'multilingual-needed');
  assert.equal(a.features.dictation.reason.light, 110, 'the lighter model exists, and the reason says how light');
  const lite = a.features.dictation.alternatives.find((x) => x.id === 'parakeet-tdt-110m-en');
  assert.equal(lite.verdict, 'lighter');
  assert.equal(lite.why.code, 'english-only');
  assert.equal(a.features.imports.pick, a.features.meetings.pick, 'imported audio follows the meetings');
  assert.equal(a.features.imports.source, 'meetings');
});

test('English only: dictation takes the light model, the meetings keep theirs', () => {
  const a = speechAdvice({ models: FULL, settings: { asrLanguage: 'en', dictation: { model: 'auto' } }, machine: BIG });
  assert.equal(a.features.meetings.pick, 'parakeet-tdt-0.6b-v3');
  assert.equal(a.features.dictation.pick, 'parakeet-tdt-110m-en');
  assert.equal(a.features.dictation.reason.code, 'english-light');
  assert.equal(a.features.dictation.differs, false);
  assert.equal(a.features.dictation.source, 'auto');
});

test('English by setting, but the dictations that were made are not English: no narrowing', () => {
  const a = speechAdvice({ models: FULL, settings: { asrLanguage: 'en', dictation: { model: 'auto' } }, machine: BIG, history: [ptText, ptText, enText] });
  assert.equal(a.features.dictation.pick, 'parakeet-tdt-0.6b-v3');
  assert.equal(a.features.dictation.reason.code, 'not-only-english');
  const b = speechAdvice({ models: FULL, settings: { asrLanguage: 'en', dictation: { model: 'auto' } }, machine: BIG, history: [enText, enText] });
  assert.equal(b.features.dictation.pick, 'parakeet-tdt-110m-en', 'English history agrees with the setting');
});

test('a language that is not set is never guessed from history: the history can only forbid, not allow', () => {
  const a = speechAdvice({ models: FULL, settings: { asrLanguage: 'auto', dictation: { model: 'auto' } }, machine: BIG, history: [enText, enText, enText] });
  assert.equal(a.features.dictation.pick, 'parakeet-tdt-0.6b-v3');
  assert.deepEqual(languageHint(['too short']), { known: false, words: 2, other: 0 });
});

test('the light English model is not available: nothing to narrow to', () => {
  const only = FULL.filter((m) => m.id !== 'parakeet-tdt-110m-en');
  const a = speechAdvice({ models: only, settings: { asrLanguage: 'en', dictation: { model: 'auto' } }, machine: BIG });
  assert.equal(a.features.dictation.pick, 'parakeet-tdt-0.6b-v3');
});

test('a choice by hand always wins, in any mode; one that is not installed falls back to the meetings', () => {
  const hand = speechAdvice({ models: FULL, settings: { asrLanguage: 'auto', modelChoice: 'suggest', dictation: { model: 'parakeet-tdt-110m-en' } }, machine: BIG });
  assert.equal(hand.features.dictation.pick, 'parakeet-tdt-110m-en');
  assert.equal(hand.features.dictation.source, 'manual');
  const gone = speechAdvice({ models: FULL.map((m) => (m.id === 'whisper-base' ? { ...m, installed: false } : m)), settings: { dictation: { model: 'whisper-base' } }, machine: BIG });
  assert.equal(gone.features.dictation.pick, 'parakeet-tdt-0.6b-v3', 'not installed: the meetings model');
  const draft = speechAdvice({ models: FULL, settings: { dictation: { model: 'nemotron-3.5-streaming-320ms' } }, machine: BIG });
  assert.equal(draft.features.dictation.pick, 'parakeet-tdt-0.6b-v3', 'a captions-only model is never picked for dictation');
});

test('"only suggest": what would be chosen is shown, nothing changes by itself', () => {
  const a = speechAdvice({ models: FULL, settings: { asrLanguage: 'en', modelChoice: 'suggest', dictation: { model: 'auto' } }, machine: BIG });
  assert.equal(a.mode, 'suggest');
  assert.equal(a.features.dictation.pick, 'parakeet-tdt-0.6b-v3', 'still the meetings model');
  assert.equal(a.features.dictation.auto, 'parakeet-tdt-110m-en', 'the suggestion');
  assert.equal(a.features.dictation.differs, true, 'so the page can offer to apply it');
  assert.equal(a.features.dictation.source, 'suggest');
});

test('the meetings: the person\'s model, or the best for the computer', () => {
  const chosen = speechAdvice({ models: FULL, settings: { asrModel: 'whisper-base' }, machine: BIG });
  assert.equal(chosen.features.meetings.pick, 'whisper-base');
  assert.equal(chosen.features.meetings.source, 'manual');
  const small = speechAdvice({ models: FULL, settings: { asrLanguage: 'en' }, machine: SMALL });
  assert.equal(small.features.meetings.pick, 'parakeet-tdt-110m-en', 'a computer with little memory: the light English model');
  const smallPt = speechAdvice({ models: FULL, settings: { asrLanguage: 'pt' }, machine: SMALL });
  assert.equal(smallPt.features.meetings.pick, 'whisper-base', 'and for other languages the light multilingual one');
  const none = speechAdvice({ models: FULL.map((m) => ({ ...m, installed: false })), settings: {}, machine: BIG });
  assert.equal(none.features.meetings.pick, null);
  assert.equal(none.features.dictation.pick, null, 'nothing installed: nothing to pick, and no crash');
});

test('what the adviser says depends only on settings, models and the computer: never on free memory, so it does not flap', () => {
  const args = { models: FULL, settings: { asrLanguage: 'auto' }, machine: BIG };
  const a = JSON.stringify(speechAdvice(args));
  assert.equal(JSON.stringify(speechAdvice({ ...args, machine: { ...BIG, freeMemMB: 100 } })), a, 'free memory is not an input');
});

test('measured numbers go into the reason when there are some', () => {
  const a = speechAdvice({ models: FULL, settings: { asrLanguage: 'auto' }, machine: BIG, measured: { 'parakeet-tdt-0.6b-v3': { loadMs: 1760, rtf: 0.04, rssMB: 780 } } });
  assert.equal(a.features.dictation.reason.code, 'multilingual-needed');
  const b = speechAdvice({ models: FULL, settings: { asrLanguage: 'en', dictation: { model: 'parakeet-tdt-0.6b-v3' } }, machine: BIG, measured: { 'parakeet-tdt-0.6b-v3': { loadMs: 1760, rtf: 0.04, rssMB: 780 } } });
  assert.equal(b.features.dictation.source, 'manual');
});

test('modelFor: dictation uses the pick, with the meetings model as the safe fallback; imports follow the meetings', () => {
  const resolve = (id) => FULL.find((m) => m.id === (id === 'auto' ? 'parakeet-tdt-0.6b-v3' : id) && m.installed && m.role !== 'draft') || null;
  const settings = { asrModel: 'auto', asrLanguage: 'en', dictation: { model: 'auto' } };
  const advice = speechAdvice({ models: FULL, settings, machine: BIG });
  const d = modelFor('dictation', { resolve, settings, advice });
  assert.equal(d.model.id, 'parakeet-tdt-110m-en');
  assert.equal(d.live.id, 'parakeet-tdt-0.6b-v3');
  assert.equal(modelFor('imports', { resolve, settings, advice }).model.id, 'parakeet-tdt-0.6b-v3');
  const missing = { features: { dictation: { pick: 'gone' } } };
  assert.equal(modelFor('dictation', { resolve, settings, advice: missing }).model.id, 'parakeet-tdt-0.6b-v3', 'a pick that cannot be resolved falls back');
  assert.equal(modelFor('dictation', { resolve, settings, advice: null }).model.id, 'parakeet-tdt-0.6b-v3');
});

// ---- the settings that carry the choice ----
const settingsOf = () => new Settings(open(':memory:'), null);

test('settings: the new keys have their defaults, and nonsense is corrected instead of switching dictation off', () => {
  const s = settingsOf();
  assert.equal(s.get('modelChoice'), 'auto');
  assert.equal(s.get('dictation').model, 'auto');
  assert.equal(s.get('dictation').keepReady, 'recent');
  s.update({ modelChoice: 'banana', dictation: { model: '../../etc/passwd', keepReady: 'sometimes', enabled: true } });
  assert.equal(s.get('modelChoice'), 'auto');
  assert.equal(s.get('dictation').model, 'auto');
  assert.equal(s.get('dictation').keepReady, 'recent');
  assert.equal(s.get('dictation').enabled, true, 'the rest of the dictation settings survive');
  s.update({ modelChoice: 'suggest', dictation: { model: 'parakeet-tdt-110m-en', keepReady: 'always' } });
  assert.equal(s.get('modelChoice'), 'suggest');
  assert.equal(s.get('dictation').model, 'parakeet-tdt-110m-en');
  assert.equal(s.get('dictation').keepReady, 'always');
  assert.equal(s.get('dictation').hotkey, 'CommandOrControl+Shift+Space');
});
