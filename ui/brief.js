// The brief before a meeting: who is coming, when you last met, what you owe them and they owe you, what was decided, the notes
// that match the meeting, and — only when you ask — your mail with them and the public web. Built from what is already known with no
// AI in the middle, so every line has a place to open. One dialog that updates in place: asking for mail or the web re-draws the
// part that changed, it never closes and reopens.
import { S, api, t, esc, safeUrl, icon, fail, modal, go, fmtDate, fmtHour, fmtClock } from './lib.js';
import { webSection, webComposer, MAX_SEARCHES } from './brief-web.js';

const day = (ms) => fmtDate(ms, { day: 'numeric', month: 'short' });
const open = (a) => `<a class="brief-src" href="#/note/${a.source?.noteId || a.noteId}?tab=transcript${a.segmentId ? `&seg=${a.segmentId}` : ''}" title="${t('Open where it was said')}">${icon('quote', 'sm')}${a.startMs != null ? ` ${fmtClock(a.startMs)}` : ''}</a>`;
const due = (a) => (a.dueAt ? `${t('by')} ${day(a.dueAt)}${a.dueAt < Date.now() ? ` <b class="brief-late">${t('late')}</b>` : ''}` : '');
const row = (main, meta = '', end = '') => `<li><span class="brief-main">${main}</span>${meta ? `<span class="brief-meta-i">${meta}</span>` : ''}${end}</li>`;
const promise = (a, who) => row(esc(a.text), [who ? esc(who) : '', due(a)].filter(Boolean).join(' · '), open(a));
const card = (title, inner, ic) => (inner ? `<section class="brief-card"><h3>${icon(ic, 'sm')}${title}</h3>${inner}</section>` : '');
const sub = (label, items) => (items ? `<div class="brief-sub">${label}</div><ul class="brief-list">${items}</ul>` : '');
const plink = (text, uri) => `<a href="${esc(uri)}">${esc(text)}</a>`;
const WS_LABEL = { duckduckgo: 'DuckDuckGo', searxng: 'SearXNG', wikipedia: 'Wikipedia', brave: 'Brave Search', llm: 'your AI server' };

// event: { title, start, location?, uid?, attendees: [{ name, email }] }
const ask = (event, extra = {}) => api('POST', '/api/brief', { title: event.title || '', start: event.start || null, location: event.location || '', attendees: event.attendees || [], ...extra });

// What is known locally, as cards that appear only when they have something to show.
function localCards(b, event) {
  const pj = b.project;
  const pjCard = pj ? card(`${t('Project')}: <a href="#/project/${esc(pj.id)}">${esc(pj.name)}</a>`, pj.empty ? `<div class="small muted">${t('Nothing recorded in this project yet.')}</div>` : [
    pj.lastMeeting ? `<div class="brief-sub">${t('Last project meeting')}: <a href="#/note/${esc(pj.lastMeeting.id)}">${esc(pj.lastMeeting.title || t('Untitled meeting'))}</a>, ${day(pj.lastMeeting.at)}</div>` : '',
    sub(t('Decided so far'), pj.decisions.map((d) => row(plink(d.text, d.source.uri))).join('')),
    sub(t('You owe them'), pj.mine.map((a) => row(plink(a.text, a.source.uri), a.dueAt ? `${t('by')} ${day(a.dueAt)}` : '')).join('')),
    sub(t('They owe you'), pj.theirs.map((a) => row(plink(a.text, a.source.uri), [a.owner ? esc(a.owner) : '', a.dueAt ? `${t('by')} ${day(a.dueAt)}` : ''].filter(Boolean).join(' · '))).join('')),
    sub(t('Changed since the last project meeting'), pj.changed.map((c) => row(plink(c.text, c.uri), day(c.at))).join('')),
    sub(t('Blocked pull requests'), pj.blocked.map((x) => row(plink(x.text, x.source.uri))).join('')),
  ].join(''), 'folder') : '';
  const people = b.people.length || b.unknown > 0 ? `${b.people.length ? `<ul class="brief-list">${b.people.map((p) => row(`<a href="#/person/${encodeURIComponent(p.key)}">${esc(p.name)}</a>`,
    `${p.meetings} ${p.meetings === 1 ? t('meeting') : t('meetings')}${p.last ? ` · ${t('last time')} <a href="#/note/${p.last.id}">${esc(p.last.title || t('Untitled meeting'))}</a>, ${day(p.last.at)}` : ''}`)).join('')}</ul>` : ''}${b.unknown > 0 ? `<div class="xsmall muted">${b.unknown === 1 ? t('1 person is not known yet.') : t('{n} people are not known yet.', { n: b.unknown })}</div>` : ''}` : '';
  const promises = [sub(t('You owe them'), b.owe.map((a) => promise(a, a.to?.name)).join('')), sub(t('They owe you'), b.waiting.map((a) => promise(a, a.owner?.name)).join(''))].join('');
  const mail = [...(b.mail || []).map((m) => row(`<a href="#/documents/${m.id}">${esc(m.title || t('(no subject)'))}</a>`, `${esc(m.person)} · ${day(m.at)}`)),
    ...(b.liveMail || []).map((m) => row(`<a href="${esc(safeUrl(m.uri))}" target="_blank" rel="noopener noreferrer">${esc(m.title || t('(no subject)'))}</a>`, `${esc(m.person)} · ${day(m.at)} · ${t('found live')}`))].join('');
  // the note of this very meeting (taking notes for it made one with its title) is not "related": it is this meeting
  const self = (r) => r.kind === 'meeting' && (r.title || '').trim() === (event.title || '').trim();
  const related = b.related.filter((r) => !self(r)).map((r) => row(`<a href="${r.kind === 'item' ? `#/documents/${r.id}` : `#/note/${r.id}${r.segmentId ? `?tab=transcript&seg=${r.segmentId}` : ''}`}">${esc(r.title || t('Untitled'))}</a>`, esc(`${r.text.replace(/\s+/g, ' ').slice(0, 110)}…`))).join('');
  const cards = [pjCard, card(t('Who is coming'), people, 'users'), card(t('Open promises'), promises, 'checksq'),
    card(t('Decided so far'), b.decisions.length ? `<ul class="brief-list">${b.decisions.map((a) => row(esc(a.text), '', open(a))).join('')}</ul>` : '', 'check'),
    card(t('Mail with them'), mail ? `<ul class="brief-list">${mail}</ul>` : '', 'mail'), card(t('Related notes'), related ? `<ul class="brief-list">${related}</ul>` : '', 'doc')].join('');
  return cards || `<div class="brief-nothing small muted">${t('Nothing known yet about this meeting or the people in it. After you meet, what is decided and promised will show up here next time.')}</div>`;
}

// date · time · place · people, under the title
function metaLine(event, b) {
  const n = (event.attendees || []).length;
  const place = (b.location || event.location || '').trim();
  return [event.start ? `${icon('calendar', 'sm')} ${esc(fmtDate(event.start, { weekday: 'short', day: 'numeric', month: 'short' }))}, ${esc(fmtHour(event.start))}` : '',
    place && !/:\/\//.test(place) ? `${icon('pin', 'sm')} ${esc(place.length > 60 ? `${place.slice(0, 60)}…` : place)}` : '',
    n ? `${icon('users', 'sm')} ${n === 1 ? t('1 person') : t('{n} people', { n })}` : ''].filter(Boolean).map((x) => `<span>${x}</span>`).join('');
}

export async function openBrief(event) {
  let b;
  try { b = await ask(event); } catch (e) { fail(e); return; }
  const wsAvail = await api('GET', '/api/web-search').catch(() => null);   // who would answer "Search the web"
  // st.web: 'closed' | 'compose' | 'searching' | 'done'; queries: the composer's rows, kept while the dialog is open
  const st = { b, web: 'closed', webAnswer: null, queries: (b.webSuggest || []).map((x) => ({ ...x })), sent: null, showHidden: false, narrated: false, liveAsked: false };
  const label = () => t(WS_LABEL[st.webAnswer?.provider || wsAvail?.provider] || '') || wsAvail?.label || '';

  const actionsHtml = () => {
    const note = S.state?.llmConfigured && !(st.b.empty && !(st.webAnswer?.results || []).length)
      ? `<button type="button" class="btn sm" data-narrate ${st.narrated ? 'disabled' : ''} title="${esc(t('Your AI writes the facts below as a few sentences, each one cited.'))}">${icon('sparkles', 'sm')} ${t('Short note')}</button>` : '';
    const mail = st.b.mail !== undefined && !st.liveAsked
      ? `<button type="button" class="btn sm" data-live title="${esc(t('Asks the services that allow live search, for the last 30 days with each person.'))}">${icon('mail', 'sm')} ${t('Check mail now')}</button>` : '';
    const web = wsAvail && st.web === 'closed'
      ? `<button type="button" class="btn sm" data-web-open title="${esc(wsAvail.ok ? t('Shows what would be searched before anything is sent.') : wsAvail.reason || '')}">${icon('globe', 'sm')} ${st.webAnswer ? t('Edit web searches') : t('Search the web')}</button>` : '';
    return note || mail || web ? `${note}${mail}${web}` : '';
  };

  const webHtml = () => {
    if (st.web === 'closed' && !st.webAnswer) return '';
    const h = { t, esc, safeUrl, icon, label: label(), meeting: event.title || '', fallback: wsAvail?.fallback, showHidden: st.showHidden };
    let inner;
    if (wsAvail && !wsAvail.ok && st.web !== 'done') {
      inner = `<div class="banner warn web-problem" role="status">${icon('alert')}<div class="grow"><div><b>${esc(t('Web search is not set up'))}</b></div><div class="xsmall">${esc(wsAvail.reason || '')}</div></div><div class="row"><button type="button" class="btn sm ghost" data-web-settings>${icon('settings', 'sm')} ${t('Search settings')}</button><button type="button" class="btn sm" data-web-cancel>${t('Close')}</button></div></div>`;
    } else if (st.web === 'compose' || st.web === 'searching') inner = webComposer(st.queries, h);
    else inner = webSection(st.webAnswer, h);
    const edit = st.web === 'done' ? `<button type="button" class="btn ghost xs" data-web-edit>${icon('edit', 'sm')} ${t('Edit searches')}</button>` : '';
    return `<section class="brief-card brief-web${st.web === 'searching' ? ' busy' : ''}"><h3>${icon('globe', 'sm')}${st.web === 'done' ? t('From the web') : t('Search the web')}${edit}</h3>${inner}</section>`;
  };

  await modal({
    title: `${t('Before')}: ${event.title || t('Meeting')}`, wide: true, cls: 'brief-dlg',
    body: `<div class="brief">
      <div class="brief-head" data-slot="meta">${metaLine(event, b)}</div>
      <div class="brief-actions" data-slot="actions">${actionsHtml()}</div>
      <div data-slot="note"></div>
      <div data-slot="web">${webHtml()}</div>
      <div class="brief-cards" data-slot="cards">${localCards(b, event)}</div>
      <div class="xsmall muted brief-foot">${t('Built from your own meetings and notes. Every line opens its source.')}</div>
    </div>`,
    foot: `<button class="btn" data-close>${t('Close')}</button>`,
    onMount: (d, close) => {
      const slot = (name) => d.querySelector(`[data-slot="${name}"]`);
      const draw = (...names) => {
        for (const name of names) {
          if (name === 'actions') { slot('actions').innerHTML = actionsHtml(); slot('actions').hidden = !slot('actions').innerHTML; }
          if (name === 'web') slot('web').innerHTML = webHtml();
          if (name === 'cards') slot('cards').innerHTML = localCards(st.b, event);
        }
      };
      slot('actions').hidden = !slot('actions').innerHTML;
      // the composer's fields write into st.queries as you type, so a re-draw keeps what you changed
      const readComposer = () => {
        d.querySelectorAll('[data-wq-q]').forEach((x) => { st.queries[Number(x.dataset.wqQ)].q = x.value; });
        d.querySelectorAll('[data-wq-on]').forEach((x) => { st.queries[Number(x.dataset.wqOn)].on = x.checked; });
      };
      const focusField = (i) => { const f = d.querySelector(`[data-wq-q="${i}"]`); if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } };
      const openComposer = () => { st.web = 'compose'; draw('actions', 'web'); focusField(st.queries.findIndex((x) => x.on)); };

      const search = async (queries) => {
        st.sent = queries;
        st.web = 'searching'; draw('web');
        const go_ = d.querySelector('[data-web-go], [data-web-retry]');
        d.querySelectorAll('.brief-web input, .brief-web textarea, .brief-web button').forEach((x) => { x.disabled = true; });
        if (go_) go_.innerHTML = `<span class="spinner"></span> ${t('Searching…')}`;
        try {
          const next = await ask(event, { web: true, queries, live: st.liveAsked });
          st.b = next; st.webAnswer = next.web; st.web = 'done'; st.showHidden = false;
          draw('actions', 'web', 'cards');
        } catch (err) { st.web = st.webAnswer ? 'done' : 'compose'; draw('web'); fail(err); }
      };
      const tickedQueries = () => st.queries.filter((x) => x.on && x.q.trim()).map(({ who, q }) => ({ who, q: q.trim() }));

      d.addEventListener('input', (e) => {
        const f = e.target.closest('[data-wq-q]');
        if (!f) return;
        st.queries[Number(f.dataset.wqQ)].q = f.value;
        const go_ = d.querySelector('[data-web-go]');
        const n = tickedQueries().length;
        if (go_) { go_.disabled = !n; go_.lastChild.textContent = ` ${n > 1 ? t('Search ({n})', { n }) : t('Search')}`; }
      });
      d.addEventListener('change', (e) => {
        const c = e.target.closest('[data-wq-on]');
        if (!c) return;
        readComposer();
        // at most five searches go out at once: ticking a sixth unticks the oldest other one
        if (c.checked && st.queries.filter((x) => x.on).length > MAX_SEARCHES) st.queries.find((x, i) => x.on && i !== Number(c.dataset.wqOn)).on = false;
        draw('web');
      });
      d.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.closest('[data-wq-q]')) { e.preventDefault(); readComposer(); if (tickedQueries().length) void search(tickedQueries()); }
      });
      d.addEventListener('click', async (e) => {
        const el = e.target.closest('button');
        if (!el || el.disabled) return;
        if (el.matches('[data-web-open], [data-web-edit]')) openComposer();
        else if (el.matches('[data-web-cancel]')) { st.web = st.webAnswer ? 'done' : 'closed'; draw('actions', 'web'); }
        else if (el.matches('[data-wq-add]')) {
          readComposer();
          st.queries.push({ id: `add${st.queries.length}`, who: '', q: '', on: st.queries.filter((x) => x.on).length < MAX_SEARCHES, added: true });
          draw('web'); focusField(st.queries.length - 1);
        } else if (el.matches('[data-wq-del]')) { readComposer(); st.queries.splice(Number(el.dataset.wqDel), 1); draw('web'); }
        else if (el.matches('[data-web-go]')) { readComposer(); if (tickedQueries().length) void search(tickedQueries()); }
        else if (el.matches('[data-web-retry]')) void search(st.sent || tickedQueries());
        else if (el.matches('[data-web-hidden]')) { st.showHidden = !st.showHidden; draw('web'); }
        else if (el.matches('[data-web-settings]')) { close(); go(`#/settings/ai?find=${encodeURIComponent('Internet research')}`); }
        else if (el.matches('[data-live]')) {
          el.disabled = true; el.innerHTML = `<span class="spinner"></span> ${t('Checking mail…')}`;
          try { const next = await ask(event, { live: true }); st.liveAsked = true; st.b = { ...next, web: st.b.web }; draw('actions', 'cards'); }
          catch (err) { draw('actions'); fail(err); }
        } else if (el.matches('[data-narrate]')) {
          st.narrated = true; draw('actions');
          const box = slot('note');
          box.innerHTML = `<section class="brief-card brief-note"><div class="small muted"><span class="spinner"></span> ${t('Writing…')}</div></section>`;
          try {
            const r = await ask(event, { narrate: true, live: st.liveAsked, ...(st.webAnswer ? { web: true, queries: st.sent } : {}) });
            const n = r.narrative;
            const cite = (ref) => (ref.kind === 'web'
              ? { href: safeUrl(ref.uri), ext: true }
              : { href: ref.kind === 'item' ? `#/documents/${ref.id}` : `#/note/${ref.id}${ref.segmentId ? `?tab=transcript&seg=${ref.segmentId}` : ''}`, ext: false });
            box.innerHTML = `<section class="brief-card brief-note">${n ? `<div class="ai"><span class="ai-mark">✦</span> ${esc(n.text).replace(/\[(\d+)\]/g, (m, k) => { const f = n.facts.find((x) => x.n === Number(k)); const ref = f?.ref; if (!ref || ref.kind === 'local') return `<span class="cite" title="${esc(f?.text || '')}">${k}</span>`; const c = cite(ref); return `<a class="cite" href="${esc(c.href)}"${c.ext ? ' target="_blank" rel="noopener noreferrer"' : ''} title="${esc(f.text)}">${k}</a>`; })}</div><div class="xsmall muted">${t('Written by your AI from the facts below, each cited. Check the numbers against them.')}</div>` : `<div class="small muted">${t('The AI could not write a note that cites its facts, so only the facts are shown.')}</div>`}</section>`;
          } catch (err) { box.innerHTML = ''; st.narrated = false; draw('actions'); fail(err); }
        }
      });
    },
  });
}
