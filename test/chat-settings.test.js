'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cs = require('../src/core/chat-settings');
const { DEFAULTS, validateSetting } = require('../src/core/settings');

// a stand-in for Settings: all() and update(), validating like the real one
function fakeSettings(over = {}) {
  let all = structuredClone({ ...DEFAULTS, ...over });
  const calls = [];
  return {
    calls, all: () => structuredClone(all),
    update(patch) {
      for (const [k, v] of Object.entries(patch)) { const next = typeof v === 'object' && !Array.isArray(v) ? { ...all[k], ...v } : v; validateSetting(k, next); all[k] = next; }
      calls.push(patch);
    },
  };
}
const m = (q) => { const r = cs.match(q); return r?.entry ? [r.entry.key, r.value] : r; };

test('every catalogue key is a real setting and every enum value is valid', () => {
  for (const e of cs.CATALOGUE) {
    const [a, b] = e.key.split('.');
    assert.ok(a in DEFAULTS && (b === undefined || b in DEFAULTS[a]), `${e.key} is not a setting`);
    assert.ok(cs.CATALOGUE.filter((x) => x.key === e.key).length === 1, `${e.key} twice`);
    if (e.tier === 'redirect' || e.type !== 'enum') continue;
    for (const v of Object.keys(e.values)) {
      const patch = b === undefined ? v : { ...DEFAULTS[a], [b]: v };
      assert.doesNotThrow(() => validateSetting(a, patch), `${e.key}=${v}`);
    }
  }
});

test('English and Portuguese phrasings find the setting and the value', () => {
  assert.deepEqual(m('enable Translate meetings'), ['translation.enabled', true]);
  assert.deepEqual(m('Please turn on translation'), ['translation.enabled', true]);
  assert.deepEqual(m('ativar tradução'), ['translation.enabled', true]);
  assert.deepEqual(m('desativa o assistente'), ['assistant.enabled', false]);
  assert.deepEqual(m('use dark mode'), ['theme', 'dark']);
  assert.deepEqual(m('mudar para modo escuro'), ['theme', 'dark']);
  assert.deepEqual(m('turn off the floating recorder'), ['floatingRecorder', 'off']);
  assert.deepEqual(m('set the floating recorder to always'), ['floatingRecorder', 'always']);
  assert.deepEqual(m('set noise suppression to off'), ['micNoiseSuppression', 'off']);
  assert.deepEqual(m('can you disable echo cancellation?'), ['echoCancel', false]);
});

test('sentences about content are not settings requests', () => {
  for (const q of ['What did we decide about translation?', 'Summarise the last meeting', 'use the translation of yesterday’s meeting to write a summary',
    'Show me the dictation notes', 'stop recording', 'who talked about the assistant']) assert.equal(cs.match(q), null, q);
});

test('a how-to question gets the path and changes nothing', async () => {
  const s = fakeSettings();
  const r = await cs.handle('how do I enable translate meetings', { settings: s });
  assert.match(r.reply, /Settings → AI → Translation/);
  assert.equal(r.source.href, '#/settings/translation?find=Translate%20meetings');
  assert.equal(s.calls.length, 0);
});

test('a safe setting is applied and can be undone from what the reply carries', async () => {
  const s = fakeSettings();
  const r = await cs.handle('turn on the teleprompter', { settings: s });
  assert.equal(s.all().teleprompter.enabled, true);
  assert.deepEqual([r.source.applied, r.source.previous, r.source.value, r.source.key], [true, false, true, 'teleprompter.enabled']);
  const again = await cs.handle('turn on the teleprompter', { settings: s });
  assert.match(again.reply, /already on/);
  assert.equal(s.calls.length, 1);
});

test('a setting that needs a language says so after it is turned on', async () => {
  const s = fakeSettings();
  const r = await cs.handle('enable translate meetings', { settings: s });
  assert.equal(s.all().translation.enabled, true);
  assert.match(r.reply, /No language is chosen/);
  assert.match(r.reply, /Settings → AI → Translation → Languages/);
  const s2 = fakeSettings({ translation: { ...DEFAULTS.translation, targets: ['en'] } });
  assert.doesNotMatch((await cs.handle('enable translate meetings', { settings: s2 })).reply, /No language/);
});

test('settings that send content to an AI server are not turned on when it is not this computer', async () => {
  const s = fakeSettings({ llm: { ...DEFAULTS.llm, baseUrl: 'https://api.example.com/v1' } });
  const r = await cs.handle('enable translate meetings', { settings: s });
  assert.equal(s.calls.length, 0);
  assert.match(r.reply, /not on this computer/);
  assert.ok(r.source.redirect);
  // turning one off is always allowed
  const on = fakeSettings({ llm: { ...DEFAULTS.llm, baseUrl: 'https://api.example.com/v1' }, translation: { ...DEFAULTS.translation, enabled: true } });
  await cs.handle('disable translation', { settings: on });
  assert.equal(on.all().translation.enabled, false);
});

test('privacy-sensitive settings, keys and connectors are never changed from chat', async () => {
  for (const q of ['enable auto remote ai', 'turn on learn voices', 'use OpenAI as my AI', 'set the backup folder', 'turn on auto record', 'turn on mcp', 'enable browser extension', 'disable retention']) {
    const s = fakeSettings();
    const r = await cs.handle(q, { settings: s });
    assert.equal(s.calls.length, 0, q);
    assert.ok(r?.source?.redirect && /Settings|Setup/.test(r.reply), q);
  }
  const g = await cs.handle('connect Google', { settings: fakeSettings() });
  assert.equal(g.source.href, '#/integrations?open=google');
  assert.match(g.reply, /Setup → Integrations → Google/);
  assert.equal((await cs.handle('set up slack', { settings: fakeSettings() })).source.href, '#/sources');
});

test('a setting the organisation fixed answers with where to look, not a crash', async () => {
  const s = fakeSettings();
  s.update = () => { throw new Error('teleprompter is managed by your organisation and cannot be changed'); };
  const r = await cs.handle('turn on the teleprompter', { settings: s });
  assert.match(r.reply, /managed by your organisation/);
  assert.ok(r.source.redirect);
});

test('two settings with the same name ask which one', async () => {
  const r = cs.apply({ ambiguous: [cs.CATALOGUE.find((e) => e.key === 'echoDedupe'), cs.CATALOGUE.find((e) => e.key === 'echoCancel')] }, fakeSettings());
  assert.match(r.reply, /not sure which/);
  assert.equal(r.source, null);
});

test('the AI is only asked when the sentence looks like a settings request, and its pick is checked', async () => {
  const s = fakeSettings();
  const asked = [];
  const reply = (text) => async (messages) => { asked.push(messages); return text; };
  // a valid pick
  let r = await cs.handle('turn on that thing that shows words early', { settings: s, complete: reply('{"key":"liveDraft","value":false}') });
  assert.equal(s.all().liveDraft, false);
  assert.ok(r.source.applied);
  assert.ok(!/meeting|mail/i.test(asked[0][1].content), 'only the sentence goes to the AI');
  // an invented key, a redirect key, a wrong type and a wrong enum value do nothing
  for (const bad of ['{"key":"llm.apiKey","value":"x"}', '{"key":"llm.provider","value":"openai"}', '{"key":"liveDraft","value":"yes"}', '{"key":"theme","value":"purple"}', '{"key":null}', 'no json']) {
    const t = fakeSettings();
    assert.equal(await cs.handle('turn off that thing that shows words early', { settings: t, complete: reply(bad) }), null, bad);
    assert.equal(t.calls.length, 0);
  }
  // a question about content never reaches the AI
  asked.length = 0;
  assert.equal(await cs.handle('What did we decide this week?', { settings: s, complete: reply('{"key":"theme","value":"dark"}') }), null);
  assert.equal(asked.length, 0);
  // an AI that fails leaves the normal chat to answer
  assert.equal(await cs.handle('turn on that thing that shows words early', { settings: s, complete: async () => { throw new Error('down'); } }), null);
});
