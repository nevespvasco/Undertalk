import { S, $, $$, api, t, esc, icon, toast, fail, go, avatar, debounce, menu, menuIsOpen, promptDialog, confirmDialog, PLATFORMS, callLabel, tip, findOnPage } from './lib.js';
import { logo } from './icons.js';
import { loadLang, setLang } from './i18n.js';
import { events, ApiError } from './api.js';
import { translateChip, translateMenu } from './translate-chip.js';
import { startRecording, stopRecording, renderRecbar, syncRec, handleCaptureRequest, takeNotesFor, recordDetected, recEvents, setRecConsent } from './recording.js';
import { copyNotice, setConsent } from './consent.js';
import { openPalette } from './palette.js';
import { watchLists } from './lists.js';
import { openImport, openExport } from './views/transfer.js';
import { loadGrok } from './grok-sheet.js';
import { openBrief } from './brief.js';
import { circleReveal, centreOf, WORKSPACE_MOTION } from './circle-reveal.js';
import { setupOnFirstRun } from './views/setup.js';
import { DOORS, door, doorOf, isCurrent } from './nav.js';

const appEl = $('#app'), sidebar = $('#sidebar'), main = $('#main'), topbar = $('#topbar');

// ---------- data ----------
// `state`: the state the caller has just fetched (boot does), so it is not fetched twice
export async function refreshCounts(state = null) {
  const [spaces, tags, st] = await Promise.all([api('GET', '/api/spaces'), api('GET', '/api/tags'), state || api('GET', '/api/state')]);
  S.spaces = spaces; S.tags = tags; S.state = st;
  renderSidebar();
}
window.addEventListener('wb:refresh', debounce(() => refreshCounts().catch(() => {}), 250));

export function applyTheme() {
  document.documentElement.dataset.theme = S.settings.theme;
  setLang(S.settings.language);
  appEl.classList.toggle('collapsed', !!S.settings.sidebarCollapsed);
  appEl.classList.toggle('ws-insights', inInsights());
  const sk = $('.skip'); if (sk) sk.textContent = t('Skip to content');
}

// ---------- the two workspaces (specs/insights-workspace) ----------
// Studio: the four doors, for recording, importing, setting up and writing. Insights: no side menu, one clean page of search,
// widgets and Ask. The same pages open in both; only the frame around them changes.
const inInsights = () => S.settings?.workspace === 'insights';
// The new frame grows from where it was asked for (origin: the control clicked; none for a keyboard command) as a circle.
// While the circle's picture of the new page is taken the screen is held, so everything slow happens before it, while the old page
// is still live: the setting is saved and the page it opens on loads all its data, both at once. The circle then opens onto a
// finished page, and nothing on it moves afterwards. Asked again while a switch runs, it joins that one (a second transition
// would cut the first short); asked for the other workspace, it follows.
const PREPARE_WAIT = 400, DRAW_WAIT = 250, PREPARED_FRESH = 3000;
const later = (ms) => new Promise((r) => setTimeout(r, ms));
let switching = null, switchingTo = null;
let preparedSlot = null;   // { name, data, at }: what a switch loaded for the page it opens on; route() takes it once
export function setWorkspace(ws, opts = {}) {
  if (switching) return switchingTo === ws ? switching : switching.then(() => setWorkspace(ws, opts));
  switchingTo = ws;
  return (switching = switchWorkspace(ws, opts).finally(() => { switching = null; switchingTo = null; }));
}
async function switchWorkspace(ws, { stay = false, origin } = {}) {
  const changes = S.settings.workspace !== ws;
  const animates = appEl.classList.contains('ws-insights') !== (ws === 'insights');
  const target = ws === 'insights' ? '#/insights' : '#/';
  const loads = ws === 'insights' ? { name: 'insights', load: () => loadPage('insights').then((v) => v.preload()) } : { name: '', load: () => loadPage('').then((v) => v.preload()) };
  let data = null;
  // not the circle's time: a page that cannot load in time is drawn inside the circle instead, as before (the bar shows it is busy)
  const busy = setTimeout(() => appEl.classList.add('loading'), 150);
  try {
    const [saved, got] = await Promise.all([
      changes ? api('PUT', '/api/settings', { workspace: ws }) : null,
      !stay && animates ? Promise.race([loads.load().catch(() => null), later(PREPARE_WAIT).then(() => null)]) : null,
    ]);
    if (changes) S.settings = saved;
    data = got;
  } finally { clearTimeout(busy); appEl.classList.remove('loading'); }
  preparedSlot = data && { name: loads.name, data, at: Date.now() };
  const swap = async () => {
    applyTheme(); renderTopbar();
    if (stay) return;
    const drawn = (async () => {
      if (location.hash === target) { await route(); return; }
      history.pushState(null, '', target);   // like go(), but no hashchange: the page is drawn here, inside the circle, once
      await route();
    })();
    // a page that is still not drawn must not be shown in the new frame (Insights' columns beside the Studio rail): empty until it is
    if (!(await Promise.race([drawn.then(() => true), later(DRAW_WAIT).then(() => false)]))) main.replaceChildren();
  };
  if (!animates) { await swap(); return; }
  const { finished } = await circleReveal(origin || centreOf(null), swap, WORKSPACE_MOTION);
  await Promise.race([finished, later(WORKSPACE_MOTION.duration + 400)]);
  preparedSlot = null;
}

// ---------- drawer (phone/tablet sidebar) ----------
function setDrawer(open) {
  appEl.classList.toggle('drawer', open);
  $('[data-top="drawer"]')?.setAttribute('aria-expanded', String(open));
}

// ---------- routing ----------
// Pages are loaded when they are first opened: reading all 26 at start was 700 KB of code that the first page never used. The
// browser keeps what it has loaded, so a page is a request once; the ones people reach first are fetched when the app is idle (below).
const PAGES = {
  home: () => import('./views/home.js'),
  meetings: () => import('./views/meetings.js'),
  note: () => import('./views/note.js'),
  calendar: () => import('./views/calendar.js'),
  actions: () => import('./views/actions.js'),
  topics: () => import('./views/topics.js'),
  glossary: () => import('./views/glossary.js'),
  dictations: () => import('./views/dictations.js'),
  briefings: () => import('./views/briefings.js'),
  people: () => import('./views/people.js'),
  chat: () => import('./views/chat.js'),
  integrations: () => import('./views/integrations.js'),
  settings: () => import('./views/settings.js'),
  activity: () => import('./views/activity.js'),
  sources: () => import('./views/sources.js'),
  access: () => import('./views/access.js'),
  documents: () => import('./views/documents.js'),
  inbox: () => import('./views/inbox.js'),
  promises: () => import('./views/promises.js'),
  tasks: () => import('./views/tasks.js'),
  review: () => import('./views/review.js'),
  wrapup: () => import('./views/wrapup.js'),
  projects: () => import('./views/projects.js'),
  ideas: () => import('./views/ideas.js'),
  rules: () => import('./views/rules.js'),
  insights: () => import('./views/insights.js'),
};
const ROUTES = {
  '': 'home', meetings: 'meetings', note: 'note', calendar: 'calendar', actions: 'actions', topics: 'topics', glossary: 'glossary', dictations: 'dictations', briefings: 'briefings', people: 'people', chat: 'chat', integrations: 'integrations', settings: 'settings', activity: 'activity', sources: 'sources', access: 'access', documents: 'documents', inbox: 'inbox', promises: 'promises', tasks: 'tasks', review: 'review', wrapup: 'wrapup', projects: 'projects', ideas: 'ideas', rules: 'rules', insights: 'insights', topic: 'topics', term: 'glossary', person: 'people', project: 'projects',
};
const pageOf = (name) => (Object.hasOwn(ROUTES, name) ? ROUTES[name] : 'home');
const loadPage = (name) => PAGES[pageOf(name)]();
// Each page gets a signal that aborts when the next one starts, and alive(): a slow page that comes back after the user has
// moved on must not draw over the new one (views check alive() after their awaits; route() drops what a stale one throws).
// Listeners and timers a page adds to document/window go with { signal: S.route.signal }.
let routeSeq = 0, routeAc = null, shownSeq = 0;
async function route() {
  routeAc?.abort();
  const ac = routeAc = new AbortController(), seq = ++routeSeq;
  const alive = () => seq === routeSeq;
  S.route = { signal: ac.signal, alive };
  const hash = location.hash.replace(/^#\/?/, '');
  const [path, qs] = hash.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const params = new URLSearchParams(qs || '');
  let name = parts[0] || '';
  if (name === 'space' && parts[1]) { params.set('space', parts[1]); name = 'meetings'; }
  if (name === 'search') { openPalette(params.get('q') || ''); name = ''; }
  // what a switch of workspace loaded for this page (used once, and only if it is fresh and is for this very page)
  const prepared = preparedSlot?.name === name && Date.now() - preparedSlot.at < PREPARED_FRESH ? preparedSlot.data : undefined;
  preparedSlot = null;
  S.view = { name: name || 'home', parts, params };
  if (!keepDrawer) setDrawer(false);   // a door tapped in the drawer opens its list there; a page link closes the drawer
  keepDrawer = false;
  renderSidebar();
  if (inInsights()) renderTopbar();   // its tabs mark the page on screen
  main.scrollTop = 0; main.classList.remove('fit');
  // Every page starts with none of the previous page's handlers: views set main.onclick & co., and one left behind would answer
  // the next page's buttons (a Briefings "delete" handler once fired on Action items).
  for (const k of ['onclick', 'onchange', 'oninput', 'onsubmit', 'onkeydown', 'ondblclick']) main[k] = null;
  const slow = setTimeout(() => { appEl.classList.add('loading'); main.setAttribute('aria-busy', 'true'); }, 220);
  try {
    const view = await loadPage(name);
    if (!alive()) return;   // the person moved on while it loaded
    await view.render(main, { parts, params, name, signal: ac.signal, alive, prepared });
  } catch (e) {
    if (!alive() || e?.name === 'AbortError') return;
    if (e instanceof ApiError && e.status === 404) { toast(t('That item no longer exists.'), { error: true }); go('#/'); return; }
    fail(e);
    main.innerHTML = `<div class="page"><div class="banner danger mt" role="alert">${icon('alert')}<div class="grow">${esc(e.message)}</div><a class="btn sm" href="#/">${t('Home')}</a></div></div>`;
  } finally {
    clearTimeout(slow);
    if (alive()) { appEl.classList.remove('loading'); main.removeAttribute('aria-busy'); shownSeq = seq; if (main.firstElementChild) main.firstElementChild.dataset.route = seq; if (params.get('find')) findOnPage(main, params.get('find')); }
    // A page that does not check alive() came back late and replaced the newer page that was already drawn: draw that one again
    else if (shownSeq > seq && main.firstElementChild?.dataset.route !== String(shownSeq)) route().catch(fail);
  }
}
window.addEventListener('hashchange', route);
let keepDrawer = false;

// ---------- sidebar ----------
function navlink(href, ic, label, { count, current = '', title } = {}) {
  return `<a class="navlink" href="${href}" ${current} title="${esc(title || label)}">${ic}<span class="lbl">${esc(label)}</span>${count ? `<span class="count">${count}</span>` : ''}</a>`;
}
// Spaces and tags can grow without end: each is a folding group that shows the first few (plus the one open now) and
// lists the rest in its own short scroll on demand, so Sources and the account stay within reach.
const SIDE_FIRST = 5;
const sideAll = new Set();
const sideClosed = (k) => { try { return localStorage.getItem(`wb.side.${k}`) === '0'; } catch { return false; } };
function sideGroup(key, label, addAct, addLabel, items, emptyText) {
  const closed = sideClosed(key), all = sideAll.has(key);
  const shown = all ? items : items.filter((it, i) => i < SIDE_FIRST || it.on);
  return `<div class="side-group${closed ? ' closed' : ''}" data-group="${key}">
    <div class="side-label"><button type="button" class="side-toggle" data-act="side-toggle" aria-expanded="${!closed}">${icon('chevdown', 'sm')}<span>${esc(label)}</span>${items.length ? `<span class="n">${items.length}</span>` : ''}</button><button class="btn ghost icon xs" data-act="${addAct}" title="${esc(addLabel)}" aria-label="${esc(addLabel)}">${icon('plus', 'sm')}</button></div>
    ${closed ? '' : `<nav class="nav${all ? ' side-list' : ''}">${shown.map((it) => it.html).join('') || `<div class="xsmall faint side-more" style="padding:2px 10px">${esc(emptyText)}</div>`}</nav>
    ${items.length > SIDE_FIRST ? `<button type="button" class="side-more-btn side-more" data-act="side-all">${all ? t('Show less') : t('Show all {n}', { n: items.length })}</button>` : ''}`}</div>`;
}
// The sidebar is a rail of four doors (ui/nav.js) with the Record button, and next to it the open door's own pages.
// "Compact sidebar" keeps only the rail.
export function renderSidebar() {
  const st = S.state?.stats || {};
  const src = S.state?.sources || {};
  const p = S.view.params || new URLSearchParams();
  const inMeetings = S.view.name === 'meetings';
  const imported = Object.entries(src).filter(([k]) => !['recorded', 'manual'].includes(k)).reduce((a, [, v]) => a + v, 0);
  const counts = { notes: st.notes, openActions: st.openActions, topics: st.topics, glossary: st.glossary, dictations: st.dictations, recorded: (src.recorded || 0) + (src.manual || 0), imported, documents: st.documents, inbox: st.inbox };
  const name = S.settings?.userName || t('Local account');
  const open = door(doorOf(S.view.name));
  const link = (l) => navlink(l.href, icon(l.icon), t(l.label), { count: l.count ? counts[l.count] : 0, current: isCurrent(l, S.view) ? 'aria-current="page"' : '', title: l.title ? t(l.title) : undefined });
  const spaces = () => sideGroup('spaces', t('Spaces'), 'new-space', t('New space'), S.spaces.map((f) => ({ on: inMeetings && p.get('space') === f.id, html: navlink(`#/meetings?space=${f.id}`, icon('folder'), f.name, { count: f.notes, current: inMeetings && p.get('space') === f.id ? 'aria-current="page"' : '' }) })), t('Group meetings into spaces'));
  const tags = () => sideGroup('tags', t('Tags'), 'new-tag', t('New tag'), S.tags.map((tg) => ({ on: inMeetings && p.get('tag') === tg.id, html: `<a class="navlink" href="#/meetings?tag=${tg.id}" ${inMeetings && p.get('tag') === tg.id ? 'aria-current="page"' : ''} title="${esc(tg.name)}" data-tag="${tg.id}"><span class="tagdot" style="background:${tg.color}"></span><span class="lbl">${esc(tg.name)}</span><span class="count">${tg.notes || ''}</span></a>` })), t('No tags yet'));
  const settingsSearch = () => `<button type="button" class="side-search" data-act="search-settings">${icon('search', 'sm')}<span class="grow">${t('Search settings…')}</span><kbd>Ctrl K</kbd></button>`;
  const section = (s) => (s.special === 'spaces' ? spaces() : s.special === 'tags' ? tags() : s.special === 'settings-search' ? settingsSearch()
    : `${s.label ? `<div class="side-label">${t(s.label)}</div>` : ''}<nav class="nav">${s.links.map(link).join('')}</nav>${s.note ? `<p class="door-note">${t(s.note)}</p>` : ''}`);
  const rec = S.rec?.active;
  const collapsed = !!S.settings?.sidebarCollapsed;
  sidebar.innerHTML = `
    <nav class="rail" aria-label="${t('Main sections')}">
      <a class="rail-logo" href="#/" title="Undertalk" aria-label="Undertalk">${logo()}</a>
      ${DOORS.map((d) => `<a class="door" href="${d.href}" ${d.id === open.id ? 'aria-current="page"' : ''} title="${esc(t(d.hint))}">${icon(d.icon)}<span>${esc(t(d.label))}</span></a>`).join('')}
      <span class="rail-spacer"></span>
      <button class="door ws-door" data-act="ws-insights" title="${esc(t('Switch to Insights: search, widgets and Ask on one clean page'))}">${icon('graph')}<span>${t('Insights')}</span></button>
      <button class="door rec-door${rec ? ' live' : ''}" data-act="${rec ? 'rec-open' : 'record'}" title="${esc(rec ? t('Go to the meeting being recorded') : t('Start recording a meeting'))}"><span class="rec-bubble">${rec ? '<span class="dot-rec"></span>' : icon('mic')}</span><span>${rec ? t('Recording') : t('Record')}</span></button>
      <button class="rail-user" data-act="account-menu" aria-haspopup="menu" title="${esc(name)}" aria-label="${esc(name)}">${avatar(name)}</button>
      <button class="door rail-small" data-act="collapse" aria-pressed="${!collapsed}" title="${esc(collapsed ? t('Show the side panel') : t('Hide the side panel'))}" aria-label="${esc(collapsed ? t('Show the side panel') : t('Hide the side panel'))}">${icon('sidebar')}</button>
    </nav>
    <div class="door-panel">
      <div class="door-head"><h2>${esc(t(open.label))} ${tip(esc(t(open.hint)))}</h2></div>
      <div class="side-scroll">${open.sections.map(section).join('')}</div>
      <div class="side-foot">
        <button class="usercard" data-act="account-menu" aria-haspopup="menu" title="${esc(name)}">${avatar(name, { cls: 'lg' })}<span class="who"><b>${esc(name)}</b><span>${esc(S.settings?.userEmail || S.settings?.google?.email || t('Everything stays on this device'))}</span></span><span class="chev">${icon('chevdown', 'sm')}</span></button>
      </div>
    </div>`;
}
let menuWasOpen = false;
sidebar.addEventListener('mousedown', (e) => { menuWasOpen = menuIsOpen() && !!e.target.closest('[data-act="account-menu"]'); }, true);
sidebar.addEventListener('click', async (e) => {
  const doorLink = e.target.closest('a.door');
  if (doorLink && appEl.classList.contains('drawer') && doorLink.getAttribute('href') !== (location.hash || '#/')) keepDrawer = true;
  const a = e.target.closest('[data-act]')?.dataset.act;
  if (!a) return;
  e.preventDefault();
  try {
    if (a === 'account-menu') {
      if (menuWasOpen) { menuWasOpen = false; return; }
      const el = e.target.closest('[data-act]');
      const m = menu(el, [
        { label: t('Integrations'), icon: 'plug', href: '#/integrations' },
        { label: t('Settings'), icon: 'settings', href: '#/settings' },
        ...(S.lock?.enabled ? ['sep', { label: t('Lock now'), icon: 'lock', run: async () => { await api('POST', '/api/lock/lock'); showLock(); } }] : []),
      ]);
      if (m) m.style.minWidth = `${el.offsetWidth}px`;
    }
    else if (a === 'side-toggle') { const k = e.target.closest('[data-group]').dataset.group; try { localStorage.setItem(`wb.side.${k}`, sideClosed(k) ? '1' : '0'); } catch { /* remembered for this view only */ } renderSidebar(); }
    else if (a === 'side-all') { const k = e.target.closest('[data-group]').dataset.group; if (!sideAll.delete(k)) sideAll.add(k); renderSidebar(); if (sideAll.has(k)) sidebar.querySelector(`[data-group="${k}"] .side-list`)?.scrollIntoView({ block: 'nearest' }); }
    else if (a === 'record') void startRecording(null);   // startRecording reports its own errors
    else if (a === 'ws-insights') await setWorkspace('insights', { origin: centreOf(e.target.closest('[data-act]')) });
    else if (a === 'search-settings') openPalette('', { kind: 'settings' });
    else if (a === 'rec-open') go(`#/note/${S.rec.noteId}`);
    else if (a === 'collapse') { S.settings = await api('PUT', '/api/settings', { sidebarCollapsed: !S.settings.sidebarCollapsed }); applyTheme(); }
    else if (a === 'new-space') { const name = await promptDialog(t('New space'), '', { placeholder: t('e.g. Customers, Hiring, Product') }); if (name) { const sp = await api('POST', '/api/spaces', { name }); await refreshCounts(); go(`#/meetings?space=${sp.id}`); } }
    else if (a === 'new-tag') { const name = await promptDialog(t('New tag'), '', { placeholder: t('e.g. Important') }); if (name) { await api('POST', '/api/tags', { name }); await refreshCounts(); } }
  } catch (err) { fail(err); }
});
sidebar.addEventListener('contextmenu', (e) => {
  const tg = e.target.closest('[data-tag]');
  if (!tg) return;
  e.preventDefault();
  const tag = S.tags.find((x) => x.id === tg.dataset.tag);
  menu(tg, [
    { label: t('Rename'), icon: 'edit', run: async () => { const n = await promptDialog(t('Rename tag'), tag.name); if (n) { await api('PATCH', `/api/tags/${tag.id}`, { name: n }); await refreshCounts(); } } },
    { label: t('Change colour'), icon: 'tag', run: async () => { const cols = ['#7c5cff', '#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#ec4899', '#14b8a6', '#64748b']; const i = (cols.indexOf(tag.color) + 1) % cols.length; await api('PATCH', `/api/tags/${tag.id}`, { color: cols[i] }); await refreshCounts(); } },
    'sep',
    { label: t('Delete tag'), icon: 'trash', danger: true, run: async () => { if (await confirmDialog(t('Delete the tag “{name}”? Meetings keep everything else.', { name: tag.name }))) { await api('DELETE', `/api/tags/${tag.id}`); await refreshCounts(); } } },
  ]);
});

// ---------- topbar ----------
// What is live (a recording, dictation, a detected call) is shown in both workspaces: a microphone in use is never invisible.
const liveInds = (rec, det) => `${S.dictation === 'listening' ? `<button class="live-ind" data-top="dictation" title="${t('Dictation is listening. Click to stop.')}"><span class="dot-rec"></span><span class="t">${t('Dictating')}</span></button>` : ''}
    ${rec ? `<button class="live-ind" data-top="live"><span class="dot-rec"></span><span class="t">${t('Recording')}</span></button>` : det ? `<button class="live-ind detected" data-top="detected" aria-label="${esc(`${callLabel(S.detector) || t('Meeting')} · ${t('live')} — ${t('Take notes')}`)}">${icon('video', 'sm')}<span class="t">${esc(callLabel(S.detector) || t('Meeting'))} · ${t('live')}</span></button>` : ''}`;
// Insights' top bar: a few quiet places on the left, search and the way back to Studio on the right
const INSIGHT_TABS = [['#/insights', 'Insights', 'graph', ['insights']], ['#/meetings', 'Meetings', 'video', ['meetings', 'note']], ['#/people', 'People', 'users', ['people', 'person']], ['#/topics', 'Topics', 'hash', ['topics', 'topic']]];
export function renderTopbar() {
  const rec = S.rec.active;
  const det = S.detector?.active && !rec;
  if (inInsights()) {
    topbar.innerHTML = `<nav class="ins-tabs" aria-label="${t('Insights')}"><a class="ins-logo" href="#/insights" aria-label="Undertalk">${logo()}</a>
        ${INSIGHT_TABS.map(([h, l, ic, views]) => `<a class="ins-tab" href="${h}" ${views.includes(S.view?.name) ? 'aria-current="page"' : ''}>${icon(ic, 'sm')}<span>${t(l)}</span></a>`).join('')}</nav>
      <span class="spacer"></span>
      ${liveInds(rec, det)}
      <button class="btn ghost sm" data-top="search" title="${t('Search meetings, topics, people, quotes…')}" aria-label="${t('Search')}">${icon('search', 'sm')}<kbd>${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</kbd></button>
      <button class="btn soft sm" data-top="studio" title="${esc(t('Switch to Studio: record, import, set up and write'))}">${icon('sidebar', 'sm')}<span>${t('Studio')}</span></button>`;
    renderSidebar();
    return;
  }
  topbar.innerHTML = `
    <button class="btn ghost icon menu-btn" data-top="drawer" aria-label="${t('Menu')}" aria-controls="sidebar" aria-expanded="${appEl.classList.contains('drawer')}">${icon('menu')}</button>
    <button class="searchpill" data-top="search">${icon('search')}<span>${t('Search meetings, topics, people, quotes…')}</span><kbd>${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</kbd></button>
    <span class="spacer"></span>
    ${liveInds(rec, det)}
    <button class="btn" data-top="import" title="${t('Import')}" aria-label="${t('Import')}">${icon('upload')}<span class="lbl-sm">${t('Import')}</span></button>
    ${rec ? '' : translateChip('data-top="translate"')}
    ${rec ? '' : `<button class="btn primary" data-top="record">${icon('mic')}<span class="lbl-sm">${t('Record')}</span></button>`}`;
  renderSidebar();   // the rail's Record button follows the recording too
}
topbar.addEventListener('click', async (e) => {
  const a = e.target.closest('[data-top]')?.dataset.top;
  if (!a) return;
  if (a === 'drawer') setDrawer(!appEl.classList.contains('drawer'));
  else if (a === 'search') openPalette();
  else if (a === 'import') openImport().catch(fail);
  else if (a === 'dictation') api('POST', '/api/dictation/toggle').catch(fail);
  else if (a === 'translate') {
    const noteId = /^#\/note\/([\w-]+)/.exec(location.hash)?.[1];
    translateMenu(e.target.closest('[data-top]'), { noteId: noteId && !(S.rec.active && S.rec.noteId === noteId) ? noteId : undefined }).catch(fail);
  }
  else if (a === 'record') void startRecording(null);
  else if (a === 'studio') setWorkspace('studio', { origin: centreOf(e.target.closest('[data-top]')) }).catch(fail);
  else if (a === 'live') go(`#/note/${S.rec.noteId}`);
  else if (a === 'detected') recordDetected(S.detector).catch(fail);
});
$('.scrim').addEventListener('click', () => setDrawer(false));

// skip link: first stop for keyboard users (a button, so it never touches the hash router)
const skip = document.createElement('button');
skip.className = 'skip'; skip.type = 'button'; skip.textContent = t('Skip to content');
skip.addEventListener('click', () => main.focus());
document.body.prepend(skip);
main.addEventListener('scroll', () => topbar.classList.toggle('scrolled', main.scrollTop > 4), { passive: true });
watchLists(main);   // long lists: a page of rows and "Show more", or a fixed height with its own scroll (lists.js)

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && appEl.classList.contains('drawer')) { setDrawer(false); $('[data-top="drawer"]')?.focus(); return; }
  const tab = e.target.closest?.('[role="tab"]');
  if (tab && !e.metaKey && !e.ctrlKey && !e.altKey && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
    const tabs = [...tab.closest('[role="tablist"]')?.querySelectorAll('[role="tab"]') || []];
    if (tabs.length > 1) {
      e.preventDefault();
      const i = tabs.indexOf(tab);
      tabs[e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length].focus();
      return;
    }
  }
  const mod = e.metaKey || e.ctrlKey;
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  else if (mod && e.key === '/') { e.preventDefault(); openPalette(); }
  else if (mod && e.shiftKey && e.key.toLowerCase() === 'r') { e.preventDefault(); S.rec.active ? stopRecording().catch(fail) : void startRecording(null); }
  else if (mod && e.key.toLowerCase() === 'i' && !typing) { e.preventDefault(); openImport().catch(fail); }
  else if (!typing && !mod && e.key === '/') { e.preventDefault(); openPalette(); }
  else if (!typing && !mod && e.key === 'g') { awaitingGo = true; setTimeout(() => { awaitingGo = false; }, 900); }
  else if (!typing && awaitingGo) {
    const to = { h: '#/', m: '#/meetings', c: '#/calendar', a: '#/actions', t: '#/topics', l: '#/glossary', p: '#/people', s: '#/settings' }[e.key];
    awaitingGo = false;
    if (to) go(to);
  }
});
let awaitingGo = false;

// ---------- live events ----------
function connectEvents() {
  const bump = () => window.dispatchEvent(new Event('wb:refresh'));
  const viewEvent = (type, data) => window.dispatchEvent(new CustomEvent('wb:event', { detail: { type, data } }));
  events({
    '*': (type, data) => viewEvent(type, data),
    open: async () => { void loadGrok(); try { syncRec(await api('GET', '/api/recording')); S.detector = await api('GET', '/api/detector'); S.dictation = (await api('GET', '/api/dictation').catch(() => null))?.state; renderTopbar(); } catch { /* server restarting */ } },
    ...recEvents({ renderTopbar }),
    'note.created': bump, 'note.deleted': (d) => { bump(); if (S.view.name === 'note' && S.view.parts[1] === d.id) go('#/'); },
    'knowledge.changed': bump, 'dictations.changed': bump, 'note.insights': bump, 'sources.changed': bump, 'people.changed': bump, 'assertions.changed': bump, 'reminders.changed': bump,
    'reminder.due': (d) => toast(d.text || t('{n} more things are waiting in your Inbox', { n: d.more }), { iconName: 'bell', timeout: 0, actions: [{ label: t('Open Inbox'), primary: true, run: () => go('#/inbox') }, { label: t('Later'), run: () => {} }] }),
    'account.changed': async () => { S.settings = await api('GET', '/api/settings'); applyTheme(); await refreshCounts(); go('#/'); },
    'capture.request': (d) => handleCaptureRequest(d),
    // dictation types into other apps: while it listens the top bar says so, so a forgotten microphone is never invisible
    'dictation.state': (d) => { if (S.dictation !== d.state) { S.dictation = d.state; renderTopbar(); } },
    'note.summarize-failed': (d) => fail(d.message),
    'note.insights-failed': (d) => toast(t('Could not extract topics: {m}', { m: d.message }), { error: true }),
    'meeting.detected': (d) => {
      S.detector = { active: true, apps: d.apps, platform: d.platform, platforms: d.platforms, title: d.title, event: d.event }; renderTopbar();
      S.detectToast?.remove(); S.detectToast = null;
      if (S.rec.active) return;
      const title = d.event?.summary || d.title;
      S.detectToast = toast(`${t('Meeting detected in {apps}', { apps: d.apps.join(', ') })}${title ? ` — ${title}` : ''}`, { iconName: 'video', timeout: 0, actions: [
        { label: t('Take notes'), primary: true, run: () => recordDetected(d) },
        { label: t('Not now'), run: () => {} }] });
    },
    // a second call joined or one left while the meeting goes on (Zoom and Discord at once)
    'meeting.apps-changed': (d) => {
      const joined = (d.platforms || []).filter((p) => !(S.detector?.platforms || []).includes(p));
      S.detector = { ...S.detector, active: true, apps: d.apps, platform: d.platform, platforms: d.platforms }; renderTopbar();
      if (S.rec.active && joined.length) toast(t('{call} is live too: capturing everything the call apps play.', { call: joined.map((p) => PLATFORMS[p] || p).join(' + ') }), { iconName: 'video' });
    },
    'meeting.ended': () => { S.detector = { active: false }; S.detectToast?.remove(); S.detectToast = null; renderTopbar(); if (S.rec.active) toast(t('The call ended. Stop recording?'), { timeout: 20000, actions: [{ label: t('Stop'), primary: true, run: () => stopRecording().catch(fail) }, { label: t('Keep recording'), run: () => {} }] }); },
    // A recording that started by itself stays announced until the person has dealt with the others: told them, or
    // stopped it. The toast has no close button on purpose, and it belongs to its recording: it goes when that one stops.
    'meeting.autostarted': (d) => {
      S.autoToast?.remove();
      const mine = () => S.rec.active && S.rec.noteId === d.noteId;
      S.autoToast = toast(t('Recording started automatically. Do the others on the call know?'), { ok: true, sticky: true, actions: [
        { label: t('Copy notice for the chat'), primary: true, keep: true, run: async () => { await copyNotice(); toast(t('Notice copied: paste it into the meeting chat, then choose “I told them”.'), { ok: true }); } },
        { label: t('I told them'), run: async () => { await setConsent(d.noteId, 'announced'); if (mine()) setRecConsent('announced', d.noteId); } },
        { label: t('Stop recording'), run: async () => { if (mine()) await stopRecording(); } },
      ] });
      bump(); if (d.noteId) go(`#/note/${d.noteId}`);
    },
    'meeting.autostart-failed': (d) => fail(d.message),
    'meeting.starting': (d) => { if (!S.rec.active && S.settings.captureCalendar === 'off') S.startingToast = toast(t('“{title}” is starting', { title: d.event.summary }), { iconName: 'calendar', timeout: 0, actions: [{ label: t('Take notes'), primary: true, run: () => takeNotesFor({ title: d.event.summary, uid: d.event.uid, start: d.event.start, attendees: d.event.attendees, url: d.event.url }, { record: true }) }, { label: t('Prepare'), keep: false, run: () => openBrief({ title: d.event.summary, start: d.event.start, location: d.event.location || '', attendees: d.event.attendees, url: d.event.url || '', description: String(d.event.description || '').slice(0, 2000) }) }, { label: t('Dismiss'), run: () => {} }] }); },
    'model.installed': async () => { S.state = await api('GET', '/api/state'); S.models = await api('GET', '/api/models'); },
    'model.measure-done': async () => { S.state = await api('GET', '/api/state'); S.models = await api('GET', '/api/models'); },
    'model.error': (d) => fail(d.message),
    'import.done': (d) => { bump(); toast(t('Imported and transcribed ({n} lines)', { n: d.segments }), { ok: true, actions: [{ label: t('Open'), run: () => go(`#/note/${d.noteId}`) }] }); },
    'import.failed': (d) => { bump(); fail(d.message); },
    'export.done': (d) => toast(t('Sent to {targets}', { targets: d.targets.join(', ') }), { ok: true }),
    'export.failed': (d) => toast(`${d.target}: ${d.message}`, { error: true }),
    'google.connected': async (d) => { S.settings = await api('GET', '/api/settings'); toast(t('Google Calendar connected ({email})', { email: d.email || '' }), { ok: true }); viewEvent('google.connected', d); },
    'google.error': (d) => fail(d.message),
    'dictation.error': (d) => fail(d.message),
    // an idea said out loud (the second dictation key): shown with Undo, which removes it again
    'dictation.idea': (d) => { toast(`💡 ${d.text}`, { ok: true, timeout: 8000, actions: [{ label: t('Undo'), run: () => api('DELETE', `/api/ideas/${d.id}`).then(() => toast(t('Idea removed'), { ok: true })).catch(fail) }, { label: t('Open'), run: () => go('#/ideas') }] }); },
    'dictation.result': (d) => { if (d.text) toast(`🎙 ${d.text}`, { timeout: 4000, actions: d.id ? [{ label: t('Open'), run: () => go(`#/dictations?focus=${d.id}`) }] : [] }); },
    settings: async () => { S.settings = await api('GET', '/api/settings'); void loadGrok(); applyTheme(); renderSidebar(); renderTopbar(); renderRecbar(); },
  });
}

// ---------- drag & drop import anywhere ----------
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  dragDepth = 0; document.body.classList.remove('dragging');
  if (!e.dataTransfer?.files?.length || e.target.closest('.dropzone')) return;
  e.preventDefault();
  openImport({ files: [...e.dataTransfer.files] }).catch(fail);
});

// ---------- the app lock ----------
// While locked the app answers only this screen. (It keeps recording if a recording was already running.)
function showLock() {
  if ($('#lockscreen')) return;
  const el = document.createElement('div');
  el.id = 'lockscreen';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', t('Locked'));
  el.innerHTML = `<form class="lock-card"><span class="lock-mark">${logo()}</span><h1 class="wordmark">undertalk</h1><p class="muted">${t('Locked. Enter your passphrase.')}</p>
    <input type="password" id="lock-pass" autocomplete="current-password" aria-label="${t('Passphrase')}" autofocus><div class="small lock-err" id="lock-err" role="alert"></div>
    <button class="btn primary" type="submit">${icon('lock', 'sm')} ${t('Unlock')}</button></form>`;
  document.body.append(el);
  const input = el.querySelector('#lock-pass'); input.focus();
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/lock/unlock', { passphrase: input.value }); location.reload(); } catch (err) { el.querySelector('#lock-err').textContent = err.message; input.select(); }
  });
}
window.addEventListener('wb:locked', showLock);

// ---------- boot ----------
async function boot() {
  try {
    [S.settings, S.state, S.templates, S.models] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/state'), api('GET', '/api/templates'), api('GET', '/api/models')]);
    await loadLang(S.settings.language).catch(() => {});   // Portuguese strings only for Portuguese (ui/i18n.js)
    S.detector = S.state.detector;
    S.lock = await api('GET', '/api/lock').catch(() => null);
    applyTheme();
    await refreshCounts(S.state);
    syncRec(S.state.recording);
    renderTopbar();
    connectEvents();
    // Settings › Appearance › Start page: open on the meetings list instead of Home (only when the app opens on Home)
    if (/^#?\/?$/.test(location.hash) && (inInsights() || S.settings.startPage === 'meetings')) history.replaceState(null, '', inInsights() ? '#/insights' : '#/meetings');   // Insights opens on itself   // no hashchange: route() below reads it
    route().catch(fail);
    void setupOnFirstRun();   // the first launch only, and only if something needs attention
    prefetchPages();
  } catch (e) {
    if (e instanceof ApiError && e.status === 423) { showLock(); return; }
    main.innerHTML = `<div class="page"><div class="banner warn mt">${icon('alert')}<div class="grow">${esc(e.message)} — ${e instanceof ApiError && e.status === 401 ? t('open the app from its launcher or the printed login URL.') : t('is the server running?')}</div></div></div>`;
  }
}
// When the app is idle, fetch the pages people open first, so the first click is not a request. Only a few: each is code the browser parses.
function prefetchPages() {
  const run = () => { for (const name of [inInsights() ? '' : 'insights', 'meetings', 'note']) loadPage(name).catch(() => { /* loaded on use, with its error */ }); };
  if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 4000 }); else setTimeout(run, 2000);
}
// The language was changed to Portuguese before its strings were here (Settings): draw again, now translated
window.addEventListener('wb:lang', () => { renderSidebar(); renderTopbar(); route().catch(fail); });
Object.assign(window, { wb: { openImport, openExport, openPalette, go, startRec: () => startRecording(null), setWorkspace } });
boot().catch(fail);
