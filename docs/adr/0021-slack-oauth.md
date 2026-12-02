# ADR 0021 — Slack user token by OAuth (PKCE), through the person's own Slack app

- Status: accepted (2026-12-02)
- Scope: `src/connectors/slack-auth.js`, `/api/slack/*`, Sources > Slack. Spec: `specs/slack-oauth/spec.md`. No migration.

## Context

Live search, ideas from reactions and "Slack, for me" (ADR 0006) need a Slack **user** token (`xoxp-`). Until now the person copied it
out of their Slack app's settings. Slack made PKCE generally available in March 2026: an app that opts in becomes a public client and
may redirect to `http://localhost` without a client secret. Desktop redirects may not request bot scopes, and the redirect port must
match the registered Redirect URL.

Slack limits `conversations.history` / `conversations.replies` of apps distributed outside the Marketplace to 1 request a minute and
15 messages (May 2025). Internal apps (built by and for one workspace) are exempt.

## Decision

1. **The person's own app, signed in with OAuth.** They create an internal Slack app once, turn PKCE on, add the redirect URL, and give
   Undertalk the client ID. Undertalk ships no Slack client.
2. **User scopes only, for what is ticked**: live search `search:read`; ideas `reactions:read`; DMs and mentions the scopes of ADR 0006.
   Slack's scopes are additive: signing in again with more ticked adds them.
3. **Fixed loopback port** (`settings.slack.oauthPort`, default 47680), redirect `http://localhost:<port>/callback`, listener on
   127.0.0.1 only, one answer, 5-minute timeout, `state` checked. The existing `PkceClient` gains a fixed port, a redirect host and a
   hook for providers whose token answer is not the standard one.
4. **Non-rotating tokens only.** A rotating token would need every Slack caller to refresh it; it is refused with a clear message and
   revoked at Slack so it is not left behind.
5. **The bot token and the channel source are unchanged.** Signing in adds no source and reads nothing; grants decide as before.

## Rejected

- **A Slack app shipped with Undertalk**: one click, but the channel source would fall under the 1-request-a-minute limit until the app
  passed Marketplace review, and Undertalk would own an app with access to other people's workspaces.
- **Reading channels with the user token** so no bot token is needed: "every channel" would become every channel the person is in,
  wider than today's "every channel the app is in". A grant change; left for its own decision.
- **A random loopback port** (as for Google): Slack matches the port exactly.
- **Supporting token rotation now**: every caller of `settings.slack.userToken` would have to refresh; no need while rotation is off by default.

## Consequences

- One more setup step stays (create the app), but no token is copied by hand.
- PKCE cannot be turned off again in the Slack app without Slack support; the docs say so before the person turns it on.
- With PKCE on, refresh tokens expire in 30 days; irrelevant while rotation is off.
- Not tried against real Slack: the localhost rule, port matching and response shape come from the documentation.
