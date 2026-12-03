// Insights' widget layout (specs/insights-workspace): which widgets sit on each side of the page, top to bottom.
// Pure data and helpers: no DOM, no imports, so the tests can load it. The widgets themselves are in ui/views/insights.js.
// The helpers never change the layout they are given; they return a new one.

// Every widget the page knows, in the order the "Add a widget" menu lists them.
export const WIDGET_IDS = ['clock', 'month', 'stats', 'today', 'todo', 'promises', 'decisions', 'inbox', 'recent', 'rhythm', 'topics', 'people', 'talk', 'projects', 'ideas', 'glossary', 'documents', 'dictations', 'tasks', 'reminders', 'coming', 'meetingtime', 'weekdays', 'longest', 'spaces', 'briefings', 'capture', 'waiting', 'recorder', 'sync'];

// The same default as src/core/settings.js (test/insights.test.js checks they agree).
export const DEFAULT_LAYOUT = Object.freeze({ left: Object.freeze(['rhythm', 'todo', 'people']), right: Object.freeze(['clock', 'month', 'today', 'topics']) });

const SIDES = ['left', 'right'];
const copy = (l) => ({ left: [...l.left], right: [...l.right] });

// What is stored, made safe to draw: known widgets only, each once. Nothing stored at all: the default.
export function normalizeLayout(stored) {
  if (!stored || typeof stored !== 'object') return copy(DEFAULT_LAYOUT);
  const seen = new Set();
  const side = (v) => (Array.isArray(v) ? v : []).filter((id) => WIDGET_IDS.includes(id) && !seen.has(id) && seen.add(id));
  return { left: side(stored.left), right: side(stored.right) };
}

const sideOf = (l, id) => SIDES.find((s) => l[s].includes(id));

// dir: 'up' | 'down' (within its side) or 'across' (to the top of the other side)
export function moveWidget(layout, id, dir) {
  const l = copy(layout), s = sideOf(l, id);
  if (!s) return l;
  const list = l[s], i = list.indexOf(id);
  if (dir === 'across') { list.splice(i, 1); l[s === 'left' ? 'right' : 'left'].unshift(id); return l; }
  const j = dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= list.length) return l;
  [list[i], list[j]] = [list[j], list[i]];
  return l;
}

export function addWidget(layout, side, id) {
  const l = copy(layout);
  if (!SIDES.includes(side) || !WIDGET_IDS.includes(id) || sideOf(l, id)) return l;
  l[side].push(id);
  return l;
}

// Drag and drop: put id at index on side (index counted in the list as it is before the move). A widget not on the page yet
// (from the gallery) is added there.
export function placeWidget(layout, id, side, index) {
  const l = copy(layout);
  if (!SIDES.includes(side) || !WIDGET_IDS.includes(id)) return l;
  const from = sideOf(l, id);
  let at = Math.max(0, Math.min(Number(index) || 0, l[side].length));
  if (from) {
    const i = l[from].indexOf(id);
    if (from === side && i < at) at--;   // the list shortens above the drop point
    l[from].splice(i, 1);
  }
  l[side].splice(at, 0, id);
  return l;
}

export function removeWidget(layout, id) {
  const l = copy(layout);
  for (const s of SIDES) l[s] = l[s].filter((x) => x !== id);
  return l;
}

export const unusedWidgets = (layout) => WIDGET_IDS.filter((id) => !sideOf(layout, id));
