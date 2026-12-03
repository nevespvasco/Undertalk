'use strict';
// Sending work to Grok (docs/adr/0033-grok-agent.md). The person picks a task, an action item or types a request; the sheet shows the exact
// text (describe → preview); a click starts a run (start): a row in agent_runs and a background job that talks to xAI (execute).
// What may leave: judged as for ANY remote AI server (toRemote), never against the chat model in Settings: a local chat model must not make xAI
// look local. The click on the text shown is the "ask" of a source set to ask each time. It is checked again when the job runs, and the text
// must still be the text that was shown. Nothing here sends by itself.
const { XaiResponses, XaiError } = require('./xai-responses');
const { runGrok } = require('./grok');
const { Redactor } = require('../access/redact');

const DEFAULT_REQUEST = 'Help me get this done: find what I need, and suggest follow-ups only if they are clearly useful.';
const MAX_INSTRUCTION = 2000;
const MAX_SUMMARY = 4000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const err = (message, status = 400, code) => Object.assign(new Error(message), { status, code });
const localOnly = (what) => err(`${what} comes from a source you keep on this computer, so it is not sent to Grok. Change what that source allows in Access, or write the request yourself.`, 409, 'local-only');
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));

class GrokService {
  constructor({ settings, runs, runner, tasks, knowledge, notes, access, accessLog, actions, fetchImpl = globalThis.fetch, url }) {
    Object.assign(this, { settings, runs, runner, tasks, knowledge, notes, access, accessLog, actions, fetchImpl, url });
    this.aborts = new Map();   // run id -> AbortController, for a run that is working now
    // its own lane: a run waits for xAI, not behind the live assistant. Never retried: each attempt would send the text and spend again.
    runner.register('grok.run', (payload, ctx) => this.execute(payload, ctx), { lane: 'remote', deadlineMs: 10 * 60_000 });
  }

  // The key of this feature, or the AI key when the AI provider is xAI and no separate one was given
  config() {
    const g = this.settings.get('grok'), llm = this.settings.get('llm');
    const own = g.apiKey, shared = !own && llm.provider === 'xai' ? llm.apiKey : '';
    return { ...g, apiKey: own || shared || '', keyFrom: own ? 'own' : shared ? 'llm' : '' };
  }

  status() {
    const c = this.config();
    return { enabled: c.enabled, configured: c.enabled && !!c.apiKey, keyFrom: c.keyFrom, model: c.model, webSearch: c.webSearch, xSearch: c.xSearch, maxTurns: c.maxTurns };
  }

  mayNote(noteId) { return this.access.may('ai.remote', 'note', noteId, { toRemote: true, confirmed: true }); }

  // → { kind, ref, label, sent, subject } or an error saying why not. `sent` is exactly the text that would go to xAI (before placeholders).
  describe({ subject = {}, instruction = '', includeMeeting = false } = {}) {
    const kind = subject.kind, ref = String(subject.ref ?? '');
    const ask = String(instruction || '').trim().slice(0, MAX_INSTRUCTION);
    const lines = [];
    let label = '', agentSubject = { kind: 'text' };
    let meeting = false;   // there is a meeting summary that could be added (and may be)
    const summaryOf = (noteId) => {
      const n = this.mayNote(noteId) ? this.notes.get(noteId) : null;
      if (!n?.summary) return;
      meeting = true;
      if (includeMeeting) lines.push('', 'Meeting summary:', clip(n.summary, MAX_SUMMARY));
    };
    if (kind === 'text') {
      if (!ask) throw err('Write what you want Grok to do.');
      label = clip(ask, 60);
    } else if (kind === 'task') {
      const t = this.tasks.need(ref);
      // a task I typed is my own words; one made from a meeting follows that meeting's source; any other follows its own source (already judged as remote)
      const ok = t.source === 'manual' ? true : t.noteId ? this.mayNote(t.noteId) : t.shareable === true;
      if (!ok) throw localOnly('This task');
      lines.push(`Task: ${t.title}`);
      if (t.dueAt) lines.push(`Due: ${day(t.dueAt)}`);
      if (t.noteId && t.meta?.meeting) lines.push(`From the meeting: ${t.meta.meeting}`);
      if (t.noteId) summaryOf(t.noteId);
      label = clip(t.title, 60);
      agentSubject = { kind: 'task', key: t.key, title: clip(t.title, 80) };
    } else if (kind === 'action') {
      const a = this.knowledge.getAction(ref);
      if (!a) throw err('action item not found', 404);
      if (!this.mayNote(a.noteId)) throw localOnly('This action item\'s meeting');
      lines.push(`Action item: ${a.text}`);
      if (a.owner) lines.push(`Owner: ${a.owner}`);
      if (a.due) lines.push(`Due: ${a.due}`);
      if (a.noteTitle) lines.push(`From the meeting: ${a.noteTitle}`);
      summaryOf(a.noteId);
      label = clip(a.text, 60);
      agentSubject = { kind: 'action', title: clip(a.text, 80) };
    } else {
      throw err('subject.kind must be task, action or text');
    }
    // the request comes last: the system prompt tells Grok that only this line is an instruction
    lines.push('', `Request: ${kind === 'text' ? ask : ask || DEFAULT_REQUEST}`);
    return { kind, ref: kind === 'text' ? '' : ref, label, sent: lines.join('\n').replace(/^\n+/, ''), subject: agentSubject, ask, meeting };
  }

  preview(body) { const d = this.describe(body); return { kind: d.kind, label: d.label, sent: d.sent, meeting: d.meeting }; }

  // The person clicked "Send" on the text they saw. Returns the run (queued); the work happens in the background.
  start(body) {
    const c = this.config();
    if (!c.enabled) throw err('Grok is off. Switch it on in Integrations.', 412, 'disabled');
    if (!c.apiKey) throw err('Connect Grok first: add an xAI API key in Integrations.', 412, 'not-configured');
    const d = this.describe(body);
    const run = this.runs.create({ agent: 'grok', subjectKind: d.kind, subjectRef: d.ref, instruction: d.ask, sent: d.sent });
    this.runner.enqueue('grok.run', { runId: run.id, includeMeeting: !!body.includeMeeting }, { key: run.id, maxAttempts: 1 });
    return run;
  }

  cancel(id) {
    const run = this.runs.get(id);
    if (!run) throw err('run not found', 404);
    if (['done', 'failed', 'cancelled'].includes(run.status)) return run;
    const out = this.runs.update(id, { status: 'cancelled' });   // a waiting run is skipped by its job; a working one is stopped below
    this.aborts.get(id)?.abort();
    return out;
  }

  // One small request, to check the key and the model
  async test() {
    const c = this.config();
    if (!c.apiKey) throw err('Connect Grok first: add an xAI API key in Integrations.', 412, 'not-configured');
    const client = new XaiResponses({ apiKey: c.apiKey, fetchImpl: this.fetchImpl, ...(this.url ? { url: this.url } : {}) });
    try { await client.respond({ model: c.model, input: [{ role: 'user', content: 'Reply with the word ok.' }] }); } catch (e) { throw err(e.message, e.status || 502, e.code); }
    return { ok: true, model: c.model };
  }

  // The background job. Only a run still waiting is worked on: one that was cut off by a quit or a crash is never sent again by itself.
  async execute({ runId, includeMeeting = false }, { signal } = {}) {
    const run = this.runs.get(runId);
    if (!run) return { skipped: 'gone' };
    if (run.status !== 'queued') return { skipped: run.status };
    const ctl = new AbortController();
    this.aborts.set(runId, ctl);
    const sig = signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal;
    this.runs.update(runId, { status: 'running' });
    try {
      const c = this.config();
      if (!c.enabled || !c.apiKey) throw err('Grok was switched off before this run started.', 412, 'disabled');
      // checked again at the moment of sending: the source may have been narrowed, and the words may have changed since they were shown
      const d = this.describe({ subject: { kind: run.subjectKind, ref: run.subjectRef }, instruction: run.instruction, includeMeeting });
      if (d.sent !== run.sent) throw err('This changed since you looked at it, so nothing was sent. Send it again.', 409, 'changed');
      const redactor = this.settings.get('redactRemote') ? new Redactor() : null;
      this.accessLog?.add({ op: 'ai.remote', detail: `grok: ${run.subjectKind} run ${runId}` });   // where and what kind, never the words
      const client = new XaiResponses({ apiKey: c.apiKey, fetchImpl: this.fetchImpl, ...(this.url ? { url: this.url } : {}) });
      const r = await runGrok({ client, model: c.model, webSearch: c.webSearch, xSearch: c.xSearch, maxTurns: c.maxTurns, sent: run.sent, subject: d.subject, actions: this.actions, redactor, signal: sig });
      if (this.runs.get(runId)?.status === 'cancelled') return { cancelled: true };
      this.runs.update(runId, { status: 'done', answer: r.answer, citations: r.citations, proposalIds: r.proposalIds, costTicks: r.costTicks, responseId: r.responseId || '', error: r.truncated ? 'Stopped after the most rounds allowed in Settings; the answer may be incomplete.' : '' });
    } catch (e) {
      if (this.runs.get(runId)?.status === 'cancelled') return { cancelled: true };
      const timedOut = e.name === 'AbortError' || e.name === 'TimeoutError';
      this.runs.update(runId, { status: 'failed', error: timedOut ? 'Grok took too long, so the run was stopped.' : String(e.message || e) });
    } finally {
      this.aborts.delete(runId);
    }
    return { run: runId };   // a failure is on the run, not thrown: the queue would try again and send the text a second time
  }
}

module.exports = { GrokService, DEFAULT_REQUEST, XaiError };
