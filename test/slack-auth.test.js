'use strict';
// Signing in to Slack for the user token (OAuth 2.0 + PKCE, the person's own app), against a SIMULATED Slack that follows the documented
// oauth.v2.access answer (authed_user.access_token, ok:false with an error code). Nothing here ran against the real Slack.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { SlackAuth, scopesFor } = require('../src/connectors/slack-auth');
const { Settings } = require('../src/core/settings');
const { open } = require('../src/core/db');

async function fakeSlack() {
  const s = { exchanges: [], revoked: [], answer: { ok: true, app_id: 'A1', team: { id: 'T1', name: 'Acme' }, authed_user: { id: 'U1', scope: 'search:read,reactions:read', access_token: 'xoxp-user-1', token_type: 'user' } } };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const send = (body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (u.pathname === '/oauth.v2.access') { s.exchanges.push(Object.fromEntries(new URLSearchParams(raw))); return send(s.answer); }
      if (u.pathname === '/auth.revoke') { s.revoked.push((req.headers.authorization || '').replace('Bearer ', '')); return send({ ok: true, revoked: true }); }
      res.writeHead(404).end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.base = `http://127.0.0.1:${server.address().port}`;
  s.close = () => new Promise((r) => server.close(r));
  return s;
}

const memory = (init = {}) => {
  let cfg = { token: 'xoxb-bot', userToken: '', clientId: '123.456', oauthPort: 0, userScopes: [], ...init };
  return { read: () => cfg, getConfig: () => cfg, saveConfig: (p) => { cfg = { ...cfg, ...p }; } };
};
const make = (slack, mem) => new SlackAuth({ getConfig: mem.getConfig, saveConfig: mem.saveConfig, bases: { slack: slack.base, slackWeb: 'https://slack.example' } });

// starts a sign-in and comes back as the browser would; -> { seen, back, flow }
async function signIn(auth, { features = ['search'], query } = {}) {
  let seen;
  const flow = await auth.beginAuth({ features, openExternal: async (url) => { seen = new URL(url); } });
  const back = await fetch(`http://127.0.0.1:${new URL(flow.redirectUri).port}/callback?${query ? query(seen) : `code=abc&state=${seen.searchParams.get('state')}`}`);
  return { seen, back, flow };
}

test('the authorize URL asks only for the user scopes of what is ticked, with PKCE and a localhost redirect', async () => {
  const slack = await fakeSlack(), mem = memory();
  try {
    const auth = make(slack, mem);
    let seen;
    const flow = await auth.beginAuth({ features: ['search', 'reactions'], openExternal: async (url) => { seen = new URL(url); } });
    assert.equal(`${seen.origin}${seen.pathname}`, 'https://slack.example/oauth/v2/authorize');
    assert.equal(seen.searchParams.get('client_id'), '123.456');
    assert.equal(seen.searchParams.get('scope'), '', 'no bot scopes: a desktop redirect may not ask for them');
    assert.deepEqual(seen.searchParams.get('user_scope').split(','), ['search:read', 'reactions:read']);
    assert.equal(seen.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(seen.searchParams.get('code_challenge').length >= 43);
    assert.ok(seen.searchParams.get('state'));
    assert.match(seen.searchParams.get('redirect_uri'), /^http:\/\/localhost:\d+\/callback$/);
    assert.equal(flow.redirectUri, seen.searchParams.get('redirect_uri'));
    flow.cancel();
    await assert.rejects(flow.done, /cancelled/);
  } finally { await slack.close(); }
});

test('scopesFor: DMs and mentions are the ADR 0006 scopes; unknown features are ignored; nothing ticked is refused', () => {
  assert.deepEqual(scopesFor(['me']), ['im:history', 'mpim:history', 'im:read', 'mpim:read', 'channels:history', 'groups:history', 'channels:read', 'groups:read', 'users:read']);
  assert.deepEqual(scopesFor(['search', 'nonsense', 'search']), ['search:read']);
  assert.throws(() => scopesFor([]), /at least one/);
  assert.throws(() => scopesFor(['nonsense']), /at least one/);
});

test('the browser comes back: the code is exchanged without a secret, the user token and granted scopes are kept, the bot token is untouched', async () => {
  const slack = await fakeSlack(), mem = memory({ clientSecret: 'should-never-be-sent' });
  try {
    const { seen, back, flow } = await signIn(make(slack, mem));
    assert.equal(back.status, 200);
    assert.deepEqual(await flow.done, { connected: true, user: 'U1', team: 'Acme', scopes: ['search:read', 'reactions:read'] });
    const ex = slack.exchanges.at(-1);
    assert.equal(ex.code, 'abc');
    assert.equal(ex.client_id, '123.456');
    assert.equal(ex.redirect_uri, seen.searchParams.get('redirect_uri'));
    assert.ok(ex.code_verifier.length >= 43);
    assert.equal(ex.client_secret, undefined, 'a public client sends no secret');
    assert.equal(mem.read().userToken, 'xoxp-user-1');
    assert.deepEqual(mem.read().userScopes, ['search:read', 'reactions:read']);
    assert.equal(mem.read().token, 'xoxb-bot');
    assert.equal(make(slack, mem).connected(), true);
  } finally { await slack.close(); }
});

test('a rotating token is refused, revoked at Slack, and not kept', async () => {
  const slack = await fakeSlack(), mem = memory();
  slack.answer = { ok: true, team: { id: 'T1', name: 'Acme' }, authed_user: { id: 'U1', scope: 'search:read', access_token: 'xoxe.xoxp-rot', refresh_token: 'xoxe-1-r', expires_in: 43200, token_type: 'user' } };
  try {
    const { back, flow } = await signIn(make(slack, mem));
    assert.equal(back.status, 500);
    await assert.rejects(flow.done, /token rotation/);
    assert.deepEqual(slack.revoked, ['xoxe.xoxp-rot']);
    assert.equal(mem.read().userToken, '');
  } finally { await slack.close(); }
});

test('Slack errors are explained: PKCE not on, redirect URL not registered', async () => {
  const slack = await fakeSlack(), mem = memory();
  try {
    slack.answer = { ok: false, error: 'pkce_not_allowed' };
    let r = await signIn(make(slack, mem));
    await assert.rejects(r.flow.done, /turn on PKCE/i);
    slack.answer = { ok: false, error: 'bad_redirect_uri' };
    r = await signIn(make(slack, mem));
    await assert.rejects(r.flow.done, (e) => e.message.includes(r.flow.redirectUri));
    assert.equal(mem.read().userToken, '');
  } finally { await slack.close(); }
});

test('the person declining in Slack ends the sign-in; nothing is exchanged', async () => {
  const slack = await fakeSlack(), mem = memory();
  try {
    const { back, flow } = await signIn(make(slack, mem), { query: (seen) => `error=access_denied&state=${seen.searchParams.get('state')}` });
    assert.equal(back.status, 400);
    await assert.rejects(flow.done, /cancelled/);
    assert.equal(slack.exchanges.length, 0);
  } finally { await slack.close(); }
});

test('a callback with the wrong state is turned away and the sign-in keeps waiting', async () => {
  const slack = await fakeSlack(), mem = memory();
  try {
    const { back, flow } = await signIn(make(slack, mem), { query: () => 'code=abc&state=forged' });
    assert.equal(back.status, 400);
    assert.equal(slack.exchanges.length, 0);
    flow.cancel();
    await assert.rejects(flow.done, /cancelled/);
  } finally { await slack.close(); }
});

test('no client ID: the sign-in does not start', async () => {
  const slack = await fakeSlack(), mem = memory({ clientId: '' });
  try { await assert.rejects(make(slack, mem).beginAuth({ features: ['search'] }), /client ID/); } finally { await slack.close(); }
});

test('the fixed port is busy: the message says which port and where to change it', async () => {
  const slack = await fakeSlack();
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const mem = memory({ oauthPort: blocker.address().port });
  try { await assert.rejects(make(slack, mem).beginAuth({ features: ['search'] }), new RegExp(`${blocker.address().port}.*in use`)); } finally { blocker.close(); await slack.close(); }
});

test('forgetting the user token clears it and its scopes here, and keeps the bot token', async () => {
  const slack = await fakeSlack(), mem = memory({ userToken: 'xoxp-user-1', userScopes: ['search:read'] });
  try {
    const auth = make(slack, mem);
    await auth.disconnect();
    assert.equal(mem.read().userToken, '');
    assert.deepEqual(mem.read().userScopes, []);
    assert.equal(mem.read().token, 'xoxb-bot');
    assert.equal(slack.revoked.length, 0, 'nothing at Slack is changed');
  } finally { await slack.close(); }
});

test('settings: the client ID is plain text, the port is corrected to a usable one, only scope names are kept', () => {
  const settings = new Settings(open(':memory:'));
  settings.update({ slack: { clientId: '  123.456  ', oauthPort: 80 } });
  assert.equal(settings.get('slack').clientId, '123.456');
  assert.equal(settings.get('slack').oauthPort, 47680);
  settings.update({ slack: { oauthPort: 50000 } });
  assert.equal(settings.get('slack').oauthPort, 50000);
  settings.update({ slack: { userScopes: ['search:read', 'DROP TABLE', 'search:read'] } });
  assert.deepEqual(settings.get('slack').userScopes, ['search:read']);
  assert.throws(() => settings.update({ slack: { userScopes: 'nonsense' } }), /userScopes/);
});
