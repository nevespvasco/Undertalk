'use strict';
// Typed settings stored as JSON rows. Unknown keys are rejected; values are coerced/validated per key.
const os = require('node:os');
const { SecretBox } = require('./secret-box');
const { PRESETS: CONSENT_PRESETS } = require('../consent/notice');
const { isLanguage } = require('../llm/languages');
const { isLocalUrl } = require('./policy');
const { isProviderId, getProvider } = require('../llm/providers');
const { DEFAULT_HOTKEYS, validateHotkeys } = require('../assistant/hotkeys');

// Speech-model threads: about half the logical CPUs (they are usually SMT siblings), 2..8. Decoding stops scaling near 8.
function defaultAsrThreads(cpus = os.availableParallelism()) {
  return Math.max(2, Math.min(8, Math.round(cpus / 2)));
}

const DEFAULTS = {
  language: 'en',               // UI language: en | pt
  setupSeen: false,             // the first-run "is this computer ready?" check has been shown (Settings → Setup check opens it again)
  theme: 'system',              // system | light | dark
  asrModel: 'auto',             // the meetings' speech model (imported audio follows it): an id, or 'auto' = the best installed
  modelChoice: 'auto',          // 'auto': features on Automatic use what src/asr/choice.js picks for them; 'suggest': it only shows its pick
  platformTranscript: 'ask',    // after a Teams, Zoom or Google Meet recording: 'ask' (the note offers to fetch the platform's own transcript), 'auto' (fetch it by itself when an account is connected and the meeting link is known) or 'off'
  asrLanguage: 'auto',          // hint for multilingual models
  asrThreads: defaultAsrThreads(), // speech-model threads; the user's value (1..16) overrides this
  asrHotwords: true,            // bias live recognition towards the meeting's attendees, glossary terms and known speakers (about 20% more CPU while the list is non-empty)
  liveDraft: true,              // show draft words within about a second while people speak (needs the optional streaming model; it is a no-op until that is installed)
  micEnabled: true,
  systemAudioEnabled: true,
  micDevice: '',                // '' = system default
  echoDedupe: true,             // drop mic text that merely echoes the system channel (text match + loudness match)
  echoCancel: true,             // cancel the speakers' sound out of the microphone before transcribing (Linux: PipeWire WebRTC AEC; macOS/Windows: Chromium's)
  micNoiseSuppression: 'auto',  // auto | on | off. Enhancement can raise word errors, so Linux leaves it off; macOS/Windows keep Chromium's default (on)
  micAutoGain: 'auto',          // auto | on | off, same meaning
  speakerDetection: true,       // tell voices apart ("Speaker 1", "Ana"…) with an on-device voice model
  speakerThreshold: null,       // cosine similarity needed to call two utterances the same voice; null = the voice model's own (voice-models.js `same`: 0.6 ResNet34, 0.5 CAM++)
  speakerSplitLive: true,       // while recording, cut a line where the voice changes inside it (someone answers without a pause), with the speaker-segmentation model; see speakers/turn-split.js
  speakerDiarize: true,         // after a recording, work out who spoke when over the whole meeting (speaker segmentation + global clustering) and relabel word by word
  speakerCountHint: false,       // use the calendar event's attendee list as the expected number of voices on the call when clustering speakers (small meetings only). Off: exactly right it takes AMI 18.1 -> 14.8 and libri-call 24.9 -> 17.9 WDER, one voice off it costs up to 6 points; see eval/README.md
  speakerPipeline: 'owned',     // who-spoke-when after Stop (default 'owned' since 2026-11-26: with CAM++, sherpa's clustering found 13-23 voices for 4, eval/bakeoff-results.md): 'sherpa' (sherpa-onnx's diarization, recomputed at Stop) or 'owned' (Undertalk's own pipeline, src/speakers/owned: windows computed while recording, live overlap events, a few seconds at Stop); see eval/README.md
  speakerRefine: true,          // after the diarization, also re-check speakers with pitch and timbre (MFCC split/merge/reassign): on AMI it merges over-split speakers (WDER 25.4 -> 18.1, 6 -> 4 speakers), neutral elsewhere; see eval/README.md
  speakerNamesFromTranscript: 'auto', // while recording and after, an AI reads the transcript and names voices from what people say ("I'm Maria", "Thanks, George"): auto = only when the AI server runs on this computer, on = always, off = never. The names are guesses that say so, and never save a voice print
  translation: {
    enabled: false,             // translate meetings into other languages. Off by default; nothing is translated until it is on and a language is chosen
    targets: [],                // the languages offered (ISO codes in the order chosen, e.g. ['en', 'pt-PT']); the first is the one live translation uses
    live: false,                // translate while recording, line by line (keeps the AI busy during the call)
    view: 'original',           // what a meeting shows by default once it has a translation: original | translation | both
    notesLanguage: '',          // the language the notes are written in: '' = the language of the meeting
  },
  // The live meeting assistant (src/assistant): suggestions for questions asked on the call, grounded in the user's briefings.
  assistant: {
    enabled: false,             // off until switched on (here for every meeting, or per meeting from the recording)
    mode: 'bullets',            // bullets (short points to glance at) | spoken (a first-person reply to say aloud)
    trigger: 'auto',            // auto (a question from the other side prepares help by itself) | manual (only the "answer now" shortcut or button)
    revealMs: 1500,             // how long the other side must stay quiet before a prepared suggestion is shown (a question with "?" is shown sooner)
    words: 90,                  // length of a suggestion
    language: '',               // '' = the language of the question
    liveSummaryMin: 5,          // refresh the live summary, decisions and action items every N minutes (0 = only when asked)
    termCards: true,            // explain technical terms the other side uses (once each, a few per meeting)
    allowRemote: false,         // also when the AI server is not on this computer: what is said on the call is then sent to it
    hotkeys: { ...DEFAULT_HOTKEYS }, // global shortcuts; '' switches one off
  },
  // A teleprompter for the assistant's suggestions: its own large-text window near the camera (electron/prompter.js, ui/prompter.*).
  // While it is on, suggestions are written as a spoken reply (effectiveAssistantMode).
  teleprompter: {
    enabled: false,             // show the teleprompter window during meetings the assistant helps with
    scroll: 'voice',            // voice (follows what you read aloud into the microphone) | speed (scrolls at a steady pace)
    wpm: 140,                   // reading speed for 'speed', words per minute (80-220)
    fontSize: 34,               // text size in px (18-80)
    opacity: 0.85,              // background opacity (0.2-1); the text stays fully opaque
    mirror: false,              // mirror the text horizontally, for a teleprompter glass
  },
  floatingRecorder: 'background', // small floating recording icon: off | background (when the app is not in front) | always
  llm: {
    provider: 'ollama',         // a provider id from src/llm/providers.js: ollama, openai (any OpenAI-compatible URL), anthropic, openai-api, gemini, xai, openrouter, groq, claude-code, codex, gemini-cli
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: '',
    model: '',
    quickModel: 'auto',         // the model for small quick tasks (titles, term cards, rules, ordering excerpts): 'auto' (the adviser's pick, src/llm/advice.js), '' (the main model for everything) or a model name
    temperature: 0.2,
    contextChars: 24000,        // transcript budget per request before map-reduce kicks in
  },
  defaultTemplate: 'general',
  autoSummarize: false,         // summarize automatically when a recording stops
  detectMeetings: true,
  checkUpdates: true,           // look for a new version on GitHub (Windows installer, Linux AppImage and .deb); off = nothing is contacted
  notifyUpcoming: true,
  calendar: { sources: [] },    // [{ id, name, kind: 'url'|'file', location }]
  dictation: {
    enabled: false,
    hotkey: 'CommandOrControl+Shift+Space',
    autoPaste: true,
    mode: 'hold',               // hold: keep the key down to dictate, double-tap to keep listening (a lone press listens until the next); toggle: press to start, press to stop
    history: true,              // keep what was dictated (Dictations in the app)
    typing: 'phrases',          // when the words reach the focused app: 'phrases' at each pause, 'words' while still talking, 'end' when the person stops
    model: 'auto',              // the speech model for dictation: 'auto' (the adviser's pick, see src/asr/choice.js) or the id of an installed one
    keepReady: 'recent',        // when the speech engine is in memory: 'always' (loaded at start, never unloaded), 'recent' (loaded at the first use, unloaded after 10 minutes), 'never' (unloaded about 30 s after use)
    words: [],                  // the person's own words and names: the recognizer is steered towards them
    ideaHotkey: '',             // a second shortcut: what is said is saved to Ideas instead of typed. Empty = off (specs/idea-voice-capture)
    ideaSaveApp: false,         // keep the title of the window an idea was said over with the idea (off: it is not even asked)
  },
  ideaResurfacePerDay: 3,       // old ideas brought back at most this many times a day on Your day and project pages (0 = never); src/brain/ideas.js
  textAi: {                     // the built-in text AI (src/llm/builtin, ADR 0010)
    keepReady: 'recent',        // when the program is in memory: 'always', 'recent' (started at the first use, stopped after 10 minutes idle), 'never' (stopped about 30 s after use)
    model: 'auto',              // 'auto' (the recommended one that is installed) or the id of an installed model
  },
  userName: '',
  userEmail: '',
  myDomains: '',                // comma-separated company domains; attendees outside them make a meeting "external"
  autoRecord: 'ask',            // when a meeting is detected: off | ask | always
  autoStop: true,               // stop an auto-started recording when the meeting app releases the microphone
  captureCalendar: 'off',       // start recording when a calendar meeting starts: off | selected | all
  semanticSearch: false,        // also search by meaning (a spike, off by default: indexes the transcripts, needs the optional sqlite-vec; see src/search/semantic.js)
  voiceprints: true,            // voice prints at all: saving a voice and recognising saved ones (an organisation can switch it off, see policy.js)
  retentionDays: 0,             // delete meetings older than this many days (0 = keep them; set by an organisation, see policy.js)
  perAppCapture: true,          // capture only the meeting application's own audio when it can be told (Linux, macOS 14.2+, Windows with the helper); off = everything the computer plays
  autoInsights: true,           // after enhancing, extract topics, glossary terms and action items
  sidebarCollapsed: false,
  backupDir: '',                 // a folder for backups of the database ('' = none); with one, a copy is made every day while the app runs (src/core/backup.js)
  ocrLanguages: 'por+eng',        // tesseract languages for scanned PDFs, where pdftoppm and tesseract are installed (src/importers/ocr.js)
  askLiveSearch: true,          // when the copy kept here has little to say, Ask also searches the services that allow it (Gmail...), with the question's own words (src/search/live.js)
  redactRemote: true,           // to an AI server that is not on this computer, swap e-mail addresses, phone numbers, IBAN/card numbers, keys, codes and secret links for placeholders (src/access/redact.js)
  rerank: false,                 // let the AI server order the excerpts for a question by how well each answers it (one extra request per question)
  mcpProposers: [],             // names of MCP clients (as they introduce themselves) that may PROPOSE tasks, reminders and actions into the Inbox; none by default (docs/adr/0017-mcp-proposals.md)
  projectStatus: false,          // a project page may show an AI status paragraph that restates only its numbered facts (off by default; src/brain/project-page.js)
  dayNarration: false,           // "Your day" on Today: an AI phrases the day's numbered facts in a few lines (off by default; only what may reach the server is given, src/brain/day.js)
  autoAssertions: true,          // after a meeting, look for decisions and commitments (each one a suggestion with its quote; nothing is accepted by itself)
  autoAsks: true,                // what is asked of me in Slack DMs and mentions and in GitHub comments becomes a suggested task, each with its quote; only with what the access grant lets this AI server read (src/brain/asks.js)
  autoRemote: false,             // what runs by itself after a meeting (enhanced notes when autoSummarize, topics/terms/action items, decisions and commitments) also goes to an AI server that is NOT on this computer; off = only to a server on this computer (what the person starts by hand is not affected; names have their own speakerNamesFromTranscript)
  embeddingModel: '',            // an embedding model on the AI server (e.g. embeddinggemma): search by meaning as well as by words; '' = words only (src/search)
  // Who answers "Research on the internet" in a meeting's brief (src/search/web.js). Nothing is asked until the button is
  // clicked: the meeting's title and the attendees' names then go to the chosen provider, never anywhere else.
  webSearch: {
    provider: 'duckduckgo',      // duckduckgo (no key) | searxng (your own SearXNG, no key) | wikipedia (its official API, no key) | brave (the person's own API key) | llm (the AI server, when it can search the web)
    braveApiKey: '',             // a secret: masked in the public view, never logged
    searxngUrl: 'http://localhost:8080',   // where your SearXNG answers (its JSON format must be on in its settings.yml)
    wikipediaFallback: true,     // a question the chosen service did not answer is asked of Wikipedia instead (the button's hint says so)
  },
  startPage: 'home',            // what opens with the app: 'home' (Today door) | 'meetings' (the meetings list); in Insights it opens on Insights
  workspace: 'studio',          // which of the two workspaces the app shows: 'studio' (the four doors: record, set up, write) | 'insights' (search, widgets and Ask on one clean page); specs/insights-workspace
  insightsLayout: { left: ['rhythm', 'todo', 'people'], right: ['clock', 'month', 'today', 'topics'] },   // the widgets beside Insights, top to bottom per side (ids from ui/insights-layout.js; unknown ones are skipped there)
  consentPreset: 'general',     // wording of the "this call is recorded" notice: 'general' | 'eu' | 'us' (see src/consent/notice.js)
  secretStorage: 'ask',         // what to do when the keystore is no real protection: 'ask' (keep as is, show a warning) | 'plaintext' (keep them in the clear, on purpose) | 'never' (do not save secrets)
  google: { clientId: '', clientSecret: '', refreshToken: '', accessToken: '', expiresAt: 0, email: '', calendars: [], gmail: false, scopes: [], needsReconnect: false, calendarDetail: 'full' },   // gmail: the sign-in also gave access to mail; scopes: what Google really granted
  mailAccounts: [],             // more Google accounts used only for mail: [{ id, email, refreshToken, accessToken, expiresAt, scopes, needsReconnect }] (src/meetings/google-accounts.js)
  // Outlook / Microsoft 365 / outlook.com mail through Microsoft Graph (src/connectors/outlook.js); tenant 'common' lets personal accounts sign in too.
  // scopes: what Microsoft really granted (Mail.ReadBasic | Mail.Read | ...); needsReconnect: Microsoft refused the refresh token, sign in again
  outlook: { clientId: '', tenant: 'common', clientSecret: '', refreshToken: '', accessToken: '', expiresAt: 0, email: '', scopes: [], needsReconnect: false },
  // Mail from any IMAP server (src/connectors/imap.js): [{ id, label, host, port, tls, user, password, authMethod: 'password' | 'xoauth2', accessToken, refreshToken, expiresAt, clientId, clientSecret, tokenUrl, oauthScope, aliases, smtp }]
  imapAccounts: [],
  // The platforms' own transcripts (src/transcripts): the app each person registered with the platform, and the tokens it gave
  microsoft: { clientId: '', tenant: 'organizations', clientSecret: '', refreshToken: '', accessToken: '', expiresAt: 0 },
  googleMeet: { clientId: '', clientSecret: '', refreshToken: '', accessToken: '', expiresAt: 0 },
  zoom: { clientId: '', clientSecret: '', refreshToken: '', accessToken: '', expiresAt: 0 },
  notion: { token: '', parentId: '', parentKind: 'page', parentTitle: '', autoExport: false, tasksDb: '', tasksDbTitle: '', tasksMap: {} },   // tasksDb: the database action items are sent to; tasksMap: { due, owner } property names (src/integrations/task-targets.js)
  linear: { apiKey: '', teamId: '', teamName: '' },
  obsidian: { vaultPath: '', folder: 'Meetings', transcript: true, autoExport: false, ideasExport: false, ideasFolder: '', ideasAuto: false, tasksNote: '' },   // ideas: written to the vault only when switched on AND a folder is chosen; ideasAuto keeps your own ideas up to date (docs/adr/0016-ideas-to-obsidian.md)
  github: { token: '', tasksRepo: '' },        // a personal access token (read-only: repository metadata, issues and pull requests): src/connectors/github.js
  slack: { token: '', userToken: '', ideaReactions: false, ideaEmoji: 'bulb', clientId: '', oauthPort: 47680, userScopes: [] },   // token: of YOUR OWN Slack app (internal apps are exempt from the limits on shared apps): src/connectors/slack.js. userToken: a USER token (xoxp-) for live search, ideas and "Slack, for me", pasted or from "Sign in with Slack" (src/connectors/slack-auth.js, ADR 0021): clientId of that same app (not secret: PKCE), oauthPort the fixed redirect port, userScopes what Slack granted
  // The morning digest (src/brain/digest.js). Off by default. A notification with counts only; the copy to the daily note and the Slack
  // message write outside the app, so each is another switch (off) and is only proposed as an action to approve, every time.
  digest: { enabled: false, time: '08:30', weekdaysOnly: true, obsidian: false, dailyNote: 'YYYY-MM-DD', slack: false, slackUser: '', lastDay: '', wrap: false, wrapTime: '17:30', lastWrapDay: '' },
  myAccounts: { accounts: [], confirmed: false },   // the user's own platform accounts (slack:<team>:<user>, github:<login>), detected from the tokens and confirmed once: src/connectors/identities.js
  webhooks: [],                 // [{ id, name, url, secret, auto }]
  meet: {
    enabled: true,              // use what the meeting window shows (who is speaking, who is on the call) to name the voices on the call
    headcount: true,            // ...and the number of other people on the call as the number of voices to expect
    a11y: true,                 // read the meeting from the browser's accessibility tree (no extension; Linux needs the browser started with accessibility on)
    extension: false,           // accept the browser extension on 127.0.0.1 (off until you pair it)
    port: 47631,                // where the extension finds the app; the next ports are tried when it is taken
    token: '',                  // the secret the extension pairs with (made on first use)
    refine: true,               // let the names fix the voices: one person heard as two voices is joined, two people heard as one are split
    learnVoices: false,         // opt-in (a voice print is biometric data): remember a voice the call named clearly (many seconds, no doubt) so the next meetings recognise it
    captions: true,             // use the meeting's live captions (name and words) when the extension sends them
    vision: false,              // last resort: look at the meeting window and ask your local vision model who is speaking
    visionRemote: false,        // ...also when the AI server is not on this computer: pictures of the call are then sent to it (like assistant.allowRemote)
  },
  // Discord without a bot: the local RPC of the Discord desktop app (src/discord/rpc.js), through the person's own Discord application
  // (developer portal; redirect http://localhost). Says which call the person is in, who is in it and who speaks; gives no audio.
  discordRpc: { enabled: false, clientId: '', clientSecret: '', accessToken: '', refreshToken: '' },
  discord: { enabled: false, token: '', userId: '', guildId: '', channelId: '' }, // bot that joins your voice call and hears each person separately; userId = your own Discord user ID (found from your voice channel, and left out because the microphone already has you)
  // Send a task, an action item or a question to Grok (xAI) and get its answer back (src/agents/, docs/adr/0033-grok-agent.md). Off until switched
  // on; every run is started by a click on the exact text shown. apiKey empty + AI provider xAI = the AI key is used. maxTurns: 1-10 rounds with xAI per run.
  grok: { enabled: false, apiKey: '', model: 'grok-4.7', webSearch: true, xSearch: false, maxTurns: 6 },
};

const MAX_TRANSLATION_TARGETS = 8;
const WEB_SEARCH_PROVIDERS = ['duckduckgo', 'searxng', 'wikipedia', 'brave', 'llm'];
const OBJECT_KEYS = new Set(['llm', 'calendar', 'dictation', 'google', 'microsoft', 'outlook', 'googleMeet', 'zoom', 'notion', 'linear', 'github', 'slack', 'obsidian', 'digest', 'meet', 'discord', 'discordRpc', 'myAccounts', 'translation', 'assistant', 'teleprompter', 'webSearch', 'insightsLayout', 'grok']);
// Secret fields: masked in publicView, and a masked value written back means "unchanged".
const SECRETS = { llm: ['apiKey'], google: ['clientSecret', 'refreshToken', 'accessToken'], microsoft: ['clientSecret', 'refreshToken', 'accessToken'], outlook: ['clientSecret', 'refreshToken', 'accessToken'], googleMeet: ['clientSecret', 'refreshToken', 'accessToken'], zoom: ['clientSecret', 'refreshToken', 'accessToken'], notion: ['token'], linear: ['apiKey'], github: ['token'], slack: ['token', 'userToken'], meet: ['token'], discord: ['token'], discordRpc: ['clientSecret', 'accessToken', 'refreshToken'], webSearch: ['braveApiKey'], grok: ['apiKey'] };
const MASK = '********';

// Apply f to every secret string inside one setting's value (sync or async f), keeping the rest as it is.
function secretFields(key, value) {
  if (key === 'webhooks') return Array.isArray(value) ? value.filter((w) => w && typeof w === 'object').map((w) => [w, 'secret']) : [];
  if (key === 'mailAccounts') return Array.isArray(value) ? value.filter((w) => w && typeof w === 'object').flatMap((w) => [[w, 'refreshToken'], [w, 'accessToken'], [w, 'clientSecret']]) : [];
  if (key === 'imapAccounts') return Array.isArray(value) ? value.filter((w) => w && typeof w === 'object').flatMap((w) => [[w, 'password'], [w, 'refreshToken'], [w, 'accessToken'], [w, 'clientSecret']]) : [];
  return (SECRETS[key] || []).filter((f) => value && typeof value === 'object').map((f) => [value, f]);
}
const hasSecrets = (key) => key === 'webhooks' || key === 'mailAccounts' || key === 'imapAccounts' || !!SECRETS[key];
function mapSecrets(key, value, f) {
  const out = structuredClone(value);
  for (const [holder, field] of secretFields(key, out)) if (typeof holder[field] === 'string' && holder[field]) holder[field] = f(holder[field]);
  return out;
}
async function mapSecretsAsync(key, value, f) {
  const out = structuredClone(value);
  for (const [holder, field] of secretFields(key, out)) if (typeof holder[field] === 'string' && holder[field]) holder[field] = await f(holder[field]);
  return out;
}

// Where a secret is sent. A masked secret written back with a different endpoint is dropped, so an API caller cannot point a
// stored key or password at its own server: the scheme, host and port of a URL; an IMAP account's IMAP, SMTP and token hosts.
function endpoint(url) {
  try { const o = new URL(String(url || '').trim()).origin; if (o !== 'null') return o; } catch { /* not a URL */ }
  return String(url || '').trim().toLowerCase();
}
const imapEndpoints = (m) => [String(m?.host ?? '').trim().toLowerCase(), String(m?.smtp?.host ?? '').trim().toLowerCase(), endpoint(m?.tokenUrl)].join('|');

// assistant.mode used to be 'meeting' | 'interview': a value an older version stored (or an older client sends) still reads
const LEGACY_ASSISTANT_MODES = { meeting: 'bullets', interview: 'spoken' };

// Insights' widget layout: lists of widget ids, each id once (the first place wins), a few per side. Which ids exist is the
// interface's business (ui/insights-layout.js): it skips the ones it does not know, so an older or newer layout still draws.
const MAX_WIDGETS_PER_SIDE = 16;   // room for every widget (ui/insights-layout.js has 26) over the two sides
function cleanLayout(l) {
  const seen = new Set();
  const side = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(x) && !seen.has(x) && seen.add(x)).slice(0, MAX_WIDGETS_PER_SIDE);
  return { left: side(l.left), right: side(l.right) };
}

function validate(key, value) {
  if (!(key in DEFAULTS)) throw new Error(`unknown setting: ${key}`);
  const def = DEFAULTS[key];
  if (OBJECT_KEYS.has(key)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${key} must be an object`);
    const merged = { ...def, ...value };
    if (key === 'insightsLayout') return cleanLayout(merged);   // corrected, not refused: a bad side is emptied, the other kept
    if (key === 'assistant' && LEGACY_ASSISTANT_MODES[merged.mode]) merged.mode = LEGACY_ASSISTANT_MODES[merged.mode];   // a value stored by an older version
    for (const k of Object.keys(merged)) if (!(k in def)) delete merged[k];
    for (const k of Object.keys(def)) {
      if (typeof merged[k] !== typeof def[k]) throw new Error(`${key}.${k} must be a ${typeof def[k]}`);
    }
    if (key === 'google' && !['full', 'busy'].includes(merged.calendarDetail)) throw new Error('google.calendarDetail must be full or busy');
    // corrected, not refused (the same reasoning as for dictation below): a model name is plain text, 'auto' or '' otherwise
    if (key === 'llm' && (typeof merged.quickModel !== 'string' || (merged.quickModel !== '' && !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(merged.quickModel)))) merged.quickModel = 'auto';
    if (key === 'llm') {   // corrected, not refused: an unknown provider reads as Ollama; a subscription has no URL or key of its own
      if (!isProviderId(merged.provider)) merged.provider = 'ollama';
      const p = getProvider(merged.provider);
      if (p.kind === 'cli') { merged.baseUrl = p.baseUrl; merged.apiKey = ''; }
      else if (p.builtin) { merged.baseUrl = p.baseUrl; merged.apiKey = ''; }   // its address and key are the app's own, not the person's
      else if (/^cli:\/\//i.test(merged.baseUrl)) merged.baseUrl = p.baseUrl;
    }
    if (key === 'webSearch' && !WEB_SEARCH_PROVIDERS.includes(merged.provider)) merged.provider = 'duckduckgo';   // corrected, not refused
    if (key === 'grok') {   // corrected, not refused: a refusal would reset the whole object, key included
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(merged.model)) merged.model = def.model;
      merged.maxTurns = Number.isInteger(merged.maxTurns) ? Math.min(10, Math.max(1, merged.maxTurns)) : def.maxTurns;
    }
    if (key === 'dictation') {
      if (!['hold', 'toggle'].includes(merged.mode)) throw new Error('dictation.mode must be hold or toggle');
      if (!['phrases', 'words', 'end'].includes(merged.typing)) throw new Error('dictation.typing must be phrases, words or end');
      // corrected, not refused: a refusal here would reset the whole object to its defaults and switch dictation off
      if (!['always', 'recent', 'never'].includes(merged.keepReady)) merged.keepReady = 'recent';
      if (typeof merged.model !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(merged.model)) merged.model = 'auto';
      delete merged.live;   // the earlier on/off form of `typing`
      if (typeof merged.ideaHotkey !== 'string' || merged.ideaHotkey.length > 80) merged.ideaHotkey = '';   // corrected, not refused (as above)
      merged.ideaHotkey = merged.ideaHotkey.trim();
      merged.ideaSaveApp = merged.ideaSaveApp === true;
      if (!Array.isArray(merged.words)) throw new Error('dictation.words must be a list of words');
      merged.words = [...new Set(merged.words.map((w) => String(w ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean))].slice(0, 200);
    }
    if (key === 'textAi') {   // corrected, not refused, as for dictation
      if (!['always', 'recent', 'never'].includes(merged.keepReady)) merged.keepReady = 'recent';
      if (typeof merged.model !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(merged.model)) merged.model = 'auto';
    }
    if (key === 'slack') {   // corrected, not refused: the emoji is a Slack name ("bulb"); ":bulb:" and the emoji itself are accepted
      const e = String(merged.ideaEmoji ?? '').trim().replace(/^:|:$/g, '').toLowerCase();
      merged.ideaEmoji = e === '\u{1F4A1}' ? 'bulb' : /^[a-z0-9_+-]{1,60}$/.test(e) ? e : 'bulb';
      merged.ideaReactions = merged.ideaReactions === true;
      merged.clientId = String(merged.clientId ?? '').trim().slice(0, 100);
      const port = Number(merged.oauthPort);
      merged.oauthPort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 47680;
      merged.userScopes = Array.isArray(merged.userScopes) ? [...new Set(merged.userScopes.map(String).filter((x) => /^[a-z]+(:[a-z.]+)+$/.test(x)))].slice(0, 50) : [];
    }
    if (key === 'obsidian') merged.ideasFolder = String(merged.ideasFolder ?? '').trim().replace(/^[\\/]+|[\\/]+$/g, '').slice(0, 200);   // corrected, not refused: where the vault may be written is checked when writing
    if (key === 'digest') {
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(merged.time)) throw new Error('digest.time must be a time like 08:30');
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(merged.wrapTime)) throw new Error('digest.wrapTime must be a time like 17:30');
      if (merged.slackUser && !/^[UW][A-Z0-9]{6,}$/.test(merged.slackUser)) throw new Error('digest.slackUser must be your own Slack member id (like U012ABCDE)');
      if (/\.\.|^[/\\]|^[a-zA-Z]:|\0/.test(merged.dailyNote)) throw new Error('digest.dailyNote must be a path inside the vault');
    }
    if (key === 'meet' && !(Number.isInteger(merged.port) && merged.port >= 1024 && merged.port <= 65000)) throw new Error('meet.port must be a port from 1024 to 65000');
    if (key === 'assistant') {
      if (!['bullets', 'spoken'].includes(merged.mode)) throw new Error('assistant.mode must be bullets or spoken');
      if (!['auto', 'manual'].includes(merged.trigger)) throw new Error('assistant.trigger must be auto or manual');
      if (!(Number.isInteger(merged.revealMs) && merged.revealMs >= 0 && merged.revealMs <= 10000)) throw new Error('assistant.revealMs must be 0 to 10000 ms');
      if (!(Number.isInteger(merged.words) && merged.words >= 20 && merged.words <= 300)) throw new Error('assistant.words must be 20 to 300');
      if (!(Number.isInteger(merged.liveSummaryMin) && merged.liveSummaryMin >= 0 && merged.liveSummaryMin <= 60)) throw new Error('assistant.liveSummaryMin must be 0 to 60');
      if (merged.language && !isLanguage(merged.language)) throw new Error(`assistant.language: unknown language "${merged.language}"`);
      merged.hotkeys = { ...def.hotkeys, ...(value.hotkeys || {}) };
      try { validateHotkeys(merged.hotkeys); } catch (e) { throw new Error(`assistant.hotkeys: ${e.message}`); }
    }
    if (key === 'teleprompter') {
      if (!['voice', 'speed'].includes(merged.scroll)) throw new Error('teleprompter.scroll must be voice or speed');
      if (!(Number.isInteger(merged.wpm) && merged.wpm >= 80 && merged.wpm <= 220)) throw new Error('teleprompter.wpm must be 80 to 220');
      if (!(Number.isInteger(merged.fontSize) && merged.fontSize >= 18 && merged.fontSize <= 80)) throw new Error('teleprompter.fontSize must be 18 to 80');
      if (!(merged.opacity >= 0.2 && merged.opacity <= 1)) throw new Error('teleprompter.opacity must be 0.2 to 1');
    }
    if (key === 'translation') {
      const list = merged.targets;
      if (!Array.isArray(list)) throw new Error('translation.targets must be a list of language codes');
      const bad = list.find((c) => !isLanguage(c));
      if (bad !== undefined) throw new Error(`translation.targets: unknown language "${bad}"`);
      merged.targets = [...new Set(list)];
      if (merged.targets.length > MAX_TRANSLATION_TARGETS) throw new Error(`translation.targets: at most ${MAX_TRANSLATION_TARGETS} languages`);
      if (!['original', 'translation', 'both'].includes(merged.view)) throw new Error('translation.view must be original, translation or both');
      if (merged.notesLanguage && !isLanguage(merged.notesLanguage)) throw new Error(`translation.notesLanguage: unknown language "${merged.notesLanguage}"`);
    }
    return merged;
  }
  if (key === 'speakerThreshold') { if (value !== null && typeof value !== 'number') throw new Error('speakerThreshold must be a number, or null for the voice model\'s own'); }
  else if (typeof value !== typeof def) throw new Error(`${key} must be a ${typeof def}`);
  if (key === 'consentPreset' && !CONSENT_PRESETS.includes(value)) throw new Error('consentPreset must be general, eu or us');
  if (key === 'retentionDays' && !(Number.isInteger(value) && value >= 0 && value <= 3650)) throw new Error('retentionDays must be a whole number of days from 0 (keep everything) to 3650');
  if (key === 'secretStorage' && !['ask', 'plaintext', 'never'].includes(value)) throw new Error('secretStorage must be ask, plaintext or never');
  if (key === 'language' && !['en', 'pt'].includes(value)) throw new Error('language must be en or pt');
  if (key === 'theme' && !['system', 'light', 'dark'].includes(value)) throw new Error('invalid theme');
  if (key === 'startPage' && !['home', 'meetings'].includes(value)) throw new Error('startPage must be home or meetings');
  if (key === 'workspace' && !['studio', 'insights'].includes(value)) throw new Error('workspace must be studio or insights');
  if (key === 'modelChoice') return value === 'suggest' ? 'suggest' : 'auto';   // corrected, not refused (see dictation below)
  if (key === 'asrThreads') return Math.max(1, Math.min(16, Math.round(value)));
  if (key === 'speakerThreshold') return value === null ? null : Math.max(0.3, Math.min(0.95, value));
  if ((key === 'micNoiseSuppression' || key === 'micAutoGain') && !['auto', 'on', 'off'].includes(value)) throw new Error(`${key} must be auto, on or off`);
  if (key === 'speakerNamesFromTranscript' && !['auto', 'on', 'off'].includes(value)) throw new Error('speakerNamesFromTranscript must be auto, on or off');
  if (key === 'speakerPipeline' && !['sherpa', 'owned'].includes(value)) throw new Error('speakerPipeline must be sherpa or owned');
  if (key === 'floatingRecorder' && !['off', 'background', 'always'].includes(value)) throw new Error('floatingRecorder must be off, background or always');
  if (key === 'autoRecord' && !['off', 'ask', 'always'].includes(value)) throw new Error('autoRecord must be off, ask or always');
  if (key === 'captureCalendar' && !['off', 'selected', 'all'].includes(value)) throw new Error('captureCalendar must be off, selected or all');
  if (key === 'mailAccounts') {
    if (!Array.isArray(value)) throw new Error('mailAccounts must be a list');
    return value.slice(0, 10).map((a) => ({
      id: String(a?.id || require('node:crypto').randomUUID().slice(0, 12)), email: String(a?.email || '').toLowerCase().slice(0, 200),
      refreshToken: String(a?.refreshToken || ''), accessToken: String(a?.accessToken || ''), expiresAt: Number(a?.expiresAt) || 0,
      scopes: Array.isArray(a?.scopes) ? a.scopes.map(String).slice(0, 20) : [], needsReconnect: !!a?.needsReconnect,
      clientId: String(a?.clientId || ''), clientSecret: String(a?.clientSecret || ''),
    }));
  }
  if (key === 'imapAccounts') {
    if (!Array.isArray(value)) throw new Error('imapAccounts must be a list');
    const text = (v, n = 200) => String(v ?? '').trim().slice(0, n);
    return value.slice(0, 10).map((a) => {
      const port = Number(a?.port);
      return {
        id: text(a?.id, 40) || require('node:crypto').randomUUID().slice(0, 12), label: text(a?.label, 80), host: text(a?.host).toLowerCase(),
        port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : (a?.tls === false ? 143 : 993), tls: a?.tls !== false,
        user: text(a?.user), password: String(a?.password ?? ''), authMethod: a?.authMethod === 'xoauth2' ? 'xoauth2' : 'password',
        accessToken: String(a?.accessToken ?? ''), refreshToken: String(a?.refreshToken ?? ''), expiresAt: Number(a?.expiresAt) || 0,
        clientId: text(a?.clientId), clientSecret: String(a?.clientSecret ?? ''), tokenUrl: text(a?.tokenUrl, 500), oauthScope: text(a?.oauthScope, 500),
        aliases: (Array.isArray(a?.aliases) ? a.aliases : []).map((x) => text(x, 200).toLowerCase()).filter(Boolean).slice(0, 10),
        smtp: { host: text(a?.smtp?.host).toLowerCase(), port: Number(a?.smtp?.port) || 587, security: ['tls', 'starttls', 'none'].includes(a?.smtp?.security) ? a.smtp.security : 'starttls' },
      };
    });
  }
  if (key === 'mcpProposers') {
    if (!Array.isArray(value)) throw new Error('mcpProposers must be a list of client names');
    return [...new Set(value.map((n) => String(n ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
  }
  if (key === 'webhooks') {
    if (!Array.isArray(value)) throw new Error('webhooks must be a list');
    return value.slice(0, 20).map((w) => {
      const url = String(w?.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('a webhook URL must start with http:// or https://');
      return { id: String(w.id || require('node:crypto').randomUUID()), name: String(w.name || '').trim().slice(0, 60) || new URL(url).hostname, url, secret: String(w.secret || ''), auto: !!w.auto };
    });
  }
  return value;
}

class Settings {
  // secretBox (optional): where secrets rest. With one, call `await init()` once before use: until then secrets that were
  // sealed read as '' (never as their sealed text). Reads and updates stay synchronous; the sealed write of a secret
  // follows in order (`await flush()` to wait for it, e.g. at quit).
  // policy: what an organisation fixes (src/core/policy.js); locked settings have its values and refuse to change
  constructor(db, bus, secretBox = null, policy = null) {
    this.policy = policy || { locked: {}, requireLocalLlm: false, problems: [] };
    this.db = db;
    this.bus = bus;
    this.box = secretBox;
    this.cache = null;
    this.opened = new Map();           // sealed text -> plaintext, filled by init()
    this.queue = Promise.resolve();    // sealed writes, one after another
    this.unreadable = [];              // keys whose sealed secrets could not be opened (another user, another keystore)
    this.unlocked = !secretBox;        // false until init() has opened the sealed values
    this.epoch = 0;                    // bumped by reset(): a sealed write queued before it must not land after it
  }

  async init() {
    if (!this.box) return this;
    for (const row of this.db.prepare('SELECT key, value FROM settings').all()) {
      if (!hasSecrets(row.key)) continue;
      let value; try { value = JSON.parse(row.value); } catch { continue; }
      const sealed = [];
      mapSecrets(row.key, value, (v) => { if (SecretBox.isSealed(v)) sealed.push(v); return v; });
      for (const v of sealed) {
        try { this.opened.set(v, await this.box.open(v)); } catch { this.opened.set(v, ''); if (!this.unreadable.includes(row.key)) this.unreadable.push(row.key); }
      }
    }
    this.cache = null;
    this.all();                        // built once, from the opened values; from here on the cache is the truth
    this.opened.clear();
    this.unlocked = true;
    if (this.mode() !== 'plain') this.rewriteSecrets();   // the one-time move of what an older version left in the clear
    await this.flush();
    return this;
  }

  // Forget everything held in memory and cancel sealed writes still waiting (the data was just deleted).
  reset() { this.epoch++; this.cache = null; this.opened.clear(); this.unreadable = []; }

  flush() { return this.queue; }

  // How secrets are written: 'seal' (keystore), 'plain' (as before: no box, or a weak one the person chose to live with
  // or has not been asked about yet), 'omit' (the person said not to save them).
  mode() {
    if (!this.box) return 'plain';
    if (this.box.strength === 'strong' || this.box.strength === 'fallback') return 'seal';
    return (this.cache || this.all()).secretStorage === 'never' ? 'omit' : 'plain';
  }

  // For the UI: how secrets rest right now, and whether the person has a choice to make.
  secretStatus() {
    const weak = !!this.box && (this.box.strength === 'weak' || this.box.strength === 'none');
    const policy = (this.cache || this.all()).secretStorage;
    return {
      kind: this.box?.kind || 'none', strength: this.box?.strength || 'none', policy, mode: this.mode(),
      needsChoice: weak && policy === 'ask',
      warning: !this.box ? null : this.box.strength === 'weak' ? 'weak-backend' : this.box.strength === 'none' ? 'no-backend' : this.box.strength === 'fallback' ? 'key-file' : null,
      unreadable: [...this.unreadable],
    };
  }

  // The settings as the database and the policy make them, built once and then kept. Never handed out as it is: all() and get() give copies.
  built() {
    if (!this.cache) {
      const out = structuredClone(DEFAULTS);
      for (const row of this.db.prepare('SELECT key, value FROM settings').all()) {
        if (!(row.key in DEFAULTS)) continue;
        try {
          let v = JSON.parse(row.value);
          if (hasSecrets(row.key)) v = mapSecrets(row.key, v, (x) => (SecretBox.isSealed(x) ? (this.opened.get(x) ?? '') : x));
          out[row.key] = validate(row.key, v);
        } catch { /* keep default */ }
      }
      this.raw = structuredClone(out);        // what is stored, before the policy: updates are merged with this, so the policy's values are never written back
      this.applyPolicy(out);
      this.cache = out;
    }
    return this.cache;
  }

  all() { return structuredClone(this.built()); }

  // locked settings take the policy's value, and an AI server that is not local is not used when the policy says so
  applyPolicy(all) {
    for (const [pathStr, value] of Object.entries(this.policy.locked)) {
      const [a, b] = pathStr.split('.');
      if (b === undefined) all[a] = value; else all[a][b] = value;
    }
    if (this.policy.requireLocalLlm && !isLocalUrl(all.llm.baseUrl)) all.llm.baseUrl = '';
  }

  // refuses a change to what the policy fixes (saying what it already says is not a change)
  checkPolicy(next) {
    for (const [pathStr, value] of Object.entries(this.policy.locked)) {
      const [a, b] = pathStr.split('.');
      if (!(a in next)) continue;
      const now = b === undefined ? next[a] : next[a]?.[b];
      if (JSON.stringify(now) !== JSON.stringify(value)) throw new Error(`${b ?? a} is managed by your organisation and cannot be changed`);
    }
    if (this.policy.requireLocalLlm && next.llm && !isLocalUrl(next.llm.baseUrl)) throw new Error('the AI server must be on this computer or the local network: managed by your organisation');
  }

  // One setting. Only that one is copied (get() is called from loops: per item in an index pass, per event on the bus), and a plain
  // value (a string, a number, a flag) is not copied at all.
  get(key) { const v = this.built()[key]; return v !== null && typeof v === 'object' ? structuredClone(v) : v; }

  // Public view: secrets are masked so they never travel to the UI.
  publicView() {
    const s = this.all();
    for (const [key, fields] of Object.entries(SECRETS)) for (const f of fields) if (s[key][f]) s[key][f] = MASK;
    s.webhooks = s.webhooks.map((w) => ({ ...w, secret: w.secret ? MASK : '' }));
    s.imapAccounts = s.imapAccounts.map((m) => ({ ...m, password: m.password ? MASK : '', refreshToken: m.refreshToken ? MASK : '', accessToken: m.accessToken ? MASK : '', clientSecret: m.clientSecret ? MASK : '' }));
    s.mailAccounts = s.mailAccounts.map((m) => ({ ...m, refreshToken: m.refreshToken ? MASK : '', accessToken: m.accessToken ? MASK : '', clientSecret: m.clientSecret ? MASK : '' }));
    s.managed = [...Object.keys(this.policy.locked), ...(this.policy.requireLocalLlm ? ['llm.baseUrl (local servers only)'] : [])];
    return s;
  }

  write(entries) {
    const stmt = this.db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    this.db.exec('BEGIN');
    try {
      for (const [k, v] of entries) stmt.run(k, JSON.stringify(v));
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // Write one secret-bearing setting the way the current mode says, after whatever was queued before it.
  persistSecretKey(key, value) {
    const epoch = this.epoch;
    this.queue = this.queue.then(async () => {
      if (epoch !== this.epoch) return;                  // the data was deleted in the meantime
      const mode = this.mode();
      const kept = this.retainUnreadable(key, value);
      const stored = mode === 'seal' ? await mapSecretsAsync(key, kept, (v) => (SecretBox.isSealed(v) ? v : this.box.seal(v)))
        : mode === 'omit' ? mapSecrets(key, kept, (v) => (SecretBox.isSealed(v) ? v : '')) : kept;
      if (epoch === this.epoch) this.write([[key, stored]]);
    }).catch((e) => this.bus?.publish('settings.error', { key, message: e.message }));
  }

  // A secret this keystore could not open is blank in memory; when the row is written again its sealed original is put
  // back, so an unrelated edit does not destroy what another keystore can still read.
  retainUnreadable(key, value) {
    if (!this.unreadable.includes(key)) return value;
    const old = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    let prev; try { prev = old && JSON.parse(old.value); } catch { return value; }
    const out = structuredClone(value);
    const pairs = secretFields(key, out), prevPairs = secretFields(key, prev);
    for (const [holder, field] of pairs) {
      if (holder[field]) continue;
      const was = key === 'webhooks' || key === 'mailAccounts' || key === 'imapAccounts' ? prevPairs.find(([h, f]) => h.id === holder.id && f === field) : prevPairs.find(([, f]) => f === field);
      if (was && SecretBox.isSealed(was[0][was[1]])) holder[field] = was[0][was[1]];
    }
    return out;
  }

  rewriteSecrets() {
    const present = new Set(this.db.prepare('SELECT key FROM settings').all().map((r) => r.key));
    const all = this.all();
    for (const key of present) if (hasSecrets(key) && key in all && !this.unreadable.includes(key)) this.persistSecretKey(key, all[key]);   // an unreadable row stays for the keystore that can open it
  }

  update(patch) {
    if (!this.unlocked) throw new Error('settings are still being unlocked: await init() first');
    const current = this.all();
    const raw = this.raw;                       // what is stored: the policy's values are not (see all())
    const next = {}, stored = {};
    for (const [key, value] of Object.entries(patch)) {
      let v = value;
      if (key === 'assistant' && v && typeof v === 'object' && v.hotkeys && typeof v.hotkeys === 'object') v = { ...v, hotkeys: { ...current.assistant.hotkeys, ...v.hotkeys } };   // one shortcut changed, the others kept
      if (SECRETS[key] && v && typeof v === 'object') {
        v = { ...v };
        const moved = key === 'llm' && 'baseUrl' in v && endpoint(v.baseUrl) !== endpoint(raw.llm.baseUrl);   // a key is bound to its server: a mask never follows it elsewhere
        for (const f of SECRETS[key]) if (v[f] === MASK) v[f] = moved ? '' : current[key][f];
      }
      if (key === 'webhooks' && Array.isArray(v)) v = v.map((w) => { const cur = current.webhooks.find((x) => x.id === w?.id); return w?.secret === MASK ? { ...w, secret: cur && String(w.url || '').trim() === cur.url ? cur.secret : '' } : w; });
      if (key === 'imapAccounts' && Array.isArray(v)) v = v.map((m) => { const cur = current.imapAccounts.find((x) => x.id === m?.id) || {}; const moved = imapEndpoints(m) !== imapEndpoints(cur); const fix = (f) => (m?.[f] === MASK ? (moved ? '' : cur[f] || '') : m?.[f]); return { ...m, password: fix('password'), refreshToken: fix('refreshToken'), accessToken: fix('accessToken'), clientSecret: fix('clientSecret') }; });
      if (key === 'mailAccounts' && Array.isArray(v)) v = v.map((m) => { const cur = current.mailAccounts.find((x) => x.id === m?.id) || {}; const fix = (f) => (m?.[f] === MASK ? cur[f] || '' : m?.[f]); return { ...m, refreshToken: fix('refreshToken'), accessToken: fix('accessToken'), clientSecret: fix('clientSecret') }; });
      next[key] = validate(key, OBJECT_KEYS.has(key) ? { ...current[key], ...v } : v);        // as it will read (policy applied): checked and cached
      stored[key] = OBJECT_KEYS.has(key) ? validate(key, { ...raw[key], ...v }) : next[key];   // as it is kept
    }
    this.checkPolicy(next);
    for (const [k, v] of Object.entries(stored)) this.raw[k] = structuredClone(v);   // the next partial update merges onto this (with a box the cache is not rebuilt from disk)
    const before = current.secretStorage;
    const sync = Object.entries(stored).filter(([k]) => !(this.box && hasSecrets(k)));
    if (sync.length) this.write(sync);
    if (this.box) {
      this.cache = { ...current, ...next };
      for (const [k, v] of Object.entries(stored)) if (hasSecrets(k)) {
        if (secretFields(k, v).some(([h, f]) => h[f])) this.unreadable = this.unreadable.filter((x) => x !== k);   // a secret was typed again
        this.persistSecretKey(k, v);
      }
      if (next.secretStorage && next.secretStorage !== before) this.rewriteSecrets();   // the person chose: apply it to what is stored
    } else this.cache = null;
    this.bus?.publish('settings', { keys: Object.keys(next) });
    return this.publicView();
  }
}

module.exports = { Settings, validateSetting: validate, DEFAULTS, MASK, defaultAsrThreads, LEGACY_ASSISTANT_MODES };
