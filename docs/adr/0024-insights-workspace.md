# 0024 — Insights: a second workspace in the same window

## Context

Undertalk grew into four doors with many pages: right for recording, importing, connecting and setting up, but heavy for someone who mostly wants to look things up, see a few numbers and ask. People asked for a cleaner, "AI app"-like place: a search bar, a few widgets of their choice, the chat.

Options: (a) a separate window or app; (b) a new page inside the doors; (c) a second *workspace*: the same window and pages, another frame around them.

## Decision

(c). A `workspace` setting (`studio` | `insights`, default `studio`) decides the frame: Studio keeps the doors; Insights hides the side menu, shows a small top bar and opens on `#/insights`. Insights' layout is a second setting, `insightsLayout: { left: [ids], right: [ids] }`, stored as-is by the server (strings, each once, at most 16 per side so every widget fits, cleaned rather than refused) and interpreted by the interface (`ui/insights-layout.js`), which skips ids it does not know. Widgets read the app's existing local API only; questions go through the existing Ask path.

## Consequences

- No new data, migration, dependency or route on the server; two settings rows.
- Every page works in both frames, so links from Insights (a meeting, a person) open without the doors; the top bar's tabs and the Studio button lead back.
- A widget id added or removed later never breaks a stored layout (unknown ids are skipped); the server does not need to know the list.
- (a) was rejected: a second window would duplicate the recording state and the lock. (b) was rejected: inside the doors it could not be calmer than the doors. The `#/insights` page is still listed under Ask, so it is reachable from Studio too.
