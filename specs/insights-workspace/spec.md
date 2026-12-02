# Spec: Two workspaces — Studio and Insights

- Status: in progress
- Owner:
- Related: docs/adr/0024-insights-workspace.md, `ui/views/insights.js`, `ui/insights-layout.js`, `CONTEXT.md` (Studio, Insights)

## Goal

The person picks how the app looks. **Studio** is today's app: the four doors, for recording, importing, connecting, setting up and writing. **Insights** is one calm page with no side menu: widgets they chose on each side, a card in the middle with what matters now, and one bar at the bottom that finds anything as they type and asks the AI on Enter.

## Done when

- [x] `workspace` setting: `studio` (default, so nobody's app changes on update) or `insights`; anything else is refused.
- [x] Switching: the **Insights** button on the rail, the **Studio** button in Insights' top bar, Settings › Appearance › Workspace, and the ⌘K command. The choice is kept; the app opens on Insights when it was chosen.
- [x] Insights has no side menu. Its top bar has a few quiet tabs (Insights, Meetings, People, Topics, Ask AI), search (⌘K) and the way back to Studio. Pages opened from it (a meeting, a person) open in the same calm frame.
- [x] What is live (recording, dictation, a detected call) still shows in Insights' top bar: a microphone in use is never invisible.
- [x] The search bar: results from the same search as ⌘K (`/api/find`) as you type; ↑/↓ and Enter open a result; Enter with none chosen asks the AI. The answer appears in the middle, with its sources, exactly as on the Ask page; tabs switch between **Now** and **Conversation**.
- [x] The card in the middle (facts only, no AI): next meeting (Prepare opens the brief), last meeting (Open, Ask about it), late promises, what waits in the Inbox, the week in numbers. ← → or the dots turn it. With nothing yet: a card that points to Studio.
- [x] Widgets (26): clock, this month, at a glance, up next, open action items, promises, recent decisions, needs you, recent meetings, meetings per week, top topics, who you meet most, talk time, projects, latest ideas, glossary, notes & files, dictations, tasks, reminders, coming up (next 7 days), time in meetings (this week vs last), busiest days, longest meetings, spaces, briefings. A side holds up to 16, so every widget fits on the page at once.
- [x] Insights is reached from its rail button, ⌘K and Settings, not from the Ask door (that door is only about asking).
- [x] Customise: add from a gallery (each widget with what it shows), drag anywhere on either side, or use ↑ ↓ ← → and × from the keyboard. The layout is saved as `insightsLayout` (`{ left: [...ids], right: [...ids] }`).
- [x] Empty / no-data behaviour: each widget says what will fill it; an empty side shows nothing; the card has its own empty state.
- [x] Error behaviour: a widget that fails says so in its own place and the others still draw; with no AI server the question shows and the error is reported as on Ask.
- [x] Loading: each widget and the card show a quiet placeholder until their data comes; one slow widget does not hold the others.
- [x] Translated (pt); light and dark.

## Out of scope

- Free-size widgets or a grid with columns (two side lists cover it for now).
- Widgets fed by an AI (every number here is counted on this computer).
- A second window: Insights is the same window with another frame.

## Constraints

- Privacy / access: widgets read only the app's own local API, as the Studio pages do. Only a question sent to Ask reaches the AI server, through the same path and access grants as the Ask page.
- Platforms: plain web UI; nothing per OS.
- Performance / size: each list is fetched once per drawing of the page (shared by the widgets that use it).

## Plan

1. Settings `workspace` and `insightsLayout` (cleaned, not refused). Pure layout helpers in `ui/insights-layout.js`.
2. `ui/views/insights.js`: widgets, the card, the search bar; `renderChat(..., { input: false, handle })` for the conversation.
3. Shell: `ws-insights` class, the Insights top bar, the rail button, Settings and ⌘K.

## Test plan

- Automated: `test/insights.test.js` (setting, layout cleaning, helpers incl. drag placement, every widget id has a widget); `test/ui-browser.test.js` "workspaces: …" (switching, widgets drawn, every widget at once, card turns, search and keyboard, ask, gallery, drag and drop, arrows, remove, saved layout); `test/navigation.test.js` (Insights not in the Ask door).
- Manual (UI): rail › Insights. Check the widgets, turn the card, type in the bar and pick a result, press Enter to ask. Customise › Add a widget, drag one to the other side, Done. Studio button brings the doors back. Repeat in dark mode and in Portuguese.
