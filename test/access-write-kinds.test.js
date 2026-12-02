'use strict';
// The kinds of action that change something outside Undertalk (docs/adr/0011-writes-outside-the-app.md) are listed twice on purpose:
// WRITE_KINDS in src/access/grants.js (which refuses to make them automatic) and `writes: true` on each handler. Either list alone
// would be forgotten for a new handler, so this fails when they disagree.
const test = require('node:test');
const assert = require('node:assert/strict');
const { WRITE_KINDS } = require('../src/access/grants');
const { HANDLERS: vault } = require('../src/brain/actions-vault');
const { HANDLERS: projectNote } = require('../src/brain/actions-projectnote');
const { HANDLERS: slack } = require('../src/brain/actions-slack');
const { HANDLERS: gmail } = require('../src/brain/actions-gmail');
const { HANDLERS: services } = require('../src/brain/actions-services');
const { HANDLERS: local } = require('../src/brain/actions-local');
const { HANDLERS: base } = require('../src/brain/actions');

test('WRITE_KINDS is exactly the handlers that say writes: true', () => {
  const all = { ...base, ...local, ...gmail, ...services, ...vault, ...projectNote, ...slack };
  const declared = Object.keys(all).filter((k) => all[k].writes).sort();
  assert.deepEqual(declared, [...WRITE_KINDS].sort());
  assert.ok(declared.length >= 4);
});
