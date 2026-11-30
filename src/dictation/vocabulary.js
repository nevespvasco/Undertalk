'use strict';
// The words the person says that a speech model tends to get wrong: the ones they wrote in Settings → Dictation, the glossary
// terms they wrote, their own name, the names of the voices they saved, and what their corrections turned things into.
// Handed to the recognizer as hotwords (asr/hotwords.js); most useful first, the recognizer takes the first ~50.
const { normalizeTerms } = require('../asr/hotwords');

// The words the person wrote in Settings → Dictation, then what their corrections turned things into. Shared with the
// meeting vocabulary (asr/vocabulary.js): a name they taught dictation is a name they say in meetings too.
function ownWords({ settings, fixes } = {}) {
  const out = [];
  try { for (const w of settings?.get('dictation')?.words || []) if (w) out.push(w); } catch { /* settings are optional here */ }
  try { for (const f of fixes?.active() || []) if (f.to) out.push(f.to); } catch { /* ... */ }
  return out;
}

function dictationTerms({ settings, knowledge, speakers, fixes } = {}) {
  const out = ownWords({ settings, fixes });
  const add = (v) => { if (v) out.push(v); };
  try { add(settings?.get('userName')); } catch { /* ... */ }
  try { for (const g of knowledge?.glossary() || []) if (!g.auto) add(g.term); } catch { /* ... */ }
  try { for (const v of (speakers?.publicVoices() || []).sort((a, b) => b.meetings - a.meetings).slice(0, 15)) add(v.name); } catch { /* ... */ }
  return normalizeTerms(out);
}

module.exports = { dictationTerms, ownWords };
