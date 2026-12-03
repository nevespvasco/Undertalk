'use strict';
// The store over agent_runs (migration v45, docs/adr/0033-grok-agent.md): one row per run an agent made for the person.
// It keeps what was sent and what came back, and tells the app when a row changes (`agent.changed`, so the open page redraws).
const crypto = require('node:crypto');

const SUBJECTS = ['task', 'action', 'text'];
const STATUSES = ['queued', 'running', 'done', 'failed', 'cancelled'];
const FINISHED = new Set(['done', 'failed', 'cancelled']);
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const json = (s, fallback) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : fallback; } catch { return fallback; } };

const shape = (r) => r && ({
  id: r.id, agent: r.agent, subjectKind: r.subject_kind, subjectRef: r.subject_ref, instruction: r.instruction, sent: r.sent,
  status: r.status, answer: r.answer, citations: json(r.citations, []), proposalIds: json(r.proposal_ids, []), responseId: r.response_id,
  costTicks: r.cost_ticks, error: r.error, createdAt: r.created_at, finishedAt: r.finished_at,
});

class AgentRuns {
  constructor(db, { bus = null, now = () => Date.now() } = {}) { Object.assign(this, { db, bus, now }); }

  create({ agent, subjectKind, subjectRef = '', instruction = '', sent = '' }) {
    if (!agent) throw err('agent is required');
    if (!SUBJECTS.includes(subjectKind)) throw err('subjectKind must be task, action or text');
    const id = crypto.randomBytes(8).toString('hex');
    this.db.prepare('INSERT INTO agent_runs (id, agent, subject_kind, subject_ref, instruction, sent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, String(agent), subjectKind, String(subjectRef || ''), String(instruction || '').slice(0, 2000), String(sent || ''), this.now());
    return this.changed(id);
  }

  get(id) { return shape(this.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(String(id))) || null; }

  // newest first; subjectKind / subjectRef narrow it to one task, one action item or the free-text runs
  list({ subjectKind = null, subjectRef = null, limit = 50 } = {}) {
    const where = [], args = [];
    if (subjectKind) { where.push('subject_kind = ?'); args.push(subjectKind); }
    if (subjectRef != null) { where.push('subject_ref = ?'); args.push(String(subjectRef)); }
    const rows = this.db.prepare(`SELECT * FROM agent_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(...args, Math.max(1, Math.min(200, Number(limit) || 50)));
    return rows.map(shape);
  }

  update(id, patch = {}) {
    const run = this.get(id);
    if (!run) throw err('run not found', 404);
    if (patch.status !== undefined && !STATUSES.includes(patch.status)) throw err(`unknown status: ${patch.status}`);
    const next = { ...run, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
    const finishedAt = FINISHED.has(next.status) ? (run.finishedAt ?? this.now()) : null;
    this.db.prepare(`UPDATE agent_runs SET status = ?, answer = ?, citations = ?, proposal_ids = ?, response_id = ?, cost_ticks = ?, error = ?, finished_at = ? WHERE id = ?`)
      .run(next.status, String(next.answer || ''), JSON.stringify(next.citations || []), JSON.stringify(next.proposalIds || []), String(next.responseId || ''), Number(next.costTicks) || 0, String(next.error || '').slice(0, 500), finishedAt, run.id);
    return this.changed(run.id);
  }

  // The app stopped while a run was working (the answer is lost, the service may still have charged for it): say so, do not leave it "running"
  recoverInterrupted() {
    const rows = this.db.prepare("SELECT id FROM agent_runs WHERE status IN ('queued', 'running')").all();
    for (const { id } of rows) this.update(id, { status: 'failed', error: 'Undertalk was stopped before this run finished.' });
    return rows.length;
  }

  changed(id) { const run = this.get(id); this.bus?.publish('agent.changed', { id, status: run?.status }); return run; }
}

module.exports = { AgentRuns, SUBJECTS, STATUSES };
