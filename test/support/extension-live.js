'use strict';
// Runs under Xvfb, started by test/meet-extension-live.test.js: a real browser with the real extension, a mock Meet page,
// the real intake server and hub. Prints one JSON line with what the hub heard.
const cp = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { SignalHub } = require('../../src/meet/hub');
const { createIntake } = require('../../src/meet/intake');
const { waitForDisplay } = require('./xvfb');
const { reopenDue, quiet, timeline } = require('./live-retry');

// WB_RUN_MS is the longest it waits: it stops as soon as everything the test checks has been heard, so a slow start
// on a busy CI runner (the browser and the extension can take several seconds to come up) does not fail the test
const { WB_BROWSER, WB_ROOT, WB_RUN_MS = '40000' } = process.env;
const display = `:${200 + (process.pid % 90)}`;
const kids = [];
const run = (cmd, args) => { const c = cp.spawn(cmd, args, { stdio: 'ignore' }); kids.push(c); return c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const tl = timeline(t0); // what happened when, printed with a failure

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ext-'));
  const hub = new SignalHub();
  const heard = { meeting: [], roster: [], speakers: [], captions: [], sources: [] };
  hub.on('signal', ({ msg, source, kind }) => {
    if (msg.type === 'meeting') { heard.meeting.push([msg.inCall, msg.code]); tl.mark('first meeting signal'); }
    if (msg.type === 'roster') heard.roster.push(msg.participants.map((p) => `${p.name}${p.self ? '*' : ''}`));
    if (msg.type === 'speaker' && msg.name && heard.speakers.at(-1) !== msg.name) heard.speakers.push(msg.name);
    if (msg.type === 'caption' && !heard.captions.some((c) => c.text === msg.text && c.name === msg.name)) heard.captions.push({ name: msg.name, text: msg.text });
    if (!heard.sources.includes(`${source}/${kind}`)) heard.sources.push(`${source}/${kind}`);
  });
  const intake = createIntake({ hub, getToken: () => 'test-token-0123456789abcdef', info: () => { tl.mark('extension reached the app'); return { recording: true }; } });
  const port = await intake.listen(0);

  // the extension, copied: it must also run on the mock page, and it is paired by a fixed code instead of the options page
  const ext = path.join(tmp, 'ext');
  fs.cpSync(path.join(WB_ROOT, 'extension/meet'), ext, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  manifest.content_scripts[0].matches.push('http://127.0.0.1/*');
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));
  const bg = fs.readFileSync(path.join(ext, 'background.js'), 'utf8');
  const patched = bg.replace(/async function pairing\(\) \{[\s\S]*?\n\}\n/, `async function pairing() { return { base: 'http://127.0.0.1:${port}', token: 'test-token-0123456789abcdef' }; }\n`);
  if (patched === bg) throw new Error('the pairing function was not found in background.js');
  fs.writeFileSync(path.join(ext, 'background.js'), patched);

  const page = fs.readFileSync(path.join(WB_ROOT, 'test/fixtures/a11y/mock-meet-dom.html'));
  const web = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(page); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  run('Xvfb', [display, '-screen', '0', '1280x800x24']);
  if (!await waitForDisplay(display)) throw new Error(`Xvfb did not open ${display}`);
  process.env.DISPLAY = display;
  // The browser's stderr and exit are kept, so a run that heard nothing says why; a browser that dies early is started once more
  let browserLog = '';
  let launches = 0, reopens = 0;
  const pageUrl = () => `http://127.0.0.1:${web.address().port}/abc-defg-hij`;
  const launch = () => {
    launches += 1;
    tl.mark(`browser start ${launches}`);
    const b = cp.spawn(WB_BROWSER, [`--user-data-dir=${path.join(tmp, 'profile')}`, `--load-extension=${ext}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--password-store=basic', '--remote-debugging-port=0', ...(process.env.CI ? ['--no-sandbox'] : []), (launches === 1 && process.env.WB_FIRST_URL) || pageUrl()], { stdio: ['ignore', 'ignore', 'pipe'] }); // WB_FIRST_URL: a start that misses the page, to try the reopen
    b.stderr.on('data', (d) => { browserLog = (browserLog + quiet(d) + '\n').slice(-1500); const m = /DevTools listening/.test(String(d)); if (m) tl.mark('browser ready'); });
    b.on('exit', (code, sig) => { browserLog += `\n[browser exited: ${code ?? sig}]`; b.exited = true; });
    kids.push(b);
    return b;
  };
  let browser = launch();
  const heardAll = () => heard.meeting.length > 0 && heard.roster.length > 0 && heard.speakers.length >= 4
    && heard.captions.some((c) => c.name === 'Bruno Costa' && c.text === 'good morning to you')
    && hub.status().sources.some((s) => s.id === 'extension' && s.state === 'connected');
  const at = (name) => tl.events.find((e) => e[1] === name)?.[0] ?? null;
  for (const end = Date.now() + Number(WB_RUN_MS); Date.now() < end && !heardAll();) {
    if (browser.exited && launches < 2) browser = launch();
    // the extension is up but the page said nothing: it was opened before the extension could read it, so open it again in the same browser
    else if (!browser.exited && reopenDue({ reachedAt: at('extension reached the app'), meetingAt: at('first meeting signal'), reopens, now: Date.now() - t0 })) {
      reopens += 1; tl.mark(`page opened again ${reopens}`);
      const again = cp.spawn(WB_BROWSER, [`--user-data-dir=${path.join(tmp, 'profile')}`, ...(process.env.CI ? ['--no-sandbox'] : []), pageUrl()], { stdio: 'ignore' });
      kids.push(again);
    }
    await sleep(250);
  }
  console.log(JSON.stringify({ ...heard, hub: hub.status().sources.map((s) => [s.id, s.kind, s.state]), launches, reopens, timeline: tl.events, browser: heardAll() ? '' : browserLog.trim() }));
  await intake.close();
  web.close();
  for (const k of kids.reverse()) { try { k.kill('SIGTERM'); } catch { /* gone */ } }
  await sleep(500);
  for (const k of kids) { try { k.kill('SIGKILL'); } catch { /* gone */ } }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.log(JSON.stringify({ error: e.message })); process.exit(1); });
