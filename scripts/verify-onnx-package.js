#!/usr/bin/env node
'use strict';
// Proof, on the PACKAGED app, that onnxruntime-node still loads and runs a model with the files the installer carries.
//   node scripts/verify-onnx-package.js            (checks ./dist; CI runs it after building the installer, on each system: .github/workflows)
// electron-builder.yml leaves some of onnxruntime-node out of the installers (the NVIDIA providers on Linux, a duplicate of the library
// on macOS, the optional DirectML pieces on Windows: docs/adr/0034-package-size.md). That was decided from what the binaries say; this is
// what runs it for real on a real system, using the copy inside the built app (app.asar.unpacked), because that is what users get. The
// speaker segmentation is the part that uses it, and nothing else in CI starts it from a packaged build.
//
// Checks, per packaged copy: (1) nothing that was to be left out is there (a config that stopped working would otherwise pass quietly);
// (2) a tiny model is loaded and run, in a separate process, so that a native crash is a failed check and not a crashed script.
// A system the package ships no binary for (Intel Macs: onnxruntime-node ships arm64 only) is reported as a warning, not a failure.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

// ---- a model with no file: Y = Identity(X), X a float tensor [1, 4]. ONNX is protobuf; only what this model needs is encoded. ----
const varint = (n) => { const b = []; while (n > 127) { b.push((n & 127) | 128); n = Math.floor(n / 128); } b.push(n); return Buffer.from(b); };
const key = (field, wire) => varint(field * 8 + wire);
const num = (field, n) => Buffer.concat([key(field, 0), varint(n)]);
const bytes = (field, buf) => Buffer.concat([key(field, 2), varint(buf.length), buf]);
const text = (field, s) => bytes(field, Buffer.from(s, 'utf8'));
const tensorInfo = (name) => Buffer.concat([
  text(1, name),                                                        // ValueInfoProto.name
  bytes(2, bytes(1, Buffer.concat([                                     // .type -> TypeProto.tensor_type
    num(1, 1),                                                          //   elem_type: FLOAT
    bytes(2, Buffer.concat([bytes(1, num(1, 1)), bytes(1, num(1, 4))])), //   shape: [1, 4]
  ]))),
]);
function identityModel() {
  const node = Buffer.concat([text(1, 'X'), text(2, 'Y'), text(4, 'Identity')]);                  // NodeProto: input, output, op_type
  const graph = Buffer.concat([bytes(1, node), text(2, 'identity'), bytes(11, tensorInfo('X')), bytes(12, tensorInfo('Y'))]);
  return new Uint8Array(Buffer.concat([num(1, 8), text(2, 'undertalk-verify'), bytes(7, graph), bytes(8, num(2, 13))]));   // ir_version 8, opset 13
}

// ---- where it is, and what must not be there ----
// every …/app.asar.unpacked/node_modules/onnxruntime-node under root
function findPackages(root) {
  const out = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (e.name === 'onnxruntime-node' && path.basename(path.dirname(path.dirname(full))) === 'app.asar.unpacked') { out.push(full); continue; }
      if (depth < 9) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

const LEFT_OUT = {
  linux: (f) => f === 'libonnxruntime_providers_cuda.so' || f === 'libonnxruntime_providers_tensorrt.so',
  darwin: (f) => /^libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(f),      // the binding loads @rpath/libonnxruntime.1.dylib; the versioned file is a byte-identical copy
  win32: (f) => f === 'DirectML.dll' || f === 'dxcompiler.dll',          // only loaded when the DirectML provider is asked for; this app never asks
};
function leftovers(pkgDir, platform) {
  const base = path.join(pkgDir, 'bin', 'napi-v6', platform);
  const out = [];
  let archs = [];
  try { archs = fs.readdirSync(base); } catch { return out; }
  for (const arch of archs) {
    let files = [];
    try { files = fs.readdirSync(path.join(base, arch)); } catch { continue; }
    for (const f of files) if (LEFT_OUT[platform]?.(f)) out.push(path.join(base, arch, f));
  }
  return out;
}

// ---- running it ----
const CHILD = `const ort = require(process.argv[1]); const model = new Uint8Array(Buffer.from(process.argv[2], 'base64'));
(async () => {
  const session = await ort.InferenceSession.create(model);
  const out = await session.run({ X: new ort.Tensor('float32', Float32Array.of(1, 2.5, -3, 4), [1, 4]) });
  const y = JSON.stringify([...out.Y.data]);
  if (y !== '[1,2.5,-3,4]') throw new Error('the model answered ' + y);
  console.log('onnxruntime ' + (ort.env && ort.env.versions && ort.env.versions.common) + ' ran the model');
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });`;
function runInference(pkgDir, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const model = Buffer.from(identityModel()).toString('base64');
    // In a built app only onnxruntime-node is unpacked (its native files cannot run from inside app.asar); its plain-JS dependency
    // onnxruntime-common stays in the asar, which plain Node cannot read. That one package is taken from the repository's node_modules;
    // the binding and the libraries that are being checked are always the packaged ones (the module is required by its packaged path).
    const env = { ...process.env, NODE_PATH: [path.join(__dirname, '..', 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter) };
    cp.execFile(process.execPath, ['-e', CHILD, path.resolve(pkgDir), model], { timeout: timeoutMs, encoding: 'utf8', env }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, detail: `${(stderr || err.message).trim().split('\n').slice(0, 6).join(' | ')}${err.signal ? ` (killed by ${err.signal})` : err.code ? ` (exit ${err.code})` : ''}` });
      else resolve({ ok: true, detail: stdout.trim() });
    });
  });
}

async function verify(root, { platform = process.platform, arch = process.arch } = {}) {
  const result = { checked: [], skipped: [], failed: [] };
  const pkgs = findPackages(root);
  if (!pkgs.length) { result.failed.push({ dir: root, detail: `no onnxruntime-node found under ${root} (expected …/app.asar.unpacked/node_modules/onnxruntime-node)` }); return result; }
  for (const dir of pkgs) {
    if (!fs.existsSync(path.join(dir, 'bin', 'napi-v6', platform, arch, 'onnxruntime_binding.node'))) {
      result.skipped.push({ dir, detail: `onnxruntime-node ships no binding for ${platform}/${arch}: the speaker segmentation cannot run on this system` });
      continue;
    }
    const left = leftovers(dir, platform);
    if (left.length) { result.failed.push({ dir, detail: `the installer still carries what it was meant to leave out: ${left.map((f) => path.relative(dir, f)).join(', ')}` }); continue; }
    const run = await runInference(dir);
    (run.ok ? result.checked : result.failed).push({ dir, detail: run.detail });
  }
  return result;
}

async function main() {
  const root = path.join(process.cwd(), 'dist');      // always the build output of this checkout: no path comes in from the command line
  const r = await verify(root);
  for (const c of r.checked) console.log(`ok       ${path.relative(root, c.dir)}: ${c.detail}`);
  for (const s of r.skipped) console.log(`::warning::${s.detail} (${path.relative(root, s.dir)})`);
  for (const f of r.failed) console.log(`::error::onnxruntime-node check failed: ${f.detail}`);
  process.exit(r.failed.length ? 1 : 0);
}

module.exports = { identityModel, findPackages, leftovers, runInference, verify };
if (require.main === module) main().catch((e) => { console.log(`::error::onnxruntime-node check crashed: ${e && e.message || e}`); process.exit(1); });
