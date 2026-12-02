// The Telegram chat picker: which chats Undertalk may read, and each chat's own settings (how far back, text or only who and when, kept on
// this computer). Nothing is read from a chat that is not ticked. One sheet for an export that is about to be added and for a source that
// exists already ("Chats…"). docs/adr/0029-telegram.md, specs/telegram.
// openChatPicker({ chats, config, title, ok }) -> Promise<{ chats, autoInclude, defaults } | undefined>
//   chats: [{ key, type: 'dm' | 'group' | 'channel', name, lastAt, messages?, on?, history?, text?, ai? }]
import { t, esc, icon, modal, fmtDate } from './lib.js';

const TYPE_NAME = { dm: 'Direct message', group: 'Group', channel: 'Channel' };
const TABS = [['all', 'All'], ['dm', 'Direct messages'], ['group', 'Groups'], ['channel', 'Channels']];
const HISTORY = [['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days'], ['1y', '1 year'], ['all', 'Everything']];
const SHOWN_MAX = 400;   // a long list is searched, not scrolled through

const opts = (list, cur, first) => `${first ? `<option value="">${t(first)}</option>` : ''}${list.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${t(l)}</option>`).join('')}`;
const TEXT = [['source', 'As the source allows'], ['metadata', 'Only who and when']];
const AI = [['source', 'As the source says'], ['local', 'Only an AI on this computer']];

export function openChatPicker({ chats, config = {}, title, ok } = {}) {
  const meta = new Map(chats.map((c) => [c.key, c]));
  const state = new Map(chats.map((c) => [c.key, { on: !!c.on, history: c.history || null, text: c.text || 'source', ai: c.ai || 'source', media: c.media || { voice: false, files: false } }]));
  const auto = { dm: false, group: false, channel: false, ...(config.autoInclude || {}) };
  const defaults = { history: config.defaults?.history || '30d', media: config.defaults?.media || { voice: false, files: false } };
  let tab = 'all', q = '';
  const ordered = [...chats].sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
  const shown = () => ordered.filter((c) => (tab === 'all' || c.type === tab) && (!q || String(c.name || c.key).toLowerCase().includes(q)));

  const row = (c) => {
    const s = state.get(c.key);
    return `<div class="tg-row" data-key="${esc(c.key)}"><label><input type="checkbox" class="cbx" data-on ${s.on ? 'checked' : ''}><span class="grow ellipsis">${esc(c.name || c.key)}</span><span class="badge">${t(TYPE_NAME[c.type] || 'Chat')}</span><span class="xsmall muted tg-when">${c.lastAt ? esc(fmtDate(c.lastAt, { day: 'numeric', month: 'short', year: 'numeric' })) : ''}${c.messages != null ? ` · ${c.messages}` : ''}</span></label>
      <button class="btn sm ghost" data-more aria-expanded="false" aria-label="${t('Settings of this chat')}" title="${t('Settings of this chat')}">${icon('settings', 'sm')}</button>
      <div class="tg-set" hidden>
        <div class="field"><label>${t('How far back')}</label><select data-set="history">${opts(HISTORY, s.history, 'As the default')}</select></div>
        <div class="field"><label>${t('What is kept')}</label><select data-set="text">${opts(TEXT, s.text)}</select></div>
        <div class="field"><label>${t('May an AI see it?')}</label><select data-set="ai">${opts(AI, s.ai)}</select></div>
      </div></div>`;
  };

  const body = `<div class="stack">
    <div class="hint">${t('Nothing is read from a chat you do not tick. Each chat can keep less than the source allows (only who and when, or only an AI on this computer), never more.')}</div>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      <div class="seg-ctl" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${k === 'all'}">${t(l)}</button>`).join('')}</div>
      <input type="search" id="tg-q" class="grow" placeholder="${t('Search chats')}" autocomplete="off" aria-label="${t('Search chats')}" style="min-width:140px">
    </div>
    <div class="row between small"><span id="tg-count"></span><span class="row" style="gap:8px"><button type="button" class="btn sm ghost" data-all="1">${t('Tick those shown')}</button><button type="button" class="btn sm ghost" data-all="0">${t('Untick those shown')}</button></span></div>
    <div class="picklist" id="tg-list" style="max-height:340px"></div>
    <details><summary class="strong">${t('Set several at once')}</summary>
      <div class="formgrid mt-s">
        <div class="field"><label for="tg-b-history">${t('How far back')}</label><select id="tg-b-history">${opts(HISTORY, '', 'Leave as it is')}</select></div>
        <div class="field"><label for="tg-b-text">${t('What is kept')}</label><select id="tg-b-text">${opts(TEXT, '', 'Leave as it is')}</select></div>
        <div class="field"><label for="tg-b-ai">${t('May an AI see it?')}</label><select id="tg-b-ai">${opts(AI, '', 'Leave as it is')}</select></div>
      </div>
      <div class="row mt-s"><button type="button" class="btn sm" data-bulk>${t('Apply to the ticked chats')}</button></div></details>
    <details><summary class="strong">${t('New chats and the default')}</summary>
      <div class="stack tight mt-s">
        <div class="field"><label for="tg-d-history">${t('By default, read back')}</label><select id="tg-d-history">${opts(HISTORY, defaults.history)}</select></div>
        <div class="hint">${t('When a chat appears that Undertalk has not seen before, read it straight away if it is one of these (otherwise it waits for you to tick it):')}</div>
        ${['dm', 'group', 'channel'].map((k) => `<label class="row" style="gap:8px"><input type="checkbox" class="cbx" data-auto="${k}" ${auto[k] ? 'checked' : ''}> ${t({ dm: 'New direct messages', group: 'New groups', channel: 'New channels' }[k])}</label>`).join('')}
      </div></details>
  </div>`;

  return modal({
    title: title || t('Which Telegram chats may Undertalk read?'), wide: true, body,
    foot: `<button class="btn" data-close>${t('Cancel')}</button><button class="btn primary" data-ok>${ok || t('Continue')}</button>`,
    onMount: (d, close) => {
      const list = d.querySelector('#tg-list');
      const draw = () => {
        const all = shown(), few = all.slice(0, SHOWN_MAX);
        list.innerHTML = few.length ? few.map(row).join('') + (all.length > few.length ? `<div class="small muted" style="padding:9px 12px">${t('Showing {n} of {m}: search to narrow the list.', { n: few.length, m: all.length })}</div>` : '') : `<div class="small muted" style="padding:12px">${t('No chats here.')}</div>`;
        const ticked = [...state.values()].filter((s) => s.on).length;
        d.querySelector('#tg-count').textContent = t('{n} of {m} chats ticked', { n: ticked, m: chats.length });
      };
      draw();
      d.addEventListener('change', (e) => {
        const r = e.target.closest('.tg-row'), s = r && state.get(r.dataset.key);
        if (e.target.matches('[data-on]') && s) { s.on = e.target.checked; d.querySelector('#tg-count').textContent = t('{n} of {m} chats ticked', { n: [...state.values()].filter((x) => x.on).length, m: chats.length }); }
        else if (e.target.matches('[data-set]') && s) s[e.target.dataset.set] = e.target.value || null;
        else if (e.target.matches('[data-auto]')) auto[e.target.dataset.auto] = e.target.checked;
        else if (e.target.id === 'tg-d-history') defaults.history = e.target.value;
      });
      d.addEventListener('input', (e) => { if (e.target.id === 'tg-q') { q = e.target.value.trim().toLowerCase(); draw(); } });
      d.addEventListener('click', (e) => {
        const tabBtn = e.target.closest('[data-tab]');
        if (tabBtn) { tab = tabBtn.dataset.tab; d.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === tabBtn))); draw(); return; }
        const more = e.target.closest('[data-more]');
        if (more) { const p = more.closest('.tg-row').querySelector('.tg-set'); p.hidden = !p.hidden; more.setAttribute('aria-expanded', String(!p.hidden)); return; }
        const all = e.target.closest('[data-all]');
        if (all) { for (const c of shown()) state.get(c.key).on = all.dataset.all === '1'; draw(); return; }
        if (e.target.closest('[data-bulk]')) {
          const v = { history: d.querySelector('#tg-b-history').value, text: d.querySelector('#tg-b-text').value, ai: d.querySelector('#tg-b-ai').value };
          for (const s of state.values()) if (s.on) { if (v.history) s.history = v.history; if (v.text) s.text = v.text; if (v.ai) s.ai = v.ai; }
          draw();
        }
      });
      d.querySelector('[data-ok]').onclick = () => close({
        chats: Object.fromEntries([...state].map(([key, s]) => [key, { ...s, name: meta.get(key).name || '', type: meta.get(key).type, lastAt: meta.get(key).lastAt || 0 }])),
        autoInclude: auto, defaults,
      });
    },
  });
}
