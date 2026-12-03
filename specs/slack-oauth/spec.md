# Spec: Sign in to Slack (OAuth with PKCE) for the user token

- Status: in progress
- Owner: Vasco
- Related: `docs/adr/0021-slack-oauth.md`, `docs/adr/0006-slack-dms.md`, `src/connectors/slack-auth.js`, `src/transcripts/oauth.js`, `test/slack-auth.test.js`

## Goal

Instead of copying a `xoxp-` token out of Slack's app settings, the person presses "Sign in with Slack", approves in the browser,
and Undertalk keeps the user token. It is still **their own Slack app** (an internal app, outside the limits Slack puts on
distributed apps); Undertalk ships no Slack app.

## Done when

- [x] Sources > Slack offers "Sign in with Slack…": it asks for the Slack app's **client ID** (kept in `settings.slack.clientId`, not
      secret) and what the token is for (live search, ideas from reactions, direct messages and mentions). Only the scopes for what is
      ticked are asked for (`user_scope`; never bot scopes).
- [x] The flow is OAuth 2.0 with PKCE (S256), no client secret, redirect `http://localhost:<port>/callback` on a **fixed** port
      (`settings.slack.oauthPort`, default 47680) because Slack matches the port exactly. The listener binds 127.0.0.1 only and closes
      after one answer, a cancel, or 5 minutes. `state` is checked.
- [x] On success `authed_user.access_token` (`xoxp-`) is saved as `settings.slack.userToken` (sealed, as before) and the scopes Slack
      really granted as `settings.slack.userScopes`. The bot token (`settings.slack.token`) is never touched.
- [x] A rotating token (`xoxe.` or a `refresh_token`) is refused with a message saying to turn token rotation off, and is revoked
      at Slack (best effort) so none is left behind.
- [x] Slack's errors are explained: `pkce_not_allowed` (turn PKCE on), `bad_redirect_uri` (add the exact redirect URL), a busy port.
- [x] "Forget the user token" clears `userToken` and `userScopes` here. Nothing at Slack is changed.
- [x] Pasting a token by hand still works.
- [x] Tests against a simulated Slack (`test/slack-auth.test.js`): the authorize URL, the token exchange body (no secret, the verifier),
      what is saved, rotation refused and revoked, errors, wrong `state`.
- [x] en + pt strings. Error: the message is shown on the Slack card. Loading: "Finish the sign-in in your browser."
- [ ] Tried against real Slack and in the running app (Sources > Slack). Until then the localhost-with-PKCE rule, the port matching
      and the response shape come from Slack's documentation.

## Out of scope

- The channel source keeps the bot token. Reading channels with the user token would change what "every channel" means in the access
  grant (the channels the person is in, not the ones the app was added to); that needs its own decision.
- A Slack app shipped with Undertalk (it would fall under Slack's 1 request a minute limit for distributed apps).
- Token rotation and refresh.

## Constraints

- What the token may read is still decided by each source's grant and `can(...)`; signing in adds no source and reads nothing.
