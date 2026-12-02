// The "doors" navigation: four places, each with a short list of its own pages. A rail on the left shows the doors and the
// Record button; the panel next to it shows the open door's pages. Every page the router knows lives behind exactly one door,
// so nothing is hidden when the menu changes (test/navigation.test.js checks this against ui/app.js's ROUTES).
// Pure data plus lookups: no DOM, no imports, so the test can load it.

// Settings sections: [id, label, icon]. Listed under the Setup door and in the Settings page's own menu on small screens.
// The groups below are the Setup door's: how the settings are found, by what they are about.
export const SETTINGS_SECTIONS = [['meetings', 'Meetings & detection', 'video', 'recording'], ['audio', 'Audio & transcription', 'mic', 'recording'], ['dictation', 'Dictation', 'waves', 'recording'], ['models', 'Models & performance', 'layers', 'ai'], ['ai', 'AI model', 'sparkles', 'ai'], ['assistant', 'Assistant', 'wand', 'ai'], ['translation', 'Translation', 'globe', 'ai'], ['templates', 'Templates', 'file', 'ai'], ['account', 'Account', 'user', 'app'], ['general', 'Appearance', 'sun', 'app'], ['shortcuts', 'Shortcuts', 'bolt', 'app']];
export const SETTINGS_GROUPS = [['recording', 'Recording'], ['ai', 'AI'], ['app', 'App']];
const settingsLinks = (group) => SETTINGS_SECTIONS.filter((x) => x[3] === group).map(([id, label, icon]) => L(`#/settings/${id}`, label, icon, ['settings'], { section: id }));

// A link: href, label, icon, views (the route names it is "current" for), and optionally:
//   count: a key of the counts the sidebar passes in; query: params that must match (and, for a plain list, none at all);
//   section: the settings section it opens; title: a longer tooltip.
const L = (href, label, icon, views, extra = {}) => ({ href, label, icon, views, ...extra });

export const DOORS = [
  {
    id: 'today', label: 'Today', icon: 'home', href: '#/',
    hint: 'Start a meeting, see your calendar and what is left to do.',
    sections: [{ links: [
      L('#/', 'Home', 'home', ['home']),
      L('#/inbox', 'Inbox', 'inbox', ['inbox'], { count: 'inbox' }),
      L('#/tasks', 'Tasks', 'list', ['tasks'], { title: 'Everything left to do, from every source' }),
      L('#/promises', 'Promises', 'check', ['promises']),
      L('#/review', 'Weekly review', 'clock', ['review']),
      L('#/wrapup', 'Wrap up the day', 'sun', ['wrapup']),
      L('#/calendar', 'Calendar', 'calendar', ['calendar']),
      L('#/actions', 'Action items', 'list', ['actions'], { count: 'openActions' }),
    ] }],
  },
  {
    id: 'ask', label: 'Ask', icon: 'sparkles', href: '#/chat',
    hint: 'Ask about anything: meetings, documents, messages, tasks, people, projects. Every answer links to where it came from.',
    sections: [{ links: [L('#/chat', 'Ask AI', 'sparkles', ['chat']), L('#/insights', 'Insights', 'graph', ['insights'], { title: 'Search, widgets and Ask on one clean page' })], note: 'To ask about one meeting only, open it and use its Chat tab.' }],
  },
  {
    id: 'library', label: 'Library', icon: 'layers', href: '#/meetings',
    hint: 'Everything you recorded or imported, and what was learned from it.',
    sections: [
      { links: [L('#/meetings', 'All meetings', 'video', ['meetings', 'note'], { count: 'notes', query: {} }), L('#/documents', 'Notes & files', 'file', ['documents'], { count: 'documents' })] },
      { label: 'Sources', links: [
        L('#/meetings?source=local', 'Recorded here', 'mic', ['meetings'], { count: 'recorded', query: { source: 'local' } }),
        L('#/meetings?source=imported', 'From outside', 'inbox', ['meetings'], { count: 'imported', query: { source: 'imported' } }),
        L('#/meetings?external=1', 'External meetings', 'globe', ['meetings'], { query: { external: '1' }, title: 'Meetings with people outside your organisation' }),
      ] },
      { special: 'spaces' },
      { special: 'tags' },
      { label: 'Knowledge', links: [
        L('#/people', 'People', 'users', ['people', 'person']),
        L('#/projects', 'Projects', 'layers', ['projects', 'project']),
        L('#/ideas', 'Ideas', 'sparkles', ['ideas'], { title: 'Your own short notes, kept on this computer only' }),
        L('#/topics', 'Topics', 'network', ['topics', 'topic'], { count: 'topics' }),
        L('#/glossary', 'Glossary', 'book', ['glossary', 'term'], { count: 'glossary' }),
        L('#/briefings', 'Briefings', 'doc', ['briefings']),
        L('#/dictations', 'Dictations', 'waves', ['dictations'], { count: 'dictations', title: 'Everything you dictated' }),
      ] },
    ],
  },
  {
    id: 'setup', label: 'Setup', icon: 'settings', href: '#/integrations',
    hint: 'Connect your tools and choose how Undertalk works.',
    sections: [
      { special: 'settings-search' },
      { label: 'Connect', links: [L('#/integrations', 'Integrations', 'plug', ['integrations']), L('#/sources', 'Folders & vaults', 'folder', ['sources'], { count: 'sources' })] },
      { label: 'Recording', links: settingsLinks('recording') },
      { label: 'AI', links: settingsLinks('ai') },
      { label: 'Privacy & automation', links: [L('#/access', 'Access & privacy', 'lock', ['access']), L('#/rules', 'Rules', 'zap', ['rules']), L('#/activity', 'Activity', 'refresh', ['activity'])] },
      { label: 'App', links: settingsLinks('app') },
    ],
  },
];

const OWNER = new Map(DOORS.flatMap((d) => d.sections.flatMap((s) => (s.links || []).flatMap((l) => l.views.map((v) => [v, d.id])))));
// Which door a page belongs to (spaces and tags open the meetings list, which is in the Library). Unknown pages: Today.
export const doorOf = (viewName) => OWNER.get(viewName) || 'today';
export const door = (id) => DOORS.find((d) => d.id === id) || DOORS[0];

// Is this link the page on screen? view: { name, parts, params } as the router sets it.
export function isCurrent(link, view) {
  if (!link.views.includes(view.name)) return false;
  if (link.section) return (view.parts?.[1] && SETTINGS_SECTIONS.some(([k]) => k === view.parts[1]) ? view.parts[1] : 'account') === link.section;
  if (link.query && view.name === 'meetings') {
    const params = view.params || new URLSearchParams();
    const want = Object.entries(link.query);
    return want.length ? want.every(([k, v]) => params.get(k) === v) : ![...params.keys()].length;
  }
  return true;
}
