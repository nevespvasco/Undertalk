'use strict';
// A small client for xAI's Responses API (POST /v1/responses), the endpoint xAI recommends for tool use.
// Not the chat client in src/llm/client.js: that one streams text and drops tool calls on purpose (docs/adr/0033-grok-agent.md).
// Plain fetch, no SDK. fetch is injected so tests never reach the real service.

class XaiError extends Error {
  constructor(message, { status = 502, code = 'upstream' } = {}) { super(message); this.name = 'XaiError'; this.status = status; this.code = code; }
}

const DEFAULT_URL = 'https://api.x.ai/v1/responses';
const TIMEOUT_MS = 120000;   // one turn; web search can be slow. The whole run has its own deadline in the job.

class XaiResponses {
  constructor({ apiKey, fetchImpl = globalThis.fetch, url = DEFAULT_URL } = {}) {
    this.apiKey = apiKey || '';
    this.fetch = fetchImpl;
    this.url = url;
  }

  // input: [{ role, content }] or [{ type: 'function_call_output', call_id, output }]; tools: xAI tool objects (flat function shape).
  // → { id, text, calls: [{ callId, name, args, badArguments? }], citations: [url], costTicks }
  async respond({ model, input, tools, previousResponseId, signal } = {}) {
    if (!this.apiKey) throw new XaiError('Connect Grok first: add an xAI API key in Integrations.', { status: 412, code: 'not-configured' });
    const body = { model, input, store: true };
    if (tools?.length) body.tools = tools;
    if (previousResponseId) body.previous_response_id = previousResponseId;

    let res;
    try {
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      res = await this.fetch(this.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (e) {
      if (signal?.aborted) throw e;   // a cancelled run is the caller's business, not an upstream failure
      throw new XaiError(`Could not reach xAI: ${this.scrub(e.message)}`);
    }

    let data = null;
    try { data = await res.json(); } catch { /* an empty or non-JSON body is handled below */ }
    if (!res.ok) throw this.failure(res.status, data);
    return this.parse(data || {});
  }

  parse(data) {
    const out = Array.isArray(data.output) ? data.output : [];
    let text = '';
    const calls = [];
    for (const item of out) {
      if (item?.type === 'message') {
        for (const part of item.content || []) if (part?.type === 'output_text' && typeof part.text === 'string') text += part.text;
      } else if (item?.type === 'function_call') {
        let args = {}; let bad = false;
        try { const v = JSON.parse(item.arguments || '{}'); if (v && typeof v === 'object' && !Array.isArray(v)) args = v; else bad = true; } catch { bad = true; }
        calls.push({ callId: item.call_id, name: item.name, args, ...(bad ? { badArguments: true } : {}) });
      }
    }
    const citations = (Array.isArray(data.citations) ? data.citations : []).map((c) => (typeof c === 'string' ? c : c?.url)).filter(Boolean);
    return { id: data.id || null, text, calls, citations, costTicks: Number(data.usage?.cost_in_usd_ticks) || 0 };
  }

  failure(status, data) {
    const detail = this.scrub(typeof data?.error === 'string' ? data.error : data?.error?.message || data?.message || '');
    if (status === 401 || status === 403) return new XaiError('xAI did not accept the API key. Check it in Integrations.', { status: 401, code: 'bad-key' });
    if (status === 429) return new XaiError('xAI is rate-limiting this key or the account is out of credit. Try again later.', { status: 429, code: 'rate-limited' });
    return new XaiError(`xAI answered ${status}${detail ? `: ${detail}` : ''}`, { status: 502, code: 'upstream' });
  }

  // a key must never end up in an error that is shown, logged or stored
  scrub(s) { const m = String(s || ''); return this.apiKey ? m.split(this.apiKey).join('***') : m; }
}

module.exports = { XaiResponses, XaiError, DEFAULT_URL };
