'use strict';
// The real app: choose a place for a project's note, propose an update, approve it, and the vault has the block; nothing before that.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');

const platform = { id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null };

test('routes: project note target, proposal, approval, access log, and off when not chosen', async (t) => {
  const dataDir = tmpDir('wb-pnote-app-');
  const vault = tmpDir('wb-pnote-vault-');
  fs.writeFileSync(path.join(vault, 'Atlas.md'), '# Atlas\n\nMine.\n');
  const app = createApp({ dataDir, platform, version: 'test' });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => { srv.close(); app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(vault, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  const call = async (m, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const src = app.items.addSource({ kind: 'obsidian', name: 'Vault', config: { path: vault } });
  const project = (await call('POST', '/api/projects', { name: 'Atlas', keywords: 'atlas' })).body;

  assert.equal((await call('GET', `/api/projects/${project.id}/note`)).body, null, 'off by default');
  assert.equal((await call('POST', `/api/projects/${project.id}/note/propose`)).status, 412);
  assert.equal((await call('PUT', `/api/projects/${project.id}/note`, { target: 'obsidian', sourceId: src.id, path: '../x.md' })).status, 400);
  assert.equal((await call('PUT', `/api/projects/${project.id}/note`, { target: 'obsidian', sourceId: src.id, path: 'Atlas.md' })).status, 200);

  // the source's grant does not list it yet
  assert.equal((await call('POST', `/api/projects/${project.id}/note/propose`)).status, 403);
  app.items.setGrant(src.id, { actions: ['vault.projectNote'] });
  app.assertions.add({ kind: 'decision', text: 'Ship in January', origin: 'user' });
  const p = await call('POST', `/api/projects/${project.id}/note/propose`);
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(fs.readFileSync(path.join(vault, 'Atlas.md'), 'utf8'), '# Atlas\n\nMine.\n', 'a proposal writes nothing');
  const ok = await call('POST', `/api/outbound/${p.body.id}/approve`, {});
  assert.equal(ok.body.state, 'done', ok.body.error);
  const text = fs.readFileSync(path.join(vault, 'Atlas.md'), 'utf8');
  assert.ok(text.startsWith('# Atlas\n\nMine.\n\n<!-- undertalk:project -->\n'));
  assert.ok(text.endsWith('<!-- /undertalk:project -->\n'));
  const log = (await call('GET', `/api/access-log?source=${src.id}`)).body;
  assert.ok(log.some((e) => /vault\.projectNote done/.test(e.detail)), JSON.stringify(log));
  assert.equal((await call('DELETE', `/api/projects/${project.id}/note`)).status, 200);
});
