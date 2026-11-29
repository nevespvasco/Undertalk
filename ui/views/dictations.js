// Dictations: everything you dictated (hold the shortcut, speak, it is typed where your cursor is), newest first.
// Fix a line and the app learns the correction for next time (Settings → Dictation).
import { S, $, api, t, esc, icon, fail, done, debounce, empty, confirmDialog, fmtHour, dateGroup, groupBy } from '../lib.js';

const seconds = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${Math.max(1, Math.round(ms / 1000))} s`);

export async function render(main, { params, alive = () => true }) {
  let q = '', items = [], more = false, total = 0, editing = null;
  const focus = Number(params?.get('focus')) || null;
  const fetchPage = async (before) => api('GET', `/api/dictations?${new URLSearchParams({ ...(q ? { q } : {}), ...(before ? { before } : {}) })}`);
  const first = await fetchPage();
  if (!alive()) return;
  ({ items, more, total } = first);
  if (focus && !items.some((d) => d.id === focus)) { const one = await api('GET', `/api/dictations/${focus}`).catch(() => null); if (one) items = [one, ...items].sort((a, b) => b.id - a.id); }
  const cfg = S.settings.dictation || {};

  main.innerHTML = `<div class="page narrow">
    <div class="page-head"><div><h1>${t('Dictations')}</h1><div class="sub" id="dc-sub"></div></div>
      <div class="actions"><button class="btn" data-act="clear" id="dc-clear">${icon('trash', 'sm')} ${t('Delete all')}</button></div></div>
    <div class="toolbar"><div class="search-in">${icon('search', 'sm')}<input id="dc-q" type="search" placeholder="${t('Search what you dictated…')}"></div></div>
    <div id="dc-list"></div></div>`;

  const row = (d) => {
    if (editing === d.id) return `<article class="dc-row editing" data-id="${d.id}"><textarea id="dc-edit" rows="3">${esc(d.text)}</textarea>
      <div class="dc-foot"><span class="faint small">${t('Corrections you make here are remembered for the next dictation.')}</span><span class="dc-tools on"><button class="btn xs" data-cancel>${t('Cancel')}</button><button class="btn primary xs" data-save="${d.id}">${t('Save')}</button></span></div></article>`;
    return `<article class="dc-row ${focus === d.id ? 'focus' : ''}" data-id="${d.id}">
      <div class="dc-meta"><span>${fmtHour(d.createdAt)}</span>${d.app ? `<span class="dc-app ellipsis" title="${esc(d.app)}">${esc(d.app)}</span>` : ''}<span>${seconds(d.durationMs)}</span>
        ${d.pasted ? '' : `<span class="badge" title="${t('The text was copied but could not be typed into the window.')}">${t('Only copied')}</span>`}${d.editedAt ? `<span class="badge">${t('Edited')}</span>` : ''}
        <span class="dc-tools"><button class="btn ghost icon xs" data-copy="${d.id}" aria-label="${t('Copy')}" title="${t('Copy')}">${icon('copy', 'sm')}</button><button class="btn ghost icon xs" data-edit="${d.id}" aria-label="${t('Edit')}" title="${t('Edit')}">${icon('edit', 'sm')}</button><button class="btn ghost icon xs" data-del="${d.id}" aria-label="${t('Delete')}" title="${t('Delete')}">${icon('trash', 'sm')}</button></span></div>
      <p class="dc-text">${esc(d.text)}</p></article>`;
  };
  const draw = () => {
    $('#dc-sub', main).textContent = total ? t('{n} dictations', { n: total }) : t('Hold the shortcut anywhere, say something, and it is typed where your cursor is.');
    $('#dc-clear', main).hidden = !total;
    const box = $('#dc-list', main);
    if (!items.length) {
      const hint = cfg.enabled ? t('Hold {key} and speak. Tap it twice to keep listening.', { key: cfg.hotkey }) : t('Dictation is off. Turn it on in Settings → Dictation.');
      box.innerHTML = `<div class="panel">${empty('waves', q ? t('Nothing matches') : t('Nothing dictated yet'), q ? '' : hint, q ? '' : `<a class="btn" href="#/settings/dictation">${t('Dictation settings')}</a>`)}</div>`;
      return;
    }
    box.innerHTML = groupBy(items, (d) => dateGroup(d.createdAt)).map((g) => `<section class="dc-day"><div class="dc-dayname">${esc(g.key)}</div>${g.items.map(row).join('')}</section>`).join('')
      + (more ? `<div class="center"><button class="btn" data-act="more">${t('Show more')}</button></div>` : '');
    if (editing) $('#dc-edit', main)?.focus();
    else if (focus) $('.dc-row.focus', main)?.scrollIntoView({ block: 'center' });
  };
  draw();

  const reload = async () => { const r = await fetchPage(); if (!alive()) return; ({ items, more, total } = r); draw(); };
  $('#dc-q', main).addEventListener('input', debounce(async (e) => { q = e.target.value.trim(); try { await reload(); } catch (err) { fail(err); } }, 150));
  window.addEventListener('wb:event', (e) => { if (e.detail?.type === 'dictations.changed' && !editing) reload().catch(() => {}); }, { signal: S.route.signal });

  main.onclick = async (e) => {
    try {
      const id = (attr) => Number(e.target.closest(`[${attr}]`)?.getAttribute(attr));
      if (e.target.closest('[data-act="more"]')) { const r = await fetchPage(items[items.length - 1].id); items = items.concat(r.items); more = r.more; draw(); return; }
      if (e.target.closest('[data-act="clear"]')) { if (await confirmDialog(t('Delete all {n} dictations? The corrections you taught stay.', { n: total }), { ok: t('Delete all') })) { await api('DELETE', '/api/dictations'); window.dispatchEvent(new Event('wb:refresh')); } return; }
      if (e.target.closest('[data-copy]')) { await navigator.clipboard.writeText(items.find((d) => d.id === id('data-copy')).text); done(t('Copied')); return; }
      if (e.target.closest('[data-edit]')) { editing = id('data-edit'); draw(); return; }
      if (e.target.closest('[data-cancel]')) { editing = null; draw(); return; }
      if (e.target.closest('[data-save]')) {
        const d = items.find((x) => x.id === id('data-save'));
        const saved = await api('PATCH', `/api/dictations/${d.id}`, { text: $('#dc-edit', main).value });
        Object.assign(d, saved); editing = null; draw(); done(t('Saved'));
        return;
      }
      if (e.target.closest('[data-del]')) {
        const d = items.find((x) => x.id === id('data-del'));
        if (await confirmDialog(t('Delete this dictation?'))) { await api('DELETE', `/api/dictations/${d.id}`); items.splice(items.indexOf(d), 1); total = Math.max(0, total - 1); draw(); window.dispatchEvent(new Event('wb:refresh')); }
      }
    } catch (err) { fail(err); }
  };
}
