# Spec: Files beside Insights

- Status: in progress
- Owner:
- Related: docs/adr/0032-files-beside-insights.md, `ui/file-panel.js`, `ui/file-tabs.js`, `ui/views/insights.js`, `GET /api/items/:id/file` and `POST /api/files/preview` (`src/server/routes-brain.js`), `docs/access.md`, `specs/insights-workspace`

## Goal

While reading Insights or asking a question, the person can keep a PDF or a document open next to the page, have several files open as tabs, and search to find the one they want (and the words inside it) — without leaving Insights.

## Done when

- [x] **Open file** (next to Customise) opens a finder: it lists the newest notes and files of the Library, and typing searches their names and what is inside (`GET /api/items?q=`), with the matching words shown. ↑ ↓ and Enter pick one.
- [x] A file found by the search bar of the stage, or chosen with **Open beside** in the Notes & files widget, opens beside the page too (the page does not navigate to the document page).
- [x] An open file takes the place of the right widgets, as a panel with a tab per file. The left widgets and the stage stay. Closing the last tab brings the right widgets back. Customise shows the widgets again for a moment; the files return after Done.
- [x] Tabs: click to show, × (or middle click, or Delete) to close, ← → between them. The same file is never two tabs; at most 8 are kept (the oldest goes).
- [x] A PDF is shown with the browser's own viewer (zoom, thumbnails, find). Word (`.docx`), Markdown and text files are shown as text.
- [x] A **find box** in the panel (🔍, Ctrl/⌘+F) highlights the matches in a text file, says "3 of 12", steps with Enter / Shift+Enter, and closes with Esc. A file opened from a search for "mobile" opens with the box already on that word. For a PDF the panel points to the viewer's own Ctrl+F.
- [x] **Open from this computer…** shows any PDF, `.docx`, `.md` or `.txt` file the person picks. It is shown and forgotten: nothing is stored, indexed or sent to an AI.
- [x] The width of the panel changes by dragging its left edge or with ← → on it (320 px to 60 % of the page) and is kept.
- [x] The Library files that are open (and the active one) are kept for the next visit and when leaving Insights and coming back; one whose file left the Library is dropped quietly. A file from the computer is not kept.
- [x] Folders and vaults index `.docx` files (text only), so they are found by the finder and the search.
- [x] What cannot be shown says so in the panel (not in your Library any more, gone from this computer, the source does not allow it, too large, not a kind of file that can be shown) and the tab can be closed.
- [x] On a narrow window (≤ 1100 px) the panel is its own row under the card.
- [x] English and Portuguese; light and dark.

## Out of scope

- Editing, annotating or saving files. The original is never changed.
- Files from mail attachments, Notion, Google Drive: only folders and vaults have an original file. Their items open as text.
- A second window, or two panels at once.
- Ask reading the open file: what is open here is not sent to the AI. Asking about a file is the Ask page's job.
- Text in scanned PDFs: the viewer shows the pictures; search finds what OCR kept (`src/importers/ocr.js`).

## Constraints

- Privacy / access: the original file is served only after `can(source, 'read.body')` (`app.access.may`), only from inside the source's own folder after resolving links, and only to the local UI. A file picked from the computer goes to `POST /api/files/preview` on this computer and is not kept (`docs/access.md`).
- Platforms: the PDF viewer is Chromium's, turned on with `plugins: true` on the main window only. Checked on Linux only; macOS and Windows not checked.
- Size: files over 30 MB (the folder connector's own cap) are not opened.

## Plan

1. `docx` in the folder connector; the two routes; tests first (`test/items-file.test.js`).
2. `ui/file-tabs.js` (pure state), `ui/file-panel.js` (tabs, finder, viewers, find, resizer), the hooks in `ui/views/insights.js` and `ui/ask-stage.js`.
3. CSS, Portuguese, `plugins: true`, ADR 0032.

## Test plan

- Automated: `test/items-file.test.js` (bytes and type, missing / deleted / path-less items, a link swapped in to lead out of the folder, a narrowed grant, preview without keeping, `.docx` in a folder), `test/file-tabs.test.js` (tab state), `test/ui-file-panel.test.js` (real browser: finder, tabs, find, PDF iframe, resizing, kept state, file from the computer, search-bar hit, widget button).
- Manual (Electron): Insights → Open file → a PDF (viewer shows it, Ctrl+F works inside it), a `.docx`, a note; drag the edge; reload; Open from this computer; narrow the window below 1100 px; Portuguese; dark theme. Checked once on Linux under Xvfb: the PDF viewer loaded under the page's CSP with no change to it.
