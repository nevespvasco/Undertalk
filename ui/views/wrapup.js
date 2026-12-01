// Wrap up the day: what got done, what you promised, what is still open (and may move to tomorrow), decisions, meetings with no summary.
// Facts only (src/brain/day.js WRAP). "Move to tomorrow" only sets a reminder; it never changes the promise or its source.
import { api, t, esc, icon, toast } from '../lib.js';

const TITLES = { done: 'Done today', promised: 'You promised today', open: 'Still open from today', decisions: 'Decided today', noSummary: 'Meetings with no summary yet' };
const href = (l) => (l.source?.uri && l.source.uri.startsWith('#/') ? ` href="${esc(l.source.uri)}"` : '');
function line(id, l) {
  const who = l.to ? ` <span class="muted">· ${esc(l.to)}</span>` : '';
  const text = href(l) ? `<a${href(l)}>${esc(l.text || t('Untitled meeting'))}</a>` : `<span>${esc(l.text)}</span>`;
  const move = id === 'open' && l.move ? ` <button class="btn xs" data-move="${esc(JSON.stringify(l.move))}">${icon('clock', 'sm')} ${t('Move to tomorrow')}</button>` : '';
  const enhance = id === 'noSummary' ? ` <a class="btn xs ghost" href="#/note/${esc(l.ref.id)}">${icon('sparkles', 'sm')} ${t('Open to enhance')}</a>` : '';
  return `<li>${text}${who}${move}${enhance}</li>`;
}

export async function render(main, { alive = () => true }) {
  const w = await api('GET', '/api/day/wrap');
  if (!alive()) return;
  main.innerHTML = `<div class="page narrow"><div class="page-head"><div><h1>${t('Wrap up the day')}</h1><div class="sub">${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</div></div></div>
    ${w.empty ? `<div class="card dashed small muted">${t('Nothing to wrap up today.')}</div>` : `<div class="stack loose">${w.sections.map((s) => `<section class="panel"><div class="panel-head"><h3>${t(TITLES[s.id] || s.id)}</h3></div><ul class="day-list">${s.lines.map((l) => line(s.id, l)).join('')}</ul></section>`).join('')}</div>`}
    <p class="xsmall muted">${t('Moving something to tomorrow only sets a reminder for tomorrow morning. Nothing else is changed.')}</p></div>`;
  main.onclick = async (e) => {
    const b = e.target.closest('[data-move]');
    if (!b) return;
    b.disabled = true;
    try { await api('POST', '/api/day/wrap/move', JSON.parse(b.dataset.move)); b.closest('li').classList.add('muted'); b.remove(); toast(t('Reminder set for tomorrow morning')); } catch (err) { b.disabled = false; toast(err.message, { error: true }); }
  };
}
