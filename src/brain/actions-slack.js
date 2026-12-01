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

// Markdown (what the summary is written in) -> Slack mrkdwn
function mrkdwn(md) {
  const links = [];
  let t = String(md ?? '').replace(/\r\n?/g, '\n').replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, label, url) => { links.push([label, url]); return `\u0000${links.length - 1}\u0000`; });
  t = esc(t)
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*(?!\s)(.+?)(?<!\s)\*\*/g, '*$1*').replace(/__(?!\s)(.+?)(?<!\s)__/g, '*$1*')
    .replace(/^(\s*)[-*+]\s+/gm, '$1• ')
    .replace(/\u0000(\d+)\u0000/g, (m, i) => `<${links[+i][1]}|${esc(links[+i][0])}>`);
  return t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

function message({ note, decisions, promises }) {
  const head = `*${oneLine(note.title || 'Meeting', 150)}*${note.startedAt || note.createdAt ? ` · ${day(note.startedAt || note.createdAt)}` : ''}`;
  const dec = decisions.length ? `*Decisions*\n${decisions.slice(0, 10).map((d) => `• ${oneLine(d.text)}`).join('\n')}` : '';
  const act = promises.length ? `*Action items*\n${promises.slice(0, 15).map((p) => `• ${oneLine(p.text)}${p.owner?.name ? ` — ${oneLine(p.owner.name, 60)}` : ''}${p.dueText ? ` (${oneLine(p.dueText, 40)})` : ''}`).join('\n')}` : '';
  const rest = [dec, act].filter(Boolean).join('\n\n');
  let summary = mrkdwn(note.summary?.trim() || '');
  const room = LIMIT - head.length - rest.length - 12;
  if (summary.length > room) summary = `${summary.slice(0, Math.max(0, room - 1)).replace(/\s+\S*$/, '')}…`;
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
