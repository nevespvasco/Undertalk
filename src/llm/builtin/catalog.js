'use strict';
// What the built-in text AI is made of (ADR 0010): the `llama-server` program from llama.cpp (MIT) and one GGUF model. Both are
// downloaded on request, checked against the SHA-256 pinned here, and stored under the app's data folder. Pure data.
//
// Only Linux x64 was exercised when this was written (ADR 0010, "Not measured"): the macOS and Windows entries are the
// official release archives of the same build, pinned by digest, and are untested on those systems.

const BUILD = 'b12900';
const REL = `https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}`;

// `${process.platform}-${process.arch}` -> the archive with the server. `kind` is how it is unpacked (tar -xzf / unzip via tar).
const RUNTIMES = {
  'linux-x64':   { file: `llama-${BUILD}-bin-ubuntu-x64.tar.gz`,    sizeMB: 23, sha256: 'a2030e4080284c345ff31209ca4db1221ff31c3e9fa418a326f5740682d73ed2', bin: 'llama-server' },
  'linux-arm64': { file: `llama-${BUILD}-bin-ubuntu-arm64.tar.gz`,  sizeMB: 19, sha256: '15223d1dce71e02a18582f52339846de090aa5e3297f254c3ddcf94270eabbbb', bin: 'llama-server' },
  'darwin-arm64': { file: `llama-${BUILD}-bin-macos-arm64.tar.gz`,  sizeMB: 17, sha256: 'bdd085f886c173251c0b5eb7481581e1bab1a631dcd3a07584c5344cfda8cb5e', bin: 'llama-server' },
  'darwin-x64':  { file: `llama-${BUILD}-bin-macos-x64.tar.gz`,     sizeMB: 13, sha256: 'f8e3f9149e8988cb0ab8daaea4e1f078bbe3da7276c346b62937a30180346806', bin: 'llama-server' },
  'win32-x64':   { file: `llama-${BUILD}-bin-win-cpu-x64.zip`,      sizeMB: 25, sha256: 'a42bf47b04636cc41a7bde6f3c8da2ce42435d8d8f5403123dc172aaf64316cc', bin: 'llama-server.exe' },
  'win32-arm64': { file: `llama-${BUILD}-bin-win-cpu-arm64.zip`,    sizeMB: 13, sha256: '3499abfcae5165ff9196c5097e2de0d23e8ea905db85382e7a96cbea17872340', bin: 'llama-server.exe' },
};

const runtimeFor = (platform = process.platform, arch = process.arch) => {
  const r = RUNTIMES[`${platform}-${arch}`];
  return r ? { ...r, build: BUILD, url: `${REL}/${r.file}` } : null;
};

// ramMB: resident memory with the default context (16,384 tokens), measured in the spike (ADR 0010), rounded up.
const HF = 'https://huggingface.co/bartowski';
const TEXT_MODELS = [
  {
    id: 'qwen3-4b-instruct-2507', name: 'Qwen3 4B Instruct 2507', role: 'main', recommended: true, languages: ['multi'],
    note: 'Recommended. Writes meeting notes in the language of the meeting and keeps owners, dates and quotes right. About 3.5 minutes for a 30-minute meeting on four CPU threads.',
    file: 'Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf', url: `${HF}/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf`,
    sizeMB: 2381, ramMB: 6500, ctx: 16384, license: 'Apache-2.0', sha256: '2fde00ce69dd4899c70d020845e2638353015bba0fdf161b3eb965f2bca4464e',
  },
  {
    id: 'qwen3-1.7b', name: 'Qwen3 1.7B', role: 'quick', languages: ['en'],
    note: 'Light. For computers with little memory and for quick jobs (titles, term cards). Reliable in English only: do not use it for summaries in other languages.',
    file: 'Qwen_Qwen3-1.7B-Q4_K_M.gguf', url: `${HF}/Qwen_Qwen3-1.7B-GGUF/resolve/main/Qwen_Qwen3-1.7B-Q4_K_M.gguf`,
    sizeMB: 1223, ramMB: 4000, ctx: 16384, license: 'Apache-2.0', sha256: '72c5c3cb38fa32d5256e2fe30d03e7a64c6c79e668ad84057e3bd66e250b24fb',
  },
  {
    id: 'qwen3-8b', name: 'Qwen3 8B', role: 'main', languages: ['multi'],
    note: 'Larger and slower (about 8 tokens per second on a fast CPU). Needs about 10 GB of free memory; in our test it was not better than the 4B model.',
    file: 'Qwen_Qwen3-8B-Q4_K_M.gguf', url: `${HF}/Qwen_Qwen3-8B-GGUF/resolve/main/Qwen_Qwen3-8B-Q4_K_M.gguf`,
    sizeMB: 4795, ramMB: 10500, ctx: 16384, license: 'Apache-2.0', sha256: '54fffa050078e984116639c83dfb64b5aa6d4cd474e018b076777c632bbccccd',
  },
];

module.exports = { BUILD, RUNTIMES, runtimeFor, TEXT_MODELS };
