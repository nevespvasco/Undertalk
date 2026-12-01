'use strict';
// The AI client the app uses: one object with the LlmClient surface that, on every call, hands the work to the right kind of client
// for the provider chosen in the settings (an HTTP server, the person's own subscription through a command-line program, or the
// built-in model the app runs itself). The choice is read per call, so changing the provider in Settings → AI needs no restart.
const { LlmClient } = require('./client');
const { CliLlmClient } = require('./cli-client');
const { isCli, isBuiltin, providerOf } = require('./providers');

const METHODS = ['listModels', 'describeModels', 'resolveModel', 'contextLength', 'stream', 'complete', 'test'];
const QUICK_PREFIX = 'builtin:';   // a quick-task model "builtin:<id>" (Settings → Models & performance) runs on the built-in model, whatever the main provider is

// builtin: { runtime: TextRuntime } when this app can run the built-in model (tests and the headless server may have none).
function createLlm(getConfig, { fetchImpl, cli, builtin } = {}) {
  // the built-in model has no address or key of the person's: they are the runtime's
  const builtinConfig = (cfg, model) => ({ ...cfg, provider: 'builtin', baseUrl: builtin.runtime.baseUrl, apiKey: builtin.runtime.apiKey, model: model ?? cfg.model });
  const mainConfig = () => { const c = getConfig(); return builtin && isBuiltin(c) ? builtinConfig(c) : c; };
  const http = new LlmClient(mainConfig, fetchImpl ? { fetchImpl } : {});
  const sub = cli || new CliLlmClient(getConfig);
  let quickHttp = null, quickModel = null;
  const quickClient = (model) => { quickModel = model; quickHttp ??= new LlmClient(() => builtinConfig(getConfig(), quickModel), fetchImpl ? { fetchImpl } : {}); return quickHttp; };
  const pick = () => (isCli(getConfig()) ? sub : http);
  const out = { getConfig, http, cli: sub, builtin: builtin || null, providerOf: () => providerOf(getConfig()) };
  const onBuiltin = () => !!builtin && isBuiltin(getConfig());
  const prepare = async (id) => { await builtin.runtime.ensure(id); };   // starts the program on first use and resets its idle clock

  for (const m of METHODS) out[m] = (...a) => pick()[m](...a);
  // methods that need the program running: it is started on the first call
  for (const m of ['listModels', 'describeModels', 'resolveModel', 'test']) {
    out[m] = async (...a) => { if (onBuiltin()) await prepare(); return pick()[m](...a); };
  }
  out.complete = async (messages, opts) => {
    if (!onBuiltin()) return pick().complete(messages, opts);
    let text = '';
    for await (const d of out.stream(messages, opts)) text += d;
    return text.trim();
  };
  out.contextLength = async (...a) => (onBuiltin() ? builtin.runtime.contextLength() : pick().contextLength(...a));
  out.stream = (messages, opts = {}) => {
    const quick = typeof opts.model === 'string' && opts.model.startsWith(QUICK_PREFIX) && !!builtin && !onBuiltin();
    if (!quick && !onBuiltin()) return pick().stream(messages, opts);
    return (async function* () {
      const id = quick ? opts.model.slice(QUICK_PREFIX.length) : null;
      await prepare(id);
      const client = quick ? quickClient(id) : http;
      try { yield* client.stream(messages, quick ? { ...opts, model: id } : opts); } finally { builtin.runtime.touch(); }   // a long answer must not count as idle time
    })();
  };
  return out;
}

module.exports = { createLlm, QUICK_PREFIX };
