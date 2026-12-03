'use strict';
// HTTP routes for sending work to Grok (src/agents/service.js, docs/adr/0033-grok-agent.md). Registered by http.js.
// Nothing here sends by itself: POST /api/grok/runs is what the "Send" click calls, with the same body the preview was made from.

module.exports = function grokRoutes(add, app, { HttpError }) {
  // the service's errors carry status and code; HttpError keeps the code so the page can tell "kept on this computer" from a plain failure
  const wrap = (fn) => async (ctx) => { try { return await fn(ctx); } catch (e) { throw e instanceof HttpError ? e : new HttpError(e.status || 500, e.message, e.code); } };
  const body = (b) => (b && typeof b === 'object' ? b : {});

  add('GET', '/api/grok', wrap(async () => app.grok.status()));
  add('POST', '/api/grok/test', wrap(async () => app.grok.test()));
  add('POST', '/api/grok/preview', wrap(async ({ body: b }) => app.grok.preview(body(b))));
  add('POST', '/api/grok/runs', wrap(async ({ body: b }) => app.grok.start(body(b))));
  add('GET', '/api/grok/runs', wrap(async ({ query }) => ({ runs: app.agentRuns.list({ subjectKind: query.subjectKind || null, subjectRef: query.subjectRef ?? null, limit: query.limit }) })));
  add('GET', '/api/grok/runs/:id', wrap(async ({ params }) => { const r = app.agentRuns.get(params.id); if (!r) throw new HttpError(404, 'run not found'); return r; }));
  add('POST', '/api/grok/runs/:id/cancel', wrap(async ({ params }) => app.grok.cancel(params.id)));
};
