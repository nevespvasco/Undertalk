'use strict';
// An idea as a Markdown note for an Obsidian vault (docs/adr/0009-ideas-to-obsidian.md): the same conventions as the meeting export
// (src/integrations/format.js, obsidian.js): YAML frontmatter, [[wikilinks]], and one file per idea that is updated in place.
//
//   ---
//   title, created, updated, origin, status, projects: ["[[Atlas]]"], topics: ["[[Offline mode]]"], people: ["[[Ana Silva]]"], undertalk_idea_id
//   ---
//   # the first line of the idea
//   the idea
//   Source: [Slack #atlas](link)     Written by [[Ana Silva]]     Said while in: the window (only when it was kept)
//   ## Came up before
//   - [[an earlier idea in the same group]]   - [[a meeting before it that mentions the same words]]
//   <!-- undertalk:end -->
//   (whatever the person wrote below this line is kept when the note is updated)
const { yamlEscape, yamlList, slugFileName, ymd } = require('./format');
const { terms } = require('../brain/idea-similarity');

const END = '<!-- undertalk:end -->';
const STATUS = { open: 'open', promoted: 'promoted', dropped: 'archived' };

const clean = (s) => String(s ?? '').replace(/[[\]|#^]/g, '').replace(/\s+/g, ' ').trim();   // Obsidian forbids these inside a link target
const link = (name) => (clean(name) ? `[[${clean(name)}]]` : '');
const firstLine = (text) => String(text || '').split('\n')[0].trim().slice(0, 80) || 'Idea';
const noteName = (idea) => slugFileName(firstLine(idea.text), idea.createdAt).replace(/\.md$/i, '');

// ctx: { project, topic, person, group: [ideas older than this one in its group], meetings: [{ title, startedAt }], fileOf(idea) -> file name without .md }
function ideaToMarkdown(idea, ctx = {}) {
  const projects = [ctx.project].filter(Boolean).map(link).filter(Boolean);
  const topics = [ctx.topic].filter(Boolean).map(link).filter(Boolean);
  const people = [ctx.person].filter(Boolean).map(link).filter(Boolean);
  const head = ['---',
    `title: ${yamlEscape(firstLine(idea.text))}`,
    `created: ${yamlEscape(new Date(idea.createdAt).toISOString())}`,
    `updated: ${yamlEscape(new Date(idea.updatedAt || idea.createdAt).toISOString())}`,
    `origin: ${yamlEscape(idea.origin)}`,
    `status: ${yamlEscape(STATUS[idea.status] || idea.status)}`,
    ...yamlList('projects', projects),
    ...yamlList('topics', topics),
    ...(people.length ? yamlList('people', people) : []),
    `undertalk_idea_id: ${yamlEscape(idea.id)}`,
    '---', ''];
  const text = idea.text.trim();
  const body = [`# ${firstLine(idea.text)}`, '', ...(text === firstLine(text) ? [] : [text, ''])];   // a one-line idea is its own title
  if (idea.sourceContext) body.push(`> ${idea.sourceContext.replace(/\n+/g, ' ')}`, '');
  const facts = [];
  if (idea.sourceUri) facts.push(`Source: [${idea.sourceLabel ? `Slack ${String(idea.sourceLabel).replace(/[[\]]/g, '')}` : 'link'}](${idea.sourceUri})`);
  if (people.length) facts.push(`Written by ${people[0]}`);
  if (idea.sourceApp) facts.push(`Said in: ${String(idea.sourceApp).replace(/\n/g, ' ')}`);
  if (idea.sourceState === 'reaction-removed') facts.push('The reaction that saved it was removed');
  if (ctx.project) facts.push(`Project: ${link(ctx.project)}`);
  if (ctx.topic) facts.push(`Topic: ${link(ctx.topic)}`);
  if (facts.length) body.push(...facts.map((f) => `- ${f}`), '');
  const before = [
    ...(ctx.group || []).map((g) => `- ${link(ctx.fileOf ? ctx.fileOf(g) : noteName(g))} (${ymd(new Date(g.createdAt))})`),
    ...(ctx.meetings || []).map((m) => `- ${link(slugFileName(m.title, m.startedAt).replace(/\.md$/i, ''))}`),
  ].filter((x) => !x.includes('[[]]'));
  if (before.length) body.push('## Came up before', '', ...before, '');
  return `${head.join('\n')}\n${body.join('\n')}\n${END}\n`;
}

// The words of an idea to look for in earlier meetings: its most telling terms.
const searchWords = (text, n = 6) => [...terms(text).keys()].filter((w) => w.length > 3).slice(0, n).join(' ');

module.exports = { ideaToMarkdown, noteName, searchWords, firstLine, END };
