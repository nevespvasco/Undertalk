'use strict';
// Files beside Insights (specs/insights-files/spec.md): the original file of a Library item is served to the local UI,
// a file opened from the computer is previewed without being kept, and folders index .docx.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { open } = require('../src/core/db');
const { ItemStore } = require('../src/items/store');
const { FolderConnector } = require('../src/connectors/folder');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');

const DOCX = path.join(__dirname, 'fixtures', 'briefings', 'client.docx');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const write = (root, rel, data) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
const until = async (fn, ms = 6000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 25)); } };
const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

// a running app with one folder source holding a note, a PDF and a Word file
async function boot(t) {
  const dir = tmpDir('wb-file-');
  const outside = tmpDir('wb-outside-');
  write(dir, 'Plans/launch.md', '# Launch plan\nShip the mobile app in March.');
  write(dir, 'Docs/report.pdf', PDF);
  write(dir, 'Docs/client.docx', fs.readFileSync(DOCX));
  write(outside, 'secret.md', 'not for the panel');
  const dataDir = tmpDir('wb-api-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(async () => { await srv.close(); app.close(); for (const d of [dataDir, dir, outside]) fs.rmSync(d, { recursive: true, force: true }); });
  await app.ready;
  const raw = (method, p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Cookie: `wb_token=${token}`, ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}) }, body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined });
  const call = async (method, p, body) => { const r = await raw(method, p, body); return { status: r.status, body: await r.json().catch(() => null) }; };
  const added = await call('POST', '/api/sources', { path: dir, name: 'Docs folder' });
  assert.equal(added.status, 200);
  await until(async () => (await call('GET', '/api/items?limit=50')).body.items.length === 3);
  const items = (await call('GET', '/api/items?limit=50')).body.items;
  const idOf = (title) => items.find((i) => i.title === title).id;
  return { app, dir, outside, raw, call, sourceId: added.body.id, idOf };
}

test('the original file of a Library item is served: the bytes and the right type', async (t) => {
  const { raw, idOf, dir } = await boot(t);
  const md = await raw('GET', `/api/items/${idOf('Launch plan')}/file`);
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-type'), /^text\/markdown/);
  assert.equal(await md.text(), fs.readFileSync(path.join(dir, 'Plans/launch.md'), 'utf8'));
  const pdf = await raw('GET', `/api/items/${idOf('report')}/file`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), PDF);
});

test('no original file to serve: a missing, deleted or path-less item, or a source that is not a folder', async (t) => {
  const { app, raw, call, idOf, sourceId } = await boot(t);
  assert.equal((await raw('GET', '/api/items/nope/file')).status, 404);
  // an item with no file behind it (a note from a service)
  const svc = app.items.addSource({ kind: 'notion', name: 'Notion' });
  const made = app.items.upsert(svc.id, { externalId: 'p1', title: 'A page', text: 'only text' });
  assert.equal((await raw('GET', `/api/items/${made.id}/file`)).status, 404);
  // a folder item the user then removed from the Library
  const id = idOf('Launch plan');
  app.items.tombstoneMissing(sourceId, new Set(['Docs/report.pdf', 'Docs/client.docx']));
  assert.equal((await raw('GET', `/api/items/${id}/file`)).status, 404);
  assert.equal((await call('GET', `/api/items/${id}`)).status, 404);
});

test('a file that is gone from the disk answers 410; one swapped for a link out of the folder is refused', async (t) => {
  const { dir, outside, raw, idOf } = await boot(t);
  const pdfId = idOf('report');
  fs.unlinkSync(path.join(dir, 'Docs/report.pdf'));
  assert.equal((await raw('GET', `/api/items/${pdfId}/file`)).status, 410);
  const mdId = idOf('Launch plan');
  fs.unlinkSync(path.join(dir, 'Plans/launch.md'));
  try { fs.symlinkSync(path.join(outside, 'secret.md'), path.join(dir, 'Plans/launch.md')); } catch (e) { if (e.code === 'EPERM') return t.skip('no symlinks here'); throw e; }
  const r = await raw('GET', `/api/items/${mdId}/file`);
  assert.equal(r.status, 403);
  assert.doesNotMatch(await r.text(), /not for the panel/);
});

test('a source that no longer lets its body be read does not serve the file', async (t) => {
  const { app, raw, idOf, sourceId } = await boot(t);
  const id = idOf('Launch plan');
  assert.equal((await raw('GET', `/api/items/${id}/file`)).status, 200);
  app.db.prepare("UPDATE sources SET read_level = 'metadata' WHERE id = ?").run(sourceId);   // narrowed, before the next sync removes what it no longer allows
  assert.equal((await raw('GET', `/api/items/${id}/file`)).status, 403);
});

test('a file opened from the computer is previewed as text and never kept', async (t) => {
  const { app, raw, call } = await boot(t);
  const before = app.items.count();
  const found = app.items.list({ q: 'telemetry' }).length;   // the folder holds this very file, so it is found once already
  const word = await call('POST', '/api/files/preview?name=client.docx', fs.readFileSync(DOCX));
  assert.equal(word.status, 200);
  assert.equal(word.body.format, 'markdown');
  assert.match(word.body.text, /fleet scheduler and the telemetry pipeline/);
  const md = await call('POST', '/api/files/preview?name=notes.md', Buffer.from('# Hi\nthere'));
  assert.deepEqual(md.body, { text: '# Hi\nthere', format: 'markdown' });
  const txt = await call('POST', '/api/files/preview?name=notes.txt', Buffer.from('plain words'));
  assert.deepEqual(txt.body, { text: 'plain words', format: 'text' });
  assert.equal((await call('POST', '/api/files/preview?name=run.exe', Buffer.from('MZ'))).status, 415);
  assert.equal((await call('POST', '/api/files/preview?name=a.pdf', PDF)).status, 415, 'a PDF is shown as the file itself, never as text');
  assert.equal((await call('POST', '/api/files/preview', Buffer.from('x'))).status, 400, 'a name is needed');
  assert.equal((await raw('POST', '/api/files/preview?name=empty.txt', Buffer.alloc(0))).status, 400);
  assert.equal(app.items.count(), before, 'nothing was added to the Library');
  assert.equal(app.items.list({ q: 'telemetry' }).length, found, 'nor to the search');
});

test('a Word file in a folder is indexed as a document and found by what is inside it', async () => {
  const dir = tmpDir('wb-docx-');
  write(dir, 'client.docx', fs.readFileSync(DOCX));
  const st = new ItemStore(open(':memory:'));
  const src = st.addSource({ kind: 'folder', name: 'Docs', config: { path: dir } });
  await new FolderConnector({ source: src, items: st }).scan();
  const it = st.byExternal(src.id, 'client.docx');
  assert.equal(it.kind, 'document');
  assert.match(it.text, /telemetry pipeline/);
  assert.equal(st.list({ q: 'telemetry' }).length, 1);
  assert.equal(it.path, path.join(dir, 'client.docx'));
  write(dir, 'broken.docx', 'not a zip at all');
  const r = await new FolderConnector({ source: src, items: st }).scan();
  assert.equal(r.created, 1, 'a broken .docx is kept as a document with no text, and the scan goes on');
  assert.equal(st.byExternal(src.id, 'broken.docx').meta.unreadable, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
