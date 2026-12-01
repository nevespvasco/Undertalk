// Ideas: your own short notes in one list. Quick-add at the top; link each to a project or topic, promote it to a task or a project, or drop it.
// Stored on this computer only (docs/adr/0005-ideas.md): nothing here is sent to an AI.
import { S, $, api, t, esc, icon, fail, done, empty, fmtDate, go, confirmDialog, promptDialog, tip } from '../lib.js';

const ORIGIN = { typed: 'Typed', voice: 'Voice', slack: 'Slack', meeting: 'Meeting' };
const opts = (list, current, none) => `<option value="">${esc(none)}</option>${list.map((x) => `<option value="${esc(x.id)}"${x.id === current ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}`;

export async function render(main, { params, alive = () => true }) {
  const query = Object.fromEntries(params instanceof URLSearchParams ? params : Object.entries(params || {}));
  const show = query.show === 'dropped' ? 'dropped' : query.show === 'promoted' ? 'promoted' : '';
  const [ideas, projects, topics, grouping] = await Promise.all([api('GET', `/api/ideas${show ? `?status=${show}` : ''}`), api('GET', '/api/projects'), api('GET', '/api/topics?limit=200').catch(() => []), show ? null : api('GET', '/api/ideas/groups').catch(() => null)]);
  if (!alive()) return;
  const ob = S.settings.obsidian || {}, canExport = !!(ob.vaultPath && ob.ideasExport && ob.ideasFolder);
  const card = (i) => `<li class="card idea" data-id="${esc(i.id)}"><div class="idea-text">${esc(i.text)}</div>
    ${i.sourceContext ? `<div class="small muted" style="margin-top:4px">${t('In a thread')}: ${esc(i.sourceContext)}</div>` : ''}
    <div class="row small muted" style="gap:8px;flex-wrap:wrap;align-items:center"><span>${t(ORIGIN[i.origin] || 'Typed')}</span>${i.sourceApp ? `<span title="${esc(i.sourceApp)}">· ${esc(i.sourceApp)}</span>` : ''}<span>· ${fmtDate(i.createdAt, { day: 'numeric', month: 'short' })}</span>
      ${i.sourceUri ? `<a href="${esc(i.sourceUri)}" target="_blank" rel="noopener noreferrer">${t('Open in Slack')}${i.sourceLabel ? ` ${esc(i.sourceLabel)}` : ''}</a>` : ''}
      ${i.personId ? `<a href="#/person/${esc(i.personId)}">${t('From')} ${esc(i.personName || t('a person'))}</a>` : ''}
      ${i.sourceState === 'reaction-removed' ? `<span class="badge" title="${t('You took the reaction off the message. The idea stays.')}">${t('Reaction removed')}</span>` : ''}
      ${i.status === 'promoted' ? `<span>· ${t('Promoted to')} ${i.promotedKind === 'project' ? `<a href="#/project/${esc(i.promotedTo)}">${t('a project')}</a>` : t('a task')}</span>` : ''}
      <select data-link="projectId" aria-label="${t('Project')}">${opts(projects, i.projectId, t('No project'))}</select>
      <select data-link="topicId" aria-label="${t('Topic')}">${opts(topics, i.topicId, t('No topic'))}</select></div>
    <div class="row mt-s" style="gap:6px">
      ${i.status === 'open' ? `<button class="btn" data-act="task">${t('Make a task')}</button><button class="btn" data-act="project">${t('Make a project')}</button>` : ''}
      ${i.status === 'dropped' ? `<button class="btn" data-act="reopen">${t('Reopen')}</button>` : `<button class="btn" data-act="edit">${icon('edit', 'sm')} ${t('Edit')}</button>`}
      ${canExport ? `<button class="btn ghost" data-act="obsidian" title="${t('Write this idea as a note in your Obsidian vault')}">${t('To Obsidian')}</button>` : ''}
      ${i.status !== 'dropped' ? `<button class="btn ghost" data-act="drop">${t('Archive')}</button>` : ''}<button class="btn ghost" data-act="delete" aria-label="${t('Delete')}">${icon('trash', 'sm')}</button></div></li>`;
  // groups of alike ideas: suggested ones can be accepted or dismissed, accepted ones show how many times the idea came up and can be split
  const brief = (i) => `<li><span>${esc(i.text)}</span> <span class="muted small">· ${fmtDate(i.createdAt, { day: 'numeric', month: 'short' })}</span>`;
  const groupsPanel = grouping && (grouping.suggestions.length || grouping.groups.length) ? `<section class="panel mb"><div class="panel-head"><h3>${icon('layers')} ${t('Ideas that say the same thing')}</h3>${tip(t('Suggested from the words in your ideas (or by meaning, when an embedding model runs on this computer). Nothing is grouped until you accept it.'))}</div>
    ${grouping.suggestions.map((s) => `<div class="card" data-suggest="${esc(s.ideaIds.join(','))}"><div class="strong">${esc(s.title)} <span class="badge">${t('{n} ideas', { n: s.ideas.length })}</span> <span class="muted small">${t('suggested')}</span></div><ul class="small">${s.ideas.map(brief).map((x) => `${x}</li>`).join('')}</ul>
      <div class="row" style="gap:6px"><button class="btn primary" data-gact="accept">${t('Group them')}</button><button class="btn ghost" data-gact="dismiss">${t('Not the same')}</button></div></div>`).join('')}
    ${grouping.groups.map((g) => `<div class="card" data-group="${esc(g.id)}"><div class="strong">${esc(g.title)} <span class="badge ok">${t('{n} mentions', { n: g.mentions })}</span> <button class="btn xs ghost" data-gact="rename">${icon('edit', 'sm')}</button></div><ul class="small">${g.ideas.map((i) => `${brief(i)} <button class="btn xs ghost" data-gact="split" data-idea="${esc(i.id)}">${t('Take out')}</button></li>`).join('')}</ul></div>`).join('')}</section>` : '';
  const tab = (v, label) => `<a class="btn${show === v ? ' primary' : ''}" href="#/ideas${v ? `?show=${v}` : ''}">${t(label)}</a>`;
  main.innerHTML = `<div class="page">
    <div class="page-head"><div><div class="h1row"><h1>${t('Ideas')}</h1>${tip(t('Your own short notes, kept on this computer only. Nothing here is sent to an AI.'))}</div><div class="sub">${t('One list for everything you want to remember to try.')}</div></div></div>
    <section class="panel mb"><form id="idea-form" class="row" style="gap:8px"><input id="idea-text" class="grow" autocomplete="off" maxlength="2000" aria-label="${t('New idea')}" placeholder="${t('Write an idea and press Enter')}"><button class="btn primary" type="submit" disabled>${icon('plus', 'sm')} ${t('Add')}</button></form></section>
    <div class="row mb" style="gap:6px;align-items:center;flex-wrap:wrap">${tab('', 'Open')}${tab('promoted', 'Promoted')}${tab('dropped', 'Archived')}
      <span class="grow"></span>${canExport ? `<button class="btn" id="idea-export-all" title="${t('Write every open idea as a note in your Obsidian vault; the ones written before are updated')}">${t('Export all to Obsidian')}</button>` : ''}<label class="small muted" for="idea-perday">${t('Bring old ideas back')} ${tip(t('When a new meeting, note or project activity strongly relates to an idea older than 30 days, it is shown once on Your day or on the project page.'))}</label>
      <select id="idea-perday">${[0, 1, 3, 5].map((n) => `<option value="${n}"${Number(S.settings.ideaResurfacePerDay ?? 3) === n ? ' selected' : ''}>${n ? t('Up to {n} a day', { n }) : t('Never')}</option>`).join('')}</select></div>
    ${groupsPanel}
    ${ideas.length ? `<ul class="cards" style="list-style:none;padding:0">${ideas.map(card).join('')}</ul>` : `<div class="panel">${empty('sparkles', t('No ideas here yet'), t('Type one above: it only takes a line.'))}</div>`}</div>`;
  const form = $('#idea-form', main), input = $('#idea-text', main), add = $('button', form);
  input.oninput = () => { add.disabled = !input.value.trim(); };
  const again = () => render(main, { params, alive });
  const exportAll = $('#idea-export-all', main);
  if (exportAll) exportAll.onclick = async () => { try { const r = await api('POST', '/api/ideas/export', { all: true }); done(t('Written to Obsidian: {n} ideas', { n: r.exported.length }) + (r.skipped.length ? ` · ${t('{n} left out (their source keeps them here)', { n: r.skipped.length })}` : '')); } catch (err) { fail(err); } };
  form.onsubmit = async (e) => { e.preventDefault(); const text = input.value.trim(); if (!text) return; try { await api('POST', '/api/ideas', { text, origin: 'typed' }); done(t('Idea added')); await again(); $('#idea-text', main)?.focus(); } catch (err) { fail(err); } };
  main.onchange = async (e) => {
    if (e.target.id === 'idea-perday') { try { S.settings = await api('PUT', '/api/settings', { ideaResurfacePerDay: Number(e.target.value) }); done(t('Saved')); } catch (err) { fail(err); } return; }
    const sel = e.target.closest('[data-link]'); if (!sel) return;
    try { await api('PATCH', `/api/ideas/${sel.closest('[data-id]').dataset.id}`, { [sel.dataset.link]: sel.value || null }); done(t('Saved')); } catch (err) { fail(err); await again(); }
  };
  main.onclick = async (e) => {
    const gb = e.target.closest('[data-gact]');
    if (gb) {
      try {
        const g = gb.dataset.gact, card = gb.closest('[data-suggest],[data-group]');
        if (g === 'accept') await api('POST', '/api/ideas/groups', { ideaIds: card.dataset.suggest.split(',') });
        else if (g === 'dismiss') await api('POST', '/api/ideas/groups/dismiss', { ideaIds: card.dataset.suggest.split(',') });
        else if (g === 'split') await api('POST', `/api/ideas/${gb.dataset.idea}/split`);
        else if (g === 'rename') { const cur = grouping.groups.find((x) => x.id === card.dataset.group); const v = await promptDialog(t('Name of the group'), cur.title); if (v == null || !v.trim()) return; await api('PATCH', `/api/ideas/groups/${card.dataset.group}`, { title: v }); }
        await again();
      } catch (err) { fail(err); }
      return;
    }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const el = b.closest('[data-id]'), id = el.dataset.id, a = b.dataset.act, cur = ideas.find((x) => x.id === id);
    try {
      if (a === 'edit') { const v = await promptDialog(t('Idea'), cur.text, { multiline: true }); if (v != null && v.trim()) { await api('PATCH', `/api/ideas/${id}`, { text: v }); await again(); } }
      else if (a === 'obsidian') { const r = await api('POST', '/api/ideas/export', { ids: [id] }); done(t('Written to Obsidian: {path}', { path: r.exported[0]?.relPath || '' })); }
      else if (a === 'task') { await api('POST', `/api/ideas/${id}/promote`, { to: 'task' }); done(t('Marked as a task')); await again(); }
      else if (a === 'project') { const r = await api('POST', `/api/ideas/${id}/promote`, { to: 'project' }); go(`#/project/${r.promotedTo}`); }
      else if (a === 'drop') { await api('PATCH', `/api/ideas/${id}`, { status: 'dropped' }); await again(); }
      else if (a === 'reopen') { await api('PATCH', `/api/ideas/${id}`, { status: 'open' }); await again(); }
      else if (a === 'delete' && await confirmDialog(t('Delete this idea for good?'))) { await api('DELETE', `/api/ideas/${id}`); await again(); }
    } catch (err) { fail(err); }
  };
}
