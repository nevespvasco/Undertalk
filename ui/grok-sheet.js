// Sending work to Grok (src/agents/, docs/adr/0033-grok-agent.md): the sheet that shows the exact text before anything is sent, and the
// line under a task or action item that shows the run: waiting, the answer with its sources, or why it failed. Used by Tasks, Actions and a
// meeting's action items. Nothing here sends by itself: only the "Send" button in the sheet does.
import { api, t, esc, icon, fail, done, modal, go, S, $ } from './lib.js';

let status = null;   // GET /api/grok, kept so a page can draw a button without waiting
export const grokOn = () => !!status?.configured;
export async function loadGrok() { try { status = await api('GET', '/api/grok'); } catch { status = null; } return status; }

const cost = (ticks) => { const usd = ticks / 1e10; return ticks > 0 ? `$${usd.toFixed(usd < 0.01 ? 4 : 2)}` : ''; };
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const web = (u) => /^https?:\/\//i.test(u);   // a source is a link only when it is a web address

// The newest run of each task or action item: Map(ref -> run). Empty while Grok is off.
export async function grokRunsMap(kind) {
  const map = new Map();
  if (!status?.enabled) return map;
  try { for (const r of (await api('GET', `/api/grok/runs?subjectKind=${kind}&limit=200`)).runs) if (!map.has(r.subjectRef)) map.set(r.subjectRef, r); } catch { /* the page is fine without them */ }
  return map;
}

// The latest requests typed by hand (no task or item behind them)
export async function grokTextRuns(limit = 5) {
  if (!status?.enabled) return [];
  try { return (await api('GET', `/api/grok/runs?subjectKind=text&limit=${limit}`)).runs; } catch { return []; }
}

// One run, under what it was about. Plain text only: the answer is from outside.
export function grokRunHtml(r) {
  const working = r.status === 'queued' || r.status === 'running';
  const head = r.status === 'done' ? t('Grok answered') : r.status === 'failed' ? t('Grok could not finish this') : r.status === 'cancelled' ? t('Cancelled') : t('Waiting for Grok…');
  const cites = (r.citations || []).filter(web).slice(0, 6).map((u) => `<a class="plain" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(host(u))}</a>`).join(' · ');
  const n = (r.proposalIds || []).length;
  return `<div class="grok-run xsmall" data-run="${esc(r.id)}" style="margin-top:6px;padding:8px 10px;border-left:2px solid var(--line);background:var(--sunken);border-radius:8px">
    <div class="row" style="gap:6px"><span class="muted">${icon('sparkles', 'sm')} ${head}${r.costTicks ? ` · ${cost(r.costTicks)}` : ''}</span><span class="grow"></span>${working ? `<button class="btn xs ghost" data-grok-cancel="${esc(r.id)}">${t('Cancel')}</button>` : ''}</div>
    ${r.answer ? `<div style="white-space:pre-wrap;margin-top:4px">${esc(r.answer)}</div>` : ''}
    ${r.error ? `<div class="muted" style="margin-top:4px">${esc(r.error)}</div>` : ''}
    ${cites ? `<div class="muted" style="margin-top:4px">${t('Sources')}: ${cites}</div>` : ''}
    ${n ? `<div style="margin-top:4px"><a href="#/inbox">${n === 1 ? t('1 suggestion is waiting in your Inbox') : t('{n} suggestions are waiting in your Inbox', { n })}</a></div>` : ''}
    <details style="margin-top:4px"><summary class="muted" style="cursor:pointer">${t('What was sent')}</summary><pre style="white-space:pre-wrap;margin:4px 0 0">${esc(r.sent)}</pre></details></div>`;
}

// For a page's onclick: Cancel on a run line. Returns true when the click was one.
export async function grokClick(e) {
  const c = e.target.closest('[data-grok-cancel]');
  if (!c) return false;
  c.disabled = true;
  try { await api('POST', `/api/grok/runs/${encodeURIComponent(c.dataset.grokCancel)}/cancel`, {}); } catch (err) { fail(err); }
  return true;
}

// kind: 'task' | 'action' | 'text'; ref: the task key or the action item id. Resolves true when a run was started.
export async function openGrokSheet({ kind, ref = '' }) {
  const st = await loadGrok();
  if (!st?.configured) {
    return modal({
      title: t('Connect Grok first'), body: `<p style="margin:0">${t('Add an xAI API key in Integrations to send work to Grok.')}</p>`,
      foot: `<button class="btn" data-close>${t('Close')}</button><button class="btn primary" data-go>${t('Open Integrations')}</button>`,
      onMount: (d, close) => { $('[data-go]', d).onclick = () => { close(); go('#/integrations'); }; },
    });
  }
  const free = kind === 'text';
  return modal({
    title: free ? t('Ask Grok') : t('Send to Grok'), wide: true,
    body: `<div class="stack">
      <label class="field"><span class="lbl">${free ? t('What should Grok do?') : t('Add to the request (optional)')}</span>
        <textarea id="gk-ask" rows="${free ? 4 : 2}" maxlength="2000" placeholder="${free ? t('Find a price for a standing desk') : t('Help me get this done: find what I need, and suggest follow-ups only if they are clearly useful.')}"></textarea></label>
      <label class="row small" id="gk-inc-row" style="gap:8px" hidden><input type="checkbox" id="gk-inc"> ${t('Include the meeting summary')}</label>
      <div class="banner warn small" id="gk-err" role="alert" hidden>${icon('alert')}<div class="grow" id="gk-err-text"></div></div>
      <div><div class="xsmall muted strong" style="margin-bottom:4px">${t('This is exactly what will be sent to xAI (Grok)')}</div>
        <pre id="gk-text" class="small" style="white-space:pre-wrap;margin:0;padding:8px 10px;background:var(--sunken);border:1px solid var(--line);border-radius:10px;min-height:48px"></pre>
        <div class="xsmall muted" style="margin-top:4px">${S.settings?.redactRemote ? t('Email addresses, phone numbers and keys are replaced by placeholders before it is sent.') : t('Nothing is hidden before it is sent.')} ${t('Grok can only suggest: anything it proposes waits in your Inbox until you approve it.')}</div></div></div>`,
    foot: `<button class="btn" data-close>${t('Cancel')}</button><button class="btn primary" data-send disabled>${icon('sparkles', 'sm')} ${t('Send to Grok')}</button>`,
    onMount: (d, close) => {
      const ask = $('#gk-ask', d), inc = $('#gk-inc', d), pre = $('#gk-text', d), send = $('[data-send]', d), box = $('#gk-err', d);
      const body = () => ({ subject: free ? { kind } : { kind, ref }, instruction: ask.value, includeMeeting: inc.checked });
      const problem = (m) => { box.hidden = !m; $('#gk-err-text', d).textContent = m || ''; };
      let seq = 0;
      const refresh = async () => {
        const mine = ++seq;
        if (free && !ask.value.trim()) { pre.textContent = ''; problem(''); send.disabled = true; return; }
        try {
          const p = await api('POST', '/api/grok/preview', body());
          if (mine !== seq) return;
          pre.textContent = p.sent; problem(''); send.disabled = false; $('#gk-inc-row', d).hidden = !p.meeting;
        } catch (e) { if (mine !== seq) return; pre.textContent = ''; send.disabled = true; problem(e.message); }
      };
      let timer = null;
      ask.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(refresh, 250); });
      inc.addEventListener('change', refresh);
      send.onclick = async () => {
        send.disabled = true;
        try { await api('POST', '/api/grok/runs', body()); done(t('Sent to Grok')); close(true); } catch (e) { send.disabled = false; problem(e.message); }
      };
      void refresh();
      ask.focus();
    },
  });
}
