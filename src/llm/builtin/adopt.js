'use strict';
// A fresh install has no AI of its own. When the built-in model has just been downloaded, it becomes the AI if the person never set
// one up: the AI settings are still the factory ones and nothing answers on the address Ollama would. Someone with Ollama running,
// an API key or a subscription is never switched; they can pick the built-in model in Settings → AI.
const DEFAULT_URL = 'http://127.0.0.1:11434/v1';

// cfg: the llm settings. ollamaReachable: does anything answer on the default Ollama address?
function shouldAdoptBuiltin(cfg, { ollamaReachable }) {
  const pristine = (cfg?.provider || 'ollama') === 'ollama' && (cfg?.baseUrl || DEFAULT_URL) === DEFAULT_URL && !cfg?.apiKey && !cfg?.model;
  return pristine && !ollamaReachable;
}

async function ollamaAnswers(fetchImpl = fetch) {
  try { return (await fetchImpl(`${DEFAULT_URL}/models`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}

module.exports = { shouldAdoptBuiltin, ollamaAnswers, DEFAULT_URL };
