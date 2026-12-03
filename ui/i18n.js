// UI strings are written in English in the code; other languages map English → translation.
// A missing translation falls back to English, never to a raw key.
import { esc } from './md.js';

// The Portuguese strings are 243 KB, so they are loaded (import()) when the language is Portuguese, not for everybody. A page that
// sets the language waits for loadLang() before it draws (ui/app.js boot, the widget, the teleprompter). setLang() on its own is still
// safe: it starts the load itself, English shows meanwhile, and 'wb:lang' tells the page to draw again.
const DICTS = {};
let loading = null;
let lang = 'en';
export const loadLang = (l) => {
  if (l !== 'pt' || DICTS.pt) return Promise.resolve();
  loading ||= import('./i18n-pt.js').then((m) => { DICTS.pt = m.PT; }).catch((e) => { loading = null; throw e; });
  return loading;
};
export const setLang = (l) => {
  lang = l === 'pt' ? 'pt' : 'en';
  document.documentElement.lang = lang;
  if (lang === 'pt' && !DICTS.pt) loadLang('pt').then(() => window.dispatchEvent(new CustomEvent('wb:lang'))).catch(() => { /* English stays; the next setLang tries again */ });
};
export const getLang = () => lang;
export const t = (s, vars) => {
  let out = (lang !== 'en' && DICTS[lang]?.[s]) || s;
  // a function, not the value: a string replacement would expand $& / $' / $` written in a name
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, () => String(v));
  return out;
};
// For innerHTML: the translation is ours, the variables (a channel name, a source, what was typed) are escaped
export const tHtml = (s, vars) => t(s, vars && Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, esc(String(v))])));
