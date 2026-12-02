// The brief's "From the internet" section (kept apart from brief.js so a test can load it).
// web: { provider, asked?, fallback?, results: [{ title, uri, snippet, who, via? }], errors: [{ who, error, fallback? }], error? }
// An error with fallback: true is a question the chosen service did not answer but the fallback (Wikipedia) did: it is
// said once as a note, never as "could not search".
// h: { t, esc, safeUrl, icon, label, meeting } — label names the service asked ("DuckDuckGo", …); meeting is the meeting's
// title, so the results about it read "About this meeting" rather than repeating the title.
// A question that never got an answer is not "nothing found": when none got through, the section says only why, with a way
// to try again or pick another service ([data-web-retry], [data-web-settings]; brief.js wires them).
const host = (uri) => { try { return new URL(uri).hostname.replace(/^www\./, ''); } catch { return ''; } };

export function webSection(web, { t, esc, safeUrl, icon, label, meeting = '' }) {
  const results = web.results || [];
  const errors = web.errors || [];
  const retry = `<button class="btn sm" data-web-retry>${icon('refresh', 'sm')} ${t('Try again')}</button>`;
  const settings = `<button class="btn sm ghost" data-web-settings>${icon('settings', 'sm')} ${t('Search settings')}</button>`;
  const banner = (title, lines, buttons) => `<div class="banner warn web-problem" role="status">${icon('alert')}<div class="grow"><div><b>${esc(title)}</b></div>${lines.map((l) => `<div class="xsmall">${l}</div>`).join('')}</div><div class="row">${buttons.join('')}</div></div>`;
  if (web.error) return banner(t('Could not search the web'), [esc(web.error)], [settings]);

  const failed = errors.filter((e) => !e.fallback);
  const covered = errors.filter((e) => e.fallback);
  const asked = web.asked ?? errors.length;   // an answer without "asked" came from before it existed: count only what failed
  const answered = Math.max(0, asked - failed.length);
  // the same reason for several questions (DuckDuckGo holding back every one of them) is said once
  const byReason = new Map();
  for (const e of failed) byReason.set(e.error, [...(byReason.get(e.error) || []), e.who]);
  const whoText = (who) => (who === meeting ? t('this meeting') : who);
  if (!results.length && !answered) {
    const lines = byReason.size === 1 ? [esc(failed[0].error)] : [...byReason].map(([error, who]) => `${esc(who.map(whoText).join(', '))}: ${esc(error)}`);
    return banner(t('Could not search the web'), lines, [retry, settings]);
  }

  // the results, under who they are about, in the order they were asked (the meeting first, then each person)
  const groups = new Map();
  for (const r of results) groups.set(r.who, [...(groups.get(r.who) || []), r]);
  const hit = (r) => `<a class="li web-hit" href="${esc(safeUrl(r.uri))}" target="_blank" rel="noopener noreferrer"${safeUrl(r.uri) === r.uri ? ` title="${esc(r.uri)}"` : ''}>`
    + `<span class="web-ic">${icon('globe', 'sm')}</span><div class="main-t"><div class="t">${esc(r.title || host(r.uri) || r.uri)}</div>`
    + `<div class="s">${host(r.uri) ? `<span class="web-host">${esc(host(r.uri))}</span>` : ''}${r.snippet ? `${host(r.uri) ? ' · ' : ''}${esc(r.snippet)}` : ''}</div></div>`
    + `<span class="side">${icon('external', 'sm')}</span></a>`;
  const found = [...groups].map(([who, rs]) => `<div class="web-group"><div class="xsmall muted web-who">${esc(who === meeting ? t('About this meeting') : t('About {who}', { who }))}</div><div class="list">${rs.map(hit).join('')}</div></div>`).join('');
  const nothing = `<div class="small muted">${t('Nothing turned up on the public web.')}</div>`;
  const problems = byReason.size ? banner(t('Some searches did not go through'), [...byReason].map(([error, who]) => `${esc(who.map(whoText).join(', '))}: ${esc(error)}`), [retry]) : '';
  const fallback = t(web.fallback || 'Wikipedia');
  const reasons = [...new Set(covered.map((e) => e.error))];
  const note = covered.length ? `<div class="banner small web-note" role="status">${icon('info')}<div class="grow"><div>${esc(t('{label} did not answer, so {fallback} was asked instead.', { label, fallback }))}</div>${reasons.map((r) => `<div class="xsmall muted">${esc(r)}</div>`).join('')}</div><div class="row">${retry}</div></div>` : '';
  // credit who actually answered: the chosen service, the fallback, or both
  const byMain = asked - errors.length > 0;
  const by = covered.length && byMain ? t('{label} and {fallback}', { label, fallback }) : covered.length ? fallback : label;
  const foot = `<div class="xsmall muted">${esc(results.length ? t('Searched with {label}. Links open in your browser; nothing is kept.', { label: by }) : t('Searched with {label}.', { label: by }))}</div>`;
  return `<div class="web-research">${results.length ? found : nothing}${note}${problems}${foot}</div>`;
}
