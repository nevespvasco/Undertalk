'use strict';
// Actions that reach outside this computer (docs/adr/0001-brain-data-model.md). Nothing here ever runs by itself: an action is PROPOSED with
// its exact arguments, shown in the Inbox as plain words, and only an explicit approval runs it, with exactly those arguments. A prompt
// injected into an e-mail or a transcript can at most make a proposal that a person reads and rejects; there is no tool that skips this.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { postWebhook } = require('../integrations/webhook');
const { upsertBlock } = require('./digest');
const { audit, needsSecondYes, argsHash } = require('../access/guards');

const newId = () => `ac_${crypto.randomBytes(6).toString('hex')}`;
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

const row = (r) => r && ({ id: r.id, kind: r.kind, title: r.title, args: parse(r.args, {}), state: r.state, origin: r.origin, assertionId: r.assertion_id, result: parse(r.result, null), error: r.error, createdAt: r.created_at, decidedAt: r.decided_at, expiresAt: r.expires_at ?? null, flags: parse(r.flags, []), provenance: parse(r.provenance, []), needsSecondYes: needsSecondYes(parse(r.flags, [])) });
const EXPIRE_MS = 7 * 86_400_000;   // a proposal nobody decided on in a week is no longer what anyone meant: it expires

class Actions {
  // handlers: { kind: { label, build(input, deps) -> { title, args }, run(args, deps) -> result } }
  // access.mayAct(kind, args) -> false when the source's grant no longer allows this action (src/access/index.js); checked when proposing
  // AND again when running, so narrowing a grant stops a proposal that is still waiting.
  // onRun({ kind, args, ok, error, result, detail }): told after every run (the access log). detail is the handler's own words for it
  // (h.logDetail(args, result)): where and what kind of change, never the content.
  constructor({ db, bus = null, handlers = {}, deps = {}, now = () => Date.now(), access, expireMs = EXPIRE_MS, onRun = null }) {
    if (!access) throw new Error('Actions needs access (src/access)');
    Object.assign(this, { db, bus, handlers, deps, now, access, expireMs, onRun });
  }

  get(id) { return row(this.db.prepare('SELECT * FROM actions WHERE id = ?').get(id)); }
  pending() { this.expire(); return this.db.prepare("SELECT * FROM actions WHERE state = 'pending' ORDER BY created_at").all().map(row); }

  // Proposals past their time are marked expired (never run). Returns how many.
  expire() {
    const n = this.db.prepare("UPDATE actions SET state = 'expired', decided_at = ? WHERE state = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?").run(this.now(), this.now()).changes;
    if (n) this.bus?.publish('actions.changed', {});
    return n;
  }
  recent(limit = 20) { return this.db.prepare("SELECT * FROM actions WHERE state <> 'pending' ORDER BY decided_at DESC LIMIT ?").all(limit).map(row); }
  kinds() { return Object.entries(this.handlers).filter(([, h]) => !h.local).map(([kind, h]) => ({ kind, label: h.label, ready: h.ready ? !!h.ready(this.deps) : true })); }

  // Make a proposal. It changes nothing anywhere.
  // provenance: the source ids the proposal's text was made from. A handler's build() may return { outbound: { recipients, urls, text }, context:
  // { people, text, sourceId } }: what the guards (src/access/guards.js) compare it with.
  propose(kind, input = {}, { origin = 'user', assertionId = null, provenance = [] } = {}) {
    const h = this.handlers[kind];
    if (!h) throw err(`unknown action "${kind}"`);
    if (h.ready && !h.ready(this.deps)) throw err(`${h.label} is not connected yet.`, 412);
    const built = h.build(input, this.deps);
    const { title, args } = built;
    if (!this.access.mayAct(kind, args)) throw err(`What ${h.label} may do does not include this. Change it in Access first.`, 403);
    const flags = built.outbound ? audit({ outbound: built.outbound, context: { ...(built.context || {}), typed: Array.isArray(input.typedRecipients) ? input.typedRecipients : [], provenance, sourceId: args.sourceId } }) : [];
    const id = newId();
    this.db.prepare('INSERT INTO actions (id, kind, title, args, origin, assertion_id, created_at, expires_at, flags, provenance, args_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, kind, String(title).slice(0, 200), JSON.stringify(args), origin, assertionId, this.now(), this.expireMs ? this.now() + this.expireMs : null, JSON.stringify(flags), JSON.stringify(provenance), argsHash(args));
    this.bus?.publish('actions.changed', { id });
    return this.get(id);
  }

  // A person said yes: run it once with the arguments that were shown. The row is CLAIMED first (pending -> running in one
  // statement), so a double click, two windows or a retry can never run it twice: only the call that changed the row runs it.
  // confirmRisky: the second, separate yes for what the guards flagged as able to leak (a new recipient, material from another source)
  async approve(id, { confirmRisky = false } = {}) {
    this.expire();
    const a = this.get(id);
    if (!a) throw err('not found', 404);
    if (a.state !== 'pending') throw err(`this action is already ${a.state}`, 409);
    if (a.needsSecondYes && !confirmRisky) throw Object.assign(err('This needs a second, separate yes: it was flagged (see the warnings).', 409), { code: 'confirm-needed' });
    const stored = this.db.prepare('SELECT args_hash AS h FROM actions WHERE id = ?').get(id)?.h;
    if (stored && stored !== argsHash(a.args)) { this.db.prepare("UPDATE actions SET state = 'rejected', decided_at = ?, error = ? WHERE id = ? AND state = 'pending'").run(this.now(), 'its arguments changed after they were shown', id); this.bus?.publish('actions.changed', { id }); throw err('The action was changed after it was shown, so it was not run.', 409); }
    const h = this.handlers[a.kind];
    if (!h) throw err(`unknown action "${a.kind}"`, 409);
    if (!this.access.mayAct(a.kind, a.args)) {
      this.db.prepare("UPDATE actions SET state = 'rejected', decided_at = ?, error = ? WHERE id = ? AND state = 'pending'").run(this.now(), 'no longer allowed by Access', id);
      this.bus?.publish('actions.changed', { id });
      throw err(`What ${h.label} may do no longer includes this, so it was not run.`, 403);
    }
    const claimed = this.db.prepare("UPDATE actions SET state = 'running', decided_at = ? WHERE id = ? AND state = 'pending'").run(this.now(), id).changes;
    if (claimed !== 1) throw err('this action is already being run', 409);
    try {
      const result = await h.run(a.args, this.deps);
      this.db.prepare("UPDATE actions SET state = 'done', result = ? WHERE id = ?").run(JSON.stringify(result ?? null), id);
      let detail = '';
      try { detail = h.logDetail?.(a.args, result) || ''; } catch { /* a description never breaks an action */ }
      try { this.onRun?.({ kind: a.kind, args: a.args, ok: true, result, detail }); } catch { /* the log never breaks an action */ }
    } catch (e) {
      this.db.prepare("UPDATE actions SET state = 'failed', error = ? WHERE id = ?").run(String(e.message).slice(0, 500), id);
      try { this.onRun?.({ kind: a.kind, args: a.args, ok: false, error: e.message }); } catch { /* idem */ }
    }
    this.bus?.publish('actions.changed', { id });
    return this.get(id);
  }

  // At start, before anything can run: an action left 'running' was cut off by a quit or a crash. Whether the service got it is
  // unknown (the mail may have gone), so it is never retried by itself; the Inbox asks the person to check. -> how many
  recoverInterrupted() {
    const n = this.db.prepare("UPDATE actions SET state = 'interrupted', error = ? WHERE state = 'running'").run('outcome unknown: the app closed while it ran; check before retrying').changes;
    if (n) this.bus?.publish('actions.changed', {});
    return n;
  }
  interrupted() { return this.db.prepare("SELECT * FROM actions WHERE state = 'interrupted' ORDER BY decided_at, created_at").all().map(row); }

  // The person checked an interrupted action: it was done (done) or it was not (failed; a new proposal is how to try again).
  resolveInterrupted(id, { done = false } = {}) {
    const a = this.get(id);
    if (!a) throw err('not found', 404);
    if (a.state !== 'interrupted') throw err(`this action is ${a.state}, not interrupted`, 409);
    this.db.prepare("UPDATE actions SET state = ?, error = ? WHERE id = ? AND state = 'interrupted'").run(done ? 'done' : 'failed', done ? null : 'interrupted; not done (checked by you)', id);
    this.bus?.publish('actions.changed', { id });
    return this.get(id);
  }

  // Propose the opposite of an action that ran and changed something outside the app (a handler with `reverse(args, result)` -> input).
  // It is a proposal like any other: shown with its exact change, run only when approved. An undo itself has no undo (propose it again).
  undo(id) {
    const a = this.get(id);
    if (!a) throw err('not found', 404);
    if (a.state !== 'done') throw err(`there is nothing to undo: this action is ${a.state}`, 409);
    if (a.origin === 'undo') throw err('an undo cannot be undone; propose the change again', 409);
    const input = this.handlers[a.kind]?.reverse?.(a.args, a.result);
    if (!input) throw err('this action cannot be undone, or it changed nothing', 409);
    return this.propose(a.kind, input, { origin: 'undo' });
  }

  // Everything one MCP client proposed that still waits: rejected at once ("reject all from <client>"). -> how many
  rejectOrigin(origin) {
    const n = this.db.prepare("UPDATE actions SET state = 'rejected', decided_at = ? WHERE state = 'pending' AND origin = ?").run(this.now(), String(origin)).changes;
    if (n) this.bus?.publish('actions.changed', {});
    return n;
  }

  reject(id) {
    const a = this.get(id);
    if (!a) throw err('not found', 404);
    if (a.state !== 'pending') throw err(`this action is already ${a.state}`, 409);
    if (this.db.prepare("UPDATE actions SET state = 'rejected', decided_at = ? WHERE id = ? AND state = 'pending'").run(this.now(), id).changes !== 1) throw err('this action was decided meanwhile', 409);
    this.bus?.publish('actions.changed', { id });
    return this.get(id);
  }
}

// What can be done. Each is a plain, reviewable request.
const HANDLERS = {
  'linear.issue': {
    label: 'Linear',
    ready: ({ settings }) => !!settings.get('linear').apiKey && !!settings.get('linear').teamId,
    // from a promise the person accepted: the title is its text, the description says where it was said, with the words
    build({ assertion, note }, { settings }) {
      if (!assertion) throw err('an assertion is needed');
      const cfg = settings.get('linear');
      const lines = [assertion.text, '', assertion.owner?.name ? `Owner: ${assertion.owner.name}` : '', assertion.dueText ? `Due: ${assertion.dueText}` : '', assertion.quote ? `\n> ${assertion.quote}` : '', note ? `\nFrom the meeting “${note.title || 'untitled'}” (Undertalk).` : ''].filter((l) => l !== '');
      return { title: `Create a Linear issue in ${cfg.teamName || 'your team'}: “${assertion.text.slice(0, 80)}”`, args: { teamId: cfg.teamId, teamName: cfg.teamName || '', title: assertion.text.slice(0, 250), description: lines.join('\n') } };
    },
    async run(args, { integrations }) {
      const issue = await integrations.linear().createIssue({ teamId: args.teamId, title: args.title, description: args.description });
      return { identifier: issue.identifier, url: issue.url };
    },
  },
};

const slug = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'promise';

// a webhook you set up in Integrations (Zapier, Make, n8n, Slack, your own server): the promise as JSON. The secret stays in Settings.
HANDLERS['webhook.post'] = {
  label: 'Webhook',
  ready: ({ settings }) => settings.get('webhooks').length > 0,
  build({ assertion, note, webhookId }, { settings }) {
    if (!assertion) throw err('an assertion is needed');
    const hooks = settings.get('webhooks');
    const hook = hooks.find((w) => w.id === webhookId) || hooks[0];
    const host = (() => { try { return new URL(hook.url).host; } catch { return hook.url; } })();
    return { title: `Send this ${assertion.kind} to “${hook.name}” (${host})`, args: { webhookId: hook.id, name: hook.name, host, payload: { event: 'promise.accepted', kind: assertion.kind, text: assertion.text, owner: assertion.owner?.name || '', to: assertion.to?.name || '', due: assertion.dueText || '', dueAt: assertion.dueAt || null, quote: assertion.quote || '', meeting: note?.title || '' } } };
  },
  async run(args, { settings }) {
    const hook = settings.get('webhooks').find((w) => w.id === args.webhookId);
    if (!hook) throw new Error('That webhook no longer exists.');
    const r = await postWebhook({ url: hook.url, secret: hook.secret, payload: args.payload });
    return { status: r.status };
  },
};

// a note in your Obsidian vault (Promises/…): the promise, who owes it, when, and the words it came from. Never overwrites a file.
HANDLERS['obsidian.note'] = {
  label: 'Obsidian',
  ready: ({ settings }) => !!settings.get('obsidian').vaultPath,
  build({ assertion, note }) {
    if (!assertion) throw err('an assertion is needed');
    const rel = `Promises/${slug(assertion.text)}.md`;
    const head = ['source: Undertalk', `kind: ${assertion.kind}`, assertion.owner?.name && `owner: ${assertion.owner.name}`, assertion.dueText && `due: ${assertion.dueText}`, note?.title && `meeting: ${note.title}`].filter(Boolean);
    const md = `---\n${head.join('\n')}\n---\n\n# ${assertion.text}\n${assertion.quote ? `\n> ${assertion.quote}\n` : ''}`;
    return { title: `Write the note “${rel}” in your Obsidian vault`, args: { relPath: rel, title: assertion.text.slice(0, 200), description: md } };
  },
  async run(args, { integrations }) {
    const vault = integrations.obsidian();
    const abs = vault.resolve(args.relPath);                 // confined to the vault
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, args.description, { flag: 'wx' });  // 'wx': refuses to overwrite a file that is there
    return { path: abs };
  },
};

// the morning digest in today's daily note (src/brain/digest.js): only the block between the markers is written; the rest of the note is never changed
HANDLERS['obsidian.daily'] = {
  label: 'Obsidian daily note',
  ready: ({ settings }) => !!settings.get('obsidian').vaultPath,
  build({ path: rel, text } = {}) {
    const p = String(rel || '').trim();
    if (!p || !/\.md$/i.test(p)) throw err('Name the daily note (a Markdown file in the vault).');
    const body = String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
    if (!body) throw err('The digest is empty.');
    if (body.length > 50_000) throw err('The digest is too long.');
    return { title: `Write today's digest into the Obsidian note ${p}: “${body.replace(/\s+/g, ' ').slice(0, 80)}”`, args: { path: p, text: body } };   // nothing leaves this computer: no outbound
  },
  async run(args, { integrations }) {
    const abs = integrations.obsidian().resolve(args.path);   // confined to the vault, symlinks followed
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const old = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    fs.writeFileSync(abs, upsertBlock(old, args.text));
    return { path: args.path, created: old == null };
  },
};

module.exports = { Actions, HANDLERS };
