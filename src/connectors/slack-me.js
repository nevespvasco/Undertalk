'use strict';
// Slack, what is addressed to ME: direct messages (and group DMs) the person ticked, and the @mentions of them in the channels that are
// already read. Always through a USER token (xoxp-) the person added on purpose; the app's own bot token is never used here. See
// docs/adr/0006-slack-dms.md for the privacy model.
//
//   - Off unless a source of this kind exists. It starts at 'metadata' (who wrote, when, how many: no text) and stays on this computer.
//   - A DM or group DM is read only when its id is in config.conversations. Nothing else of the person's DMs is ever asked for.
//   - Mentions are looked for only in the channels of the person's enabled Slack sources (what is already read).
//   - The source's "never read" list (and that of the channel's own source) is applied before anything is stored.
//   - An ask with no reply: a message from somebody else, in a DM or mentioning me, that I have not answered after config.windowHours.
//     It is a flag on the day item (meta.awaitingReply + meta.awaiting), recomputed on every run for the last LOOKBACK_DAYS days.
//   - What leaves the list (an unticked conversation, a channel that left the Slack source, the never list) is purged, not tombstoned.
const { api, paginate, readMessages, toMessages, membersOf, channelsOf, slackUri, BASE } = require('./slack');
const { DAY, startOfDay, saveDays, add, skippedRun, neverMatcher, filterNever, channelBlocked } = require('./chat');
const { levelOf, blockedReason } = require('../access/grants');

const every = 15 * 60_000;
const LOOKBACK_DAYS = 7;
const DEFAULT_WINDOW_H = 48, MIN_WINDOW_H = 1, MAX_WINDOW_H = 120;     // an ask must be older than the window, and still inside the lookback
const MAX_FLAGGED = 20;
const defaultGrant = { readLevel: 'metadata', aiReach: 'local', mcp: false };

const userTokenOf = (settings) => { const t = settings.get('slack').userToken; return /^xoxp-/.test(t || '') ? t : ''; };
const ready = ({ settings }) => !!userTokenOf(settings);

// config: { conversations: [ids of the DMs / group DMs ticked], mentions: boolean (default true), windowHours }
function validate(config) {
  const conversations = [...new Set((Array.isArray(config.conversations) ? config.conversations : String(config.conversations || '').split(/[\s,]+/)).map((c) => String(c).trim()).filter((c) => /^[DGC][A-Z0-9]+$/.test(c)))].slice(0, 30);
  const mentions = config.mentions !== false;
  if (!conversations.length && !mentions) throw Object.assign(new Error('Tick at least one conversation, or keep the mentions on.'), { status: 400 });
  const h = Number(config.windowHours);
  const windowHours = Number.isFinite(h) && h > 0 ? Math.min(MAX_WINDOW_H, Math.max(MIN_WINDOW_H, Math.round(h))) : DEFAULT_WINDOW_H;
  return { conversations, mentions, windowHours };
}

// The DMs and group DMs the user token can see, to tick one: [{ id, name, kind: 'dm' | 'group' }]. Nothing is read from them.
async function conversationsOf(ctx, people) {
  const list = await paginate('conversations.list', { types: 'im,mpim', exclude_archived: 'true', limit: 200 }, ctx, 'channels');
  return list.map((c) => ({ id: c.id, kind: c.is_mpim ? 'group' : 'dm', name: c.is_mpim ? `Group DM ${c.name || c.id}` : `DM with ${people.get(c.user) || c.user || c.id}`, user: c.user || '' }));
}

async function check(ctx) {
  const token = userTokenOf(ctx.settings);
  if (!token) throw Object.assign(new Error('Add a Slack user token (xoxp-) first: the app token is never used for direct messages.'), { status: 412 });
  const j = await api('auth.test', {}, { token, base: ctx.bases?.slack || BASE, fetchImpl: ctx.fetchImpl, sleep: ctx.sleep });
  return { ok: true, team: j.team, user: j.user };
}

// the stored items whose id starts with a conversation / channel that is not in `keep` are forgotten for good
function purgeExcept(items, source, keep) {
  let n = 0;
  if (!items.db?.prepare) return n;
  for (const r of items.db.prepare('SELECT id, external_id FROM items WHERE source_id = ?').all(source.id)) if (!keep.has(String(r.external_id).split(':')[0])) { items.purgeItem(r.id); n++; }
  return n;
}
function purgeOne(items, source, id) {
  let n = 0;
  if (!items.db?.prepare) return n;
  for (const r of items.db.prepare('SELECT id, external_id FROM items WHERE source_id = ?').all(source.id)) if (String(r.external_id).split(':')[0] === id) { items.purgeItem(r.id); n++; }
  return n;
}

// Flags that outlived the lookback (an ask nobody can re-check any more) are dropped, not left to look pending forever.
function clearStale(items, source, before) {
  if (!items.db?.prepare) return;
  for (const r of items.db.prepare("SELECT id, meta FROM items WHERE source_id = ? AND deleted_at IS NULL AND occurred_at < ? AND json_extract(meta, '$.awaitingReply') = 1").all(source.id, before)) {
    const meta = JSON.parse(r.meta || '{}');
    items.setMeta(r.id, { ...meta, awaitingReply: false, awaiting: [] });
  }
}

const flagMeta = (flagged) => (d, list) => {
  const mine = flagged.filter((f) => list.some((m) => m.ref === f.ref));
  return { awaitingReply: mine.length > 0, awaiting: mine.slice(0, MAX_FLAGGED).map(({ ref, at, who }) => ({ ref, at, who })) };
};

async function sync({ source, items, settings, fetchImpl, bases = {}, sleep, now = () => Date.now() }) {
  const token = userTokenOf(settings);
  if (!token) throw Object.assign(new Error('Add a Slack user token (xoxp-) first: the app token is never used for direct messages.'), { permanent: true });
  const blocked = blockedReason(source, now());
  if (blocked) return skippedRun(blocked);
  const level = levelOf(source), metadataOnly = level === 'metadata', never = source.filter?.never;
  const cfg = validate(source.config || {});
  const windowMs = cfg.windowHours * 3_600_000;
  const ctx = { token, base: bases.slack || BASE, fetchImpl, sleep };
  const t = now(), since = startOfDay(t - LOOKBACK_DAYS * DAY);
  const me = (await api('auth.test', {}, ctx)).user_id;
  if (!me) throw Object.assign(new Error('Slack did not say whose token this is.'), { permanent: true });
  const out = { created: 0, updated: 0, unchanged: 0, removed: 0, errors: 0 };
  const people = new Map((await membersOf(ctx)).map((u) => [u.id, u.profile?.display_name || u.real_name || u.name || u.id]));
  const keep = new Set();                                                   // ids (conversation or channel) that are read in this run

  // what was kept of a conversation: the messages (never list applied), and the asks still waiting for me
  const store = ({ channel, all, asks, label = '', suffix = '' }) => {
    const kept = filterNever(never, channel, toMessages(all, people)).filter((m) => m.at >= since);
    const flagged = asks.filter((a) => kept.some((m) => m.ref === a.ref)).map((a) => ({ ref: a.ref, at: a.at, who: a.who }));
    add(out, saveDays({ items, source, channel, messages: kept, uriOf: slackUri, metadataOnly, suffix, label, metaOf: (d, list) => ({ ...flagMeta(flagged)(d, list), me: people.get(me) || '' }) }));
  };
  const waiting = (asks) => asks.filter((a) => t - a.at >= windowMs);      // not answered, and older than the window

  // ---- the DMs and group DMs that were ticked ----
  const ticked = new Set(cfg.conversations);
  if (ticked.size) {
    for (const c of await conversationsOf(ctx, people)) {
      if (!ticked.has(c.id)) continue;                                       // never asked for
      const channel = { id: c.id, name: c.name };
      if (channelBlocked(never, channel) || (c.user && neverMatcher(never).person(people.get(c.user), c.user))) { out.removed += purgeOne(items, source, c.id); continue; }
      keep.add(c.id);
      try {
        const all = await readMessages({ channelId: c.id, oldest: since, ctx, withReplies: false });
        const lastMine = all.filter((m) => m.user === me).reduce((a, m) => Math.max(a, Number(m.ts)), 0);
        const asks = all.filter((m) => m.user && m.user !== me && !m.bot_id && m.text && Number(m.ts) > lastMine).map((m) => ({ ref: m.ts, at: Math.round(Number(m.ts) * 1000), who: people.get(m.user) || m.user }));
        store({ channel, all, asks: waiting(asks) });
      } catch (e) { if (e.code === 'unauthorized') throw e; out.errors++; }
    }
  }

  // ---- @mentions of me, in the channels the person's Slack sources already read ----
  if (cfg.mentions) {
    const origin = items.sources().filter((s) => s.kind === 'slack' && s.enabled && levelOf(s) !== 'none' && !blockedReason(s, t));
    const known = origin.length ? await channelsOf(ctx, { memberOnly: true }) : [];
    const mention = new RegExp(`<@${me}(\\|[^>]*)?>`);
    for (const ch of known) {
      const from = origin.filter((s) => levelOf(s) === 'all' || (s.config?.channels || []).some((w) => w === ch.id || w === ch.name));
      if (!from.length) continue;
      const channel = { id: ch.id, name: `#${ch.name}` };
      if (channelBlocked(never, channel) || from.some((s) => channelBlocked(s.filter?.never, channel))) { out.removed += purgeOne(items, source, ch.id); continue; }
      keep.add(ch.id);
      try {
        const all = await readMessages({ channelId: ch.id, oldest: since, ctx, withReplies: true });
        const repliedIn = new Map();                                         // thread -> ts of my last message in it
        for (const m of all) if (m.user === me) { const th = m.thread_ts || m.ts; repliedIn.set(th, Math.max(repliedIn.get(th) || 0, Number(m.ts))); }
        const mentions = all.filter((m) => m.user && m.user !== me && !m.bot_id && mention.test(m.text || ''));
        const never2 = from.map((s) => s.filter?.never);                     // the channel's own source may also forbid a person or a word
        const visible = mentions.filter((m) => never2.every((n) => filterNever(n, channel, toMessages([m], people)).length));
        const asks = visible.filter((m) => (repliedIn.get(m.thread_ts || m.ts) || 0) <= Number(m.ts)).map((m) => ({ ref: m.ts, at: Math.round(Number(m.ts) * 1000), who: people.get(m.user) || m.user }));
        store({ channel, all: visible, asks: waiting(asks), label: 'mentions of me', suffix: ':mentions' });
      } catch (e) { if (e.code === 'unauthorized') throw e; out.errors++; }
    }
  }

  out.removed += purgeExcept(items, source, keep);                           // unticked conversations and channels that left the Slack sources
  clearStale(items, source, since);
  return out;
}

module.exports = { kind: 'slack-me', every, defaultGrant, validate, ready, check, sync, conversationsOf, userTokenOf, LOOKBACK_DAYS };
