// Projects: a name and the words that belong to it. Meetings, notes, decisions and promises that mention them are gathered here by themselves.
import { S, $, api, t, esc, icon, fail, done, empty, fmtDate, fmtClock, go, confirmDialog, promptDialog, tip } from '../lib.js';

const day = (ms) => fmtDate(ms, { day: 'numeric', month: 'short', year: 'numeric' });
const link = (a) => `<a href="#/note/${a.noteId}?tab=transcript${a.segmentId ? `&seg=${a.segmentId}` : ''}">${icon('quote', 'sm')}${a.startMs != null ? ` ${fmtClock(a.startMs)}` : ''}</a>`;

export async function render(main, { name, parts, alive = () => true }) {
  if (name === 'project' && parts[1]) return page(main, parts[1]);
  const projects = await api('GET', '/api/projects');
  if (!alive()) return;   // the user moved on meanwhile (app.js route())
  main.innerHTML = `<div class="page">
    <div class="page-head"><div><div class="h1row"><h1>${t('Projects')}</h1>${tip(t('A project is a name and the words that belong to it. Meetings, notes, decisions and promises that mention them are gathered here by themselves.'))}</div><div class="sub">${t('Everything about one piece of work, gathered in one place.')}</div></div></div>
    <section class="panel mb"><div class="panel-head"><h3>${icon('plus')} ${t('New project')}</h3></div>
      <form id="pj-form" class="formgrid"><div class="field"><label for="pj-name">${t('Name')}</label><input id="pj-name" autocomplete="off" placeholder="${t('e.g. {x}', { x: 'Orion' })}"></div><div class="field"><label for="pj-kw">${t('Words that belong to it')} <span class="faint">(${t('optional')})</span></label><input id="pj-kw" autocomplete="off" placeholder="${t('e.g. {x}', { x: 'orion, launch plan' })}"><div class="hint">${t('Separated by commas. If you leave it empty, the name is used.')}</div></div></form>
      <div class="row mt-s" style="justify-content:flex-end"><button class="btn primary" data-add disabled>${icon('plus', 'sm')} ${t('Create')}</button></div></section>
    ${projects.length ? `<div class="cards">${projects.map((p) => `<a class="card hover" href="#/project/${p.id}"><div class="strong">${icon('layers')} ${esc(p.name)}</div><div class="small muted">${p.meetings} ${p.meetings === 1 ? t('meeting') : t('meetings')} · ${p.docs} ${t('notes')}${p.openPromises ? ` · ${p.openPromises} ${t('open promises')}` : ''}</div>${p.lastAt ? `<div class="xsmall muted">${t('Last activity')}: ${day(p.lastAt)}</div>` : ''}</a>`).join('')}</div>`
      : `<div class="panel">${empty('layers', t('No projects yet'), t('Make one for something you work on, and everything about it is gathered in one place.'))}</div>`}</div>`;
  // Create is enabled once there is a name; Enter in either field creates it
  main.oninput = (e) => { if (e.target.id === 'pj-name') $('[data-add]', main).disabled = !e.target.value.trim(); };
  // (two text fields and no submit button: the browser would not submit on Enter by itself)
  main.onkeydown = (e) => { if (e.key === 'Enter' && e.target.closest('#pj-form')) { e.preventDefault(); $('[data-add]', main).click(); } };
  main.onclick = async (e) => {
    if (!e.target.closest('[data-add]')) return;
    if (!$('#pj-name', main).value.trim()) { $('#pj-name', main).focus(); return; }
    try { const p = await api('POST', '/api/projects', { name: $('#pj-name', main).value, keywords: $('#pj-kw', main).value }); go(`#/project/${p.id}`); } catch (err) { fail(err); }
  };
}

const KIND_LABEL = { slack: 'Slack channel', repo: 'Repository', folder: 'Folder', notion: 'Notion page', linear: 'Linear team' };
const BINDABLE = { slack: 'slack', github: 'repo', folder: 'folder', obsidian: 'folder', notion: 'notion', linear: 'linear' };
const HINT = { slack: 'Channel name or id', repo: 'owner/name', folder: 'Folder inside the source (empty = all of it)', notion: 'Notion page id', linear: 'Team key, like ENG' };
const bindingsPanel = (p, sources) => {
  const usable = sources.filter((s) => BINDABLE[s.kind]);
  const first = usable[0];
  return `<section class="panel"><div class="panel-head"><h3>${icon('link')} ${t('Where its work lives')}</h3>${tip(t('Point this project at a Slack channel, repository, folder, Notion page or Linear team. Everything already kept from there belongs to the project. This reads nothing new and gives the project no extra access; removing a pointer deletes nothing.'))}</div>
    ${p.bindings.length ? `<ul class="list">${p.bindings.map((b) => `<li>${esc(t(KIND_LABEL[b.kind]))}: <b>${esc(b.selector || t('everything'))}</b> <span class="muted">· ${esc(b.sourceName)}</span> <button class="btn ghost icon" data-unbind="${esc(b.id)}" aria-label="${t('Remove')}">${icon('trash', 'sm')}</button></li>`).join('')}</ul>` : `<div class="small muted">${t('None yet.')}</div>`}
    ${usable.length ? `<div class="formgrid mt-s"><div class="field"><label for="pb-src">${t('Source')}</label><select id="pb-src">${usable.map((s) => `<option value="${esc(s.id)}" data-kind="${BINDABLE[s.kind]}">${esc(s.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="pb-sel">${t('Which part')}</label><input id="pb-sel" autocomplete="off" placeholder="${esc(t(HINT[BINDABLE[first.kind]]))}"></div></div>
      <div class="row mt-s" style="justify-content:flex-end"><button class="btn" data-bind>${icon('plus', 'sm')} ${t('Add')}</button></div>`
    : `<div class="small muted mt-s">${t('Connect a source first (Slack, GitHub, a folder, Notion or Linear).')}</div>`}</section>`;
};

// Keep one marked block of a note up to date (docs/adr/0011-writes-outside-the-app.md). Off until a place is chosen; each update waits in the Inbox.
const NOTE_KINDS = { obsidian: 'obsidian', folder: 'obsidian', notion: 'notion' };
const notePanel = (note, sources) => {
  const opts = sources.filter((s) => NOTE_KINDS[s.kind]);
  const head = `<section class="panel" id="pn-panel"><div class="panel-head"><h3>${icon('edit')} ${t('Keep a note up to date')}</h3>${tip(t("Undertalk can keep one block of a note up to date: meetings, decisions, open promises and people. Only the block between its markers is ever changed, nothing is written until you approve the exact change in the Inbox, and the source's access must allow it."))}</div>`;
  if (note) return `${head}<div class="small">${note.target === 'notion' ? t('Notion page') : t('Note')}: <b>${esc(note.path)}</b></div><div class="row mt-s" style="gap:8px"><button class="btn sm primary" data-pn="propose">${t('Propose an update')}</button><button class="btn sm ghost" data-pn="stop">${t('Stop')}</button></div></section>`;
  if (!opts.length) return `${head}<div class="small muted">${t('Connect an Obsidian vault or Notion first. Off by default.')}</div></section>`;
  return `${head}<div class="field"><label for="pn-src">${t('Where')}</label><select id="pn-src">${opts.map((s) => `<option value="${esc(s.id)}" data-target="${NOTE_KINDS[s.kind]}">${esc(s.name || s.kind)}</option>`).join('')}</select></div>
    <div class="field"><label for="pn-path">${t('Note or page')}</label><input id="pn-path" autocomplete="off" placeholder="${esc(t('Projects/Name.md, or a Notion page link'))}"></div>
    <div class="row mt-s" style="justify-content:flex-end"><button class="btn" data-pn="save">${t('Choose')}</button></div></section>`;
};

async function page(main, id) {
  const [p, sources, note] = await Promise.all([api('GET', `/api/projects/${id}`), api('GET', '/api/sources').catch(() => []), api('GET', `/api/projects/${id}/note`).catch(() => null)]);
  main.innerHTML = `<div class="page">
    <div class="note-top"><button class="btn ghost icon" data-act="back" aria-label="${t('Back')}">${icon('back')}</button><div class="tt"><h1 style="font-size:26px">${esc(p.name)}</h1>
      <div class="note-meta"><span>${icon('hash', 'sm')}${p.keywords.map(esc).join(', ')}</span>${p.lastAt ? `<span>${icon('clock', 'sm')}${t('Last activity')}: ${day(p.lastAt)}</span>` : ''}</div></div>
      <div class="note-actions"><button class="btn" data-act="edit">${icon('edit', 'sm')} ${t('Words')}</button><button class="btn" data-act="archive">${t('Archive')}</button><button class="btn ghost" data-act="delete">${icon('trash', 'sm')}</button></div></div>
    <div class="note-grid"><div class="stack loose">
      <section class="panel"><div class="panel-head"><h3>${icon('check')} ${t('Open promises')}</h3></div>${p.promises.length ? `<ul class="list">${p.promises.map((a) => `<li>${esc(a.text)} <span class="muted">${a.owner.name ? `· ${esc(a.owner.name)} ` : ''}${a.dueAt ? `· ${t('by')} ${fmtDate(a.dueAt, { day: 'numeric', month: 'short' })}` : ''}</span> ${link(a)}</li>`).join('')}</ul>` : `<div class="small muted">${t('None.')}</div>`}</section>
      <section class="panel"><div class="panel-head"><h3>${icon('layers')} ${t('Decisions')}</h3></div>${p.decisions.length ? `<ul class="list">${p.decisions.map((a) => `<li class="${a.state === 'superseded' ? 'muted' : ''}">${a.state === 'superseded' ? `<s>${esc(a.text)}</s>` : esc(a.text)} ${link(a)}</li>`).join('')}</ul>` : `<div class="small muted">${t('None.')}</div>`}</section>
      <section class="panel"><div class="panel-head"><h3>${icon('video')} ${t('Meetings')}</h3></div>${p.meetings.length ? `<ul class="list">${p.meetings.map((n) => `<li><a href="#/note/${n.id}">${esc(n.title || t('Untitled meeting'))}</a> <span class="muted">· ${day(n.startedAt || n.createdAt)}</span>${n.matchedBy === 'binding' ? ` <span class="chip xsmall">${t('bound')}</span>` : ''}</li>`).join('')}</ul>` : `<div class="small muted">${t('None yet.')}</div>`}</section></div>
      <aside class="note-aside"><section class="panel"><div class="panel-head"><h3>${icon('file')} ${t('Notes & files')}</h3></div>${p.docs.length ? `<ul class="list">${p.docs.map((d) => `<li><a href="#/documents/${d.id}">${esc(d.title || t('Untitled'))}</a>${d.matchedBy === 'binding' ? ` <span class="chip xsmall">${t('bound')}</span>` : ''}</li>`).join('')}</ul>` : `<div class="small muted">${t('None yet.')}</div>`}</section>${bindingsPanel(p, sources)}${notePanel(note, sources)}</aside></div></div>`;
  main.onchange = (e) => { if (e.target.id === 'pb-src') { const k = e.target.selectedOptions[0]?.dataset.kind; $('#pb-sel', main).placeholder = t(HINT[k] || ''); } };
  main.onclick = async (e) => {
    const un = e.target.closest('[data-unbind]')?.dataset.unbind;
    if (un) { try { await api('DELETE', `/api/projects/${id}/bindings/${un}`); await page(main, id); } catch (err) { fail(err); } return; }
    if (e.target.closest('[data-bind]')) { try { await api('POST', `/api/projects/${id}/bindings`, { sourceId: $('#pb-src', main).value, selector: $('#pb-sel', main).value }); await page(main, id); } catch (err) { fail(err); } return; }
    const pn = e.target.closest('[data-pn]')?.dataset.pn;
    if (pn) {
      try {
        if (pn === 'save') { const sel = $('#pn-src', main); await api('PUT', `/api/projects/${id}/note`, { target: sel.selectedOptions[0]?.dataset.target, sourceId: sel.value, path: $('#pn-path', main).value }); await page(main, id); }
        else if (pn === 'stop') { await api('DELETE', `/api/projects/${id}/note`); await page(main, id); }
        else if (pn === 'propose') { await api('POST', `/api/projects/${id}/note/propose`); done(t('Waiting in the Inbox: approve it to change the note')); }
      } catch (err) { fail(err); }
      return;
    }
    const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return;
    try {
      if (a === 'back') history.length > 1 ? history.back() : go('#/projects');
      else if (a === 'edit') { const v = await promptDialog(t('Words that belong to it'), p.keywords.join(', '), { hint: t('Separated by commas.') }); if (v != null) { await api('PATCH', `/api/projects/${id}`, { keywords: v }); await page(main, id); } }
      else if (a === 'archive') { await api('PATCH', `/api/projects/${id}`, { archived: true }); done(t('Archived')); go('#/projects'); }
      else if (a === 'delete' && await confirmDialog(t('Delete this project? Your meetings and notes are not touched.'))) { await api('DELETE', `/api/projects/${id}`); go('#/projects'); }
    } catch (err) { fail(err); }
  };
}
