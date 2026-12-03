// Insights: the calm, analytics side of the app (specs/insights-workspace). No menus to work through: the widgets the person
// chose sit on each side of the page (ui/insights-layout.js), one card in the middle shows what matters now (and turns through
// the next meeting, the last one, promises, the week), and one bar at the bottom finds anything as you type and asks the AI
// on Enter. The conversation takes the middle while it goes on. Nothing is set up here: recording, files, connections and
// settings stay in Studio. Every widget reads what the app already keeps on this computer; only a question sent to Ask goes to
// the AI server, exactly as on the Ask page (src/llm, the access grants).
import { S, $, $$, api, t, esc, safeUrl, icon, fail, toast, modal, fmtDate, fmtHour, fmtDur, fmtTimer, dayStart, relDay, debounce, avatar, loc } from '../lib.js';
import { DAY, WEEK, weekStart, loader, mountAskStage, briefOf, nowCards } from '../ask-stage.js';
import { openBrief } from '../brief.js';
import { hasFiles, mountFilePanel, findFile, openChoice, openItem } from '../file-panel.js';
import { normalizeLayout, moveWidget, addWidget, placeWidget, removeWidget, unusedWidgets } from '../insights-layout.js';

const none = (text) => `<div class="ins-none">${esc(text)}</div>`;
// a magnitude as a thin bar in one hue; the number beside it is the reading, the bar only its size
const bar = (n, max) => `<span class="ins-bar" aria-hidden="true"><span style="width:${max ? Math.max(4, Math.round((n / max) * 100)) : 0}%"></span></span>`;
const ago = (ms) => (ms ? relDay(ms) : '');
// Monday 00:00 of the week ms falls in
// the time with its AM/PM (where the language has one) set smaller, so the digits carry the widget
const clockHtml = (ms) => new Intl.DateTimeFormat(loc(), { hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map((p) => (p.type === 'dayPeriod' ? `<small>${esc(p.value)}</small>` : esc(p.value))).join('');


// kept between drawings: the month the month widget shows (0 = this one)
const wstate = { month: 0 };
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayLink = (ms) => `#/calendar?date=${ymd(ms)}`;
// a round tick box that marks the row done, and small buttons that sit at the end of a row
const check = (act, arg, label) => `<button type="button" class="ins-check" data-wact="${act}" data-arg="${esc(String(arg))}" title="${esc(label)}" aria-label="${esc(label)}"></button>`;
const abtn = (act, arg, ic, label) => `<button type="button" class="btn ghost icon xs" data-wact="${act}" data-arg="${esc(String(arg))}" title="${esc(label)}" aria-label="${esc(label)}">${icon(ic, 'sm')}</button>`;
const acts = (...btns) => `<span class="ins-acts">${btns.join('')}</span>`;

// ---------- the widgets ----------
// title, icon, load(data) → value, html(value) → string, optional more: [href, label], optional skel: the height (px) of the grey bar shown
// while it loads, where the widget has a steady height, so that it draws in without moving what is below it. A widget that fails says so in its own
// place; the others still draw.
const WIDGETS = {
  clock: {
    title: 'Clock', icon: 'clock', bare: true, skel: 84, desc: 'The time and today\'s date, large.',
    load: async () => null,
    html: () => `<div class="ins-clock"><div class="ins-time" data-clock>${clockHtml(Date.now())}</div><a class="ins-date" href="#/calendar">${icon('calendar', 'sm')}${esc(new Date().toLocaleDateString(loc(), { weekday: 'short', day: 'numeric', month: 'short' }))}${icon('chevright', 'sm')}</a></div>`,
  },
  month: {
    title: 'This month', icon: 'calendar', skel: 257, more: ['#/calendar', 'Calendar'], desc: 'The month at a glance: days with meetings recorded and planned. Click a day to open it in the calendar.',
    load: async (d) => {
      const now = new Date(), first = new Date(now.getFullYear(), now.getMonth() + wstate.month, 1), from = first.getTime(), to = new Date(first.getFullYear(), first.getMonth() + 1, 1).getTime();
      const [ms, evs] = await Promise.all([d.meetings(), d.events(from, to)]);
      const day = (x) => dayStart(new Date(x));
      const met = new Set(ms.filter((m) => m.createdAt >= from && m.createdAt < to).map((m) => day(m.createdAt)));
      const planned = new Set(evs.filter((e) => !e.allDay && e.end > Date.now()).map((e) => day(e.start)));   // not over yet
      return { from, met, planned };
    },
    html: ({ from, met, planned }) => {
      const first = new Date(from), lead = (first.getDay() + 6) % 7, days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate(), today = dayStart();
      const names = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(loc(), { weekday: 'narrow' }));   // 1 Jan 2024 was a Monday
      const cells = [...Array(lead).fill('<span></span>'), ...Array.from({ length: days }, (_, i) => {
        const at = new Date(first.getFullYear(), first.getMonth(), i + 1).getTime();
        const what = [met.has(at) && t('meetings recorded'), planned.has(at) && t('meetings planned')].filter(Boolean).join(', ');
        const label = [fmtDate(at, { weekday: 'long', day: 'numeric', month: 'long' }), what].filter(Boolean).join(': ');
        return `<a class="ins-day${at === today ? ' today' : ''}" href="${dayLink(at)}" title="${esc(label)}" aria-label="${esc(label)}">${i + 1}<span class="dots">${met.has(at) ? '<i class="met"></i>' : ''}${planned.has(at) ? '<i class="planned"></i>' : ''}</span></a>`;
      })];
      const title = first.toLocaleDateString(loc(), { month: 'long', year: 'numeric' });
      return `<div class="ins-monthnav"><button type="button" class="btn ghost icon xs" data-wact="prev" title="${esc(t('Previous month'))}" aria-label="${esc(t('Previous month'))}">${icon('chevleft', 'sm')}</button>
        ${wstate.month ? `<button type="button" class="ins-monthname" data-wact="now" title="${esc(t('Back to this month'))}">${esc(title)}</button>` : `<span class="ins-monthname">${esc(title)}</span>`}
        <button type="button" class="btn ghost icon xs" data-wact="next" title="${esc(t('Next month'))}" aria-label="${esc(t('Next month'))}">${icon('chevright', 'sm')}</button></div>
        <div class="ins-month" role="group" aria-label="${esc(title)}">${names.map((n) => `<span class="ins-dow">${esc(n)}</span>`).join('')}${cells.join('')}</div>
        <div class="ins-legend xsmall faint"><span><i class="met"></i>${t('recorded')}</span><span><i class="planned"></i>${t('planned')}</span></div>`;
    },
  },
  stats: {
    title: 'At a glance', icon: 'graph', desc: 'How many meetings, action items, topics and files you have.',
    load: async () => S.state?.stats || {},
    html: (st) => `<div class="ins-tiles">${[['#/meetings', st.notes, 'Meetings'], ['#/actions', st.openActions, 'Open action items'], ['#/topics', st.topics, 'Topics'], ['#/documents', st.documents, 'Notes & files']]
      .map(([to, n, l]) => `<a class="ins-tile" href="${to}"><b>${Number(n) || 0}</b><span>${t(l)}</span></a>`).join('')}</div>`,
  },
  today: {
    title: 'Up next', icon: 'calendar', more: ['#/calendar', 'Calendar'], desc: 'What is left on your calendar today, with a button to join and one to prepare.',
    load: async (d) => (await d.events(dayStart(), dayStart() + DAY)).filter((e) => !e.allDay && e.end > Date.now()).slice(0, 5),
    html: (evs) => (evs.length ? `<ul class="ins-list">${evs.map((e) => `<li><span class="ins-when">${fmtHour(e.start)}</span><a class="grow ellipsis" href="${dayLink(e.start)}">${esc(e.summary || t('Untitled event'))}</a>${acts(
      safeUrl(e.url) ? `<a class="btn ghost icon xs" href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener noreferrer" title="${esc(t('Join'))}" aria-label="${esc(t('Join'))}">${icon('video', 'sm')}</a>` : '',
      abtn('brief', JSON.stringify(briefOf(e)), 'doc', t('Prepare')))}</li>`).join('')}</ul>` : none(t('Nothing else on your calendar today.'))),
  },
  todo: {
    title: 'Open action items', icon: 'checksq', more: ['#/actions', 'All'], desc: 'The next things to do from your meetings.',
    load: (d) => d.get('/api/actions?done=0&limit=5'),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((a) => `<li>${check('doneaction', a.id, t('Mark as done'))}<a class="grow" href="#/note/${esc(a.noteId)}"><span class="ins-two">${esc(a.text)}</span><span class="xsmall muted ellipsis">${esc([a.owner, a.due, a.noteTitle].filter(Boolean).join(' · '))}</span></a></li>`).join('')}</ul>` : none(t('No open action items. They are extracted from your meetings automatically.'))),
  },
  promises: {
    title: 'Promises', icon: 'check', more: ['#/promises', 'All'], desc: 'What you owe, what is owed to you, and what is late.',
    load: (d) => d.get('/api/commitments'),
    html: (o) => {
      const late = [...o.overdueMine, ...o.overdueTheirs].slice(0, 3);
      return `<div class="ins-tiles two"><a class="ins-tile" href="#/promises"><b>${o.mine.length}</b><span>${t('I owe')}</span></a><a class="ins-tile" href="#/promises"><b>${o.theirs.length}</b><span>${t('Owed to me')}</span></a></div>
        ${late.length ? `<ul class="ins-list">${late.map((a) => `<li><span class="ins-dot danger" aria-hidden="true"></span><a class="grow" href="${a.noteId ? `#/note/${esc(a.noteId)}` : '#/promises'}"><span class="ins-two">${esc(a.text)}</span></a><span class="xsmall danger-text">${t('late')}</span></li>`).join('')}</ul>` : ''}`;
    },
  },
  decisions: {
    title: 'Recent decisions', icon: 'check', more: ['#/promises', 'All'], desc: 'The last decisions you accepted.',
    load: (d) => d.get('/api/assertions?state=accepted&kind=decision&limit=5'),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((a) => `<li><a class="grow" href="${a.noteId ? `#/note/${esc(a.noteId)}` : '#/promises'}"><span class="ins-two">${esc(a.text)}</span></a></li>`).join('')}</ul>` : none(t('No decisions yet. Accept one from a meeting and it shows here.'))),
  },
  inbox: {
    title: 'Needs you', icon: 'inbox', more: ['#/inbox', 'Open Inbox'], desc: 'Suggestions, late promises and reminders waiting in the Inbox.',
    load: async (d) => (await d.get('/api/inbox')).counts,
    html: (c) => {
      const rows = [[c.suggestions, 'Suggestions to review', 'sparkles'], [c.asks, 'Asks to turn into tasks', 'bolt'], [c.overdue, 'Late promises of yours', 'clock'], [c.waiting, 'Late promises to you', 'clock'], [c.reminders, 'Reminders waiting', 'bell'],
        [c.noreply, 'Mail waiting for your reply', 'mail'], [c.sameTask, 'Tasks that may be the same', 'checksq'], [c.merges, 'People that may be the same', 'users'], [c.actions, 'Actions waiting for your approval', 'check'], [c.accessReview, 'Access to review', 'shield'], [c.interrupted, 'Interrupted recordings', 'mic']].filter(([n]) => n);
      return rows.length ? `<ul class="ins-list">${rows.map(([n, l, ic]) => `<li>${icon(ic, 'sm')}<a class="grow" href="#/inbox">${t(l)}</a><b>${n}</b></li>`).join('')}</ul>` : none(t('Nothing waits on you.'));
    },
  },
  recent: {
    title: 'Recent meetings', icon: 'video', more: ['#/meetings', 'All'], desc: 'Your last five meetings.',
    load: async (d) => (await d.meetings()).slice(0, 5),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((n) => `<li><a class="grow ellipsis" href="#/note/${esc(n.id)}">${esc(n.title || t('Untitled meeting'))}</a><span class="xsmall muted">${esc(ago(n.createdAt))}</span></li>`).join('')}</ul>` : none(t('No meetings yet'))),
  },
  // meetings per week, the last 8 weeks: one series, so no legend (the title names it); each bar says its week and count on hover
  rhythm: {
    title: 'Meetings per week', icon: 'graph', skel: 113, more: ['#/review', 'Weekly review'], desc: 'How many meetings you had each week, the last 8 weeks.',
    load: async (d) => {
      const first = weekStart(Date.now()) - 7 * WEEK;
      const weeks = Array.from({ length: 8 }, (_, i) => ({ at: first + i * WEEK, n: 0, ms: 0 }));
      for (const m of await d.meetings()) {
        const i = Math.floor((m.createdAt - first) / WEEK);
        if (i >= 0 && i < 8) { weeks[i].n++; weeks[i].ms += m.durationMs || 0; }
      }
      return weeks;
    },
    html: (weeks) => {
      const max = Math.max(1, ...weeks.map((w) => w.n)), total = weeks.reduce((a, w) => a + w.n, 0);
      const hours = Math.round(weeks.reduce((a, w) => a + w.ms, 0) / 360000) / 10;
      const label = (w) => `${t('Week of {d}', { d: fmtDate(w.at, { day: 'numeric', month: 'short' }) })}: ${w.n === 1 ? t('1 meeting') : t('{n} meetings', { n: w.n })}`;
      return `<div class="ins-big"><b>${total}</b><span>${t('meetings in 8 weeks')}${hours ? `<br>${t('{h} h recorded', { h: hours.toLocaleString(loc()) })}` : ''}</span></div>
        <div class="ins-cols" role="group" aria-label="${esc(t('Meetings per week'))}">${weeks.map((w, i) => `<a class="ins-col${i === weeks.length - 1 ? ' now' : ''}" href="${dayLink(w.at)}" title="${esc(label(w))}" aria-label="${esc(label(w))}"><span style="height:${w.n ? Math.max(8, Math.round((w.n / max) * 100)) : 0}%"></span></a>`).join('')}</div>
        <div class="ins-axis"><span>${esc(fmtDate(weeks[0].at, { day: 'numeric', month: 'short' }))}</span><span>${t('This week')}</span></div>`;
    },
  },
  topics: {
    title: 'Top topics', icon: 'hash', more: ['#/topics', 'All'], desc: 'The topics that come up in the most meetings.',
    load: async (d) => (await d.get('/api/topics')).filter((x) => x.notes > 0).slice(0, 6),
    html: (rows) => {
      const max = Math.max(1, ...rows.map((r) => r.notes));
      return rows.length ? `<ul class="ins-list">${rows.map((r) => `<li><a class="grow ellipsis" href="#/topic/${esc(r.id)}">${esc(r.name)}</a>${bar(r.notes, max)}<span class="ins-num">${r.notes}</span></li>`).join('')}</ul>` : none(t('Topics appear once meetings have notes.'));
    },
  },
  people: {
    title: 'Who you meet most', icon: 'users', more: ['#/people', 'All'], desc: 'The people you share the most meetings with.',
    load: async (d) => (await d.get('/api/people')).filter((p) => !p.isMe && p.meetings > 0).sort((a, b) => b.meetings - a.meetings || b.lastAt - a.lastAt).slice(0, 5),
    html: (rows) => {
      const max = Math.max(1, ...rows.map((r) => r.meetings));
      return rows.length ? `<ul class="ins-list">${rows.map((p) => `<li><a class="grow row tight ellipsis" href="#/person/${encodeURIComponent(p.key || p.name)}">${avatar(p.name, { cls: 'sm' })}<span class="ellipsis">${esc(p.name)}</span></a>${bar(p.meetings, max)}<span class="ins-num">${p.meetings}</span></li>`).join('')}</ul>` : none(t('People appear once meetings have names.'));
    },
  },
  projects: {
    title: 'Projects', icon: 'layers', more: ['#/projects', 'All'], desc: 'Your projects, the most recently active first.',
    load: async (d) => (await d.get('/api/projects')).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)).slice(0, 5),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((p) => `<li>${icon('layers', 'sm')}<a class="grow ellipsis" href="#/project/${esc(p.id)}">${esc(p.name)}</a><span class="xsmall muted">${p.openPromises ? t('{n} open', { n: p.openPromises }) : esc(ago(p.lastAt))}</span></li>`).join('')}</ul>` : none(t('No projects yet'))),
  },
  // who does the talking: the share of recorded speaking time per person (one hue; the percentage is the reading)
  talk: {
    title: 'Talk time', icon: 'waves', more: ['#/people', 'All'], desc: 'Who does the talking in your recorded meetings.',
    load: async (d) => (await d.get('/api/people')).filter((p) => p.talkMs > 0).sort((a, b) => b.talkMs - a.talkMs),
    html: (rows) => {
      const total = rows.reduce((a, p) => a + p.talkMs, 0);
      return rows.length ? `<ul class="ins-list">${rows.slice(0, 5).map((p) => { const pct = Math.round((p.talkMs / total) * 100); return `<li><a class="grow ellipsis" href="#/person/${encodeURIComponent(p.key || p.name)}">${esc(p.isMe ? t('You') : p.name)}</a>${bar(pct, 100)}<span class="ins-num">${pct}%</span></li>`; }).join('')}</ul>` : none(t('Talk time appears once recorded meetings have voices.'));
    },
  },
  ideas: {
    title: 'Latest ideas', icon: 'sparkles', more: ['#/ideas', 'All'], desc: 'Your own short notes, the newest first.',
    load: async (d) => (await d.get('/api/ideas?status=open&limit=5')).slice(0, 5),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((i) => `<li><a class="grow" href="#/ideas"><span class="ins-two">${esc(i.text)}</span></a></li>`).join('')}</ul>` : none(t('No ideas yet'))),
  },
  glossary: {
    title: 'Glossary', icon: 'book', more: ['#/glossary', 'All'], desc: 'The newest terms and what they mean.',
    load: async (d) => (await d.get('/api/glossary')).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 5),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((g) => `<li><a class="grow" href="#/term/${esc(g.id)}"><span class="ellipsis" style="font-weight:600">${esc(g.term)}</span><span class="xsmall muted ins-two" style="font-weight:400">${esc(g.definition || '')}</span></a></li>`).join('')}</ul>` : none(t('No glossary terms yet'))),
  },
  documents: {
    title: 'Notes & files', icon: 'file', more: ['#/documents', 'All'], desc: 'The latest notes and files from your folders and vaults.',
    load: async (d) => (await d.get('/api/items?limit=5')).items || [],
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((it) => `<li>${icon('file', 'sm')}<a class="grow ellipsis" href="#/documents/${esc(it.id)}">${esc(it.title || t('Untitled'))}</a><span class="xsmall muted">${esc(ago(it.occurredAt))}</span>${acts(abtn('openfile', JSON.stringify({ id: it.id, title: it.title, path: it.path }), 'doc', t('Open beside')))}</li>`).join('')}</ul>` : none(t('No notes or files yet. Add a folder or vault in Studio.'))),
  },
  dictations: {
    title: 'Dictations', icon: 'waves', more: ['#/dictations', 'All'], desc: 'What you dictated lately.',
    load: async (d) => (await d.get('/api/dictations?limit=5')).items || [],
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((x) => `<li><a class="grow" href="#/dictations?focus=${esc(x.id)}"><span class="ins-two" style="font-weight:450">${esc(x.text)}</span></a></li>`).join('')}</ul>` : none(t('Nothing dictated yet'))),
  },
  tasks: {
    title: 'Tasks', icon: 'list', more: ['#/tasks', 'All'], desc: 'Everything left to do, from every source; the ones due soonest first.',
    load: async (d) => {
      const { tasks = [] } = await d.get('/api/tasks?status=open'), now = Date.now(), NEVER = 9e15;
      const rows = [...tasks].sort((a, b) => (a.dueAt || NEVER) - (b.dueAt || NEVER)).slice(0, 5);
      return { rows, total: tasks.length, late: tasks.filter((x) => x.dueAt && x.dueAt < now).length };
    },
    html: ({ rows, total, late }) => (total ? `<div class="ins-tiles two"><a class="ins-tile" href="#/tasks"><b>${total}</b><span>${t('To do')}</span></a><a class="ins-tile" href="#/tasks"><b${late ? ' class="danger-text"' : ''}>${late}</b><span>${t('Late')}</span></a></div>
      <ul class="ins-list">${rows.map((x) => { const isLate = x.dueAt && x.dueAt < Date.now(); return `<li>${check('done', x.key, t('Mark as done'))}${isLate ? '<span class="ins-dot danger" aria-hidden="true"></span>' : ''}<a class="grow" href="#/tasks"><span class="ins-two">${esc(x.title)}</span></a>${x.dueAt ? `<span class="xsmall ${isLate ? 'danger-text' : 'muted'}">${esc(relDay(x.dueAt))}</span>` : ''}</li>`; }).join('')}</ul>` : none(t('Nothing left to do. Tasks come from your meetings, your sources and the ones you add.'))),
  },
  reminders: {
    title: 'Reminders', icon: 'bell', more: ['#/inbox', 'Inbox'], desc: 'Reminders that are due, and the ones coming in the next two weeks.',
    load: async (d) => { const r = await d.get('/api/reminders'); return [...(r.pending || []).map((x) => ({ ...x, due: true })), ...(r.upcoming || [])].slice(0, 5); },
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((r) => `<li>${icon('bell', 'sm')}<span class="grow"><span class="ins-two">${esc(r.text)}</span><span class="xsmall ${r.due ? 'danger-text' : 'muted'}">${r.due ? t('due') : esc(`${relDay(r.dueAt)} ${fmtHour(r.dueAt)}`)}</span></span>${acts(abtn('rdone', r.id, 'check', t('Done')), r.due ? abtn('rsnooze', r.id, 'clock', t('Snooze for an hour')) : '')}</li>`).join('')}</ul>` : none(t('No reminders in the next two weeks.'))),
  },
  // the next seven days, one row per day: how many meetings the calendar has and the first one's time
  coming: {
    title: 'Coming up', icon: 'calendar', more: ['#/calendar', 'Calendar'], desc: 'The meetings on your calendar in the next seven days, day by day.',
    load: async (d) => {
      const today = new Date(), days = Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + i).getTime());
      const evs = (await d.events(days[0], days[6] + DAY)).filter((e) => !e.allDay && e.end > Date.now()).sort((a, b) => a.start - b.start);
      return days.map((at) => ({ at, evs: evs.filter((e) => dayStart(new Date(e.start)) === at) }));
    },
    html: (days) => {
      const total = days.reduce((a, x) => a + x.evs.length, 0), max = Math.max(1, ...days.map((x) => x.evs.length));
      if (!total) return none(t('Nothing on your calendar in the next seven days.'));
      return `<div class="ins-big"><b>${total}</b><span>${t('meetings in the next 7 days')}</span></div>
        <ul class="ins-list">${days.map((x, i) => `<li><span class="ins-when">${esc(i === 0 ? t('Today') : new Date(x.at).toLocaleDateString(loc(), { weekday: 'short' }))}</span><a class="grow ellipsis xsmall muted" href="${dayLink(x.at)}">${x.evs.length ? esc(`${fmtHour(x.evs[0].start)} ${x.evs[0].summary || t('Untitled event')}`) : ''}</a>${bar(x.evs.length, max)}<span class="ins-num">${x.evs.length}</span></li>`).join('')}</ul>`;
    },
  },
  meetingtime: {
    title: 'Time in meetings', icon: 'clock', more: ['#/review', 'Weekly review'], desc: 'Hours recorded in meetings this week, beside last week.',
    load: async (d) => {
      const thisWeek = weekStart(Date.now()), lastWeek = weekStart(thisWeek - DAY);
      const sum = (from, to) => (ms) => ms.filter((m) => m.createdAt >= from && m.createdAt < to);
      const ms = await d.meetings(), now = sum(thisWeek, Infinity)(ms), before = sum(lastWeek, thisWeek)(ms);
      const hrs = (list) => Math.round(list.reduce((a, m) => a + (m.durationMs || 0), 0) / 360000) / 10;
      return { now: { h: hrs(now), n: now.length }, before: { h: hrs(before), n: before.length } };
    },
    html: ({ now, before }) => {
      const max = Math.max(now.h, before.h, 0.1), fmt = (h) => h.toLocaleString(loc());
      const diff = Math.round((now.h - before.h) * 10) / 10;
      return `<div class="ins-big"><b>${fmt(now.h)}</b><span>${t('h in meetings this week')}${before.h || now.h ? `<br>${esc(`${diff > 0 ? '+' : ''}${fmt(diff)} h`)} ${t('vs last week')}` : ''}</span></div>
        <ul class="ins-list">${[[t('This week'), now], [t('Last week'), before]].map(([l, w]) => `<li><span class="grow" title="${esc(w.n === 1 ? t('1 meeting') : t('{n} meetings', { n: w.n }))}">${l}</span>${bar(w.h, max)}<span class="ins-num">${esc(`${fmt(w.h)} h`)}</span></li>`).join('')}</ul>`;
    },
  },
  // which days of the week the meetings fall on, the last 12 weeks: one series, the busiest day marked
  weekdays: {
    title: 'Busiest days', icon: 'graph', more: ['#/review', 'Weekly review'], desc: 'Which days of the week your meetings fall on, the last 12 weeks.',
    load: async (d) => {
      const from = weekStart(Date.now()) - 11 * WEEK, counts = Array(7).fill(0);
      for (const m of await d.meetings()) if (m.createdAt >= from) counts[(new Date(m.createdAt).getDay() + 6) % 7]++;
      return counts;
    },
    html: (counts) => {
      const max = Math.max(...counts), names = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i));   // 1 Jan 2024 was a Monday
      if (!max) return none(t('No meetings in the last 12 weeks.'));
      const top = counts.indexOf(max), label = (i) => `${names[i].toLocaleDateString(loc(), { weekday: 'long' })}: ${counts[i] === 1 ? t('1 meeting') : t('{n} meetings', { n: counts[i] })}`;
      return `<div class="ins-big"><b class="ins-word">${esc(names[top].toLocaleDateString(loc(), { weekday: 'short' }))}</b><span>${t('your busiest day, the last 12 weeks')}</span></div>
        <div class="ins-cols" role="img" aria-label="${esc(counts.map((_, i) => label(i)).join('; '))}">${counts.map((n, i) => `<span class="ins-col${i === top ? ' now' : ''}" title="${esc(label(i))}"><span style="height:${n ? Math.max(8, Math.round((n / max) * 100)) : 0}%"></span></span>`).join('')}</div>
        <div class="ins-dows">${names.map((d) => `<span>${esc(d.toLocaleDateString(loc(), { weekday: 'narrow' }))}</span>`).join('')}</div>`;
    },
  },
  longest: {
    title: 'Longest meetings', icon: 'clock', more: ['#/meetings', 'All'], desc: 'The longest meetings of the last 30 days.',
    load: async (d) => { const from = Date.now() - 30 * DAY; return (await d.meetings()).filter((m) => m.createdAt >= from && m.durationMs > 0).sort((a, b) => b.durationMs - a.durationMs).slice(0, 5); },
    html: (rows) => {
      const max = Math.max(1, ...rows.map((m) => m.durationMs));
      return rows.length ? `<ul class="ins-list">${rows.map((m) => `<li><a class="grow ellipsis" href="#/note/${esc(m.id)}">${esc(m.title || t('Untitled meeting'))}</a>${bar(m.durationMs, max)}<span class="ins-num">${esc(fmtDur(m.durationMs))}</span></li>`).join('')}</ul>` : none(t('No recorded meetings in the last 30 days.'));
    },
  },
  spaces: {
    title: 'Spaces', icon: 'folder', more: ['#/meetings', 'Meetings'], desc: 'Your spaces and how many meetings each holds.',
    load: async (d) => (await d.get('/api/spaces')).sort((a, b) => b.notes - a.notes).slice(0, 6),
    html: (rows) => {
      const max = Math.max(1, ...rows.map((s) => s.notes));
      return rows.length ? `<ul class="ins-list">${rows.map((s) => `<li>${icon('folder', 'sm')}<a class="grow ellipsis" href="#/meetings?space=${encodeURIComponent(s.id)}">${esc(s.name)}</a>${bar(s.notes, max)}<span class="ins-num">${s.notes}</span></li>`).join('')}</ul>` : none(t('No spaces yet. Group meetings into spaces in Studio.'));
    },
  },
  briefings: {
    title: 'Briefings', icon: 'doc', more: ['#/briefings', 'All'], desc: 'The background notes the AI reads before a meeting, the latest first.',
    load: async (d) => (await d.get('/api/briefings')).slice(0, 5),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((b) => `<li>${icon('doc', 'sm')}<a class="grow ellipsis" href="#/briefings">${esc(b.title || t('Untitled'))}</a><span class="xsmall muted">${esc(ago(b.updatedAt))}</span></li>`).join('')}</ul>` : none(t('No briefings yet. Add one in Studio.'))),
  },
  capture: {
    title: 'Quick capture', icon: 'plus', live: false, desc: 'Write down a task, a reminder or an idea without leaving the page.',
    load: async () => null,
    html: () => `<form class="ins-capture" data-wform="add">
      <div class="ins-seg" role="radiogroup" aria-label="${esc(t('Add as'))}">${[['task', 'Task'], ['reminder', 'Reminder'], ['idea', 'Idea']].map(([v, l], i) => `<label><input type="radio" name="kind" value="${v}"${i === 0 ? ' checked' : ''}><span>${t(l)}</span></label>`).join('')}</div>
      <input name="text" type="text" autocomplete="off" maxlength="300" required placeholder="${esc(t('What is it?'))}" aria-label="${esc(t('What is it?'))}">
      <div class="ins-capture-row"><input name="when" type="datetime-local" title="${esc(t('When it is due (a reminder defaults to in an hour)'))}" aria-label="${esc(t('When it is due (a reminder defaults to in an hour)'))}"><button class="btn primary sm" type="submit">${icon('plus', 'sm')} ${t('Add')}</button></div>
      <div class="ins-capture-msg xsmall muted" role="status" aria-live="polite"></div></form>`,
  },
  waiting: {
    title: 'Waiting on me', icon: 'bell', more: ['#/inbox', 'Open Inbox'], desc: 'What people asked of you in Slack and GitHub, and your promises that are late: turn an ask into a task or dismiss it.',
    load: async (d) => {
      const [asks, prom] = await Promise.all([d.get('/api/asks').catch(() => []), d.get('/api/commitments').catch(() => null)]);
      return { asks: asks.slice(0, 4), more: Math.max(0, asks.length - 4), late: prom ? prom.overdueMine.slice(0, 3) : [] };
    },
    html: ({ asks, more, late }) => {
      if (!asks.length && !late.length) return none(t('Nothing is waiting on you.'));
      const url = (a) => safeUrl(a.source?.uri);
      return `<ul class="ins-list">${asks.map((a) => `<li>${icon('bolt', 'sm')}<span class="grow">${url(a) ? `<a class="ins-two" href="${esc(url(a))}" target="_blank" rel="noopener noreferrer" title="${esc(a.quote || '')}">${esc(a.text)}</a>` : `<span class="ins-two" title="${esc(a.quote || '')}">${esc(a.text)}</span>`}<span class="xsmall muted ellipsis">${esc([a.asker, a.source?.title].filter(Boolean).join(' · '))}</span></span>${acts(abtn('accept', a.id, 'check', t('Make it a task')), abtn('dismiss', a.id, 'x', t('Dismiss')))}</li>`).join('')}
        ${late.map((a) => `<li><span class="ins-dot danger" aria-hidden="true"></span><a class="grow" href="${a.noteId ? `#/note/${esc(a.noteId)}` : '#/promises'}"><span class="ins-two">${esc(a.text)}</span></a><span class="xsmall danger-text">${t('late')}</span></li>`).join('')}</ul>
        ${more ? `<a class="ins-more" href="#/inbox">${esc(t('{n} more in the Inbox', { n: more }))}</a>` : ''}`;
    },
  },
  recorder: {
    title: 'Recorder', icon: 'mic', desc: 'Start or stop a recording from here and see how long it has been going.',
    load: async () => ({ ...S.rec, detected: !!S.detector?.active }),
    html: (r) => (r.active
      ? `<div class="ins-rec"><span class="dot-rec" aria-hidden="true"></span><b data-rec-time>${fmtTimer(r.elapsedMs || 0)}</b><span class="small muted">${r.finalizing ? t('Finishing the recording…') : r.paused ? t('Paused') : t('Recording')}</span></div>
        ${r.finalizing ? '' : `<div class="ins-rec-btns"><button type="button" class="btn danger sm" data-wact="stop">${t('Stop')}</button>${r.noteId ? `<a class="btn soft sm" href="#/note/${esc(r.noteId)}">${t('Open notes')}</a>` : ''}</div>`}`
      : `${r.detected ? `<div class="small muted" style="margin-bottom:8px">${icon('video', 'sm')} ${t('A call was detected.')}</div>` : ''}<div class="ins-rec-btns"><button type="button" class="btn primary sm" data-wact="start">${icon('mic', 'sm')} ${t('Start recording')}</button></div>`),
  },
  sync: {
    title: 'Connections', icon: 'link', more: ['#/sources', 'Sources'], desc: 'Which connections are syncing or need attention, and what is running in the background.',
    load: async (d) => {
      const [sources, jobs] = await Promise.all([d.get('/api/sources').catch(() => []), d.get('/api/jobs?limit=1').catch(() => null)]);
      return { sources: sources.filter((s) => s.kind !== 'native' && !String(s.id).startsWith('src_imports_') && s.enabled), counts: jobs?.counts || {} };
    },
    html: ({ sources, counts }) => {
      const bad = sources.filter((s) => s.lastError && !s.syncing), busy = sources.filter((s) => s.syncing), fine = sources.filter((s) => !s.lastError && !s.syncing);
      const working = (counts.running || 0) + (counts.queued || 0), failed = counts.failed || 0;
      if (!sources.length && !working && !failed) return `${none(t('Nothing is connected yet.'))}<a class="ins-more" href="#/sources">${esc(t('Connect Gmail, Slack, GitHub or a folder'))}</a>`;
      return `<ul class="ins-list">
        ${bad.map((s) => `<li><span class="ins-dot danger" aria-hidden="true"></span><a class="grow ellipsis" href="#/sources" title="${esc(s.lastError)}">${esc(s.name)}</a>${acts(abtn('sync', s.id, 'clock', t('Try again')))}</li>`).join('')}
        ${busy.map((s) => `<li>${icon('clock', 'sm')}<a class="grow ellipsis" href="#/sources">${esc(s.name)}</a><span class="xsmall muted">${t('Syncing…')}</span></li>`).join('')}
        ${fine.length ? `<li>${icon('check', 'sm')}<a class="grow" href="#/sources">${esc(fine.length === 1 ? t('1 connection is up to date') : t('{n} connections are up to date', { n: fine.length }))}</a></li>` : ''}
        ${working ? `<li>${icon('clock', 'sm')}<a class="grow" href="#/activity">${esc(working === 1 ? t('1 job running or waiting') : t('{n} jobs running or waiting', { n: working }))}</a></li>` : ''}
        ${failed ? `<li><span class="ins-dot danger" aria-hidden="true"></span><a class="grow" href="#/activity">${esc(failed === 1 ? t('1 job failed') : t('{n} jobs failed', { n: failed }))}</a></li>` : ''}</ul>`;
    },
  },
};

// ---------- what the buttons inside the widgets do ----------
// data-wact="name" data-arg="…" on a button, or data-wform="name" on a form. The result says what to redraw: nothing special redraws the
// widget itself, 'all' redraws every widget (the change shows in more than one), false redraws nothing.
const ACTS = {
  month: { prev: () => { wstate.month--; }, next: () => { wstate.month++; }, now: () => { wstate.month = 0; } },
  today: { brief: async (arg) => { await openBrief(JSON.parse(arg)); return false; } },
  documents: { openfile: async (arg) => { openItem(JSON.parse(arg)); return 'view'; } },   // the file panel takes the right side: the whole page is drawn again
  todo: { doneaction: async (id) => { await api('PATCH', `/api/actions/${encodeURIComponent(id)}`, { done: true }); return 'all'; } },
  tasks: { done: async (key) => { await api('POST', `/api/tasks/${encodeURIComponent(key)}/done`); return 'all'; } },
  reminders: {
    rdone: async (id) => { await api('POST', `/api/reminders/${encodeURIComponent(id)}/done`); return 'all'; },
    rsnooze: async (id) => { await api('POST', `/api/reminders/${encodeURIComponent(id)}/snooze`, { ms: 3600_000 }); toast(t('Snoozed for an hour'), { ok: true, timeout: 2500 }); return 'all'; },
  },
  waiting: {
    accept: async (id) => { await api('POST', `/api/asks/${encodeURIComponent(id)}/accept`, {}); toast(t('Added to your tasks'), { ok: true, timeout: 2500 }); return 'all'; },
    dismiss: async (id) => { await api('POST', `/api/asks/${encodeURIComponent(id)}/dismiss`); return 'all'; },
  },
  sync: { sync: async (id) => { await api('POST', `/api/sources/${encodeURIComponent(id)}/sync`); } },
  recorder: {
    start: async () => { await window.wb.startRec(); return false; },
    stop: async () => { await (await import('../recording.js')).stopRecording(); return false; },
  },
  capture: {
    add: async (_, { form }) => {
      const fd = new FormData(form), kind = String(fd.get('kind')), text = String(fd.get('text') || '').trim();
      const at = fd.get('when') ? new Date(String(fd.get('when'))).getTime() : null;
      if (!text) return false;
      if (kind === 'task') await api('POST', '/api/tasks', { text, dueAt: at });
      else if (kind === 'reminder') await api('POST', '/api/reminders', { text, dueAt: at || Date.now() + 3600_000 });
      else await api('POST', '/api/ideas', { text });
      form.reset();
      $('.ins-capture-msg', form).textContent = kind === 'task' ? t('Added to your tasks.') : kind === 'reminder' ? t('Reminder set.') : t('Idea saved.');
      $('input[name="text"]', form).focus();
      return 'all';
    },
  },
};

let editing = false, liveAbort = null;

function widgetShell(id, side, i, count) {
  const w = WIDGETS[id];
  const tools = editing ? `<span class="ins-tools">
      <button class="btn ghost icon xs" data-move="up" ${i === 0 ? 'disabled' : ''} title="${t('Move up')}" aria-label="${t('Move up')}"><span class="flip">${icon('chevdown', 'sm')}</span></button>
      <button class="btn ghost icon xs" data-move="down" ${i === count - 1 ? 'disabled' : ''} title="${t('Move down')}" aria-label="${t('Move down')}">${icon('chevdown', 'sm')}</button>
      <button class="btn ghost icon xs" data-move="across" title="${side === 'left' ? t('Move to the right') : t('Move to the left')}" aria-label="${side === 'left' ? t('Move to the right') : t('Move to the left')}">${icon(side === 'left' ? 'chevright' : 'chevleft', 'sm')}</button>
      <button class="btn ghost icon xs" data-remove title="${t('Remove')}" aria-label="${t('Remove')}">${icon('x', 'sm')}</button></span>`
    : w.more ? `<a class="ins-more" href="${w.more[0]}">${esc(t(w.more[1]))}</a>` : '';
  const head = w.bare && !editing ? '' : `<div class="ins-whead">${editing ? `<span class="ins-grip" aria-hidden="true">${icon('grip', 'sm')}</span>` : ''}<h3 id="w-${id}">${esc(t(w.title))}</h3>${tools}</div>`;
  return `<section class="ins-widget${w.bare ? ' bare' : ''}" data-widget="${id}" ${editing ? `draggable="true" title="${esc(t('Drag to move'))}"` : ''} ${head ? `aria-labelledby="w-${id}"` : `aria-label="${esc(t(w.title))}"`}>${head}<div class="ins-wbody"><div class="ins-skel"${w.skel ? ` style="height:${w.skel}px"` : ''} aria-hidden="true"></div></div></section>`;
}
function sideHtml(layout, side) {
  return `${layout[side].map((id, i) => widgetShell(id, side, i, layout[side].length)).join('')}
    ${editing ? `<button class="btn soft sm ins-add" data-add="${side}" ${unusedWidgets(layout).length ? '' : 'disabled'}>${icon('plus', 'sm')} ${t('Add a widget')}</button>` : ''}`;
}
// draws each widget as its data comes; a slow one does not hold up the others. quiet: a redraw that keeps what is there when it fails.
// d.pre holds the loads started for this drawing (see start()): the first draw uses them instead of asking again.
// A widget that draws after the page is already on screen (the page is "live") fades in where it stands: nothing moves.
// A widget whose new HTML is the one already on screen is left alone: replacing it would drop a click, focus or hover that is under way.
function put(body, html) { if (body._html === html) return false; body.innerHTML = html; body._html = html; return true; }
function paint(el, d, alive, quiet = false) {
  const id = el.dataset.widget, w = WIDGETS[id];
  return Promise.resolve(d).then((dd) => dd.pre?.get(id) || w.load(dd)).then((v) => {
    if (!alive() || !el.isConnected) return;
    const body = $('.ins-wbody', el);
    const late = body.querySelector(':scope > .ins-skel') && el.closest('.insights')?.dataset.live === '1';
    if (put(body, w.html(v)) && late) body.classList.add('ins-in');
  }).catch((e) => { if (!quiet && alive() && el.isConnected) put($('.ins-wbody', el), `<div class="ins-none">${icon('alert', 'sm')} ${esc(e.message || String(e))}</div>`); });
}
function fill(root, d, alive) { return $$('[data-widget]', root).map((el) => paint(el, d, alive)); }

// Starts every request the page needs at once: the conversation, each widget's data and the card in the middle. None waits for
// another. Used by render() itself, and by preload(), so that setWorkspace (app.js) has it all before the circle starts.
function start() {
  const d = loader(), layout = normalizeLayout(S.settings.insightsLayout);
  const loads = [...layout.left, ...layout.right].map((id) => [id, Promise.resolve().then(() => WIDGETS[id].load(d))]);
  loads.push(['now', nowCards(d)]);
  d.pre = new Map(loads);
  const history = api('GET', '/api/chat');
  return { d, history, settled: Promise.allSettled([history, ...d.pre.values()]) };
}
// Everything the page draws from, settled (a widget that failed shows its own message when drawn). Rejects only when the conversation cannot be read.
export async function preload() {
  const run = start();
  await run.settled;
  return { d: run.d, history: await run.history };
}

export async function render(main, { alive = () => true, prepared } = {}) {
  const run = prepared || start();
  const history = await run.history;
  if (!alive()) return;   // the user moved on meanwhile (app.js route())
  const d = run.d, layout = normalizeLayout(S.settings.insightsLayout);
  const files = hasFiles() && !editing;   // files open beside the page take the place of the right widgets (customising brings the widgets back for a moment)
  main.classList.add('fit');
  main.innerHTML = `<div class="insights${editing ? ' editing' : ''}${files ? ' files-open' : ''}" data-stage="now">
    <aside class="ins-side" data-side="left" aria-label="${t('Widgets on the left')}">${sideHtml(layout, 'left')}</aside>
    <section class="ins-center" aria-label="${t('Insights')}"></section>
    ${files ? `<aside class="ins-files" aria-label="${t('Open files')}"></aside>` : `<aside class="ins-side" data-side="right" aria-label="${t('Widgets on the right')}">${sideHtml(layout, 'right')}</aside>`}
  </div>`;
  const painted = fill(main, d, alive);
  if (files) mountFilePanel($('.ins-files', main), { alive, onChange: () => { if (alive()) render(main, { alive }).catch(fail); } });
  // the clock follows the minute while the page is open
  const tick = setInterval(() => { const c = $('[data-clock]', main); if (c) c.innerHTML = clockHtml(Date.now()); }, 15000);
  S.route?.signal?.addEventListener('abort', () => clearInterval(tick));

  // what the buttons inside the widgets do, and keeping them current while the page stays open
  liveAbort?.abort();
  liveAbort = new AbortController();
  const gone = liveAbort.signal;
  S.route?.signal?.addEventListener('abort', () => liveAbort?.abort());
  const refreshAll = () => {
    if (editing || !alive()) return;
    const d2 = loader();
    for (const el of $$('[data-widget]', main)) {
      const w = WIDGETS[el.dataset.widget], typing = el.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
      if (w.live !== false && !typing) void paint(el, d2, alive, true);
    }
  };
  const later = debounce(refreshAll, 600);
  window.addEventListener('wb:refresh', later, { signal: gone });
  window.addEventListener('wb:event', (e) => { if (/^recording\.(started|stopped|paused|resumed|finalizing)$/.test(e.detail?.type)) later(); }, { signal: gone });
  const rt = setInterval(() => { const el = $('[data-rec-time]', main); if (el && S.rec?.active) el.textContent = fmtTimer(S.rec.elapsedMs || 0); }, 1000);
  gone.addEventListener('abort', () => clearInterval(rt));
  const runAct = async (el, name, arg, form) => {
    const fn = ACTS[el.dataset.widget]?.[name];
    if (!fn) return;
    const r = await fn(arg, { form, el });
    if (r === 'view') { editing = false; await render(main, { alive }); } else if (r === 'all') refreshAll(); else if (r !== false) await paint(el, loader(), alive);
  };

  // the middle (the card, the conversation and the bar) is the same stage the Ask page shows (ui/ask-stage.js)
  const stage = mountAskStage($('.ins-center', main), { history, alive, d,
    onDoc: (row, q) => { openItem(row, { q }); editing = false; render(main, { alive }).catch(fail); },   // a file found by the search opens beside the page instead of replacing it
    extra: `<button class="btn ghost sm" data-act="openfile">${icon('doc', 'sm')} ${t('Open file')}</button>
      <button class="btn ghost sm" data-act="customise" aria-pressed="${editing}">${icon(editing ? 'check' : 'edit', 'sm')} ${editing ? t('Done') : t('Customise')}</button>` });

  const save = async (next) => {
    S.settings = await api('PUT', '/api/settings', { insightsLayout: next });
    await render(main, { alive });
  };
  main.onsubmit = async (e) => {
    const f = e.target.closest?.('[data-wform]');
    if (!f) return;
    e.preventDefault();
    try { await runAct(f.closest('[data-widget]'), f.dataset.wform, '', f); } catch (err) { fail(err); }
  };
  main.onclick = async (e) => {
    const act = e.target.closest('[data-act]');
    try {
      const wa = e.target.closest('[data-wact]');
      if (wa && !editing) { e.preventDefault(); await runAct(wa.closest('[data-widget]'), wa.dataset.wact, wa.dataset.arg, null); return; }
      if (act?.dataset.act === 'customise') { editing = !editing; await render(main, { alive }); return; }
      if (act?.dataset.act === 'openfile') {
        const c = await findFile();
        if (c && alive()) { openChoice(c); editing = false; await render(main, { alive }); }
        return;
      }
      const cur = normalizeLayout(S.settings.insightsLayout);
      const wEl = e.target.closest('[data-widget]');
      const mv = e.target.closest('[data-move]');
      if (mv && wEl) { await save(moveWidget(cur, wEl.dataset.widget, mv.dataset.move)); return; }
      if (e.target.closest('[data-remove]') && wEl) { await save(removeWidget(cur, wEl.dataset.widget)); return; }
      const add = e.target.closest('[data-add]');
      if (add) void gallery(add.dataset.add, cur, save);   // the dialog's promise settles when it closes; nobody waits for it
    } catch (err) { fail(err); }
  };
  if (editing) dragAndDrop(main, save);
  // Drawn from a preload (a switch of workspace, app.js): the data is all here, so this takes a moment; waiting for it means the
  // circle opens onto the real widgets and card, not grey bars. A widget still missing after the wait fades in where it stands.
  if (prepared) await Promise.race([Promise.allSettled([...painted, stage.ready]), new Promise((r) => setTimeout(r, 250))]);
  const page = $('.insights', main);
  if (page) page.dataset.live = '1';
}

// "Add a widget": every widget not on the page yet, with what it shows; the one chosen goes to the bottom of that side
// (and can then be dragged anywhere)
function gallery(side, cur, save) {
  const ids = unusedWidgets(cur);
  return modal({ title: t('Add a widget'), wide: true, cls: 'ins-gallery-dlg',
    body: `<p class="muted small" style="margin-top:0">${side === 'left' ? t('It goes to the bottom of the left side. Drag it anywhere afterwards.') : t('It goes to the bottom of the right side. Drag it anywhere afterwards.')}</p>
      <div class="ins-gallery">${ids.map((id) => `<button type="button" class="ins-gcard" data-pick="${id}">${icon(WIDGETS[id].icon)}<span><b>${esc(t(WIDGETS[id].title))}</b><span>${esc(t(WIDGETS[id].desc || ''))}</span></span></button>`).join('')}</div>`,
    onMount: (d, close) => d.addEventListener('click', (e) => {
      const pick = e.target.closest('[data-pick]')?.dataset.pick;
      if (!pick) return;
      close(pick);
      save(addWidget(cur, side, pick)).catch(fail);
    }) });
}

// While customising, a widget can be dragged to any place on either side; a line shows where it will land.
// (The arrow buttons do the same from the keyboard.)
function dragAndDrop(main, save) {
  let dragged = null;
  const marker = document.createElement('div');
  marker.className = 'ins-drop';
  const target = (side, y) => {
    const items = [...side.querySelectorAll('.ins-widget')].filter((w) => w.dataset.widget !== dragged);
    const before = items.find((w) => { const r = w.getBoundingClientRect(); return y < r.top + r.height / 2; });
    const all = [...side.querySelectorAll('.ins-widget')].map((w) => w.dataset.widget);
    return { before, index: before ? all.indexOf(before.dataset.widget) : all.length };
  };
  main.addEventListener('dragstart', (e) => {
    const w = e.target.closest?.('.ins-widget[draggable="true"]');
    if (!w) return;
    dragged = w.dataset.widget;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragged);
    requestAnimationFrame(() => w.classList.add('dragging'));
  }, { signal: S.route?.signal });
  main.addEventListener('dragend', () => { dragged = null; marker.remove(); $$('.ins-widget.dragging', main).forEach((w) => w.classList.remove('dragging')); }, { signal: S.route?.signal });
  main.addEventListener('dragover', (e) => {
    const side = e.target.closest?.('.ins-side');
    if (!dragged || !side) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const { before } = target(side, e.clientY);
    if (before) side.insertBefore(marker, before); else side.insertBefore(marker, side.querySelector('.ins-add'));
  }, { signal: S.route?.signal });
  main.addEventListener('drop', (e) => {
    const side = e.target.closest?.('.ins-side');
    if (!dragged || !side) return;
    e.preventDefault();
    const { index } = target(side, e.clientY);
    const id = dragged;
    dragged = null; marker.remove();
    save(placeWidget(normalizeLayout(S.settings.insightsLayout), id, side.dataset.side, index)).catch(fail);
  }, { signal: S.route?.signal });
}
