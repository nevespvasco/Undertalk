'use strict';
// Sends meetings to other tools (Notion, Obsidian, Linear, webhooks) and brings material back in.
// Clients are built from settings on every call so a changed token takes effect immediately.
const { NotionClient } = require('./notion');
const { LinearClient } = require('./linear');
const { ObsidianVault } = require('./obsidian');
const { postWebhook } = require('./webhook');
const { isLanguage } = require('../llm/languages');
const { toMarkdown } = require('../knowledge/meeting');
const { ideaToMarkdown, noteName, searchWords } = require('./ideas-export');
const taskTargets = require('./task-targets');

const err = (message, status = 400, code) => Object.assign(new Error(message), { status, code });

class Integrations {
  constructor({ app, fetchImpl = globalThis.fetch }) { this.app = app; this.fetch = fetchImpl; }

  get settings() { return this.app.settings; }

  notion() { const c = this.settings.get('notion'); if (!c.token) throw err('Connect Notion first: add an integration token in Integrations.', 412, 'not-configured'); return new NotionClient({ token: c.token, fetchImpl: this.fetch }); }
  linear() { const c = this.settings.get('linear'); if (!c.apiKey) throw err('Connect Linear first: add a personal API key in Integrations.', 412, 'not-configured'); return new LinearClient({ apiKey: c.apiKey, fetchImpl: this.fetch }); }
  obsidian() { const c = this.settings.get('obsidian'); if (!c.vaultPath) throw err('Choose your Obsidian vault folder in Integrations first.', 412, 'not-configured'); return new ObsidianVault({ vaultPath: c.vaultPath, folder: c.folder, transcript: c.transcript }); }

  // Discord without a bot: what the card shows (the call is only how many people are in it, and its name)
  discordRpcStatus() {
    const c = this.settings.get('discordRpc');
    const st = this.app.discordRpc?.status() || { state: 'off', detail: '', call: null };
    return { configured: !!(c.clientId && c.clientSecret), enabled: c.enabled, authorised: !!c.accessToken, clientId: c.clientId, state: st.state, detail: st.detail, user: st.user ? st.user.name : null, call: st.call ? { id: st.call.id, name: st.call.name, people: st.call.people.length } : null };
  }

  status() {
    const s = this.settings;
    const g = s.get('google');
    return {
      notion: { configured: !!s.get('notion').token, parentId: s.get('notion').parentId, parentTitle: s.get('notion').parentTitle, parentKind: s.get('notion').parentKind, autoExport: s.get('notion').autoExport },
      linear: { configured: !!s.get('linear').apiKey, teamId: s.get('linear').teamId, teamName: s.get('linear').teamName },
      obsidian: { configured: !!s.get('obsidian').vaultPath, ...s.get('obsidian') },
      // builtIn: this build ships a Google client, so "Sign in" needs no keys; clientId is only the person's own client
      google: { configured: !!g.clientId || !!this.app.google?.hasBuiltInClient?.(), builtIn: !!this.app.google?.hasBuiltInClient?.(), connected: !!g.refreshToken, email: g.email, calendars: g.calendars, gmail: !!g.gmail },
      webhooks: s.publicView().webhooks,
      discordRpc: this.discordRpcStatus(),
      discord: { configured: !!s.get('discord').token, enabled: s.get('discord').enabled, userId: s.get('discord').userId, guildId: s.get('discord').guildId, channelId: s.get('discord').channelId, call: this.app.discord?.status() || { joined: false } },
    };
  }

  async test(kind) {
    if (kind === 'notion') return { ok: true, ...(await this.notion().me()) };
    if (kind === 'linear') { const l = this.linear(); const [viewer, teams] = await Promise.all([l.viewer(), l.teams()]); return { ok: true, viewer, teams }; }
    if (kind === 'obsidian') return this.obsidian().check();
    if (kind === 'discord') {
      if (this.app.recording.status().active) throw err('Stop the recording first: the test joins your call by itself.', 409, 'busy');
      try { return await this.app.discord.probe(); } finally { this.app.discord.leave(); }
    }
    throw err('unknown integration');
  }

  // Which task tools are set up, and where each one writes: the "Send to…" menu of the Action items page.
  taskTargets() { return taskTargets.status(this.settings); }

  // The open action items of a meeting that were not sent yet, one task each in the chosen tool (src/integrations/task-targets.js). Each item
  // remembers where it went as soon as it is sent, so when one fails the earlier ones stay marked and a second click sends only the rest.
  async sendActions(noteId, m, { target, webhookId, teamId, itemIds } = {}) {
    const def = taskTargets.TARGETS[target];
    if (!def) throw err('unknown target');
    const { app } = this;
    def.check(this, { webhookId, teamId });
    const items = app.knowledge.actionItems({ noteId }).filter((a) => !a.done && !a.extKind && !a.extUrl && (!itemIds || itemIds.includes(a.id)));
    if (!items.length) throw err('There are no open action items to send.', 400, 'nothing');
    const sent = [];
    const onItem = (item, { id, url, title }) => {
      app.knowledge.updateAction(item.id, { ext: { kind: target, id, url } });
      if (url) { try { app.knowledge.addLink(noteId, { kind: ['linear', 'notion', 'obsidian'].includes(target) ? target : 'url', ref: id, url, title: title || id }); } catch { /* a link is a convenience: the task is sent */ } }
      sent.push({ itemId: item.id, id, url });
    };
    const extra = await def.send(this, items, m, onItem, { webhookId, teamId });
    return { target, sent, ...extra };
  }

  // ---- out ----
  async send(noteId, { target, webhookId, teamId, mode = 'issue', transcript, itemIds, lang, translation } = {}) {
    const { app } = this;
    const m = app.meeting(noteId, lang && ['translation', 'both'].includes(translation) && isLanguage(lang) ? { lang, mode: translation } : undefined);   // with its translation, when asked
    if (!m) throw err('note not found', 404);
    // a meeting whose source keeps it on this computer is not sent to another service (the 'export' grant). The Obsidian vault too:
    // it is a folder here, but vaults are often synced elsewhere
    const src = app.items?.sourceOfNote?.(noteId);
    if (src && !app.access.may('export', 'source', src, { item: app.items.forNote?.(noteId) })) throw err('This meeting comes from a source you keep on this computer, so it is not sent to other services. Change what that source allows in Access.', 403, 'local-only');
    const link = (l) => app.knowledge.addLink(noteId, l);
    if (mode === 'actions') return this.sendActions(noteId, m, { target, webhookId, teamId, itemIds });
    if (target === 'notion') {
      const c = this.settings.get('notion');
      if (!c.parentId) throw err('Pick a Notion page or database to export into (Integrations → Notion).', 412, 'no-parent');
      const page = await this.notion().createPage({ parentId: c.parentId, parentKind: c.parentKind, title: m.title, markdown: toMarkdown(m, { transcript: transcript ?? false }).replace(/^# .*\n+/, ''), icon: '🎙️' });
      return { target, url: page.url, link: link({ kind: 'notion', ref: page.id, url: page.url, title: `Notion: ${m.title}` }) };
    }
    if (target === 'obsidian') {
      const r = this.obsidian().writeNote(m);
      return { target, path: r.path, url: r.uri, link: link({ kind: 'obsidian', ref: r.relPath, url: r.uri, title: `Obsidian: ${r.relPath}` }) };
    }
    if (target === 'linear') {
      const cfg = this.settings.get('linear');
      const team = teamId || cfg.teamId;
      if (!team) throw err('Pick a Linear team (Integrations → Linear).', 412, 'no-team');
      const issue = await this.linear().createIssue({ teamId: team, title: m.title.slice(0, 250), description: toMarkdown(m, { transcript: false }).replace(/^# .*\n+/, '') });
      return { target, url: issue.url, issues: [issue], link: link({ kind: 'linear', ref: issue.identifier, url: issue.url, title: `${issue.identifier} ${issue.title}` }) };
    }
    if (target === 'webhook') {
      const hook = this.settings.get('webhooks').find((w) => w.id === webhookId);
      if (!hook) throw err('webhook not found', 404);
      const r = await postWebhook({ url: hook.url, secret: hook.secret, fetchImpl: this.fetch, payload: { event: 'meeting.exported', meeting: { ...m, markdown: toMarkdown(m, { transcript: transcript ?? true }) } } });
      return { target, status: r.status };
    }
    throw err('unknown target');
  }

  // ---- ideas to the vault (docs/adr/0016-ideas-to-obsidian.md) ----
  // Writing into the vault is an outside-the-app write: off until switched on, only into the folder the person chose, and each idea only
  // where its source allows (`can(source, 'export')`: an idea from a private Slack source stays here until that source allows export).
  ideasVault() {
    const c = this.settings.get('obsidian');
    if (!c.vaultPath) throw err('Choose your Obsidian vault folder in Integrations first.', 412, 'not-configured');
    if (!c.ideasExport) throw err('Exporting ideas to Obsidian is off. Switch it on in Integrations → Obsidian.', 403, 'off');
    if (!c.ideasFolder) throw err('Choose the folder for ideas in your vault first (Integrations → Obsidian).', 412, 'no-folder');
    return { vault: this.obsidian(), folder: c.ideasFolder, auto: !!c.ideasAuto };
  }

  // Why this idea may not be written now, or null.
  ideaRefusal(idea) {
    if (!idea.sourceRef && !idea.sourceId) return null;                              // your own words: typed, spoken
    const src = idea.sourceId && this.app.items?.source(idea.sourceId);
    if (!src) return 'its source is gone';
    if (!this.app.access.may('export', 'source', src)) return 'it comes from a source you keep on this computer (change what it allows in Access)';
    if (!this.app.ideas.visible(idea)) return 'its source no longer allows reading it';
    return null;
  }

  // The links an idea carries into the vault: its project, topic, author, earlier ideas in its group and earlier meetings with the same words.
  ideaContext(idea, index) {
    const { app } = this;
    const ctx = { fileOf: (g) => (index.get(g.id) ? require('node:path').basename(index.get(g.id)).replace(/\.md$/i, '') : noteName(g)) };
    if (idea.projectId) ctx.project = app.projects.get(idea.projectId)?.name;
    if (idea.topicId) ctx.topic = app.db.prepare('SELECT name FROM topics WHERE id = ?').get(idea.topicId)?.name;
    if (idea.personId) ctx.person = app.knowledge.entities.summary(idea.personId)?.name;
    if (idea.groupId) ctx.group = (app.ideas.group(idea.groupId)?.ideas || []).filter((g) => g.id !== idea.id && g.createdAt < idea.createdAt && !this.ideaRefusal(g));
    const q = searchWords(idea.text);
    ctx.meetings = !q ? [] : app.notes.search(q, 8, { any: true }).map((h) => h.note)
      .filter((n) => (n.startedAt || n.createdAt) < idea.createdAt)
      .filter((n) => { const s = app.items?.sourceOfNote?.(n.id); return !s || app.access.may('export', 'source', s, { item: app.items.forNote?.(n.id) }); })
      .slice(0, 5).map((n) => ({ title: n.title || 'Untitled', startedAt: n.startedAt || n.createdAt }));
    return ctx;
  }

  // Write these ideas ({ ids } or { all: true } for every open and promoted one) as notes, updating the ones written before.
  // auto: only your own words are written without being asked; the rest waits for you to export it.
  exportIdeas({ ids = null, all = false, auto = false } = {}) {
    const { vault, folder } = this.ideasVault();
    const list = all ? this.app.ideas.list({ limit: 1000 }) : [].concat(ids || []).map((id) => this.app.ideas.must(id));
    const root = vault.root(), dir = vault.resolve(folder, root);
    const index = vault.ideaIndex(dir);
    const out = { exported: [], skipped: [] };
    for (const idea of list) {
      const why = this.ideaRefusal(idea) || (auto && (idea.sourceRef || !['typed', 'voice'].includes(idea.origin)) ? 'it is not in your own words: export it yourself' : null);
      if (why) { out.skipped.push({ id: idea.id, reason: why }); continue; }
      const r = vault.writeIdea(idea, ideaToMarkdown(idea, this.ideaContext(idea, index)), { folder, index });
      out.exported.push({ id: idea.id, relPath: r.relPath, url: r.uri });
    }
    if (!auto && !all && ids && out.skipped.length && !out.exported.length && [].concat(ids).length === 1) throw err(`This idea was not written to Obsidian: ${out.skipped[0].reason}.`, 403, 'local-only');
    return out;
  }

  // "Keep up to date": one idea changed. Same switches and the same grants as exportIdeas; quiet when it is off (this runs for every change).
  async autoExportIdea(id) {
    const c = this.settings.get('obsidian');
    if (!c.vaultPath || !c.ideasExport || !c.ideasFolder || !c.ideasAuto) return null;
    if (!this.app.ideas.get(id)) return null;
    try { return this.exportIdeas({ ids: [id], auto: true }); } catch (e) { this.app.bus.publish('export.failed', { target: 'obsidian', message: e.message }); return null; }
  }

  // Background exports configured as automatic (after a meeting is enhanced).
  async autoExport(noteId) {
    const done = [];
    const s = this.settings;
    const tryIt = async (opts) => { try { done.push(await this.send(noteId, opts)); } catch (e) { this.app.bus.publish('export.failed', { noteId, target: opts.target, message: e.message }); } };
    if (s.get('obsidian').autoExport && s.get('obsidian').vaultPath) await tryIt({ target: 'obsidian' });
    if (s.get('notion').autoExport && s.get('notion').token && s.get('notion').parentId) await tryIt({ target: 'notion' });
    for (const w of s.get('webhooks').filter((x) => x.auto)) await tryIt({ target: 'webhook', webhookId: w.id });
    if (done.length) this.app.bus.publish('export.done', { noteId, targets: done.map((d) => d.target) });
    return done;
  }

  // ---- in ----
  async importNotion(pageIds, { folderId } = {}) {
    const n = this.notion();
    const out = [];
    for (const id of pageIds.slice(0, 50)) {
      const p = await n.pageToMarkdown(id);
      out.push(this.app.importer.importMarkdown(`# ${p.title}\n\n${p.markdown}`, { title: p.title, date: Date.parse(p.createdTime) || null, source: 'notion', sourceRef: p.id, folderId, link: { kind: 'notion', ref: p.id, url: p.url, title: `Notion: ${p.title}` } }));
    }
    return out;
  }

  importObsidian(paths, { folderId } = {}) {
    const v = this.obsidian();
    const vault = require('node:path').basename(this.settings.get('obsidian').vaultPath);
    return paths.slice(0, 200).map((rel) => {
      const r = v.readNote(rel);
      const fm = r.frontmatter || {};
      const md = `---\n${Object.entries(fm).map(([k, val]) => `${k}: ${Array.isArray(val) ? `[${val.join(', ')}]` : val}`).join('\n')}\n---\n# ${r.title}\n\n${r.body.replace(/^# .*\n+/, '')}`;
      const uri = `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(rel.replace(/\.md$/i, ''))}`;
      return this.app.importer.importMarkdown(md, { title: r.title, date: Date.parse(fm.date) || r.mtime || null, source: 'obsidian', sourceRef: rel, folderId, link: { kind: 'obsidian', ref: rel, url: uri, title: `Obsidian: ${rel}` } });
    });
  }

  async importLinear(ids, { folderId } = {}) {
    const l = this.linear();
    const out = [];
    for (const id of ids.slice(0, 50)) {
      const i = await l.issue(id);
      const md = `# ${i.identifier} ${i.title}\n\n${i.description || ''}\n\n${(i.comments || []).length ? `## Discussion\n\n${i.comments.map((c) => `- **${c.user || 'Someone'}** (${String(c.createdAt).slice(0, 10)}): ${c.body.replace(/\n+/g, ' ')}`).join('\n')}` : ''}`;
      out.push(this.app.importer.importMarkdown(md, { title: `${i.identifier} ${i.title}`, source: 'linear', sourceRef: i.identifier, folderId, link: { kind: 'linear', ref: i.identifier, url: i.url, title: `${i.identifier} ${i.title}` } }));
    }
    return out;
  }
}

module.exports = { Integrations };
