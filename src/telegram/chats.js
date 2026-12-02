'use strict';
// What a Telegram chat is to the app, whichever way it was read (the account reader or Telegram Desktop's export): its key, its type and
// the person's settings for it. Pure: no files, no network. The connector (src/connectors/telegram.js) stores these in sources.config.
//
// The key of a chat is the same for both readers, so the same chat is one chat: u<id> a person (DMs, bots, saved messages), g<id> a basic
// group, c<id> a supergroup or a channel. The account API writes a channel as -100<id>; the export writes the bare id: both are c<id>.
const DAY = 86_400_000;

const PREFIX = {
  personal_chat: 'u', bot_chat: 'u', saved_messages: 'u', user: 'u',
  private_group: 'g', chat: 'g',
  private_supergroup: 'c', public_supergroup: 'c', private_channel: 'c', public_channel: 'c', supergroup: 'c', channel: 'c',
};
const CHANNELS = new Set(['private_channel', 'public_channel', 'channel']);
const TYPES = ['dm', 'group', 'channel'];
const HISTORY = ['7d', '30d', '90d', '1y', 'all'];
const HISTORY_DAYS = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 };
const MAX_CHATS = 2000;
const KEY = /^[ugc]\d+$/;

const bareId = (id) => String(id ?? '').replace(/^-100/, '').replace(/^-/, '');
const chatKey = (rawType, id) => `${PREFIX[rawType] || 'g'}${bareId(id)}`;
function typeOf(rawType) {
  if (PREFIX[rawType] === 'u') return 'dm';
  return CHANNELS.has(rawType) ? 'channel' : 'group';
}
const defaultTypeOf = (key) => (key[0] === 'u' ? 'dm' : 'group');

// How far back a chat is read, as the first moment (ms) that is kept; 0 for "all".
function cutoffOf(history, now) {
  const days = HISTORY_DAYS[history];
  return days ? Math.floor((now - days * DAY) / DAY) * DAY : 0;
}

const oneOf = (v, list, otherwise) => (list.includes(v) ? v : otherwise);

// One chat's settings as stored. history null = the default of the source; text 'metadata' = only who and when, whatever the source
// allows (it can only be stricter); ai 'local' = this chat never goes to a remote AI (it can only be stricter than the source).
function normalizeChat(c, key) {
  c = c && typeof c === 'object' ? c : {};
  return {
    on: c.on === true || c.on === 1,
    name: String(c.name || '').slice(0, 200),
    type: oneOf(c.type, TYPES, defaultTypeOf(key)),
    lastAt: Number.isFinite(Number(c.lastAt)) ? Math.max(0, Math.round(Number(c.lastAt))) : 0,
    history: oneOf(c.history, HISTORY, null),
    text: oneOf(c.text, ['source', 'metadata'], 'source'),
    ai: oneOf(c.ai, ['source', 'local'], 'source'),
    media: { voice: !!c.media?.voice, files: !!c.media?.files },
  };
}

// The settings that are shared by all the chats of a source: { chats, autoInclude, defaults, manualOnly }.
function normalizeConfig(config = {}) {
  const chats = {};
  for (const [key, c] of Object.entries(config.chats && typeof config.chats === 'object' ? config.chats : {})) {
    if (!KEY.test(key) || Object.keys(chats).length >= MAX_CHATS) continue;
    chats[key] = normalizeChat(c, key);
  }
  const auto = config.autoInclude || {};
  const d = config.defaults || {};
  return {
    chats,
    autoInclude: { dm: !!auto.dm, group: !!auto.group, channel: !!auto.channel },   // new chats of this type are read without asking
    defaults: { history: oneOf(d.history, HISTORY, '30d'), media: { voice: !!d.media?.voice, files: !!d.media?.files } },
    manualOnly: !!config.manualOnly,
  };
}

// A chat seen for the first time: off, unless its type was asked to join on its own.
const newChat = (dialog, cfg) => ({ ...normalizeChat({ name: dialog.name, type: dialog.type, lastAt: dialog.lastAt, media: cfg.defaults.media }, dialog.key), on: !!cfg.autoInclude[dialog.type] });

module.exports = { chatKey, typeOf, cutoffOf, normalizeChat, normalizeConfig, newChat, bareId, HISTORY, TYPES, MAX_CHATS, KEY, DAY };
