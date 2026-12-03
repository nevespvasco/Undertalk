// "Send to…": action items sent one by one to a task tool (Linear, GitHub issues, a Notion database, an Obsidian tasks note, a webhook).
// Used by the Action items page and a meeting's action list. What each tool needs, and where its tasks go, comes from
// GET /api/task-targets (src/integrations/task-targets.js); the destinations are chosen here, once, and kept in the settings.
import { S, $, api, t, esc, icon, fail, toast, modal, menu, go } from './lib.js';
import { brandIcon } from './brand-icons.js';

const ICON = { linear: 'checksq', github: 'proj', notion: 'doc', obsidian: 'book', webhook: 'webhook' };
// where to connect each one (a tool that is not connected yet)
const CONNECT = { linear: '#/integrations?open=linear', github: '#/sources', notion: '#/integrations?open=notion', obsidian: '#/integrations?open=obsidian', webhook: '#/integrations?open=webhook' };
const NAME = { linear: 'Linear', github: 'GitHub', notion: 'Notion', obsidian: 'Obsidian', webhook: 'Webhook' };

export async function loadTargets() { S.taskTargets = await api('GET', '/api/task-targets').catch(() => []); return S.taskTargets; }

// the badge of an item that was sent: its brand mark and where it went; a link when there is an address
export function sentBadge(a) {
  if (!a.extKind && !a.extUrl) return '';
  const kind = a.extKind || 'linear';
  const mark = brandIcon(kind) || icon(ICON[kind] || 'link', 'sm');
  const label = esc(a.extId || NAME[kind] || kind);
  const tip = esc(t('Sent to {tool}', { tool: NAME[kind] || kind }));
  return a.extUrl ? `<a class="badge accent" href="${esc(a.extUrl)}" target="_blank" rel="noopener noreferrer" title="${tip}">${mark} ${label}</a>` : `<span class="badge accent" title="${tip}">${mark} ${label}</span>`;
}

// The menu under a "Send to…" button. noteId: the meeting; itemIds: only these items (default: every open one not sent yet).
export async function sendMenu(anchor, { noteId, itemIds, onDone } = {}) {
  const targets = S.taskTargets?.length ? S.taskTargets : await loadTargets();
  const hooks = (S.settings?.webhooks || []).filter((w) => w?.id);
  const run = async (target, extra = {}) => {
    try {
      const r = await api('POST', `/api/notes/${noteId}/send`, { target, mode: 'actions', ...(itemIds ? { itemIds } : {}), ...extra });
      toast(t('{n} tasks sent to {tool}', { n: r.sent.length, tool: NAME[target] }), { ok: true });
      onDone?.();
    } catch (err) { fail(err); }
  };
  const items = [{ header: t('Send open items to') }];
  for (const x of targets) {
    if (x.id === 'webhook' && x.ready && hooks.length > 1) { for (const w of hooks) items.push({ label: w.name || 'Webhook', hint: 'Webhook', icon: ICON.webhook, run: () => run('webhook', { webhookId: w.id }) }); continue; }
    if (x.ready) items.push({ label: x.label, hint: x.destination, icon: ICON[x.id], run: () => run(x.id) });
    else if (x.connected && x.id !== 'linear' && x.id !== 'webhook') items.push({ label: `${x.label}…`, hint: t('choose where'), icon: ICON[x.id], run: async () => { if (await openDestinations({ focus: x.id })) { await loadTargets(); await run(x.id); } } });
    else items.push({ label: x.label, hint: x.connected ? t('needs a team') : t('not connected'), icon: ICON[x.id], run: () => go(CONNECT[x.id]) });
  }
  items.push('sep', { label: t('Where tasks go…'), icon: 'settings', run: async () => { if (await openDestinations()) await loadTargets(); } });
  return menu(anchor, items);
}

// The destinations in one dialog: the GitHub repository, the Notion database (and which properties hold the due date and owner), the
// Obsidian note. Resolves true when something was saved.
export function openDestinations({ focus = '' } = {}) {
  const s = S.settings, gh = s.github || {}, nt = s.notion || {}, ob = s.obsidian || {};
  const has = { github: !!gh.token, notion: !!nt.token, obsidian: !!ob.vaultPath };
  const sec = (id, title, inner, missing) => `<section class="stack tight" data-sec="${id}"><div class="strong">${brandIcon(id) || icon(ICON[id], 'sm')} ${title}</div>${has[id] ? inner : `<div class="hint">${missing}</div>`}</section>`;
  return modal({
    title: t('Where tasks go'), wide: true,
    body: `<div class="stack">
      ${sec('github', 'GitHub', `<div class="field"><label for="td-repo">${t('Repository for issues')}</label><input id="td-repo" value="${esc(gh.tasksRepo || '')}" placeholder="owner/name" autocomplete="off" spellcheck="false"><div class="hint">${t('One issue per task. The token needs permission to create issues in it.')}</div></div>`, `${t('Add a GitHub token first.')} <a href="#/sources" data-close>${t('Open GitHub')}</a>`)}
      ${sec('notion', 'Notion', `<div class="field"><label for="td-ndb">${t('Database')}</label><select id="td-ndb"><option value="${esc(nt.tasksDb || '')}">${esc(nt.tasksDbTitle || t('Loading…'))}</option></select></div>
        <div class="formgrid"><div class="field"><label for="td-ndue">${t('Due date property')}</label><select id="td-ndue"><option value="">${t('— none —')}</option></select></div><div class="field"><label for="td-nown">${t('Owner property')}</label><select id="td-nown"><option value="">${t('— none —')}</option></select></div></div>
        <div class="hint">${t('One row per task. The status is left to the database’s own default.')}</div>`, `${t('Connect Notion first.')} <a href="#/integrations?open=notion" data-close>${t('Open Notion')}</a>`)}
      ${sec('obsidian', 'Obsidian', `<div class="field"><label for="td-note">${t('Note for tasks')}</label><input id="td-note" value="${esc(ob.tasksNote || '')}" placeholder="${esc(`${ob.folder ? `${ob.folder}/` : ''}Tasks.md`)}" autocomplete="off" spellcheck="false"><div class="hint">${t('Tasks are added under the meeting’s heading, as checkboxes. Nothing already in the note is changed.')}</div></div>`, `${t('Choose your vault first.')} <a href="#/integrations?open=obsidian" data-close>${t('Open Obsidian')}</a>`)}
      <div class="small" id="td-msg" style="color:var(--danger)"></div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel')}</button><button class="btn primary" data-ok>${t('Save')}</button>`,
    onMount: (d, close) => {
      const msg = (m) => { $('#td-msg', d).textContent = m; };
      const opt = (v, text, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(text)}</option>`;
      const props = async () => {
        const id = $('#td-ndb', d).value;
        const keep = nt.tasksMap || {};
        if (!id) return;
        try {
          const db = await api('GET', `/api/notion/databases/${id}`);
          const pick = (types, cur) => `<option value="">${t('— none —')}</option>${db.properties.filter((p) => types.includes(p.type)).map((p) => opt(p.name, p.name, p.name === cur)).join('')}`;
          $('#td-ndue', d).innerHTML = pick(['date'], keep.due);
          $('#td-nown', d).innerHTML = pick(['rich_text', 'select'], keep.owner);
        } catch (e) { msg(e.message); }
      };
      if (has.notion) {
        api('GET', '/api/notion/databases').then((dbs) => {
          const sel = $('#td-ndb', d);
          sel.innerHTML = `<option value="">${t('Choose a database')}</option>${dbs.map((x) => opt(x.id, x.title || t('Untitled'), x.id === nt.tasksDb)).join('')}`;
          return props();
        }).catch((e) => msg(e.message));
        $('#td-ndb', d).onchange = props;
      }
      if (focus) d.querySelector(`[data-sec="${focus}"] input, [data-sec="${focus}"] select`)?.focus();
      $('[data-ok]', d).onclick = async () => {
        try {
          const patch = {};
          if (has.github) {
            const repo = $('#td-repo', d).value.trim();
            if (repo && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return msg(t('Write the repository like owner/name.'));
            if (repo !== (gh.tasksRepo || '')) patch.github = { ...gh, tasksRepo: repo };
          }
          if (has.notion) {
            const sel = $('#td-ndb', d), db = sel.value;
            const map = { due: $('#td-ndue', d).value, owner: $('#td-nown', d).value };
            if (db !== (nt.tasksDb || '') || map.due !== (nt.tasksMap?.due || '') || map.owner !== (nt.tasksMap?.owner || '')) patch.notion = { ...nt, tasksDb: db, tasksDbTitle: db ? sel.selectedOptions[0]?.textContent || '' : '', tasksMap: map };
          }
          if (has.obsidian) {
            const note = $('#td-note', d).value.trim();
            if (note && !/\.md$/i.test(note)) return msg(t('The note must be a Markdown file, like Tasks.md.'));
            if (note !== (ob.tasksNote || '')) patch.obsidian = { ...ob, tasksNote: note };
          }
          if (Object.keys(patch).length) S.settings = await api('PUT', '/api/settings', patch);
          close(true);
        } catch (e) { msg(e.message); }
      };
    },
  });
}
