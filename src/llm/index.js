'use strict';
// The AI client the app uses: one object with the LlmClient surface that, on every call, hands the work to the right kind of client
// for the provider chosen in the settings (an HTTP server, or the person's own subscription through a command-line program). The
// choice is read per call, so changing the provider in Settings → AI needs no restart.
const { LlmClient } = require('./client');
const { CliLlmClient } = require('./cli-client');
const { isCli, providerOf } = require('./providers');

const METHODS = ['listModels', 'describeModels', 'resolveModel', 'contextLength', 'stream', 'complete', 'test'];

function createLlm(getConfig, { fetchImpl, cli } = {}) {
  const http = new LlmClient(getConfig, fetchImpl ? { fetchImpl } : {});
  const sub = cli || new CliLlmClient(getConfig);
  const pick = () => (isCli(getConfig()) ? sub : http);
  const out = { getConfig, http, cli: sub, providerOf: () => providerOf(getConfig()) };
  for (const m of METHODS) out[m] = (...a) => pick()[m](...a);
  return out;
}

module.exports = { createLlm };
