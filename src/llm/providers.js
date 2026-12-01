'use strict';
// Where the AI can come from. One table, read by the settings (what is a valid provider), the client (which quirks to apply),
// the privacy rules and the Settings → AI screen. Pure data: it starts and contacts nothing.
//
// group 'local'         the AI runs on this computer (or a server the person names): Ollama, or any OpenAI-compatible URL
// group 'builtin'       the text model Undertalk downloads and runs itself (src/llm/builtin, ADR 0010): the OpenAI chat protocol on a fixed
//                       loopback port, so it is this computer for every privacy rule; the secret key and the start-on-use are the runtime's
// group 'key'           a company's own API, paid by use, reached with an API key; every one speaks the OpenAI chat protocol
// group 'subscription'  the person's own paid plan (Claude, ChatGPT, Gemini), used through the company's command-line program, which
//                       must be installed and signed in on this computer. A plan is not an API key, so there is no URL: baseUrl is
//                       'cli://<id>', which the privacy rules already read as "not this computer" (policy.js isThisComputer).

const GROUPS = ['local', 'builtin', 'key', 'subscription'];

const PROVIDERS = [
  { id: 'ollama', name: 'Ollama', group: 'local', kind: 'http', baseUrl: 'http://127.0.0.1:11434/v1', embeddings: true },
  { id: 'builtin', name: 'Built-in (on this computer)', group: 'builtin', kind: 'http', baseUrl: 'http://127.0.0.1:11437/v1', embeddings: false, builtin: true },
  { id: 'openai', name: 'OpenAI-compatible server', group: 'local', kind: 'http', baseUrl: '', custom: true, embeddings: true },

  { id: 'anthropic', name: 'Claude (Anthropic API)', group: 'key', kind: 'http', baseUrl: 'https://api.anthropic.com/v1',
    keyUrl: 'https://console.anthropic.com/settings/keys', embeddings: false, needsModel: true,
    models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'], quickModel: 'claude-haiku-5-5' },
  { id: 'openai-api', name: 'ChatGPT (OpenAI API)', group: 'key', kind: 'http', baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys', embeddings: true, needsModel: true, maxTokensField: 'max_completion_tokens' },
  { id: 'gemini', name: 'Gemini (Google AI Studio)', group: 'key', kind: 'http', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey', embeddings: false, needsModel: true },
  { id: 'xai', name: 'Grok (xAI)', group: 'key', kind: 'http', baseUrl: 'https://api.x.ai/v1',
    keyUrl: 'https://console.x.ai', embeddings: false, needsModel: true },
  { id: 'openrouter', name: 'OpenRouter', group: 'key', kind: 'http', baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys', embeddings: false, needsModel: true },
  { id: 'groq', name: 'Groq', group: 'key', kind: 'http', baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys', embeddings: false, needsModel: true },

  { id: 'claude-code', name: 'Claude (my subscription, via Claude Code)', group: 'subscription', kind: 'cli', bin: 'claude', baseUrl: 'cli://claude-code',
    models: ['sonnet', 'opus', 'haiku'], installHint: 'npm install -g @anthropic-ai/claude-code', loginHint: 'claude', embeddings: false },
  { id: 'codex', name: 'ChatGPT (my subscription, via Codex)', group: 'subscription', kind: 'cli', bin: 'codex', baseUrl: 'cli://codex',
    models: [], installHint: 'npm install -g @openai/codex', loginHint: 'codex login', embeddings: false },
  { id: 'gemini-cli', name: 'Gemini (my Google account, via Gemini CLI)', group: 'subscription', kind: 'cli', bin: 'gemini', baseUrl: 'cli://gemini-cli',
    models: [], installHint: 'npm install -g @google/gemini-cli', loginHint: 'gemini', embeddings: false },
];

const BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

const getProvider = (id) => BY_ID.get(id) || null;
const isProviderId = (id) => BY_ID.has(id);
// the provider a settings.llm object names (an unknown or missing one reads as Ollama, the default)
const providerOf = (cfg) => BY_ID.get(cfg?.provider) || BY_ID.get('ollama');
// Is the AI the person's own plan, reached through a command-line program?
const isCli = (cfg) => providerOf(cfg).kind === 'cli';
// The built-in text model (the app starts and stops it itself)
const isBuiltin = (cfg) => providerOf(cfg).builtin === true;
// A company's cloud: not on this computer whatever the URL says (a key-group provider is always remote)
const isCloud = (cfg) => { const p = providerOf(cfg); return p.group === 'key' || p.group === 'subscription'; };

module.exports = { PROVIDERS, GROUPS, getProvider, isProviderId, providerOf, isCli, isBuiltin, isCloud };
