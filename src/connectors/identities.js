'use strict';
// Slack and GitHub accounts as identities of a person (slack:<team id>:<user id>, github:<login>), and which of them are the user's own.
// Same rule as for mail (Entities.syncItem): only people Undertalk already knows get an account. Somebody met in a meeting, or merged by an
// e-mail address, is found; a stranger who wrote in a channel, a bot or a deactivated user never makes a person. Nothing here can break a sync.
const { request } = require('./http');
const { normAccount } = require('../graph/entities');

const slackAccount = (team, user) => (team && user ? normAccount(`slack:${team}:${user}`) : '');
const githubAccount = (login) => (login ? normAccount(`github:${login}`) : '');

// Slack users that wrote in what was read -> their accounts attached to the people they are.
//   members: the rows of users.list; seen: the user ids that wrote; team: the workspace id, for a row that has none of its own
// By e-mail when Slack gives one (users:read.email), otherwise by the account if known, otherwise by the name Slack shows. A new display
// name is another name of the same person (an account says who someone is). -> how many accounts were looked at
function learnSlack({ entities, members, seen, team = '' }) {
  if (!entities) return 0;
  const byId = new Map(members.map((m) => [m.id, m]));
  let n = 0;
  for (const id of seen) {
    const m = byId.get(id);
    if (!m || m.is_bot || m.deleted || id === 'USLACKBOT') continue;
    const account = slackAccount(m.team_id || team, m.id);
    if (!account) continue;
    const name = m.real_name || m.profile?.real_name || m.profile?.display_name || '';
    try { if (entities.resolve({ name, email: m.profile?.email || '', account, create: false })) n++; } catch { /* one odd row never stops the rest */ }
  }
  return n;
}

// GitHub logins of what was stored (authors and assignees) -> the people they are. A login is a handle, not a name: it never joins a person
// on the name alone. It is found by the account (known already) or by the e-mail the profile makes public. At most `max` profiles are
// asked for per run, and only for logins nobody has yet. -> how many accounts were attached
async function learnGithub({ entities, logins, base, headers, fetchImpl, sleep, max = 25 }) {
  if (!entities) return 0;
  let asked = 0, n = 0;
  for (const login of logins) {
    const account = githubAccount(login);
    if (!account || entities.byIdentity('account', account)) continue;
    if (asked++ >= max) break;
    let email = '';
    try { email = (await request(`${base}/users/${encodeURIComponent(login)}`, { service: 'GitHub', headers, fetchImpl, sleep })).json?.email || ''; } catch { continue; }
    try { if (email && entities.resolve({ email, account, create: false })) n++; } catch { /* as above */ }
  }
  return n;
}

// "These accounts are me": the user's own Slack and GitHub accounts, read from their tokens and confirmed once. What is saved is
// Settings.myAccounts { accounts, confirmed }; Entities.isMyAccount() and Assertions.isMeAccount() answer from it.
class MyAccounts {
  constructor({ settings, entities, ctx }) { Object.assign(this, { settings, entities, ctx }); }

  // -> { accounts: [{ account, label, service }], notes: [string], confirmed }. Nothing is saved.
  async detect() {
    const { settings, ctx } = this;
    const out = [], notes = [];
    const slack = require('./slack'), github = require('./github');
    const s = settings.get('slack');
    const token = s.userToken || (/^xoxp-/.test(s.token) ? s.token : '');
    if (token) {
      try {
        const j = await slack.api('auth.test', {}, { token, base: ctx.bases?.slack || slack.BASE, fetchImpl: ctx.fetchImpl, sleep: ctx.sleep });
        const account = slackAccount(j.team_id, j.user_id);
        if (account) out.push({ account, label: `${j.user || j.user_id} on ${j.team || j.team_id}`, service: 'slack' });
      } catch (e) { notes.push(`Slack: ${e.message}`); }
    } else if (s.token) notes.push('Slack: this token belongs to the app, not to you. Add a user token (xoxp-) to find your own account.');
    const g = settings.get('github');
    if (g.token) {
      try {
        const j = (await request(`${ctx.bases?.github || github.BASE}/user`, { service: 'GitHub', headers: github.headers(g.token), fetchImpl: ctx.fetchImpl, sleep: ctx.sleep })).json || {};
        const account = githubAccount(j.login);
        if (account) out.push({ account, label: j.login, service: 'github', email: j.email || '' });
      } catch (e) { notes.push(`GitHub: ${e.message}`); }
    }
    return { accounts: out, notes, confirmed: !!settings.get('myAccounts').confirmed };
  }

  // The user says which of the detected accounts are theirs (only those: an account that was not detected cannot be claimed).
  // They also become identities of the person the user is, when that person is known by name.
  async confirm(chosen = []) {
    const detected = (await this.detect()).accounts.map((a) => a.account);
    const wanted = new Set([].concat(chosen).map(normAccount).filter(Boolean));
    const accounts = detected.filter((a) => wanted.has(a));
    this.settings.update({ myAccounts: { accounts, confirmed: true } });
    const name = this.settings.get('userName');
    if (name && accounts.length) {
      // one person: found by name, or made with the first account (a second resolve() with another account would read as another person of that name)
      const me = this.entities.byIdentity('name', this.entities.me()) || this.entities.resolve({ name, account: accounts[0] });
      for (const account of accounts) this.entities.addIdentity(me, 'account', account);
    }
    return { accounts, confirmed: true };
  }
}

module.exports = { slackAccount, githubAccount, learnSlack, learnGithub, MyAccounts };
