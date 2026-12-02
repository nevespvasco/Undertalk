// Insights: the calm, analytics side of the app (specs/insights-workspace). No menus to work through: the widgets the person
// chose sit on each side of the page (ui/insights-layout.js), one card in the middle shows what matters now (and turns through
// the next meeting, the last one, promises, the week), and one bar at the bottom finds anything as you type and asks the AI
// on Enter. The conversation takes the middle while it goes on. Nothing is set up here: recording, files, connections and
// settings stay in Studio. Every widget reads what the app already keeps on this computer; only a question sent to Ask goes to
// the AI server, exactly as on the Ask page (src/llm, the access grants).
import { S, $, $$, api, t, esc, icon, fail, modal, fmtDate, fmtHour, fmtDur, dayStart, relDay, debounce, safeSnippet, avatar, avatarStack, loc } from '../lib.js';
import { renderChat } from './chat.js';
import { href as resultHref, KIND_ICON } from '../palette.js';
import { openBrief } from '../brief.js';
import { normalizeLayout, moveWidget, addWidget, placeWidget, removeWidget, unusedWidgets } from '../insights-layout.js';

const DAY = 86400000, WEEK = 7 * DAY;
const none = (text) => `<div class="ins-none">${esc(text)}</div>`;
// a magnitude as a thin bar in one hue; the number beside it is the reading, the bar only its size
const bar = (n, max) => `<span class="ins-bar" aria-hidden="true"><span style="width:${max ? Math.max(4, Math.round((n / max) * 100)) : 0}%"></span></span>`;
const ago = (ms) => (ms ? relDay(ms) : '');
// Monday 00:00 of the week ms falls in
const weekStart = (ms) => { const d = dayStart(new Date(ms)); return d - ((new Date(d).getDay() + 6) % 7) * DAY; };
const monthStart = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), 1).getTime();
// the time with its AM/PM (where the language has one) set smaller, so the digits carry the widget
const clockHtml = (ms) => new Intl.DateTimeFormat(loc(), { hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map((p) => (p.type === 'dayPeriod' ? `<small>${esc(p.value)}</small>` : esc(p.value))).join('');
const kicker = (parts, tone = '') => `<div class="ins-kicker"><span class="ins-dot ${tone}" aria-hidden="true"></span>${parts.filter(Boolean).map(esc).join(' · ')}</div>`;

// One page draws many widgets from the same few lists: each list is asked for once per drawing.
function loader() {
  const memo = new Map();
  const get = (url) => { if (!memo.has(url)) memo.set(url, api('GET', url)); return memo.get(url); };
  return {
    get,
    meetings: () => get('/api/meetings?limit=1000&sort=newest'),
    events: (from, to) => get(`/api/calendar/events?from=${from}&to=${to}`).catch(() => ({ events: [] })).then((r) => r.events || []),
  };
}

// ---------- the widgets ----------
// title, icon, load(data) → value, html(value) → string, optional more: [href, label]. A widget that fails says so in its own
// place; the others still draw.
const WIDGETS = {
  clock: {
    title: 'Clock', icon: 'clock', bare: true, desc: 'The time and today\'s date, large.',
    load: async () => null,
    html: () => `<div class="ins-clock"><div class="ins-time" data-clock>${clockHtml(Date.now())}</div><a class="ins-date" href="#/calendar">${icon('calendar', 'sm')}${esc(new Date().toLocaleDateString(loc(), { weekday: 'short', day: 'numeric', month: 'short' }))}${icon('chevright', 'sm')}</a></div>`,
  },
  month: {
    title: 'This month', icon: 'calendar', more: ['#/calendar', 'Calendar'], desc: 'The month at a glance: days with meetings recorded and planned.',
    load: async (d) => {
      const from = monthStart(), to = monthStart(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1));
      const [ms, evs] = await Promise.all([d.meetings(), d.events(from, to)]);
      const met = new Set(ms.filter((m) => m.createdAt >= from && m.createdAt < to).map((m) => dayStart(new Date(m.createdAt))));
      const planned = new Set(evs.filter((e) => e.start >= Date.now()).map((e) => dayStart(new Date(e.start))));
      return { from, met, planned };
    },
    html: ({ from, met, planned }) => {
      const first = new Date(from), lead = (first.getDay() + 6) % 7, days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate(), today = dayStart();
      const names = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(loc(), { weekday: 'narrow' }));   // 1 Jan 2024 was a Monday
      const cells = [...Array(lead).fill('<span></span>'), ...Array.from({ length: days }, (_, i) => {
        const at = new Date(first.getFullYear(), first.getMonth(), i + 1).getTime();
        const what = [met.has(at) && t('meetings recorded'), planned.has(at) && t('meetings planned')].filter(Boolean).join(', ');
        return `<span class="ins-day${at === today ? ' today' : ''}" ${what ? `title="${esc(what)}"` : ''}>${i + 1}<i class="${met.has(at) ? 'met' : planned.has(at) ? 'planned' : ''}"></i></span>`;
      })];
      return `<div class="ins-month" aria-label="${esc(first.toLocaleDateString(loc(), { month: 'long', year: 'numeric' }))}">${names.map((n) => `<span class="ins-dow">${esc(n)}</span>`).join('')}${cells.join('')}</div>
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
    title: 'Up next', icon: 'calendar', more: ['#/calendar', 'Calendar'], desc: 'What is left on your calendar today.',
    load: async (d) => (await d.events(dayStart(), dayStart() + DAY)).filter((e) => !e.allDay && e.end > Date.now()).slice(0, 5),
    html: (evs) => (evs.length ? `<ul class="ins-list">${evs.map((e) => `<li><span class="ins-when">${fmtHour(e.start)}</span><span class="grow ellipsis">${esc(e.summary || t('Untitled event'))}</span></li>`).join('')}</ul>` : none(t('Nothing else on your calendar today.'))),
  },
  todo: {
    title: 'Open action items', icon: 'checksq', more: ['#/actions', 'All'], desc: 'The next things to do from your meetings.',
    load: (d) => d.get('/api/actions?done=0&limit=5'),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((a) => `<li><a class="grow" href="#/note/${esc(a.noteId)}"><span class="ins-two">${esc(a.text)}</span><span class="xsmall muted ellipsis">${esc([a.owner, a.due, a.noteTitle].filter(Boolean).join(' · '))}</span></a></li>`).join('')}</ul>` : none(t('No open action items. They are extracted from your meetings automatically.'))),
  },
  promises: {
    title: 'Promises', icon: 'check', more: ['#/promises', 'All'], desc: 'What you owe, what is owed to you, and what is late.',
    load: (d) => d.get('/api/commitments'),
    html: (o) => {
      const late = [...o.overdueMine, ...o.overdueTheirs].slice(0, 3);
      return `<div class="ins-tiles two"><a class="ins-tile" href="#/promises"><b>${o.mine.length}</b><span>${t('I owe')}</span></a><a class="ins-tile" href="#/promises"><b>${o.theirs.length}</b><span>${t('Owed to me')}</span></a></div>
        ${late.length ? `<ul class="ins-list">${late.map((a) => `<li><span class="ins-dot danger" aria-hidden="true"></span><span class="grow ins-two">${esc(a.text)}</span><span class="xsmall danger-text">${t('late')}</span></li>`).join('')}</ul>` : ''}`;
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
      const rows = [[c.suggestions, 'Suggestions to review', 'sparkles'], [c.overdue, 'Late promises of yours', 'clock'], [c.waiting, 'Late promises to you', 'clock'], [c.reminders, 'Reminders waiting', 'bell']].filter(([n]) => n);
      return rows.length ? `<ul class="ins-list">${rows.map(([n, l, ic]) => `<li>${icon(ic, 'sm')}<span class="grow">${t(l)}</span><b>${n}</b></li>`).join('')}</ul>` : none(t('Nothing waits on you.'));
    },
  },
  recent: {
    title: 'Recent meetings', icon: 'video', more: ['#/meetings', 'All'], desc: 'Your last five meetings.',
    load: async (d) => (await d.meetings()).slice(0, 5),
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((n) => `<li><a class="grow ellipsis" href="#/note/${esc(n.id)}">${esc(n.title || t('Untitled meeting'))}</a><span class="xsmall muted">${esc(ago(n.createdAt))}</span></li>`).join('')}</ul>` : none(t('No meetings yet'))),
  },
  // meetings per week, the last 8 weeks: one series, so no legend (the title names it); each bar says its week and count on hover
  rhythm: {
    title: 'Meetings per week', icon: 'graph', desc: 'How many meetings you had each week, the last 8 weeks.',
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
        <div class="ins-cols" role="img" aria-label="${esc(weeks.map(label).join('; '))}">${weeks.map((w, i) => `<span class="ins-col${i === weeks.length - 1 ? ' now' : ''}" title="${esc(label(w))}"><span style="height:${w.n ? Math.max(8, Math.round((w.n / max) * 100)) : 0}%"></span></span>`).join('')}</div>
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
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((it) => `<li>${icon('file', 'sm')}<a class="grow ellipsis" href="#/documents/${esc(it.id)}">${esc(it.title || t('Untitled'))}</a><span class="xsmall muted">${esc(ago(it.occurredAt))}</span></li>`).join('')}</ul>` : none(t('No notes or files yet. Add a folder or vault in Studio.'))),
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
      <ul class="ins-list">${rows.map((x) => { const isLate = x.dueAt && x.dueAt < Date.now(); return `<li>${isLate ? '<span class="ins-dot danger" aria-hidden="true"></span>' : ''}<a class="grow" href="#/tasks"><span class="ins-two">${esc(x.title)}</span></a>${x.dueAt ? `<span class="xsmall ${isLate ? 'danger-text' : 'muted'}">${esc(relDay(x.dueAt))}</span>` : ''}</li>`; }).join('')}</ul>` : none(t('Nothing left to do. Tasks come from your meetings, your sources and the ones you add.'))),
  },
  reminders: {
    title: 'Reminders', icon: 'bell', more: ['#/inbox', 'Inbox'], desc: 'Reminders that are due, and the ones coming in the next two weeks.',
    load: async (d) => { const r = await d.get('/api/reminders'); return [...(r.pending || []).map((x) => ({ ...x, due: true })), ...(r.upcoming || [])].slice(0, 5); },
    html: (rows) => (rows.length ? `<ul class="ins-list">${rows.map((r) => `<li>${icon('bell', 'sm')}<span class="grow ins-two">${esc(r.text)}</span><span class="xsmall ${r.due ? 'danger-text' : 'muted'}">${r.due ? t('due') : esc(`${relDay(r.dueAt)} ${fmtHour(r.dueAt)}`)}</span></li>`).join('')}</ul>` : none(t('No reminders in the next two weeks.'))),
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
        <ul class="ins-list">${days.map((x, i) => `<li><span class="ins-when">${esc(i === 0 ? t('Today') : new Date(x.at).toLocaleDateString(loc(), { weekday: 'short' }))}</span><span class="grow ellipsis xsmall muted">${x.evs.length ? esc(`${fmtHour(x.evs[0].start)} ${x.evs[0].summary || t('Untitled event')}`) : ''}</span>${bar(x.evs.length, max)}<span class="ins-num">${x.evs.length}</span></li>`).join('')}</ul>`;
    },
  },
  meetingtime: {
    title: 'Time in meetings', icon: 'clock', desc: 'Hours recorded in meetings this week, beside last week.',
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
    title: 'Busiest days', icon: 'graph', desc: 'Which days of the week your meetings fall on, the last 12 weeks.',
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
};

// ---------- the card in the middle: what matters now ----------
// Built from facts only (no AI): the next meeting, the last one, late promises, what waits in the Inbox, the week.
async function nowCards(d) {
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
      actions: [{ label: t('Prepare'), icon: 'doc', primary: true, act: 'brief', data: JSON.stringify({ title: next.summary, start: next.start, location: next.location || '', attendees: (next.attendees || []).map((a) => ({ name: a.name, email: a.email })), url: next.url || '', description: String(next.description || '').slice(0, 2000) }) }, { label: t('Calendar'), href: '#/calendar' }] });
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

let editing = false, cardAt = 0, stage = 'now';

function widgetShell(id, side, i, count) {
  const w = WIDGETS[id];
  const tools = editing ? `<span class="ins-tools">
      <button class="btn ghost icon xs" data-move="up" ${i === 0 ? 'disabled' : ''} title="${t('Move up')}" aria-label="${t('Move up')}"><span class="flip">${icon('chevdown', 'sm')}</span></button>
      <button class="btn ghost icon xs" data-move="down" ${i === count - 1 ? 'disabled' : ''} title="${t('Move down')}" aria-label="${t('Move down')}">${icon('chevdown', 'sm')}</button>
      <button class="btn ghost icon xs" data-move="across" title="${side === 'left' ? t('Move to the right') : t('Move to the left')}" aria-label="${side === 'left' ? t('Move to the right') : t('Move to the left')}">${icon(side === 'left' ? 'chevright' : 'chevleft', 'sm')}</button>
      <button class="btn ghost icon xs" data-remove title="${t('Remove')}" aria-label="${t('Remove')}">${icon('x', 'sm')}</button></span>`
    : w.more ? `<a class="ins-more" href="${w.more[0]}">${esc(t(w.more[1]))}</a>` : '';
  const head = w.bare && !editing ? '' : `<div class="ins-whead">${editing ? `<span class="ins-grip" aria-hidden="true">${icon('grip', 'sm')}</span>` : ''}<h3 id="w-${id}">${esc(t(w.title))}</h3>${tools}</div>`;
  return `<section class="ins-widget${w.bare ? ' bare' : ''}" data-widget="${id}" ${editing ? `draggable="true" title="${esc(t('Drag to move'))}"` : ''} ${head ? `aria-labelledby="w-${id}"` : `aria-label="${esc(t(w.title))}"`}>${head}<div class="ins-wbody"><div class="ins-skel" aria-hidden="true"></div></div></section>`;
}
function sideHtml(layout, side) {
  return `${layout[side].map((id, i) => widgetShell(id, side, i, layout[side].length)).join('')}
    ${editing ? `<button class="btn soft sm ins-add" data-add="${side}" ${unusedWidgets(layout).length ? '' : 'disabled'}>${icon('plus', 'sm')} ${t('Add a widget')}</button>` : ''}`;
}
// draws each widget as its data comes; a slow one does not hold up the others
function fill(root, d, alive) {
  for (const el of $$('[data-widget]', root)) {
    const w = WIDGETS[el.dataset.widget];
    Promise.resolve(d).then(w.load).then((v) => { if (alive() && el.isConnected) $('.ins-wbody', el).innerHTML = w.html(v); })
      .catch((e) => { if (alive() && el.isConnected) $('.ins-wbody', el).innerHTML = `<div class="ins-none">${icon('alert', 'sm')} ${esc(e.message || String(e))}</div>`; });
  }
}

// ---------- the bar at the bottom: find anything as you type, Enter asks the AI ----------
function resultRow(r, i) {
  const sub = r.kind === 'quote' ? `“${safeSnippet(r.snippet)}” · ${esc(r.noteTitle || '')}` : r.snippet ? safeSnippet(String(r.snippet).replace(/#{1,6}\s*|\*\*|__|- \[[ x]\]\s*/g, '')) : r.at ? esc(fmtDate(r.at, { day: 'numeric', month: 'short' })) : '';
  return `<a class="ins-hit" role="option" id="ins-hit-${i}" data-i="${i}" href="${esc(resultHref(r))}">${icon(KIND_ICON[r.kind] || 'link', 'sm')}<span class="grow"><span class="t ellipsis">${esc(r.title || t('Untitled meeting'))}</span>${sub ? `<span class="s ellipsis">${sub}</span>` : ''}</span></a>`;
}

export async function render(main, { alive = () => true } = {}) {
  const layout = normalizeLayout(S.settings.insightsLayout);
  const history = await api('GET', '/api/chat');
  if (!alive()) return;   // the user moved on meanwhile (app.js route())
  if (!history.length) stage = 'now';
  const d = loader();
  main.classList.add('fit');
  main.innerHTML = `<div class="insights${editing ? ' editing' : ''}" data-stage="${stage}">
    <aside class="ins-side" data-side="left" aria-label="${t('Widgets on the left')}">${sideHtml(layout, 'left')}</aside>
    <section class="ins-center" aria-label="${t('Insights')}">
      <div class="ins-top">
        <div class="ins-stagetabs" role="tablist" ${history.length ? '' : 'hidden'}>
          <button type="button" role="tab" data-stage="now" aria-selected="${stage === 'now'}">${t('Now')}</button>
          <button type="button" role="tab" data-stage="chat" aria-selected="${stage === 'chat'}">${t('Conversation')}</button>
        </div>
        <span class="grow"></span>
        <button class="btn ghost sm" data-act="customise" aria-pressed="${editing}">${icon(editing ? 'check' : 'edit', 'sm')} ${editing ? t('Done') : t('Customise')}</button>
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
      </div>
    </section>
    <aside class="ins-side" data-side="right" aria-label="${t('Widgets on the right')}">${sideHtml(layout, 'right')}</aside>
  </div>`;
  fill(main, d, alive);
  // the clock follows the minute while the page is open
  const tick = setInterval(() => { const c = $('[data-clock]', main); if (c) c.innerHTML = clockHtml(Date.now()); }, 15000);
  S.route?.signal?.addEventListener('abort', () => clearInterval(tick));

  // the card in the middle
  const nowEl = $('#ins-now', main);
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
  nowCards(d).then((c) => { if (!alive()) return; cards = c; drawCard(); }).catch((e) => { if (alive()) nowEl.innerHTML = `<div class="ins-card">${none(e.message)}</div>`; });

  const chat = {};
  renderChat($('#ins-chat', main), history, { noteId: null, input: false, handle: chat, placeholder: '',
    suggestions: [t('Summarise the last meeting'), t('What did we decide this week?'), t('What do I owe people?'), t('Which topics keep coming up?')] });
  const setStage = (s) => {
    stage = s;
    $('.insights', main).dataset.stage = s;
    $$('[data-stage][role="tab"]', main).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.stage === s)));
    if (s === 'chat') $('#chatlog', main)?.follow?.update?.();
  };

  const input = $('#ins-q', main), hits = $('#ins-hits', main), form = $('#ins-form', main);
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
    $('.ins-stagetabs', main).hidden = false;
    setStage('chat');
    chat.send?.(q).catch(fail);
  };
  input.addEventListener('input', search);
  input.addEventListener('focus', () => { if (input.value.trim()) draw(input.value.trim()); });
  input.addEventListener('keydown', (e) => {
    const n = st.rows.length;
    if (e.key === 'ArrowDown' && !hits.hidden && n) { e.preventDefault(); st.active = (st.active + 1) % n; mark(); }
    else if (e.key === 'ArrowUp' && !hits.hidden && n) { e.preventDefault(); st.active = st.active <= 0 ? -1 : st.active - 1; mark(); }
    else if (e.key === 'Escape') { if (!hits.hidden) { e.preventDefault(); show(false); } }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (st.active >= 0) { const r = st.rows[st.active]; show(false); location.hash = resultHref(r); } else ask(); }   // a chosen result opens; otherwise the AI is asked
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); ask(); });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest?.('.ins-searchwrap')) show(false); }, { signal: S.route?.signal });
  // ← and → turn the card when nothing else wants the keys
  document.addEventListener('keydown', (e) => {
    if (stage !== 'now' || cards.length < 2 || e.metaKey || e.ctrlKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.querySelector('dialog[open]')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { cardAt += e.key === 'ArrowRight' ? 1 : -1; drawCard(); }
  }, { signal: S.route?.signal });
  requestAnimationFrame(() => { if (alive() && stage === 'now') input.focus({ preventScroll: true }); });

  const save = async (next) => {
    S.settings = await api('PUT', '/api/settings', { insightsLayout: next });
    await render(main, { alive });
  };
  main.onclick = async (e) => {
    if (e.target.closest('[data-ask]')) { ask(input.value); return; }
    const q = e.target.closest('[data-askq]');
    if (q) { ask(q.dataset.askq); return; }
    const tab = e.target.closest('[data-stage][role="tab"]');
    if (tab) { setStage(tab.dataset.stage); return; }
    const step = e.target.closest('[data-card]'), pip = e.target.closest('[data-pip]');
    if (step || pip) { cardAt = pip ? Number(pip.dataset.pip) : cardAt + Number(step.dataset.card); drawCard(); return; }
    const act = e.target.closest('[data-act]');
    try {
      if (act?.dataset.act === 'customise') { editing = !editing; await render(main, { alive }); return; }
      if (act?.dataset.act === 'brief') { await openBrief(JSON.parse(act.dataset.ev)); return; }
      if (act?.dataset.act === 'studio') { await window.wb.setWorkspace?.('studio'); return; }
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
