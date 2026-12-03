'use strict';
// "What happened" on the Access page: the log can be searched (operation, detail, source name) and read page by page (docs/access.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/core/db');
const { AccessLog } = require('../src/access/log');

function setup() {
  const db = open(':memory:');
  db.prepare("INSERT INTO sources (id, kind, name, created_at, updated_at) VALUES ('s1', 'gmail', 'Gmail work', 1, 1), ('s2', 'slack', 'Slack team', 1, 1)").run();
  let t = 1000;
  const log = new AccessLog(db, { now: () => t++ });
  return { db, log };
}

test('list(): newest first, as before', () => {
  const { log } = setup();
  log.add({ op: 'web.search', detail: 'brave: 5 results' });
  log.add({ op: 'web.fetch', detail: 'meetup.com: ok' });
  assert.deepEqual(log.list().map((l) => l.op), ['web.fetch', 'web.search']);
});

test('list({ q }): every word must appear in the operation, the detail or the source name', () => {
  const { log } = setup();
  log.add({ op: 'web.search', detail: 'brave: 5 results' });
  log.add({ op: 'web.fetch', detail: 'meetup.com: ok' });
  log.add({ sourceId: 's1', op: 'live.search', detail: 'newer_than:90d' });
  log.add({ sourceId: 's2', op: 'action.run', detail: 'slack.post done' });
  assert.deepEqual(log.list({ q: 'meetup' }).map((l) => l.op), ['web.fetch'], 'in the detail');
  assert.deepEqual(log.list({ q: 'web.search' }).map((l) => l.op), ['web.search'], 'in the operation');
  assert.deepEqual(log.list({ q: 'GMAIL' }).map((l) => l.op), ['live.search'], 'in the name of the source, any case');
  assert.deepEqual(log.list({ q: 'live search' }).map((l) => l.op), ['live.search'], 'two words, each anywhere');
  assert.deepEqual(log.list({ q: 'slack nothing' }), [], 'a word that is nowhere: nothing');
  assert.equal(log.list({ q: '   ' }).length, 4, 'blank words: everything');
});

test('list({ q }): % and _ are ordinary characters, and a quote cannot break the query', () => {
  const { log } = setup();
  log.add({ op: 'web.search', detail: '100% sure' });
  log.add({ op: 'web.search', detail: 'a_b' });
  log.add({ op: 'web.search', detail: 'axb' });
  assert.equal(log.list({ q: '%' }).length, 1);
  assert.deepEqual(log.list({ q: 'a_b' }).map((l) => l.detail), ['a_b']);
  assert.deepEqual(log.list({ q: "' OR 1=1 --" }), []);
});

test('list({ before }): the page after the last id seen, with the search kept', () => {
  const { log } = setup();
  for (let i = 0; i < 5; i++) log.add({ op: 'web.search', detail: `n${i}` });
  log.add({ op: 'web.fetch', detail: 'other' });
  const first = log.list({ limit: 2 });
  assert.deepEqual(first.map((l) => l.detail), ['other', 'n4']);
  const next = log.list({ limit: 2, before: first[first.length - 1].id });
  assert.deepEqual(next.map((l) => l.detail), ['n3', 'n2']);
  assert.deepEqual(log.list({ limit: 10, q: 'web.search', before: next[1].id }).map((l) => l.detail), ['n1', 'n0']);
});

test('list({ sourceId }) still filters by source, and combines with a search', () => {
  const { log } = setup();
  log.add({ sourceId: 's1', op: 'live.search' });
  log.add({ sourceId: 's2', op: 'live.search' });
  assert.equal(log.list({ sourceId: 's1' }).length, 1);
  assert.equal(log.list({ sourceId: 's1', q: 'slack' }).length, 0);
});
