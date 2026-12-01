// Ideas: your own short notes in one list. Quick-add at the top; link each to a project or topic, promote it to a task or a project, or drop it.
// Stored on this computer only (docs/adr/0005-ideas.md): nothing here is sent to an AI.
import { $, api, t, esc, icon, fail, done, empty, fmtDate, go, confirmDialog, promptDialog, tip } from '../lib.js';

const ORIGIN = { typed: 'Typed', voice: 'Voice', slack: 'Slack', meeting: 'Meeting' };
const opts = (list, current, none) => `<option value="">${esc(none)}</option>${list.map((x) => `<option value="${esc(x.id)}"${x.id === current ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}`;

export async function render(main, { params, alive = () => true }) {
  const query = Object.fromEntries(params instanceof URLSearchParams ? params : Object.entries(params || {}));
  const show = query.show === 'dropped' ? 'dropped' : query.show === 'promoted' ? 'promoted' : '';
  const [ideas, projects, topics] = await Promise.all([api('GET', `/api/ideas${show ? `?status=${show}` : ''}`), api('GET', '/api/projects'), api('GET', '/api/topics?limit=200').catch(() => [])]);
  if (!alive()) return;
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
      ${i.status !== 'dropped' ? `<button class="btn ghost" data-act="drop">${t('Archive')}</button>` : ''}<button class="btn ghost" data-act="delete" aria-label="${t('Delete')}">${icon('trash', 'sm')}</button></div></li>`;
  const tab = (v, label) => `<a class="btn${show === v ? ' primary' : ''}" href="#/ideas${v ? `?show=${v}` : ''}">${t(label)}</a>`;
  main.innerHTML = `<div class="page">
    <div class="page-head"><div><div class="h1row"><h1>${t('Ideas')}</h1>${tip(t('Your own short notes, kept on this computer only. Nothing here is sent to an AI.'))}</div><div class="sub">${t('One list for everything you want to remember to try.')}</div></div></div>
    <section class="panel mb"><form id="idea-form" class="row" style="gap:8px"><input id="idea-text" class="grow" autocomplete="off" maxlength="2000" aria-label="${t('New idea')}" placeholder="${t('Write an idea and press Enter')}"><button class="btn primary" type="submit" disabled>${icon('plus', 'sm')} ${t('Add')}</button></form></section>
    <div class="row mb" style="gap:6px">${tab('', 'Open')}${tab('promoted', 'Promoted')}${tab('dropped', 'Archived')}</div>
    ${ideas.length ? `<ul class="cards" style="list-style:none;padding:0">${ideas.map(card).join('')}</ul>` : `<div class="panel">${empty('sparkles', t('No ideas here yet'), t('Type one above: it only takes a line.'))}</div>`}</div>`;
  const form = $('#idea-form', main), input = $('#idea-text', main), add = $('button', form);
  input.oninput = () => { add.disabled = !input.value.trim(); };
  const again = () => render(main, { params, alive });
  form.onsubmit = async (e) => { e.preventDefault(); const text = input.value.trim(); if (!text) return; try { await api('POST', '/api/ideas', { text, origin: 'typed' }); done(t('Idea added')); await again(); $('#idea-text', main)?.focus(); } catch (err) { fail(err); } };
  main.onchange = async (e) => {
    const sel = e.target.closest('[data-link]'); if (!sel) return;
    try { await api('PATCH', `/api/ideas/${sel.closest('[data-id]').dataset.id}`, { [sel.dataset.link]: sel.value || null }); done(t('Saved')); } catch (err) { fail(err); await again(); }
  };
  main.onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const el = b.closest('[data-id]'), id = el.dataset.id, a = b.dataset.act, cur = ideas.find((x) => x.id === id);
    try {
      if (a === 'edit') { const v = await promptDialog(t('Idea'), cur.text, { multiline: true }); if (v != null && v.trim()) { await api('PATCH', `/api/ideas/${id}`, { text: v }); await again(); } }
      else if (a === 'task') { await api('POST', `/api/ideas/${id}/promote`, { to: 'task' }); done(t('Marked as a task')); await again(); }
      else if (a === 'project') { const r = await api('POST', `/api/ideas/${id}/promote`, { to: 'project' }); go(`#/project/${r.promotedTo}`); }
      else if (a === 'drop') { await api('PATCH', `/api/ideas/${id}`, { status: 'dropped' }); await again(); }
      else if (a === 'reopen') { await api('PATCH', `/api/ideas/${id}`, { status: 'open' }); await again(); }
      else if (a === 'delete' && await confirmDialog(t('Delete this idea for good?'))) { await api('DELETE', `/api/ideas/${id}`); await again(); }
    } catch (err) { fail(err); }
  };
}
