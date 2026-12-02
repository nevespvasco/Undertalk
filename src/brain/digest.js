'use strict';
// The morning digest: "Your day" (src/brain/day.js) brought to the person at a set time instead of waiting to be opened.
//   1. a desktop notification with COUNTS only (never a name, a title or a line of a message): event 'digest.ready'
//   2. optionally a copy in today's Obsidian daily note, between marker comments (the rest of the note is never touched)
//   3. optionally a Slack message to yourself
// 2 and 3 write outside the app, so each is off by default and is only ever PROPOSED as an action (src/brain/actions.js): the person reads
// exactly what would be written or sent and approves it, every time (docs/adr/0008-morning-digest.md). Nothing here runs it.

const MARK_OPEN = '<!-- undertalk:day -->';
const MARK_CLOSE = '<!-- /undertalk:day -->';
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// 'HH:MM' -> minutes since midnight, or null
function minutesOf(time) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(time || '').trim());
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Is today's digest due? Once per day: after the set time, on a day that counts, and not yet done today. A laptop that slept through the
// time (or an app that was closed) runs it once when it wakes; a second look the same day finds `lastDay` already set and does nothing.
function isDue(cfg, now, { evening = false } = {}) {
  if (!(evening ? cfg?.wrap : cfg?.enabled)) return false;
  const at = minutesOf(evening ? cfg.wrapTime : cfg.time);
  if (at == null) return false;
  const d = new Date(now);
  if (cfg.weekdaysOnly && (d.getDay() === 0 || d.getDay() === 6)) return false;
  if ((evening ? cfg.lastWrapDay : cfg.lastDay) === dayKey(now)) return false;
  return d.getHours() * 60 + d.getMinutes() >= at;
}

// how many of what: the only thing the notification says
function counts(day) {
  const n = (id) => day.sections.find((s) => s.id === id)?.lines.length || 0;
  const review = day.sections.find((s) => s.id === 'review')?.lines[0]?.count || 0;
  return { meetings: n('meetings'), waiting: n('waiting'), owed: n('owed'), review };
}

const link = (l) => (l.source?.uri && /^https?:\/\//.test(l.source.uri) ? l.source.uri : l.source?.uri?.startsWith('#/') ? `undertalk://${l.source.uri}` : null);
const one = (s) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/<!--/g, '<!—').trim();

// The digest as Markdown for the daily note: everything on the page, each line with its link back. It stays on this computer.
function markdown(day, { title = 'Your day' } = {}) {
  const out = [`## ${title}`];
  const names = { meetings: 'Meetings', waiting: 'Waiting on you', owed: 'Owed to you', projects: 'Projects', review: 'To review' };
  for (const s of day.sections) {
    if (s.lines.every((l) => l.private)) continue;   // ideas are private: never copied into the vault by the digest (docs/adr/0015-idea-groups.md)
    out.push('', `### ${names[s.id] || s.id}`);
    for (const l of s.lines) {
      if (l.private) continue; const u = link(l); out.push(`- ${one(l.text)}${u ? ` ([open](${u}))` : ''}`); }
  }
  return out.join('\n');
}

// The digest for Slack: it leaves this computer, so it is counts plus only the lines whose own source may be shared
// (mayShare(kind, id): the grant, src/access/grants.js). A calendar event, a reminder or a hand-made promise has no grant: counts only.
function slackText(day, { mayShare = () => false, title = 'Your day' } = {}) {
  const c = counts(day);
  const out = [`*${title}*: ${c.meetings} meeting${c.meetings === 1 ? '' : 's'}, ${c.waiting} waiting on you, ${c.owed} owed to you${c.review ? `, ${c.review} to review` : ''}.`];
  for (const s of day.sections) for (const l of s.lines) {
    const r = l.ref;
    if (r && (r.kind === 'note' || r.kind === 'item') && mayShare(r.kind, r.id)) out.push(`• ${one(l.text)}`);
  }
  return out.join('\n');
}

// the daily note's path from a pattern like "Daily/YYYY-MM-DD" (YYYY MM DD only), always ending in .md
function notePath(pattern, ms) {
  const d = new Date(ms);
  const p = String(pattern || 'YYYY-MM-DD').replace(/YYYY/g, d.getFullYear()).replace(/MM/g, pad(d.getMonth() + 1)).replace(/DD/g, pad(d.getDate()));
  return /\.md$/i.test(p) ? p : `${p}.md`;
}

// Put the block into the note: replace what is between the markers, else add it at the end. Nothing outside the markers changes.
function upsertBlock(existing, md) {
  const block = `${MARK_OPEN}\n${md}\n${MARK_CLOSE}`;
  if (existing == null || existing === '') return `${block}\n`;
  const a = existing.indexOf(MARK_OPEN);
  const b = a < 0 ? -1 : existing.indexOf(MARK_CLOSE, a);
  if (a >= 0 && b >= 0) return existing.slice(0, a) + block + existing.slice(b + MARK_CLOSE.length);
  return `${existing}${existing.endsWith('\n') ? '' : '\n'}\n${block}\n`;
}

class Digest {
  constructor({ days, settings, actions = null, bus = null, calendarEvents = async () => [], access, now = () => Date.now() }) {
    if (!access) throw new Error('Digest needs access (src/access)');
    Object.assign(this, { days, settings, actions, bus, calendarEvents, access, now });
    this.timer = null; this.busy = false;
  }

  config() { return this.settings.get('digest'); }

  // Run today's digest if it is due. Marks the day first, so a crash or a second look never repeats it.
  async tick() {
    const cfg = this.config();
    if (this.busy || !isDue(cfg, this.now())) return null;
    this.busy = true;
    try {
      this.settings.update({ digest: { lastDay: dayKey(this.now()) } });
      return await this.run();
    } finally { this.busy = false; }
  }

  // The evening counterpart: a counts-only notification that today can be wrapped up. Nothing is written anywhere.
  async tickWrap() {
    if (this.busyWrap || !isDue(this.config(), this.now(), { evening: true })) return null;
    this.busyWrap = true;
    try {
      this.settings.update({ digest: { lastWrapDay: dayKey(this.now()) } });
      const w = await this.days.wrapUp();
      const n = (id) => w.sections.find((x) => x.id === id)?.lines.length || 0;
      const c = { done: n('done'), open: n('open'), promised: n('promised') };
      if (w.empty) return { counts: c };
      this.bus?.publish('digest.wrap-ready', { counts: c, at: this.now() });
      return { counts: c };
    } finally { this.busyWrap = false; }
  }

  // Build today's day and hand it on. Also what "Send me the digest now" calls.
  async run() {
    const cfg = this.config();
    const day = await this.days.build({ events: await this.calendarEvents().catch(() => []) });
    if (day.empty) return { day, counts: counts(day), proposed: [] };
    const c = counts(day);
    this.bus?.publish('digest.ready', { counts: c, at: this.now() });
    const proposed = [];
    const propose = (kind, input) => { try { proposed.push(this.actions.propose(kind, input, { origin: 'digest' }).id); } catch (e) { this.bus?.publish('digest.failed', { kind, message: e.message }); } };
    if (this.actions && cfg.obsidian) propose('obsidian.daily', { path: notePath(cfg.dailyNote, day.date), text: markdown(day) });
    if (this.actions && cfg.slack && cfg.slackUser) propose('slack.post', { channel: cfg.slackUser, text: slackText(day, { mayShare: (k, id) => this.access.may('ai.remote', k, id) }) });
    return { day, counts: c, proposed };
  }

  start(everyMs = 60_000) {
    if (this.timer) return;
    const go = () => { this.tick().catch(() => {}); this.tickWrap().catch(() => {}); };
    go();
    this.timer = setInterval(go, everyMs);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); this.timer = null; }
}

module.exports = { Digest, isDue, counts, markdown, slackText, notePath, upsertBlock, dayKey, MARK_OPEN, MARK_CLOSE };
