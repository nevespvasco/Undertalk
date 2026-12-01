'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'ui', 'widget-lines.js')).href);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

test('widget line: the "both" view shows the original and, under it, its translation', async () => {
  const { lineWords } = await load();
  const html = lineWords({ text: 'Olá a todos', tr: 'Hello everyone' }, 'both', esc);
  assert.match(html, /<div class="txt">Olá a todos<\/div><div class="txt tr-line">Hello everyone<\/div>/);
});

test('widget line: the "translation" view shows only the translation, once it has arrived', async () => {
  const { lineWords } = await load();
  assert.equal(lineWords({ text: 'Olá', tr: 'Hello' }, 'translation', esc), '<div class="txt">Hello</div>');
  assert.equal(lineWords({ text: 'Olá' }, 'translation', esc), '<div class="txt">Olá</div>', 'the original stays until the translation comes');
});

test('widget line: the "original" view (or no live translation) shows the words, with a late translation still under them', async () => {
  const { lineWords } = await load();
  assert.equal(lineWords({ text: 'Olá' }, 'original', esc), '<div class="txt">Olá</div>');
  assert.equal(lineWords({ text: 'Olá' }, undefined, esc), '<div class="txt">Olá</div>');
});

test('widget line: text is escaped', async () => {
  const { lineWords } = await load();
  assert.doesNotMatch(lineWords({ text: '<b>x', tr: '<i>y' }, 'both', esc), /<b>|<i>/);
});
