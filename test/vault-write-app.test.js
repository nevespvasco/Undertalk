'use strict';
// The real app wired up: ticking in Tasks proposes the edit of the vault line, approving writes it, the access log says so (never the words),
// and undo proposes the reverse. Off unless the source's grant lists vault.checkTask.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FolderConnector } = require('../src/connectors/folder');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');

const platform = { id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null };

test('routes: ticking in Tasks proposes the edit; approving it writes the file; reopening and undo propose the reverse', async (t) => {
  const dataDir = tmpDir('wb-vwrite-app-');
  const vault = tmpDir('wb-vwrite-vault-');
  const plan = path.join(vault, 'plan.md');
  fs.writeFileSync(plan, '- [ ] Call Rui\r\n- [ ] Send the deck\r\n');
  const app = createApp({ dataDir, platform, version: 'test' });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => { srv.close(); app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(vault, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  const call = async (m, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const src = app.items.addSource({ kind: 'obsidian', name: 'Vault', config: { path: vault } });
  await new FolderConnector({ source: src, items: app.items }).scan();
  const key = (await call('GET', '/api/tasks')).body.tasks.find((x) => x.title === 'Call Rui').key;
  const enc = encodeURIComponent(key);

  // off by default: ticking is "done here" and proposes nothing
  let r = await call('POST', `/api/tasks/${enc}/done`);
  assert.equal(r.status, 200);
  assert.equal(r.body.writeBack, undefined);
  assert.equal(app.actions.pending().length, 0);
  await call('POST', `/api/tasks/${enc}/reopen`);

  // switched on for this source: ticking proposes, and the file is untouched until approval
  app.items.setGrant(src.id, { actions: ['vault.checkTask'] });
  r = await call('POST', `/api/tasks/${enc}/done`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.writeBack.actionId, JSON.stringify(r.body));
  assert.equal(fs.readFileSync(plan, 'utf8'), '- [ ] Call Rui\r\n- [ ] Send the deck\r\n');
  const out = await call('GET', '/api/outbound');
  assert.equal(out.body.pending.length, 1);
  assert.match(out.body.pending[0].args.preview, /\+ - \[x\] Call Rui/);
  const ok = await call('POST', `/api/outbound/${r.body.writeBack.actionId}/approve`, {});
  assert.equal(ok.body.state, 'done', ok.body.error);
  assert.equal(fs.readFileSync(plan, 'utf8'), '- [x] Call Rui\r\n- [ ] Send the deck\r\n');
  const log = (await call('GET', `/api/access-log?source=${src.id}`)).body;
  assert.ok(log.some((e) => e.op === 'action.run' && /vault\.checkTask done: line 1 ticked/.test(e.detail)), JSON.stringify(log));
  assert.equal(JSON.stringify(log).includes('Call Rui'), false);

  // undo: a new proposal for the opposite edit; approving it restores the file
  const u = await call('POST', `/api/outbound/${r.body.writeBack.actionId}/undo`);
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(u.body.args.done, false);
  assert.equal((await call('POST', `/api/outbound/${u.body.id}/approve`, {})).body.state, 'done');
  assert.equal(fs.readFileSync(plan, 'utf8'), '- [ ] Call Rui\r\n- [ ] Send the deck\r\n');
});
