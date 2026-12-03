'use strict';
// The same task from two sources shows once, and it can be split again (specs/task-dedup/spec.md, docs/adr/0013-task-dedup.md).
// Certain links (a task shares an issue link with another, or points at an issue Undertalk has read) apply by themselves; uncertain
// pairs (alike words, same owner, close dates) are only proposed in the Inbox. Nothing is ever deleted: the merge is a view.
const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/core/db');
const { ItemStore } = require('../src/items/store');
const { Tasks, promiseAdapter, obsidianAdapter } = require('../src/brain/tasks');
const { refOf, refsIn, similar } = require('../src/brain/task-links');
const { Inbox } = require('../src/brain/inbox');

const DAY = 86400_000;
const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime();
const fake = (id, list) => ({ id, label: id[0].toUpperCase() + id.slice(1), collect: () => list.map((x) => ({ ...x })) });
const tk = (o = {}) => ({ ref: 'a', title: 'Send the deck', dueAt: null, owner: 'me', shareable: true, ...o });
const LINEAR = 'https://linear.app/acme/issue/ABC-12/send-the-deck';
const GH = 'https://github.com/acme/site/issues/7';

function mk(adapters, { bus = null } = {}) {
  const db = open(':memory:');
  const items = new ItemStore(db);
  const tasks = new Tasks({ db, adapters, now: () => NOW, bus });
  return { db, items, tasks };
}
const issue = (items, kind, externalId, uri, state, title = 'Issue') => {
  const src = items.sources().find((s) => s.kind === kind) || items.addSource({ kind, name: kind, mode: 'copy', config: {}, grant: { readLevel: 'all', aiReach: 'any' } });
  return items.upsert(src.id, { externalId, kind: 'issue', title, text: 'body', uri, occurredAt: NOW, metaInHash: true, meta: { state } }).item;
};

test('references: GitHub and Linear issue links are recognised however they are written; other links are not references', () => {
  assert.equal(refOf('https://github.com/Acme/Site/issues/7'), 'github:acme/site#7');
  assert.equal(refOf('https://github.com/acme/site/pull/7#issuecomment-1'), 'github:acme/site#7', 'a pull request is the same number space');
  assert.equal(refOf(LINEAR), 'linear:ABC-12');
  assert.equal(refOf('https://example.com/a'), null);
  assert.deepEqual(refsIn(`Do it, see ${LINEAR}) and also ${GH}. Not ${'https://example.com/x'}`), ['linear:ABC-12', 'github:acme/site#7']);
});

test('alike: the same words in another order and with other small words are alike; different work is not', () => {
  assert.ok(similar('Send the deck to Ana', 'send Ana the deck') >= 0.6);
  assert.ok(similar('Prepare the Q4 budget review', 'Q4 budget review prep') >= 0.5);
  assert.ok(similar('Send the deck to Ana', 'Book the room for Monday') < 0.3);
  assert.equal(similar('', 'x'), 0);
});

test('certain: two tasks that point at the same issue show once, with both sources, and "also in Linear" when the issue was read', () => {
  const { items, tasks } = mk([]);
  issue(items, 'linear', 'ABC-12', LINEAR, 'In Progress');
  tasks.register(fake('promise', [tk({ ref: 'p1', title: 'Send the deck', refs: [LINEAR], href: '#/promises' })]));
  tasks.register(fake('obsidian', [tk({ ref: 'o1', title: 'deck for Ana (ABC-12)', refs: [LINEAR], href: '#/documents/x' })]));
  const list = tasks.list();
  assert.equal(list.length, 1, 'one task');
  const [t] = list;
  assert.equal(t.source, 'promise', 'Undertalk\'s own comes first');
  assert.deepEqual(t.merged.members.map((m) => m.source), ['promise', 'obsidian']);
  assert.deepEqual(t.merged.also.map((a) => [a.label, a.href]), [['Linear', LINEAR]]);
  assert.equal(t.merged.members[1].why, 'link', 'it says why they are one');
  assert.equal(tasks.list({ merge: false }).length, 2, 'both still exist underneath');
});

test('certain: a vault task that holds a GitHub issue link is "also in GitHub"; the issue closed makes the task done, in GitHub', () => {
  const { items, tasks } = mk([]);
  issue(items, 'github', 'acme/site#7', GH, 'open');
  tasks.register(fake('obsidian', [tk({ ref: 'o1', title: 'Fix the footer', refs: [GH] })]));
  assert.equal(tasks.list()[0].merged.also[0].label, 'GitHub');
  assert.equal(tasks.list()[0].status, 'open');
  issue(items, 'github', 'acme/site#7', GH, 'closed');
  const [t] = tasks.list({ status: 'done' });
  assert.equal(t.status, 'done');
  assert.equal(t.done.source, 'github');
  assert.equal(t.done.sourceLabel, 'GitHub');
  assert.equal(tasks.list({ status: 'open' }).length, 0);
});

test('a task that points at an issue Undertalk has not read is just that task', () => {
  const { tasks } = mk([fake('obsidian', [tk({ refs: [GH] })])]);
  const [t] = tasks.list();
  assert.equal(t.merged, undefined);
});

test('a promise exported to Linear knows its target: the action that made the issue links them', () => {
  const { db, items } = mk([]);
  issue(items, 'linear', 'ABC-12', LINEAR, 'Todo');
  const a = { id: 'as_1', text: 'Send the deck', quote: '', owner: { id: null, name: '' }, dueAt: null, state: 'accepted', decidedAt: NOW, noteId: null };
  const assertions = { db, meId: () => null, settings: { get: () => '' }, list: () => [a] };
  db.prepare("INSERT INTO assertions (id, kind, text, key, state, origin, occurred_at, created_at, updated_at) VALUES ('as_1', 'commitment', 'Send the deck', 'k', 'accepted', 'user', 1, 1, 1)").run();
  db.prepare("INSERT INTO actions (id, kind, title, args, state, assertion_id, result, created_at) VALUES ('ac_1', 'linear.issue', 't', '{}', 'done', 'as_1', ?, 1)").run(JSON.stringify({ identifier: 'ABC-12', url: LINEAR }));
  const tasks = new Tasks({ db, adapters: [promiseAdapter({ assertions })], now: () => NOW });
  const [t] = tasks.list();
  assert.equal(t.merged.also[0].label, 'Linear');
  assert.equal(t.merged.also[0].href, LINEAR);
});

test('proposals: alike words + same owner + close dates are offered; other owner, far dates, one source and other words are not', () => {
  const { tasks } = mk([
    fake('promise', [tk({ ref: 'a', title: 'Send the deck to Ana', dueAt: NOW + 2 * DAY }), tk({ ref: 'b', title: 'Book the room for Monday' }), tk({ ref: 'c', title: 'Send the budget to Ana', owner: 'Rui' }), tk({ ref: 'd', title: 'Send the deck to Ana again', dueAt: NOW + 2 * DAY })]),
    fake('obsidian', [tk({ ref: 'x', title: 'send Ana the deck', dueAt: NOW + 3 * DAY }), tk({ ref: 'y', title: 'Send the budget to Ana', owner: 'me', dueAt: NOW + 60 * DAY }), tk({ ref: 'z', title: 'Send the budget to Ana', dueAt: NOW + 2 * DAY })]),
  ]);
  const p = tasks.proposals();
  const pairs = p.map((x) => [x.a.key, x.b.key].sort().join(' '));
  assert.ok(pairs.includes('obsidian:x promise:a'));
  assert.ok(pairs.includes('obsidian:x promise:d'));
  assert.ok(!pairs.some((x) => x.includes('promise:b')), 'other words');
  assert.ok(!pairs.includes('obsidian:y promise:c') && !pairs.includes('obsidian:z promise:c'), 'another owner');
  assert.ok(!pairs.includes('promise:a promise:d'), 'two of one source are not a second source of the same task');
  assert.ok(!pairs.some((x) => x.includes('obsidian:y')), 'dates a long way apart');
  assert.ok(p[0].score >= 0.6);
  assert.ok(p.every((x) => x.a.title && x.b.title), 'both texts are there, to be shown side by side');
});

test('accepting a proposal merges it; rejecting is final; nothing is merged silently', () => {
  const { tasks } = mk([fake('promise', [tk({ ref: 'a', title: 'Send the deck to Ana' })]), fake('obsidian', [tk({ ref: 'x', title: 'send Ana the deck' })])]);
  assert.equal(tasks.list().length, 2, 'not merged by itself');
  const [p] = tasks.proposals();
  tasks.link(p.a.key, p.b.key);
  assert.equal(tasks.list().length, 1);
  assert.equal(tasks.list()[0].merged.members[1].why, 'you');
  assert.equal(tasks.proposals().length, 0);
  const second = mk([fake('promise', [tk({ ref: 'a', title: 'Send the deck to Ana' })]), fake('obsidian', [tk({ ref: 'x', title: 'send Ana the deck' })])]).tasks;
  const [q] = second.proposals();
  second.reject(q.a.key, q.b.key);
  assert.equal(second.list().length, 2);
  assert.equal(second.proposals().length, 0, 'not offered again');
});

test('unmerge restores both tasks exactly, for a link you accepted and for one that was certain', () => {
  const { tasks } = mk([
    fake('promise', [tk({ ref: 'a', title: 'Send the deck to Ana', dueAt: NOW + DAY, refs: [GH] }), tk({ ref: 'q', title: 'Other' })]),
    fake('obsidian', [tk({ ref: 'x', title: 'send Ana the deck', dueAt: NOW + 2 * DAY, refs: [GH] })]),
  ]);
  const before = tasks.list();
  assert.equal(before.length, 2, 'q, and the pair as one');
  const alone = tasks.list({ merge: false });
  assert.equal(alone.length, 3);
  const merged = before.find((t) => t.merged);
  tasks.unmerge(merged.merged.members[1].key);
  const after = tasks.list();
  assert.deepEqual(after.map((t) => t.key).sort(), ['obsidian:x', 'promise:a', 'promise:q']);
  assert.deepEqual(after, alone, 'exactly what each was by itself');
  assert.equal(tasks.list().length, 3, 'and it stays split on the next look');
  assert.equal(tasks.proposals().length, 0, 'and is not proposed again');
  tasks.link('promise:a', 'obsidian:x');
  assert.equal(tasks.list().length, 2, 'you can join them again');
});

test('done: when one source says done the merged task is done and says which; the other stays open underneath; unmerge shows it', () => {
  const state = { done: false };
  const { tasks } = mk([
    { id: 'promise', label: 'Promises', collect: () => [tk({ ref: 'a', title: 'Send the deck', refs: [GH] })] },
    { id: 'obsidian', label: 'Obsidian', collect: () => [tk({ ref: 'x', title: 'deck', refs: [GH], done: state.done, doneAt: NOW - 1000 })] },
  ]);
  assert.equal(tasks.list()[0].status, 'open');
  state.done = true;
  const [t] = tasks.list({ status: 'done' });
  assert.equal(t.status, 'done');
  assert.equal(t.done.source, 'obsidian');
  assert.equal(t.done.sourceLabel, 'Obsidian');
  assert.equal(t.merged.conflict, true, 'they disagree, and it says so');
  assert.equal(tasks.list({ status: 'open' }).length, 0);
  tasks.unmerge('obsidian:x');
  assert.deepEqual(tasks.list({ status: 'open' }).map((x) => x.key), ['promise:a']);
  assert.deepEqual(tasks.list({ status: 'done' }).map((x) => x.key), ['obsidian:x']);
});

test('both open, or both done, is no conflict; a tick on the merged task acts on its first member only', () => {
  const closed = [];
  const { tasks } = mk([
    { id: 'promise', label: 'Promises', collect: () => [tk({ ref: 'a', refs: [GH] })], complete: (t) => closed.push(t.key) },
    fake('obsidian', [tk({ ref: 'x', refs: [GH] })]),
  ]);
  assert.equal(tasks.list()[0].merged.conflict, false);
  tasks.done('promise:a');
  assert.deepEqual(closed, ['promise:a']);
  assert.equal(tasks.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE key = 'obsidian:x'").get().n, 0, 'nothing was written for the other');
});

test('what is private stays private: a member that may not be shared is not named to MCP, and "also in" is only for the app\'s own screen', () => {
  const { items, tasks } = mk([]);
  issue(items, 'github', 'acme/site#7', GH, 'open');
  tasks.register(fake('promise', [tk({ ref: 'a', title: 'Fix the footer', refs: [GH], shareable: true })]));
  tasks.register(fake('obsidian', [tk({ ref: 'x', title: 'secret plan: fix the footer', refs: [GH], shareable: false })]));
  const mcp = tasks.list({ audience: 'mcp' });
  assert.equal(mcp.length, 1);
  assert.equal(mcp[0].merged, undefined, 'a private member and the issue are not mentioned');
  assert.doesNotMatch(JSON.stringify(mcp), /secret plan|github\.com/);
  const ui = tasks.list();
  assert.equal(ui[0].merged.members.length, 2);
  assert.equal(tasks.list({ audience: 'ai-remote' }).length, 1);
});

test('a source that goes away leaves the link dormant, not wrong; filters see every member', () => {
  const list = [tk({ ref: 'x', title: 'send Ana the deck' })];
  const { tasks } = mk([fake('promise', [tk({ ref: 'a', title: 'Send the deck to Ana' })]), { id: 'obsidian', label: 'Obsidian', collect: () => list.map((x) => ({ ...x })) }]);
  const [p] = tasks.proposals();
  tasks.link(p.a.key, p.b.key);
  assert.equal(tasks.list({ source: 'obsidian' }).length, 1, 'a filter by either source finds it');
  assert.equal(tasks.list({ query: 'send ana' }).length, 1);
  list.length = 0;
  const [only] = tasks.list();
  assert.equal(only.key, 'promise:a');
  assert.equal(only.merged, undefined);
});

test('the Inbox offers uncertain pairs with both texts and counts them', () => {
  const { db, items, tasks } = mk([fake('promise', [tk({ ref: 'a', title: 'Send the deck to Ana' })]), fake('obsidian', [tk({ ref: 'x', title: 'send Ana the deck' })])]);
  const inbox = new Inbox({ notes: { get: () => null }, assertions: { list: () => [], open: () => ({ overdueMine: [], overdueTheirs: [] }) }, entities: { proposals: () => [] }, reminders: { pending: () => [] }, tasks, db, items, now: () => NOW });
  const cards = inbox.cards().filter((c) => c.type === 'same-task');
  assert.equal(cards.length, 1);
  assert.deepEqual([cards[0].a.title, cards[0].b.title].sort(), ['Send the deck to Ana', 'send Ana the deck']);
  assert.equal(inbox.counts().sameTask, 1);
  tasks.link(cards[0].a.key, cards[0].b.key);
  assert.equal(inbox.cards().filter((c) => c.type === 'same-task').length, 0);
});

test('a real vault task and a real GitHub issue item come together', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { FolderConnector } = require('../src/connectors/folder');
  const { tmpDir } = require('./helpers');
  const root = tmpDir('wb-link-vault-');
  fs.writeFileSync(path.join(root, 'plan.md'), `- [ ] Fix the footer ${GH}\n- [ ] Call Rui\n`);
  const db = open(':memory:');
  const items = new ItemStore(db);
  const vault = items.addSource({ kind: 'obsidian', name: 'Vault', config: { path: root }, grant: { readLevel: 'all', aiReach: 'any', mcp: true } });
  await new FolderConnector({ source: vault, items }).scan();
  issue(items, 'github', 'acme/site#7', GH, 'open');
  const tasks = new Tasks({ db, adapters: [obsidianAdapter({ items, access: accessFor(db, { items }) })], now: () => NOW });
  const list = tasks.list();
  assert.equal(list.length, 2);
  assert.equal(list.find((t) => t.title.startsWith('Fix the footer')).merged.also[0].label, 'GitHub');
  assert.equal(list.find((t) => t.title === 'Call Rui').merged, undefined);
});

// ---- the real app: routes ----
const fs2 = require('node:fs');
const path2 = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir: tmp2, ROOT, accessFor } = require('./helpers');
const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

test('routes: a proposal in the Inbox, accepting it, the merged task, splitting it', async (t) => {
  const dataDir = tmp2('wb-links-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  const srv = createServer(app, { uiDir: path2.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => { srv.close(); app.close(); fs2.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  const call = async (m, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  app.settings.update({ userName: 'Vasco' });
  app.assertions.add({ kind: 'commitment', text: 'Send the deck to Ana', owner: 'Vasco', origin: 'user' });
  app.tasks.register(fake('obsidian', [tk({ ref: 'x', title: 'send Ana the deck' })]));
  const card = (await call('GET', '/api/inbox')).body.cards.find((c) => c.type === 'same-task');
  assert.ok(card, 'proposed');
  assert.equal((await call('GET', '/api/tasks')).body.tasks.length, 2);
  const ok = await call('POST', '/api/task-links', { a: card.a.key, b: card.b.key, decision: 'accept' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const merged = (await call('GET', '/api/tasks')).body.tasks;
  assert.equal(merged.length, 1);
  assert.equal(merged[0].merged.members.length, 2);
  const split = await call('POST', `/api/tasks/${encodeURIComponent(merged[0].merged.members[1].key)}/unmerge`);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.equal((await call('GET', '/api/tasks')).body.tasks.length, 2);
  assert.equal((await call('POST', '/api/task-links', { a: 'x', b: 'y', decision: 'maybe' })).status, 400);
  assert.equal((await call('POST', '/api/task-links', { a: 'nope:1', b: 'nope:2', decision: 'accept' })).status, 404);
});

// ---- proposals(): the same answer as the straightforward pair loop it replaced (only faster) ----
test('proposals gives exactly what the plain pair loop gives, in the same order, over random task lists', () => {
  const { TaskLinks, fold, CLOSE_DAYS, MIN_SCORE, DAY: DAY_MS } = require('../src/brain/task-links');
  const oldProposals = function (limit = 5) { // the loop as it was before it was hoisted
    const rows = this.list({ status: 'open' }).slice(0, 300);
    const stored = this.links.stored();
    const keysOf = (r) => (r.merged?.members || [r]).map((m) => m.key);
    const sourcesOf = (r) => new Set((r.merged?.members || [r]).map((m) => m.source));
    const side = (r) => ({ key: r.key, title: r.title, source: r.source, sourceLabel: this.label(r.source), dueAt: r.dueAt, href: r.href });
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i], b = rows[j];
        if (fold(a.owner || '') !== fold(b.owner || '')) continue;
        if (a.dueAt != null && b.dueAt != null && Math.abs(a.dueAt - b.dueAt) > CLOSE_DAYS * DAY_MS) continue;
        const sa = sourcesOf(a);
        if ([...sourcesOf(b)].some((x) => sa.has(x))) continue;
        if (keysOf(a).some((x) => keysOf(b).some((y) => this.links.verdict(stored, x, y) === 'rejected'))) continue;
        const score = similar(a.title, b.title);
        if (score >= MIN_SCORE) out.push({ id: `${a.key}|${b.key}`, a: side(a), b: side(b), score: Math.round(score * 100) / 100 });
      }
    }
    return out.sort((x, y) => y.score - x.score).slice(0, limit);
  };
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  const pick = (a) => a[rnd(a.length)];
  const WORDS = ['send', 'the', 'deck', 'to', 'Ana', 'review', 'contract', 'enviar', 'o', 'relatório', 'à', 'equipa', 'budget', 'plan', 'planning', 'call', 'João', 'fix', 'login', 'bug', 'ship', 'release', 'notes'];
  const OWNERS = ['me', 'Me', 'ana', 'Ána', 'João', 'joao', '', null, undefined];
  const SOURCES = ['promise', 'obsidian', 'github', 'linear'];
  let found = 0;
  for (let round = 0; round < 40; round++) {
    const n = 5 + rnd(60);
    const rows = [];
    for (let i = 0; i < n; i++) {
      const source = pick(SOURCES);
      const title = Array.from({ length: 1 + rnd(5) }, () => pick(WORDS)).join(' ');
      const r = { key: `${source}:${i}`, source, title, owner: pick(OWNERS), dueAt: pick([null, null, NOW, NOW + DAY, NOW + 30 * DAY]), href: null };
      if (rnd(5) === 0) { const other = pick(SOURCES); r.merged = { members: [{ key: r.key, source }, { key: `${other}:m${i}`, source: other }] }; }
      rows.push(r);
    }
    const stored = new Map();
    for (let k = 0; k < 6; k++) { const a = pick(rows), b = pick(rows); if (a !== b) stored.set([a.key, b.key].sort().join('\n'), 'rejected'); }
    const links = { stored: () => stored, verdict: TaskLinks.prototype.verdict.bind({ pair: TaskLinks.prototype.pair }) };
    const self = { list: () => rows, links, label: (s) => s.toUpperCase() };
    const limit = 1 + rnd(10);
    const want = oldProposals.call(self, limit);
    found += want.length;
    assert.deepEqual(Tasks.prototype.proposals.call(self, limit), want, `round ${round}`);
  }
  assert.ok(found > 20, `the random lists must hold proposals to compare (${found})`);
});
