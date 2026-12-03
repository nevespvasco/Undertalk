'use strict';
// What the page loads before it draws anything. Every window reads styles and the static import graph of its entry module at start, and
// the server that sends it is the app's own main process. ui/app.js used to import all 30 views and the 243 KB of Portuguese strings
// for everybody (1.2 MB, 64 files); pages are now loaded when first opened and the Portuguese strings when the language is Portuguese.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers');

const UI = path.join(ROOT, 'ui');
// the files a module loads by `import ... from` / `export ... from` / `import '...'` (not by `import(...)`, which loads later)
const staticImports = (file) => {
  const src = fs.readFileSync(file, 'utf8');
  const out = [];
  for (const m of src.matchAll(/^\s*(?:import|export)\s[^'"`;]*?from\s+['"](\.[^'"]+)['"]/gm)) out.push(path.resolve(path.dirname(file), m[1]));
  for (const m of src.matchAll(/^\s*import\s+['"](\.[^'"]+)['"]/gm)) out.push(path.resolve(path.dirname(file), m[1]));
  return out;
};
const graph = (entry) => {
  const seen = new Set(), todo = [path.join(UI, entry)];
  while (todo.length) { const f = todo.pop(); if (seen.has(f)) continue; seen.add(f); todo.push(...staticImports(f)); }
  return seen;
};
const kb = (files) => [...files].reduce((n, f) => n + fs.statSync(f).size, 0) / 1024;
const rel = (files) => [...files].map((f) => path.relative(UI, f));

test('the main window boots without the pages and without the Portuguese strings', () => {
  const files = graph('app.js');
  const pages = rel(files).filter((f) => f.startsWith(`views${path.sep}`) && !/views.(setup|transfer)\.js$/.test(f));
  assert.deepEqual(pages, [], 'pages are loaded by import() when first opened (ui/app.js PAGES)');
  assert.ok(!files.has(path.join(UI, 'i18n-pt.js')), 'i18n.js loads the Portuguese strings only for Portuguese (loadLang)');
  assert.ok(kb(files) < 400, `boot graph is ${Math.round(kb(files))} KB (was 1185 KB)`);
});

test('the floating recorder and the teleprompter do not load the Portuguese strings up front either', () => {
  for (const entry of ['widget.js', 'prompter.js']) assert.ok(!graph(entry).has(path.join(UI, 'i18n-pt.js')), entry);
});

test('every route names a page that exists, and every page is reachable from a route', () => {
  const app = fs.readFileSync(path.join(UI, 'app.js'), 'utf8');
  const pages = Object.fromEntries([...app.matchAll(/^\s+(\w+): \(\) => import\('\.\/views\/([\w-]+)\.js'\),?$/gm)].map((m) => [m[1], m[2]]));
  assert.ok(Object.keys(pages).length >= 25, 'PAGES lists the pages');
  for (const file of Object.values(pages)) assert.ok(fs.existsSync(path.join(UI, 'views', `${file}.js`)), `views/${file}.js`);
  const routes = app.slice(app.indexOf('const ROUTES = {'), app.indexOf('};', app.indexOf('const ROUTES = {')));
  const targets = new Set([...routes.matchAll(/(?:^|[\s{,])(?:'[^']*'|\w+):\s*'(\w+)'/g)].map((m) => m[1]));
  for (const key of targets) assert.ok(pages[key], `route target ${key} is in PAGES`);
  const reachable = new Set(targets);
  const navTargets = fs.readFileSync(path.join(UI, 'nav.js'), 'utf8');
  for (const [key, file] of Object.entries(pages)) {
    const used = reachable.has(key) || new RegExp(`['"\`]#?/?${file}\\b`).test(navTargets);
    assert.ok(used, `page ${key} has a route`);
  }
});

// ---- the language ----

test('t() translates once the Portuguese strings are loaded, and falls back to English before', async () => {
  globalThis.document = { documentElement: {} };
  globalThis.window = new EventTarget();
  const { t, setLang, loadLang } = await import(path.join(UI, 'i18n.js'));
  const { PT } = await import(path.join(UI, 'i18n-pt.js'));
  const key = Object.keys(PT).find((k) => !k.includes('{') && PT[k] !== k);
  const heard = [];
  window.addEventListener('wb:lang', () => heard.push('lang'));
  setLang('pt');
  assert.equal(t(key), key, 'before they are loaded: English, never a raw key or an error');
  await loadLang('pt');
  assert.equal(t(key), PT[key]);
  assert.deepEqual(heard.length <= 1 ? 'ok' : heard, 'ok', 'at most one "language changed" for the late load');
  setLang('en');
  assert.equal(t(key), key);
  await loadLang('en');             // nothing to load
});
