// The brief's web card (kept apart from brief.js so a test can load it): the searches before they go out, and what came back.
// h: { t, esc, safeUrl, icon, label, meeting, fallback? } — label names the service asked ("DuckDuckGo", …); meeting is the
// meeting's title, so the search about it reads "This meeting" rather than repeating the title; fallback names who is asked
// when the chosen service does not answer.
//
// webComposer(queries, h): one row per search — a tick, who it is about, the words as an editable field. Nothing is sent until
//   Search is pressed ([data-wq-on], [data-wq-q], [data-wq-del], [data-wq-add], [data-web-go], [data-web-cancel]).
// webSection(web, h): the answer, grouped by search, each group showing the exact words sent.
//   web: { provider, asked?, fallback?, queries?: [{ who, q }], results: [{ title, uri, snippet, who, q, via? }],
//          hidden?: [...same], errors: [{ who, q, error, fallback? }], error? }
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
  const { t, esc, icon, label, fallback } = h;
  const rows = queries.map((x, i) => `<div class="wq-row${x.on ? '' : ' off'}">`
    + `<input type="checkbox" data-wq-on="${i}" ${x.on ? 'checked' : ''} aria-label="${esc(t('Search for {who}', { who: whoLabel(x.who, h) }))}">`
    + `<div class="wq-main"><div class="wq-who">${esc(whoLabel(x.who, h))}</div>`
    + `<textarea class="wq-q" data-wq-q="${i}" rows="${Math.min(6, Math.max(1, Math.ceil(String(x.q).length / 36)))}" placeholder="${esc(t('Words to search for'))}" autocomplete="off" spellcheck="false" maxlength="200">${esc(x.q)}</textarea>`
    + `${x.why ? `<div class="xsmall muted">${esc(t(x.why))}</div>` : ''}</div>`
    + `${x.added ? `<button type="button" class="btn ghost icon sm" data-wq-del="${i}" aria-label="${esc(t('Remove this search'))}">${icon('x', 'sm')}</button>` : ''}</div>`).join('');
  const ticked = queries.filter((x) => x.on && String(x.q).trim()).length;
  const sentTo = `${t('Sent to {label} only when you press Search. Nothing is kept.', { label })}${fallback ? ` ${t('If it does not answer, {fallback} is asked instead.', { fallback: t(fallback) })}` : ''}`;
  return `<div class="web-compose">`
    + `<div class="xsmall muted">${esc(t('Quotes keep words together: "Pombal AI Talks" finds that name, not any AI talk.'))}</div>`
    + `<div class="wq-list">${rows || `<div class="small muted">${esc(t('Nothing to search for yet. Add a search.'))}</div>`}</div>`
    + `<div class="row wq-foot"><button type="button" class="btn ghost sm" data-wq-add ${queries.length >= MAX_SEARCHES * 2 ? 'disabled' : ''}>${icon('plus', 'sm')} ${t('Add a search')}</button>`
    + `<span class="grow xsmall muted">${esc(sentTo)}</span>`
    + `<button type="button" class="btn sm" data-web-cancel>${t('Cancel')}</button>`
    + `<button type="button" class="btn primary sm" data-web-go ${ticked ? '' : 'disabled'}>${icon('search', 'sm')} ${ticked > 1 ? t('Search ({n})', { n: ticked }) : t('Search')}</button></div>`
    + `</div>`;
}

export function webSection(web, h) {
  const { t, esc, safeUrl, icon, label, showHidden = false } = h;
  const results = web.results || [];
  const hidden = web.hidden || [];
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

  // one group per search, in the order they were sent, each with the exact words that went out
  const keyOf = (x) => `${x.who}\u0000${x.q ?? ''}`;
  const groups = new Map();
  for (const x of web.queries || []) groups.set(keyOf(x), { who: x.who, q: x.q, rows: [], hidden: [], failed: false });
  const groupOf = (x) => { const k = keyOf(x); if (!groups.has(k)) groups.set(k, { who: x.who, q: x.q, rows: [], hidden: [], failed: false }); return groups.get(k); };
  for (const r of results) groupOf(r).rows.push(r);
  for (const r of hidden) groupOf(r).hidden.push(r);
  for (const e of failed) groupOf(e).failed = true;

  const now = h.now ?? Date.now();
  const postLabel = (r) => {
    const when = r.published ? agePhrase(r.published, now, t) : '';
    if (r.theirs) return when ? t('Their post · {when}', { when }) : t('Their post');
    return when ? t('Post · {when}', { when }) : t('Post');
  };
  const whyOf = (r) => {
    if (r.confidence !== 'high' && r.confidence !== 'possible') return '';
    const level = r.confidence === 'high' ? t('Very likely the same person') : t('Possibly the same person');
    const bits = (r.signals || []).map((s) => t(s)).filter(Boolean);
    return `${level}${bits.length ? ` · ${bits.join(' · ')}` : ''}`;
  };
  // likely profiles first (very likely, then possibly); everything else stays in the order it was found
  const ordered = (rows) => {
    const likely = rows.filter((r) => r.confidence === 'high' || r.confidence === 'possible');
    likely.sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'high' ? -1 : 1));
    return [...likely, ...rows.filter((r) => r.confidence !== 'high' && r.confidence !== 'possible')];
  };
  const hit = (r, off = false) => {
    const why = whyOf(r);
    const kind = r.kind === 'post' ? `<div class="web-kind">${esc(postLabel(r))}</div>` : '';
    return `<a class="web-hit${off ? ' off' : ''}${why ? ' likely' : ''}" href="${esc(safeUrl(r.uri))}" target="_blank" rel="noopener noreferrer"${safeUrl(r.uri) === r.uri ? ` title="${esc(r.uri)}"` : ''}>`
      + `<div class="web-t">${esc(r.title || host(r.uri) || r.uri)}<span class="web-ext">${icon('external', 'sm')}</span></div>${kind}`
      + `<div class="web-s">${host(r.uri) ? `<span class="web-host">${esc(host(r.uri))}</span>` : ''}${r.snippet ? `${host(r.uri) ? ' · ' : ''}${esc(r.snippet)}` : ''}</div>`
      + `${why ? `<div class="web-why">${esc(why)}</div>` : ''}</a>`;
  };
  const group = (g) => {
    const head = `<div class="web-qhead"><span class="web-who">${esc(whoLabel(g.who, h))}</span>${g.q ? `<code class="web-qtext" title="${esc(t('The words that were searched'))}">${esc(g.q)}</code>` : ''}</div>`;
    const quoted = [...String(g.q || '').matchAll(/"([^"]+)"/g)].map((m) => `“${m[1]}”`).join(' ');
    const off = g.hidden.length ? `<button type="button" class="linkish xsmall muted web-hidden" data-web-hidden aria-expanded="${showHidden}">${esc(g.hidden.length === 1
      ? t('1 result that does not mention {words} was left out', { words: quoted })
      : t('{n} results that do not mention {words} were left out', { n: g.hidden.length, words: quoted }))} · ${showHidden ? t('Hide') : t('Show')}</button>` : '';
    const rows = ordered(g.rows);
    const likely = rows.some((r) => r.confidence === 'high' || r.confidence === 'possible');
    const body = rows.length ? `${likely ? `<div class="web-sub">${esc(t('Likely profiles'))}</div>` : ''}${rows.map((r) => hit(r)).join('')}`
      : g.failed ? `<div class="web-empty xsmall">${esc(t('Not searched: the service did not answer.'))}</div>`
        : `<div class="web-empty xsmall muted">${esc(t('Nothing about this on the public web.'))}</div>`;
    return `<div class="web-group">${head}<div class="web-hits">${body}${showHidden ? g.hidden.map((r) => hit(r, true)).join('') : ''}</div>${off}</div>`;
  };

  const problems = byReason.size ? banner(t('Some searches did not go through'), reasonLines(), [retry]) : '';
  const fallback = t(web.fallback || 'Wikipedia');
  const reasons = [...new Set(covered.map((e) => e.error))];
  const note = covered.length ? `<div class="banner small web-note" role="status">${icon('info')}<div class="grow"><div>${esc(t('{label} did not answer, so {fallback} was asked instead.', { label, fallback }))}</div>${reasons.map((r) => `<div class="xsmall muted">${esc(r)}</div>`).join('')}</div><div class="row">${retry}</div></div>` : '';
  // credit who actually answered: the chosen service, the fallback, or both
  const byMain = asked - errors.length > 0;
  const by = covered.length && byMain ? t('{label} and {fallback}', { label, fallback }) : covered.length ? fallback : label;
  const foot = `<div class="xsmall muted web-foot">${esc(results.length ? t('Searched with {label}. Links open in your browser; nothing is kept.', { label: by }) : t('Searched with {label}.', { label: by }))}</div>`;
  return `<div class="web-research">${note}${problems}${[...groups.values()].map(group).join('')}${foot}</div>`;
}
