'use strict';
// A Notion DATABASE followed as a source (read-only: nothing is ever written to Notion). The person picks a database (for example
// "Projects" or "Tasks") and maps its properties:
//   title (always the database's own title property) -> name · a status/select/checkbox -> open or done · a date -> due ·
//   a people property -> owner (matched to the people Undertalk knows by e-mail) · a relation -> project
// Every row is one item (kind 'database-row', meta.role says whether the database lists projects or tasks). Incremental: only rows
// edited after the newest one seen are asked for (a last_edited_time filter, oldest first, so a run that stops keeps its place).
// Notion does not list deleted rows, so once a day one full pass reads the ids and what is gone is tombstoned (never silently kept live).
//
// What is read follows the source's access grant (src/access/grants.js):
//   metadata: the title, status, due date and when it changed; NO text and no owners (who it is assigned to is "who")
//   part / all: the above plus the properties written out as text and the owners; the "never read" list (people, words) is applied first
const { titleOf } = require('../integrations/notion');
const { skippedRun, neverMatcher } = require('./chat');
const { levelOf, blockedReason } = require('../access/grants');

const every = 15 * 60_000;
const FULL_EVERY_MS = 24 * 3600_000;
const MAX_ROWS = 5000;
const PREVIEW = 5;
const PACE_MS = 340;                                    // Notion allows about 3 requests a second on average

const ID = /([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})/i;
const MAP_KEYS = ['status', 'date', 'person', 'relation'];

// The id out of what the person pasted (a database URL or the bare id) -> the dashed form Notion uses
function databaseId(raw) {
  const m = ID.exec(String(raw || '').replace(/\?.*$/, ''));
  return m ? m.slice(1).join('-').toLowerCase() : null;
}

function validate(config = {}) {
  const id = databaseId(config.databaseId || config.database);
  if (!id) throw Object.assign(new Error('Pick a Notion database (or paste its link).'), { status: 400 });
  const mapping = {};
  for (const k of MAP_KEYS) if (config.mapping?.[k]) mapping[k] = String(config.mapping[k]).slice(0, 120);
  const done = (Array.isArray(config.mapping?.doneValues) ? config.mapping.doneValues : String(config.mapping?.doneValues || '').split(',')).map((v) => String(v).trim()).filter(Boolean).slice(0, 20);
  if (done.length) mapping.doneValues = done;
  return { databaseId: id, role: config.role === 'projects' ? 'projects' : 'tasks', mapping };
}

const ready = ({ settings }) => !!settings.get('notion').token;
const plain = (rich) => (rich || []).map((r) => r.plain_text || r.text?.content || '').join('');
const day = (s) => (/^\d{4}-\d{2}-\d{2}/.test(s || '') ? s.slice(0, 10) : null);

// The name of the option a status/select property holds, or the checkbox as 'true'/'false'
function valueOf(prop) {
  if (!prop) return null;
  if (prop.type === 'status') return prop.status?.name || null;
  if (prop.type === 'select') return prop.select?.name || null;
  if (prop.type === 'multi_select') return (prop.multi_select || []).map((o) => o.name).join(', ') || null;
  if (prop.type === 'checkbox') return prop.checkbox ? 'true' : 'false';
  if (prop.type === 'rich_text') return plain(prop.rich_text) || null;
  return null;
}

// Is the row still open? A checkbox: unchecked. A status: not in the "Complete" group of the database (or one of doneValues). A select: needs doneValues.
function isOpen(prop, schemaProp, doneValues = []) {
  if (!prop) return true;
  if (prop.type === 'checkbox') return !prop.checkbox;
  const v = valueOf(prop);
  if (v == null) return true;
  if (doneValues.map((x) => x.toLowerCase()).includes(String(v).toLowerCase())) return false;
  if (prop.type === 'status') {
    const opt = prop.status?.id;
    const groups = schemaProp?.status?.groups || [];
    return !groups.some((g) => /^(complete|completed|done)$/i.test(g.name) && (g.option_ids || []).includes(opt));
  }
  return true;
}

const emailKey = (e) => String(e || '').trim().toLowerCase();
const entityByEmail = (db, email) => (email ? db.prepare("SELECT entity_id FROM entity_identities WHERE kind = 'email' AND value = ?").get(email)?.entity_id || null : null);

// One row (a Notion page) -> { id, title, url, edited, open, status, due, owners, relation }
function mapRow(page, mapping = {}, schema = {}, { db = null } = {}) {
  const props = page.properties || {};
  const sp = schema.properties || {};
  const title = titleOf(page) || 'Untitled';
  const sname = mapping.status;
  const owners = mapping.person && props[mapping.person]?.type === 'people'
    ? (props[mapping.person].people || []).map((p) => { const email = emailKey(p.person?.email); return { name: p.name || '', email, entityId: db ? entityByEmail(db, email) : null }; })
    : [];
  return {
    id: page.id, title, url: page.url || '', edited: page.last_edited_time || '', created: page.created_time || '',
    open: sname ? isOpen(props[sname], sp[sname], mapping.doneValues) : true,
    status: sname ? valueOf(props[sname]) : null,
    due: mapping.date ? day(props[mapping.date]?.date?.start) : null,
    owners,
    relation: mapping.relation ? (props[mapping.relation]?.relation || []).map((r) => r.id).slice(0, 20) : [],
  };
}

function rowItem(r, config, { metadataOnly = false, titles = {} } = {}) {
  const projects = r.relation.map((id) => titles[id] || id);
  const lines = [
    r.status ? `Status: ${r.status}` : '', r.due ? `Due: ${r.due}` : '',
    r.owners.length ? `Owner: ${r.owners.map((o) => o.name || o.email).join(', ')}` : '', projects.length ? `Project: ${projects.join(', ')}` : '',
  ].filter(Boolean);
  const meta = { databaseId: config.databaseId, role: config.role, notionId: r.id, open: r.open, status: r.status, due: r.due, relation: r.relation, updatedAt: r.edited };
  if (metadataOnly) meta.metadataOnly = true; else meta.owners = r.owners;
  return {
    externalId: r.id, kind: 'database-row', title: r.title, text: metadataOnly ? '' : lines.join('\n'), uri: r.url,
    occurredAt: Date.parse(r.edited) || Date.parse(r.created) || Date.now(), metaInHash: true, meta,
  };
}

const sleepOf = (ctx) => ctx.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

async function check(ctx, { config } = {}) {
  const c = validate(config);
  const client = ctx.integrations.notion();
  const db = await client.database(c.databaseId);
  const res = await client.queryDatabase(c.databaseId, { page_size: PREVIEW, sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }] });
  const preview = (res?.results || []).slice(0, PREVIEW).map((p) => { const r = mapRow(p, c.mapping, db); return { title: r.title, open: r.open, status: r.status, due: r.due, owners: r.owners.map((o) => o.name || o.email), relation: r.relation.length }; });
  return { ok: true, title: titleOf(db) || 'Database', properties: Object.entries(db.properties || {}).map(([name, p]) => ({ name, type: p.type })), preview };
}

async function sync({ source, items, settings, integrations, sleep, now = () => Date.now() }) {
  if (!settings.get('notion').token) throw Object.assign(new Error('Connect Notion first (Integrations).'), { permanent: true });
  const blocked = blockedReason(source, now());
  if (blocked) return skippedRun(blocked);
  const level = levelOf(source), metadataOnly = level === 'metadata';
  const config = source.config, m = neverMatcher(source.filter?.never);
  const client = integrations.notion();
  const pause = sleep || sleepOf({});
  const out = { created: 0, updated: 0, unchanged: 0, removed: 0, errors: 0 };
  const state = { since: '', lastFullAt: 0, ...(source.config?.dbSync || {}) };
  const full = !state.since || now() - state.lastFullAt >= FULL_EVERY_MS;
  const schema = await client.database(config.databaseId);
  const seen = new Set();
  let newest = state.since, n = 0, capped = false, cursor = null;
  const titles = {};
  try {
    for (;;) {
      const body = { page_size: 100, sorts: [{ timestamp: 'last_edited_time', direction: 'ascending' }], ...(!full && state.since ? { filter: { timestamp: 'last_edited_time', last_edited_time: { after: state.since } } } : {}), ...(cursor ? { start_cursor: cursor } : {}) };
      const res = await client.queryDatabase(config.databaseId, body);
      for (const p of res?.results || []) {
        if (n++ >= MAX_ROWS) { capped = true; break; }
        seen.add(p.id);
        if (p.last_edited_time > newest) newest = p.last_edited_time;
        if (p.archived || p.in_trash) { if (items.tombstone(source.id, p.id)) out.removed++; continue; }
        const r = mapRow(p, config.mapping, schema, { db: items.db });
        titles[r.id] = r.title;
        if (!m.empty && (m.text(r.title) || r.owners.some((o) => m.person(o.name) || m.email(o.email)))) { if (items.tombstone(source.id, p.id)) out.removed++; continue; }
        const a = items.upsert(source.id, rowItem(r, config, { metadataOnly, titles }));
        out[a.action === 'revived' ? 'updated' : a.action]++;
      }
      if (capped || !res?.has_more) break;
      cursor = res.next_cursor;
      await pause(PACE_MS);
    }
    if (full && !capped) { out.removed += items.tombstoneMissing(source.id, seen); state.lastFullAt = now(); }
    else if (full && capped) state.lastFullAt = now();
  } finally {
    items.updateSource(source.id, { config: { dbSync: { since: newest, lastFullAt: state.lastFullAt } } });   // what was read stays read, even when a rate limit stopped the run
  }
  items.updateSource(source.id, { cursor: String(now()) });
  return out;
}

module.exports = { kind: 'notion-db', every, validate, ready, check, sync, mapRow, rowItem, isOpen, databaseId };
