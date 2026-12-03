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
- Not done, because it needs the real system: the two identical 45 MB `libonnxruntime*.dylib` files in `onnxruntime-node/bin/napi-v6/darwin/arm64` (check `otool -L onnxruntime_binding.node` on a Mac before removing one), and Windows' `DirectML.dll` and `dxcompiler.dll` (18 MB each; check that `onnxruntime.dll` does not load them at start). Two ONNX Runtimes also ship (sherpa's and onnxruntime-node's); unifying them touches the speech stack and needs its own ADR.
- Only Linux was checked. The locale cleanup on macOS and Windows follows electron-builder's documented matching but has not been run on those systems.
