// The brief before a meeting: who is coming, when you last met, what you owe them and they owe you, what was decided, the notes
// that match the meeting, and — only when you ask — your mail with them and the public web. Built from what is already known with no
// AI in the middle, so every line has a place to open. One dialog that updates in place: asking for mail or the web re-draws the
// part that changed, it never closes and reopens.
import { S, api, t, esc, safeUrl, icon, fail, modal, go, fmtDate, fmtHour, fmtClock } from './lib.js';
import { mountWebPanel } from './web-panel.js';

const day = (ms) => fmtDate(ms, { day: 'numeric', month: 'short' });
const open = (a) => `<a class="brief-src" href="#/note/${a.source?.noteId || a.noteId}?tab=transcript${a.segmentId ? `&seg=${a.segmentId}` : ''}" title="${t('Open where it was said')}">${icon('quote', 'sm')}${a.startMs != null ? ` ${fmtClock(a.startMs)}` : ''}</a>`;
const due = (a) => (a.dueAt ? `${t('by')} ${day(a.dueAt)}${a.dueAt < Date.now() ? ` <b class="brief-late">${t('late')}</b>` : ''}` : '');
const row = (main, meta = '', end = '') => `<li><span class="brief-main">${main}</span>${meta ? `<span class="brief-meta-i">${meta}</span>` : ''}${end}</li>`;
const promise = (a, who) => row(esc(a.text), [who ? esc(who) : '', due(a)].filter(Boolean).join(' · '), open(a));
const card = (title, inner, ic) => (inner ? `<section class="brief-card"><h3>${icon(ic, 'sm')}${title}</h3>${inner}</section>` : '');
const sub = (label, items) => (items ? `<div class="brief-sub">${label}</div><ul class="brief-list">${items}</ul>` : '');
const plink = (text, uri) => `<a href="${esc(uri)}">${esc(text)}</a>`;

// event: { title, start, location?, url?, description?, uid?, attendees: [{ name, email }] }
const ask = (event, extra = {}) => api('POST', '/api/brief', {
  title: event.title || '', start: event.start || null, location: event.location || '',
  url: event.url || '', description: event.description || '',
  attendees: event.attendees || [], ...extra,
});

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
  // the web card is the shared panel (ui/web-panel.js): it owns the composer, the answer and "This is them"; the dialog only asks
  // and keeps what the rest of the brief needs from the answer (st.b: the facts the short note is written from)
  const st = { b, narrated: false, liveAsked: false };
  let panel = null;
  const webMode = () => panel?.mode || 'closed';

  const actionsHtml = () => {
    const note = S.state?.llmConfigured && !(st.b.empty && !(panel?.answer?.results || []).length)
      ? `<button type="button" class="btn sm" data-narrate ${st.narrated ? 'disabled' : ''} title="${esc(t('Your AI writes the facts below as a few sentences, each one cited.'))}">${icon('sparkles', 'sm')} ${t('Short note')}</button>` : '';
    const mail = st.b.mail !== undefined && !st.liveAsked
      ? `<button type="button" class="btn sm" data-live title="${esc(t('Asks the services that allow live search, for the last 30 days with each person.'))}">${icon('mail', 'sm')} ${t('Check mail now')}</button>` : '';
    const web = wsAvail && webMode() === 'closed'
      ? `<button type="button" class="btn sm" data-web-open title="${esc(wsAvail.ok ? t('Shows what would be searched before anything is sent.') : wsAvail.reason || '')}">${icon('globe', 'sm')} ${panel?.answer ? t('Edit web searches') : t('Search the web')}</button>` : '';
    return note || mail || web ? `${note}${mail}${web}` : '';
  };
  // the people the brief can keep a profile on: those who are coming (a name and an e-mail address, as the brief knew them)
  const comer = (who) => (event.attendees || []).find((a) => a.name && a.name === who) || null;

  await modal({
    title: `${t('Before')}: ${event.title || t('Meeting')}`, wide: true, cls: 'brief-dlg',
    body: `<div class="brief">
      <div class="brief-head" data-slot="meta">${metaLine(event, b)}</div>
      <div class="brief-actions" data-slot="actions">${actionsHtml()}</div>
      <div data-slot="note"></div>
      <div data-slot="web" class="web-panel brief-card"></div>
      <div class="brief-cards" data-slot="cards">${localCards(b, event)}</div>
      <div class="xsmall muted brief-foot">${t('Built from your own meetings and notes. Every line opens its source.')}</div>
    </div>`,
    foot: `<button class="btn" data-close>${t('Close')}</button>`,
    onMount: (d, close) => {
      const slot = (name) => d.querySelector(`[data-slot="${name}"]`);
      const draw = (...names) => {
        for (const name of names) {
          if (name === 'actions') { slot('actions').innerHTML = actionsHtml(); slot('actions').hidden = !slot('actions').innerHTML; }
          if (name === 'cards') slot('cards').innerHTML = localCards(st.b, event);
        }
      };
      panel = mountWebPanel(slot('web'), {
        meeting: event.title || '', avail: wsAvail, queries: b.webSuggest || [], eventPage: b.webEventPage || '',
        entry: false,   // the action bar has the button
        clearable: false,   // the answer is already folded into the brief's short note, so dropping the card would leave it behind
        search: async (queries) => { const next = await ask(event, { web: true, queries, live: st.liveAsked }); st.b = next; return next.web; },
        person: (who) => comer(who),
        onState: () => draw('actions'),
        onAnswer: () => draw('actions', 'cards'),
        onSettings: () => { close(); go(`#/settings/ai?find=${encodeURIComponent('Internet research')}`); },
      });
      slot('actions').hidden = !slot('actions').innerHTML;

      d.addEventListener('click', async (e) => {
        const el = e.target.closest('button');
        if (!el || el.disabled) return;
        if (el.matches('[data-web-open]') && !slot('web').contains(el)) void panel.open();
        else if (el.matches('[data-live]')) {
          el.disabled = true; el.innerHTML = `<span class="spinner"></span> ${t('Checking mail…')}`;
          try { const next = await ask(event, { live: true }); st.liveAsked = true; st.b = { ...next, web: st.b.web }; draw('actions', 'cards'); }
          catch (err) { draw('actions'); fail(err); }
        } else if (el.matches('[data-narrate]')) {
          st.narrated = true; draw('actions');
          const box = slot('note');
          box.innerHTML = `<section class="brief-card brief-note"><div class="small muted"><span class="spinner"></span> ${t('Writing…')}</div></section>`;
          try {
            const r = await ask(event, { narrate: true, live: st.liveAsked, ...(panel.answer ? { web: true, queries: panel.sent } : {}) });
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
