'use strict';
// Tasks and daily notes of a Markdown vault, read from the file's text (nothing is ever written back).
//   "- [ ] text" / "- [x] text" (also * and + bullets and numbered lists, nested by indentation), with the line number of the file.
//   Dates as people write them: Obsidian Tasks emoji (📅 due, ⏳ scheduled, 🛫 start, ✅ done), Dataview fields ([due:: 2026-12-01],
//   (scheduled:: …), also start and completion), and a plain ISO date at the end of the line (taken as the due date).
//   A date that is not a real day (2026-13-45) is ignored and left in the text. Fenced code blocks and the front matter hold no tasks.
//   A cancelled task ("- [-]") is not a task any more.
const MAX_TASKS = 200;

const LINE = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+\[([ xX\-/])\]\s+(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const ISO = '(\\d{4}-\\d{2}-\\d{2})';
const EMOJI = { due: '📅', scheduled: '⏳', start: '🛫', done: '✅' };
const FIELD = { due: 'due', scheduled: 'scheduled', start: 'start', done: 'completion' };
const PRIORITY = { '🔺': 'highest', '⏫': 'high', '🔼': 'medium', '🔽': 'low', '⏬': 'lowest' };

// '2026-02-30' -> null (not a day); '2026-12-01' -> itself
function realDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? s : null;
}

// One task line's text -> { text, due, scheduled, start, doneOn, priority }
function readMarkers(raw) {
  let rest = raw;
  const out = {};
  for (const [key, emoji] of Object.entries(EMOJI)) {
    rest = rest.replace(new RegExp(`${emoji}\\uFE0F?\\s*${ISO}`, 'u'), (all, d) => { const ok = realDay(d); if (ok && !out[key]) out[key] = ok; return ok ? '' : all; });
  }
  for (const [key, name] of Object.entries(FIELD)) {
    rest = rest.replace(new RegExp(`[\\[(]\\s*${name}\\s*::\\s*${ISO}\\s*[\\])]`, 'i'), (all, d) => { const ok = realDay(d); if (ok && !out[key]) out[key] = ok; return ok ? '' : all; });
  }
  for (const [mark, level] of Object.entries(PRIORITY)) if (rest.includes(mark)) { out.priority = out.priority || level; rest = rest.split(mark).join(''); }
  const tail = new RegExp(`\\s${ISO}\\s*$`).exec(` ${rest}`);
  if (tail && !out.due && realDay(tail[1])) { out.due = tail[1]; rest = rest.replace(new RegExp(`\\s*${ISO}\\s*$`), ''); }
  return { text: rest.replace(/\s{2,}/g, ' ').trim(), due: out.due || null, scheduled: out.scheduled || null, start: out.start || null, doneOn: out.done || null, priority: out.priority || null };
}

// The tasks of one file's raw text -> [{ text, done, line, depth, due, scheduled, start, doneOn, priority }] (at most MAX_TASKS)
function parseTasks(raw) {
  const lines = String(raw).split(/\r?\n/);
  let i = 0;
  if (/^---\s*$/.test(lines[0] || '')) { const end = lines.findIndex((l, n) => n > 0 && /^(---|\.\.\.)\s*$/.test(l)); if (end > 0) i = end + 1; }
  const out = [];
  let fence = null;
  const stack = [];                                                         // indentation widths of the open parents
  for (; i < lines.length && out.length < MAX_TASKS; i++) {
    const f = FENCE.exec(lines[i]);
    if (f) { fence = fence === f[1] ? null : fence || f[1]; continue; }
    if (fence) continue;
    const m = LINE.exec(lines[i]);
    if (!m) continue;
    if (m[2] === '-') continue;
    const width = m[1].replace(/\t/g, '    ').length;
    while (stack.length && stack[stack.length - 1] >= width) stack.pop();
    const depth = stack.length;
    stack.push(width);
    const { text, ...dates } = readMarkers(m[3]);
    if (!text) continue;
    out.push({ text: text.slice(0, 300), done: m[2].toLowerCase() === 'x', line: i + 1, depth, ...dates });
  }
  return out;
}

// ---- daily notes ----
// .obsidian/daily-notes.json { folder, format } -> { folder, format }; null when the vault has none (Obsidian's defaults then apply: root, YYYY-MM-DD).
function readDailyConfig(read) {
  let cfg = {};
  try { cfg = JSON.parse(read('.obsidian/daily-notes.json')) || {}; } catch { return null; }
  return { folder: String(cfg.folder || '').replace(/^\/+|\/+$/g, ''), format: String(cfg.format || 'YYYY-MM-DD') };
}

// A Moment format (YYYY, YY, MM, M, DD, D and literals) -> a matcher of a file name. null for a format with other tokens (weekday names...).
function dayMatcher(format) {
  if (/[a-zA-Z]/.test(format.replace(/YYYY|YY|MM|M|DD|D|\[[^\]]*\]/g, ''))) return null;
  const order = [];
  const re = format.replace(/\[([^\]]*)\]|YYYY|YY|MM|M|DD|D|[.*+?^${}()|\\/-]/g, (t, lit) => {
    if (lit != null) return lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (t === 'YYYY') { order.push('y'); return '(\\d{4})'; }
    if (t === 'YY') { order.push('yy'); return '(\\d{2})'; }
    if (t === 'MM' || t === 'M') { order.push('m'); return t === 'MM' ? '(\\d{2})' : '(\\d{1,2})'; }
    if (t === 'DD' || t === 'D') { order.push('d'); return t === 'DD' ? '(\\d{2})' : '(\\d{1,2})'; }
    return t === '/' ? '/' : `\\${t}`;
  });
  const rx = new RegExp(`^${re}$`);
  return (name) => {
    const m = rx.exec(name);
    if (!m) return null;
    const p = {};
    order.forEach((k, n) => { p[k] = +m[n + 1]; });
    const y = p.y ?? (p.yy != null ? 2000 + p.yy : null);
    return realDay(`${String(y).padStart(4, '0')}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`);
  };
}

// The day a vault-relative path is the daily note of ('2026-12-01'), or null. rel has no extension handling here: pass it with .md.
function dailyDateOf(config, rel) {
  if (!config) return null;
  const match = dayMatcher(config.format);
  if (!match) return null;
  const noExt = rel.replace(/\.(md|markdown)$/i, '');
  const prefix = config.folder ? `${config.folder}/` : '';
  if (prefix && !noExt.startsWith(prefix)) return null;
  return match(noExt.slice(prefix.length));
}

// Where today's note is (vault-relative, with .md), or null when the format is one we cannot write out.
function dailyPathFor(config, isoDay) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay || '');
  if (!m || !config || !dayMatcher(config.format)) return null;
  const [, y, mo, d] = m;
  const name = config.format.replace(/\[([^\]]*)\]|YYYY|YY|MM|M|DD|D/g, (t, lit) => lit != null ? lit : ({ YYYY: y, YY: y.slice(2), MM: mo, M: String(+mo), DD: d, D: String(+d) })[t]);
  return `${config.folder ? `${config.folder}/` : ''}${name}.md`;
}

module.exports = { parseTasks, readMarkers, realDay, readDailyConfig, dailyDateOf, dailyPathFor, MAX_TASKS };
