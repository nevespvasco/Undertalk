# Spec: translation in the floating widget

- Status: done
- Related: issue #85 (part of #69), `docs/plans.md` § E

## Goal

While a recording runs with live translation on, the floating widget shows each line with its translation, also in a narrow window.

## Done when

- [x] Glossary terms and names go into the translation batch prompt, capped (#113)
- [x] Live translation covers every chosen language, one request at a time, backlog dropped, Stop catches up (#113, `test/translation.test.js`)
- [x] Widget "both" view: original line with its translation under it; "translation" view: the translation alone once it has arrived (`ui/widget-lines.js`, `test/widget-lines.test.js`)
- [x] Narrow window (375 px): long words wrap, no sideways scroll; the translation is set off with a rule on its left
- [x] No new strings (en and pt unchanged)
- [x] `docs/plans.md` updated

## Out of scope

- Showing several languages at once in the widget (it follows the first chosen language).

## Test plan

- Automated: `test/widget-lines.test.js`, `test/float.test.js`, `test/translation.test.js`
- Manual (UI): `node src/server/cli.js`, open `/widget.html` at 375 px, render a "both" line with a long URL: fits, translation under the original. Not run inside the Electron window.
