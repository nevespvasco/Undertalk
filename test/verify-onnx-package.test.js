'use strict';
// scripts/verify-onnx-package.js: what CI runs on each system after building the installer, on the PACKAGED app, to prove that
// onnxruntime-node still loads and runs a model with the files the installer carries (docs/adr/0034-package-size.md). Nothing else in CI
// exercises it from a packaged build, and it is what a trimmed binary would break (the speaker segmentation uses it).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { identityModel, findPackages, leftovers, runInference, verify } = require('../scripts/verify-onnx-package');
const { tmpDir, ROOT } = require('./helpers');

const REAL = path.join(ROOT, 'node_modules', 'onnxruntime-node');
const touch = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };

test('the hand-made model is a real ONNX model: onnxruntime loads it and returns what it is given', async () => {
  const ort = require(REAL);
  const session = await ort.InferenceSession.create(identityModel());
  const out = await session.run({ X: new ort.Tensor('float32', Float32Array.of(1, 2.5, -3, 4), [1, 4]) });
  assert.deepEqual([...out.Y.data], [1, 2.5, -3, 4]);
});

test('runInference runs the model in a separate process, so a native crash is a failed check and not a crashed script', async () => {
  const ok = await runInference(REAL);
  assert.equal(ok.ok, true, ok.detail);
  const bad = await runInference(path.join(tmpDir('wb-ort-'), 'nothing-here'));
  assert.equal(bad.ok, false);
  assert.match(bad.detail, /Cannot find module|MODULE_NOT_FOUND/);
});

test('findPackages finds the unpacked copy inside a built app, wherever the builder put it, and nothing else', (t) => {
  const dist = tmpDir('wb-dist-', t);
  touch(path.join(dist, 'linux-unpacked', 'resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'package.json'));
  touch(path.join(dist, 'mac-arm64', 'Undertalk.app', 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'package.json'));
  touch(path.join(dist, 'elsewhere', 'node_modules', 'onnxruntime-node', 'package.json'));   // not inside an app.asar.unpacked
  const found = findPackages(dist).map((p) => path.relative(dist, p).split(path.sep).slice(0, 2).join('/')).sort();
  assert.deepEqual(found, ['linux-unpacked/resources', 'mac-arm64/Undertalk.app']);
  assert.deepEqual(findPackages(path.join(dist, 'nope')), []);
});

test('leftovers lists what the installer was meant to leave out, per system, and nothing that has to stay', (t) => {
  const pkg = tmpDir('wb-ort-', t);
  const bin = (...p) => path.join(pkg, 'bin', 'napi-v6', ...p);
  // macOS: the versioned copy of the library goes, the one the binding loads (@rpath/libonnxruntime.1.dylib) stays
  touch(bin('darwin', 'arm64', 'libonnxruntime.1.31.1.dylib')); touch(bin('darwin', 'arm64', 'libonnxruntime.1.dylib')); touch(bin('darwin', 'arm64', 'onnxruntime_binding.node'));
  assert.deepEqual(leftovers(pkg, 'darwin').map((f) => path.basename(f)), ['libonnxruntime.1.31.1.dylib']);
  // Windows: the optional DirectML pieces go, the runtime stays
  touch(bin('win32', 'x64', 'DirectML.dll')); touch(bin('win32', 'x64', 'dxcompiler.dll')); touch(bin('win32', 'x64', 'onnxruntime.dll'));
  assert.deepEqual(leftovers(pkg, 'win32').map((f) => path.basename(f)).sort(), ['DirectML.dll', 'dxcompiler.dll']);
  // Linux: the NVIDIA execution providers go
  touch(bin('linux', 'x64', 'libonnxruntime_providers_cuda.so')); touch(bin('linux', 'x64', 'libonnxruntime_providers_tensorrt.so')); touch(bin('linux', 'x64', 'libonnxruntime.so.1'));
  assert.deepEqual(leftovers(pkg, 'linux').map((f) => path.basename(f)).sort(), ['libonnxruntime_providers_cuda.so', 'libonnxruntime_providers_tensorrt.so']);
});

test('verify: a package that runs and is trimmed passes; one that still carries a trimmed file fails and says which', async (t) => {
  const dist = tmpDir('wb-dist-', t);
  const pkg = path.join(dist, 'app', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node');
  // only the Linux x64 files (and the package's own), without the NVIDIA providers: a copy of everything is over 500 MB
  fs.cpSync(REAL, pkg, { recursive: true, dereference: true, filter: (src) => !/libonnxruntime_providers_(cuda|tensorrt)|napi-v6[\\/](darwin|win32)|napi-v6[\\/]linux[\\/]arm64/.test(src) });
  const good = await verify(dist, { platform: 'linux', arch: 'x64' });
  assert.equal(good.failed.length, 0, JSON.stringify(good));
  assert.equal(good.checked.length, 1);
  touch(path.join(pkg, 'bin', 'napi-v6', 'linux', 'x64', 'libonnxruntime_providers_cuda.so'));
  const bad = await verify(dist, { platform: 'linux', arch: 'x64' });
  assert.equal(bad.failed.length, 1);
  assert.match(bad.failed[0].detail, /libonnxruntime_providers_cuda\.so/);
});

test('verify: a system the package ships no binary for is reported, not failed (Intel Macs: onnxruntime-node ships arm64 only)', async (t) => {
  const dist = tmpDir('wb-dist-', t);
  const pkg = path.join(dist, 'app', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node');
  touch(path.join(pkg, 'package.json')); touch(path.join(pkg, 'bin', 'napi-v6', 'darwin', 'arm64', 'onnxruntime_binding.node'));
  const r = await verify(dist, { platform: 'darwin', arch: 'x64' });
  assert.equal(r.failed.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].detail, /darwin\/x64/);
});

test('verify: no app found at all is a failure (a build that produced nothing must not pass)', async (t) => {
  const r = await verify(tmpDir('wb-dist-', t), { platform: 'linux', arch: 'x64' });
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].detail, /no onnxruntime-node/i);
});
