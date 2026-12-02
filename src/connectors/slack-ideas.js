'use strict';
// Ideas from Slack: a message you react to with the idea emoji (default :bulb:, setting slack.ideaEmoji) is saved to Ideas with a link
// back to the message and the channel name. docs/adr/0014-ideas-from-slack.md, specs/idea-slack-reactions/spec.md.
//
// Read-only: only reactions.list, reactions.get, conversations.replies and the lists the channel sync already reads. Nothing is ever
// written to Slack (no reaction, no message). It asks Slack, with YOUR user token (reactions.list shows the reactions of the token's own
// user; scope reactions:read), which messages you reacted to. Off until slack.ideaReactions is switched on.
//
// What may be read follows the Slack source's grant, exactly like the channel sync:
//   none / metadata  nothing (no text may be read)
//   part             only the channels the source lists, minus the "never read" list (channels, people, words)
//   all              the channels the user is in, minus the same list
// Direct and group messages are never read here: they need the user token and the grant of issue #88, which is not built; a channel is
// only one that conversations.list returns as public or private.
//
// Incremental and idempotent: each run reads your most recent reactions (LOOK_BACK_PAGES x PAGE = the last 500, newest reaction first),
// so a reaction added to an old message today is among them. An idea is keyed by (source, channel, message), so reading it again is no
// new idea. Removing the reaction keeps the idea (it may have been edited) and marks its source "reaction removed"; reacting again
// clears the mark.
const { api, peopleOf, channelsOf, clean, slackUri, BASE } = require('./slack');
const { channelBlocked, filterNever, neverMatcher } = require('./chat');
const { levelOf, blockedReason } = require('../access/grants');

const PAGE = 100;
const LOOK_BACK_PAGES = 5;
const MAX_CHECKS = 25;           // "was the reaction removed?" questions per run
const CONTEXT_CHARS = 300;

const stripSkin = (name) => String(name || '').split('::')[0];
const hasMyReaction = (message, emoji, uid) => (message?.reactions || []).some((r) => stripSkin(r.name) === emoji && (r.users || []).includes(uid));
const keyOf = (sourceId, channel, ts) => `slack:${sourceId}:${channel}:${ts}`;

// -> { created, removed, seen } or { skipped } / { error }. Never throws: the channel sync does not fail because of this.
async function capture({ source, settings, ideas, entities, fetchImpl, bases = {}, sleep, now = () => Date.now() }) {
  const cfg = settings.get('slack');
  if (!cfg.ideaReactions || !ideas) return null;
  if (!cfg.userToken) return { skipped: 'needs a user token (reactions:read) in Settings' };
  const level = levelOf(source);
  if (blockedReason(source, now()) || level === 'metadata') return { skipped: 'this source may not read message text' };
  const ctx = { token: cfg.userToken, base: bases.slack || BASE, fetchImpl, sleep };
  const emoji = cfg.ideaEmoji || 'bulb';
  try {
    const me = await api('auth.test', {}, ctx);
    const uid = me.user_id, team = me.team_id || me.team || '';
    const never = source.filter?.never;
    const known = new Map((await channelsOf(ctx, { memberOnly: true })).map((c) => [c.id, c]));
    const listed = new Set((source.config?.channels || []).map((c) => String(c).replace(/^#/, '')));
    const mayRead = (id) => {
      const ch = known.get(id);
      if (!ch) return null;                                                          // a DM, or a channel the user cannot see
      if (level !== 'all' && !listed.has(ch.id) && !listed.has(ch.name)) return null; // not one this source reads
      return channelBlocked(never, { id: ch.id, name: `#${ch.name}` }) ? null : ch;
    };
    let people = null;
    const names = async () => (people ||= await peopleOf(ctx));

    // the user's recent reactions, newest first (cursor pages; the cap is the documented look-back)
    const found = [];
    let cursor;
    for (let i = 0; i < LOOK_BACK_PAGES; i++) {
      const j = await api('reactions.list', { user: uid, full: 'true', limit: PAGE, cursor }, ctx);
      found.push(...(j.items || []));
      cursor = j.response_metadata?.next_cursor;
      if (!cursor) break;
    }
    const out = { created: 0, removed: 0, seen: 0 };
    const present = new Set();
    for (const item of found) {
      if (item.type !== 'message' || !item.message || !hasMyReaction(item.message, emoji, uid)) continue;
      const ch = mayRead(item.channel);
      if (!ch) continue;
      const m = item.message, ref = keyOf(source.id, ch.id, m.ts);
      present.add(ref);
      out.seen++;
      const nm = await names();
      const who = nm.get(m.user) || m.username || m.bot_profile?.name || m.user || 'someone';
      const text = clean(m.text, nm).trim();
      if (!text || !filterNever(never, { id: ch.id, name: `#${ch.name}` }, [{ who, uid: m.user, text }]).length) continue;   // a never-read person or word
      // the thread parent, for context (a reply alone often makes no sense)
      let context = '';
      if (m.thread_ts && m.thread_ts !== m.ts) {
        try {
          const r = await api('conversations.replies', { channel: ch.id, ts: m.thread_ts, limit: 1 }, ctx);
          const parent = (r.messages || []).find((x) => x.ts === m.thread_ts);
          const ptext = parent ? clean(parent.text, nm).trim() : '';
          if (ptext && !neverMatcher(never).text(ptext) && !neverMatcher(never).person(nm.get(parent.user), parent.user)) context = `${nm.get(parent.user) || parent.user || 'someone'}: ${ptext}`.slice(0, CONTEXT_CHARS);
        } catch { /* the parent is context only */ }
      }
      const personId = m.user && entities ? entities.resolve({ name: who, account: team ? `slack:${team}:${m.user}` : `slack:${m.user}` }) : null;
      const r = ideas.addFromSource({ text, origin: 'slack', ref, sourceId: source.id, uri: m.permalink || slackUri(ch, { ref: m.ts }), label: `#${ch.name}`, context, personId });
      if (r.created) out.created++;
    }
    // ideas this source made whose reaction is no longer in the list: ask about each one (the list is only the recent ones) before saying so
    let checks = 0;
    for (const idea of ideas.fromSource(source.id)) {
      if (idea.origin !== 'slack' || present.has(idea.sourceRef) || checks >= MAX_CHECKS) continue;
      const [, , channel, ts] = idea.sourceRef.split(':');
      checks++;
      try {
        const g = await api('reactions.get', { channel, timestamp: ts, full: 'true' }, ctx);
        if (!hasMyReaction(g.message, emoji, uid)) { ideas.markSource(idea.id, 'reaction-removed'); out.removed++; }
      } catch { /* the message is gone or cannot be read: left as it is */ }
    }
    return out;
  } catch (e) {
    return { error: e.message };
  }
}

module.exports = { capture, PAGE, LOOK_BACK_PAGES };
