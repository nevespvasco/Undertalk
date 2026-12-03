'use strict';
// Small pieces of test/support/extension-live.js, kept here so they are tested without a browser.

// The page is opened as the browser starts, while the extension is still loading, and a content script is injected only into pages
// that load after it is ready. If the extension has reached the app (it is up) but the page it should read has said nothing for a
// while, the page is opened again: Chrome hands a second start with the same profile to the running browser, as a new tab.
// state: { reachedAt, meetingAt, reopens, now }
function reopenDue({ reachedAt, meetingAt, reopens = 0, now }, { afterMs = 8000, max = 2 } = {}) {
  return reachedAt != null && meetingAt == null && reopens < max && now - reachedAt >= afterMs * (reopens + 1);
}

// The browser prints a lot of D-Bus complaints on a machine without a session bus; they bury the line that matters.
const NOISE = /(bus\.cc|object_proxy|dbus|DBus|ERROR:.*(gpu|vaapi|dri)|Fontconfig|libva)/;
const quiet = (text) => String(text).split('\n').filter((l) => l.trim() && !NOISE.test(l)).join('\n');

// What happened when: [ms since start, event], printed with a failure.
function timeline(start = Date.now()) {
  const events = [];
  return { mark: (name, now = Date.now()) => { if (!events.some((e) => e[1] === name)) events.push([now - start, name]); }, has: (name) => events.some((e) => e[1] === name), events };
}

module.exports = { reopenDue, quiet, timeline };
