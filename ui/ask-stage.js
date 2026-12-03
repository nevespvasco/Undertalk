// The middle of Insights, and the whole Ask page: the card that shows what matters now, the conversation, and the one bar that finds
// anything as you type and asks the AI on Enter. Insights draws it between its widgets; #/chat draws it alone, so Ask AI and
// Insights are one thing (specs/insights-workspace). Only a question sent to Ask goes to the AI server (src/llm, the access grants);
// a sentence like "turn on Translate meetings" is answered on this computer and changes the setting (src/core/chat-settings.js).
import { S, $, $$, api, t, esc, icon, fail, fmtDate, fmtHour, fmtDur, dayStart, relDay, debounce, safeSnippet, avatarStack, loc } from './lib.js';
import { renderChat } from './views/chat.js';
import { href as resultHref, KIND_ICON } from './palette.js';
import { openBrief } from './brief.js';
import { centreOf } from './circle-reveal.js';

export const DAY = 86400000, WEEK = 7 * DAY;
export const weekStart = (ms) => { const d = dayStart(new Date(ms)); return d - ((new Date(d).getDay() + 6) % 7) * DAY; };
export const kicker = (parts, tone = '') => `<div class="ins-kicker"><span class="ins-dot ${tone}" aria-hidden="true"></span>${parts.filter(Boolean).map(esc).join(' · ')}</div>`;

// One page draws many widgets from the same few lists: each list is asked for once per drawing.
export function loader() {
  const memo = new Map();
  const get = (url) => { if (!memo.has(url)) memo.set(url, api('GET', url)); return memo.get(url); };
  return {
    get,
    meetings: () => get('/api/meetings?limit=1000&sort=newest'),
    events: (from, to) => get(`/api/calendar/events?from=${from}&to=${to}`).catch(() => ({ events: [] })).then((r) => r.events || []),
  };
}

// ---------- the card in the middle: what matters now ----------
// Built from facts only (no AI): the next meeting, the last one, late promises, what waits in the Inbox, the week.
export async function nowCards(d) {
  const now = Date.now();
  const [evs, ms, prom, inbox] = await Promise.all([d.events(now - 3600000, dayStart() + 2 * DAY), d.meetings().catch(() => []), d.get('/api/commitments').catch(() => null), d.get('/api/inbox').catch(() => null)]);
  const cards = [];
  const next = evs.filter((e) => !e.allDay && e.end > now).sort((a, b) => a.start - b.start)[0];
  if (next) {
    const live = next.start <= now, mins = Math.round((next.start - now) / 60000);
    const people = (next.attendees || []).map((a) => a.name || a.email).filter(Boolean);
    cards.push({ id: 'next', html: `${kicker([live ? t('Now') : relDay(next.start), t('Next meeting')], live ? 'live' : 'accent')}
      <h2 class="ins-card-title">${esc(next.summary || t('Untitled event'))}</h2>
      <div class="ins-route"><div><b>${fmtHour(next.start)}</b><span>${live ? t('started') : mins < 90 ? t('in {n} min', { n: mins }) : esc(relDay(next.start))}</span></div><span class="ins-line" aria-hidden="true"><i></i></span><div class="end"><b>${fmtHour(next.end)}</b><span>${esc(fmtDur(next.end - next.start))}</span></div></div>
      ${people.length ? `<div class="row ins-people">${avatarStack(people)}<span class="small muted ellipsis">${esc(people.slice(0, 3).join(', '))}${people.length > 3 ? ` +${people.length - 3}` : ''}</span></div>` : ''}`,
      actions: [{ label: t('Prepare'), icon: 'doc', primary: true, act: 'brief', data: JSON.stringify(briefOf(next)) }, { label: t('Calendar'), href: '#/calendar' }] });
  }
  const last = ms[0];
  if (last) {
    cards.push({ id: 'last', html: `${kicker([relDay(last.createdAt), t('Last meeting')])}
      <h2 class="ins-card-title">${esc(last.title || t('Untitled meeting'))}</h2>
      <div class="small muted">${esc([fmtHour(last.createdAt), last.durationMs ? fmtDur(last.durationMs) : '', last.people?.length ? last.people.slice(0, 3).join(', ') : ''].filter(Boolean).join(' · '))}</div>
      ${last.excerpt ? `<p class="ins-excerpt">${esc(last.excerpt)}</p>` : ''}
      ${last.topics?.length ? `<div class="chips">${last.topics.slice(0, 4).map((x) => `<a class="chip" href="#/topic/${esc(x.id)}">${icon('hash', 'sm')}${esc(x.name)}</a>`).join('')}</div>` : ''}`,
      actions: [{ label: t('Open'), href: `#/note/${last.id}`, primary: true }, { label: t('Ask about it'), ask: t('What were the key points and next steps of the meeting “{title}”?', { title: last.title || t('Untitled meeting') }) }] });
  }
  const late = prom ? [...prom.overdueMine, ...prom.overdueTheirs] : [];
  if (late.length) {
    cards.push({ id: 'late', html: `${kicker([t('Promises'), t('{n} late', { n: late.length })], 'danger')}
      <h2 class="ins-card-title">${t('Some promises are late')}</h2>
      <ul class="ins-list">${late.slice(0, 3).map((a) => `<li><span class="grow ins-two">${esc(a.text)}</span><span class="xsmall muted">${esc([a.owner?.name, a.to?.name && `→ ${a.to.name}`].filter(Boolean).join(' '))}</span></li>`).join('')}</ul>`,
      actions: [{ label: t('Open Promises'), href: '#/promises', primary: true }] });
  }
  const c = inbox?.counts;
  if (c?.total) {
    cards.push({ id: 'inbox', html: `${kicker([t('Inbox')], 'accent')}
      <h2 class="ins-card-title">${c.total === 1 ? t('1 thing waits on you') : t('{n} things wait on you', { n: c.total })}</h2>
      <div class="small muted">${esc([c.suggestions && t('{n} suggestions to review', { n: c.suggestions }), c.reminders && t('Reminders waiting: {n}', { n: c.reminders })].filter(Boolean).join(' · '))}</div>`,
      actions: [{ label: t('Open Inbox'), href: '#/inbox', primary: true }] });
  }
  if (ms.length) {
    const wk = weekStart(now);
    const thisW = ms.filter((m) => m.createdAt >= wk), lastW = ms.filter((m) => m.createdAt >= wk - WEEK && m.createdAt < wk);
    const hours = Math.round(thisW.reduce((a, m) => a + (m.durationMs || 0), 0) / 360000) / 10;
    const topic = new Map();
    for (const m of thisW) for (const x of m.topics || []) topic.set(x.name, (topic.get(x.name) || 0) + 1);
    const top = [...topic].sort((a, b) => b[1] - a[1])[0];
    const diff = thisW.length - lastW.length;
    cards.push({ id: 'week', html: `${kicker([t('This week')])}
      <h2 class="ins-card-title">${t('Your week in meetings')}</h2>
      <div class="ins-route"><div><b>${thisW.length}</b><span>${thisW.length === 1 ? t('meeting') : t('meetings')}</span></div><div><b>${hours.toLocaleString(loc())} h</b><span>${t('recorded')}</span></div><div class="end"><b>${diff > 0 ? '+' : ''}${diff}</b><span>${t('vs last week')}</span></div></div>
      ${top ? `<div class="small muted">${t('Most talked about: {topic}', { topic: top[0] })}</div>` : ''}`,
      actions: [{ label: t('What did we decide this week?'), ask: t('What did we decide this week?'), primary: true }] });
  }
  if (!cards.length) {
    cards.push({ id: 'welcome', html: `${kicker([t('Insights')], 'accent')}
      <h2 class="ins-card-title">${t('Nothing to show yet')}</h2>
      <p class="ins-excerpt">${t('Record or import a meeting in Studio, or connect your calendar, and what matters shows here.')}</p>`,
      actions: [{ label: t('Go to Studio'), act: 'studio', primary: true }] });
  }
  return cards;
}
const actionHtml = (a) => {
  const cls = `btn ${a.primary ? 'primary' : 'soft'} sm`;
  const ic = a.icon ? icon(a.icon, 'sm') : a.ask ? icon('sparkles', 'sm') : '';
  if (a.href) return `<a class="${cls}" href="${esc(a.href)}">${ic}${esc(a.label)}</a>`;
  return `<button type="button" class="${cls}" ${a.ask ? `data-askq="${esc(a.ask)}"` : `data-act="${a.act}"`} ${a.data ? `data-ev="${esc(a.data)}"` : ''}>${ic}${esc(a.label)}</button>`;
};

function resultRow(r, i) {
  const sub = r.kind === 'quote' ? `“${safeSnippet(r.snippet)}” · ${esc(r.noteTitle || '')}` : r.snippet ? safeSnippet(String(r.snippet).replace(/#{1,6}\s*|\*\*|__|- \[[ x]\]\s*/g, '')) : r.at ? esc(fmtDate(r.at, { day: 'numeric', month: 'short' })) : '';
  return `<a class="ins-hit" role="option" id="ins-hit-${i}" data-i="${i}" href="${esc(resultHref(r))}">${icon(KIND_ICON[r.kind] || 'link', 'sm')}<span class="grow"><span class="t ellipsis">${esc(r.title || t('Untitled meeting'))}</span>${sub ? `<span class="s ellipsis">${sub}</span>` : ''}</span></a>`;
}

let stage = 'now', cardAt = 0;
// what the brief needs to know about a calendar event
export const briefOf = (e) => ({ title: e.summary, start: e.start, location: e.location || '', attendees: (e.attendees || []).map((a) => ({ name: a.name, email: a.email })), url: e.url || '', description: String(e.description || '').slice(0, 2000) });
export const initialStage = (history) => (history.length ? stage : 'now');
export const ASK_SUGGESTIONS = () => [t('Summarise the last meeting'), t('What did we decide this week?'), t('What do I owe people?'), t('Which topics keep coming up?'), t('Turn on translation')];

// root: the empty element the stage is drawn into (inside .insights, which carries data-stage). extra: markup for the right of the
// top row (Insights' Customise button). onDoc(row, query): when given, a file found by the search is handed to it instead of being
// opened as a page (Insights shows it beside the page). Returns an object with ask(question).
export function mountAskStage(root, { history, alive = () => true, d = loader(), extra = '', onDoc = null }) {
  const page = root.closest('.insights');
  if (!history.length) stage = 'now';
  page.dataset.stage = stage;
  root.innerHTML = `<div class="ins-top">
      <div class="ins-stagetabs" role="tablist" ${history.length ? '' : 'hidden'}>
        <button type="button" role="tab" data-stage="now" aria-selected="${stage === 'now'}">${t('Now')}</button>
        <button type="button" role="tab" data-stage="chat" aria-selected="${stage === 'chat'}">${t('Conversation')}</button>
      </div>
      <span class="grow"></span>${extra}
    </div>
    <div class="ins-stage">
      <div class="ins-now" id="ins-now"><div class="ins-card"><div class="ins-skel tall" aria-hidden="true"></div></div></div>
      <div class="ins-chat" id="ins-chat"></div>
    </div>
    <div class="ins-searchwrap">
      <div class="ins-hits" id="ins-hits" role="listbox" aria-label="${esc(t('Results'))}" hidden></div>
      <form class="ins-search" role="search" id="ins-form">
        <span class="ins-search-ic">${icon('sparkles', 'sm')}</span>
        <input id="ins-q" type="search" autocomplete="off" placeholder="${esc(t('Search or ask anything…'))}" aria-label="${esc(t('Search or ask anything'))}" role="combobox" aria-expanded="false" aria-controls="ins-hits" aria-autocomplete="list">
        <button class="ins-enter" type="submit" title="${esc(t('Ask AI'))}">${t('Ask')} ↵</button>
      </form>
    </div>`;
  const signal = S.route?.signal;

  // the card in the middle
  const nowEl = $('#ins-now', root);
  let cards = [];
  const drawCard = () => {
    if (!cards.length) return;
    cardAt = ((cardAt % cards.length) + cards.length) % cards.length;
    const c = cards[cardAt];
    nowEl.innerHTML = `<article class="ins-card" aria-roledescription="${esc(t('card'))}" aria-label="${esc(t('{i} of {n}', { i: cardAt + 1, n: cards.length }))}">${c.html}<div class="ins-card-foot">${c.actions.map(actionHtml).join('')}</div></article>
      ${cards.length > 1 ? `<div class="ins-pager"><button class="btn ghost icon sm" data-card="-1" aria-label="${t('Previous')}">${icon('chevleft', 'sm')}</button>
        ${cards.map((x, i) => `<button class="ins-pip${i === cardAt ? ' on' : ''}" data-pip="${i}" aria-label="${esc(t('{i} of {n}', { i: i + 1, n: cards.length }))}" ${i === cardAt ? 'aria-current="true"' : ''}></button>`).join('')}
        <button class="btn ghost icon sm" data-card="1" aria-label="${t('Next')}">${icon('chevright', 'sm')}</button></div>` : ''}`;
  };
  const ready = (d.pre?.get('now') || nowCards(d)).then((c) => { if (!alive()) return; cards = c; drawCard(); }).catch((e) => { if (alive()) nowEl.innerHTML = `<div class="ins-card"><div class="ins-none">${esc(e.message)}</div></div>`; });

  const chat = {};
  renderChat($('#ins-chat', root), history, { noteId: null, input: false, handle: chat, placeholder: '', suggestions: ASK_SUGGESTIONS() });
  const setStage = (s) => {
    stage = s;
    page.dataset.stage = s;
    $$('[data-stage][role="tab"]', root).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.stage === s)));
    if (s === 'chat') $('#chatlog', root)?.follow?.update?.();
  };

  const input = $('#ins-q', root), hits = $('#ins-hits', root), form = $('#ins-form', root);
  const st = { rows: [], active: -1, seq: 0 };
  const show = (open) => { hits.hidden = !open; input.setAttribute('aria-expanded', String(open)); if (!open) { st.active = -1; input.removeAttribute('aria-activedescendant'); } };
  const mark = () => $$('.ins-hit[data-i]', hits).forEach((el, j) => { el.classList.toggle('active', j === st.active); el.setAttribute('aria-selected', String(j === st.active)); if (j === st.active) { el.scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', el.id); } });
  const draw = (q) => {
    if (!q) { show(false); return; }
    hits.innerHTML = `${st.rows.length ? `<div class="ins-hits-label">${t('Found in Undertalk')}</div>${st.rows.map((r, i) => resultRow(r, i)).join('')}` : `<div class="ins-hits-label">${t('No matches for these words. The AI may still know.')}</div>`}
      <button type="button" class="ins-hit ask" data-ask="1">${icon('sparkles', 'sm')}<span class="grow"><span class="t ellipsis">${t('Ask AI')}: “${esc(q)}”</span></span><kbd>↵</kbd></button>`;
    show(true); mark();
  };
  const search = debounce(async () => {
    const q = input.value.trim(), seq = ++st.seq;
    if (q.length < 2) { st.rows = []; draw(q); return; }
    let rows = [];
    try { rows = await api('GET', `/api/find?${new URLSearchParams({ q, kind: 'all', limit: '7' })}`); } catch { rows = []; }
    if (seq !== st.seq || !alive()) return;
    st.rows = rows.slice(0, 7); st.active = -1; draw(q);
  }, 140);
  const ask = (q) => {
    q = String(q ?? input.value).trim();
    if (!q) { input.focus(); return; }
    input.value = ''; st.rows = []; show(false);
    $('.ins-stagetabs', root).hidden = false;
    setStage('chat');
    return chat.send?.(q).catch(fail);
  };
  input.addEventListener('input', search);
  input.addEventListener('focus', () => { if (input.value.trim()) draw(input.value.trim()); });
  input.addEventListener('keydown', (e) => {
    const n = st.rows.length;
    if (e.key === 'ArrowDown' && !hits.hidden && n) { e.preventDefault(); st.active = (st.active + 1) % n; mark(); }
    else if (e.key === 'ArrowUp' && !hits.hidden && n) { e.preventDefault(); st.active = st.active <= 0 ? -1 : st.active - 1; mark(); }
    else if (e.key === 'Escape') { if (!hits.hidden) { e.preventDefault(); show(false); } }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (st.active >= 0) { const r = st.rows[st.active]; show(false); if (onDoc && r.kind === 'doc') onDoc(r, input.value.trim()); else location.hash = resultHref(r); } else ask(); }   // a chosen result opens; otherwise the AI is asked
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); ask(); });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest?.('.ins-searchwrap')) show(false); }, { signal });
  // ← and → turn the card when nothing else wants the keys
  document.addEventListener('keydown', (e) => {
    if (stage !== 'now' || cards.length < 2 || e.metaKey || e.ctrlKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.querySelector('dialog[open]')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { cardAt += e.key === 'ArrowRight' ? 1 : -1; drawCard(); }
  }, { signal });
  requestAnimationFrame(() => { if (alive() && stage === 'now') input.focus({ preventScroll: true }); });

  root.addEventListener('click', async (e) => {
    const hit = onDoc && e.target.closest('a.ins-hit[data-i]');
    const row = hit && st.rows[Number(hit.dataset.i)];
    if (row?.kind === 'doc') { e.preventDefault(); const q = input.value.trim(); show(false); onDoc(row, q); return; }
    if (e.target.closest('[data-ask]')) { ask(input.value); return; }
    const q = e.target.closest('[data-askq]');
    if (q) { ask(q.dataset.askq); return; }
    const tab = e.target.closest('[data-stage][role="tab"]');
    if (tab) { setStage(tab.dataset.stage); return; }
    const step = e.target.closest('[data-card]'), pip = e.target.closest('[data-pip]');
    if (step || pip) { cardAt = pip ? Number(pip.dataset.pip) : cardAt + Number(step.dataset.card); drawCard(); return; }
    const actEl = e.target.closest('[data-act]');
    try {
      if (actEl?.dataset.act === 'brief') await openBrief(JSON.parse(actEl.dataset.ev));
      else if (actEl?.dataset.act === 'studio') await window.wb.setWorkspace?.('studio', { origin: centreOf(actEl) });
    } catch (err) { fail(err); }
  });
  return { ask, ready };   // ready: settles once the card has been drawn (or has said why not)
}

// #/chat: the same stage on a page of its own (no widgets)
export async function renderAskPage(main, { alive = () => true } = {}) {
  const history = await api('GET', '/api/chat');
  if (!alive()) return;   // the user moved on meanwhile (app.js route())
  main.classList.add('fit');
  main.innerHTML = `<div class="insights ask-only" data-stage="${initialStage(history)}"><section class="ins-center" aria-label="${t('Ask AI')}"></section></div>`;
  mountAskStage($('.ins-center', main), { history, alive });
}
