'use strict';
// Where an action item can be sent as a task (docs/adr/0030-action-item-targets.md): Linear, GitHub issues, a Notion database, a tasks note
// in an Obsidian vault, or a webhook. Only ever on a click ("Send to…" on the Action items page or a meeting): nothing here runs by itself.
// Every target answers the same four things:
//   connected(settings)   is the tool itself connected (a token, a vault, a webhook)?
//   ready(settings)       is it set up, destination included?
//   destination(settings) in words: "acme/tasks", "Tasks", "Meetings/Tasks.md"
//   check(ctx, opts)      throws a clear refusal (412) when something is missing
//   send(ctx, items, m, onItem, opts)  one task per item; onItem(item, { id, url }) after each one, so what was already sent stays marked
//                                      when a later one fails. `ctx` is the Integrations service, `m` the meeting.
// The caller (Integrations.sendActions) does the grant check, picks the open items that were not sent yet, marks them and links them.
const { request } = require('../connectors/http');
const { postWebhook } = require('./webhook');
const { actionItemsToIssues } = require('./linear');
const { meetingDate, ymd } = require('./format');

const err = (message, status = 400, code) => Object.assign(new Error(message), { status, code });
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// "From meeting “Q4 planning” on 2026-11-24", plus who and when, as the lines a task carries
function context(m, item) {
  const d = meetingDate(m || {});
  const lines = [`From meeting “${oneLine(m?.title) || 'Untitled'}”${d ? ` on ${ymd(d)}` : ''}`];
  if (item.owner) lines.push(`Owner: ${oneLine(item.owner)}`);
  if (item.due) lines.push(`Due: ${oneLine(item.due)}`);
  return lines;
}

const TARGETS = {
  linear: {
    label: 'Linear',
    connected: (s) => !!s.get('linear').apiKey,
    ready: (s) => !!s.get('linear').apiKey && !!s.get('linear').teamId,
    destination: (s) => s.get('linear').teamName || s.get('linear').teamId || '',
    check(ctx, { teamId } = {}) {
      ctx.linear();   // "Connect Linear first" when there is no key
      if (!(teamId || ctx.settings.get('linear').teamId)) throw err('Pick a Linear team (Integrations → Linear).', 412, 'no-team');
    },
    async send(ctx, items, m, onItem, { teamId } = {}) {
      const l = ctx.linear();
      const team = teamId || ctx.settings.get('linear').teamId;
      const users = await l.users().catch(() => []);
      const inputs = actionItemsToIssues({ ...m, actionItems: items.map((a) => ({ text: a.text, owner: a.owner, due: a.due, done: false })) }, { teamId: team, users });
      const made = [];
      for (let i = 0; i < inputs.length; i++) {
        const issue = await l.createIssue(inputs[i]);
        made.push(issue);
        onItem(items[i], { id: issue.identifier, url: issue.url, title: `${issue.identifier} ${issue.title}` });
      }
      return { issues: made };
    },
  },

  github: {
    label: 'GitHub',
    connected: (s) => !!s.get('github').token,
    ready: (s) => !!s.get('github').token && REPO.test(s.get('github').tasksRepo || ''),
    destination: (s) => s.get('github').tasksRepo || '',
    check(ctx) {
      const c = ctx.settings.get('github');
      if (!c.token) throw err('Connect GitHub first: add a personal access token in Integrations.', 412, 'not-configured');
      if (!REPO.test(c.tasksRepo || '')) throw err('Choose the repository the issues go to, like owner/name (Action items → Send to → GitHub).', 412, 'no-destination');
    },
    async send(ctx, items, m, onItem) {
      const { token, tasksRepo } = ctx.settings.get('github');
      for (const item of items) {
        const res = await request(`https://api.github.com/repos/${tasksRepo}/issues`, {
          service: 'GitHub', method: 'POST', fetchImpl: ctx.fetch,
          headers: { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', Accept: 'application/vnd.github+json', 'User-Agent': 'Undertalk', 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ title: oneLine(item.text).slice(0, 250), body: context(m, item).join('\n\n') }),
        });
        onItem(item, { id: `${tasksRepo}#${res.json?.number ?? ''}`, url: res.json?.html_url || '', title: `GitHub ${tasksRepo}#${res.json?.number ?? ''} ${oneLine(item.text)}` });
      }
      return {};
    },
  },

  // a row in the database the person chose. Only the title, a due date and an owner (as text) are filled, and only where the database
  // has a property of that kind; the status is left to the database's own default. This is a write path of its own: the Notion database
  // that is FOLLOWED as a source (src/connectors/notion-db.js) stays read-only.
  notion: {
    label: 'Notion',
    connected: (s) => !!s.get('notion').token,
    ready: (s) => !!s.get('notion').token && !!s.get('notion').tasksDb,
    destination: (s) => s.get('notion').tasksDbTitle || s.get('notion').tasksDb || '',
    check(ctx) {
      ctx.notion();
      if (!ctx.settings.get('notion').tasksDb) throw err('Choose the Notion database the tasks go to (Action items → Send to → Notion).', 412, 'no-destination');
    },
    async send(ctx, items, m, onItem) {
      const c = ctx.settings.get('notion');
      const client = ctx.notion();
      const schema = (await client.database(c.tasksDb))?.properties || {};
      const map = c.tasksMap && typeof c.tasksMap === 'object' ? c.tasksMap : {};
      const prop = (name, ...types) => (name && types.includes(schema[name]?.type) ? name : null);
      const dueProp = prop(map.due, 'date'), ownerProp = prop(map.owner, 'rich_text', 'select');
      for (const item of items) {
        const properties = {};
        if (dueProp && ISO_DAY.test(item.due || '')) properties[dueProp] = { date: { start: item.due } };
        if (ownerProp && oneLine(item.owner)) properties[ownerProp] = schema[ownerProp].type === 'select' ? { select: { name: oneLine(item.owner).replace(/,/g, ' ').slice(0, 100) } } : { rich_text: [{ type: 'text', text: { content: oneLine(item.owner).slice(0, 2000) } }] };
        const page = await client.createPage({ parentId: c.tasksDb, parentKind: 'database', title: oneLine(item.text).slice(0, 200), markdown: context(m, item).join('\n\n'), properties });
        onItem(item, { id: page.id, url: page.url, title: `Notion: ${oneLine(item.text)}` });
      }
      return {};
    },
  },

  // lines appended under the meeting's heading in one note (default: Tasks.md in the meetings folder), as plain checkboxes that the Tasks
  // plugin also understands. Nothing is replaced; the rest of the file is kept as it is (ObsidianVault.appendTasks).
  obsidian: {
    label: 'Obsidian',
    connected: (s) => !!s.get('obsidian').vaultPath,
    ready: (s) => !!s.get('obsidian').vaultPath,
    destination: (s) => notePath(s.get('obsidian')),
    check(ctx) { ctx.obsidian(); },
    async send(ctx, items, m, onItem) {
      const cfg = ctx.settings.get('obsidian');
      const d = meetingDate(m || {});
      const lines = items.map((a) => `- [ ] ${oneLine(a.text)}${a.owner ? ` (${oneLine(a.owner)})` : ''}${ISO_DAY.test(a.due || '') ? ` 📅 ${a.due}` : a.due ? ` (${oneLine(a.due)})` : ''}`);
      let r;
      try { r = ctx.obsidian().appendTasks(notePath(cfg), { heading: `${oneLine(m?.title) || 'Untitled'}${d ? ` — ${ymd(d)}` : ''}`, lines }); } catch (e) { throw err(e.message, 400); }
      for (const item of items) onItem(item, { id: r.relPath, url: r.uri, title: `Obsidian: ${r.relPath}` });
      return { path: r.path };
    },
  },

  // one post with every item (signed when the webhook has a secret). There is no address to link to, so the item only remembers which
  // webhook took it.
  webhook: {
    label: 'Webhook',
    connected: (s) => s.get('webhooks').length > 0,
    ready: (s) => s.get('webhooks').length > 0,
    destination: (s) => { const w = s.get('webhooks'); return w.length === 1 ? w[0].name : w.length ? `${w.length} webhooks` : ''; },
    check(ctx, { webhookId } = {}) { hookFor(ctx, webhookId); },
    async send(ctx, items, m, onItem, { webhookId } = {}) {
      const hook = hookFor(ctx, webhookId);
      const r = await postWebhook({ url: hook.url, secret: hook.secret, fetchImpl: ctx.fetch, payload: { event: 'actions.exported', meeting: { id: m?.id, title: m?.title || '' }, items: items.map((a) => ({ id: a.id, text: a.text, owner: a.owner, due: a.due })) } });
      for (const item of items) onItem(item, { id: hook.name, url: null, title: '' });
      return { status: r.status };
    },
  },
};

const notePath = (c) => String(c.tasksNote || '').trim() || `${String(c.folder || '').replace(/^\/+|\/+$/g, '')}${c.folder ? '/' : ''}Tasks.md`;

function hookFor(ctx, id) {
  const hooks = ctx.settings.get('webhooks');
  if (!hooks.length) throw err('Add a webhook first (Integrations → Webhooks).', 412, 'no-destination');
  const hook = id ? hooks.find((w) => w.id === id) : hooks.length === 1 ? hooks[0] : null;
  if (!hook) throw err(id ? 'webhook not found' : 'Choose which webhook gets the tasks.', id ? 404 : 400);
  return hook;
}

// [{ id, label, connected, ready, destination }] for the "Send to…" menu
function status(settings) {
  return Object.entries(TARGETS).map(([id, t]) => ({ id, label: t.label, connected: !!t.connected(settings), ready: !!t.ready(settings), destination: t.destination(settings) }));
}

module.exports = { TARGETS, status, notePath };
