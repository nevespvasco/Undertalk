'use strict';
// HTTP routes for the brain layer: sources (folders, vaults) and their items, people merges, and the AI-run ledger.
// Registered by http.js BEFORE the knowledge routes, so /api/people/proposals is not read as a person's key.

const fs = require('node:fs');
const path = require('node:path');
const { suggestQueries, eventPageUrl, accountOfProfile } = require('../search/web');
const { inside } = require('../connectors/folder');
const { textOf } = require('../knowledge/briefings');

// What the file panel beside Insights can show (specs/insights-files/spec.md, docs/adr/0032-files-beside-insights.md)
const FILE_TYPES = { '.pdf': 'application/pdf', '.md': 'text/markdown; charset=utf-8', '.markdown': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const MAX_FILE = 30 * 1024 * 1024;        // the same cap the folder connector puts on a PDF

module.exports = function brainRoutes(add, app, { HttpError, readBody }) {
  const object = (b) => { if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'expected a JSON object'); return b; };
  const wrap = (fn) => async (ctx) => {
    try { return await fn(ctx); } catch (e) {
      if (e instanceof HttpError || !e.status) throw e;
      throw new HttpError(e.status, e.message, e.code);
    }
  };
  const r = (method, pattern, fn) => add(method, pattern, wrap(fn));
  const source = (id) => { const s = app.items.source(id); if (!s) throw new HttpError(404, 'source not found'); return s; };
  // Aborts when the page that asked goes away before the answer is sent, so its AI request stops holding the queue. The response's
  // 'close' (not the request's: that one fires once the body has been read) tells a dropped connection from a finished reply.
  const gone = (res) => { const ac = new AbortController(); res?.on?.('close', () => { if (!res.writableFinished) ac.abort(); }); return ac.signal; };

  // ---- sources ----
  r('GET', '/api/sources', async () => app.sources.view());
  // the services that can be connected (GitHub, Slack, Discord, Gmail, Notion and Linear polling) and whether each has its token or sign-in
  r('GET', '/api/services', async () => Object.values(app.sources.services).map((v) => ({ kind: v.kind, ready: !!v.ready(app.sources.ctx), everyMin: Math.round(v.every / 60000) })));
  // Notion databases the integration can see, and one database's properties (for mapping them): read-only
  r('GET', '/api/notion/databases', async ({ query }) => {
    if (!app.sources.ctx.settings.get('notion').token) throw new HttpError(412, 'Connect Notion first.');
    return app.integrations.notion().databases(query.q || '');
  });
  r('GET', '/api/notion/databases/:id', async ({ params }) => {
    if (!app.sources.ctx.settings.get('notion').token) throw new HttpError(412, 'Connect Notion first.');
    const db = await app.integrations.notion().database(params.id);
    return { id: db.id, title: require('../integrations/notion').titleOf(db), properties: Object.entries(db.properties || {}).map(([name, p]) => ({ name, type: p.type, ...(p.status ? { options: p.status.options?.map((o) => o.name) } : p.select ? { options: p.select.options?.map((o) => o.name) } : {}) })) };
  });
  r('POST', '/api/sources', async ({ body }) => {
    const { service } = object(body);
    const grant = body.grant && typeof body.grant === 'object' ? object(body.grant) : {};   // the access sheet's answers (src/access/grants.js)
    if (service) return app.sources.addRemote({ kind: service, name: body.name, config: object(body.config || {}), sensitivity: body.sensitivity === 'normal' ? 'normal' : 'private', grant });
    const { path, flavour, name, sensitivity, exclude } = object(body);
    return app.sources.add({ path, flavour, name, sensitivity, exclude: Array.isArray(exclude) ? exclude.map(String) : [], grant });
  });
  // the Obsidian folder from Settings: one source per vault in it (src/connectors/manager.js addObsidian)
  r('POST', '/api/sources/obsidian', async ({ body }) => {
    const b = object(body);
    return app.sources.addObsidian({ path: b.path, meetingsFolder: typeof b.meetingsFolder === 'string' ? b.meetingsFolder : '', grant: b.grant && typeof b.grant === 'object' ? object(b.grant) : {} });
  });
  // check a folder before adding it (is it readable, is it an Obsidian vault, how many notes)
  // Discord's own data package (a ZIP): the messages you wrote, one item per channel per day. Private by default.
  r('POST', '/api/sources/discord-export', async ({ req }) => {
    const buf = await readBody(req, 100 * 1024 * 1024);
    if (!buf?.length) throw new HttpError(400, 'The file is empty.');
    const { importPackage } = require('../connectors/discord-export');
    const src = app.items.ensureExport ? app.items.ensureExport() : (app.items.sources().find((s) => s.kind === 'discord' && s.config.export) || app.items.addSource({ kind: 'discord', name: 'Discord data package', mode: 'copy', sensitivity: 'private', config: { export: true } }));
    let r;
    try { r = importPackage(buf, { items: app.items, source: src }); } catch (e) { if (e.code === 'EZIP') throw new HttpError(400, `This is not a readable ZIP file (${e.message}).`); throw e; }
    app.bus.publish('sources.changed', { id: src.id });
    return { source: src.id, ...r };
  });
  // Telegram Desktop's own export (a folder with result.json, the file, or a ZIP): list its chats to tick (no message text is returned),
  // then add it as a source with the person's choices. Private by default; nothing is read from a chat that is not ticked.
  r('POST', '/api/telegram/export/scan', async ({ body }) => {
    const e = require('../connectors/telegram-export').readExport(String(object(body).path || ''));
    return { me: e.me, stamp: e.stamp, chats: e.chats.map((c) => ({ key: c.key, type: c.type, name: c.name, messages: c.messages.length, lastAt: c.lastAt })) };
  });
  r('POST', '/api/sources/telegram-export', async ({ body }) => {
    const b = object(body);
    require('../connectors/telegram-export').readExport(String(b.path || ''));   // refuses what is not an export before anything is added
    const grant = b.grant && typeof b.grant === 'object' ? object(b.grant) : {};
    return app.sources.addRemote({ kind: 'telegram', name: String(b.name || 'Telegram export').slice(0, 120), config: { mode: 'export', path: b.path, chats: object(b.chats || {}), autoInclude: object(b.autoInclude || {}), defaults: object(b.defaults || {}) }, grant });
  });
  // A Google Takeout / any .mbox file on this computer, read in place into a source ('mbox'): the level and the never-read list apply
  r('POST', '/api/sources/mbox', async ({ body }) => {
    const b = object(body);
    const file = require('node:path').resolve(String(b.path || ''));
    const fs = require('node:fs');
    if (!b.path || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(400, `There is no such file: ${b.path || ''}`);
    const grant = b.grant && typeof b.grant === 'object' ? object(b.grant) : {};
    const src = app.items.addSource({ kind: 'mbox', name: String(b.name || require('node:path').basename(file)).slice(0, 120), mode: 'copy', sensitivity: 'private', config: { path: file }, grant: { readLevel: 'all', ...grant } });
    const { importMbox } = require('../importers/mbox');
    try {
      const r = await importMbox({ items: app.items, source: app.items.source(src.id), file, filter: app.items.source(src.id).filter, level: app.items.source(src.id).readLevel });
      app.items.markSync(src.id, { ok: true });
      app.bus.publish('sources.changed', { id: src.id });
      return { source: src.id, ...r };
    } catch (e) { app.items.removeSource(src.id); throw Object.assign(new HttpError(e.status || 400, e.message), {}); }
  });
  // Outlook / Microsoft 365: sign in with the app the person registered (settings.outlook); the permissions follow the access they chose
  r('POST', '/api/outlook/connect', async ({ body }) => {
    const b = object(body);
    const patch = {};
    for (const k of ['clientId', 'tenant']) if (typeof b[k] === 'string' && b[k].trim()) patch[k] = b[k].trim();
    if (typeof b.clientSecret === 'string' && b.clientSecret && b.clientSecret !== '********') patch.clientSecret = b.clientSecret.trim();
    if (Object.keys(patch).length) app.settings.update({ outlook: { ...app.settings.get('outlook'), ...patch } });
    if (!app.settings.get('outlook').clientId) throw new HttpError(400, 'Add the application (client) ID of your Microsoft app first.');
    const outlook = require('../connectors/outlook');
    const auth = await outlook.authFor(app.sources.ctx).beginAuth({ openExternal: app.openExternal || undefined, level: ['metadata', 'part', 'all'].includes(b.level) ? b.level : 'part', actions: Array.isArray(b.actions) ? b.actions.map(String) : [] });
    auth.done.then((r2) => app.bus.publish('outlook.connected', { email: r2?.email || app.settings.get('outlook').email }), (e) => app.bus.publish('outlook.error', { message: e.message }));
    return { authUrl: auth.authUrl, opened: !!app.openExternal };
  });
  r('POST', '/api/outlook/disconnect', async () => { await require('../connectors/outlook').authFor(app.sources.ctx).disconnect(); return { ok: true }; });
  r('GET', '/api/outlook/status', async () => { const c = app.settings.get('outlook'); return { configured: !!c.clientId, connected: !!c.refreshToken, email: c.email, needsReconnect: !!c.needsReconnect, scopes: c.scopes || [] }; });
  // Slack: sign in for the USER token through the person's own Slack app (PKCE, no secret; ADR 0021). Adds no source and reads nothing.
  r('POST', '/api/slack/connect', async ({ body }) => {
    const b = object(body);
    const slackAuth = require('../connectors/slack-auth');
    const patch = {};
    if (typeof b.clientId === 'string' && b.clientId.trim()) patch.clientId = b.clientId.trim();
    if (b.oauthPort !== undefined) patch.oauthPort = Number(b.oauthPort);
    if (Object.keys(patch).length) app.settings.update({ slack: patch });
    if (!app.settings.get('slack').clientId) throw new HttpError(400, 'Add the client ID of your Slack app first.');
    let scopes;
    try { scopes = slackAuth.scopesFor(Array.isArray(b.features) ? b.features.map(String) : []); } catch (e) { throw new HttpError(400, e.message); }
    let auth;
    try { auth = await slackAuth.authFor(app.sources.ctx).beginAuth({ openExternal: app.openExternal || undefined, features: b.features }); } catch (e) { throw new HttpError(e.code === 'auth' ? 409 : 500, e.message); }
    auth.done.then((r2) => app.bus.publish('slack.connected', { team: r2?.team || '', scopes: r2?.scopes || [] }), (e) => app.bus.publish('slack.error', { message: e.message }));
    return { authUrl: auth.authUrl, redirectUri: auth.redirectUri, scopes, opened: !!app.openExternal };
  });
  r('POST', '/api/slack/disconnect', async () => { await require('../connectors/slack-auth').authFor(app.sources.ctx).disconnect(); return { ok: true }; });
  r('GET', '/api/slack/status', async () => {
    const c = app.settings.get('slack');
    return { configured: !!c.clientId, clientId: c.clientId, connected: /^xoxp-/.test(c.userToken || ''), scopes: c.userScopes || [], port: c.oauthPort, redirectUri: `http://localhost:${c.oauthPort}/callback` };
  });
  // IMAP: try a mailbox account (host, user, password) before adding it as a source
  r('POST', '/api/imap/test', async ({ body }) => {
    const imap = require('../connectors/imap');
    return imap.check(app.sources.ctx, { config: { account: String(object(body).account || '') } });
  });
  r('POST', '/api/sources/check', async ({ body }) => {
    const { path, flavour, service, config } = object(body);
    if (service) {
      const svc = app.sources.services[service];
      if (!svc) throw new HttpError(404, 'unknown service');
      if (!svc.ready(app.sources.ctx, object(config || {}))) throw new HttpError(412, `Connect ${service} first.`);
      return svc.check(app.sources.ctx, { config: object(config || {}) });
    }
    const { FolderConnector } = require('../connectors/folder');
    return new FolderConnector({ source: { id: 'check', kind: flavour === 'obsidian' ? 'obsidian' : 'folder', config: { path } }, items: app.items }).check();
  });
  r('PATCH', '/api/sources/:id', async ({ params, body }) => {
    const { name, sensitivity, enabled, config } = object(body);
    const cur = source(params.id);
    if (config !== undefined) {                                  // what to read (labels, channels, repositories, a search): checked by the service
      const svc = cur.config?.remote && app.sources.services[cur.kind];
      const next = svc ? { ...svc.validate({ ...cur.config, ...object(config) }, { readLevel: cur.readLevel }), remote: true } : object(config);
      app.items.updateSource(params.id, { config: next });
    }
    if (enabled === false) return app.sources.pause(params.id);
    if (enabled === true) app.sources.resume(params.id);
    return app.items.updateSource(params.id, { ...(name !== undefined ? { name } : {}), ...(sensitivity !== undefined ? { sensitivity } : {}) });
  });
  // What a source is granted (src/access/grants.js): read level, filter, actions, who may see it, live search, MCP, expiry.
  // Narrowing what may be read forgets what is no longer allowed at once; the answer says how many items were dropped.
  r('PATCH', '/api/sources/:id/grant', async ({ params, body }) => {
    source(params.id);
    const allowed = ['readLevel', 'filter', 'actions', 'autoActions', 'aiReach', 'liveSearch', 'mcp', 'retentionDays', 'expiresAt'];
    const patch = Object.fromEntries(Object.entries(object(body)).filter(([k]) => allowed.includes(k)));
    const r2 = app.items.setGrant(params.id, patch);
    app.accessLog?.add({ sourceId: params.id, op: 'grant.changed', detail: Object.keys(patch).join(',') });
    return r2;
  });
  r('POST', '/api/sources/:id/sync', async ({ params }) => { source(params.id); app.sources.enqueueSync(params.id); return { ok: true }; });
  r('DELETE', '/api/sources/:id', async ({ params }) => { source(params.id); app.sources.remove(params.id); return { ok: true }; });

  // ---- items (the Library's notes and files) ----
  r('GET', '/api/items', async ({ query }) => ({
    total: app.items.count(),
    items: app.items.list({ sourceId: query.source || undefined, folder: query.source && query.folder !== undefined ? String(query.folder) : undefined, q: query.q || undefined, limit: Math.max(1, Math.min(200, Number(query.limit) || 60)), offset: Math.max(0, Number(query.offset) || 0) }),
  }));
  // the top folders of one folder or vault, with how many notes each holds (Notes & files, per vault)
  r('GET', '/api/items/folders', async ({ query }) => { source(query.source); return app.items.folders(query.source); });
  // keep one item stricter than its source ('local' / 'ask'), or back to its source's rule (null)
  r('PATCH', '/api/items/:id/reach', async ({ params, body }) => {
    const it = app.items.item(params.id);
    if (!it || it.deletedAt) throw new HttpError(404, 'item not found');
    const v = object(body).aiReach;
    return app.items.setItemReach(params.id, v === undefined ? null : v);
  });
  r('GET', '/api/items/:id', async ({ params }) => {
    const it = app.items.item(params.id);
    if (!it || it.deletedAt) throw new HttpError(404, 'item not found');
    const src = app.items.source(it.sourceId);
    return { ...it, sourceName: src?.name || '', sourceKind: src?.kind || '' };
  });
  // The original file behind a folder or vault item, for the file panel: the bytes, never a path. Only inside the source's folder (a link
  // swapped in since the last scan cannot lead out of it) and only while the source's grant lets its body be read.
  r('GET', '/api/items/:id/file', async ({ params }) => {
    const it = app.items.item(params.id);
    if (!it || it.deletedAt || !it.path) throw new HttpError(404, 'there is no file for this item');
    const src = app.items.source(it.sourceId);
    if (!src || !['folder', 'obsidian'].includes(src.kind) || !src.config?.path) throw new HttpError(404, 'there is no file for this item');
    if (!app.access.may('read.body', 'item', it)) throw new HttpError(403, 'This source does not let its files be opened.', 'access');
    let root, real, st;
    try { root = fs.realpathSync(src.config.path); real = fs.realpathSync(it.path); st = fs.statSync(real); } catch { throw new HttpError(410, 'The file is no longer on this computer.', 'gone'); }
    if (!inside(root, real)) throw new HttpError(403, 'The file is outside its folder.', 'outside');
    if (!st.isFile()) throw new HttpError(410, 'The file is no longer on this computer.', 'gone');
    const type = FILE_TYPES[path.extname(real).toLowerCase()];
    if (!type) throw new HttpError(415, 'This kind of file cannot be shown here.');
    if (st.size > MAX_FILE) throw new HttpError(413, 'This file is too large to open here.');
    return { raw: fs.readFileSync(real), type, filename: path.basename(real) };
  });
  // A file the person picked on their computer, read as text for the panel (Word, Markdown, text). Nothing is stored or indexed: it
  // is answered and forgotten. A PDF never comes here: the panel shows the file itself.
  r('POST', '/api/files/preview', async ({ req, query }) => {
    const name = path.basename(String(query.name || '').trim());
    if (!name) throw new HttpError(400, 'name is required (the file name, e.g. ?name=report.docx)');
    const ext = path.extname(name).toLowerCase();
    if (ext === '.pdf' || !FILE_TYPES[ext]) throw new HttpError(415, ext === '.pdf' ? 'A PDF is shown as the file itself.' : 'This kind of file cannot be shown here. Open a PDF, .docx, .md or .txt file.');
    const buf = await readBody(req, MAX_FILE);
    if (!buf.length) throw new HttpError(400, 'The file is empty.');
    return { text: await textOf(name, buf), format: ext === '.txt' ? 'text' : 'markdown' };
  });

  // ---- people: merge proposals, merge, undo ----
  // "These accounts are me": the user's own Slack and GitHub accounts, found from the tokens; the user confirms which are theirs
  r('GET', '/api/me/accounts', async () => ({ ...(await app.myAccounts.detect()), saved: app.settings.get('myAccounts').accounts }));
  r('POST', '/api/me/accounts', async ({ body }) => app.myAccounts.confirm(Array.isArray(object(body).accounts) ? object(body).accounts.map(String) : []));
  r('GET', '/api/people/proposals', async () => app.entities.proposals());
  r('POST', '/api/people/proposals/:id/:decision', async ({ params }) => app.entities.decide(Number(params.id), params.decision));
  r('POST', '/api/entities/:id/merge', async ({ params, body }) => app.entities.merge(params.id, String(object(body).into || '')));
  r('POST', '/api/entities/:id/unmerge', async ({ params }) => app.entities.unmerge(params.id));

  // ---- the Inbox, decisions and commitments, reminders, and the brief before a meeting ----
  r('GET', '/api/inbox', async () => ({ counts: app.inbox.counts(), cards: app.inbox.cards() }));
  // actions that reach outside (/api/outbound; /api/actions is the meetings' action items, routes-knowledge.js): proposed here, run only when approved in the Inbox, with exactly the arguments shown
  r('GET', '/api/outbound', async () => ({ kinds: app.actions.kinds(), pending: app.actions.pending(), recent: app.actions.recent(20) }));
  r('POST', '/api/outbound', async ({ body }) => {
    const b = object(body);
    const assertion = b.assertionId ? app.assertions.get(b.assertionId) : null;
    if (b.assertionId && !assertion) throw new HttpError(404, 'promise not found');
    if (assertion && assertion.state !== 'accepted') throw new HttpError(409, 'only a promise you accepted can be sent anywhere');
    return app.actions.propose(String(b.kind || ''), { assertion, note: assertion?.noteId ? app.notes.get(assertion.noteId) : null, webhookId: b.webhookId }, { assertionId: assertion?.id || null });
  });
  // MCP clients that may propose into the Inbox (off for every client until switched on here; docs/adr/0017-mcp-proposals.md)
  r('GET', '/api/mcp/proposers', async () => ({ clients: app.settings.get('mcpProposers'), waiting: app.db.prepare("SELECT origin, COUNT(*) AS n FROM actions WHERE state = 'pending' AND origin LIKE 'mcp:%' GROUP BY origin").all().map((x) => ({ client: x.origin.slice(4), n: x.n })) }));
  r('POST', '/api/mcp/reject-all', async ({ body }) => ({ rejected: app.actions.rejectOrigin(app.mcpProposals.origin(object(body).client)) }));
  r('POST', '/api/outbound/:id/approve', async ({ params, body }) => app.actions.approve(params.id, { confirmRisky: body?.confirmRisky === true }));
  r('POST', '/api/outbound/:id/reject', async ({ params }) => app.actions.reject(params.id));
  r('POST', '/api/outbound/:id/undo', async ({ params }) => app.actions.undo(params.id));   // propose the opposite of what ran (it still waits for approval)
  r('POST', '/api/outbound/:id/resolve', async ({ params, body }) => app.actions.resolveInterrupted(params.id, { done: body?.done === true }));   // an interrupted one, after the person checked
  r('POST', '/api/inbox/supersede/:old/:new/:decision', async ({ params }) => (params.decision === 'confirm' ? app.supersession.confirm(params.old, params.new) : params.decision === 'reject' ? app.supersession.reject(params.old, params.new) : (() => { throw new HttpError(400, 'decision must be confirm or reject'); })()));
  r('POST', '/api/inbox/noreply/:id/dismiss', async ({ params }) => { app.inbox.dismissNoReply(params.id); return { ok: true }; });
  r('GET', '/api/assertions', async ({ query }) => app.assertions.list({ state: query.state ? String(query.state).split(',') : undefined, kind: query.kind || undefined, noteId: query.noteId || undefined, limit: Math.min(500, Number(query.limit) || 200) }));
  r('POST', '/api/assertions', async ({ body }) => {
    const b = object(body);
    const { resolveDue } = require('../brain/dates');
    const note = b.noteId ? app.notes.get(b.noteId) : null;
    return app.assertions.add({ kind: b.kind, text: b.text, noteId: note ? note.id : null, owner: b.owner || '', to: b.to || '', dueText: b.dueText || '', dueAt: b.dueAt || resolveDue(b.dueText || '', Date.now()), origin: 'user' }).item;
  });
  // the one task list (src/brain/tasks.js). A key is `source:ref`, so it is URL-encoded in the path.
  r('GET', '/api/tasks', async ({ query }) => {
    const inProject = query.project ? (app.projects.noteIds(String(query.project)) || new Set()) : null;   // an unknown project has nothing
    const tasks = app.tasks.list({ status: ['open', 'done', 'all'].includes(query.status) ? query.status : 'open', source: query.source || undefined, group: query.group || undefined, owner: query.owner || undefined, query: query.q || undefined, inProject: inProject && ((t) => !!t.noteId && inProject.has(t.noteId)) });
    return { tasks, sources: app.tasks.sources(), projects: app.projects.rows().map((p) => ({ id: p.id, name: p.name })) };
  });
  r('POST', '/api/tasks', async ({ body }) => { const b = object(body); return app.tasks.add({ text: b.text, dueAt: b.dueAt ?? null }); });
  // the same task from two sources: accept (one task) or reject (not the same) a pair; splitting a merged task is POST /api/tasks/:key/unmerge
  r('POST', '/api/task-links', async ({ body }) => {
    const b = object(body);
    if (b.decision === 'accept') return app.tasks.link(String(b.a || ''), String(b.b || ''));
    if (b.decision === 'reject') return app.tasks.reject(String(b.a || ''), String(b.b || ''));
    throw new HttpError(400, 'decision must be accept or reject');
  });
  r('POST', '/api/tasks/:key/snooze', async ({ params, body }) => app.tasks.snooze(params.key, object(body).until));
  r('POST', '/api/tasks/:key/:action', async ({ params }) => {
    const fn = { done: 'done', reopen: 'reopen', dismiss: 'dismiss', undismiss: 'undismiss', unmerge: 'unmerge' }[params.action];
    if (!fn) throw new HttpError(404, 'unknown action');
    // Where the source's own grant lists the edit, ticking (or reopening) also PROPOSES it there: nothing is written until it is approved in the
    // Inbox. If it cannot be proposed (the note changed since it was read) the tick here still stands and the answer says why.
    const wb = fn === 'done' || fn === 'reopen' ? app.tasks.writeBack(params.key, fn === 'done') : null;
    const task = app.tasks[fn](params.key, ...(fn === 'reopen' && wb ? [{ viaSource: true }] : []));
    if (!wb) return task;
    try { const p = app.actions.propose(wb.kind, wb.input); return { ...task, writeBack: { actionId: p.id, title: p.title } }; } catch (e) { return { ...task, writeBack: { error: e.message } }; }
  });
  // asks made to me in Slack and GitHub, suggested as tasks with the words they rest on; accepting is what makes the task
  r('GET', '/api/asks', async () => app.asks.list());
  r('POST', '/api/asks/:id/accept', async ({ params, body }) => { const b = object(body); return app.asks.accept(params.id, { text: b.text, dueAt: b.dueAt }); });
  r('POST', '/api/asks/:id/dismiss', async ({ params }) => app.asks.dismiss(params.id));
  r('GET', '/api/commitments', async () => app.assertions.open());
  r('PATCH', '/api/assertions/:id', async ({ params, body }) => app.assertions.edit(params.id, object(body)));
  r('POST', '/api/assertions/:id/supersede', async ({ params, body }) => app.assertions.supersede(params.id, String(object(body).by || '')));
  r('POST', '/api/assertions/:id/:decision', async ({ params }) => app.assertions.decide(params.id, params.decision));
  // look for decisions and commitments in one meeting again (what was dismissed stays dismissed)
  r('POST', '/api/notes/:id/assertions/extract', async ({ params }) => {
    if (!app.notes.get(params.id)) throw new HttpError(404, 'meeting not found');
    if (!app.ai.configured()) throw new HttpError(412, 'Connect an AI model first (Settings → AI).');
    app.runner.enqueue('note.assertions', { noteId: params.id }, { key: params.id, maxAttempts: 2 });
    return { queued: true };
  });
  r('GET', '/api/reminders', async () => ({ pending: app.reminders.pending(), upcoming: app.reminders.upcoming(14) }));
  r('POST', '/api/reminders', async ({ body }) => { const b = object(body); if (!b.text || !Number(b.dueAt)) throw new HttpError(400, 'text and dueAt are required'); return app.reminders.create({ text: b.text, dueAt: Number(b.dueAt) }); });
  r('POST', '/api/reminders/:id/snooze', async ({ params, body }) => app.reminders.snooze(params.id, Number(body?.ms) || 3600_000));
  r('POST', '/api/reminders/:id/:state', async ({ params }) => app.reminders.setState(params.id, params.state === 'dismiss' ? 'dismissed' : params.state));
  r('POST', '/api/brief', async ({ body, res }) => {
    const b = object(body);
    // web: the "Research on the internet" button — only then do the title and names leave the machine (src/search/web.js)
    // queries: the searches the brief's composer shows, as you left them; they go out exactly as given (src/search/web.js cleans and caps them)
    const queries = Array.isArray(b.queries) ? b.queries : undefined;
    const url = typeof b.url === 'string' && /^https?:\/\//i.test(b.url.trim()) ? b.url.trim().slice(0, 500) : '';
    const description = typeof b.description === 'string' ? b.description.slice(0, 2000) : '';
    const brief = await app.briefs.build({
      title: b.title || '', start: b.start || null,
      location: typeof b.location === 'string' ? b.location.slice(0, 300) : '',
      url, description,
      attendees: Array.isArray(b.attendees) ? b.attendees : [],
    }, { live: b.live === true, web: b.web === true, queries });
    markKept(brief.web);
    // optional: a model phrases the facts (only the facts, each cited); without a server, or when it cites nothing, the facts stand alone
    if (b.narrate && (!brief.empty || brief.web) && app.ai.configured()) { try { brief.narrative = await require('../brain/brief').narrate(app.scheduler.client('chat'), brief, { mayShare: app.mayShare, local: require('../core/policy').isThisComputer(app.settings.get('llm')?.baseUrl || ''), signal: gone(res) }); } catch { brief.narrative = null; } }
    return brief;
  });
  // The web panel on the brief, a meeting note and a person's page (ui/web-panel.js). Suggesting works the searches out locally and sends
  // nothing; searching sends exactly the ticked searches, only on that click (src/search/web.js cleans and caps them).
  const subject = (b) => ({
    title: typeof b.title === 'string' ? b.title.slice(0, 300) : '', start: b.start || null,
    location: typeof b.location === 'string' ? b.location.slice(0, 300) : '',
    url: typeof b.url === 'string' && /^https?:\/\//i.test(b.url.trim()) ? b.url.trim().slice(0, 500) : '',
    description: typeof b.description === 'string' ? b.description.slice(0, 2000) : '',
    attendees: Array.isArray(b.attendees) ? b.attendees : [],
  });
  // A note often has eventUid but no Linked Meetup URL (the link lived only in the invite description). Pull url/description
  // from the calendar when needed so Search can still open the event page and find hosts.
  const enrichFromCalendar = async (event, b) => {
    if (eventPageUrl(event) || !app.calendar) return event;
    const uid = typeof b.eventUid === 'string' ? b.eventUid.trim() : '';
    if (!uid) return event;
    const at = Number(event.start) || Date.now();
    const { events } = await app.calendar.events({ from: at - 2 * 86400000, to: at + 14 * 86400000 }).catch(() => ({ events: [] }));
    const ev = events.find((e) => e.uid === uid);
    if (!ev) return event;
    return {
      ...event,
      url: event.url || ev.url || '',
      description: event.description || String(ev.description || '').slice(0, 2000),
      location: event.location || String(ev.location || '').slice(0, 300),
      attendees: event.attendees.length ? event.attendees : (ev.attendees || []).map((a) => ({ name: a.name || '', email: a.email || '' })),
    };
  };
  // A profile that is already some person's account says whose (keptBy), so the panel shows "Saved" instead of offering it again
  const markKept = (web) => {
    for (const row of web?.results || []) {
      const owner = row.account ? app.entities.byIdentity('account', row.account) : null;
      if (owner) row.keptBy = app.entities.summary(owner)?.name || '';
    }
    return web;
  };
  r('POST', '/api/web/suggest', async ({ body }) => {
    const b = object(body);
    const event = await enrichFromCalendar(subject(b), b);
    const page = eventPageUrl(event);
    return { queries: suggestQueries(event), ...(page ? { eventPage: page } : {}) };
  });
  r('POST', '/api/web/search', async ({ body }) => {
    const b = object(body);
    const event = await enrichFromCalendar(subject(b), b);
    return markKept(await app.webResearch.research(event, { queries: Array.isArray(b.queries) ? b.queries : undefined }));
  });
  // "This is them": a found profile kept on a person already known, as an account identity. Never makes a person, never moves an account
  // that is someone else's; the way back is DELETE below.
  r('POST', '/api/people/profiles', async ({ body }) => {
    const b = object(body);
    const account = accountOfProfile(String(b.uri || ''));
    if (!account) throw new HttpError(400, 'That is not the address of a profile on a known platform.');
    const id = app.entities.resolve({ name: String(b.name || ''), email: String(b.email || ''), create: false });
    if (!id) throw new HttpError(404, 'person not found');
    const owner = app.entities.byIdentity('account', account);
    if (owner && owner !== id) throw new HttpError(409, `That account already belongs to ${app.entities.summary(owner)?.name || 'someone else'}.`);
    app.entities.addIdentity(id, 'account', account);
    return { ok: true, account, key: app.entities.summary(id)?.key || '' };
  });
  r('DELETE', '/api/people/:key/profiles/:account', async ({ params }) => {
    const id = app.entities.find(params.key);
    if (!id || !app.entities.removeIdentity(id, 'account', params.account)) throw new HttpError(404, 'profile not found');
    return { ok: true };
  });
  // who would answer "Research on the internet" right now (the button's hint; the settings panel's picker)
  r('GET', '/api/web-search', async () => ({ ...app.webResearch.available(), llmSearch: app.webResearch.llmCanSearch() }));

  // ---- rules in plain words: parsed by the AI into a fixed structure, previewed, saved; they can only propose ----
  r('GET', '/api/rules', async () => app.rules.list());
  r('POST', '/api/rules/parse', async ({ body, res }) => {
    if (!app.ai.configured()) throw new HttpError(412, 'Connect an AI model first (Settings → AI).');
    const out = await app.rules.parse(app.scheduler.client('chat'), object(body).text, { signal: gone(res) });
    return { ...out, preview: app.rules.preview(out.spec) };
  });
  r('POST', '/api/rules/preview', async ({ body }) => { const { validateSpec, explain } = require('../brain/rules'); const spec = validateSpec(object(body).spec); return { spec, explain: explain(spec), preview: app.rules.preview(spec) }; });
  r('POST', '/api/rules', async ({ body }) => { const b = object(body); return app.rules.create(b.text || '', b.spec); });
  r('PATCH', '/api/rules/:id', async ({ params, body }) => app.rules.setEnabled(params.id, !!object(body).enabled));
  r('DELETE', '/api/rules/:id', async ({ params }) => { if (!app.rules.remove(params.id)) throw new HttpError(404, 'not found'); return { ok: true }; });

  // ---- projects ----
  r('GET', '/api/projects', async () => app.projects.summary());
  r('POST', '/api/projects', async ({ body }) => app.projects.create(object(body)));
  r('GET', '/api/projects/:id', async ({ params }) => app.projects.page(params.id));
  r('PATCH', '/api/projects/:id', async ({ params, body }) => app.projects.update(params.id, object(body)));
  // old ideas that now relate to what is new in this project (last 14 days); each is shown once, the day's allowance is shared with Your day
  r('GET', '/api/projects/:id/ideas-back', async ({ params }) => {
    const p = app.projects.get(params.id);
    if (!p) throw new HttpError(404, 'not found');
    const since = Date.now() - 14 * 86_400_000, m = app.projects.members(p, {});
    const activity = [
      ...m.meetings.filter((n) => (n.startedAt || n.createdAt) >= since).map((n) => ({ kind: 'meeting', id: n.id, title: n.title || '', text: `${n.title || ''}\n${n.summary || ''}`, uri: `#/note/${n.id}` })),
      ...m.docs.filter((d) => d.occurredAt >= since).map((d) => ({ kind: 'note', id: d.id, title: d.title || '', text: `${d.title || ''}\n${d.preview || ''}`, uri: d.uri || `#/documents/${d.id}` })),
    ];
    return app.ideas.resurface({ activity, scope: { projectId: p.id } });
    });
  r('GET', '/api/projects/:id/overview', async ({ params }) => app.projectPages.overview(params.id));
  r('POST', '/api/projects/:id/visit', async ({ params }) => app.projectPages.markVisit(params.id));
  r('POST', '/api/projects/:id/status', async ({ params, res }) => {
    if (!app.projects.get(params.id)) throw new HttpError(404, 'not found');
    if (!app.settings.get('projectStatus') || !app.ai.configured()) return { status: null };
    try { return { status: await app.projectPages.status(params.id, app.scheduler.client('chat'), { signal: gone(res) }) }; } catch { return { status: null }; }
  });
  r('GET', '/api/projects/:id/bindings', async ({ params }) => { if (!app.projects.get(params.id)) throw new HttpError(404, 'not found'); return app.projects.bindings(params.id); });
  r('POST', '/api/projects/:id/bindings', async ({ params, body }) => app.projects.bind(params.id, object(body)));
  r('DELETE', '/api/projects/:id/bindings/:bid', async ({ params }) => { if (!app.projects.unbind(params.id, params.bid)) throw new HttpError(404, 'not found'); return { ok: true }; });
  // where the project's note is kept up to date (off until set); the update itself is a proposal in the Inbox (docs/adr/0011-writes-outside-the-app.md)
  r('GET', '/api/projects/:id/note', async ({ params }) => { if (!app.projects.get(params.id)) throw new HttpError(404, 'not found'); const n = app.projects.note(params.id); return n && { projectId: n.projectId, target: n.target, sourceId: n.sourceId, path: n.path }; });
  r('PUT', '/api/projects/:id/note', async ({ params, body }) => { const n = app.projects.setNote(params.id, object(body)); return { projectId: n.projectId, target: n.target, sourceId: n.sourceId, path: n.path }; });
  r('DELETE', '/api/projects/:id/note', async ({ params }) => { if (!app.projects.clearNote(params.id)) throw new HttpError(404, 'not found'); return { ok: true }; });
  r('POST', '/api/projects/:id/note/propose', async ({ params }) => {
    const n = app.projects.note(params.id);
    if (!n) throw new HttpError(412, "Choose where to keep this project's note first.");
    return app.actions.propose(n.target === 'notion' ? 'notion.projectNote' : 'vault.projectNote', { projectId: params.id });
  });
  r('DELETE', '/api/projects/:id', async ({ params }) => { if (!app.projects.remove(params.id)) throw new HttpError(404, 'not found'); return { ok: true }; });
  r('POST', '/api/inbox/project-suggestion/:id/accept', async ({ params, body }) => { const b = object(body); return app.projectSuggestions.accept(params.id, { name: b.name, keywords: Array.isArray(b.keywords) ? b.keywords.map(String) : String(b.keywords || '').split(/[,\n]+/).map((k) => k.trim()).filter(Boolean) }); });
  r('POST', '/api/inbox/project-suggestion/:id/dismiss', async ({ params }) => { app.projectSuggestions.dismiss(params.id); return { ok: true }; });
  // ---- ideas (src/brain/ideas.js): the person's own list, local only ----
  r('GET', '/api/ideas', async ({ query }) => app.ideas.list({ status: query.status || undefined, projectId: query.project || undefined, topicId: query.topic || undefined, limit: query.limit })
    .map((i) => (i.personId ? { ...i, personName: app.knowledge.entities.summary(i.personId)?.name || '' } : i)));   // who wrote what an idea was taken from
  r('POST', '/api/ideas', async ({ body }) => app.ideas.add(object(body)));
  // groups of alike ideas: suggested (never forced), accepted, split or dismissed; and old ideas brought back (docs/adr/0015-idea-groups.md)
  r('GET', '/api/ideas/groups', async () => ({ suggestions: await app.ideas.suggestions(), groups: app.ideas.groups() }));
  r('POST', '/api/ideas/groups', async ({ body }) => app.ideas.accept(object(body)));
  // ideas into the Obsidian vault: off until switched on, one note per idea, updated in place (docs/adr/0016-ideas-to-obsidian.md)
  r('POST', '/api/ideas/export', async ({ body }) => { const b = object(body); return app.integrations.exportIdeas(b.all === true ? { all: true } : { ids: Array.isArray(b.ids) ? b.ids : [] }); });
  r('POST', '/api/ideas/groups/dismiss', async ({ body }) => app.ideas.dismiss(object(body)));
  r('PATCH', '/api/ideas/groups/:id', async ({ params, body }) => app.ideas.renameGroup(params.id, object(body).title));
  r('POST', '/api/ideas/:id/split', async ({ params }) => app.ideas.split(params.id));
  r('POST', '/api/ideas/:id/resurface', async ({ params, body }) => app.ideas.setResurface(params.id, object(body).on === true));   // { on: false } = never bring it back
  r('PATCH', '/api/ideas/:id', async ({ params, body }) => app.ideas.update(params.id, object(body)));
  r('POST', '/api/ideas/:id/promote', async ({ params, body }) => app.ideas.promote(params.id, object(body)));
  r('DELETE', '/api/ideas/:id', async ({ params }) => { if (!app.ideas.remove(params.id)) throw new HttpError(404, 'idea not found'); return { ok: true }; });
  r('POST', '/api/inbox/idle/:id/dismiss', async ({ params }) => { const p = app.projects.page(params.id); app.inbox.dismissIdle(params.id, p.lastAt); return { ok: true }; });

  // "Your day" (src/brain/day.js): the facts at once; the optional AI phrasing separately, so the page never waits for a model
  const todaysEvents = async () => { const d = new Date(); d.setHours(0, 0, 0, 0); try { return (await app.calendar.events({ from: d.getTime(), to: d.getTime() + 86_400_000 })).events || []; } catch { return []; } };
  r('GET', '/api/day', async () => app.days.build({ events: await todaysEvents() }));
  // the evening (src/brain/day.js WRAP); "move to tomorrow" only makes or moves a reminder
  r('GET', '/api/day/wrap', async () => app.days.wrapUp());
  r('POST', '/api/day/wrap/move', async ({ body }) => {
    const b = object(body);
    if (!b.assertionId && !b.reminderId) throw new HttpError(400, 'assertionId or reminderId is required');
    if (b.assertionId && !app.assertions.get(String(b.assertionId))) throw new HttpError(404, 'not found');
    return app.days.moveToTomorrow({ assertionId: b.assertionId ? String(b.assertionId) : null, reminderId: b.reminderId ? String(b.reminderId) : null, text: String(b.text || '') });
  });
  r('POST', '/api/day/narrate', async ({ res }) => {
    if (!app.settings.get('dayNarration') || !app.ai.configured()) return { narrative: null };
    const day = await app.days.build({ events: await todaysEvents() });
    try { return { narrative: await app.days.narrate(day, app.scheduler.client('chat'), { signal: gone(res) }) }; } catch { return { narrative: null }; }
  });
  r('GET', '/api/review', async ({ query }) => app.reviews.build(Math.max(0, Math.min(52, Number(query.weeks) || 0))));

  // ---- the app lock: a lock screen (not encryption at rest, see src/core/lock.js) ----
  r('GET', '/api/lock', async () => app.lock.status());
  r('POST', '/api/lock/enable', async ({ body }) => app.lock.enable(object(body)));
  r('POST', '/api/lock/minutes', async ({ body }) => app.lock.setMinutes(object(body).minutes, object(body)));
  r('POST', '/api/lock/disable', async ({ body }) => app.lock.disable(object(body)));
  r('POST', '/api/lock/unlock', async ({ body }) => app.lock.unlock(object(body).passphrase));
  r('POST', '/api/lock/lock', async () => app.lock.lock());

  // ---- backups of the database ----
  r('GET', '/api/backup', async () => ({ dir: app.settings.get('backupDir'), backups: app.listBackups().slice(0, 10).map((b) => ({ name: b.name, at: b.at, bytes: b.bytes })) }));
  r('POST', '/api/backup', async () => { const out = await app.backupNow(); return { name: require('node:path').basename(out.file), bytes: out.bytes, kept: out.kept }; });

  // ---- the search index: how much is searchable, and what a question finds (meetings and notes, by words and by meaning) ----
  r('GET', '/api/index', async () => app.chunkIndex.stats());
  r('GET', '/api/retrieve', async ({ query }) => {
    // retrieval is what an AI tool would be handed: only what may reach the AI server in Settings (src/access/grants.js)
    const hits = await app.chunkIndex.search(String(query.q || ''), { limit: Math.max(1, Math.min(30, Number(query.limit) || 8)), allow: app.mayShare });
    return hits.map((h) => ({ ...h, text: h.text.slice(0, 1200) }));
  });

  // ---- the AI-run ledger: what was asked of an AI server and whether it left this computer ----
  // ---- access: accounts, grants, what is kept, what to review (src/access/center.js) ----
  r('GET', '/api/access', async () => app.accessCenter.overview());
  r('DELETE', '/api/access/copies', async () => ({ removed: app.account.removeCopies() }));
  r('POST', '/api/access/notice/dismiss', async () => ({ ok: app.accessCenter.dismissNotice() }));
  r('POST', '/api/access/review/:id', async ({ params }) => { source(params.id); return { ok: app.accessCenter.markReviewed(params.id) }; });
  r('POST', '/api/inbox/access-review/:id/dismiss', async ({ params }) => { source(params.id); return { ok: app.accessCenter.markReviewed(params.id) }; });
  r('POST', '/api/sources/:id/revoke', async ({ params, body }) => { source(params.id); const b = object(body); return app.accessCenter.revoke(params.id, { signOut: !!b.signOut, keepSource: b.keepSource !== false }); });
  r('POST', '/api/access/estimate', async ({ body }) => {
    const { service, config } = object(body);
    const svc = app.sources.services[service];
    if (!svc?.estimate) throw new HttpError(404, 'no estimate for this service');
    if (!svc.ready(app.sources.ctx, object(config || {}))) throw new HttpError(412, `Connect ${service} first.`);
    return svc.estimate(app.sources.ctx, { config: object(config || {}) });
  });
  r('POST', '/api/people/:id/forget', async ({ params }) => app.entities.forget(params.id, { items: app.items }));
  r('DELETE', '/api/blocked-addresses/:address', async ({ params }) => ({ ok: app.items.unblock(decodeURIComponent(params.address)) }));
  // ---- live search: ask the services that allow it, with a short cache; opening a result keeps its body for the grant's retention ----
  r('GET', '/api/live-search', async ({ query }) => app.liveSearch.search(String(query.q || ''), { sourceIds: query.sources ? String(query.sources).split(',') : null, limit: Math.max(1, Math.min(20, Number(query.limit) || 8)), force: query.fresh === '1' }));
  r('POST', '/api/live-search/open', async ({ body }) => { const b = object(body); return app.liveSearch.open(String(b.sourceId || ''), String(b.externalId || '')); });
  r('POST', '/api/items/:id/pin', async ({ params }) => app.items.pin(params.id));
  // ---- one line of events: per person, per project; related mail and messages on a meeting ----
  r('GET', '/api/people/:key/timeline', async ({ params, query }) => { const id = app.entities.find(params.key); if (!id) throw new HttpError(404, 'person not found'); return app.timeline.person(id, { limit: Math.max(1, Math.min(100, Number(query.limit) || 40)) }); });
  r('GET', '/api/projects/:id/timeline', async ({ params }) => app.timeline.project(params.id));
  r('GET', '/api/notes/:id/related', async ({ params }) => app.timeline.related(params.id));
  r('PUT', '/api/notes/:id/related/:itemId', async ({ params, body }) => ({ ok: app.timeline.setLink(params.id, params.itemId, object(body).state ?? null) }));
  // ---- mail: suggest the text of a reply (the AI only if its source allows it), and propose an action on mail (waits in the Inbox) ----
  r('POST', '/api/mail/suggest', async ({ body }) => { const b = object(body); return app.ai.draftReply(String(b.itemId || ''), String(b.instruction || '')); });
  r('POST', '/api/mail/propose', async ({ body }) => {
    const b = object(body);
    const kind = String(b.kind || '');
    if (!kind.startsWith('gmail.')) throw new HttpError(400, 'unknown mail action');
    return app.actions.propose(kind, { itemId: b.itemId, itemIds: Array.isArray(b.itemIds) ? b.itemIds.map(String) : undefined, sourceId: b.sourceId, to: b.to, cc: b.cc, subject: b.subject, body: b.body, add: b.add, remove: b.remove, create: b.create === true, typedRecipients: Array.isArray(b.typedRecipients) ? b.typedRecipients.map(String) : [] }, { origin: b.origin === 'ask' ? 'ask' : 'user', provenance: Array.isArray(b.provenance) ? b.provenance.map(String) : [] });
  });
  // the recap of a meeting, as a message to the people who were in it (a draft or a send, approved in the Inbox)
  r('POST', '/api/notes/:id/propose-recap', async ({ params, body }) => {
    const b = object(body);
    const n = app.notes.get(params.id);
    if (!n) throw new HttpError(404, 'meeting not found');
    const text = [n.summary?.trim() || n.body?.trim() || '', ...(app.knowledge?.actionItems?.({ noteId: params.id }) || []).map((a) => `- ${a.text}`)].filter(Boolean).join('\n\n').trim();
    if (!text) throw new HttpError(409, 'This meeting has no notes to send yet.');
    const to = (Array.isArray(b.to) ? b.to : []).map(String);
    return app.actions.propose(b.send ? 'gmail.send' : 'gmail.draft', { sourceId: b.sourceId, to, subject: b.subject || `Recap: ${n.title || 'our meeting'}`, body: text, typedRecipients: to });
  });
  // post the meeting's summary to Slack: a proposal in the Inbox with the exact message (docs/adr/0011-writes-outside-the-app.md)
  r('GET', '/api/notes/:id/slack', async ({ params }) => {
    const n = app.notes.get(params.id);
    if (!n) throw new HttpError(404, 'meeting not found');
    const src = app.items.sources().filter((s) => s.kind === 'slack' && (s.actions || []).includes('slack.postMeeting'));
    if (!src.length) return { sources: [] };
    const s = src[0];
    const bound = app.projects.rows().flatMap((p) => (app.projects.noteIds(p.id)?.has(n.id) ? app.projects.bindings(p.id).filter((b) => b.kind === 'slack' && b.sourceId === s.id) : []))[0];
    return { sources: src.map((x) => ({ id: x.id, name: x.name })), channel: bound?.selector || '' };
  });
  r('POST', '/api/notes/:id/propose-slack', async ({ params, body }) => {
    const b = object(body);
    return app.actions.propose('slack.postMeeting', { noteId: params.id, sourceId: String(b.sourceId || ''), channel: b.channel ? String(b.channel) : undefined });
  });
  r('GET', '/api/projects/:id/slack-auto', async ({ params }) => { if (!app.projects.get(params.id)) throw new HttpError(404, 'not found'); return { on: app.indexMemo.get(`slack-auto:${params.id}`) === '1' }; });
  r('PUT', '/api/projects/:id/slack-auto', async ({ params, body }) => { if (!app.projects.get(params.id)) throw new HttpError(404, 'not found'); app.indexMemo.set(`slack-auto:${params.id}`, object(body).on === true ? '1' : '0'); return { on: object(body).on === true }; });
  r('GET', '/api/access-log', async ({ query }) => app.accessLog.list({ sourceId: query.source || undefined, limit: Math.max(1, Math.min(500, Number(query.limit) || 100)), q: String(query.q || '').slice(0, 100), before: Number(query.before) || null }));
  r('GET', '/api/ai-runs', async ({ query }) => ({ summary: app.aiRuns.summary(Number(query.days) || 30), runs: app.aiRuns.list(Math.max(1, Math.min(500, Number(query.limit) || 50))) }));
};
