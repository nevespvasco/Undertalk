// The web panel, one behaviour for every place that can look someone or something up: the meeting brief, a meeting's note page and a
// person's page. It owns what the three have in common — the composer (what would be searched, editable, nothing sent until Search),
// the answer (ui/web-results.js: tabs, chips, how it was searched), the failure states, and "This is them" / Undo — and leaves
// the rest to the host:
//
//   mountWebPanel(root, {
//     meeting,        the meeting's title, so the search about it reads "This meeting" ('' where there is no meeting)
//     avail,          the answer of GET /api/web-search (who would answer, and why it cannot); fetched when left out
//     queries,        the suggested searches [{ id, who, q, on, why? }]; or suggest() → { queries, eventPage? } asked when first needed
//     eventPage,      the Meetup event page, when known
//     search(queries) → the answer ({ provider, results, … }); the host decides which route asks (the brief keeps its own)
//     person(who)     → { name, email, key? } when a search subject is a person who may keep a profile, else null
//     title / titleDone   the card's heading before and after an answer
//     entry           show a button of its own while closed (false where the host has one: the brief's action bar)
//     bare            no heading of its own (the host's card has one); "Edit searches" still shows after an answer
//     onState()       the mode changed (closed / compose / searching / done): the host may redraw what depends on it
//     clearable       false where an answer cannot simply be dropped (the brief folds it into its short note); default true
//     onClear()       the answer was cleared with "Clear"
//     onAnswer(web)   a search came back
//     onKept()        a profile was kept or let go: the host may redraw what it shows of them
//     onSettings()    leave for the search settings (the brief closes its dialog first)
//   }) → { open(), mode, answer, sent }
import { api, t, esc, safeUrl, icon, fail, go, done } from './lib.js';
import { webComposer, webResults, MAX_SEARCHES } from './web-results.js';

const WS_LABEL = { duckduckgo: 'DuckDuckGo', searxng: 'SearXNG', wikipedia: 'Wikipedia', brave: 'Brave Search', llm: 'your AI server' };

export function mountWebPanel(root, o) {
  const st = {
    mode: 'closed',            // 'closed' | 'compose' | 'searching' | 'done'
    answer: null, sent: null, queries: (o.queries || []).map((x) => ({ ...x })), eventPage: o.eventPage || '',
    selected: undefined, expanded: new Set(), showHidden: false, howOpen: false, saved: new Map(),
    avail: o.avail || null, suggested: !!o.queries,
  };
  const label = () => t(WS_LABEL[st.answer?.provider || st.avail?.provider] || '') || st.avail?.label || '';
  const setMode = (mode) => { st.mode = mode; o.onState?.(); };
  const savedFor = (who) => st.saved.get(who) || new Set();

  const h = () => ({
    t, esc, safeUrl, icon, label: label(), meeting: o.meeting || '', fallback: st.avail?.fallback, eventPage: st.eventPage,
    showHidden: st.showHidden, howOpen: st.howOpen, selected: st.selected, expanded: st.expanded,
    canSave: (who) => !!o.person?.(who), savedFor,
  });

  const html = () => {
    if (st.mode === 'closed' && !st.answer) {
      if (o.entry === false) return '';
      const hint = st.avail && !st.avail.ok ? st.avail.reason || '' : t('Shows what would be searched before anything is sent.');
      return `<div class="web-entry"><button type="button" class="btn sm" data-web-open>${icon('globe', 'sm')} ${esc(o.title || t('Search the web'))}</button><span class="xsmall muted">${esc(hint)}</span></div>`;
    }
    let inner;
    if (st.avail && !st.avail.ok && st.mode !== 'done') {
      inner = `<div class="banner warn web-problem" role="status">${icon('alert')}<div class="grow"><div><b>${esc(t('Web search is not set up'))}</b></div><div class="xsmall">${esc(st.avail.reason || '')}</div></div><div class="row"><button type="button" class="btn sm ghost" data-web-settings>${icon('settings', 'sm')} ${t('Search settings')}</button><button type="button" class="btn sm" data-web-cancel>${t('Close')}</button></div></div>`;
    } else if (st.mode === 'compose' || st.mode === 'searching') inner = webComposer(st.queries, h());
    else inner = webResults(st.answer, h());
    const clear = st.mode === 'done' && o.clearable !== false ? `<button type="button" class="btn ghost xs" data-web-clear title="${esc(t('Drop these results'))}">${icon('x', 'sm')} ${t('Clear')}</button>` : '';
    const edit = st.mode === 'done' ? `<button type="button" class="btn ghost xs" data-web-edit>${icon('edit', 'sm')} ${t('Edit searches')}</button>${clear}` : '';
    const heading = st.mode === 'done' ? o.titleDone || t('From the web') : o.title || t('Search the web');
    const head = o.bare ? (edit ? `<div class="web-head">${edit}</div>` : '') : `<div class="web-head"><h3>${icon('globe', 'sm')}${esc(heading)}</h3>${edit}</div>`;
    return `${head}${inner}`;
  };
  const draw = () => { root.innerHTML = html(); root.classList.toggle('busy', st.mode === 'searching'); };

  // the composer's fields write into st.queries as you type, so a re-draw keeps what you changed
  const readComposer = () => {
    root.querySelectorAll('[data-wq-q]').forEach((x) => { st.queries[Number(x.dataset.wqQ)].q = x.value; });
    root.querySelectorAll('[data-wq-on]').forEach((x) => { st.queries[Number(x.dataset.wqOn)].on = x.checked; });
  };
  const focusField = (i) => { const f = root.querySelector(`[data-wq-q="${i}"]`); if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } };
  const ticked = () => st.queries.filter((x) => x.on && String(x.q).trim()).map(({ who, q }) => ({ who, q: String(q).trim() }));

  const ensureQueries = async () => {
    if (st.suggested || !o.suggest) return;
    st.suggested = true;
    try { const s = await o.suggest(); st.queries = (s.queries || []).map((x, i) => ({ id: x.id || `s${i}`, on: x.on !== false, ...x })); if (s.eventPage) st.eventPage = s.eventPage; } catch (e) { st.suggested = false; fail(e); }
  };
  const open = async () => {
    if (!st.avail) st.avail = await api('GET', '/api/web-search').catch(() => null);
    await ensureQueries();
    setMode('compose'); draw();
    focusField(st.queries.findIndex((x) => x.on));
  };
  const search = async (queries) => {
    st.sent = queries;
    setMode('searching'); draw();
    root.querySelectorAll('input, textarea, button').forEach((x) => { x.disabled = true; });
    const go_ = root.querySelector('[data-web-go], [data-web-retry]');
    if (go_) go_.innerHTML = `<span class="spinner"></span> ${t('Searching…')}`;
    try {
      st.answer = await o.search(queries);
      Object.assign(st, { selected: undefined, expanded: new Set(), showHidden: false, howOpen: false });
      if (st.answer?.eventPage) st.eventPage = st.answer.eventPage;
      // names the Meetup event page lists, with no search of their own yet: offered, unticked, the next time the searches are edited
      for (const p of st.answer?.suggestedPeople || []) {
        if (!p?.name || st.queries.some((x) => x.who === p.name)) continue;
        st.queries.push({ id: `meetup${st.queries.length}`, who: p.name, q: `"${p.name}"`, on: false, why: p.why || 'Named on the Meetup event page', added: true });
      }
      setMode('done'); draw(); o.onAnswer?.(st.answer);
    } catch (err) { setMode(st.answer ? 'done' : 'compose'); draw(); fail(err); }
  };

  root.addEventListener('input', (e) => {
    const f = e.target.closest('[data-wq-q]');
    if (!f) return;
    st.queries[Number(f.dataset.wqQ)].q = f.value;
    const go_ = root.querySelector('[data-web-go]');
    const n = ticked().length;
    if (go_) { go_.disabled = !n; go_.lastChild.textContent = ` ${n > 1 ? t('Search ({n})', { n }) : t('Search')}`; }
  });
  root.addEventListener('change', (e) => {
    const c = e.target.closest('[data-wq-on]');
    if (!c) return;
    readComposer();
    // at most five searches go out at once: ticking a sixth unticks the oldest other one
    if (c.checked && st.queries.filter((x) => x.on).length > MAX_SEARCHES) st.queries.find((x, i) => x.on && i !== Number(c.dataset.wqOn)).on = false;
    draw();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('[data-wq-q]')) { e.preventDefault(); readComposer(); if (ticked().length) void search(ticked()); return; }
    // tabs: arrows move between subjects, as a tab list should
    const tab = e.target.closest('[data-web-tab]');
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const tabs = [...root.querySelectorAll('[data-web-tab]')];
    const at = tabs.indexOf(tab);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (at + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    e.preventDefault(); st.selected = next; draw(); root.querySelector(`[data-web-tab="${next}"]`)?.focus();
  });
  // <details> remembers itself while it is on screen; this keeps it across a redraw
  root.addEventListener('toggle', (e) => { if (e.target.matches?.('.web-how')) st.howOpen = e.target.open; }, true);

  const keep = async (btn) => {
    const who = btn.dataset.webWho, p = o.person?.(who);
    if (!p) return;
    btn.disabled = true;
    try {
      const r = await api('POST', '/api/people/profiles', { name: p.name, email: p.email || '', uri: btn.dataset.webSave });
      st.saved.set(who, new Set([...savedFor(who), r.account]));
      draw(); done(t('Kept on {name}', { name: p.name })); o.onKept?.();
    } catch (err) { btn.disabled = false; fail(err); }
  };
  const letGo = async (btn) => {
    const who = btn.dataset.webWho, p = o.person?.(who);
    if (!p) return;
    btn.disabled = true;
    try {
      await api('DELETE', `/api/people/${encodeURIComponent(p.key || p.name.toLowerCase())}/profiles/${encodeURIComponent(btn.dataset.webUnsave)}`);
      const left = savedFor(who); left.delete(btn.dataset.webUnsave); st.saved.set(who, left);
      // a profile the server had already marked as kept is no longer
      for (const r of st.answer?.results || []) if (r.account === btn.dataset.webUnsave) delete r.keptBy;
      draw(); o.onKept?.();
    } catch (err) { btn.disabled = false; fail(err); }
  };

  root.addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el || el.disabled) return;
    if (el.matches('[data-web-open], [data-web-edit]')) void open();
    else if (el.matches('[data-web-clear]')) {
      // the answer was not what was wanted: drop it (nothing is stored; the searches stay for the next try, kept profiles stay kept)
      Object.assign(st, { answer: null, sent: null, selected: undefined, expanded: new Set(), showHidden: false, howOpen: false });
      setMode('closed'); draw(); o.onClear?.();
    } else if (el.matches('[data-web-cancel]')) { setMode(st.answer ? 'done' : 'closed'); draw(); }
    else if (el.matches('[data-wq-add]')) {
      readComposer();
      st.queries.push({ id: `add${st.queries.length}`, who: '', q: '', on: st.queries.filter((x) => x.on).length < MAX_SEARCHES, added: true });
      draw(); focusField(st.queries.length - 1);
    } else if (el.matches('[data-wq-del]')) { readComposer(); st.queries.splice(Number(el.dataset.wqDel), 1); draw(); }
    else if (el.matches('[data-web-go]')) { readComposer(); if (ticked().length) void search(ticked()); }
    else if (el.matches('[data-web-retry]')) void search(st.sent || ticked());
    else if (el.matches('[data-web-hidden]')) { st.showHidden = !st.showHidden; draw(); }
    else if (el.matches('[data-web-tab]')) { st.selected = Number(el.dataset.webTab); draw(); root.querySelector(`[data-web-tab="${st.selected}"]`)?.focus(); }
    else if (el.matches('[data-web-more]')) { const k = el.dataset.webMore; if (!st.expanded.delete(k)) st.expanded.add(k); draw(); }
    else if (el.matches('[data-web-save]')) void keep(el);
    else if (el.matches('[data-web-unsave]')) void letGo(el);
    else if (el.matches('[data-web-settings]')) (o.onSettings || (() => go(`#/settings/ai?find=${encodeURIComponent('Internet research')}`)))();
  });

  draw();
  return {
    open,
    get mode() { return st.mode; },
    get answer() { return st.answer; },
    get sent() { return st.sent; },
    get available() { return st.avail; },
  };
}
