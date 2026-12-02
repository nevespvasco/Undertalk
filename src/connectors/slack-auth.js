'use strict';
// Sign in to Slack for the USER token (xoxp-), through the person's OWN Slack app (an internal app: outside the limits Slack puts on
// distributed apps). OAuth 2.0 with PKCE: the app has PKCE turned on (a public client), so no client secret is sent, and Slack may
// send the browser back to http://localhost. Desktop redirects may not ask for bot scopes: only user scopes are asked for, and the
// bot token (settings.slack.token) is never touched. Slack matches the redirect port exactly, so the port is fixed
// (settings.slack.oauthPort). See docs/adr/0021-slack-oauth.md. UNVERIFIED against the real Slack: written from its documentation.
//
// Signing in adds no source and reads nothing: what the token may read is still decided by each source's grant.
const { PkceClient, authError } = require('../transcripts/oauth');
const { request } = require('./http');

const WEB = 'https://slack.com';
const API = 'https://slack.com/api';
const DEFAULT_PORT = 47680;

// What the token is for -> the user scopes it needs. 'me' is "Slack, for me" (ADR 0006).
const FEATURES = {
  search: ['search:read'],
  reactions: ['reactions:read'],
  me: ['im:history', 'mpim:history', 'im:read', 'mpim:read', 'channels:history', 'groups:history', 'channels:read', 'groups:read', 'users:read'],
};

function scopesFor(features) {
  const out = [...new Set((Array.isArray(features) ? features : []).flatMap((f) => FEATURES[f] || []))];
  if (!out.length) throw Object.assign(new Error('Tick at least one thing the Slack sign-in is for.'), { status: 400 });
  return out;
}

const HINTS = {
  pkce_not_allowed: () => 'Slack says your app does not use PKCE: turn on PKCE in your Slack app (OAuth & Permissions), then sign in again.',
  bad_redirect_uri: (uri) => `Slack does not know this redirect URL. Add ${uri} under Redirect URLs in your Slack app (OAuth & Permissions), exactly as written.`,
  invalid_client_id: () => 'Slack does not know this client ID. Copy it from your Slack app (Basic Information → App Credentials).',
  invalid_code_verifier: () => 'Slack refused the sign-in check (PKCE). Please try again.',
};

class SlackAuth extends PkceClient {
  constructor({ getConfig, saveConfig, fetchImpl = globalThis.fetch, bases = {}, now, authTimeoutMs } = {}) {
    super({ name: 'Slack', authUrl: `${bases.slackWeb || WEB}/oauth/v2/authorize`, tokenUrl: `${bases.slack || API}/oauth.v2.access`, scope: '', getConfig, saveConfig, fetchImpl, now, authTimeoutMs, redirectHost: 'localhost' });
    this.apiBase = bases.slack || API;
  }

  // clientSecret is always empty: a public client sends none, even if one was ever typed somewhere
  config() { return { clientId: '', userToken: '', userScopes: [], oauthPort: DEFAULT_PORT, ...(this.getConfig() || {}), clientSecret: '' }; }
  connected() { return /^xoxp-/.test(this.config().userToken || ''); }

  // features: what the token is for (keys of FEATURES). The scopes are asked for fresh each time; Slack adds them to what was granted.
  async beginAuth({ openExternal, features = ['search'] } = {}) {
    this.extraAuthParams = { user_scope: scopesFor(features).join(',') };
    const port = this.config().oauthPort;
    this.port = Number.isInteger(port) && port >= 0 && port <= 65535 ? port : DEFAULT_PORT;
    return super.beginAuth({ openExternal });
  }

  // Slack answers 200 with ok:false on errors, and puts the user token under authed_user.
  async acceptTokens(r, { redirectUri }) {
    const j = r.json || {};
    if (!j.ok) throw authError(HINTS[j.error]?.(redirectUri) || `Slack sign-in failed: ${j.error || `HTTP ${r.status}`}`);
    const u = j.authed_user || {};
    const token = String(u.access_token || '');
    if (token && (u.refresh_token || u.expires_in || /^xoxe/.test(token))) {
      await this.revoke(token);
      throw authError('Your Slack app has token rotation on, so the token would stop working in 12 hours. Turn token rotation off in your Slack app (OAuth & Permissions) and sign in again.');
    }
    if (!/^xoxp-/.test(token)) throw authError('Slack did not return a user token. Check that your Slack app asks for user scopes, not bot scopes, and sign in again.');
    const scopes = String(u.scope || '').split(/[\s,]+/).filter(Boolean);
    this.saveConfig({ userToken: token, userScopes: scopes });
    return { connected: true, user: u.id || '', team: j.team?.name || '', scopes };
  }

  // best effort: a token Undertalk will not keep should not stay valid at Slack
  async revoke(token) {
    try { await request(`${this.apiBase}/auth.revoke`, { service: 'Slack', method: 'POST', headers: { Authorization: `Bearer ${token}` }, fetchImpl: this.fetch }); } catch { /* it was not kept either way */ }
  }

  // Forgets the user token here. Nothing at Slack is changed (the same token may be used elsewhere).
  async disconnect() { this.saveConfig({ userToken: '', userScopes: [] }); }
}

const made = new WeakMap();
function authFor(ctx) {
  if (ctx.slackAuth) return ctx.slackAuth;
  if (!ctx.settings) return null;
  if (!made.has(ctx.settings)) made.set(ctx.settings, new SlackAuth({ getConfig: () => ctx.settings.get('slack'), saveConfig: (patch) => ctx.settings.update({ slack: patch }), fetchImpl: ctx.fetchImpl, bases: ctx.bases || {} }));
  return made.get(ctx.settings);
}

module.exports = { SlackAuth, FEATURES, scopesFor, authFor, DEFAULT_PORT };
