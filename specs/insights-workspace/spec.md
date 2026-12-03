# Spec: Two workspaces — Studio and Insights

- Status: in progress
- Owner:
- Related: docs/adr/0024-insights-workspace.md, `ui/views/insights.js`, `ui/insights-layout.js`, `CONTEXT.md` (Studio, Insights)

## Goal

The person picks how the app looks. **Studio** is today's app: the four doors, for recording, importing, connecting, setting up and writing. **Insights** is one calm page with no side menu: widgets they chose on each side, a card in the middle with what matters now, and one bar at the bottom that finds anything as they type and asks the AI on Enter.

## Done when

- [x] `workspace` setting: `studio` (default, so nobody's app changes on update) or `insights`; anything else is refused.
- [x] Switching: the **Insights** button on the rail, the **Studio** button in Insights' top bar, Settings › Appearance › Workspace, and the ⌘K command. The choice is kept; the app opens on Insights when it was chosen. The new frame grows as a circle from the control that was used (the middle of the window for ⌘K), and is instant with reduced motion (`ui/circle-reveal.js`).
- [x] The switch is smooth (`ui/circle-reveal.js` `WORKSPACE_MOTION`, `setWorkspace` in `ui/app.js`): the setting is saved and the page it opens on loads all its data (`preload()` of `ui/views/insights.js` / `ui/views/home.js`) while the old page is still on screen, so the circle opens onto a **finished** page: no grey bars, nothing moves once it is on screen (a widget that is still late fades in where it stands). The circle eases out over about half a second, starting as big as the control that was used. Asked again while a switch runs, it joins that one instead of starting another circle. Pinned by `test/ui-circle-reveal.test.js` and the workspace tests in `test/ui-browser.test.js`.
- [x] Insights has no side menu. Its top bar has a few quiet tabs (Insights, Meetings, People, Topics), search (⌘K) and the way back to Studio. Pages opened from it (a meeting, a person) open in the same calm frame.
- [x] What is live (recording, dictation, a detected call) still shows in Insights' top bar: a microphone in use is never invisible.
- [x] The search bar: results from the same search as ⌘K (`/api/find`) as you type; ↑/↓ and Enter open a result; Enter with none chosen asks the AI. The answer appears in the middle, with its sources, exactly as on the Ask page; tabs switch between **Now** and **Conversation**.
- [x] The card in the middle (facts only, no AI): next meeting (Prepare opens the brief), last meeting (Open, Ask about it), late promises, what waits in the Inbox, the week in numbers. ← → or the dots turn it. With nothing yet: a card that points to Studio.
- [x] Widgets (30): clock, this month, at a glance, up next, open action items, promises, recent decisions, needs you, recent meetings, meetings per week, top topics, who you meet most, talk time, projects, latest ideas, glossary, notes & files, dictations, tasks, reminders, coming up (next 7 days), time in meetings (this week vs last), busiest days, longest meetings, spaces, briefings. A side holds up to 16, so every widget fits on the page at once.
- [x] Insights is reached from its rail button, ⌘K and Settings, not from the Ask door (that door is only about asking).
- [x] Customise: add from a gallery (each widget with what it shows), drag anywhere on either side, or use ↑ ↓ ← → and × from the keyboard. The layout is saved as `insightsLayout` (`{ left: [...ids], right: [...ids] }`).
- [x] Empty / no-data behaviour: each widget says what will fill it; an empty side shows nothing; the card has its own empty state.
- [x] Error behaviour: a widget that fails says so in its own place and the others still draw; with no AI server the question shows and the error is reported as on Ask.
- [x] Loading: each widget and the card show a quiet placeholder until their data comes; one slow widget does not hold the others.
- [x] Translated (pt); light and dark.

- [x] Ask AI and Insights are one thing: the middle of Insights (card, conversation, search-and-ask bar) is `ui/ask-stage.js`, and `#/chat` draws that same stage on a page of its own, so the Ask door, ⌘K and Insights all lead to the same design and the same conversation. Insights' top bar has no second Ask tab.
- [x] Every widget does something: rows open what they show, and where a row can be dealt with it is dealt with in place — tick an action item or a task, mark a reminder done or snooze one that is due, accept or dismiss an ask, join or prepare the next meeting, retry a connection. Each day in "This month" opens the calendar on that week (`#/calendar?date=YYYY-MM-DD`), and the month can be turned back and forth. "Meetings per week" bars open their week; the weekly-numbers widgets link to the weekly review.
- [x] Four widgets added: Quick capture (a task, reminder or idea, without leaving the page), Waiting on me (Slack/GitHub asks and late promises), Recorder (start/stop and the running time), Connections (what is syncing, what needs attention, background jobs).
- [x] Widgets stay current while the page is open (`wb:refresh` and the recording events), except one the person is typing in and Quick capture.

## Out of scope

- Free-size widgets or a grid with columns (two side lists cover it for now).
- Widgets fed by an AI (every number here is counted on this computer).
- A second window: Insights is the same window with another frame.
- Reading a PDF or document next to the page: that is `specs/insights-files`.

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
