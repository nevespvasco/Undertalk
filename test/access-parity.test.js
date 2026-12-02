'use strict';
// The grant questions, pinned. One world of sources (every read level × AI reach × MCP switch × active / paused / expired), each with items
// (own reach: none, local, ask, any) and a meeting, plus the odd cases (a meeting with no source, ids that do not exist, an unknown kind).
// Every question the app asks about it is answered by Access (src/access/index.js) and compared with the table in
// test/fixtures/access-parity.txt. The table was written from the separate checks the app used before Access existed
// (docs/adr/0028-access-module.md), so that refactor changed no answer: change one only on purpose, and say so in the commit.
//
//   WRITE_ACCESS_PARITY=1 node --test test/access-parity.test.js   writes the table again (only for a decision to change an answer)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');

const TABLE = path.join(__dirname, 'fixtures', 'access-parity.txt');
const LEVELS = ['none', 'metadata', 'part', 'all'], REACH = ['local', 'ask', 'any'], STATES = ['on', 'paused', 'expired'];
const OVERRIDES = ['none', 'local', 'ask', 'any'];
const LLM = { local: 'http://127.0.0.1:11434/v1', remote: 'https://api.example.com/v1' };

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

// The questions, through the Access the app is built with.
const checks = (app) => {
  const { access } = app;
  return {
    ai: (kind, id) => access.may('ai.remote', kind, id),
    mcp: (kind, id) => access.may('mcp', kind, id),
    shared: (noteId) => access.may('ai.remote', 'note', noteId) && access.may('mcp', 'note', noteId),
    exportOk: (noteId) => access.may('export', 'note', noteId),
    visible: (sid) => access.visible(sid),
    readBody: (sid) => access.may('read.body', 'source', sid),
    act: (kind, args) => access.mayAct(kind, args),
  };
};

function buildWorld(app) {
  const w = { sources: [], note: {}, item: {}, orphan: null };
  for (const level of LEVELS) for (const reach of REACH) for (const mcp of [0, 1]) for (const state of STATES) {
    const id = `s-${level}-${reach}-m${mcp}-${state}`;
    app.items.addSource({ id, kind: 'linear', name: id, mode: 'copy', config: {}, grant: { readLevel: level, aiReach: reach, mcp: !!mcp, actions: ['linear.issue'], ...(state === 'expired' ? { expiresAt: Date.now() - 60_000 } : {}) } });
    if (state === 'paused') app.items.updateSource(id, { enabled: false });
    w.sources.push(id);
    w.item[id] = {};
    for (const ov of OVERRIDES) {
      const it = app.items.upsert(id, { externalId: `ov-${ov}`, kind: 'document', title: `${id} ${ov}`, text: 'x' }).item;
      if (ov !== 'none') app.items.setItemReach(it.id, ov);
      w.item[id][ov] = it.id;
    }
    const note = app.notes.create({ title: id });
    app.items.upsert(id, { externalId: 'meeting', kind: 'meeting', title: id, noteId: note.id });
    w.note[id] = note.id;
  }
  w.orphan = app.notes.create({ title: 'no source' }).id;
  const grant = (actions) => ({ readLevel: 'all', aiReach: 'any', actions });
  app.items.addSource({ id: 'g-allow', kind: 'gmail', name: 'g-allow', mode: 'copy', config: {}, grant: grant(['gmail.draft']) });
  app.items.addSource({ id: 'g-deny', kind: 'gmail', name: 'g-deny', mode: 'copy', config: {}, grant: grant([]) });
  app.items.addSource({ id: 'sl-deny', kind: 'slack', name: 'sl-deny', mode: 'copy', config: {}, grant: grant([]) });
  return w;
}

// every question, as { key: 0 | 1 }
function answers(app, w, c) {
  const out = {};
  const put = (k, v) => { out[k] = v ? 1 : 0; };
  for (const L of Object.keys(LLM)) {
    app.settings.update({ llm: { baseUrl: LLM[L] } });
    for (const s of w.sources) {
      put(`ai/note/${s}/${L}`, c.ai('note', w.note[s]));
      put(`shared/${s}/${L}`, c.shared(w.note[s]));
      for (const ov of OVERRIDES) put(`ai/item/${s}/${ov}/${L}`, c.ai('item', w.item[s][ov]));
    }
    put(`ai/note/orphan/${L}`, c.ai('note', w.orphan));
    put(`ai/note/missing/${L}`, c.ai('note', 'note-missing'));
    put(`ai/item/missing/${L}`, c.ai('item', 'item-missing'));
    put(`ai/thing/${L}`, c.ai('thing', 'x'));
    put(`shared/orphan/${L}`, c.shared(w.orphan));
    put(`shared/missing/${L}`, c.shared('note-missing'));
  }
  for (const s of w.sources) {
    put(`mcp/note/${s}`, c.mcp('note', w.note[s]));
    put(`export/${s}`, c.exportOk(w.note[s]));
    put(`visible/${s}`, c.visible(s));
    put(`readBody/${s}`, c.readBody(s));
    put(`act/linear.issue/${s}`, c.act('linear.issue', { sourceId: s }));
    for (const ov of OVERRIDES) put(`mcp/item/${s}/${ov}`, c.mcp('item', w.item[s][ov]));
  }
  put('mcp/note/orphan', c.mcp('note', w.orphan));
  put('mcp/note/missing', c.mcp('note', 'note-missing'));
  put('mcp/item/missing', c.mcp('item', 'item-missing'));
  put('mcp/thing', c.mcp('thing', 'x'));
  put('export/orphan', c.exportOk(w.orphan));
  put('export/missing', c.exportOk('note-missing'));
  put('visible/missing', c.visible('source-missing'));
  put('visible/null', c.visible(null));
  put('readBody/missing', c.readBody('source-missing'));
  put('readBody/null', c.readBody(null));
  put('act/linear.issue/none', c.act('linear.issue', {}));
  put('act/linear.issue/missing-source', c.act('linear.issue', { sourceId: 'source-missing' }));
  put('act/gmail.draft/g-allow', c.act('gmail.draft', { sourceId: 'g-allow' }));
  put('act/gmail.draft/g-deny', c.act('gmail.draft', { sourceId: 'g-deny' }));
  put('act/gmail.draft/none', c.act('gmail.draft', {}));
  put('act/slack.post/none', c.act('slack.post', {}));
  put('act/slack.post/sl-deny', c.act('slack.post', { sourceId: 'sl-deny' }));
  put('act/unknown.thing/none', c.act('unknown.thing', {}));
  put('act/empty-kind/none', c.act('', {}));
  return out;
}

const render = (a) => Object.keys(a).sort().map((k) => `${k}=${a[k]}`).join('\n') + '\n';
const parseTable = (text) => Object.fromEntries(text.split('\n').filter(Boolean).map((l) => { const i = l.lastIndexOf('='); return [l.slice(0, i), Number(l.slice(i + 1))]; }));

test('every grant question has the answer it always had', async (t) => {
  const dataDir = tmpDir('wb-parity-', t);
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => app.close());
  await app.ready;
  await app.runner.stop();
  const w = buildWorld(app);
  const got = answers(app, w, checks(app));
  if (process.env.WRITE_ACCESS_PARITY === '1') { fs.writeFileSync(TABLE, render(got)); return; }
  const want = parseTable(fs.readFileSync(TABLE, 'utf8'));
  const wrong = Object.keys({ ...want, ...got }).filter((k) => want[k] !== got[k]).map((k) => `${k}: expected ${want[k]}, got ${got[k]}`);
  assert.deepEqual(wrong.slice(0, 25), [], `${wrong.length} answers differ`);
  // the app's own shortcut for "may this go to the AI server?" is the same question
  assert.equal(app.mayShare('note', w.orphan), app.access.may('ai.remote', 'note', w.orphan));
  const ones = Object.values(want).filter(Boolean).length;
  assert.ok(ones > 200 && ones < Object.keys(want).length - 200, 'the table must hold both yes and no answers in numbers');
});
