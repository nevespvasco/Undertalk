# 0034 — What the installers carry

## Context

The v0.15.0 release assets were: AppImage 376 MB, `.deb` 302 MB, macOS dmg 155–162 MB, Windows setup 146 MB. The Linux packages are twice the size of the others.

The cause is `onnxruntime-node`. Its install script downloads the NVIDIA CUDA 12 and TensorRT execution providers on linux/x64 (`libonnxruntime_providers_cuda.so`, 284 MB; `libonnxruntime_providers_tensorrt.so`, 1 MB; its `install-metadata.js` lists `linux/x64: ['cuda12']`). `electron-builder.yml` already removes the other systems' onnxruntime binaries from each platform's `files`, but not these two. They are copied into `app.asar.unpacked` because the whole package is in `asarUnpack`.

Nothing in `src/` asks for them: the speaker segmentation session (`src/speakers/owned/segmentation.js`) creates an `InferenceSession` with no `executionProviders`, so it runs on the CPU.

Smaller leftovers: all 55 Chromium locale files ship (about 8 MB on Linux) for an interface that is English and Portuguese; dependencies ship `.map` files (about 5 MB) and `.d.ts` / `.d.mts` files (about 1 MB) that nothing reads at run time.

## Decision

- Linux `files` excludes `libonnxruntime_providers_{cuda,tensorrt}.so`, and the CI jobs that build installers (`build.yml` dist, `release.yml`) run `npm ci` with `ONNXRUNTIME_NODE_INSTALL_CUDA=skip`, so the build machine does not download 285 MB it then throws away. The exclusion stays even with the variable set, so a developer's own `npm run dist:linux` is also small.
- `electronLanguages: [en-US, en-GB, pt-BR, pt-PT]` at the top level. electron-builder ignores case and `-` vs `_`, keeps mac's `en.lproj` / `pt_BR.lproj`, and skips the cleanup (with a warning) if nothing matches.
- Every `files` list excludes `.map`, `.d.ts`, `.d.mts` and `.d.cts` under `node_modules`.

## Consequences

- Linux installers drop by about 285 MB unpacked, 14 MB more on every system. Expected: AppImage and `.deb` roughly half their size. Measure with `npm run pack` and compare against the numbers above.
- GPU speaker segmentation is not possible from this build. If it is ever wanted it is a new decision (a separate optional download, like the text AI in ADR 0010), not a packaging default.
- The macOS and Windows items listed here as "not done" were done afterwards, see the update below. Two ONNX Runtimes still ship (sherpa's and onnxruntime-node's); unifying them touches the speech stack and needs its own ADR.
- Only Linux was checked. The locale cleanup on macOS and Windows follows electron-builder's documented matching but has not been run on those systems.

## Update: the macOS and Windows files

Decided from what the binaries say (Linux has no `otool`, so the Mach-O load commands were read directly; `objdump -p` reads the PE files):

- **macOS arm64:** `libonnxruntime.1.31.1.dylib` and `libonnxruntime.1.dylib` are byte-identical (same SHA-256, 45 MB each). `onnxruntime_binding.node` loads only `@rpath/libonnxruntime.1.dylib` (rpath `@loader_path`), and both files carry that same install name, so nothing can ask for the versioned one. It is left out (`electron-builder.yml`, `mac.files`).
- **Windows x64:** neither `onnxruntime_binding.node` nor `onnxruntime.dll` has `DirectML.dll` or `dxcompiler.dll` as a static import; `onnxruntime.dll` reaches DirectML through its delay-load table, so it loads only when a DirectML execution provider is created, and `src/speakers/owned/segmentation.js` asks for none (CPU). Both (36 MB) are left out (`win.files`).

What was not possible from Linux is running them. So `scripts/verify-onnx-package.js` runs in the `dist` jobs of `build.yml` and the build jobs of `release.yml`, on each real system, against the **packaged** copy (`app.asar.unpacked`): it fails if anything meant to be left out is still there, and it loads and runs a small model (a hand-made identity model, no file) in a separate process. If a trim breaks onnxruntime on a real Windows or macOS runner, the build fails and nothing is published; on Linux it was checked by hand, including by removing `libonnxruntime.so.1` and by putting a trimmed file back (both fail the check).

Found on the way: `onnxruntime-node` ships macOS binaries for **arm64 only**, so an Intel Mac has no onnxruntime binding at all and the speaker segmentation (`src/speakers/owned/segmentation.js`) cannot start there. That was already so; the check reports it as a warning for the Intel build instead of failing it. Whether it should ship another way is a separate decision.
