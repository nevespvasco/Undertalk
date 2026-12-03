'use strict';
// Telegram: the chats (DMs, groups, channels) the person ticked, as items: one item per chat per day, like Slack and Discord. Nothing is
// read from a chat that is not ticked. Each chat has its own settings (how far back, text or only who and when, kept on this computer),
// stored in config.chats; the source's access grant (src/access/grants.js) still decides the most that may be read and who may see it.
// See docs/adr/0029-telegram.md for the privacy model.
//
//   - Off unless a source of this kind exists. It starts at 'metadata' (who wrote, when, how many: no text) and stays on this computer.
//   - Two readers feed the same core (syncChats): Telegram Desktop's export (here, mode 'export') and a signed-in account (later).
//   - A chat set to "this computer only" stays local even when its source may be shown to a remote AI: it is only ever stricter.
//   - The source's "never read" list is applied before anything is stored. What leaves the list (an unticked chat, a chat put on the
//     never list, days beyond how far back) is purged, not tombstoned.
const path = require('node:path');
const crypto = require('node:crypto');
const { day, saveDays, add, skippedRun, filterNever, channelBlocked, purgeChannel, purgeChannelsExcept, purgeBefore } = require('./chat');
const { levelOf, blockedReason } = require('../access/grants');
const { normalizeConfig, newChat, cutoffOf, MAX_CHATS } = require('../telegram/chats');
const { readExport, locate } = require('./telegram-export');

const every = 15 * 60_000;
const defaultGrant = { readLevel: 'metadata', aiReach: 'local', mcp: false };
const err = (message, status = 400) => Object.assign(new Error(message), { status });

// An export needs no sign-in: the folder, file or ZIP is all it takes.
const ready = (ctx, config) => config?.mode === 'export';

// config: { mode: 'export', path, chats, autoInclude, defaults, manualOnly } (the chat settings are in src/telegram/chats.js)
function validate(config = {}) {
  if (config.mode !== 'export') throw err('The mode of a Telegram source must be "export".');
  const p = String(config.path || '').trim();
  if (!p) throw err('An export needs its folder, its result.json or its ZIP.');
  return { mode: 'export', path: path.resolve(p), ...normalizeConfig(config) };
}

async function check(ctx, { config = {} } = {}) {
  const cfg = validate(config);
  const e = readExport(cfg.path);
  return { ok: true, chats: e.chats.length, user: e.me?.name || '' };
}

const nameOf = (d) => d.name || d.key;
// a message of a supergroup or channel opens in Telegram by its link; a person's chat or a basic group has none
const uriOf = (channel, m) => (channel.id[0] === 'c' && m?.ref ? `https://t.me/c/${channel.id.slice(1)}/${m.ref}` : '');

// What one run reads, whichever reader supplied it.
//   dialogs:   [{ key, name, type, lastAt }]  every chat the reader can see (they are all remembered, so any can be ticked later)
//   messagesOf(dialog, { since }) -> [{ at, who, uid, text, ref }]  the messages of one ticked chat from `since` on
// -> { created, updated, unchanged, removed, errors }
async function syncChats({ source, items, dialogs, messagesOf, now }) {
  const level = levelOf(source), never = source.filter?.never;
  const out = { created: 0, updated: 0, unchanged: 0, removed: 0, errors: 0 };

  // Remember every chat that was seen. The person's own settings are never overwritten, and a tick made while this ran is kept.
  const first = normalizeConfig(items.source(source.id)?.config || source.config);
  const merged = { ...(items.source(source.id)?.config?.chats || source.config?.chats || {}) };
  for (const d of dialogs) {
    const cur = merged[d.key];
    if (cur) merged[d.key] = { ...cur, name: d.name, type: d.type, lastAt: d.lastAt || cur.lastAt || 0 };
    else if (Object.keys(merged).length < MAX_CHATS) merged[d.key] = newChat(d, first);
  }
  items.updateSource(source.id, { config: { chats: merged } });
  const cfg = normalizeConfig(items.source(source.id).config);

  const keep = new Set();
  for (const d of dialogs) {
    const rec = cfg.chats[d.key];
    if (!rec?.on) continue;
    const channel = { id: d.key, name: nameOf(d) };
    if (channelBlocked(never, channel)) { out.removed += purgeChannel(items, source, d.key); continue; }   // a chat that is on the never list
    keep.add(d.key);
    try {
      const history = rec.history || cfg.defaults.history;
      const since = cutoffOf(history, now);
      const messages = filterNever(never, channel, (await messagesOf(d, { since })).filter((m) => m.at >= since));
      add(out, saveDays({
        items, source, channel, messages, uriOf,
        metadataOnly: level === 'metadata' || rec.text === 'metadata',
        aiReach: rec.ai === 'local' ? 'local' : null,
      }));
      if (history !== 'all') out.removed += purgeBefore(items, source, d.key, day(since));   // narrowing how far back forgets the older days
    } catch (e) { if (e.code === 'unauthorized') throw e; out.errors++; }
  }
  // chats that are not ticked (or left the list) are forgotten; a ticked chat that this reader did not show this time is kept as it was
  for (const [key, rec] of Object.entries(cfg.chats)) if (rec.on && !dialogs.some((d) => d.key === key) && !channelBlocked(never, { id: key, name: rec.name })) keep.add(key);
  out.removed += purgeChannelsExcept(items, source, keep);
  return out;
}

// What a run depends on: when it is the same as last time, the export need not be read again.
const signature = (source, cfg, stamp) => crypto.createHash('sha1').update(JSON.stringify([
  stamp, levelOf(source), source.filter?.never || null, cfg.autoInclude, cfg.defaults,
  Object.entries(cfg.chats).map(([k, c]) => [k, c.on, c.history, c.text, c.ai, c.media]),
])).digest('hex');

async function syncExport({ source, items, cfg, now }) {
  const where = locate(cfg.path);
  if (source.config.exportSeen && source.config.exportSeen === signature(source, cfg, where.stamp)) return skippedRun('the export has not changed');
  const exp = readExport(cfg.path);
  const byKey = new Map(exp.chats.map((c) => [c.key, c]));
  const out = await syncChats({
    source, items, now,
    dialogs: exp.chats.map(({ key, name, type, lastAt }) => ({ key, name, type, lastAt })),
    messagesOf: (d) => byKey.get(d.key).messages,
  });
  const fresh = items.source(source.id);
  items.updateSource(source.id, { config: { exportSeen: signature(fresh, normalizeConfig(fresh.config), exp.stamp) } });
  return out;
}

async function sync({ source, items, now = () => Date.now() }) {
  const t = now();
  const blocked = blockedReason(source, t);
  if (blocked) return skippedRun(blocked);
  const cfg = validate(source.config || {});
  return syncExport({ source, items, cfg, now: t });
}

module.exports = { kind: 'telegram', every, defaultGrant, validate, ready, check, sync, syncChats };
