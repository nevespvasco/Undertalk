'use strict';
// The words the person says that a speech model tends to get wrong: the ones they wrote in Settings → Dictation, the glossary
// terms they wrote, their own name, the names of the voices they saved, and what their corrections turned things into.
// Handed to the recognizer as hotwords (asr/hotwords.js); most useful first, the recognizer takes the first ~50.
const { normalizeTerms } = require('../asr/hotwords');

function dictationTerms({ settings, knowledge, speakers, fixes } = {}) {
  const out = [];
  const add = (v) => { if (v) out.push(v); };
  try { for (const w of settings?.get('dictation')?.words || []) add(w); } catch { /* settings are optional here */ }
  try { for (const f of fixes?.active() || []) add(f.to); } catch { /* ... */ }
  try { add(settings?.get('userName')); } catch { /* ... */ }
  try { for (const g of knowledge?.glossary() || []) if (!g.auto) add(g.term); } catch { /* ... */ }
  try { for (const v of (speakers?.publicVoices() || []).sort((a, b) => b.meetings - a.meetings).slice(0, 15)) add(v.name); } catch { /* ... */ }
  return normalizeTerms(out);
}

module.exports = { dictationTerms };
