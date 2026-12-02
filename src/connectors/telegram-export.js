'use strict';
// Telegram Desktop's own export (Settings → Advanced → Export Telegram data, format "Machine-readable JSON"): a folder with result.json,
// the file itself, or the folder as a ZIP. It is the allowed way to bring a whole history in without signing in. The result is the same
// chat shape the account reader makes, so a chat looks the same whichever way it came: { key, name, type, lastAt, messages }.
// Photos, voice files and the rest of the export folder are not read here: a message that has one becomes a short placeholder.
const fs = require('node:fs');
const path = require('node:path');
const { readZip } = require('../importers/zip');
const { chatKey, typeOf } = require('../telegram/chats');

const MAX_MESSAGES = 300_000;
const MAX_BYTES = 400 * 1024 * 1024;     // result.json of a very long history; more than this is not read into memory
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const notAnExport = () => err('This does not look like a Telegram export (no chats in it). Export again from Telegram Desktop and choose "Machine-readable JSON".');

// Where the export is and a stamp of it (modified time and size), without reading it: an export that has not changed is not read again.
function locate(p) {
  const given = String(p || '').trim();
  let st;
  try { st = fs.statSync(given); } catch { throw Object.assign(err(`There is no such file or folder: ${given}`), { permanent: true }); }
  let file = given, kind = 'json';
  if (st.isDirectory()) {
    file = path.join(given, 'result.json');
    try { st = fs.statSync(file); } catch { throw Object.assign(err('This folder has no result.json. In Telegram Desktop, export again and choose the "Machine-readable JSON" format.'), { permanent: true }); }
    kind = 'dir';
  } else if (/\.zip$/i.test(given)) kind = 'zip';
  if (st.size > MAX_BYTES) throw err('This export is too large to read at once. Export fewer chats, or a shorter period.', 413);
  return { file, kind, stamp: `${Math.floor(st.mtimeMs)}:${st.size}` };
}

function jsonOf({ file, kind }) {
  if (kind !== 'zip') return fs.readFileSync(file, 'utf8');
  const zip = readZip(fs.readFileSync(file), { lazy: true, maxTotal: MAX_BYTES });
  const entry = zip.entries.find((e) => /(^|\/)result\.json$/.test(e.name));
  if (!entry) throw err('This ZIP has no result.json. In Telegram Desktop, export again and choose the "Machine-readable JSON" format (not HTML).');
  return zip.read(entry.name).toString('utf8');
}

// p: the folder, result.json or ZIP -> { me, chats, stamp }
function readExport(p) {
  const where = locate(p);
  let json;
  try { json = JSON.parse(jsonOf(where).replace(/^﻿/, '')); } catch (e) {
    if (e.status) throw e;
    if (e.code === 'EZIP') throw err(`This is not a readable ZIP file (${e.message}).`);
    throw err('This is not a JSON file Telegram wrote. Export again and choose the "Machine-readable JSON" format.');
  }
  return { ...parseExport(json), stamp: where.stamp };
}

// ---------- the messages ----------

// text is a string, or a list of pieces (plain strings and { type, text } entities): only the words are kept
const flatten = (t) => (Array.isArray(t) ? t.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : String(t ?? ''));
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

// What a message carries besides its words, as a short placeholder. The files themselves are not read.
const tag = (...parts) => `[${parts.filter(Boolean).join(' ')}]`;
function mediaOf(m) {
  const secs = Number(m.duration_seconds);
  const len = Number.isFinite(secs) && secs > 0 ? clock(secs) : '';
  switch (m.media_type) {
    case 'voice_message': return tag('voice', len);
    case 'video_message': return tag('video message', len);
    case 'sticker': return tag('sticker', m.sticker_emoji);
    case 'animation': return tag('gif');
    case 'video_file': return tag('video', len);
    case 'audio_file': return tag('audio', m.file_name);
    default:
  }
  if (m.photo) return tag('photo');
  if (m.file) return tag('file', m.file_name);
  if (m.location_information) return tag('location');
  if (m.contact_information) return tag('contact', m.contact_information.first_name, m.contact_information.last_name);
  if (m.poll) return tag('poll', m.poll.question);
  return '';
}

function messageOf(m) {
  if (!m || m.type !== 'message') return null;                       // service messages (a call, someone joined) are not messages
  const at = m.date_unixtime ? Number(m.date_unixtime) * 1000 : Date.parse(m.date);   // the unix time is UTC; the date string is the exporter's local time
  if (!Number.isFinite(at)) return null;
  const text = [flatten(m.text).trim(), mediaOf(m), m.forwarded_from ? `(forwarded from ${m.forwarded_from})` : ''].filter(Boolean).join(' ');
  if (!text) return null;
  const n = /(\d+)$/.exec(String(m.from_id || ''));
  return { at, who: String(m.from || 'Unknown'), uid: n ? `telegram:${n[1]}` : '', text, ref: String(m.id ?? '') };
}

// the parsed JSON of result.json (a full export, or a single chat exported on its own) -> { me, chats }
function parseExport(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw notAnExport();
  let list;
  if (json.chats && typeof json.chats === 'object') list = json.chats.list;
  else if (Array.isArray(json.messages) && json.type && json.id != null) list = [json];
  if (!Array.isArray(list)) throw notAnExport();
  const pi = json.personal_information;
  const me = pi?.user_id != null ? { id: String(pi.user_id), name: [pi.first_name, pi.last_name].filter(Boolean).join(' ') || pi.username || '' } : null;
  const chats = [];
  let total = 0;
  for (const c of list) {
    if (!c || typeof c !== 'object' || c.id == null || !c.type) continue;
    const key = chatKey(c.type, c.id);
    const messages = [];
    for (const raw of Array.isArray(c.messages) ? c.messages : []) {
      if (++total > MAX_MESSAGES) throw err('This export is too large to import at once. Export fewer chats, or a shorter period.', 413);
      const m = messageOf(raw);
      if (m) messages.push(m);
    }
    messages.sort((a, b) => a.at - b.at);
    chats.push({ key, type: typeOf(c.type), name: String(c.name || (c.type === 'saved_messages' ? 'Saved messages' : key)), lastAt: messages.length ? messages[messages.length - 1].at : 0, messages });
  }
  return { me, chats };
}

module.exports = { readExport, parseExport, locate, MAX_MESSAGES };
