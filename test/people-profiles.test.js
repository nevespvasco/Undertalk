'use strict';
// Confirmed web profiles (docs/adr/0027-confirmed-web-profiles.md): a found profile is stored only when the person clicks
// "This is them", as an account identity on a person already known; it can be removed again. The web routes the panel uses
// (suggest sends nothing; search sends exactly the ticked searches) are checked here too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { accountOfProfile } = require('../src/search/web');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

test('accountOfProfile: a profile address becomes platform:handle, anything else becomes nothing', () => {
  assert.equal(accountOfProfile('https://www.linkedin.com/in/Nuno-Maduro/?trk=x'), 'linkedin:nuno-maduro');
  assert.equal(accountOfProfile('https://github.com/NunoMaduro'), 'github:nunomaduro');
  assert.equal(accountOfProfile('https://twitter.com/enunomaduro'), 'x:enunomaduro', 'twitter.com is x.com');
  assert.equal(accountOfProfile('https://x.com/enunomaduro/'), 'x:enunomaduro');
  assert.equal(accountOfProfile('https://bsky.app/profile/ana.bsky.social'), 'bsky:ana.bsky.social');
  assert.equal(accountOfProfile('https://github.com/settings'), '', 'a reserved path is not a person');
  assert.equal(accountOfProfile('https://x.com/ana/status/123'), '', 'a post is not a profile');
  assert.equal(accountOfProfile('https://github.com/nunomaduro/essentials'), '', 'a repository is not a profile');
  assert.equal(accountOfProfile('https://example.com/ana'), '', 'an unknown site is not a platform');
  assert.equal(accountOfProfile('not a url'), '');
});

const boot = async (t) => {
  const dataDir = tmpDir('wb-prof-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const realFetch = globalThis.fetch;
  const asked = [];
  const brave = { results: [] };   // what the stubbed Brave answers with
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('api.search.brave.com')) { asked.push(new URL(url).searchParams.get('q')); return { ok: true, status: 200, json: async () => ({ web: { results: brave.results } }), text: async () => '{}' }; }
    return realFetch(url, init);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => app.close());
  await app.ready; await app.runner.stop();
  app.settings.update({ webSearch: { provider: 'brave', braveApiKey: 'BSA-key' } });
  const server = createServer(app);
  t.after(() => server.close());
  const { url, token } = await server.listen(0);
  const call = async (method, path, body) => {
    const r = await realFetch(`${url}${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-wb-token': token }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { app, call, asked, brave };
};
// a person is listed once they have met you: an invited attendee of a meeting
const person = (app, name, email) => { app.notes.create({ title: `Call with ${name}`, attendees: [{ name, email }] }); app.entities.refresh(); return app.entities.resolve({ name, email, create: false }); };

test('POST /api/web/suggest works the searches out locally: nothing is sent', async (t) => {
  const { call, asked } = await boot(t);
  const r = await call('POST', '/api/web/suggest', { title: 'Pombal AI Talks #1', attendees: [{ name: 'Ana Silva', email: 'a@acme.pt' }] });
  assert.equal(r.status, 200);
  assert.ok(r.body.queries.some((x) => x.q.includes('"Pombal AI Talks"')) && r.body.queries.some((x) => x.q.includes('"Ana Silva"')));
  assert.deepEqual(asked, [], 'no request left the machine');
});

test('POST /api/web/search sends exactly the ticked searches', async (t) => {
  const { call, asked } = await boot(t);
  const r = await call('POST', '/api/web/search', { title: 'Pombal AI Talks #1', attendees: [], queries: [{ who: 'Ana Silva', q: '"Ana Silva" acme.pt' }, { who: 'x', q: 'unticked', on: false }] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.queries, [{ who: 'Ana Silva', q: '"Ana Silva" acme.pt' }]);
  assert.deepEqual(asked, ['"Ana Silva" acme.pt']);
});

test('saving a profile: it appears on the person, only for someone already known, and only once', async (t) => {
  const { app, call } = await boot(t);
  const ana = person(app, 'Ana Silva', 'ana@acme.pt');
  person(app, 'Bruno Costa', 'bruno@acme.pt');

  const saved = await call('POST', '/api/people/profiles', { name: 'Ana Silva', email: 'ana@acme.pt', uri: 'https://www.linkedin.com/in/ana-silva/?trk=a' });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.account, 'linkedin:ana-silva');
  assert.ok(app.entities.accountsOf(ana).includes('linkedin:ana-silva'));
  const page = await call('GET', `/api/people/${encodeURIComponent('ana silva')}`);
  assert.ok(page.body.identities.some((i) => i.kind === 'account' && i.value === 'linkedin:ana-silva'));

  assert.equal((await call('POST', '/api/people/profiles', { name: 'Ana Silva', uri: 'https://linkedin.com/in/ana-silva' })).status, 200, 'saving twice is harmless');

  const clash = await call('POST', '/api/people/profiles', { name: 'Bruno Costa', email: 'bruno@acme.pt', uri: 'https://linkedin.com/in/ana-silva' });
  assert.equal(clash.status, 409, 'an account that is already someone else\'s is not moved');
  assert.match(clash.body.error, /Ana Silva/);

  const stranger = await call('POST', '/api/people/profiles', { name: 'Carla Nobody', email: 'c@x.com', uri: 'https://github.com/carla' });
  assert.equal(stranger.status, 404, 'a profile never makes a person');
  assert.equal(app.entities.byIdentity('account', 'github:carla'), null);

  assert.equal((await call('POST', '/api/people/profiles', { name: 'Ana Silva', uri: 'https://example.com/ana' })).status, 400, 'only a profile address of a known platform');
});

test('removing a profile takes away that account and nothing else', async (t) => {
  const { app, call } = await boot(t);
  const ana = person(app, 'Ana Silva', 'ana@acme.pt');
  app.entities.addIdentity(ana, 'account', 'github:ana');
  app.entities.addIdentity(ana, 'account', 'slack:T1:U9');
  const r = await call('DELETE', `/api/people/${encodeURIComponent('ana silva')}/profiles/${encodeURIComponent('github:ana')}`);
  assert.equal(r.status, 200);
  assert.deepEqual(app.entities.accountsOf(ana), ['slack:T1:U9'], 'only the chosen account is gone');
  assert.deepEqual(app.entities.emailsOf(ana), ['ana@acme.pt']);
  assert.equal((await call('DELETE', `/api/people/${encodeURIComponent('ana silva')}/profiles/${encodeURIComponent('github:nobody')}`)).status, 404);
});

test('a search marks the profiles that are already someone\'s, so the panel can say "Saved" without asking again', async (t) => {
  const { app, call, brave } = await boot(t);
  const ana = person(app, 'Ana Silva', 'ana@acme.pt');
  app.entities.addIdentity(ana, 'account', 'linkedin:ana-silva');
  brave.results = [
    { title: 'Ana Silva - Acme | LinkedIn', url: 'https://www.linkedin.com/in/ana-silva', description: 'Ana Silva works at acme.pt' },
    { title: 'Ana Silva (@anasilva) / GitHub', url: 'https://github.com/anasilva', description: 'Ana Silva at acme.pt' }];
  const r = await call('POST', '/api/web/search', { title: '', attendees: [{ name: 'Ana Silva', email: 'ana@acme.pt' }], queries: [{ who: 'Ana Silva', q: '"Ana Silva" acme.pt' }] });
  const li = r.body.results.find((x) => x.account === 'linkedin:ana-silva');
  const gh = r.body.results.find((x) => x.account === 'github:anasilva');
  assert.equal(li?.keptBy, 'Ana Silva', 'already kept on her');
  assert.equal(gh?.keptBy, undefined, 'not kept yet');
});
