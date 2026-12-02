'use strict';
// Keep a project note up to date, in an Obsidian vault or on a Notion page (docs/adr/0011-writes-outside-the-app.md, issue #103).
// Two actions, same rules as src/brain/actions.js: proposed with the exact change, run only when approved, off unless the source's grant
// lists the kind AND the project has a note target (Projects.setNote). Only a marked block is managed: between
// `<!-- undertalk:project -->` and `<!-- /undertalk:project -->` in Markdown, or one callout block on the Notion page. The rest is never touched.
//
// What the block says is facts the app already holds, no AI: the project's meetings (as [[links]] named like the Obsidian export names its
// files), accepted decisions, open promises and the people in them. For Notion, a meeting that is not shareable (a source kept on this
// computer) is left out together with its decisions and promises, and this is checked again when the write runs.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWrite } = require('./writes');
const { readVaultFile, fileHash } = require('./vault-write');
const { applyBlock, readBlock, renderBlock, lineDiff, one } = require('./project-note');
const { ObsidianVault } = require('../integrations/obsidian');
const { slugFileName, ymd } = require('../integrations/format');
const { markdownToBlocks } = require('../integrations/notion');

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const VAULT_KINDS = ['obsidian', 'folder'];
const sig = (lines) => crypto.createHash('sha256').update(JSON.stringify(lines)).digest('hex').slice(0, 32);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const CALLOUT = 'Undertalk · ';

function needNote(deps, projectId, target) {
  const project = deps.projects.get(projectId);
  if (!project) throw err('That project is not here any more.', 404);
  const note = deps.projects.note(projectId);
  if (!note || note.target !== target) throw err('Choose where to keep this project\'s note first (on the project page). Until then nothing is kept up to date.', 412);
  const source = deps.items.source(note.sourceId);
  if (!source) throw err('That source is not connected any more.', 404);
  return { project, note, source };
}

// The facts of a project, ready for renderBlock. shareable(noteId) -> false leaves that meeting and what came from it out.
function factsOf(deps, project, { links, shareable = () => true, root = null }) {
  const m = deps.projects.members(project);
  const ok = new Set(m.meetings.filter((n) => shareable(n.id)).map((n) => n.id));
  const meetings = m.meetings.filter((n) => ok.has(n.id));
  const titleOf = new Map(meetings.map((n) => [n.id, n.title || 'Untitled']));
  const dayOf = (n) => ymd(new Date(n.startedAt || n.createdAt));
  const nameOf = (n) => links ? linkName(deps, n, root) : (n.title || 'Untitled');
  const decisions = m.decisions.filter((d) => d.state === 'accepted' && ok.has(d.noteId));
  const promises = m.promises.filter((p) => ok.has(p.noteId));
  const people = [...new Set(promises.map((p) => one(p.owner?.name, 80)).filter(Boolean))];
  const included = new Set([...meetings.slice(0, 8).map((n) => n.id), ...decisions.slice(0, 10).map((d) => d.noteId), ...promises.slice(0, 10).map((p) => p.noteId)]);
  const noteName = (id) => { const n = meetings.find((x) => x.id === id); return n ? nameOf(n) : titleOf.get(id); };
  return {
    noteIds: [...included],
    lines: renderBlock({
      name: project.name,
      meetings: meetings.map((n) => ({ name: nameOf(n), day: dayOf(n) })),
      decisions: decisions.map((d) => ({ text: d.text, meeting: noteName(d.noteId) })),
      promises: promises.map((p) => ({ text: p.text, owner: p.owner?.name, due: p.dueText })),
      people,
    }, { links }),
  };
}

// The name of a meeting's note in the vault: the file the Obsidian export already wrote for it, else the name it would write.
function linkName(deps, n, root) {
  try {
    const cfg = deps.settings?.get('obsidian') || {};
    if (cfg.vaultPath && root) {
      const v = new ObsidianVault({ vaultPath: cfg.vaultPath, folder: cfg.folder });
      if (v.root() === fs.realpathSync(root)) { const f = v.findById(v.resolve(v.folder), n.id); if (f) return path.basename(f).replace(/\.md$/i, ''); }
    }
  } catch { /* no such export: the name it would get */ }
  return slugFileName(n.title, n.startedAt || n.createdAt).replace(/\.md$/i, '');
}

const HANDLERS = {
  'vault.projectNote': {
    label: 'Obsidian vault',
    provider: 'vault',
    writes: true,   // changes something outside Undertalk (docs/adr/0011-writes-outside-the-app.md, WRITE_KINDS in src/access/grants.js)
    ready: ({ items }) => items.sources().some((s) => VAULT_KINDS.includes(s.kind) && s.enabled),
    // input: { projectId } to bring the block up to date; { projectId, restore: lines | null } for an undo (null removes the block)
    build({ projectId, restore } = {}, deps) {
      const { project, note, source } = needNote(deps, projectId, 'obsidian');
      if (!VAULT_KINDS.includes(source.kind)) throw err('That is not a vault or a folder of notes.', 404);
      const root = String(source.config?.path || '');
      if (!root) throw err('No folder is set for this source.', 409);
      const vault = new ObsidianVault({ vaultPath: root });
      const abs = vault.resolve(note.path);                              // confined to the vault
      const exists = fs.existsSync(abs);
      const f = exists ? readVaultFile(root, abs) : null;
      const lines = restore !== undefined ? restore : factsOf(deps, project, { links: true, root }).lines;
      const old = f ? readBlock(f.text) : null;
      if (same(old, lines) && (f || lines == null)) throw err('The project note is already up to date.', 409);
      if (lines == null && old == null) throw err('There is no Undertalk block in that note.', 409);
      const where = `${source.name || 'Vault'} › ${note.path}`;
      const head = !f ? `${where}\n(a new note, with this block)\n\n` : `${where}\n(only the block between the Undertalk markers changes)\n\n`;
      return {
        title: `${lines == null ? 'Remove the project block from' : f ? 'Update the project block in' : 'Create'} ${note.path} (${project.name})`,
        args: { sourceId: source.id, projectId, relPath: note.path, exists: !!f, fileHash: f ? fileHash(f.bytes) : null, before: old, after: lines, preview: head + lineDiff(old, lines || []) },
      };
    },
    async run(args, deps) {
      const { source } = needNote(deps, args.projectId, 'obsidian');
      if (source.id !== args.sourceId) throw err('The place for this note changed since it was shown, so nothing was written.', 409);
      const root = String(source.config?.path || '');
      const abs = new ObsidianVault({ vaultPath: root }).resolve(args.relPath);
      if (args.exists) {
        const f = readVaultFile(root, abs);
        if (same(readBlock(f.text), args.after) && (args.after != null || readBlock(f.text) == null)) return { changed: false, before: args.before, after: args.after };
        if (fileHash(f.bytes) !== args.fileHash) throw err('The note changed since this was shown, so nothing was written. Propose it again.', 409);
        atomicWrite(f.abs, Buffer.from(applyBlock(f.text, args.after), 'utf8'));
      } else {
        if (fs.existsSync(abs)) throw err('A note with that name appeared since this was shown, so nothing was written.', 409);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        new ObsidianVault({ vaultPath: root }).resolve(args.relPath);   // again, now that the folders exist (a link in the way)
        const title = deps.projects.get(args.projectId)?.name || 'Project';
        fs.writeFileSync(abs, applyBlock(`# ${one(title, 120)}\n`, args.after), { flag: 'wx' });
      }
      try { deps.rescan?.(args.sourceId); } catch { /* the watcher will see it */ }
      return { changed: true, created: !args.exists, before: args.before, after: args.after };
    },
    logDetail: (args, r) => (r?.changed === false ? 'project note already up to date' : args.after == null ? 'project block removed' : r?.created ? 'project note created' : 'project block updated'),
    reverse: (args, r) => (r?.changed ? { projectId: args.projectId, restore: args.before } : null),
  },

  'notion.projectNote': {
    label: 'Notion',
    provider: 'notion',
    writes: true,   // changes something outside Undertalk (docs/adr/0011-writes-outside-the-app.md, WRITE_KINDS in src/access/grants.js)
    ready: ({ settings }) => !!settings.get('notion').token,
    build({ projectId, restore } = {}, deps) {
      const { project, note, source } = needNote(deps, projectId, 'notion');
      const shareable = (id) => !!deps.shareable?.(id);
      const facts = restore !== undefined ? { lines: restore, noteIds: [] } : factsOf(deps, project, { links: false, shareable });
      const lines = facts.lines;
      const before = note.lastLines && note.blockId ? note.lastLines : null;
      if (lines != null && note.blockId && note.lastSig === sig(lines)) throw err('The project block in Notion is already up to date.', 409);
      if (lines == null && !note.blockId) throw err('There is no Undertalk block on that page.', 409);
      const where = `${source.name || 'Notion'} › page ${note.path}`;
      const body = lines == null ? 'The Undertalk block on this page is removed (nothing else on the page changes).' : lineDiff(before, lines);
      const text = (lines || []).join('\n');
      return {
        title: `${lines == null ? 'Remove the project block from' : before ? 'Update the project block on' : 'Add a project block to'} a Notion page (${project.name})`,
        args: { sourceId: source.id, projectId, pageId: note.path, noteIds: facts.noteIds, before, after: lines, preview: `${where}\n(only the “${CALLOUT.trim()}” block changes; the rest of the page is not touched)\n\n${body}` },
        outbound: { recipients: [`notion:${note.path}`], urls: [...new Set(text.match(/https?:\/\/\S+/g) || [])], text },
      };
    },
    async run(args, deps) {
      const { note } = needNote(deps, args.projectId, 'notion');
      if (note.path !== args.pageId) throw err('The page for this note changed since it was shown, so nothing was written.', 409);
      for (const id of args.noteIds || []) if (!deps.shareable?.(id)) throw err('A meeting in this block is no longer allowed to leave this computer, so nothing was written.', 403);
      const client = deps.integrations.notion();
      const cur = await findManaged(client, note);
      if (args.after == null) {
        if (cur) await client.deleteBlock(cur.id);
        deps.projects.setNoteState(args.projectId, { blockId: null, lastSig: null });
        return { changed: !!cur, before: args.before, after: null };
      }
      if (cur && note.lastSig === sig(args.after)) return { changed: false, before: args.before, after: args.after };
      const kids = markdownToBlocks(args.after.slice(1).join('\n').replace(/^\n+/, ''));
      let blockId;
      if (cur) {
        for (const c of await client.childrenOf(cur.id)) await client.deleteBlock(c.id);
        await client.appendBlocks(cur.id, kids);
        blockId = cur.id;
      } else {
        const made = await client.appendBlock(args.pageId, { object: 'block', type: 'callout', callout: { rich_text: [{ type: 'text', text: { content: String(args.after[0] || CALLOUT).replace(/^##\s*/, '').slice(0, 200) } }], icon: { type: 'emoji', emoji: '🎙️' }, children: kids.slice(0, 100) } });
        blockId = made?.id;
        if (kids.length > 100 && blockId) await client.appendBlocks(blockId, kids.slice(100));
      }
      deps.projects.setNoteState(args.projectId, { blockId: blockId || null, lastSig: sig(args.after), lastLines: args.after });
      return { changed: true, created: !cur, before: args.before, after: args.after };
    },
    logDetail: (args, r) => (r?.changed === false ? 'project block already up to date' : args.after == null ? 'project block removed' : r?.created ? 'project block added' : 'project block updated'),
    reverse: (args, r) => (r?.changed ? { projectId: args.projectId, restore: args.before } : null),
  },
};

// Our callout on the page: the one we remembered, else the first top-level callout titled "Undertalk · …". -> { id } or null
async function findManaged(client, note) {
  const isOurs = (b) => b?.type === 'callout' && String(b.callout?.rich_text?.[0]?.text?.content ?? b.callout?.rich_text?.[0]?.plain_text ?? '').startsWith(CALLOUT);
  let b = note.blockId ? await client.block(note.blockId) : null;
  if (b && (b.archived || !isOurs(b))) b = null;
  if (!b) b = (await client.childrenOf(note.path)).find(isOurs) || null;
  if (!b) return null;
  return { id: b.id };
}

module.exports = { HANDLERS };
