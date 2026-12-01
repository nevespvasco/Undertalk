'use strict';
// What is waiting on the user in GitHub: review requests, issues and pull requests assigned to them, their own pull requests that are
// blocked (changes requested, failing checks, a merge conflict) and, when asked, mentions. Read with the Search API (`@me` is whoever the
// token belongs to): one call per category, no GraphQL, so a fine-grained token that can read the repositories is enough. Only the pull
// requests the user opened are looked at one by one (at most MAX_MINE) to see why they are blocked.
// Stored on the issue's own item as meta.onMe = ['review' | 'assigned' | 'mine-blocked' | 'mentioned'] (+ meta.blockedBy). An item that is
// not found any more (review given, unassigned, merged, closed) is cleared at the next run. The grant is respected: at a level below
// "all" only the repositories the source lists are looked at; at "metadata" there is no text; the "never read" list is applied first.
const { request } = require('./http');

const MAX_MINE = 30;
const DAY = 86_400_000;

const repoOf = (it) => /\/repos\/([^/]+\/[^/]+)$/.exec(it.repository_url || '')?.[1] || '';

async function search(q, ctx) {
  const url = `${ctx.base}/search/issues?q=${encodeURIComponent(`${q} archived:false`)}&sort=updated&order=desc&per_page=50`;
  return (await request(url, { service: 'GitHub', headers: ctx.h, fetchImpl: ctx.fetchImpl, sleep: ctx.sleep })).json?.items || [];
}

// Why a pull request of the user's is blocked: [] when it is not.
async function blockedBy(repo, number, ctx) {
  const get = async (path) => (await request(`${ctx.base}/repos/${repo}/${path}`, { service: 'GitHub', headers: ctx.h, fetchImpl: ctx.fetchImpl, sleep: ctx.sleep })).json;
  const why = [];
  const pr = await get(`pulls/${number}`);
  if (pr.draft) return why;
  if (pr.mergeable_state === 'dirty') why.push('conflicts');
  const latest = new Map();
  for (const r of (await get(`pulls/${number}/reviews?per_page=100`)) || []) if (r.user?.login && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) latest.set(r.user.login, r.state);
  if ([...latest.values()].includes('CHANGES_REQUESTED')) why.push('changes-requested');
  const sha = pr.head?.sha;
  if (sha) {
    const runs = (await get(`commits/${sha}/check-runs?per_page=100`))?.check_runs || [];
    if (runs.some((c) => ['failure', 'timed_out', 'cancelled', 'action_required'].includes(c.conclusion))) why.push('failing-checks');
  }
  return why;
}

// -> { found, cleared }. Throws a message that says what is missing when the token may not search.
async function syncOnMe({ source, items, base, h, fetchImpl, sleep, issueItem, issueAllowed, level, never, now = () => Date.now() }) {
  const ctx = { base, h, fetchImpl, sleep };
  const metadataOnly = level === 'metadata';
  const listed = new Set(source.config.repos || []);
  const inScope = (repo) => level === 'all' || listed.has(repo);
  const days = Math.max(0, Math.min(30, Number(source.config.mentionDays) || 0));
  const found = new Map();                                              // externalId -> { repo, it, onMe: Set, blockedBy }
  const note = (it, why, extra = {}) => {
    const repo = repoOf(it);
    if (!repo || !inScope(repo) || !issueAllowed(it, { never })) return;
    const key = `${repo}#${it.number}`;
    const cur = found.get(key) || { repo, it, onMe: new Set(), blockedBy: [] };
    cur.onMe.add(why);
    if (extra.blockedBy) cur.blockedBy = extra.blockedBy;
    found.set(key, cur);
  };
  try {
    for (const it of await search('is:open is:pr review-requested:@me', ctx)) note(it, 'review');
    for (const it of await search('is:open assignee:@me', ctx)) note(it, 'assigned');
    let mine = 0;
    for (const it of await search('is:open is:pr author:@me', ctx)) {
      const repo = repoOf(it);
      if (!repo || !inScope(repo) || mine++ >= MAX_MINE) continue;
      let why = [];
      try { why = await blockedBy(repo, it.number, ctx); } catch (e) { if (e.code === 'unauthorized' || e.code === 'rate-limited') throw e; }
      if (why.length) note(it, 'mine-blocked', { blockedBy: why });
    }
    if (days) for (const it of await search(`mentions:@me updated:>=${new Date(now() - days * DAY).toISOString().slice(0, 10)}`, ctx)) note(it, 'mentioned');
  } catch (e) {
    if (e.code === 'unauthorized') throw Object.assign(new Error('GitHub: the token cannot search what is waiting on you. Give it read access to issues and pull requests (and Checks, to see failing ones).'), { code: e.code, status: e.status });
    throw e;
  }
  let created = 0;
  for (const [key, f] of found) {
    const onMe = [...f.onMe];
    const meta = { onMe, ...(f.blockedBy.length ? { blockedBy: f.blockedBy } : {}) };
    const cur = items.byExternal(source.id, key);
    if (cur && !cur.deletedAt) { items.setMeta(cur.id, { ...cur.meta, ...meta, ...(f.blockedBy.length ? {} : { blockedBy: undefined }) }); continue; }   // the regular read keeps its text and comments
    const item = issueItem(f.repo, f.it, [], { metadataOnly });
    items.upsert(source.id, { ...item, meta: { ...item.meta, ...meta } });
    created++;
  }
  let cleared = 0;
  for (const row of items.onMeItems(source.id)) {
    if (found.has(row.externalId)) continue;
    const { onMe, blockedBy: _b, ...rest } = row.meta;
    items.setMeta(row.id, rest);
    cleared++;
  }
  return { found: found.size, created, cleared };
}

module.exports = { syncOnMe };
