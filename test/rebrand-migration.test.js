'use strict';
// The move from WhisperBrain (the app's name until 0.9.0) to Undertalk: the data folder, the database files, the server's folder,
// and the saved secrets sealed again under the new keystore name. docs/rebrand.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { renameLegacyDb, moveAppData, profileInUse, serverDataDir, DB_FILE } = require('../src/core/data-files');
const { resealLegacySecrets, openWithHelper, FLAG } = require('../electron/legacy-secrets');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ut-move-'));

test('the database and the files next to it take the new name, once, and never over an existing one', () => {
  const dir = tmp();
  for (const f of ['whisperbrain.sqlite', 'whisperbrain.sqlite-wal', 'whisperbrain.sqlite.before-v31', 'other.txt']) fs.writeFileSync(path.join(dir, f), f);
  assert.deepEqual(renameLegacyDb(dir).sort(), ['whisperbrain.sqlite', 'whisperbrain.sqlite-wal', 'whisperbrain.sqlite.before-v31']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['other.txt', 'undertalk.sqlite', 'undertalk.sqlite-wal', 'undertalk.sqlite.before-v31']);
  assert.equal(fs.readFileSync(path.join(dir, DB_FILE), 'utf8'), 'whisperbrain.sqlite');
  fs.writeFileSync(path.join(dir, 'whisperbrain.sqlite'), 'older copy');
  assert.deepEqual(renameLegacyDb(dir), [], 'an undertalk.sqlite is there: nothing is touched');
  assert.equal(fs.readFileSync(path.join(dir, DB_FILE), 'utf8'), 'whisperbrain.sqlite');
});

test('the app data folder moves from WhisperBrain to Undertalk, unless WhisperBrain is still running from it', () => {
  const appData = tmp();
  assert.deepEqual(moveAppData(appData), { dir: path.join(appData, 'Undertalk'), moved: false, busy: false }, 'a new install');
  fs.mkdirSync(path.join(appData, 'WhisperBrain'));
  fs.writeFileSync(path.join(appData, 'WhisperBrain', 'x'), '1');
  assert.deepEqual(moveAppData(appData, { inUse: () => true }), { dir: path.join(appData, 'WhisperBrain'), moved: false, busy: true });
  assert.deepEqual(moveAppData(appData, { inUse: () => false }), { dir: path.join(appData, 'Undertalk'), moved: true, busy: false });
  assert.equal(fs.readFileSync(path.join(appData, 'Undertalk', 'x'), 'utf8'), '1');
  fs.mkdirSync(path.join(appData, 'WhisperBrain'));
  assert.equal(moveAppData(appData, { inUse: () => false }).moved, false, 'both exist (a downgrade and back): Undertalk is used as it is');
});

test('a running copy is recognised by its SingletonLock', () => {
  const dir = tmp();
  assert.equal(profileInUse(dir), false, 'no lock');
  fs.symlinkSync('box-123', path.join(dir, 'SingletonLock'));
  assert.equal(profileInUse(dir, { hostname: 'box', alive: (pid) => pid === 123 }), true);
  assert.equal(profileInUse(dir, { hostname: 'box', alive: () => false }), false, 'a stale lock from a crash');
  assert.equal(profileInUse(dir, { hostname: 'other', alive: () => false }), true, 'held from another machine');
});

test("the headless server's folder: the variables first, then ~/.local/share/undertalk, moved from whisperbrain", () => {
  const home = tmp();
  assert.equal(serverDataDir({ UNDERTALK_DATA: '/a', WHISPERBRAIN_DATA: '/b' }, { home }), '/a');
  assert.equal(serverDataDir({ WHISPERBRAIN_DATA: '/b' }, { home }), '/b');
  fs.mkdirSync(path.join(home, '.local', 'share', 'whisperbrain'), { recursive: true });
  assert.equal(serverDataDir({}, { home }), path.join(home, '.local', 'share', 'undertalk'));
  assert.ok(fs.existsSync(path.join(home, '.local', 'share', 'undertalk')) && !fs.existsSync(path.join(home, '.local', 'share', 'whisperbrain')));
});

// A stand-in keystore: "sealing" under a name is base64 of name:text, and only that name opens it.
const keystore = (name) => ({
  open: async (buf) => { const s = buf.toString(); if (!s.startsWith(`${name}:`)) throw new Error('wrong key'); return s.slice(name.length + 1); },
  seal: async (text) => Buffer.from(`${name}:${text}`),
});
const sealed = (name, text) => 'wbs1:' + Buffer.from(`${name}:${text}`).toString('base64');

test('secrets sealed under the old name are sealed again under the new one; the rest is left as it was', async () => {
  const file = path.join(tmp(), DB_FILE);
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const ins = db.prepare('INSERT INTO settings VALUES (?, ?)');
  ins.run('llm', JSON.stringify({ apiKey: sealed('WhisperBrain', 'sk-1'), model: 'x' }));
  ins.run('webhooks', JSON.stringify([{ url: 'https://h', secret: sealed('WhisperBrain', 'hook') }, { secret: sealed('Undertalk', 'already') }]));
  ins.run('notion', JSON.stringify({ token: sealed('Elsewhere', 'lost') }));
  ins.run('theme', JSON.stringify('dark'));
  db.close();

  const legacy = keystore('WhisperBrain'), now = keystore('Undertalk');
  let asked = null;
  const r = await resealLegacySecrets(file, {
    open: now.open, seal: now.seal,
    openLegacy: async (blobs) => { asked = blobs.length; return Promise.all(blobs.map((b) => legacy.open(Buffer.from(b, 'base64')).catch(() => null))); },
  });
  assert.deepEqual(r, { moved: 2, unreadable: 1 });
  assert.equal(asked, 3, 'only what the new name cannot open goes to the helper');

  const back = new DatabaseSync(file);
  const get = (k) => JSON.parse(back.prepare('SELECT value FROM settings WHERE key = ?').get(k).value);
  assert.deepEqual(get('llm'), { apiKey: sealed('Undertalk', 'sk-1'), model: 'x' });
  assert.deepEqual(get('webhooks'), [{ url: 'https://h', secret: sealed('Undertalk', 'hook') }, { secret: sealed('Undertalk', 'already') }]);
  assert.deepEqual(get('notion'), { token: sealed('Elsewhere', 'lost') }, 'neither name opens it: Settings will ask for it again');
  assert.equal(get('theme'), 'dark');
  back.close();
  let again = null;
  assert.deepEqual(await resealLegacySecrets(file, { ...now, openLegacy: async (blobs) => { again = blobs.length; return blobs.map(() => null); } }), { moved: 0, unreadable: 1 });
  assert.equal(again, 1, 'a second run only finds the one nobody can open');
});

test('the helper is this app started with a flag; its answer comes back through a pipe, and a dead helper opens nothing', async () => {
  const fake = (reply) => (exec, args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => {};
    let input = '';
    child.stdin.on('data', (d) => { input += d; });
    child.stdin.on('end', () => { child.args = args; child.stdout.end(reply(JSON.parse(input))); setImmediate(() => child.emit('close', 0)); });
    fake.last = child;
    return child;
  };
  assert.deepEqual(await openWithHelper(['YQ==', 'Yg=='], { spawn: fake((blobs) => JSON.stringify(blobs.map((b) => `plain-${b}`)) + '\n'), execPath: '/app', args: ['/src'] }), ['plain-YQ==', 'plain-Yg==']);
  assert.deepEqual(fake.last.args, ['/src', FLAG]);
  assert.deepEqual(await openWithHelper(['YQ=='], { spawn: fake(() => 'garbage') }), [null]);
  assert.deepEqual(await openWithHelper(['YQ==', 'Yg=='], { spawn: fake(() => '["only one"]') }), [null, null], 'a short answer is not trusted');
});
