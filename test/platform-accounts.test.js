'use strict';
// Slack and GitHub accounts as identities of a person (slack:<team>:<user>, github:<login>), and which accounts are the user's own.
// Against SIMULATED servers that follow the services' documented APIs: they prove the logic, not that the real services answer the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { normAccount } = require('../src/graph/entities');
const { BrainReader } = require('../src/mcp/server');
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
const accountsOf = (app, id) => app.entities.accountsOf(id).sort();
const namesOf = (app, id) => app.entities.identities(id).identities.filter((i) => i.kind === 'name').map((i) => i.value);
// a meeting the person was in, so they are a person Undertalk knows (and are listed)
function met(app, name, email) {
  const n = app.notes.create({ title: `Call with ${name}` });
  app.db.prepare("UPDATE notes SET attendees = ? WHERE id = ?").run(JSON.stringify([{ name, email }]), n.id);
  app.entities.markDirty(n.id); app.entities.refresh();
  return { note: n, id: app.entities.byIdentity('email', email) };
}
const T0 = Date.parse('2026-11-26T08:00:00Z');
const base = Date.parse('2026-11-25T10:00:00Z') / 1000;

function slackWorld(w, { members, messages }) {
  w.on(/^\/api\/auth.test$/, () => [200, { ok: true, team: 'Acme', team_id: 'T1', user: 'me', user_id: 'UME' }]);
  w.on(/^\/api\/users.list$/, () => [200, { ok: true, members: members() }]);
  w.on(/^\/api\/conversations.list$/, () => [200, { ok: true, channels: [{ id: 'C1', name: 'atlas' }] }]);
  w.on(/^\/api\/conversations.history$/, () => [200, { ok: true, messages: messages() }]);
}
const syncSlack = (app, src) => app.sources.services.slack.sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items, now: () => T0 });

// ---- the identity values ----
test('account values: slack:<team>:<user> and github:<login> are accounts; a GitHub login is one person however it is cased', () => {
  assert.equal(normAccount('slack:T1:U1'), 'slack:T1:U1');
  assert.equal(normAccount('github:Ana-Silva'), 'github:ana-silva');
  assert.equal(normAccount('discord:123'), 'discord:123');
  assert.equal(normAccount('github:dependabot[bot]'), '', 'an app is not a person');
  assert.equal(normAccount('nonsense'), '');
});

// ---- Slack ----
test('Slack: authors attach to the person they are by e-mail; a new display name is another name of the same person, never a new person', async (t) => {
  const w = await fakeWorld(); t.after(() => w.close());
  const app = await boot(t, w);
  app.settings.update({ slack: { token: 'xoxp-test' } });
  let display = 'ana';
  slackWorld(w, {
    members: () => [
      { id: 'U1', team_id: 'T1', real_name: 'Ana S.', profile: { email: 'ana@acme.io', display_name: display } },
      { id: 'U2', team_id: 'T1', real_name: 'Zed Nobody', profile: {} },
      { id: 'B1', team_id: 'T1', is_bot: true, real_name: 'Deploy bot', profile: {} },
      { id: 'U3', team_id: 'T1', deleted: true, real_name: 'Gone', profile: {} },
    ],
    messages: () => [{ ts: String(base), user: 'U1', text: 'hello' }, { ts: String(base + 60), user: 'U2', text: 'hi' }, { ts: String(base + 90), user: 'B1', text: 'deployed' }, { ts: String(base + 120), user: 'U3', text: 'bye' }],
  });
  const ana = met(app, 'Ana Silva', 'ana@acme.io').id;
  const src = app.sources.addRemote({ kind: 'slack', name: 'Slack', config: { channels: 'atlas' } });
  await syncSlack(app, src);
  assert.deepEqual(accountsOf(app, ana), ['slack:T1:U1'], 'attached by the e-mail Slack gave');
  assert.equal(app.entities.byIdentity('account', 'slack:T1:U2'), null, 'somebody Undertalk does not know is not made a person');
  assert.equal(app.entities.byIdentity('account', 'slack:T1:B1'), null, 'a bot is not a person');
  assert.equal(app.entities.byIdentity('account', 'slack:T1:U3'), null, 'nor is a deactivated account');
  display = 'ana-new-nick';
  await syncSlack(app, src);
  assert.deepEqual(accountsOf(app, ana), ['slack:T1:U1']);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM entities WHERE merged_into IS NULL").get().n, 1, 'still one person');
  assert.ok(namesOf(app, ana).includes('ana s.'), 'the name Slack uses is one of hers');
});

test('Slack: a person already known by the account is found by it, whatever name Slack shows', async (t) => {
  const w = await fakeWorld(); t.after(() => w.close());
  const app = await boot(t, w);
  app.settings.update({ slack: { token: 'xoxp-test' } });
  const ana = app.entities.resolve({ name: 'Ana Silva', account: 'slack:T1:U1' });
  slackWorld(w, { members: () => [{ id: 'U1', team_id: 'T1', real_name: 'Totally Different Name', profile: {} }], messages: () => [{ ts: String(base), user: 'U1', text: 'hello' }] });
  const src = app.sources.addRemote({ kind: 'slack', name: 'Slack', config: { channels: 'atlas' } });
  await syncSlack(app, src);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM entities WHERE merged_into IS NULL").get().n, 1);
  assert.ok(namesOf(app, ana).includes('totally different name'));
});

// ---- GitHub ----
function githubWorld(w, { issues, users = {} }) {
  w.on(/^\/user$/, () => [200, { login: 'AnaSilva', id: 77, email: 'ana@acme.io' }]);
  w.on(/^\/repos\/o\/r\/issues$/, () => [200, issues]);
  w.on(/^\/users\/([^/]+)$/, (u, r, m) => (users[m[1].toLowerCase()] ? [200, users[m[1].toLowerCase()]] : [404, { message: 'Not Found' }]));
}
const issue = (n, login, assignees = []) => ({ number: n, title: `Thing ${n}`, body: 'b', state: 'open', user: { login }, labels: [], assignees: assignees.map((a) => ({ login: a })), comments: 0, html_url: `https://github.com/o/r/issues/${n}`, created_at: '2026-11-01T10:00:00Z', updated_at: `2026-11-0${n}T10:00:00Z` });

test('GitHub: authors and assignees attach by account, and by the public e-mail the API gives; an unknown login makes nobody; bots are skipped', async (t) => {
  const w = await fakeWorld(); t.after(() => w.close());
  const app = await boot(t, w);
  app.settings.update({ github: { token: 'ghp_test' } });
  githubWorld(w, { issues: [issue(1, 'AnaSilva', ['bruno-c']), issue(2, 'dependabot[bot]'), issue(3, 'stranger')], users: { anasilva: { login: 'AnaSilva', email: 'ana@acme.io' }, 'bruno-c': { login: 'bruno-c', email: null }, stranger: { login: 'stranger', email: 'x@y.z' } } });
  const ana = met(app, 'Ana Silva', 'ana@acme.io').id;
  const src = app.sources.addRemote({ kind: 'github', name: 'o/r', config: { repos: 'o/r' } });
  await app.sources.services.github.sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items });
  assert.deepEqual(accountsOf(app, ana), ['github:anasilva']);
  assert.equal(app.entities.byIdentity('account', 'github:bruno-c'), null, 'no public e-mail and not known: nobody is guessed');
  assert.equal(app.entities.byIdentity('account', 'github:stranger'), null);
  assert.ok(!w.log.some((l) => l.includes('dependabot')), 'an app is not looked up');
  // the next run finds the person by the account and asks nothing more about it
  const before = w.log.filter((l) => l === 'GET /users/AnaSilva').length;
  await app.sources.services.github.sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items });
  assert.equal(w.log.filter((l) => l === 'GET /users/AnaSilva').length, before);
});

test('GitHub: a login never joins a person on the name alone', async (t) => {
  const w = await fakeWorld(); t.after(() => w.close());
  const app = await boot(t, w);
  app.settings.update({ github: { token: 'ghp_test' } });
  githubWorld(w, { issues: [issue(1, 'ana')], users: { ana: { login: 'ana', email: null } } });
  const ana = met(app, 'Ana', 'ana@acme.io').id;
  const src = app.sources.addRemote({ kind: 'github', name: 'o/r', config: { repos: 'o/r' } });
  await app.sources.services.github.sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items });
  assert.deepEqual(accountsOf(app, ana), []);
});

// ---- which accounts are me ----
test('"these accounts are me": detected from the tokens, confirmed once, and answered by isMyAccount', async (t) => {
  const w = await fakeWorld(); t.after(() => w.close());
  const app = await boot(t, w);
  app.settings.update({ userName: 'Tiago Costa', slack: { token: 'xoxb-bot', userToken: 'xoxp-me' }, github: { token: 'ghp_test' } });
  slackWorld(w, { members: () => [], messages: () => [] });
  githubWorld(w, { issues: [] });
  const detected = await app.myAccounts.detect();
  assert.deepEqual(detected.accounts.map((a) => a.account).sort(), ['github:anasilva', 'slack:T1:UME']);
  assert.equal(app.settings.get('myAccounts').confirmed, false);
  assert.equal(app.entities.isMyAccount('slack:T1:UME'), false, 'detected is not yet confirmed');
  await app.myAccounts.confirm(['slack:T1:UME', 'github:AnaSilva', 'slack:T1:SOMEONEELSE']);
  assert.deepEqual(app.settings.get('myAccounts'), { accounts: ['slack:T1:UME', 'github:anasilva'], confirmed: true }, 'only what was detected can be confirmed');
  assert.equal(app.entities.isMyAccount('slack:T1:UME'), true);
  assert.equal(app.entities.isMyAccount('github:ANASILVA'), true);
  assert.equal(app.entities.isMyAccount('slack:T1:U9'), false);
  assert.equal(app.assertions.isMeAccount('github:anasilva'), true);
  const me = app.assertions.meId() || app.entities.resolve({ name: 'Tiago Costa', create: false });
  assert.deepEqual(accountsOf(app, me), ['github:anasilva', 'slack:T1:UME'], 'they are identities of the person the user is');
});

test('"these accounts are me": a bot token is not a person, and without any token nothing is detected', async (t) => {
  const w = await fakeWorld(); t.after(() => w.close());
  const app = await boot(t, w);
  slackWorld(w, { members: () => [], messages: () => [] });
  assert.deepEqual((await app.myAccounts.detect()).accounts, []);
  app.settings.update({ slack: { token: 'xoxb-bot' } });
  const d = await app.myAccounts.detect();
  assert.deepEqual(d.accounts, []);
  assert.match(d.notes.join(' '), /user token/i);
});

test('"these accounts are me": over the local API', async (t) => {
  const { createServer } = require('../src/server/http');
  const path = require('node:path');
  const { ROOT } = require('./helpers');
  const w = await fakeWorld(); t.after(() => w.close());
  const app = await boot(t, w);
  app.settings.update({ userName: 'Tiago Costa', github: { token: 'ghp_test' } });
  githubWorld(w, { issues: [] });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => srv.close());
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const got = await call('GET', '/api/me/accounts');
  assert.equal(got.status, 200);
  assert.deepEqual([got.body.accounts.map((a) => a.account), got.body.confirmed, got.body.saved], [['github:anasilva'], false, []]);
  const set = await call('POST', '/api/me/accounts', { accounts: ['github:anasilva'] });
  assert.deepEqual(set.body, { accounts: ['github:anasilva'], confirmed: true });
  assert.equal(app.entities.isMyAccount('github:anasilva'), true);
});

// ---- merge, MCP ----
test('merge and unmerge carry Slack and GitHub accounts and undo exactly', () => {
  const dir = tmpDir('wb-pacct-m-');
  const { open } = require('../src/core/db');
  const { Entities } = require('../src/graph/entities');
  const db = open(`${dir}/a.db`);
  const e = new Entities({ db });
  const a = e.resolve({ name: 'Ana Silva', account: 'slack:T1:U1' }), b = e.resolve({ name: 'Ana S', account: 'github:ana' });
  e.merge(b, a);
  assert.deepEqual(e.accountsOf(a).sort(), ['github:ana', 'slack:T1:U1']);
  e.unmerge(b);
  assert.deepEqual(e.accountsOf(a), ['slack:T1:U1']);
  assert.deepEqual(e.accountsOf(b), ['github:ana']);
  db.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('MCP get_person: Slack and GitHub accounts of a private source are not shown; those of a shared one are', async (t) => {
  const w = await fakeWorld(); t.after(() => w.close());
  const app = await boot(t, w);
  const ana = met(app, 'Ana Silva', 'ana@acme.io');
  app.entities.addIdentity(ana.id, 'account', 'slack:T1:U1');
  app.entities.addIdentity(ana.id, 'account', 'github:ana');
  app.entities.addIdentity(ana.id, 'account', 'discord:200');
  const reader = () => new BrainReader(app.db);
  const slack = app.items.addSource({ kind: 'slack', name: 'Slack', config: { channels: ['atlas'] }, sensitivity: 'private' });
  const gh = app.items.addSource({ kind: 'github', name: 'o/r', config: { repos: ['o/r'] } });
  assert.deepEqual(reader().person({ name: 'Ana Silva' }).accounts.sort(), ['discord:200', 'github:ana'], 'Slack is private: its accounts stay home');
  app.items.setGrant(gh.id, { mcp: false });
  assert.deepEqual(reader().person({ name: 'Ana Silva' }).accounts, ['discord:200'], 'GitHub kept local too');
  app.items.setGrant(slack.id, { aiReach: 'any', mcp: true });   // a private source keeps everything here; opening it up is a decision
  assert.deepEqual(reader().person({ name: 'Ana Silva' }).accounts.sort(), ['discord:200', 'slack:T1:U1']);
});
