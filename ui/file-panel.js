// The files beside Insights (specs/insights-files, docs/adr/0032-files-beside-insights.md): a panel that takes the place of the right
// column while files are open, with a tab for each file, a way to find one, and a find box inside it.
//   - a PDF is shown by the browser's own viewer (zoom, thumbnails and Ctrl+F come with it), from a blob: copy of the file
//   - Word, Markdown and text files are shown as text, with a find box that highlights and steps through the matches
//   - a file from the Library (Notes & files) is opened by its item id and comes back after a reload; a file picked on this computer
//     is shown and forgotten: it is never stored or indexed
// The state is kept here, outside the page that draws it, so a redraw of Insights (or leaving and coming back) keeps the files open.
import { S, $, api, t, esc, icon, fail, modal, debounce, safeSnippet } from './lib.js';
import { renderMarkdown } from './md.js';
import { emptyTabs, openTab, closeTab, activate, patchTab, normalize, persistable, itemTab, localTab } from './file-tabs.js';

const KEY = 'wb.ins.files', KEY_W = 'wb.ins.filesW';
const MIN_W = 320, STEP = 24;
const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* no storage (a private window): it is just not kept */ } };

let state = (() => { try { return normalize(JSON.parse(read(KEY) || 'null')); } catch { return emptyTabs(); } })();
const restored = new Set(state.tabs.map((x) => x.key));   // tabs from last time: if their file is gone from the Library they leave quietly
const docs = new Map();                                    // tab key → what is known of the file: { status, view, text, url, error, code, file }
let localN = 0, find = { open: false, q: '' };

export const hasFiles = () => state.tabs.length > 0;
const save = () => write(KEY, JSON.stringify(persistable(state)));
const extOfPath = (p) => /\.([a-z0-9]{1,8})$/i.exec(String(p || ''))?.[1]?.toLowerCase() || '';
const tabIcon = (tab) => (tab.ext === 'pdf' || tab.ext === 'docx' ? 'doc' : 'file');
const isMac = () => /mac/i.test(navigator.platform || '');

// what is held for tabs that are no longer open is let go (a blob: URL keeps its file in memory until revoked)
function sweep() {
  for (const [key, d] of docs) {
    if (state.tabs.some((x) => x.key === key)) continue;
    if (d.url) URL.revokeObjectURL(d.url);
    docs.delete(key);
  }
  for (const key of restored) if (!state.tabs.some((x) => x.key === key)) restored.delete(key);
}
const set = (next) => { state = next; save(); sweep(); };

// the word to look for when a file is opened from a search: the most telling one
const wordOf = (q) => String(q || '').split(/\s+/).filter((w) => w.length > 1).sort((a, b) => b.length - a.length)[0] || '';

// ---------- what opens ----------
export function openItem(row, { q = '' } = {}) {
  set(openTab(state, itemTab({ id: row.id, title: row.title || t('Untitled'), ext: extOfPath(row.path || row.externalId) })));
  find = { open: !!wordOf(q), q: wordOf(q) };
}
export function openLocal(file) {
  const tab = localTab({ name: file.name, n: ++localN });
  docs.set(tab.key, { status: 'loading', file });
  set(openTab(state, tab));
  find = { open: false, q: '' };
}
// a choice made in the finder
export const openChoice = (c) => { if (c?.kind === 'local') openLocal(c.file); else if (c?.kind === 'item') openItem(c.row, { q: c.q }); };

const explain = (e) => ({
  404: t('This file is no longer in your Library.'), 410: t('The file is no longer on this computer.'), 403: t('This source does not let its files be opened.'),
  413: t('This file is too large to open here.'), 415: t('This kind of file cannot be shown here.'),
}[e.status] || e.message || String(e));

// the file of a tab, once: a load under way is waited for, a ready file is kept, an error is tried again when the tab is shown again
function load(key) {
  const tab = state.tabs.find((x) => x.key === key);
  let d = docs.get(key);
  if (!tab) return Promise.resolve(null);
  if (d?.status === 'ready') return Promise.resolve(d);
  if (d?.promise) return d.promise;
  d = Object.assign(d || {}, { status: 'loading', error: '', code: 0 });
  docs.set(key, d);
  d.promise = (async () => {
    try {
      if (tab.kind === 'local') {
        if (tab.ext === 'pdf') Object.assign(d, { view: 'pdf', url: URL.createObjectURL(new Blob([d.file], { type: 'application/pdf' })) });
        else { const r = await api('POST', `/api/files/preview?name=${encodeURIComponent(d.file.name)}`, d.file); Object.assign(d, { view: r.format === 'text' ? 'text' : 'md', text: r.text }); }
      } else {
        const it = await api('GET', `/api/items/${encodeURIComponent(tab.id)}`);
        const ext = extOfPath(it.path || it.externalId);
        if (docs.get(key) === d) set(patchTab(state, key, { title: it.title || tab.title, ext }));
        if (ext === 'pdf' && it.path) {
          const res = await fetch(`/api/items/${encodeURIComponent(tab.id)}/file`);
          if (!res.ok) { const j = await res.json().catch(() => ({})); throw Object.assign(new Error(j.error || res.statusText), { status: res.status }); }
          d.url = URL.createObjectURL(new Blob([await res.blob()], { type: 'application/pdf' }));
          d.view = 'pdf';
        } else Object.assign(d, { view: ext === 'txt' ? 'text' : 'md', text: it.text || '' });
      }
      d.status = 'ready';
    } catch (e) { Object.assign(d, { status: 'error', error: explain(e), code: e.status || 0 }); }
    d.promise = null;
    if (docs.get(key) !== d && d.url) URL.revokeObjectURL(d.url);   // the tab was closed while it loaded
    return d;
  })();
  return d.promise;
}

// ---------- find inside a text file ----------
function clearMarks(root) {
  for (const m of root.querySelectorAll('mark.fp-hit')) m.replaceWith(document.createTextNode(m.textContent));
  root.normalize();
}
function highlight(root, q) {
  const marks = [];
  if (!q) return marks;
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
  for (const node of nodes) {
    const text = node.nodeValue;
    let m, last = 0, frag = null;
    re.lastIndex = 0;
    while (marks.length < 500 && (m = re.exec(text))) {
      frag ||= document.createDocumentFragment();
      if (m.index > last) frag.append(text.slice(last, m.index));
      const mk = document.createElement('mark');
      mk.className = 'fp-hit';
      mk.textContent = m[0];
      frag.append(mk);
      marks.push(mk);
      last = m.index + m[0].length;
    }
    if (frag) { if (last < text.length) frag.append(text.slice(last)); node.replaceWith(frag); }
  }
  return marks;
}

// ---------- finding a file to open ----------
// A dialog: type to search the Library (names and what is inside), or open a file from this computer.
// Resolves with { kind: 'item', row, q } | { kind: 'local', file } | undefined.
export function findFile() {
  return modal({ title: t('Open a file'), cls: 'fp-finder-dlg',
    body: `<div class="fp-fsearch">${icon('search', 'sm')}<input type="search" id="fp-fq" autocomplete="off" placeholder="${esc(t('Search your notes and files…'))}" aria-label="${esc(t('Search your notes and files'))}" role="combobox" aria-expanded="true" aria-controls="fp-flist" aria-autocomplete="list"></div>
      <div class="fp-flist" id="fp-flist" role="listbox" aria-label="${esc(t('Results'))}"></div>
      <div class="fp-ffoot"><button type="button" class="btn soft sm" data-local>${icon('upload', 'sm')} ${t('Open from this computer…')}</button><span class="xsmall faint">${t('PDF, Word, Markdown or text. It is shown here and not kept.')}</span>
        <input type="file" hidden accept=".pdf,.docx,.md,.markdown,.txt" aria-label="${esc(t('Choose a file'))}"></div>`,
    onMount: (d, close) => {
      const input = $('#fp-fq', d), list = $('#fp-flist', d), picker = $('input[type="file"]', d);
      const st = { rows: [], active: -1, seq: 0 };
      const draw = () => {
        const q = input.value.trim();
        list.innerHTML = st.rows.length ? st.rows.map((r, i) => `<button type="button" role="option" class="fp-fhit${i === st.active ? ' active' : ''}" id="fp-fh-${i}" data-i="${i}" aria-selected="${i === st.active}">${icon(extOfPath(r.path || r.externalId) === 'pdf' || extOfPath(r.path || r.externalId) === 'docx' ? 'doc' : 'file', 'sm')}<span class="grow"><span class="t ellipsis">${esc(r.title || t('Untitled'))}</span><span class="s ellipsis">${esc(r.sourceName || '')}${r.snippet ? ` · ${safeSnippet(r.snippet)}` : ''}</span></span></button>`).join('')
          : `<div class="fp-fnone small muted">${q ? t('No notes or files match.') : t('Nothing in your Library yet. Add a folder in Studio, or open a file from this computer.')}</div>`;
        if (st.active >= 0) { input.setAttribute('aria-activedescendant', `fp-fh-${st.active}`); $('.active', list)?.scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
      };
      const search = async () => {
        const q = input.value.trim(), seq = ++st.seq;
        let rows = [];
        try { rows = (await api('GET', `/api/items?${new URLSearchParams({ limit: '20', ...(q ? { q } : {}) })}`)).items || []; } catch { rows = []; }
        if (seq !== st.seq) return;
        st.rows = rows; st.active = rows.length ? 0 : -1; draw();
      };
      const choose = (i) => { const row = st.rows[i]; if (row) close({ kind: 'item', row, q: input.value.trim() }); };
      input.addEventListener('input', debounce(search, 200));
      input.addEventListener('keydown', (e) => {
        const n = st.rows.length;
        if (e.key === 'ArrowDown' && n) { e.preventDefault(); st.active = (st.active + 1) % n; draw(); }
        else if (e.key === 'ArrowUp' && n) { e.preventDefault(); st.active = (st.active - 1 + n) % n; draw(); }
        else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); choose(Math.max(0, st.active)); }
      });
      list.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) choose(Number(b.dataset.i)); });
      $('[data-local]', d).addEventListener('click', () => picker.click());
      picker.addEventListener('change', () => { if (picker.files[0]) close({ kind: 'local', file: picker.files[0] }); });
      input.focus();
      void search();
    } });
}

// ---------- the panel ----------
// aside: the empty element the panel is drawn into (inside .insights). onChange: called when the panel has no more files, so the page
// can bring its widgets back.
export function mountFilePanel(aside, { alive = () => true, onChange = () => {} } = {}) {
  const page = aside.closest('.insights');
  const signal = S.route?.signal;
  const clampW = (w) => Math.round(Math.max(MIN_W, Math.min(w, page.clientWidth * 0.6)));   // whole pixels
  const saved = Number(read(KEY_W));
  if (saved > 0) page.style.setProperty('--ins-files-w', `${clampW(saved)}px`);
  aside.innerHTML = `<div class="fp-resizer" role="separator" aria-orientation="vertical" tabindex="0" aria-label="${esc(t('Resize the file panel'))}" title="${esc(t('Drag to resize'))}"></div>
    <div class="fp-bar">
      <div class="fp-tabs" role="tablist" aria-label="${esc(t('Open files'))}"></div>
      <button type="button" class="btn ghost icon xs" data-fp="find" aria-label="${esc(t('Find in this file'))}" title="${esc(t('Find in this file'))}">${icon('search', 'sm')}</button>
      <button type="button" class="btn ghost icon xs" data-fp="add" aria-label="${esc(t('Open a file'))}" title="${esc(t('Open a file'))}">${icon('plus', 'sm')}</button>
    </div>
    <div class="fp-find" hidden>
      <input type="search" class="fp-fq" autocomplete="off" placeholder="${esc(t('Find in this file'))}" aria-label="${esc(t('Find in this file'))}">
      <span class="fp-count xsmall muted" aria-live="polite"></span>
      <button type="button" class="btn ghost icon xs" data-find="prev" aria-label="${esc(t('Previous match'))}" title="${esc(t('Previous match'))}"><span class="flip">${icon('chevdown', 'sm')}</span></button>
      <button type="button" class="btn ghost icon xs" data-find="next" aria-label="${esc(t('Next match'))}" title="${esc(t('Next match'))}">${icon('chevdown', 'sm')}</button>
      <button type="button" class="btn ghost icon xs" data-find="close" aria-label="${esc(t('Close find'))}" title="${esc(t('Close find'))}">${icon('x', 'sm')}</button>
    </div>
    <div class="fp-hint xsmall muted" hidden></div>
    <div class="fp-body" id="fp-body" role="tabpanel" tabindex="-1"></div>`;
  const tabsEl = $('.fp-tabs', aside), body = $('.fp-body', aside), bar = $('.fp-find', aside), fq = $('.fp-fq', aside), count = $('.fp-count', aside), hint = $('.fp-hint', aside);
  const active = () => state.tabs.find((x) => x.key === state.active);
  let marks = [], cur = -1, shown = null;
  const setBody = (html) => { body.innerHTML = html; marks = []; cur = -1; count.textContent = ''; };

  const drawTabs = () => {
    tabsEl.innerHTML = state.tabs.map((x) => `<div class="fp-tab${x.key === state.active ? ' on' : ''}" role="presentation">
        <button type="button" role="tab" aria-selected="${x.key === state.active}" aria-controls="fp-body" tabindex="${x.key === state.active ? 0 : -1}" data-tab="${esc(x.key)}" title="${esc(x.title)}">${icon(tabIcon(x), 'sm')}<span class="ellipsis">${esc(x.title)}</span></button>
        <button type="button" class="fp-x" tabindex="-1" data-close="${esc(x.key)}" aria-label="${esc(t('Close {name}', { name: x.title }))}" title="${esc(t('Close'))}">${icon('x', 'sm')}</button></div>`).join('');
    $('.fp-tab.on', tabsEl)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  // the find box: only for files shown as text; a PDF has its own (Ctrl+F in the viewer)
  const textView = () => shown?.view === 'md' || shown?.view === 'text';
  const syncFind = () => {
    const pdf = shown?.view === 'pdf';
    bar.hidden = !(find.open && textView());
    hint.hidden = !(pdf && find.open);
    hint.textContent = t('Use {keys} inside the document to search it.', { keys: isMac() ? '⌘F' : 'Ctrl+F' });
    $('[data-fp="find"]', aside).disabled = !shown || shown.status !== 'ready';
    $('[data-fp="find"]', aside).setAttribute('aria-pressed', String(find.open));
  };
  const mark = (i) => {
    marks[cur]?.classList.remove('cur');
    cur = marks.length ? (i + marks.length) % marks.length : -1;
    marks[cur]?.classList.add('cur');
    marks[cur]?.scrollIntoView({ block: 'center', inline: 'nearest' });
    count.textContent = find.q ? (marks.length ? t('{i} of {n}', { i: cur + 1, n: marks.length }) : t('No matches')) : '';
  };
  const runFind = () => {
    const doc = $('.fp-doc', body);
    if (!doc) return;
    clearMarks(doc);
    marks = find.open ? highlight(doc, find.q) : [];
    cur = -1;
    mark(0);
  };
  const openFind = () => {
    if (!textView()) { find.open = true; syncFind(); return; }
    find.open = true; syncFind(); fq.value = find.q; fq.focus(); fq.select(); runFind();
  };
  const closeFind = () => { find.open = false; syncFind(); runFind(); };

  // the file of the active tab
  let seq = 0;
  const drawBody = async () => {
    const tab = active(), mine = ++seq;
    if (!tab) return;
    if (docs.get(tab.key)?.status !== 'ready') { setBody(`<div class="fp-load" aria-busy="true"><div class="ins-skel tall" aria-hidden="true"></div></div>`); shown = null; syncFind(); }
    const d = await load(tab.key);
    if (mine !== seq || !alive() || !aside.isConnected || !d) return;
    drawTabs();   // its title and type are known now
    if (d.status === 'error') {
      if (restored.has(tab.key) && d.code === 404) { restored.delete(tab.key); closeIt(tab.key); return; }   // last time's file is gone from the Library
      shown = null; syncFind();
      setBody(`<div class="fp-err">${icon('alert')}<p>${esc(d.error || t('This file cannot be opened.'))}</p><button type="button" class="btn sm" data-close="${esc(tab.key)}">${t('Close this tab')}</button></div>`);
      return;
    }
    restored.delete(tab.key);
    shown = d;
    if (d.view === 'pdf') setBody(`<iframe class="fp-pdf" src="${esc(d.url)}" title="${esc(tab.title)}"></iframe>`);
    else if (!(d.text || '').trim()) setBody(`<div class="fp-err"><p class="muted">${t('This file has no text to show.')}</p></div>`);
    else setBody(d.view === 'text' ? `<pre class="fp-doc fp-pre">${esc(d.text)}</pre>` : `<article class="fp-doc md">${renderMarkdown(d.text)}</article>`);
    body.scrollTop = 0;
    syncFind();
    if (find.open && textView()) { fq.value = find.q; runFind(); }
  };
  const showTab = () => { drawTabs(); void drawBody(); };

  const closeIt = (key) => {
    const was = state.active;
    set(closeTab(state, key));
    if (!state.tabs.length) { onChange(); return; }
    if (state.active === was) drawTabs(); else showTab();   // the file showing is left as it is (its place, its find) unless it was the one closed
  };
  const pick = async () => {
    try {
      const c = await findFile();
      if (!c || !alive() || !aside.isConnected) return;
      openChoice(c);
      showTab();
    } catch (err) { fail(err); }
  };

  aside.addEventListener('click', (e) => {
    const x = e.target.closest('[data-close]'), tab = e.target.closest('[data-tab]'), f = e.target.closest('[data-find]'), a = e.target.closest('[data-fp]');
    if (x) { closeIt(x.dataset.close); return; }
    if (tab) { if (tab.dataset.tab !== state.active) { set(activate(state, tab.dataset.tab)); showTab(); } return; }
    if (f) { const k = f.dataset.find; if (k === 'close') closeFind(); else if (marks.length) mark(cur + (k === 'next' ? 1 : -1)); return; }
    if (a?.dataset.fp === 'add') void pick();
    else if (a?.dataset.fp === 'find') { if (find.open) closeFind(); else openFind(); }
  });
  tabsEl.addEventListener('auxclick', (e) => { const tab = e.target.closest('[data-tab]'); if (tab && e.button === 1) { e.preventDefault(); closeIt(tab.dataset.tab); } });
  tabsEl.addEventListener('keydown', (e) => { const tab = e.target.closest('[data-tab]'); if (tab && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); closeIt(tab.dataset.tab); } });
  fq.addEventListener('input', debounce(() => { find.q = fq.value; runFind(); }, 120));
  fq.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (marks.length) mark(cur + (e.shiftKey ? -1 : 1)); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); $('[role="tab"][aria-selected="true"]', tabsEl)?.focus(); }
  });
  aside.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f' && textView()) { e.preventDefault(); openFind(); } });

  // the width: drag the edge, or ← → on it
  const resizer = $('.fp-resizer', aside);
  const setW = (w, keep) => { const v = clampW(w); page.style.setProperty('--ins-files-w', `${v}px`); if (keep) write(KEY_W, String(v)); resizer.setAttribute('aria-valuenow', String(v)); };
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    page.classList.add('resizing');
    const right = aside.getBoundingClientRect().right;
    const move = (ev) => setW(right - ev.clientX, false);
    const up = () => { resizer.removeEventListener('pointermove', move); page.classList.remove('resizing'); setW(aside.getBoundingClientRect().width, true); };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('pointerup', up, { once: true });
    resizer.addEventListener('pointercancel', up, { once: true });
  });
  resizer.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setW(aside.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? STEP : -STEP), true);
  });
  signal?.addEventListener('abort', () => page.classList.remove('resizing'));
  resizer.setAttribute('aria-valuemin', String(MIN_W));
  resizer.setAttribute('aria-valuemax', String(Math.round(page.clientWidth * 0.6)));

  drawTabs();
  syncFind();
  void drawBody();
}
