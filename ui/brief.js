// The brief before a meeting: who is coming, when you last met, what you owe them and they owe you, what was decided, and the notes
// that match the meeting. Built from what is already known with no AI in the middle, so every line has a place to open.
import { S, api, t, esc, safeUrl, icon, fail, modal, go, fmtDate, fmtClock } from './lib.js';
import { webSection } from './brief-web.js';

const day = (ms) => fmtDate(ms, { day: 'numeric', month: 'short' });
const open = (a) => `<a href="#/note/${a.source?.noteId || a.noteId}?tab=transcript${a.segmentId ? `&seg=${a.segmentId}` : ''}">${icon('quote', 'sm')}${a.startMs != null ? ` ${fmtClock(a.startMs)}` : ''}</a>`;
const line = (a) => `<li>${esc(a.text)}${a.owner?.name ? ` <span class="muted">· ${esc(a.owner.name)}</span>` : ''}${a.dueAt ? ` <span class="muted">· ${t('by')} ${day(a.dueAt)}${a.dueAt < Date.now() ? ` <b style="color:var(--danger)">${t('late')}</b>` : ''}</span>` : ''} ${open(a)}</li>`;

const ask = (event) => api('POST', '/api/brief', { title: event.title || '', start: event.start || null, attendees: event.attendees || [], live: event.live === true, web: event.web === true });

// event: { title, start, attendees: [{ name, email }] }; ready: the brief already asked for (a button that searched while
// the dialog stayed open, so the new one opens with the answer instead of an empty wait)
export async function openBrief(event, ready = null) {
  try {
    const b = ready || await ask(event);
    const wsAvail = b.web ? null : await api('GET', '/api/web-search').catch(() => null);   // who would answer "Research on the internet" (for the button's hint)
    const sec = (title, inner) => (inner ? `<section style="margin:0 0 14px"><h3 style="font-size:13px;margin:0 0 6px">${title}</h3>${inner}</section>` : '');
    const pj = b.project;
    const pline = (text, uri, extra = '') => `<li><a href="${esc(uri)}">${esc(text)}</a>${extra ? ` <span class="muted">· ${extra}</span>` : ''}</li>`;
    const pjSec = pj ? sec(`${t('Project')}: <a href="#/project/${esc(pj.id)}">${esc(pj.name)}</a>`, pj.empty ? `<div class="small muted">${t('Nothing recorded in this project yet.')}</div>` : [
      pj.lastMeeting ? `<div class="xsmall muted">${t('Last project meeting')}: <a href="#/note/${esc(pj.lastMeeting.id)}">${esc(pj.lastMeeting.title || t('Untitled meeting'))}</a>, ${day(pj.lastMeeting.at)}</div>` : '',
      pj.decisions.length ? `<div class="xsmall muted">${t('Decided so far')}</div><ul class="list">${pj.decisions.map((d) => pline(d.text, d.source.uri)).join('')}</ul>` : '',
      pj.mine.length ? `<div class="xsmall muted">${t('You owe them')}</div><ul class="list">${pj.mine.map((a) => pline(a.text, a.source.uri, a.dueAt ? `${t('by')} ${day(a.dueAt)}` : '')).join('')}</ul>` : '',
      pj.theirs.length ? `<div class="xsmall muted">${t('They owe you')}</div><ul class="list">${pj.theirs.map((a) => pline(a.text, a.source.uri, [a.owner ? esc(a.owner) : '', a.dueAt ? `${t('by')} ${day(a.dueAt)}` : ''].filter(Boolean).join(' · '))).join('')}</ul>` : '',
      pj.changed.length ? `<div class="xsmall muted">${t('Changed since the last project meeting')}</div><ul class="list">${pj.changed.map((c) => pline(c.text, c.uri, day(c.at))).join('')}</ul>` : '',
      pj.blocked.length ? `<div class="xsmall muted">${t('Blocked pull requests')}</div><ul class="list">${pj.blocked.map((x) => pline(x.text, x.source.uri)).join('')}</ul>` : '',
    ].join('')) : '';
    // the public web (only after the button was clicked): each line opens the page it came from; nothing of it is kept
    const wsLabel = { duckduckgo: 'DuckDuckGo', searxng: 'SearXNG', wikipedia: t('Wikipedia'), brave: 'Brave Search', llm: t('your AI server') }[b.web?.provider] || '';
    const webSec = b.web ? sec(t('From the internet'), webSection(b.web, { t, esc, safeUrl, icon, label: wsLabel, meeting: event.title || '' })) : '';
    const body = `${b.empty && !pj ? `<p class="muted">${t('Nothing known yet about this meeting or the people in it. After you meet, what is decided and promised will show up here next time.')}</p>`
      : `${pjSec}${sec(t('Who is coming'), b.people.length ? `<ul class="list">${b.people.map((p) => `<li><a href="#/person/${encodeURIComponent(p.key)}">${esc(p.name)}</a> <span class="muted">· ${p.meetings} ${p.meetings === 1 ? t('meeting') : t('meetings')}${p.last ? ` · ${t('last time')} <a href="#/note/${p.last.id}">${esc(p.last.title || t('Untitled meeting'))}</a>, ${day(p.last.at)}` : ''}</span></li>`).join('')}</ul>${b.unknown > 0 ? `<div class="xsmall muted">${b.unknown === 1 ? t('1 person is not known yet.') : t('{n} people are not known yet.', { n: b.unknown })}</div>` : ''}` : '')}
        ${sec(t('You owe them'), b.owe.length ? `<ul class="list">${b.owe.map(line).join('')}</ul>` : '')}
        ${sec(t('They owe you'), b.waiting.length ? `<ul class="list">${b.waiting.map(line).join('')}</ul>` : '')}
        ${sec(t('Decided so far'), b.decisions.length ? `<ul class="list">${b.decisions.map(line).join('')}</ul>` : '')}
        ${sec(t('Recent mail with them'), (b.mail?.length || b.liveMail?.length) ? `<ul class="list">${[...(b.mail || []).map((m) => `<li><a href="#/documents/${m.id}">${esc(m.title || t('(no subject)'))}</a> <span class="muted">· ${esc(m.person)} · ${day(m.at)}</span></li>`), ...(b.liveMail || []).map((m) => `<li><a href="${esc(safeUrl(m.uri))}" target="_blank" rel="noopener noreferrer">${esc(m.title || t('(no subject)'))}</a> <span class="muted">· ${esc(m.person)} · ${day(m.at)} · ${t('found live')}</span></li>`)].join('')}</ul>` : '')}
        ${sec(t('Related notes'), b.related.length ? `<ul class="list">${b.related.map((r) => `<li><a href="${r.kind === 'item' ? `#/documents/${r.id}` : `#/note/${r.id}${r.segmentId ? `?tab=transcript&seg=${r.segmentId}` : ''}`}">${esc(r.title || t('Untitled'))}</a> <span class="muted">· ${esc(r.text.replace(/\s+/g, ' ').slice(0, 110))}…</span></li>`).join('')}</ul>` : '')}`}${webSec}`;
    await modal({ title: `${t('Before')}: ${event.title || t('Meeting')}`, wide: true, body: `${(b.empty && !(b.web?.results || []).length) || !S.state?.llmConfigured ? '' : `<div class="row" style="margin-bottom:10px"><button class="btn sm" data-narrate>${icon('sparkles', 'sm')} ${t('Write it as a short note')}</button></div><div id="brief-ai" class="small" style="margin-bottom:12px"></div>`}${b.mail !== undefined && !(b.liveMail || []).length ? `<div class="row" style="margin-bottom:10px"><button class="btn sm" data-live>${icon('search', 'sm')} ${t('Look in my mail now')}</button><span class="xsmall muted" style="align-self:center">${t('Asks the services that allow live search, for the last 30 days with each person.')}</span></div>` : ''}${b.web || !wsAvail ? '' : `<div class="row" style="margin-bottom:10px"><button class="btn sm" data-web ${wsAvail.ok ? '' : 'disabled'}>${icon('search', 'sm')} ${t('Research on the internet')}</button><span class="xsmall muted" style="align-self:center">${esc(wsAvail.ok ? `${t('Asks {label} for the meeting’s title and each person’s name (the last month where the service allows).', { label: wsAvail.label })}${wsAvail.fallback ? ` ${t('If it does not answer, {fallback} is asked instead.', { fallback: t(wsAvail.fallback) })}` : ''}` : wsAvail.reason || '')}</span></div>`}<div class="small">${body}</div><div class="xsmall muted">${t('Built from your own meetings and notes, with no AI in between. Every line opens its source.')}</div>`, foot: `<button class="btn" data-close>${t('Close')}</button>`,
      onMount: (d, close) => { d.querySelector('[data-live]')?.addEventListener('click', () => { close(); void openBrief({ ...event, live: true }); });
        // searching takes a few seconds: the button says so while the dialog stays open, then the brief reopens with what came back
        const research = async (btn) => {
          const again = { ...event, web: true };
          const btns = [...d.querySelectorAll('[data-web], [data-web-retry]')].filter((x) => !x.disabled);
          btns.forEach((x) => { x.disabled = true; });
          const was = btn.innerHTML; btn.innerHTML = `<span class="spinner"></span> ${t('Searching the web…')}`;
          try { const next = await ask(again); close(); void openBrief(again, next); }
          catch (err) { btn.innerHTML = was; btns.forEach((x) => { x.disabled = false; }); fail(err); }
        };
        d.querySelectorAll('[data-web], [data-web-retry]').forEach((x) => x.addEventListener('click', () => research(x)));
        d.querySelector('[data-web-settings]')?.addEventListener('click', () => { close(); go(`#/settings/ai?find=${encodeURIComponent('Internet research')}`); });
        d.querySelector('[data-narrate]')?.addEventListener('click', async (e) => {
        const box = d.querySelector('#brief-ai'); e.currentTarget.disabled = true; box.textContent = t('Writing…');
        try {
          const r = await api('POST', '/api/brief', { title: event.title || '', start: event.start || null, attendees: event.attendees || [], narrate: true, web: event.web === true });
          const n = r.narrative;
          const cite = (ref) => (ref.kind === 'web'
            ? { href: safeUrl(ref.uri), ext: true }
            : { href: ref.kind === 'item' ? `#/documents/${ref.id}` : `#/note/${ref.id}${ref.segmentId ? `?tab=transcript&seg=${ref.segmentId}` : ''}`, ext: false });
          box.innerHTML = n ? `<div class="ai" style="padding-left:10px"><span class="ai-mark">✦</span> ${esc(n.text).replace(/\[(\d+)\]/g, (m, k) => { const f = n.facts.find((x) => x.n === Number(k)); const ref = f?.ref; if (!ref || ref.kind === 'local') return `<span class="cite" title="${esc(f?.text || '')}">${k}</span>`; const c = cite(ref); return `<a class="cite" href="${esc(c.href)}"${c.ext ? ' target="_blank" rel="noopener noreferrer"' : ''} title="${esc(f.text)}">${k}</a>`; })}</div><div class="xsmall muted">${t('Written by your AI from the facts below, each cited. Check the numbers against them.')}</div>` : `<span class="muted">${t('The AI could not write a note that cites its facts, so only the facts are shown.')}</span>`;
        } catch (err) { box.textContent = ''; fail(err); }
      }); } });
  } catch (e) { fail(e); }
}
