'use strict';
// A Notion database as a source (src/connectors/notion-db.js), against a SIMULATED Notion API that follows the documented shapes
// (database schema, POST /databases/:id/query with pagination and a last_edited_time filter). It proves the logic, not that the real
// Notion answers the same way.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { open } = require('../src/core/db');
const { ItemStore } = require('../src/items/store');
const nd = require('../src/connectors/notion-db');
const { NotionClient } = require('../src/integrations/notion');

const rich = (t) => [{ type: 'text', plain_text: t, text: { content: t } }];
const DB = 'db000000000000000000000000000001';
const schema = {
  object: 'database', id: DB, title: rich('Tasks'),
  properties: {
    Name: { type: 'title' },
    Status: { type: 'status', status: { options: [{ id: 'o1', name: 'Not started' }, { id: 'o2', name: 'Done' }], groups: [{ name: 'To-do', option_ids: ['o1'] }, { name: 'Complete', option_ids: ['o2'] }] } },
    Stage: { type: 'select', select: { options: [{ name: 'Open' }, { name: 'Shipped' }] } },
    Due: { type: 'date' }, Owner: { type: 'people' }, Project: { type: 'relation' },
  },
};
const row = (id, name, edited, extra = {}) => ({
  object: 'page', id, url: `https://notion.so/${id}`, created_time: '2026-10-01T00:00:00.000Z', last_edited_time: edited, archived: false,
  properties: {
    Name: { type: 'title', title: rich(name) },
    Status: { type: 'status', status: { id: 'o1', name: 'Not started' } },
    Stage: { type: 'select', select: { name: 'Open' } },
    Due: { type: 'date', date: { start: '2026-12-05T09:00:00.000+00:00' } },
    Owner: { type: 'people', people: [{ id: 'u1', name: 'Ana Silva', person: { email: 'Ana@Example.com' } }] },
    Project: { type: 'relation', relation: [{ id: 'proj-1' }] },
    ...extra,
  },
});

async function world(t, rows) {
  const w = { log: [], bodies: [], rows, server: null, fail429: 0 };
  w.server = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      w.log.push(`${req.method} ${u.pathname}`);
      const body = raw ? JSON.parse(raw) : null;
      const send = (s, o, h = {}) => { res.writeHead(s, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
      const bare = u.pathname.replace(/-/g, '');
      if (bare === `/v1/databases/${DB}`) return send(200, schema);
      if (bare === `/v1/databases/${DB}/query`) {
        if (w.fail429 > 0) { w.fail429--; return send(429, { code: 'rate_limited', message: 'slow' }, { 'Retry-After': '0' }); }
        w.bodies.push(body);
        const after = body.filter?.last_edited_time?.after;
        let list = w.rows.filter((r) => !r.archived && (!after || r.last_edited_time > after)).sort((a, b) => (a.last_edited_time < b.last_edited_time ? -1 : 1));
        const from = Number(body.start_cursor || 0), per = body.page_size && body.page_size <= 5 ? body.page_size : 2;
        return send(200, { results: list.slice(from, from + per), has_more: from + per < list.length, next_cursor: String(from + per) });
      }
      send(404, { message: 'no such route', code: 'object_not_found' });
    });
  });
  await new Promise((r) => w.server.listen(0, '127.0.0.1', r));
  w.url = `http://127.0.0.1:${w.server.address().port}`;
  t.after(() => new Promise((r) => { w.server.closeAllConnections?.(); w.server.close(r); }));
  return w;
}
const settingsOf = (cfg) => ({ get: (k) => cfg[k] || {} });
const ctxOf = (w, items) => ({ items, settings: settingsOf({ notion: { token: 'n' } }), integrations: { notion: () => new NotionClient({ token: 'n', baseUrl: `${w.url}/v1` }) }, sleep: async () => {} });
const MAP = { status: 'Status', date: 'Due', person: 'Owner', relation: 'Project' };
const mk = (items, config = {}, grant = { readLevel: 'all' }) => items.addSource({ kind: 'notion-db', name: 'Tasks', mode: 'copy', sensitivity: 'private', config: { databaseId: DB, role: 'tasks', mapping: MAP, ...config, remote: true }, grant });
const store = () => new ItemStore(open(':memory:'));

test('validate: needs a database (id or URL) and normalises mapping and role', () => {
  assert.throws(() => nd.validate({}), /database/i);
  const c = nd.validate({ databaseId: `https://www.notion.so/ws/Tasks-${DB}?v=abc`, role: 'projects', mapping: { status: 'Status', junk: 'x' } });
  assert.equal(c.databaseId, `${DB.slice(0, 8)}-${DB.slice(8, 12)}-${DB.slice(12, 16)}-${DB.slice(16, 20)}-${DB.slice(20)}`);
  assert.equal(c.role, 'projects');
  assert.deepEqual(Object.keys(c.mapping), ['status']);
  assert.equal(nd.validate({ databaseId: DB }).role, 'tasks');
});

test('rows become items with status, due, owner and project mapped; the owner is matched to a person by e-mail', async (t) => {
  const w = await world(t, [row('r1', 'Write spec', '2026-11-01T10:00:00.000Z'), row('r2', 'Ship it', '2026-11-02T10:00:00.000Z', { Status: { type: 'status', status: { id: 'o2', name: 'Done' } } })]);
  const items = store();
  items.db.prepare("INSERT INTO entities (id, kind, name, key, created_at, updated_at) VALUES ('e1', 'person', 'Ana', 'ana', 1, 1)").run();
  items.db.prepare("INSERT INTO entity_identities (entity_id, kind, value, created_at) VALUES ('e1', 'email', 'ana@example.com', 1)").run();
  const src = mk(items);
  const r = await nd.sync({ source: src, ...ctxOf(w, items) });
  assert.equal(r.created, 2);
  const a = items.byExternal(src.id, 'r1');
  assert.equal(a.title, 'Write spec');
  assert.equal(a.meta.open, true);
  assert.equal(a.meta.status, 'Not started');
  assert.equal(a.meta.due, '2026-12-05');
  assert.deepEqual(a.meta.owners, [{ name: 'Ana Silva', email: 'ana@example.com', entityId: 'e1' }]);
  assert.deepEqual(a.meta.relation, ['proj-1']);
  assert.match(a.text, /Status: Not started/);
  assert.equal(items.byExternal(src.id, 'r2').meta.open, false, 'a status in the Complete group is done');
});

test('a select property needs doneValues; a checkbox is done when checked', async (t) => {
  const w = await world(t, [row('r1', 'A', '2026-11-01T10:00:00.000Z', { Stage: { type: 'select', select: { name: 'Shipped' } } })]);
  const items = store();
  const src = mk(items, { mapping: { status: 'Stage', doneValues: ['Shipped'] } });
  await nd.sync({ source: src, ...ctxOf(w, items) });
  assert.equal(items.byExternal(src.id, 'r1').meta.open, false);
  assert.equal(nd.isOpen({ type: 'checkbox', checkbox: true }, null, []), false);
  assert.equal(nd.isOpen({ type: 'checkbox', checkbox: false }, null, []), true);
});

test('incremental: the second run asks only for rows edited after the newest seen, across pages', async (t) => {
  const w = await world(t, [row('r1', 'A', '2026-11-01T10:00:00.000Z'), row('r2', 'B', '2026-11-02T10:00:00.000Z'), row('r3', 'C', '2026-11-03T10:00:00.000Z')]);
  const items = store();
  const src = mk(items);
  const r = await nd.sync({ source: src, ...ctxOf(w, items) });
  assert.equal(r.created, 3);
  assert.equal(w.log.filter((l) => /query/.test(l)).length, 2, 'two pages');
  w.bodies.length = 0;
  w.rows.push(row('r4', 'D', '2026-11-04T10:00:00.000Z'));
  const r2 = await nd.sync({ source: items.source(src.id), ...ctxOf(w, items) });
  assert.equal(r2.created, 1);
  assert.equal(w.bodies[0].filter.last_edited_time.after, '2026-11-03T10:00:00.000Z');
});

test('a deleted (archived) row is tombstoned by the daily full pass, not forgotten while it still counts', async (t) => {
  const w = await world(t, [row('r1', 'A', '2026-11-01T10:00:00.000Z'), row('r2', 'B', '2026-11-02T10:00:00.000Z')]);
  const items = store();
  let clock = Date.parse('2026-11-10T00:00:00Z');
  const src = mk(items);
  await nd.sync({ source: src, ...ctxOf(w, items), now: () => clock });
  w.rows[0].archived = true;
  const same = await nd.sync({ source: items.source(src.id), ...ctxOf(w, items), now: () => clock + 3600_000 });
  assert.equal(same.removed, 0, 'within a day only changed rows are read');
  const full = await nd.sync({ source: items.source(src.id), ...ctxOf(w, items), now: () => clock + 25 * 3600_000 });
  assert.equal(full.removed, 1);
  assert.equal(items.byExternal(src.id, 'r1').deletedAt != null || items.byExternal(src.id, 'r1') == null, true);
  assert.equal(items.list({ sourceId: src.id }).length, 1);
});

test('rate limits: a 429 is waited out (Retry-After) and the run goes on', async (t) => {
  const w = await world(t, [row('r1', 'A', '2026-11-01T10:00:00.000Z'), row('r2', 'B', '2026-11-02T10:00:00.000Z'), row('r3', 'C', '2026-11-03T10:00:00.000Z')]);
  const items = store();
  const src = mk(items);
  w.fail429 = 1;
  const r = await nd.sync({ source: src, ...ctxOf(w, items) });
  assert.equal(r.created, 3);
});

test('access: metadata keeps no text; none/expired read nothing; the never-read list is applied before storing', async (t) => {
  const w = await world(t, [row('r1', 'Salary review', '2026-11-01T10:00:00.000Z'), row('r2', 'Plan', '2026-11-02T10:00:00.000Z')]);
  const items = store();
  const meta = mk(items, {}, { readLevel: 'metadata' });
  await nd.sync({ source: meta, ...ctxOf(w, items) });
  assert.equal(items.byExternal(meta.id, 'r2').text, '');
  assert.equal(items.byExternal(meta.id, 'r2').meta.metadataOnly, true);
  assert.equal(items.byExternal(meta.id, 'r2').meta.owners, undefined, 'who it is assigned to is not kept at metadata');
  const none = mk(items, {}, { readLevel: 'none' });
  assert.equal((await nd.sync({ source: none, ...ctxOf(w, items) })).skipped, 'nothing may be read');
  const exp = mk(items, {}, { readLevel: 'all', expiresAt: 1 });
  assert.equal((await nd.sync({ source: exp, ...ctxOf(w, items), now: () => 5 })).skipped, 'access expired');
  const part = mk(items, {}, { readLevel: 'part', filter: { never: { keywords: ['salary'] } } });
  const r = await nd.sync({ source: part, ...ctxOf(w, items) });
  assert.equal(r.created, 1);
  assert.equal(items.byExternal(part.id, 'r1'), null);
});

test('check: previews the first 5 rows and lists the properties by type', async (t) => {
  const w = await world(t, Array.from({ length: 7 }, (_, i) => row(`r${i}`, `Row ${i}`, `2026-11-0${i + 1}T10:00:00.000Z`)));
  const items = store();
  const c = await nd.check(ctxOf(w, items), { config: { databaseId: DB, mapping: MAP } });
  assert.equal(c.ok, true);
  assert.equal(c.title, 'Tasks');
  assert.equal(c.preview.length, 5);
  assert.equal(c.preview[0].due, '2026-12-05');
  assert.deepEqual(c.properties.find((p) => p.name === 'Owner'), { name: 'Owner', type: 'people' });
});
