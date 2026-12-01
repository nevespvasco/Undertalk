'use strict';
// GitHub: what is waiting on me (review requests, assigned, my blocked pull requests, mentions) and when it stops being so.
// Against SIMULATED servers that follow the services' documented APIs: they prove the logic, not that the real services answer the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({ id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return {}; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null });

async function fakeWorld() {
  const w = { routes: [], log: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    w.log.push(`${req.method} ${url.pathname}`);
    for (const [re, fn] of w.routes) {
      const m = re.exec(url.pathname);
      if (m) { const [status, body] = fn(url, req, m); res.writeHead(status, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(body)); }
    }
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message: 'no such route' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  w.url = `http://127.0.0.1:${server.address().port}`;
  w.on = (re, fn) => w.routes.unshift([re, fn]);
  w.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  return w;
}
async function boot(t, w) {
  const dataDir = tmpDir('wb-pacct-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test', connectorOptions: { bases: { github: w.url, slack: `${w.url}/api` }, sleep: async () => {} } });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  return app;
}

const run = (app, src, extra = {}) => app.sources.services.github.sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items, ...extra });
const issue = (w, n, extra = {}) => ({ number: n, title: `Thing ${n}`, body: `Body of ${n}`, state: 'open', user: { login: 'ana' }, labels: [], assignees: [], comments: 0, comments_url: `${w.url}/repos/o/r/issues/${n}/comments`, html_url: `https://github.com/o/r/issues/${n}`, repository_url: `${w.url}/repos/o/r`, created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-05T10:00:00Z', ...extra });

function world(w, st) {
  w.on(/^\/repos\/[^/]+\/[^/]+\/issues$/, () => [200, []]);
  w.on(/^\/user$/, () => [200, { login: 'me' }]);
  w.on(/^\/search\/issues$/, (u) => {
    const q = u.searchParams.get('q');
    w.queries.push(q);
    const pick = (k) => st[k] || [];
    if (q.includes('review-requested:@me')) return [200, { items: pick('review') }];
    if (q.includes('assignee:@me')) return [200, { items: pick('assigned') }];
    if (q.includes('author:@me')) return [200, { items: pick('mine') }];
    if (q.includes('mentions:@me')) return [200, { items: pick('mentioned') }];
    return [200, { items: [] }];
  });
  w.on(/^\/repos\/o\/r\/pulls\/(\d+)$/, (u, req, m) => [200, st.pulls?.[m[1]] || { mergeable_state: 'clean', head: { sha: `s${m[1]}` } }]);
  w.on(/^\/repos\/o\/r\/pulls\/(\d+)\/reviews$/, (u, req, m) => [200, st.reviews?.[m[1]] || []]);
  w.on(/^\/repos\/o\/r\/commits\/s(\d+)\/check-runs$/, (u, req, m) => [200, { check_runs: st.checks?.[m[1]] || [] }]);
}
const pr = (w, n, extra = {}) => issue(w, n, { pull_request: {}, ...extra });
async function setup(t, config = {}, grant = {}) {
  const w = await fakeWorld(); w.queries = []; t.after(() => w.close());
  const app = await boot(t, w);
  app.settings.update({ github: { token: 'ghp_test' } });
  const src = app.sources.addRemote({ kind: 'github', name: 'gh', config: { repos: 'o/r', ...config }, grant });
  return { w, app, src };
}
const onMe = (app, src, id) => app.items.byExternal(src.id, id)?.meta;

test('GitHub on me: review requests, assigned, my blocked pull requests and mentions get an onMe flag', async (t) => {
  const { w, app, src } = await setup(t, { mentionDays: 7 });
  world(w, {
    review: [pr(w, 1)], assigned: [issue(w, 2)], mine: [pr(w, 3), pr(w, 4), pr(w, 5), pr(w, 6)], mentioned: [issue(w, 7)],
    pulls: { 4: { mergeable_state: 'dirty', head: { sha: 's4' } }, 6: { draft: true, mergeable_state: 'dirty', head: { sha: 's6' } } },
    reviews: { 5: [{ user: { login: 'rui' }, state: 'CHANGES_REQUESTED' }] },
    checks: { 3: [{ conclusion: 'failure' }] },
  });
  const r = await run(app, src);
  assert.equal(r.onMe, 6);
  assert.deepEqual(onMe(app, src, 'o/r#1').onMe, ['review']);
  assert.deepEqual(onMe(app, src, 'o/r#2').onMe, ['assigned']);
  assert.deepEqual([onMe(app, src, 'o/r#3').onMe, onMe(app, src, 'o/r#3').blockedBy], [['mine-blocked'], ['failing-checks']]);
  assert.deepEqual(onMe(app, src, 'o/r#4').blockedBy, ['conflicts']);
  assert.deepEqual(onMe(app, src, 'o/r#5').blockedBy, ['changes-requested']);
  assert.equal(app.items.byExternal(src.id, 'o/r#6'), null, 'a draft is not blocked');
  assert.deepEqual(onMe(app, src, 'o/r#7').onMe, ['mentioned']);
  assert.match(app.items.byExternal(src.id, 'o/r#1').text, /Body of 1/);
});

test('GitHub on me: it stops being on me when the review is given, the assignee changes, or it is closed', async (t) => {
  const { w, app, src } = await setup(t);
  const st = { review: [pr(w, 1)], assigned: [issue(w, 2), issue(w, 3)] };
  world(w, st);
  await run(app, src);
  assert.equal(app.items.onMeItems(src.id).length, 3);
  st.review = []; st.assigned = [issue(w, 3)];                         // reviewed; unassigned; #3 stays
  const r = await run(app, src);
  assert.deepEqual(app.items.onMeItems(src.id).map((i) => i.externalId), ['o/r#3']);
  assert.equal(r.onMe, 1);
  assert.equal(app.items.byExternal(src.id, 'o/r#1').deletedAt, null, 'the item itself stays; it is just no longer on me');
  assert.equal(onMe(app, src, 'o/r#1').onMe, undefined);
});

test('GitHub on me: the same item is on me for several reasons; a regular read keeps the flags it must', async (t) => {
  const { w, app, src } = await setup(t);
  world(w, { review: [pr(w, 1)], assigned: [pr(w, 1)] });
  await run(app, src);
  assert.deepEqual(onMe(app, src, 'o/r#1').onMe.sort(), ['assigned', 'review']);
  await run(app, src);
  assert.deepEqual(onMe(app, src, 'o/r#1').onMe.sort(), ['assigned', 'review']);
});

test('GitHub on me: respects the grant, the never-read list and metadata level', async (t) => {
  const { w, app, src } = await setup(t, {}, {});
  const other = { ...issue(w, 9), repository_url: `${w.url}/repos/x/y` };
  world(w, { assigned: [issue(w, 2), other, issue(w, 3, { user: { login: 'secret' } })] });
  app.items.setGrant(src.id, { filter: { never: { senders: ['secret'] } } });
  await run(app, src);
  assert.deepEqual(app.items.onMeItems(src.id).map((i) => i.externalId), ['o/r#2'], 'only listed repositories below "all", and nothing from a never-read author');
  w.on(/^\/user\/repos$/, () => [200, [{ full_name: 'o/r' }]]);
  app.items.setGrant(src.id, { readLevel: 'all' });
  await run(app, app.items.source(src.id));
  assert.deepEqual(app.items.onMeItems(src.id).map((i) => i.externalId).sort(), ['o/r#2', 'x/y#9']);
});

test('GitHub on me: a token that may not search says what is missing', async (t) => {
  const { w, app, src } = await setup(t);
  w.on(/^\/repos\/[^/]+\/[^/]+\/issues$/, () => [200, []]);
  w.on(/^\/search\/issues$/, () => [403, { message: 'Resource not accessible by personal access token' }]);
  await assert.rejects(run(app, src), /cannot search what is waiting on you/);
});
