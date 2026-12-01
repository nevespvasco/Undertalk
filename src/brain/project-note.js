'use strict';
// The managed block of a project note (docs/adr/0011-writes-outside-the-app.md). Undertalk owns the text between two markers and
// nothing else: the rest of the note, byte for byte, is the person's. Pure functions, no files and no network here.
const START = '<!-- undertalk:project -->';
const END = '<!-- /undertalk:project -->';
const CAPS = { meetings: 8, decisions: 10, promises: 10, people: 12 };

const eolOf = (text) => (String(text).includes('\r\n') ? '\r\n' : '\n');
const err = (message) => Object.assign(new Error(message), { status: 409 });

// where the block is: { s, e } offsets (s = start of the opening marker, e = end of the closing one), or null
function locate(text) {
  const s = text.indexOf(START), e = text.indexOf(END);
  if (s < 0 && e < 0) return null;
  if (s < 0 || e < 0 || e < s) throw err('The note has one Undertalk marker without the other (or in the wrong order), so it is not changed. Fix or remove the marker and try again.');
  if (text.indexOf(START, s + START.length) >= 0 || text.indexOf(END, e + END.length) >= 0) throw err('The note has more than one Undertalk block, so it is not changed.');
  return { s, e: e + END.length };
}

// the lines inside the block, or null when there is none
function readBlock(text) {
  const at = locate(String(text));
  if (!at) return null;
  const inner = String(text).slice(at.s + START.length, at.e - END.length).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  return inner === '' ? [] : inner.split(/\r?\n/);
}

// The note with its block set to `lines` (null removes the block). Everything outside the markers is the same bytes; new lines use the
// note's own line ending. A note without a block gets one at the end, after a blank line.
function applyBlock(text, lines) {
  const src = String(text);
  const eol = eolOf(src);
  const at = locate(src);
  const block = lines == null ? null : `${START}${eol}${lines.length ? `${lines.join(eol)}${eol}` : ''}${END}`;
  if (at) {
    if (block != null) return src.slice(0, at.s) + block + src.slice(at.e);
    let from = at.s, to = at.e;
    if (src.startsWith(eol, to)) to += eol.length;
    if (from >= 2 * eol.length && src.slice(from - 2 * eol.length, from) === eol + eol) from -= eol.length;   // the blank line we added before it
    return src.slice(0, from) + src.slice(to);
  }
  if (block == null) return src;
  let base = src;
  if (base !== '' && !base.endsWith(eol)) base += eol;
  if (base !== '') base += eol;
  return `${base}${block}${eol}`;
}

// ---- what the block says: facts only, no AI, no checkboxes (a "- [ ]" here would become a task on the Tasks page) ----
const one = (s, n = 200) => String(s ?? '').replace(/<!--|-->/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const wiki = (name) => `[[${one(name, 150).replace(/[[\]|#^]/g, '').trim()}]]`;

// facts: { name, meetings: [{ name, day }], decisions: [{ text, meeting }], promises: [{ text, owner, due }], people: [name] }
// links: Obsidian wikilinks (true) or plain words (Notion)
function renderBlock(facts, { links = true } = {}) {
  const ref = (n) => (links ? wiki(n) : one(n, 120));
  const out = [`## Undertalk · ${one(facts.name, 120)}`];
  const sec = (title, rows) => { if (rows.length) out.push('', `**${title}**`, ...rows); };
  sec('Meetings', (facts.meetings || []).slice(0, CAPS.meetings).map((m) => `- ${ref(m.name)}${m.day ? ` · ${m.day}` : ''}`));
  sec('Decisions', (facts.decisions || []).slice(0, CAPS.decisions).map((d) => `- ${one(d.text)}${d.meeting ? ` (${ref(d.meeting)})` : ''}`));
  sec('Open promises', (facts.promises || []).slice(0, CAPS.promises).map((p) => `- ${one(p.text)}${p.owner ? ` · ${one(p.owner, 60)}` : ''}${p.due ? ` · ${one(p.due, 40)}` : ''}`));
  sec('People', (facts.people || []).slice(0, CAPS.people).map((n) => `- ${links ? wiki(n) : one(n, 80)}`));
  return out;
}

// A small line diff for the proposal: "  " kept, "- " removed, "+ " added. null as the old side = nothing there yet.
function lineDiff(oldLines, newLines) {
  const a = oldLines || [], b = newLines || [];
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push(`  ${a[i]}`); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(`- ${a[i++]}`); else out.push(`+ ${b[j++]}`);
  }
  while (i < n) out.push(`- ${a[i++]}`);
  while (j < m) out.push(`+ ${b[j++]}`);
  return out.join('\n');
}

module.exports = { START, END, applyBlock, readBlock, renderBlock, lineDiff, wiki, one };
