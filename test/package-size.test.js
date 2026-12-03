'use strict';
// What the installers carry (docs/adr/0034-package-size.md). The builder config is read as text, like the release workflow in
// release-workflow.test.js: a size regression here is silent (a 285 MB library nobody uses) and only shows on the release page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers');

const cfg = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
// the text under a top-level key (the lines until the next unindented, non-comment line)
const section = (key) => {
  const lines = cfg.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`${key}:`));
  assert.ok(start >= 0, `${key}: is in electron-builder.yml`);
  const out = [];
  for (const l of lines.slice(start + 1)) { if (/^\S/.test(l) && !l.startsWith('#')) break; out.push(l); }
  return out.join('\n');
};

test('the Linux package leaves out the NVIDIA execution providers of onnxruntime-node', () => {
  const linux = section('linux');
  assert.match(linux, /!\*\*\/node_modules\/onnxruntime-node\/bin\/napi-v6\/linux\/x64\/libonnxruntime_providers_\{cuda,tensorrt\}\.so/);
});

test('the macOS package leaves out the versioned copy of onnxruntime, and the Windows package the optional DirectML pieces', () => {
  assert.match(section('mac'), /!\*\*\/node_modules\/onnxruntime-node\/bin\/napi-v6\/darwin\/\*\/libonnxruntime\.\*\.\*\.\*\.dylib/);
  assert.match(section('win'), /!\*\*\/node_modules\/onnxruntime-node\/bin\/napi-v6\/win32\/x64\/\{DirectML,dxcompiler\}\.dll/);
  // the glob must not catch the one the binding loads
  const { minimatch } = (() => { try { return require('minimatch'); } catch { return {}; } })();
  if (minimatch) {
    const pat = 'node_modules/onnxruntime-node/bin/napi-v6/darwin/*/libonnxruntime.*.*.*.dylib';
    assert.equal(minimatch('node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.31.1.dylib', pat), true);
    assert.equal(minimatch('node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib', pat), false, 'the file the binding loads stays');
  }
});

test('the jobs that build installers run the packaged-onnxruntime check', () => {
  for (const f of ['release.yml', 'build.yml']) {
    const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8');
    assert.match(text, /run: node scripts\/verify-onnx-package\.js dist/, f);
    assert.ok(text.indexOf('verify-onnx-package.js dist') < text.indexOf('actions/upload-artifact@'), `${f}: before the installers are uploaded`);
  }
});

test('nothing in src/ selects a GPU execution provider (or the exclusion above would break it)', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const hits = walk(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js'))
    .filter((f) => /executionProviders|['"`]cuda['"`]|tensorrt/i.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(hits.map((f) => path.relative(ROOT, f)), []);
});

test('only the interface languages of Chromium ship', () => {
  assert.match(cfg, /^electronLanguages:\s*\[[^\]]*en-US[^\]]*pt-BR[^\]]*\]/m);
});

test('every files list leaves out dependency source maps and type declarations', () => {
  const lists = [section('files'), section('linux'), section('mac'), section('win')];
  for (const l of lists) assert.match(l, /!\*\*\/node_modules\/\*\*\/\*\.\{map,d\.ts,d\.mts,d\.cts\}/);
});

test('the jobs that build installers do not download the CUDA providers', () => {
  for (const f of ['release.yml', 'build.yml']) {
    const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8');
    const dist = text.slice(text.indexOf(f === 'build.yml' ? '\n  dist:\n' : '\njobs:\n'));
    assert.match(dist, /run: npm ci[^\n]*\n\s+env:\n\s+ONNXRUNTIME_NODE_INSTALL_CUDA: skip/, `${f}: npm ci sets ONNXRUNTIME_NODE_INSTALL_CUDA=skip`);
  }
});
