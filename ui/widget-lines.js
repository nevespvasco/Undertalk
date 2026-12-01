// The words of one line in the floating widget (kept apart from widget.js so a test can load it).
// it: { text, tr? }, view: 'original' | 'translation' | 'both' (Settings → Translation). "translation" shows the translation
// alone once it has arrived; every other view shows the words with the translation under them when there is one.
export function lineWords(it, view, esc) {
  if (it.tr && view === 'translation') return `<div class="txt">${esc(it.tr)}</div>`;
  return `<div class="txt">${esc(it.text)}</div>${it.tr ? `<div class="txt tr-line">${esc(it.tr)}</div>` : ''}`;
}
