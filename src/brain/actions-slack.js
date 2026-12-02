'use strict';
// Post a meeting's summary, decisions and action items to a Slack channel (docs/adr/0011-writes-outside-the-app.md, issue #110).
// Same rules as src/brain/actions.js: proposed with the exact message, run only when approved, off unless a Slack source's grant lists
// `slack.postMeeting`. It posts with the bot token of the person's own Slack app (scope chat:write; the bot must be in the channel).
//
// What goes out is only what the person already sees on the meeting: the summary, the accepted decisions, the accepted promises with
// their owners. Never the transcript, never a meeting from a source kept on this computer (checked when proposing and again when running).
// Names are written as words: a person is @-mentioned only when their Slack account is known, and that link does not exist yet, so none is.
const crypto = require('node:crypto');
const { request } = require('../connectors/http');
const { urlsIn } = require('./actions-services');

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const SLACK = 'https://slack.com/api';
const LIMIT = 4000;
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 32);
const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// Slack treats & < > as syntax (<!channel>, <@U123>, links): in words they are escaped, so nothing in a title or a name can ping a room.
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const oneLine = (s, n = 200) => esc(String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n));

// Markdown (what the summary is written in) -> Slack mrkdwn. Written as small scans, line by line, not as backtracking patterns.
const keepChar = (ch) => { const c = ch.charCodeAt(0); return c === 9 || c === 10 || c > 31 && c !== 127; };   // control characters out; tab and new line stay
const LK0 = '\uE000', LK1 = '\uE001';                                   // private-use marks: a link waits here while the rest is escaped

// [label](https://...) -> a placeholder, remembering the pair
function takeLinks(text, links) {
  let out = '', i = 0;
  while (i < text.length) {
    const open = text.indexOf('[', i);
    if (open < 0) break;
    const mid = text.indexOf('](', open);
    const label = mid > open ? text.slice(open + 1, mid) : '';
    const close = mid > 0 ? text.indexOf(')', mid) : -1;
    const url = close > 0 ? text.slice(mid + 2, close) : '';
    if (label && !label.includes('\n') && !label.includes(']') && /^https?:\/\/\S+$/.test(url)) {
      links.push([label, url]);
      out += `${text.slice(i, open)}${LK0}${links.length - 1}${LK1}`;
      i = close + 1;
    } else { out += text.slice(i, open + 1); i = open + 1; }
  }
  return out + text.slice(i);
}

// **x** and __x__ -> *x* (complete pairs only)
function bold(line, mark) {
  const parts = line.split(mark);
  if (parts.length < 3) return line;
  const pairs = Math.floor((parts.length - 1) / 2);
  let out = parts[0];
  for (let k = 1; k < parts.length; k++) out += (k <= pairs * 2 ? '*' : mark) + parts[k];
  return out;
}

function mrkdwnLine(raw) {
  const line = raw.trimEnd();
  const lead = line.length - line.trimStart().length;
  const body = line.slice(lead);
  let hashes = 0;
  while (body[hashes] === '#') hashes++;
  if (hashes >= 1 && hashes <= 6 && isSpaceAt(body, hashes) && body.slice(hashes).trim()) return `*${body.slice(hashes).trim()}*`;
  let out = line;
  if ('-*+'.includes(body[0] || 'x') && isSpaceAt(body, 1)) out = `${line.slice(0, lead)}• ${body.slice(1).trimStart()}`;
  return bold(bold(out, '**'), '__');
}
const isSpaceAt = (t, i) => t[i] !== undefined && t[i].trim() === '';

function mrkdwn(md) {
  const links = [];
  const clean = Array.from(String(md ?? '').replace(/\r\n?/g, '\n')).filter(keepChar).join('').replace(/[\uE000\uE001]/g, '');
  const escaped = esc(takeLinks(clean, links)).split('\n').map(mrkdwnLine).join('\n');
  let out = escaped;
  links.forEach(([label, url], i) => { out = out.split(`${LK0}${i}${LK1}`).join(`<${url}|${esc(label)}>`); });
  while (out.includes('\n\n\n')) out = out.split('\n\n\n').join('\n\n');
  return out.trim();
}

// cut a text to at most n characters without leaving half a word at the end
function cutAtWord(text, n) {
  const cut = text.slice(0, n);
  const sp = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'), cut.lastIndexOf('\t'));
  return sp > 0 ? cut.slice(0, sp).trimEnd() : cut;
}

function message({ note, decisions, promises }) {
  const head = `*${oneLine(note.title || 'Meeting', 150)}*${note.startedAt || note.createdAt ? ` · ${day(note.startedAt || note.createdAt)}` : ''}`;
  const dec = decisions.length ? `*Decisions*\n${decisions.slice(0, 10).map((d) => `• ${oneLine(d.text)}`).join('\n')}` : '';
  const act = promises.length ? `*Action items*\n${promises.slice(0, 15).map((p) => `• ${oneLine(p.text)}${p.owner?.name ? ` — ${oneLine(p.owner.name, 60)}` : ''}${p.dueText ? ` (${oneLine(p.dueText, 40)})` : ''}`).join('\n')}` : '';
  const rest = [dec, act].filter(Boolean).join('\n\n');
  let summary = mrkdwn(note.summary?.trim() || '');
  const room = LIMIT - head.length - rest.length - 12;
  if (summary.length > room) summary = `${cutAtWord(summary, Math.max(0, room - 1))}…`;
  return [head, summary, rest].filter(Boolean).join('\n\n');
}

// The Slack channel the meeting's project is bound to on this source (#98), or null
function boundChannel(deps, noteId, sourceId) {
  for (const p of deps.projects?.rows() || []) {
    if (!deps.projects.noteIds(p.id)?.has(noteId)) continue;
    const b = deps.projects.bindings(p.id).find((x) => x.kind === 'slack' && x.sourceId === sourceId);
    if (b) return b.selector;
  }
  return null;
}

const call = (deps, path, body) => request(`${deps.bases?.slack || SLACK}/${path}`, { service: 'Slack', method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${deps.settings.get('slack').token}` }, body: JSON.stringify(body), fetchImpl: deps.fetchImpl, sleep: deps.sleep });
const slackError = (r) => err(`Slack: ${r.json?.error || 'failed'}${r.json?.error === 'missing_scope' ? ` (needs ${r.json.needed})` : ''}${r.json?.error === 'not_in_channel' ? ' (invite the app to the channel first)' : ''}`, 502);

function slackSource(deps, sourceId) {
  const s = deps.items.source(sourceId);
  if (!s || s.kind !== 'slack') throw err('Choose your Slack connection.', 404);
  return s;
}

const HANDLERS = {
  'slack.postMeeting': {
    label: 'Slack',
    provider: 'slack',
    writes: true,   // changes something outside Undertalk (docs/adr/0011-writes-outside-the-app.md, WRITE_KINDS in src/access/grants.js)
    ready: ({ settings }) => !!settings.get('slack').token,
    // input: { noteId, sourceId, channel? } to post; { sourceId, remove: { channel, ts } } to take a message back
    build({ noteId, sourceId, channel, remove } = {}, deps) {
      const source = slackSource(deps, sourceId);
      if (remove) {
        return { title: 'Delete the meeting message that was posted in Slack', args: { sourceId: source.id, remove: { channel: String(remove.channel), ts: String(remove.ts), key: String(remove.key || '') }, text: 'The message Undertalk posted is deleted from Slack.' } };
      }
      const note = deps.notes.get(noteId);
      if (!note) throw err('That meeting is not here.', 404);
      if (!deps.shareable(noteId)) throw err('This meeting is kept on this computer, so it is never posted anywhere else.', 403);
      const ch = String(channel || boundChannel(deps, noteId, source.id) || '').trim().replace(/^#/, '');
      if (!ch || /\s/.test(ch)) throw err('Name the Slack channel (or bind one to the meeting\'s project).');
      if (!(note.summary || '').trim()) throw err('This meeting has no summary yet. Enhance it first.', 409);
      const decisions = deps.assertions.list({ noteId, kind: 'decision', state: 'accepted', limit: 50 });
      const promises = deps.assertions.list({ noteId, kind: 'commitment', state: 'accepted', limit: 50 });
      const text = message({ note, decisions, promises });
      if (deps.memo?.get(`slack-post:${noteId}:${ch}`) === sha(text)) throw err('This summary was already posted to that channel.', 409);
      const where = /^[CGD][A-Z0-9]{7,}$/.test(ch) ? ch : `#${ch}`;
      return {
        title: `Post the summary of “${oneLine(note.title || 'the meeting', 60)}” in Slack ${where}`,
        args: { sourceId: source.id, noteId, channel: ch, text, sig: sha(text) },
        outbound: { recipients: [`slack:${where}`], urls: urlsIn(text), text },
      };
    },
    async run(args, deps) {
      slackSource(deps, args.sourceId);
      if (args.remove) {
        const r = await call(deps, 'chat.delete', { channel: args.remove.channel, ts: args.remove.ts });
        if (!r.json?.ok) throw slackError(r);
        if (args.remove.key) deps.memo?.set(args.remove.key, '');   // it may be posted again
        return { deleted: true };
      }
      if (!deps.shareable(args.noteId)) throw err('This meeting is no longer allowed to leave this computer, so nothing was posted.', 403);
      if (deps.memo?.get(`slack-post:${args.noteId}:${args.channel}`) === args.sig) return { posted: false, already: true };
      // links are not unfurled: Slack's servers would otherwise go and fetch whatever address the text holds
      const r = await call(deps, 'chat.postMessage', { channel: args.channel, text: args.text, mrkdwn: true, unfurl_links: false, unfurl_media: false });
      if (!r.json?.ok) throw slackError(r);
      deps.memo?.set(`slack-post:${args.noteId}:${args.channel}`, args.sig);
      return { posted: true, url: `https://slack.com/app_redirect?channel=${r.json.channel}&message_ts=${r.json.ts}`, ts: r.json.ts, channel: r.json.channel };
    },
    logDetail: (args, r) => (args.remove ? 'meeting message deleted' : r?.already ? 'meeting summary already posted' : `meeting summary posted to ${/^[CGD][A-Z0-9]{7,}$/.test(args.channel) ? 'a channel' : `#${args.channel}`}`),
    reverse: (args, r) => (r?.posted && r.ts ? { sourceId: args.sourceId, remove: { channel: r.channel, ts: r.ts, key: `slack-post:${args.noteId}:${args.channel}` } } : null),
  },
};

module.exports = { HANDLERS, mrkdwn, message };
