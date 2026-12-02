// The web panel's renderer, shared by the brief, a meeting note and a person's page (kept apart from the views so a test can load it):
// the searches before they go out, and what came back.
// h: { t, esc, safeUrl, icon, label, meeting, fallback? } — label names the service asked ("DuckDuckGo", …); meeting is the
// meeting's title, so the search about it reads "This meeting" rather than repeating the title; fallback names who is asked
// when the chosen service does not answer.
//
// webComposer(queries, h): one row per search — a tick, who it is about, the words as an editable field. Nothing is sent until
//   Search is pressed ([data-wq-on], [data-wq-q], [data-wq-del], [data-wq-add], [data-web-go], [data-web-cancel]).
// webSection(web, h): the answer, grouped by search, each group showing the exact words sent.
//   web: { provider, asked?, fallback?, queries?: [{ who, q }], results: [{ title, uri, snippet, who, q, via?, kind?, confidence?,
//          signals?, account?, theirs?, published? }], hidden?: [...same], errors: [{ who, q, error, fallback? }], error? }
//   An error with fallback: true is a search the chosen service did not answer but the fallback (Wikipedia) did: it is said once as a
//   note, never as "could not search". A search that never got an answer is not "nothing found": when none got through, the card says
//   only why, with a way to try again or change the searches ([data-web-retry], [data-web-edit], [data-web-settings]).
//   Results that do not mention the quoted words of their search are hidden behind a count ([data-web-hidden]; h.showHidden).
const host = (uri) => { try { return new URL(uri).hostname.replace(/^www\./, ''); } catch { return ''; } };

// How long ago a post was, from a date the provider sent. Coarse on purpose: the brief says "3 days ago", not a timestamp.
const agePhrase = (iso, now, t) => {
  const then = Date.parse(iso || '');
  if (!Number.isFinite(then)) return '';
  const sec = (now - then) / 1000;
  if (!Number.isFinite(sec) || sec < 0) return '';
  if (sec < 3600) return t('Just now');
  const hours = Math.round(sec / 3600);
  if (hours < 36) return hours === 1 ? t('1 hour ago') : t('{n} hours ago', { n: hours });
  const days = Math.floor(sec / 86400);
  if (days < 45) return days === 1 ? t('1 day ago') : t('{n} days ago', { n: days });
  const months = Math.floor(days / 30);
  if (months < 18) return months === 1 ? t('1 month ago') : t('{n} months ago', { n: months });
  const years = Math.floor(days / 365);
  return years <= 1 ? t('1 year ago') : t('{n} years ago', { n: years });
};

export const MAX_SEARCHES = 5;

const whoLabel = (who, { t, meeting }) => (!who ? t('Your search') : who === meeting ? t('This meeting') : who);

export function webComposer(queries, h) {
  const { t, esc, safeUrl, icon, label, fallback, eventPage = '' } = h;
  const rows = queries.map((x, i) => `<div class="wq-row${x.on ? '' : ' off'}">`
    + `<input type="checkbox" data-wq-on="${i}" ${x.on ? 'checked' : ''} aria-label="${esc(t('Search for {who}', { who: whoLabel(x.who, h) }))}">`
    + `<div class="wq-main"><div class="wq-who">${esc(whoLabel(x.who, h))}</div>`
    + `<textarea class="wq-q" data-wq-q="${i}" rows="${Math.min(6, Math.max(1, Math.ceil(String(x.q).length / 36)))}" placeholder="${esc(t('Words to search for'))}" autocomplete="off" spellcheck="false" maxlength="200">${esc(x.q)}</textarea>`
    + `${x.why ? `<div class="xsmall muted">${esc(t(x.why))}</div>` : ''}</div>`
    + `${x.added ? `<button type="button" class="btn ghost icon sm" data-wq-del="${i}" aria-label="${esc(t('Remove this search'))}">${icon('x', 'sm')}</button>` : ''}</div>`).join('');
  const ticked = queries.filter((x) => x.on && String(x.q).trim()).length;
  const sentTo = `${t('Sent to {label} only when you press Search. Nothing is kept.', { label })}${fallback ? ` ${t('If it does not answer, {fallback} is asked instead.', { fallback: t(fallback) })}` : ''}`;
  const page = eventPage && /^https?:\/\//i.test(eventPage) && typeof safeUrl === 'function'
    ? `<div class="xsmall muted web-eventpage">${esc(t('Event page on Meetup — opened only when you press Search.'))} <a href="${esc(safeUrl(eventPage))}" target="_blank" rel="noopener noreferrer">${esc(host(eventPage) || eventPage)}</a></div>`
    : '';
  return `<div class="web-compose">`
    + `<div class="xsmall muted">${esc(t('Quotes keep words together: "Pombal AI Talks" finds that name, not any AI talk.'))}</div>`
    + page
    + `<div class="wq-list">${rows || `<div class="small muted">${esc(t('Nothing to search for yet. Add a search.'))}</div>`}</div>`
    + `<div class="row wq-foot"><button type="button" class="btn ghost sm" data-wq-add ${queries.length >= MAX_SEARCHES * 2 ? 'disabled' : ''}>${icon('plus', 'sm')} ${t('Add a search')}</button>`
    + `<span class="grow xsmall muted">${esc(sentTo)}</span>`
    + `<button type="button" class="btn sm" data-web-cancel>${t('Cancel')}</button>`
    + `<button type="button" class="btn primary sm" data-web-go ${ticked ? '' : 'disabled'}>${icon('search', 'sm')} ${ticked > 1 ? t('Search ({n})', { n: ticked }) : t('Search')}</button></div>`
    + `</div>`;
}

// ---- platforms: told from the address, drawn as a small mark (no logos shipped) ----
const PLATFORMS = {
  'linkedin.com': { label: 'LinkedIn', mark: 'in' }, 'github.com': { label: 'GitHub', mark: 'GH' },
  'x.com': { label: 'X', mark: 'X' }, 'twitter.com': { label: 'X', mark: 'X' }, 'bsky.app': { label: 'Bluesky', mark: 'Bs' },
};
const platformOf = (uri) => PLATFORMS[host(uri)] || null;
// A kept account ("linkedin:ana-silva") back to the page it is. Nothing for an account that is not a web profile (Slack, Discord, …).
const PROFILE_URL = { linkedin: (h) => `https://www.linkedin.com/in/${h}`, github: (h) => `https://github.com/${h}`, x: (h) => `https://x.com/${h}`, bsky: (h) => `https://bsky.app/profile/${h}` };
const PROFILE_LABEL = { linkedin: 'LinkedIn', github: 'GitHub', x: 'X', bsky: 'Bluesky' };
const PROFILE_MARK = { linkedin: 'in', github: 'GH', x: 'X', bsky: 'Bs' };
export const profileOfAccount = (account) => {
  const i = String(account).indexOf(':');
  const platform = String(account).slice(0, i), handle = String(account).slice(i + 1);
  if (i < 1 || !PROFILE_URL[platform] || !handle) return null;
  return { platform, label: PROFILE_LABEL[platform], mark: PROFILE_MARK[platform], handle, uri: PROFILE_URL[platform](encodeURIComponent(handle)) };
};

const isLikely = (r) => r.kind !== 'post' && (r.confidence === 'high' || r.confidence === 'possible');
const PREVIEW = 3;   // pages and posts shown before "Show N more"

// Group an answer by who it is about, in the order the searches went out; each subject split into profiles, posts and pages.
export function subjectsOf(web, safeUrl = (u) => u) {
  const failed = (web.errors || []).filter((e) => !e.fallback);
  const by = new Map();
  const get = (x) => {
    const key = x.who ?? '';
    if (!by.has(key)) by.set(key, { who: key, queries: [], rows: [], hidden: [], failed: false });
    const s = by.get(key);
    if (x.q && !s.queries.includes(x.q)) s.queries.push(x.q);
    return s;
  };
  for (const x of web.queries || []) get(x);
  for (const r of web.results || []) get(r).rows.push(r);
  for (const r of web.hidden || []) get(r).hidden.push(r);
  for (const e of failed) get(e).failed = true;
  return [...by.values()].map((s) => {
    const likely = s.rows.filter((r) => isLikely(r) && safeUrl(r.uri) === r.uri);
    likely.sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'high' ? -1 : 1));
    const rest = s.rows.filter((r) => !likely.includes(r));
    return { ...s, profiles: likely, posts: rest.filter((r) => r.kind === 'post'), pages: rest.filter((r) => r.kind !== 'post') };
  });
}

export function webResults(web, h) {
  const { t, esc, safeUrl, icon, label, showHidden = false, howOpen = false, expanded = new Set(), eventPage = '' } = h;
  const canSave = h.canSave || (() => false);
  const savedFor = h.savedFor || (() => new Set());
  const results = web.results || [];
  const errors = web.errors || [];
  const retry = `<button type="button" class="btn sm" data-web-retry>${icon('refresh', 'sm')} ${t('Try again')}</button>`;
  const edit = `<button type="button" class="btn sm ghost" data-web-edit>${icon('edit', 'sm')} ${t('Edit searches')}</button>`;
  const settings = `<button type="button" class="btn sm ghost" data-web-settings>${icon('settings', 'sm')} ${t('Search settings')}</button>`;
  const banner = (title, lines, buttons) => `<div class="banner warn web-problem" role="status">${icon('alert')}<div class="grow"><div><b>${esc(title)}</b></div>${lines.map((l) => `<div class="xsmall">${l}</div>`).join('')}</div><div class="row">${buttons.join('')}</div></div>`;
  if (web.error) return banner(t('Could not search the web'), [esc(web.error)], [settings]);

  const failed = errors.filter((e) => !e.fallback);
  const covered = errors.filter((e) => e.fallback);
  const asked = web.asked ?? errors.length;   // an answer without "asked" came from before it existed: count only what failed
  const answered = Math.max(0, asked - failed.length);
  // the same reason for several searches (DuckDuckGo holding back every one of them) is said once
  const byReason = new Map();
  for (const e of failed) byReason.set(e.error, [...(byReason.get(e.error) || []), whoLabel(e.who, h)]);
  const reasonLines = () => (byReason.size === 1 && failed.length === asked ? [esc(failed[0].error)] : [...byReason].map(([error, who]) => `${esc(who.join(', '))}: ${esc(error)}`));
  if (!results.length && !answered) return banner(t('Could not search the web'), reasonLines(), [retry, edit, settings]);

  const subjects = subjectsOf(web, safeUrl);
  // Prefer a person who has likely profiles: after Meetup hosts are searched, the meeting tab still has pages, and
  // opening it first hid the chips that were the point of looking people up.
  const firstProfiles = subjects.findIndex((s) => s.profiles.length);
  const first = subjects.findIndex((s) => s.rows.length);
  const auto = firstProfiles >= 0 ? firstProfiles : Math.max(0, first);
  const selected = Number.isInteger(h.selected) && h.selected >= 0 && h.selected < subjects.length ? h.selected : auto;
  const now = h.now ?? Date.now();

  const link = (r) => `href="${esc(safeUrl(r.uri))}" target="_blank" rel="noopener noreferrer"${safeUrl(r.uri) === r.uri ? ` title="${esc(r.uri)}"` : ''}`;
  const ext = `<span class="web-ext">${icon('external', 'sm')}</span>`;
  const postLabel = (r) => {
    const when = r.published ? agePhrase(r.published, now, t) : '';
    if (r.theirs) return when ? t('Their post · {when}', { when }) : t('Their post');
    return when ? t('Post · {when}', { when }) : t('Post');
  };
  const hit = (r, off = false) => `<a class="web-hit${off ? ' off' : ''}" ${link(r)}>`
    + `<div class="web-t">${esc(r.title || host(r.uri) || r.uri)}${ext}</div>${r.kind === 'post' ? `<div class="web-kind">${esc(postLabel(r))}</div>` : ''}`
    + `<div class="web-s">${host(r.uri) ? `<span class="web-host">${esc(host(r.uri))}</span>` : ''}${r.snippet ? `${host(r.uri) ? ' · ' : ''}${esc(r.snippet)}` : ''}</div></a>`;

  const chip = (r, s) => {
    const pl = platformOf(r.uri);
    const handle = r.account ? r.account.slice(r.account.indexOf(':') + 1) : host(r.uri);
    const high = r.confidence === 'high';
    const why = [t(high ? 'Very likely the same person' : 'Possibly the same person'), ...(r.signals || []).map((x) => t(x)).filter(Boolean)].join(' · ');
    const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    const theirs = r.keptBy && sameName(r.keptBy, s.who);
    const kept = r.account && (theirs || savedFor(s.who).has(r.account));
    const other = r.account && r.keptBy && !theirs && !kept;
    const act = !r.account || !canSave(s.who) ? ''
      : other ? `<span class="xsmall muted web-other">${esc(t('Already {name}\'s', { name: r.keptBy }))}</span>`
      : kept ? `<span class="web-saved">${icon('check', 'sm')} ${esc(t('Saved'))}</span><button type="button" class="linkish xsmall" data-web-unsave="${esc(r.account)}" data-web-who="${esc(s.who)}">${esc(t('Undo'))}</button>`
        : `<button type="button" class="btn xs" data-web-save="${esc(r.uri)}" data-web-who="${esc(s.who)}" title="${esc(t('Keep this profile on their page. Nothing is sent.'))}">${icon('check', 'sm')} ${esc(t('This is them'))}</button>`;
    return `<div class="web-chip ${high ? 'high' : 'possible'}${kept ? ' kept' : ''}">`
      + `<a class="web-chip-main" ${link(r).replace(/ title="[^"]*"/, '')} title="${esc(why)}">`
      + `<span class="web-plat">${pl ? esc(pl.mark) : icon('globe', 'sm')}</span><span class="web-handle">${esc(handle)}</span>`
      + `<span class="web-level"><i class="web-dot"></i>${esc(t(high ? 'Very likely' : 'Possibly'))}</span>${ext}</a>${act}</div>`;
  };

  const section = (title, key, rows, render) => {
    if (!rows.length) return '';
    const open = expanded.has(key);
    const shown = open ? rows : rows.slice(0, PREVIEW);
    const more = rows.length > PREVIEW ? `<button type="button" class="linkish xsmall web-more" data-web-more="${esc(key)}" aria-expanded="${open}">${esc(open ? t('Show fewer') : t('Show {n} more', { n: rows.length - PREVIEW }))}</button>` : '';
    return `<div class="web-sec"><div class="web-sub">${esc(title)}</div><div class="web-hits">${shown.map(render).join('')}</div>${more}</div>`;
  };

  const how = (s) => {
    const quoted = [...new Set(s.queries.flatMap((q) => [...String(q).matchAll(/"([^"]+)"/g)].map((m) => `“${m[1]}”`)))].join(' ');
    const off = s.hidden.length ? `<button type="button" class="linkish xsmall muted web-hidden" data-web-hidden aria-expanded="${showHidden}">${esc(s.hidden.length === 1
      ? t('1 result that does not mention {words} was left out', { words: quoted })
      : t('{n} results that do not mention {words} were left out', { n: s.hidden.length, words: quoted }))} · ${showHidden ? t('Hide') : t('Show')}</button>` : '';
    if (!s.queries.length && !off) return '';
    return `<details class="web-how"${showHidden || howOpen ? ' open' : ''}><summary>${esc(t('How this was searched'))}</summary><div class="web-how-body">`
      + `${s.queries.map((q) => `<code class="web-qtext" title="${esc(t('The words that were searched'))}">${esc(q)}</code>`).join('')}${off}`
      + `${showHidden ? `<div class="web-hits">${s.hidden.map((r) => hit(r, true)).join('')}</div>` : ''}</div></details>`;
  };

  const panel = (s, i) => {
    const event = eventPage && s.who === h.meeting && /^https?:\/\//i.test(eventPage)
      ? `<a class="web-event" href="${esc(safeUrl(eventPage))}" target="_blank" rel="noopener noreferrer">${icon('calendar', 'sm')}<span><b>${esc(t('Event page'))}</b> <span class="web-host">${esc(host(eventPage))}</span></span>${ext}</a>` : '';
    const body = s.rows.length
      ? `${event}${s.profiles.length ? `<div class="web-sec"><div class="web-sub">${esc(t('Profiles'))}</div><div class="web-chips">${s.profiles.map((r) => chip(r, s)).join('')}</div></div>` : ''}`
        + `${section(t('Posts'), `${i}:posts`, s.posts, (r) => hit(r))}${section(t('Pages'), `${i}:pages`, s.pages, (r) => hit(r))}`
      : `${event}${s.failed ? `<div class="web-empty xsmall">${esc(t('Not searched: the service did not answer.'))}</div>` : `<div class="web-empty xsmall muted">${esc(t('Nothing about this on the public web.'))}</div>`}`;
    return `<div class="web-subject" role="tabpanel" id="web-panel-${i}" aria-labelledby="web-tab-${i}"${i === selected ? '' : ' hidden'}>${body}${how(s)}</div>`;
  };
  const tabs = subjects.length > 1
    ? `<div class="web-tabs" role="tablist" aria-label="${esc(t('Who the results are about'))}">${subjects.map((s, i) => `<button type="button" class="web-tab${s.rows.length ? '' : ' empty'}${s.profiles.length ? ' has-profiles' : ''}" role="tab" id="web-tab-${i}" aria-selected="${i === selected}" aria-controls="web-panel-${i}" tabindex="${i === selected ? 0 : -1}" data-web-tab="${i}">${esc(whoLabel(s.who, h))}<span class="web-count">${s.rows.length}</span>${s.profiles.length ? `<i class="web-prof" title="${esc(t('Likely profiles'))}"></i>` : ''}${s.failed && !s.rows.length ? `<i class="web-warn" title="${esc(t('Not searched: the service did not answer.'))}"></i>` : ''}</button>`).join('')}</div>` : '';

  const problems = byReason.size ? banner(t('Some searches did not go through'), reasonLines(), [retry]) : '';
  const fallback = t(web.fallback || 'Wikipedia');
  const reasons = [...new Set(covered.map((e) => e.error))];
  const note = covered.length ? `<div class="banner small web-note" role="status">${icon('info')}<div class="grow"><div>${esc(t('{label} did not answer, so {fallback} was asked instead.', { label, fallback }))}</div>${reasons.map((r) => `<div class="xsmall muted">${esc(r)}</div>`).join('')}</div><div class="row">${retry}</div></div>` : '';
  // credit who actually answered: the chosen service, the fallback, or both
  const byMain = asked - errors.length > 0;
  const by = covered.length && byMain ? t('{label} and {fallback}', { label, fallback }) : covered.length ? fallback : label;
  const foot = `<div class="xsmall muted web-foot">${esc(results.length ? t('Searched with {label}. Links open in your browser; nothing is kept.', { label: by }) : t('Searched with {label}.', { label: by }))}</div>`;
  return `<div class="web-research">${note}${problems}${tabs}${subjects.map(panel).join('')}${foot}</div>`;
}
