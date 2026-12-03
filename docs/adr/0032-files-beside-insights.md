# 0032 — Files beside Insights

## Context

On Insights people want a PDF or a document open next to the page, in tabs, and a way to find the file. Until now a file was only its extracted text on the Notes & files page: no route served the original bytes, Electron's main window had `plugins` off (Chromium's PDF viewer is disabled by default), and `.docx` was read by imports but not by folder sources.

Options for showing a PDF: (a) Chromium's built-in viewer from a `blob:` iframe, which needs `plugins: true`; (b) pdf.js in the page, a new shipped dependency (`unpdf` already holds a serverless build, not a viewer) with zoom, find and paging to be built by hand; (c) extracted text only.

## Decision

(a). The main window (only it) is created with `plugins: true`; the panel fetches the file with `GET /api/items/:id/file` and shows a `blob:` copy in an `<iframe>` (the CSP already allows `frame-src blob:`). Checked in Electron 45 under Xvfb: the viewer (`chrome-extension://…/index.html`) loads with the CSP unchanged and no console error. Word, Markdown and text are shown as text, with a find box of our own.

`GET /api/items/:id/file` is for folder and vault items only. It refuses (403) unless the source's grant allows `read.body`, resolves both the folder and the file with `realpath` and refuses a file outside the folder (a link swapped in since the last scan), answers 410 when the file is gone, and sends nothing but the bytes with a type taken from the extension. A file picked on the computer never reaches storage: a PDF is shown from the page's own `File`; other types are sent to `POST /api/files/preview`, which turns them to text with the briefings' `textOf` and keeps nothing. Folder sources now also index `.docx` (text only, same 30 MB cap as PDF).

## Consequences

- No migration and no new dependency. One Electron setting changes (`plugins`), for the one window that shows the UI; the widget, prompter and the hidden export window are untouched. The viewer's own links still go through `setWindowOpenHandler`.
- Only Linux was checked. On macOS and Windows the same Chromium viewer is expected, but that is not tried.
- Items from mail, Notion and uploaded briefings have no original file and open as their text.
- What is open is not given to the AI. If that is ever wanted it is a separate decision under `docs/access.md`.
- (b) was rejected for the new dependency and the interface to maintain; (c) for being no better than the Notes & files page. Revisit (b) if the built-in viewer misbehaves on another OS.
