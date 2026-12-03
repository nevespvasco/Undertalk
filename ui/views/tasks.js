// Tasks: one list across sources (src/brain/tasks.js, docs/adr/0003-task-list.md). Grouped Today / This week / Later / No date, with
// filters for where it came from, its project and who it is for. Each row opens its source and says where its done state lives.
import { S, api, t, esc, icon, fail, done, empty, fmtDate, tip } from '../lib.js';
import { loadGrok, grokOn, grokRunsMap, grokTextRuns, grokRunHtml, grokClick, openGrokSheet } from '../grok-sheet.js';
import { dueChip, todayIso, dueClick, setDue } from '../task-chips.js';

const GROUPS = [['today', 'Today'], ['week', 'This week'], ['later', 'Later'], ['none', 'No date']];
const SOURCE = { manual: 'Added by you', promise: 'Promises', action: 'Action items', obsidian: 'Obsidian', github: 'GitHub' };
const f = { status: 'open', source: '', project: '', group: '', owner: '' };   // kept between redraws
const day = (ms) => fmtDate(ms, { day: 'numeric', month: 'short' });
const sourceName = (s, list) => (list.find((x) => x.id === s)?.label ? t(SOURCE[s] || list.find((x) => x.id === s).label) : s);

export async function render(main, { alive = () => true } = {}) {
  let due = '';
  const draw = async () => {
    const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    const [data] = await Promise.all([api('GET', `/api/tasks${q ? `?${q}` : ''}`), loadGrok()]);
    const grokRuns = await grokRunsMap('task'), textRuns = await grokTextRuns();   // empty while Grok is off
    if (!alive()) return;
    const tasks = data.tasks;
    // one row for the same task from more than one source: where else it is, and the way back to two tasks
    const merged = (x) => `<div class="xsmall muted" style="margin-top:4px">${icon('merge', 'sm')} ${[...x.merged.members.slice(1).map((m) => `${esc(t(m.sourceLabel))}: ${m.href ? `<a class="plain" href="${esc(m.href)}">${esc(m.title)}</a>` : esc(m.title)}${m.status === 'done' ? ` (${t('done')})` : ''}`), ...x.merged.also.map((a) => `<a href="${esc(a.href)}" target="_blank" rel="noopener noreferrer">${esc(t('also in {where}', { where: a.label }))}</a>${a.done ? ` (${t('done')})` : ''}`)].join(' · ')}${x.merged.conflict ? ` · <span style="color:var(--warn, var(--danger))">${t('the sources disagree about whether it is done')}</span>` : ''}
      ${x.merged.members.slice(1).map((m) => `<button class="btn xs ghost" data-split="${esc(m.key)}" title="${esc(t('They are not the same task: show them as two again. Nothing is deleted.'))}">${t('Split off {source}', { source: t(m.sourceLabel) })}</button>`).join(' ')}</div>`;
    const late = (x) => x.dueAt && x.dueAt < Date.now() && x.status === 'open';
    const row = (x) => `<div class="row task ${x.status === 'done' ? 'done' : ''}" data-key="${esc(x.key)}" style="gap:12px;align-items:flex-start;padding:10px 4px;border-top:1px solid var(--line)">
      <input type="checkbox" class="cbx" data-tick ${x.status === 'done' ? 'checked' : ''} aria-label="${x.status === 'done' ? t('Reopen') : t('Done')}">
      <div class="grow"><div style="${x.status === 'done' ? 'text-decoration:line-through' : ''}">${x.href ? `<a href="${esc(x.href)}" class="plain" title="${esc(t('Open where it comes from'))}">${esc(x.title)}</a>` : esc(x.title)}</div>
        <div class="xsmall muted">${[esc(sourceName(x.source, data.sources)), x.dueAt && `${icon('clock', 'sm')} ${day(x.dueAt)}${late(x) ? ` <span style="color:var(--danger)">${t('late')}</span>` : ''}`, x.meta?.meeting && esc(x.meta.meeting), x.meta?.asker && `<span title="${esc(x.meta.quote || '')}">${esc(x.meta.where ? t('asked by {who} in {where}', { who: x.meta.asker, where: x.meta.where }) : t('asked by {who}', { who: x.meta.asker }))}</span>`,
          x.done && (x.done.by === 'here' ? t('done here only; the source does not know yet') : x.done.sourceLabel ? t('done in {source}', { source: t(x.done.sourceLabel) }) : x.source === 'manual' ? t('done') : t('done in {source}', { source: sourceName(x.source, data.sources) })),
          x.owner && x.owner !== 'me' && esc(x.owner)].filter(Boolean).join(' · ')}</div>${x.merged ? merged(x) : ''}${grokRuns.get(x.key) ? grokRunHtml(grokRuns.get(x.key)) : ''}</div>
      ${x.status === 'open' ? `${grokOn() ? `<button class="btn xs ghost" data-grok title="${esc(t('Ask Grok to help with this task'))}">${icon('sparkles', 'sm')}</button>` : ''}<button class="btn xs ghost" data-snooze title="${esc(t('Hide until tomorrow'))}">${icon('clock', 'sm')} ${t('Snooze')}</button><button class="btn xs ghost" data-dismiss title="${esc(t('Remove it from this list. The source is not changed.'))}">${icon('x', 'sm')}</button>` : ''}</div>`;
    const body = f.status === 'done' ? (tasks.length ? `<section class="panel">${tasks.map(row).join('')}</section>` : '')
      : GROUPS.map(([g, label]) => { const rows = tasks.filter((x) => x.group === g); return rows.length ? `<section class="panel mb"><div class="panel-head"><h3>${t(label)} <span class="faint">${rows.length}</span></h3></div>${rows.map(row).join('')}</section>` : ''; }).join('');
    const sel = (id, label, opts, cur) => `<select style="width:auto;min-width:140px" id="${id}" aria-label="${esc(label)}"><option value="">${esc(label)}</option>${opts.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    main.innerHTML = `<div class="page narrow">
      <div class="page-head"><div><div class="h1row"><h1>${t('Tasks')}</h1>${tip(t('What is left to do, from every source. Ticking a promise here closes it in Promises too. Tasks from outside are marked done here only.'))}</div><div class="sub">${t('What is left to do, from every source.')}</div></div></div>
      <div class="seg-ctl mb" role="tablist">${[['open', t('To do')], ['done', t('Done')]].map(([k, l]) => `<button type="button" role="tab" data-status="${k}" aria-selected="${f.status === k}">${l}</button>`).join('')}</div>
      <div class="row mb" style="gap:8px;flex-wrap:wrap">${sel('tk-source', t('Any source'), data.sources.map((s) => [s.id, sourceName(s.id, data.sources)]), f.source)}${data.projects.length ? sel('tk-project', t('Any project'), data.projects.map((p) => [p.id, p.name]), f.project) : ''}${sel('tk-group', t('Any date'), GROUPS.map(([g, l]) => [g, t(l)]), f.group)}${sel('tk-owner', t('Whose'), [['me', t('Mine')]], f.owner)}</div>
      ${body || `<section class="panel">${empty('check', t('Nothing here'), f.status === 'done' ? t('Finished tasks appear here.') : t('Promises you accept, and tasks you add below, appear here.'))}</section>`}
      <section class="panel mt"><div class="panel-head"><h3>${icon('plus')} ${t('Add one yourself')}</h3></div>
        <form class="act-add" id="tk-add"><input id="tk-text" autocomplete="off" placeholder="${t('Buy a cable')}" aria-label="${t('What')}">
          <div class="act-add-bar">${dueChip('tk-due', due)}<span class="spacer"></span><button class="btn sm primary" data-add disabled>${icon('plus', 'sm')} ${t('Add')}</button></div></form></section>
      ${grokOn() ? `<section class="panel mt"><div class="panel-head"><h3>${icon('sparkles')} ${t('Ask Grok')}</h3><button class="btn sm" data-grok-free>${t('Ask Grok…')}</button></div>
        ${textRuns.length ? textRuns.map((r) => `<div style="padding:6px 4px;border-top:1px solid var(--line)"><div class="small">${esc(r.instruction)}</div>${grokRunHtml(r)}</div>`).join('') : `<div class="small muted" style="padding:4px">${t('Send a task with the sparkle button on it, or ask Grok something here. What it suggests waits in your Inbox until you approve it.')}</div>`}</section>` : ''}</div>`;
  };
  const act = async (key, action, body) => { try { const r = await api('POST', `/api/tasks/${encodeURIComponent(key)}/${action}`, body); if (r?.writeBack?.actionId) done(t('Waiting in the Inbox: approve it to change the note too')); else if (r?.writeBack?.error) fail(new Error(r.writeBack.error)); await draw(); window.dispatchEvent(new Event('wb:refresh')); } catch (err) { fail(err); await draw(); } };
  await draw();
  // a run changed (waiting → answered): swap just its block; a new run redraws the page unless something is being typed
  window.addEventListener('wb:event', async (e) => {
    if (e.detail?.type !== 'agent.changed' || S.view.name !== 'tasks') return;
    const id = e.detail.data?.id, el = id && main.querySelector(`[data-run="${CSS.escape(id)}"]`);
    if (el) { try { el.outerHTML = grokRunHtml(await api('GET', `/api/grok/runs/${encodeURIComponent(id)}`)); } catch { /* the next redraw shows it */ } return; }
    const a = document.activeElement;
    if (!(a?.matches?.('input, textarea') && a.value)) draw().catch(() => {});
  }, { signal: S.route.signal });
  main.oninput = (e) => { if (e.target.id === 'tk-text') main.querySelector('[data-add]').disabled = !e.target.value.trim(); };
  main.onsubmit = (e) => { if (e.target.id === 'tk-add') { e.preventDefault(); main.querySelector('[data-add]').click(); } };
  main.onclick = async (e) => {
    const s = e.target.closest('[data-status]'); if (s) { f.status = s.dataset.status; return draw(); }
    const dc = e.target.closest('.act-due'); if (dc) { dueClick(e, dc); return; }
    if (await grokClick(e)) return;
    if (e.target.closest('[data-grok-free]')) { if (await openGrokSheet({ kind: 'text' })) await draw(); return; }
    const key = e.target.closest('.task')?.dataset.key;
    if (key && e.target.closest('[data-grok]')) { if (await openGrokSheet({ kind: 'task', ref: key })) await draw(); return; }
    if (key && e.target.closest('[data-snooze]')) { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return act(key, 'snooze', { until: d.getTime() }); }
    if (key && e.target.closest('[data-dismiss]')) return act(key, 'dismiss');
    const split = e.target.closest('[data-split]'); if (split) return act(split.dataset.split, 'unmerge');
    if (e.target.closest('[data-add]')) {
      const input = main.querySelector('#tk-text'), text = input.value.trim();
      if (!text) { input.focus(); return; }
      try { await api('POST', '/api/tasks', { text, dueAt: due ? new Date(`${due}T23:59:59`).getTime() : null }); done(t('Added')); due = ''; await draw(); window.dispatchEvent(new Event('wb:refresh')); } catch (err) { fail(err); }
    }
  };
  main.onchange = async (e) => {
    const id = { 'tk-source': 'source', 'tk-project': 'project', 'tk-group': 'group', 'tk-owner': 'owner' }[e.target.id];
    if (id) { f[id] = e.target.value; return draw(); }
    if (e.target.id === 'tk-due') { due = e.target.value && e.target.value >= todayIso() ? e.target.value : ''; setDue(e.target); return; }
    if (e.target.matches('[data-tick]')) await act(e.target.closest('.task').dataset.key, e.target.checked ? 'done' : 'reopen');
  };
}
