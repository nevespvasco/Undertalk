'use strict';
// Composition root: wires the stores, services and adapters together. No HTTP in here, so the same object is
// used by the Electron main process, the headless CLI and the tests.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const db = require('../core/db');
const { Bus } = require('../core/events');
const { byFile: byVoiceModelFile } = require('../speakers/voice-models');
const { Notes } = require('../core/notes');
const { Settings } = require('../core/settings');
const { Templates } = require('../core/templates');
const { Models, recommend } = require('../asr/models');
const { TextModels } = require('../llm/builtin/install');
const { TextRuntime } = require('../llm/builtin/runtime');
const { shouldAdoptBuiltin, ollamaAnswers } = require('../llm/builtin/adopt');
const { speechAdvice, modelFor } = require('../asr/choice');
const { llmAdvice, quickFor } = require('../llm/advice');
const { Benchmark } = require('../asr/benchmark');
const { AsrEngine } = require('../asr/engine');
const { termsForNote } = require('../asr/vocabulary');
const { RecordingManager } = require('../recording/manager');
const { LlmClient } = require('../llm/client');
const { createLlm, QUICK_PREFIX } = require('../llm');
const { providerOf, isBuiltin } = require('../llm/providers');
const { AiService } = require('../llm/service');
const { Calendar } = require('../meetings/calendar');
const { MeetingDetector } = require('../meetings/detector');
const { Dictation } = require('../dictation/dictation');
const { DictationHistory } = require('../dictation/history');
const { FixStore } = require('../dictation/fixes');
const { dictationTerms } = require('../dictation/vocabulary');
const { createPlatform } = require('../platform');
const { Speakers } = require('../speakers/store');
const { Account } = require('../core/account');
const { Knowledge } = require('../knowledge/store');
const { toMeeting } = require('../knowledge/meeting');
const { Importer } = require('../knowledge/importer');
const { Integrations } = require('../integrations/service');
const { GoogleCalendar } = require('../meetings/google');
const { GoogleAccounts } = require('../meetings/google-accounts');
const { DiscordVoice } = require('../discord/bot');
const { DiscordRpc } = require('../discord/rpc');
const { DiscordRpcSource } = require('../discord/rpc-source');
const { MeetService } = require('../meet/service');
const { Evidence } = require('../meet/evidence');
const { nameFromTranscript, isLocalServer, LiveNames } = require('../speakers/transcript-names');
const { isThisComputer } = require('../core/policy');
const { Translator } = require('../llm/translate');
const { LlmScheduler } = require('../llm/scheduler');
const { Briefings } = require('../knowledge/briefings');
const { AssistantService } = require('../assistant/service');

const NAMES_TIMEOUT_MS = 90000;   // names from the conversation must not hold the notes back if the AI hangs
const { loadPolicy } = require('../core/policy');
const { buildSetup, which } = require('../platform/setup');
const { TranscriptService } = require('../transcripts/service');
const { PlatformTranscripts } = require('../transcripts/offer');
const { SemanticIndex, HashEmbedder } = require('../search/semantic');
const { JobQueue } = require('../jobs/queue');
const { JobRunner } = require('../jobs/runner');
const { AiRuns } = require('../audit/ai-runs');
const { ChunkIndex } = require('../search/index');
const { LlmEmbedder } = require('../search/embedder');
const { Access } = require('../access');
const { AccessLog } = require('../access/log');
const { AccessCenter } = require('../access/center');
const { LiveSearch } = require('../search/live');
const { WebResearch } = require('../search/web');
const { Timeline } = require('../knowledge/timeline');
const { Assertions } = require('../brain/assertions');
const { Tasks, promiseAdapter, actionItemAdapter, obsidianAdapter, githubAdapter } = require('../brain/tasks');
const { extractAssertions } = require('../brain/extract');
const { Reminders } = require('../brain/reminders');
const { Briefs } = require('../brain/brief');
const { Inbox } = require('../brain/inbox');
const { Asks, LOOKBACK_DAYS } = require('../brain/asks');
const { Reviews } = require('../brain/review');
const { Days } = require('../brain/day');
const { Digest } = require('../brain/digest');
const { Supersession } = require('../brain/supersede');
const { Projects } = require('../brain/projects');
const { ProjectSuggestions } = require('../brain/project-suggestions');
const { ProjectPages } = require('../brain/project-page');
const { Ideas } = require('../brain/ideas');
const { Rules } = require('../brain/rules');
const { AppLock } = require('../core/lock');
const ocrTools = require('../importers/ocr');
const { Actions, HANDLERS: ACTION_HANDLERS } = require('../brain/actions');
const { HANDLERS: LOCAL_HANDLERS } = require('../brain/actions-local');
const { McpProposals } = require('../brain/mcp-proposals');
const { AgentRuns } = require('../agents/runs');
const { GrokService } = require('../agents/service');
const { backupTo, list: listBackups } = require('../core/backup');
const gh = require('../connectors/github'), slackSvc = require('../connectors/slack'), discordSvc = require('../connectors/discord'), gmailSvc = require('../connectors/gmail'), pollSvc = require('../connectors/poll');
const { ItemStore } = require('../items/store');
const { SourceManager } = require('../connectors/manager');
const { pdfToText } = require('../importers/pdf');

const { DB_FILE, renameLegacyDb } = require('../core/data-files');
function createApp({ connectorOptions = {}, dataDir, platform, modelsDir, clipboard, version = '0.0.0', detect = false, openExternal = null, renderPdf = null, discordLibs = null, captureWindow = null, secretBox = null, builtinCatalog = null, builtinRuntime = null, policy = loadPolicy(), permissions = () => ({}) } = {}) {
  if (!dataDir) throw new Error('dataDir is required');
  fs.mkdirSync(dataDir, { recursive: true });
  const bus = new Bus();
  renameLegacyDb(dataDir);   // whisperbrain.sqlite (the app's name before Undertalk) -> undertalk.sqlite, once
  const conn = db.open(path.join(dataDir, DB_FILE), { allowExtension: true });   // only so that sqlite-vec can be loaded once, on purpose
  const notes = new Notes(conn, bus);
  const settings = new Settings(conn, bus, secretBox, policy);
  const templates = new Templates(conn);
  const speakers = new Speakers(conn, bus);
  const evidence = new Evidence(conn);
  speakers.enabled = () => settings.get('voiceprints');
  const semantic = new SemanticIndex({ db: conn, notes, embedder: new HashEmbedder() });
  semantic.enabled = () => settings.get('semanticSearch');
  const models = new Models(modelsDir || path.join(dataDir, 'models'), { bus });
  // the built-in text AI (ADR 0010): downloaded like the speech models, started on first use, stopped when idle
  const textModels = new TextModels(modelsDir || path.join(dataDir, 'models'), { bus, ...(builtinCatalog || {}) });
  const textRuntime = new TextRuntime({ textModels, settings, bus, isRecording: () => !!recording.status().active || dictation.state !== 'idle', ...(builtinRuntime || {}) });
  // the store tags and judges voice prints by the model that makes them: follow what is installed (and what a download changes)
  const syncVoiceModel = () => { const vm = byVoiceModelFile(models.speakerPath()); if (vm) speakers.useModel(vm); };
  syncVoiceModel();
  bus.subscribe((e) => { if (e.type === 'model.installed') syncVoiceModel(); });
  const engine = new AsrEngine({
    speakerModel: () => (models.speakerInstalled() ? models.speakerPath() : null),
    segmentationModel: () => (models.segmentationInstalled() ? models.segmentationPath() : null),
  });
  const plat = platform || createPlatform({ clipboard });
  // a fresh install with no AI: the built-in model becomes it once downloaded (never over an AI the person has set up)
  bus.subscribe(async (e) => {
    if (e.type !== 'model.installed' || !textModels.entry(e.data?.id)) return;
    try {
      const cfg = settings.get('llm');
      if (shouldAdoptBuiltin(cfg, { ollamaReachable: await (builtinRuntime?.ollamaAnswers || ollamaAnswers)() })) { settings.update({ llm: { provider: 'builtin' } }); }
    } catch { /* a convenience: the person can still choose it in Settings → AI */ }
  });
  const llm = createLlm(() => settings.get('llm'), { builtin: { runtime: textRuntime } });
  // One queue in front of the AI server for every feature: the live assistant first, then chat, summaries, translation, background work
  const aiRuns = new AiRuns(conn);
  const accessLog = new AccessLog(conn);
  // The model for the small quick tasks (src/llm/advice.js): what the person chose, or what the adviser last worked out from the
  // server (looked at in the background: a request never waits for it, and until it is known every task uses the main model).
  let llmMemo = null;   // { at, value }
  const quickModelFor = (task) => {
    const q = settings.get('llm').quickModel;
    if (q === '') return null;
    if (q && q !== 'auto') {
      // a built-in quick model only counts while it is installed (and is not the person's main AI: it would swap models on every call)
      if (q.startsWith(QUICK_PREFIX) && (isBuiltin(settings.get('llm')) || !textModels.isInstalled(q.slice(QUICK_PREFIX.length)))) return null;
      return quickFor(task, { quick: { pick: q } });
    }
    return quickFor(task, llmMemo?.value);
  };
  const scheduler = new LlmScheduler(llm, { onRun: (r) => aiRuns.record(r), modelFor: quickModelFor });   // every AI call is noted (never its text): the egress log
  const knowledge = new Knowledge({ db: conn, notes, settings, bus });
  const briefings = new Briefings({ db: conn, bus });
  // Every outbound action: the old ones (Linear, webhook, Obsidian), Gmail's, and the other services' (src/brain/actions-services.js)
  let SERVICE_HANDLERS = {};
  try { SERVICE_HANDLERS = require('../brain/actions-services').HANDLERS; } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  const ALL_HANDLERS = { ...ACTION_HANDLERS, ...LOCAL_HANDLERS, ...require('../brain/actions-gmail').HANDLERS, ...SERVICE_HANDLERS, ...require('../brain/actions-vault').HANDLERS, ...require('../brain/actions-projectnote').HANDLERS, ...require('../brain/actions-slack').HANDLERS };
  // Access (src/access, docs/adr/0028-access-module.md): the one place that answers "may this meeting, item or source be read, shown to the
  // AI server in use, served over MCP, exported, or acted on?". Every module that needs the answer is given it and fails without it.
  const items = new ItemStore(conn, { bus });
  const access = new Access({ items, notes, llmConfig: () => settings.get('llm'), providerOf: (kind) => ALL_HANDLERS[kind]?.provider });
  const ai = new AiService({ notes, templates, settings, llm: scheduler, bus, knowledge, access });   // its own lanes: summary, background, chat
  const translator = new Translator({ notes, settings, llm: scheduler.client('translation'), bus, access });
  translator.attach();   // live translation while recording, and the catch-up after Stop
  const discord = new DiscordVoice({ getConfig: () => settings.get('discord'), libs: discordLibs });
  const meet = new MeetService({ settings, bus, version, llm: scheduler.client('background'), captureWindow, isRecording: () => recording.status().active, onTabAudio: (c) => recording.acceptTabAudio(c), platformId: plat.id === 'fake' ? process.platform : plat.id, dataDir, roots: [path.join(__dirname, '..', '..', 'build'), path.join(__dirname, '..', '..', 'native'), process.resourcesPath ? path.join(process.resourcesPath, '') : ''].filter(Boolean) });
  // Discord's local RPC: which call the person is in, who is in it and who speaks (no bot). Its saved tokens come back through settings.
  const discordRpc = new DiscordRpc({ getConfig: () => settings.get('discordRpc'), saveTokens: (tk) => settings.update({ discordRpc: { ...settings.get('discordRpc'), ...tk } }) });
  const discordRpcSource = new DiscordRpcSource({ hub: meet.hub, rpc: discordRpc, bot: () => discord.status() });   // the bot hears each person on their own: when it is in the same call this source steps aside
  const recording = new RecordingManager({ notes, engine, models, settings, platform: plat, bus, speakers, discord, meet: meet.hub, evidence, spoolDir: path.join(dataDir, 'spool'), vocabulary: (id) => termsForNote({ notes, speakers, knowledge, settings, briefings, fixes: dictationFixes }, id) });
  const assistant = new AssistantService({ db: conn, notes, settings, bus, llm: scheduler, knowledge, briefings });
  assistant.attach();   // live help while recording (off until switched on in Settings → Assistant)
  const google = new GoogleCalendar({ getConfig: () => settings.get('google'), saveConfig: (p) => settings.update({ google: { ...settings.get('google'), ...p } }), ...(connectorOptions.google || {}) });
  const googleAccounts = new GoogleAccounts({ settings, primary: google, options: connectorOptions.google || {} });   // the calendar sign-in and any further mailboxes
  const calendar = new Calendar({ settings, bus, google });
  const detector = new MeetingDetector({ platform: plat, calendar, bus, settings, recording, notes, signals: meet.hub });
  const dictationFixes = new FixStore({ db: conn, bus });
  const dictationHistory = new DictationHistory({ db: conn, bus, fixes: dictationFixes });
  // Which speech model each feature uses and why (src/asr/choice.js). Worked out from the settings, the installed models and
  // the computer, so it is kept for a minute and when any of those change; the dictation history only guards against narrowing.
  let adviceMemo = null;
  const advice = () => {
    const s = settings.all();
    const list = models.list();
    const key = JSON.stringify([s.asrModel, s.asrLanguage, s.modelChoice, s.dictation.model, list.map((m) => `${m.id}:${m.installed}:${m.measured?.at || 0}`)]);
    if (adviceMemo && adviceMemo.key === key && Date.now() - adviceMemo.at < 60000) return adviceMemo.value;
    let history = [];
    try { history = dictationHistory.list({ limit: 40 }).items.map((i) => i.text); } catch { /* no history yet */ }
    const measured = Object.fromEntries(list.filter((m) => m.measured).map((m) => [m.id, m.measured]));
    const value = speechAdvice({ models: list, settings: s, machine: { totalMemMB: os.totalmem() / 1048576, cpus: os.availableParallelism() }, measured, history });
    adviceMemo = { key, at: Date.now(), value };
    return value;
  };
  // "Measure on this computer": only on request, never while recording or dictating, and it stops if one of them starts.
  const benchmark = new Benchmark({ models, bus, isBusy: () => !!recording.status().active || dictation.state !== 'idle' });
  bus.subscribe((e) => { if (e.type === 'recording.started' || (e.type === 'dictation.state' && e.data?.state !== 'idle')) benchmark.interrupt(); });
  // What the adviser says about the text models. It looks at the server (Ollama's list of models), so the answer is kept for a
  // minute; `fresh` looks again (the person pressed a button, or the AI settings changed).
  const refreshLlmAdvice = async ({ fresh = false } = {}) => {
    if (!fresh && llmMemo && Date.now() - llmMemo.at < 60000) return llmMemo.value;
    const s = settings.all(), cfg = s.llm;
    const ollama = LlmClient.isOllama(cfg), local = isThisComputer(cfg.baseUrl);
    const list = ollama && local ? await llm.describeModels().catch(() => null) : null;
    const value = llmAdvice({ server: { ollama, local, provider: providerOf(cfg) }, main: cfg.model, models: list, stats: aiRuns.stats(30), settings: s });
    value.models = (list || []).filter((m) => !m.embedding).map(({ name, sizeMB }) => ({ name, sizeMB }));
    llmMemo = { at: Date.now(), value };
    return value;
  };
  bus.subscribe((e) => { if (e.type === 'settings' && (e.data.keys.includes('llm') || e.data.keys.includes('modelChoice'))) { llmMemo = null; refreshLlmAdvice({ fresh: true }).catch(() => {}); } });
  const dictationModel = () => modelFor('dictation', { resolve: (id) => models.resolve(id), settings: settings.all(), advice: advice() });
  const dictation = new Dictation({ platform: plat, engine, models, settings, bus, history: dictationHistory, fixes: dictationFixes, chooser: dictationModel, vocabulary: () => dictationTerms({ settings, knowledge, speakers, fixes: dictationFixes }) });
  const account = new Account({ db: conn, notes, settings, speakers, models, dataDir, bus, knowledge, semantic });

  // May the AI read a transcript to name voices? (the setting, for 'auto' an AI server on this computer, and what the meeting's source allows)
  const namesFromTranscriptAllowed = (noteId) => ai.configured() && (settings.get('speakerNamesFromTranscript') === 'on' || (settings.get('speakerNamesFromTranscript') === 'auto' && isLocalServer(settings.get('llm').baseUrl))) && access.may('ai.remote', 'note', noteId);
  // ...and the same while the meeting is still going, for the voices that have no name yet
  new LiveNames({ notes, speakers, evidence, llm: scheduler.client('background'), bus, allowed: (noteId) => settings.get('speakerDetection') && namesFromTranscriptAllowed(noteId), userName: () => settings.get('userName') }).attach();
  // May work nobody clicked send a transcript to the AI server? Always to one on this computer; elsewhere only with autoRemote (Settings → AI)
  const autoSendAllowed = () => isThisComputer(settings.get('llm').baseUrl) || settings.get('autoRemote');

  // Background work lives in the jobs table (src/jobs), so quitting midway loses nothing: what was running is run again at the
  // next start. When a recording ends: names from the conversation → the summary (if auto-enhance is on) → topics, glossary
  // and action items. Each step is its own job and queues the next one; each is safe to run twice. Failures are reported as
  // before (a warning or a "failed" event) and the chain goes on, exactly like the in-memory version it replaces.
  const jobs = new JobQueue(conn, { bus });
  // the AI jobs (the 'main' lane) wait while the live assistant holds the AI queue, and their deadline with them (src/jobs/runner.js)
  const runner = new JobRunner({ queue: jobs, paused: (lane) => lane === 'main' && scheduler.isHeld(), onError: (job, err) => bus.publish('job.error', { id: job?.id ?? null, kind: job?.kind ?? null, message: err.message }) });
  const NEXT = { 'note.names': 'note.summarize', 'note.summarize': 'note.insights' };
  const chain = (step, noteId, payload, enqueue) => { if (NEXT[step]) enqueue(NEXT[step], { noteId, ...payload }, { key: noteId }); };
  runner.register('note.names', async ({ noteId }, { enqueue, signal }) => {
    if (!notes.get(noteId)) return { skipped: 'deleted' };
    // first, so the notes already say who is who: names from what people said (never replaces one somebody typed)
    if (namesFromTranscriptAllowed(noteId)) {
      try { const r = await nameFromTranscript({ notes, speakers, evidence, llm: scheduler.client('background'), userName: settings.get('userName'), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(NAMES_TIMEOUT_MS)]) : AbortSignal.timeout(NAMES_TIMEOUT_MS) }, noteId); if (r.named.length) notes.reindex(noteId); } catch (err) { bus.publish('recording.warning', { message: `names from the conversation: ${err.message}` }); }
    }
    chain('note.names', noteId, {}, enqueue);
    return null;
  });
  runner.register('note.summarize', async ({ noteId }, { enqueue, signal }) => {
    if (!notes.get(noteId)) return { skipped: 'deleted' };
    const auto = settings.get('autoSummarize') && autoSendAllowed();
    if (settings.get('autoSummarize') && !auto && ai.configured()) bus.publish('recording.warning', { message: 'Notes were not enhanced automatically: your AI server is not on this computer. Use Enhance on the meeting, or allow automatic sending in Settings → AI.' });
    if (auto) {
      try {
        bus.publish('note.summarizing', { id: noteId });
        await ai.summarize(noteId, { signal });
      } catch (err) {
        bus.publish('note.summarize-failed', { id: noteId, message: err.message });
      }
    }
    chain('note.summarize', noteId, { local: !auto || !ai.configured() }, enqueue);
    return null;
  });
  runner.register('note.insights', async ({ noteId, local }, { enqueue }) => {
    if (!notes.get(noteId)) return { skipped: 'deleted' };
    await analyze(noteId, { local: !!local || !autoSendAllowed() });
    if (settings.get('autoAssertions') && ai.configured() && autoSendAllowed()) enqueue('note.assertions', { noteId }, { key: noteId, maxAttempts: 2 });
    return null;
  });
  // A recording a crash, a quit or a dead speech engine left unfinished: its kept audio is transcribed and its speakers worked out
  // (RecordingManager.recoverNote), then the usual chain runs when the note was never analysed or the recovery changed it.
  runner.register('recording.recover', async ({ noteId, analyse }, { enqueue }) => {
    if (!notes.get(noteId)) return { skipped: 'deleted' };
    const r = await recording.recoverNote(noteId);
    if (analyse || r.transcribed || r.diarized) enqueue('note.names', { noteId }, { key: noteId });
    return r;
  });
  bus.subscribe((e) => {
    if (e.type !== 'recording.stopped') return;
    if (!notes.get(e.data.noteId)) return;
    if (e.data.deferred) runner.enqueue('recording.recover', { noteId: e.data.noteId, analyse: true }, { key: e.data.noteId });
    else runner.enqueue('note.names', { noteId: e.data.noteId }, { key: e.data.noteId });
  });
  for (const { noteId, interrupted } of recording.recoverInterrupted()) runner.enqueue('recording.recover', { noteId, analyse: interrupted }, { key: noteId });

  // Decisions, commitments, reminders, the brief before a meeting and the Inbox (src/brain). The AI only ever SUGGESTS: each finding
  // carries the exact words it rests on, checked in code against the transcript, and waits for a person.
  const reminders = new Reminders({ db: conn, bus });
  const assertions = new Assertions({ db: conn, notes, entities: knowledge.entities, settings, reminders, bus });
  runner.register('note.assertions', async ({ noteId }, { signal }) => {
    if (!notes.get(noteId)) return { skipped: 'deleted' };
    if (!ai.configured()) return { skipped: 'no AI server' };
    if (!access.may('ai.remote', 'note', noteId)) return { added: 0, dropped: 0, windows: 0, skipped: 'local-only' };   // kept on this computer
    return extractAssertions({ notes, knowledge, llm: scheduler.client('background'), assertions, settings }, noteId, { signal });   // the job's deadline reaches the AI calls
  });
  // Items and sources (src/items, src/connectors): every meeting is also an item, and folders/vaults are sources. Their work runs
  // in its own lane, so a big vault being read never holds up the summary of a meeting. (Built early: Access, below, needs them.)
  const connectorCtx = { settings, get google() { return google; }, googleFor: (source) => googleAccounts.forSource(source), pdfToText: (buf) => pdfToText(buf), get integrations() { return integrations; }, get app() { return self; }, get entities() { return knowledge.entities; }, fetchImpl: connectorOptions.fetchImpl, bases: connectorOptions.bases || {}, sleep: connectorOptions.sleep };
  // OCR for scanned PDFs, only where pdftoppm and tesseract are installed (checked once, the first time a PDF has no text)
  let ocrReady = null;
  const ocr = async (buf) => { ocrReady ??= (connectorOptions.ocrExec ? { available: true } : await ocrTools.available()); if (!ocrReady.available) throw new Error(ocrReady.reason); return ocrTools.ocrPdf(buf, { lang: settings.get('ocrLanguages'), exec: connectorOptions.ocrExec }); };
  const sources = new SourceManager({ items, runner, bus, pdfToText: (buf) => pdfToText(buf), ocr, watch: detect, services: { github: gh, slack: slackSvc, 'slack-me': require('../connectors/slack-me'), discord: discordSvc, telegram: require('../connectors/telegram'), gmail: gmailSvc, outlook: require('../connectors/outlook'), imap: require('../connectors/imap'), notion: pollSvc.notion, 'notion-db': require('../connectors/notion-db'), linear: pollSvc.linear }, ctx: connectorCtx });
  const tick = () => new Promise((r) => setImmediate(r));

  // The search index over meetings and items (src/search/index.js): words always, meaning when an embedding model is set.
  const embedder = new LlmEmbedder({ getConfig: () => settings.get('llm'), getModel: () => settings.get('embeddingModel'), onRun: (r) => aiRuns.record(r) });   // in the egress ledger too
  const chunkIndex = new ChunkIndex({ db: conn, notes, items, embedder });
  account.chunkIndex = chunkIndex; account.dbFile = path.join(dataDir, DB_FILE);
  // mail older than a year is searched by words only: embedding a whole mailbox would take hours and most of it is never asked about
  const oldMail = (kind, id) => { if (kind !== 'item') return false; const it = items.item(id); return !!it && it.kind === 'email' && it.occurredAt < Date.now() - 365 * 86_400_000; };
  ai.index = chunkIndex;
  translator.terms = (id) => termsForNote({ notes, speakers, knowledge, settings, briefings, fixes: dictationFixes }, id);   // names and glossary terms are kept as written
  // Live search (src/search/live.js): one adapter per service; those that need a token are only asked when they are connected.
  const liveSearch = new LiveSearch({ db: conn, items, accessLog, ctx: Object.defineProperties({ items }, Object.getOwnPropertyDescriptors(connectorCtx)) });   // (keeps connectorCtx's lazy getters lazy)
  liveSearch.register(require('../search/adapters/gmail'));
  for (const name of ['github', 'slack', 'notion', 'linear']) liveSearch.register(require(`../search/adapters/${name}`));
  for (const kind of ['outlook', 'imap']) {
    const svc = require(`../connectors/${kind}`);
    liveSearch.register({ provider: kind, label: kind === 'outlook' ? 'Outlook' : 'E-mail', supports: (source, ctx) => { try { return !!svc.ready(ctx, source.config) && source.readLevel !== 'metadata'; } catch { return false; } },
      search: ({ source, query, limit, ctx }) => svc.searchLive({ ctx, source, query, limit }), open: ({ source, externalId, ctx }) => svc.openLive({ ctx, source, externalId }) });
  }
  ai.live = liveSearch; ai.items = items;
  // The live assistant sees the latest mail with the people on the call, one line each, if (and only if) this AI server may see that source
  assistant.mailContext = (noteId) => {
    const lines = [];
    for (const r of conn.prepare("SELECT DISTINCT entity_id FROM mentions WHERE note_id = ? AND role IN ('attendee', 'speaker')").all(noteId)) {
      const name = knowledge.entities.summary(r.entity_id)?.name || '';
      for (const it of knowledge.entities.itemsOf(r.entity_id, { limit: 2 })) {
        const full = items.item(it.id);
        if (full && access.may('ai.remote', 'item', full)) lines.push(`${name}: "${it.title}" (${new Date(it.at).toISOString().slice(0, 10)})${full.text ? ` ${full.text.replace(/\s+/g, ' ').slice(0, 220)}` : ''}`);
      }
    }
    return lines.length ? [{ title: 'Recent mail with the people on this call', kind: 'mail', text: lines.slice(0, 8).join('\n') }] : [];
  };
  // is this sender somebody the user knows? a person met in a meeting (or merged by address), or at the user's own domain
  ai.senderKnown = (email) => {
    const mail = String(email || '').toLowerCase();
    if (knowledge.entities.resolve({ email: mail, create: false })) return true;
    const mine = String(settings.get('google').email || '').toLowerCase().split('@')[1];
    return !!mine && mail.endsWith(`@${mine}`);
  };
  // Access was narrowed or revoked: the triggers queued what was read (search leaves queued items out at once) and it is forgotten from
  // the search index by a pass of its own, enqueued now rather than run for seconds inside this bus event.
  bus.subscribe((e) => { if (e.type !== 'items.purged') return; try { runner.enqueue('index.sync', {}, { key: 'purge', maxAttempts: 2 }); } catch { /* closing */ } });
  // Internet research for the brief (src/search/web.js): the public web, asked only from the brief's own button
  const webResearch = new WebResearch({ settings, llm: () => scheduler.client('chat'), accessLog });
  const briefs = new Briefs({ notes, entities: knowledge.entities, assertions, index: chunkIndex, access, items, live: liveSearch, web: webResearch });
  const projects = new Projects({ db: conn, notes, items, assertions });
  const projectSuggestions = new ProjectSuggestions({ db: conn, items, projects, notes, access });
  // Grouping and bringing ideas back: an idea taken from a source follows that source's grant (a source that is gone, may no longer be read, or
  // has the idea's channel / person / words on its never-read list shows nothing), and its text is only ever embedded by a server on THIS
  // computer (docs/adr/0015-idea-groups.md): any other server, or none, and words are compared instead.
  const ideaEmbed = async (texts) => (embedder.configured() && isThisComputer(embedder.target().baseUrl) ? embedder.embed(texts) : null);
  const ideas = new Ideas({ db: conn, projects, knowledge, bus, embed: ideaEmbed, access, items, perDay: () => settings.get('ideaResurfacePerDay'), tasks: () => tasks });
  dictation.ideas = ideas;   // the second dictation key saves what is said here (docs/adr/0018-idea-voice-capture.md)
  // One task list across sources (docs/adr/0003-task-list.md): a view, plus the tasks typed by hand and each task's own state. A promise
  // from a meeting leaves this computer (MCP, a remote AI) only if that meeting's source may, by both of those grants.
  const tasks = new Tasks({ db: conn, bus, adapters: [promiseAdapter({ assertions, notes, shared: (id) => access.may('ai.remote', 'note', id) && access.may('mcp', 'note', id) }), actionItemAdapter({ knowledge, notes, settings, shared: (id) => access.may('ai.remote', 'note', id) && access.may('mcp', 'note', id) }), obsidianAdapter({ items, access }), githubAdapter({ items, access })] });
  // Asks made to me in Slack and GitHub, offered as suggested tasks with the words they rest on (src/brain/asks.js,
  // docs/adr/0012-ask-suggestions.md). Only on items the grant lets this AI server read; accepting a suggestion is what makes a task.
  const myGithubLogin = () => (settings.get('myAccounts').accounts || []).map((a) => /^github:(.+)$/i.exec(String(a))?.[1]).find(Boolean) || '';
  const asks = new Asks({ db: conn, items, tasks, llm: scheduler.client('background'), access, llmConfig: () => settings.get('llm'), bus, myLogin: myGithubLogin,
    isMine: (m, kind) => (kind === 'github' ? knowledge.entities.isMyAccount(`github:${m.who}`) : !!settings.get('userName') && m.who.trim().toLowerCase() === String(settings.get('userName')).trim().toLowerCase()) });
  runner.register('source.asks', async ({ sourceId }, { signal }) => {
    if (!settings.get('autoAsks') || !ai.configured() || !autoSendAllowed()) return { skipped: 'off' };
    const src = items.source(sourceId);
    if (!src || !src.enabled || !['slack-me', 'github'].includes(src.kind)) return { skipped: 'not a source of asks' };
    let added = 0;
    const since = Date.now() - LOOKBACK_DAYS * 86_400_000;
    for (const r of conn.prepare('SELECT id FROM items WHERE source_id = ? AND deleted_at IS NULL AND occurred_at >= ? ORDER BY occurred_at DESC LIMIT 60').all(sourceId, since)) added += (await asks.scanItem(r.id, { signal })).added || 0;
    return { added };
  });
  // after a source was read, look at what is new in the ones that hold asks; a narrowed grant forgets what rested on the words it dropped
  bus.subscribe((e) => {
    if (e.type !== 'sources.changed') return;
    try { asks.prune(); } catch { /* closing */ }
    const src = e.data?.id && items.source(e.data.id);
    if (src?.enabled && ['slack-me', 'github'].includes(src.kind) && settings.get('autoAsks')) { try { runner.enqueue('source.asks', { sourceId: src.id }, { key: src.id, maxAttempts: 2 }); } catch { /* closing */ } }
  });
  // Ask AI reaches the whole workspace, not only meetings (src/llm/workspace.js)
  ai.workspace = { assertions, projects, items, entities: knowledge.entities, calendar, dictations: dictationHistory };
  const supersession = new Supersession({ db: conn, assertions });
  // small facts the app remembers about what it already did (a hash, never text): index_meta
  const indexMemo = { get: (k) => conn.prepare('SELECT value FROM index_meta WHERE key = ?').get(k)?.value ?? null, set: (k, v) => { conn.prepare('INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, String(v)); } };
  const actions = new Actions({ db: conn, bus, handlers: ALL_HANDLERS, access, onRun: ({ kind, args, ok, error, detail }) => accessLog.add({ sourceId: args?.sourceId || null, op: 'action.run', detail: `${kind} ${ok ? 'done' : `failed: ${String(error).slice(0, 100)}`}${ok && detail ? `: ${detail}` : ''}` }),
    deps: { settings, items, tasks, reminders, notes, assertions, projects, memo: indexMemo, shareable: (noteId) => access.may('export', 'note', noteId), rescan: (sourceId) => sources.enqueueSync(sourceId), get googleAccounts() { return googleAccounts; }, fetchImpl: connectorOptions.fetchImpl, bases: connectorOptions.bases || {}, get integrations() { return integrations; } } });
  actions.recoverInterrupted();   // nothing runs yet: what is still 'running' was cut off by a quit or a crash
  // Work handed to Grok (docs/adr/0033-grok-agent.md). A run cut off by a quit is marked failed before the job queue starts again, so the
  // text is never sent a second time without a new click. Its suggestions come back as proposals (origin "grok"), like those of an MCP client.
  const agentRuns = new AgentRuns(conn, { bus });
  agentRuns.recoverInterrupted();
  const grok = new GrokService({ settings, runs: agentRuns, runner, tasks, knowledge, notes, access, accessLog, actions, fetchImpl: connectorOptions.grok?.fetchImpl, url: connectorOptions.grok?.url });
  const timeline = new Timeline({ db: conn, notes, entities: knowledge.entities, items, projects, index: chunkIndex, allow: () => true, access });
  const rules = new Rules({ db: conn, assertions, actions, reminders, notes, bus });
  rules.attach();
  // mail rules look at what a sync just brought (cheap: only threads changed since the last look)
  bus.subscribe((e) => { if (e.type === 'sources.changed') { try { rules.runMail(); } catch { /* a rule never breaks a sync */ } } });
  const accessCenter = new AccessCenter({ db: conn, items, accounts: googleAccounts, settings, accessLog, aiRuns, account, outlook: () => require('../connectors/outlook').authFor(connectorCtx), listBackups: () => listBackups(settings.get('backupDir')), bus });
  const inbox = new Inbox({ notes, assertions, entities: knowledge.entities, reminders, items, db: conn, actions, supersession, projects, projectSuggestions, access: accessCenter, asks, tasks });
  const projectPages = new ProjectPages({ db: conn, projects, tasks, items, notes, assertions, settings, access, ideas });
  briefs.projectPages = projectPages;
  // Proposals an MCP client left for the app (src/mcp/queue.js): checked again here and shown in the Inbox, never run by themselves
  const mcpProposals = new McpProposals({ dir: McpProposals.dirIn(dataDir), settings, actions, projects, assertions, notes, items, access, accessLog });
  mcpProposals.start();
  const days = new Days({ notes, assertions, inbox, reminders, projects, items, settings, access, ideas });
  const todaysEvents = async () => { const d = new Date(); d.setHours(0, 0, 0, 0); return (await calendar.events({ from: d.getTime(), to: d.getTime() + 86_400_000 })).events || []; };
  const digest = new Digest({ days, settings, actions, bus, calendarEvents: todaysEvents, access });
  const reviews = new Reviews({ db: conn, notes, assertions, entities: knowledge.entities, items, inbox });
  runner.register('index.sync', async () => {
    let total = 0;
    for (;;) { const r = chunkIndex.syncBatch(40); total += r.done; if (!r.done || !r.left) break; await tick(); }
    let embedded = 0;
    for (let i = 0, after = 0; i < 500; i++) { const r = await chunkIndex.embedPending({ batch: 16, after, mayEmbed: (k, id) => access.may('ai.remote', k, id) && !oldMail(k, id) }); embedded += r.embedded; if (r.next == null || r.left < 0) break; after = r.next; await tick(); }
    return { indexed: total, embedded };
  }, { lane: 'sources' });
  // Housekeeping, once a day while the app runs: old finished jobs and AI-call records go, people who may be the same are looked for, the
  // database statistics are refreshed. Nothing here changes what you see except by removing what is long finished.
  runner.register('maintenance', async () => {
    liveSearch.purge();
    const out = { jobs: jobs.prune(), aiRuns: aiRuns.prune(), accessLog: accessLog.prune(), actionsExpired: actions.expire(), pruned: 0 };
    knowledge.entities.proposeMerges();
    try { conn.exec('PRAGMA optimize'); } catch { /* busy: next time */ }
    return out;
  }, { lane: 'sources' });
  const maintenanceTimer = detect ? setInterval(() => runner.enqueue('maintenance', {}, { key: 'daily', maxAttempts: 1 }), 86400000) : null;
  maintenanceTimer?.unref();
  const wantIndex = () => { try { runner.enqueue('index.sync', {}, { key: 'all', runAfter: 1500, maxAttempts: 2 }); } catch { /* closing */ } };
  bus.subscribe((e) => {
    if (['sources.changed', 'note.insights', 'note.updated', 'speakers.updated', 'recording.stopped', 'transcript.removed', 'import.done'].includes(e.type)) wantIndex();
    if (e.type === 'settings' && (e.data.keys.includes('embeddingModel') || e.data.keys.includes('llm'))) wantIndex();
  });
  // Mail and messages linked to the people in them (item_mentions); picks up what changed since the last run
  runner.register('people.items', async () => {
    const key = 'mentions:after';
    let cur = conn.prepare('SELECT value FROM index_meta WHERE key = ?').get(key)?.value || '0', n = 0;
    for (;;) {
      const next = knowledge.entities.backfillItems(cur, 200);
      if (next == null) break;
      cur = next; n++;
      conn.prepare('INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, String(cur));
      await tick();
    }
    return { batches: n };
  }, { lane: 'sources' });
  const wantMentions = () => { try { runner.enqueue('people.items', {}, { key: 'all', runAfter: 2000, maxAttempts: 2 }); } catch { /* closing */ } };
  bus.subscribe((e) => {
    if (['sources.changed', 'people.changed', 'import.done', 'speakers.updated'].includes(e.type)) wantMentions();
    if (e.type === 'people.changed') { try { conn.prepare("DELETE FROM index_meta WHERE key = 'mentions:after'").run(); } catch { /* closing */ } }   // a person was merged or forgotten: look at every item again
  });
  runner.register('items.backfill', async () => { let n = 0, c; while ((c = items.backfillNotes(200))) { n += c; await tick(); } return { notes: n }; }, { lane: 'sources' });
  runner.register('entities.backfill', async ({ after = 0 }) => { let cur = after; for (;;) { const next = knowledge.entities.backfillBatch(cur, 100); if (next == null) break; cur = next; await tick(); } return {}; }, { lane: 'sources' });
  bus.subscribe((e) => {
    if (e.type !== 'note.created' && e.type !== 'note.updated') return;
    try { items.syncNote(e.data.id); } catch { /* the meeting is gone already */ }
  });

  // Topics/glossary/action items for a note; never throws (it is background work).
  async function analyze(id, { local = false } = {}) {
    if (!settings.get('autoInsights') && !local) return null;
    try { return await ai.insights(id, { local }); } catch (err) { bus.publish('note.insights-failed', { id, message: err.message }); return null; }
  }

  const { MyAccounts } = require('../connectors/identities');
  const myAccounts = new MyAccounts({ settings, entities: knowledge.entities, ctx: connectorCtx });
  // What the platform can do (tools found, PipeWire, paste helpers). On Linux that is a few spawned shells, and /api/state asks for it at
  // every start, every refresh and every model event, so the answer is kept for a minute. The Setup check always looks again (the person
  // has just installed something) and what it finds replaces the kept answer.
  const CAPABILITIES_KEEP_MS = 60_000;
  let capsKept = null, capsAt = 0;
  const capabilities = (fresh = false) => {
    if (fresh || !capsKept || Date.now() - capsAt > CAPABILITIES_KEEP_MS) {
      capsAt = Date.now();
      const asked = Promise.resolve().then(() => plat.capabilities());
      asked.catch(() => { if (capsKept === asked) capsKept = null; });
      capsKept = asked;
    }
    return capsKept;
  };
  const self = {};
  const importer = new Importer(self);
  const integrations = new Integrations({ app: self });

  // Enhanced notes → push to the tools set to receive them automatically.
  bus.subscribe((e) => { if (e.type === 'note.insights' && e.data.mode === 'llm') integrations.autoExport(e.data.id).catch(() => {}); });
  bus.subscribe((e) => { if (e.type === 'ideas.changed') integrations.autoExportIdea(e.data.id).catch(() => {}); });   // your own ideas, when you switched that on (docs/adr/0016-ideas-to-obsidian.md)
  // A project that switched on "propose posting its meetings to Slack": after a meeting is enhanced, PROPOSE the post to the channel the project
  // is bound to (once per meeting and channel). It still waits for approval in the Inbox, and the source's grant and the meeting's privacy still apply.
  {
    bus.subscribe((e) => {
      if (e.type !== 'note.insights' || e.data.mode !== 'llm') return;
      try {
        for (const p of projects.rows()) {
          if (indexMemo.get(`slack-auto:${p.id}`) !== '1' || !projects.noteIds(p.id)?.has(e.data.id)) continue;
          for (const b of projects.bindings(p.id).filter((x) => x.kind === 'slack')) {
            const key = `slack-proposed:${e.data.id}:${b.selector}`;
            if (indexMemo.get(key)) continue;
            try { actions.propose('slack.postMeeting', { noteId: e.data.id, sourceId: b.sourceId, channel: b.selector }); indexMemo.set(key, '1'); } catch { /* not allowed, private, or nothing to say yet: no proposal */ }
          }
        }
      } catch { /* a proposal never breaks enhancing */ }
    });
  }

  // The speech engine gives its memory back when it has been idle (src/asr/engine.js): load it as soon as a call is detected or a calendar
  // meeting is about to begin, so that the recording starts without waiting for the model.
  bus.subscribe((e) => { if (e.type === 'meeting.detected' || e.type === 'meeting.starting') recording.prepare().catch(() => {}); });

  // Calendar meetings marked "capture" (or all of them) start recording by themselves when they begin.
  bus.subscribe(async (e) => {
    if (e.type !== 'meeting.starting') return;
    const mode = settings.get('captureCalendar');
    const ev = e.data.event;
    if (mode === 'off' || recording.status().active) return;
    if (mode === 'selected' && !knowledge.eventPrefs()[ev.id]) return;
    try {
      const n = notes.create({ title: ev.summary || '', eventUid: ev.uid, eventStart: ev.start, attendees: (ev.attendees || []).map((a) => ({ name: a.name, email: a.email })), source: 'recorded', templateId: settings.get('defaultTemplate') });
      const link = ev.url || require('../meetings/ics').meetingUrl(ev.location, ev.description);
      if (link) knowledge.addLink(n.id, { kind: 'calendar', url: link, title: 'Meeting link' });
      await recording.start(n.id);
      bus.publish('meeting.autostarted', { noteId: n.id, platform: null, event: ev });
    } catch (err) { bus.publish('meeting.autostart-failed', { message: err.message }); }
  });

  // Keep the bot logged in while it is switched on, so that joining a call at the start of a recording is quick; sign it
  // out when it is switched off or the token changes. Real Discord only: skipped when a test supplies stand-in libraries.
  const warmDiscord = () => {
    const c = settings.get('discord');
    if (c.enabled && c.token) discord.login().catch((e) => bus.publish('discord.error', { message: e.message }));
    else if (discord.client && !recording.status().active) discord.logout().catch(() => {});
  };
  const lock = new AppLock({ db: conn, bus, busy: () => recording.status().active });
  const ready = settings.init();
  // Work that reads secrets (the extension's pairing token, the Discord token) starts once they are opened.
  // Meetings older than the retention limit (set by an organisation's policy) are deleted at start and then every day
  const sweep = () => { try { account.applyRetention({ days: settings.get('retentionDays') }); } catch (e) { bus.publish('account.error', { message: `retention: ${e.message}` }); } };
  ready.then(sweep).catch(() => {});
  ready.then(() => {   // after the secrets are open: the steps may call the AI server
    runner.start();
    runner.enqueue('items.backfill', {}, { key: 'once', maxAttempts: 2 });       // meetings made before items existed
    runner.enqueue('entities.backfill', {}, { key: 'once', maxAttempts: 2 });    // people from speakers, attendees and voice prints
    sources.start();
    wantIndex();
    reminders.start();
    if (detect) digest.start();
    runner.enqueue('maintenance', {}, { key: 'daily', runAfter: 60_000, maxAttempts: 1 });
  }).catch(() => {});
  // Search by meaning is opt-in: the index is only built, and the extension only loaded, when it is on
  const wantSemantic = () => settings.get('semanticSearch') && !semantic.available && semantic.init().catch(() => {});
  ready.then(wantSemantic).catch(() => {});
  bus.subscribe((e) => {
    if (e.type === 'settings' && e.data.keys.includes('semanticSearch')) void wantSemantic(); // its init() already ends in .catch
    if (e.type === 'note.insights' && semantic.available && settings.get('semanticSearch')) semantic.indexNote(e.data.id).catch(() => {});
  });
  const retentionTimer = detect ? setInterval(sweep, 86400000) : null;
  // a copy of the database every day, once a folder is chosen (and a first one when the app starts, if the last is older than a day)
  const backupNow = () => backupTo(conn, settings.get('backupDir'));
  const backupIfDue = async () => { const dir = settings.get('backupDir'); if (!dir) return; try { const last = listBackups(dir)[0]; if (!last || Date.now() - last.at > 86400000) { await backupNow(); bus.publish('backup.done', {}); } } catch (e) { bus.publish('backup.failed', { message: e.message }); } };
  const backupTimer = detect ? setInterval(backupIfDue, 3600000) : null;
  backupTimer?.unref();
  if (detect) ready.then(() => setTimeout(backupIfDue, 20000).unref()).catch(() => {});
  retentionTimer?.unref();
  // the RPC connection restarts only when the application or the switch changes: saving a token is a settings change too
  const rpcKey = () => { const c = settings.get('discordRpc'); return `${c.enabled}|${c.clientId}|${c.clientSecret}`; };
  let rpcSeen = '';
  const syncRpc = () => { if (rpcKey() === rpcSeen) return; rpcSeen = rpcKey(); discordRpc.start(); };
  if (detect) ready.then(() => { detector.start(); refreshLlmAdvice().catch(() => {}); warmDiscord(); meet.sync(); meet.watch(bus); discordRpcSource.start(); syncRpc(); }).catch(() => {});
  bus.subscribe((e) => { if (detect && e.type === 'settings' && e.data.keys.includes('discordRpc')) syncRpc(); });
  bus.subscribe((e) => { if (detect && e.type === 'settings' && e.data.keys.includes('meet')) meet.sync(); });
  bus.subscribe((e) => { if (detect && e.type === 'settings' && e.data.keys.includes('discord')) warmDiscord(); });

  const app = Object.assign(self, {
    version, dataDir, importer, integrations, google, googleAccounts, bus, db: conn, jobs, runner, backupNow, listBackups: () => listBackups(settings.get('backupDir')), items, sources, aiRuns, accessLog, accessCenter, indexMemo, liveSearch, timeline, chunkIndex, access, mayShare: (kind, id) => access.may('ai.remote', kind, id), assertions, tasks, asks, reminders, mcpProposals, agentRuns, grok, briefs, webResearch, days, digest, inbox, actions, reviews, supersession, projects, projectSuggestions, projectPages, ideas, rules, lock, myAccounts, entities: knowledge.entities, notes, speakers, evidence, semantic, settings, templates, models, textModels, textRuntime, engine, platform: plat, llm, scheduler, ai, translator, briefings, assistant, recording, calendar, detector, dictation, dictationHistory, dictationFixes, account,
    knowledge, analyze, openExternal, renderPdf, discord, discordRpc, discordRpcSource, meet, benchmark, speechAdvice: advice, llmAdvice: refreshLlmAdvice,
    ready,                       // resolves when the secrets are opened: await it before anything reads an API key
    settled: Promise.resolve(),  // after close(): resolves once the last sealed write is on disk
    meeting: (id, opts) => toMeeting({ notes, knowledge, speakers, settings, translator }, id, opts),
    // What this computer still needs before recording works as it should (src/platform/setup.js); `permissions` comes from the host app
    async setup() {
      const builtinSetupInfo = () => { const m = textModels.catalog.find((x) => x.recommended) || textModels.catalog[0]; return { supported: textModels.supported(), installed: textModels.installedIds().length > 0, id: m?.id, sizeMB: m ? m.sizeMB + (textModels.runtimeInstalled() ? 0 : textModels.runtimeEntry?.sizeMB || 0) : 0 }; };
      const probeLlm = async () => {
        const cfg = settings.get('llm');
        const out = { baseUrl: cfg.baseUrl, model: cfg.model, provider: cfg.provider, reachable: false, models: [] };
        if (!cfg.baseUrl) return out;
        if (isBuiltin(cfg)) { out.models = textModels.installedIds(); out.reachable = out.models.length > 0; return out; }   // checking must not start the program
        let timer;
        try {
          out.models = await Promise.race([llm.listModels(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), 2500); })]);
          out.reachable = true;
        } catch { /* nothing answers there */ } finally { clearTimeout(timer); }
        return out;
      };
      const [caps, perms] = await Promise.all([capabilities(true), Promise.resolve().then(() => permissions()).catch(() => ({}))]);
      return buildSetup({
        platform: plat.id, caps, perms, has: (cmd) => which(cmd, process.platform), osRelease: os.release(),
        models: { speech: !!models.resolve(settings.get('asrModel')), vad: models.vadInstalled(), speaker: models.speakerInstalled() && models.segmentationInstalled() },
        llm: { ...(await probeLlm()), builtin: builtinSetupInfo() },
      });
    },
    async state() {
      const caps = await capabilities();
      const model = models.resolve(settings.get('asrModel'));
      return {
        version, platform: plat.id, capture: plat.capture, capabilities: caps,
        recording: recording.status(), dictation: dictation.status(),
        model: model ? { id: model.id } : null,
        speechAdvice: advice(),
        modelAdvice: recommend({ language: settings.get('asrLanguage') === 'auto' ? settings.get('language') : settings.get('asrLanguage') }),
        vadInstalled: models.vadInstalled(), speakerPipelineAvailable: recording.ownedAvailable(), speakerModel: models.speakerInstalled() && models.segmentationInstalled(),
        speakerModelMB: (models.speakerUpToDate() ? 0 : models.speaker.sizeMB) + (models.segmentationInstalled() ? 0 : models.segmentation.sizeMB),
        speakerModelUpgrade: models.speakerInstalled() && !models.speakerUpToDate(),   // only the voice model before the current one is installed
        llmConfigured: !!settings.get('llm').baseUrl,
        stats: { ...notes.stats(), ...knowledge.stats(), documents: items.count(), inbox: inbox.counts().total, dictations: dictationHistory.count() },
        sources: notes.sourceCounts(),
        detector: typeof detector.status === 'function' ? detector.status() : null,
        pdf: !!renderPdf,
        secrets: settings.secretStatus(),
        policy: { managed: settings.publicView().managed, problems: policy.problems, file: policy.file },
      };
    },
    close() {
      self.pendingGoogleAuth?.cancel?.();
      lock.close();   // the MCP server sees the app as locked while it is closed
      sources.stop();
      reminders.stop();
      mcpProposals.stop();
      digest.stop();
      clearInterval(backupTimer);
      clearInterval(maintenanceTimer);
      runner.stop().catch(() => {});   // takes no new job; one cut short by the closing database runs again at the next start
      detector.stop();
      assistant.close();
      clearInterval(retentionTimer);
      meet.close().catch(() => {});
      discord.logout().catch(() => {});
      discordRpc.stop(); discordRpcSource.stop();
      engine.stop();
      textRuntime.stop();
      const closeDb = () => { try { conn.close(); } catch { /* already closed */ } };
      self.settled = settings.box ? settings.flush().then(closeDb) : (closeDb(), Promise.resolve());   // a sealed write may still be queued
    },
  });
  app.transcripts = new TranscriptService({ app });   // the platforms' own transcripts (src/transcripts)
  app.platformTranscripts = new PlatformTranscripts({ app });   // the offer to fetch them after a recording, as a retrying job
  app.platformTranscripts.attach(bus);
  runner.register('transcript.fetch', (payload, ctx) => app.platformTranscripts.run(payload, ctx), { lane: 'network' });   // waiting for a platform never holds up the local jobs
  return app;
}

module.exports = { createApp };
