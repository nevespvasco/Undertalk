// The files open in the panel beside Insights (specs/insights-files): which tabs there are and which one is showing.
// Pure data and helpers: no DOM, no imports, so the tests can load it. The panel itself is ui/file-panel.js.
// The helpers never change the state they are given; they return a new one.

// More than this and the oldest tab is dropped: a tab strip of twenty names is not a strip.
export const MAX_TABS = 8;

// A tab: { key, kind: 'item' | 'local', id?, title, ext }
//   item:  a file of the Library (Notes & files), opened by its item id; it can be reopened later
//   local: a file the person picked on their computer; it lives only as long as the page does
export const emptyTabs = () => ({ tabs: [], active: null });

const extOf = (name) => /\.([a-z0-9]{1,8})$/i.exec(String(name || ''))?.[1]?.toLowerCase() || '';
const cleanExt = (e) => (/^[a-z0-9]{1,8}$/i.test(String(e ?? '')) ? String(e).toLowerCase() : '');
const cleanTitle = (t) => String(t ?? '').slice(0, 200);

export const itemTab = ({ id, title, ext = '' }) => ({ key: `item:${id}`, kind: 'item', id: String(id), title: cleanTitle(title), ext: cleanExt(ext) });
// n: a number that is different for each file picked, so two files with the same name stay two tabs
export const localTab = ({ name, n }) => ({ key: `local:${n}`, kind: 'local', title: cleanTitle(name), ext: extOf(name) });

const make = (tabs, active) => ({ tabs, active: tabs.some((t) => t.key === active) ? active : (tabs.at(-1)?.key ?? null) });

// Bring a file forward, adding a tab for it when it is not open yet.
export function openTab(state, tab) {
  if (state.tabs.some((t) => t.key === tab.key)) return { tabs: [...state.tabs], active: tab.key };
  const tabs = [...state.tabs, tab];
  return { tabs: tabs.slice(-MAX_TABS), active: tab.key };
}

export function activate(state, key) {
  return state.tabs.some((t) => t.key === key) ? { tabs: [...state.tabs], active: key } : state;
}

// Closing the one showing moves to the tab that takes its place (the one to its right, or at the end the one to its left).
export function closeTab(state, key) {
  const i = state.tabs.findIndex((t) => t.key === key);
  if (i < 0) return state;
  const tabs = state.tabs.filter((t) => t.key !== key);
  if (state.active !== key) return make(tabs, state.active);
  return make(tabs, (tabs[i] || tabs[i - 1])?.key);
}

// What becomes known about a file after it opened: its title and type. The key and the kind never change.
export function patchTab(state, key, patch = {}) {
  return { ...state, tabs: state.tabs.map((t) => (t.key !== key ? t : { ...t, ...(patch.title != null ? { title: cleanTitle(patch.title) } : {}), ...(patch.ext != null ? { ext: cleanExt(patch.ext) } : {}) })) };
}

// What is stored, made safe to draw: Library files only, each once, at most MAX_TABS.
export function normalize(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tabs)) return emptyTabs();
  const seen = new Set();
  const tabs = [];
  for (const t of raw.tabs) {
    if (!t || t.kind !== 'item' || typeof t.id !== 'string' || !t.id || t.id.length > 200) continue;
    const tab = itemTab(t);
    if (seen.has(tab.key)) continue;
    seen.add(tab.key);
    tabs.push(tab);
  }
  return make(tabs.slice(-MAX_TABS), raw.active);
}

// What is kept for next time: the Library files. A file from the computer cannot be reopened, so it is not kept.
export function persistable(state) {
  const tabs = state.tabs.filter((t) => t.kind === 'item');
  const active = state.tabs.find((t) => t.key === state.active)?.kind === 'item' ? state.active : null;
  return make(tabs, active);
}
