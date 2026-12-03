// Sources: where Undertalk reads from besides the recorder: folders and Obsidian vaults. The files stay where they are
// ("read in place"): only the path, a fingerprint and the text, so the notes can be found, are kept. Lives under the Setup door.
import { S, $, api, t, esc, icon, fail, done, debounce, empty, confirmDialog, fmtDate, modal, tip } from '../lib.js';
import { openAccessSheet, grantSummary, connectGoogle } from '../access-sheet.js';
import { openChatPicker } from '../telegram-chats.js';

let onEvent = null;   // the live listener of the page on screen (one at a time)

// What each service asks for. The token lives in Settings (sealed); what is added as a source is what to read.
const SERVICES = {
  github: { name: 'GitHub', ic: 'proj', token: { key: 'github', field: 'token', label: 'Personal access token', ph: 'github_pat_…', hint: 'Create one at github.com → Settings → Developer settings, with read-only access to the repositories you want.' }, field: { key: 'repos', label: 'Repositories', ph: 'owner/name, owner/other' }, what: 'Issues and pull requests, with their comments' },
  slack: { name: 'Slack', ic: 'hash', token: { key: 'slack', field: 'token', label: 'Token of your own Slack app', ph: 'xoxp-…', hint: 'Make a Slack app in your own workspace and give it read-only scopes: channels:history, channels:read, users:read (and groups:history for private channels). An app of your own is not under the limits Slack put on shared apps.' }, field: { key: 'channels', label: 'Channels', ph: 'general, atlas' }, what: 'Channel messages, one item per channel per day', token2: { key: 'slack', field: 'userToken', label: 'User token for live search (optional)', ph: 'xoxp-…', hint: 'Needs the search:read scope. Without it Slack is only searched in the copy kept here.' } },
  discord: { name: 'Discord', ic: 'users', token: { key: 'discord', field: 'token', label: 'Bot token', ph: 'MTI3…', hint: 'Your own bot, added to your own server, with View Channel and Read Message History, and the Message Content switch on in the developer portal. Your personal account is never used.' }, field: { key: 'channels', label: 'Channel ids', ph: '123456789012345678, …' }, what: 'Channel messages, one item per channel per day' },
  gmail: { name: 'Gmail', ic: 'mail', google: true, field: { key: 'query', label: 'Which mail', ph: 'newer_than:90d', value: 'newer_than:90d' }, what: 'Mail threads. You choose how much is read, and whether it may also draft, label or send (each only after you approve it)' },
  outlook: { name: 'Outlook / Microsoft 365', ic: 'mail', outlook: true, what: 'Mail from Outlook.com or Microsoft 365, through your own Microsoft app. You choose how much is read' },
  imap: { name: 'E-mail (IMAP)', ic: 'mail', imap: true, what: 'Any mailbox that speaks IMAP (Fastmail, iCloud, your own server). You choose how much is read' },
  notion: { name: 'Notion', ic: 'doc', poll: true, what: 'Keeps the pages you imported up to date' },
  'notion-db': { name: 'Notion database', ic: 'doc', poll: true, db: true, what: 'Follows a database of projects or tasks: status, due date, owner and project of each row. Read-only' },
  linear: { name: 'Linear', ic: 'checksq', poll: true, what: 'Keeps the issues you imported up to date' },
  telegram: { name: 'Telegram', ic: 'chat', telegram: true, what: 'Your direct messages, groups and channels: you tick which chats, and set how far back and how much each keeps' },
};
const NO_TOKEN_NOTE = { notion: 'Connect Notion in Integrations first.', 'notion-db': 'Connect Notion in Integrations first.', linear: 'Connect Linear in Integrations first.' };

const ago = (ms) => {
  if (!ms) return t('not read yet');
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return t('just now');
  if (m < 60) return t('{n} min ago', { n: m });
  const h = Math.round(m / 60);
  return h < 24 ? t('{n} h ago', { n: h }) : fmtDate(ms, { day: 'numeric', month: 'short' });
};

export async function render(main, { alive = () => true } = {}) {
  let draft = { path: '', flavour: 'obsidian', check: null, busy: false, error: '', svc: null };
  let vaultInfo;   // the Obsidian folder from Settings, looked at once: which vaults it holds (null when it cannot be read)
  const draw = async () => {
    const vault = S.settings?.obsidian?.vaultPath;
    if (vault && vaultInfo === undefined) vaultInfo = await api('POST', '/api/sources/check', { path: vault, flavour: 'obsidian' }).catch(() => null);
    const [sources, services] = await Promise.all([api('GET', '/api/sources'), api('GET', '/api/services').catch(() => [])]);
    if (!alive()) return;   // the user moved on meanwhile (app.js route())
    main._sources = sources;
    const folders = sources.filter((s) => !s.config?.imported);
    const meetings = sources.filter((s) => s.config?.imported && s.items);
    const vaults = vaultInfo?.vaults || [];
    const vaultTaken = vault && (vaults.length ? vaults.every((v) => folders.some((s) => s.config.path === v.path)) : folders.some((s) => [vault, vaultInfo?.path].includes(s.config.path)));
    main.innerHTML = `<div class="page">
      <div class="page-head"><div><div class="h1row"><h1>${t('Folders & vaults')}</h1>${tip(t('Where Undertalk reads from, besides what you record. Your files stay exactly where they are: only their path, a fingerprint and the text (so you can search them) are kept here. Nothing is ever written to them.'))}</div><div class="sub">${t('Where Undertalk reads from, besides what you record. Nothing is written to your files.')}</div></div></div>
      <section class="panel mb">
        <div class="panel-head"><h3>${icon('folder')} ${t('Add notes from this computer')} ${tip(t('Markdown, text and PDF files are read. Folders named like .obsidian or .git are skipped, and so are meetings that Undertalk itself wrote into the vault.'))}</h3></div>
        ${vault && !vaultTaken ? (vaults.length
          ? `<div class="banner mb">${icon('book')}<div class="grow"><b>${t('Your Obsidian folder holds {n} vaults', { n: vaults.length })}</b><div class="small muted">${vaults.map((v) => `${esc(v.name)} (${t('{n} notes', { n: v.files })})`).join(' · ')}</div><div class="xsmall muted">${esc(vault)}</div></div><button class="btn sm primary" data-act="use-vault">${t('Read each vault')}</button></div>`
          : `<div class="banner mb">${icon('book')}<div class="grow"><b>${t('Your Obsidian vault')}</b><div class="small muted">${esc(vault)}</div></div><button class="btn sm primary" data-act="use-vault">${t('Read its notes')}</button></div>`) : ''}
        <div class="row" style="gap:10px;flex-wrap:wrap;align-items:end">
          <div class="field grow" style="min-width:260px;margin:0"><label for="src-path">${t('Folder')}</label><input id="src-path" value="${esc(draft.path)}" placeholder="/home/you/Documents/Notes" autocomplete="off" spellcheck="false"></div>
          <div class="field" style="margin:0"><label for="src-kind">${t('It is')}</label><select id="src-kind"><option value="obsidian" ${draft.flavour === 'obsidian' ? 'selected' : ''}>${t('An Obsidian vault')}</option><option value="folder" ${draft.flavour === 'folder' ? 'selected' : ''}>${t('A plain folder')}</option></select></div>
          <button class="btn" data-act="check" ${draft.busy ? 'disabled' : ''}>${t('Check')}</button>
          <button class="btn primary" data-act="add" ${draft.check?.ok ? '' : 'disabled'}>${icon('plus', 'sm')} ${t('Add')}</button>
        </div>
        ${draft.check?.ok ? `<div class="small mt-s" style="color:var(--ok)">${icon('ok', 'sm')} ${t('{n} notes and files can be read here.', { n: draft.check.files })}${draft.check.isVault && draft.flavour !== 'obsidian' ? ` ${t('This looks like an Obsidian vault.')}` : ''}${draft.check.vaults?.length && draft.flavour === 'obsidian' ? ` ${t('It holds {n} vaults ({names}); each is added on its own.', { n: draft.check.vaults.length, names: draft.check.vaults.map((v) => v.name).join(', ') })}` : ''}</div>` : ''}
        ${draft.error ? `<div class="small mt-s" style="color:var(--danger)">${icon('alert', 'sm')} ${esc(draft.error)}</div>` : ''}
      </section>
      <section class="panel mb"><div class="panel-head"><h3>${icon('plug')} ${t('Connect a service')} ${tip(t('Mail and chat are private by default: only an AI on this computer may ever read them. For each one you choose what may be read and what it may propose to do; the keys stay on this computer.'))}</h3></div>
        <div class="small muted" style="margin-bottom:10px">${t('Mail and chat are private by default: only an AI on this computer may ever read them.')}</div>
        <div class="stack tight">${services.filter((v) => SERVICES[v.kind]).map((v) => serviceCard(v, folders)).join('')}</div>
        <div class="card mt-s" style="padding:12px 14px"><div class="strong">${icon('users')} ${t('Discord data package')} ${tip(t('Discord → Settings → Privacy & Safety → Request all of my data. Import the ZIP it sends you: the messages you wrote, one item per channel per day.'))}</div><div class="xsmall muted">${t('Imports the messages you wrote, one item per channel per day.')}</div>
          <div class="row mt-s"><label class="btn sm">${icon('upload', 'sm')} ${t('Choose the ZIP file…')}<input type="file" accept=".zip" data-discord-pkg hidden></label></div><div class="small mt-s" id="dpk-msg"></div></div>
        <div class="card mt-s" style="padding:12px 14px"><div class="strong">${icon('mail')} ${t('A mail file (.mbox)')} ${tip(t('Google Takeout gives you your Gmail as an .mbox file; most mail programs can export one. It is read in place, here, with the access you choose.'))}</div>
          <div class="row mt-s" style="gap:8px;flex-wrap:wrap;align-items:end"><div class="field grow" style="margin:0;min-width:240px"><label for="mbox-path">${t('File on this computer')}</label><input id="mbox-path" placeholder="/home/you/Takeout/Mail/All mail.mbox" autocomplete="off" spellcheck="false"></div><button class="btn sm primary" data-act="mbox-add">${t('Import…')}</button></div><div class="small mt-s" id="mbox-msg"></div></div></section>
      ${folders.length ? `<div class="stack loose">${folders.map(card).join('')}</div>` : `<section class="panel">${empty('folder', t('No folders yet'), t('Add your Obsidian vault or any folder of notes, and everything in it becomes searchable here and in the search (Ctrl K).'))}</section>`}
      ${meetings.length ? `<section class="panel mt"><div class="panel-head"><h3>${icon('video')} ${t('Meetings by origin')}</h3><a class="link" href="#/meetings">${t('Go to Meetings')} ${icon('chevright', 'sm')}</a></div>
        <div class="stack tight">${meetings.map((s) => `<div class="row between small"><span>${esc(label(s))}</span><span class="muted">${s.items} ${s.items === 1 ? t('meeting') : t('meetings')}</span></div>`).join('')}</div></section>` : ''}
    </div>`;
  };
  // Sign in with Slack for the user token (your own Slack app, PKCE; docs/adr/0021-slack-oauth.md). The field above still takes a pasted one.
  const slackSignIn = () => {
    const c = S.settings.slack || {}, on = !!c.userToken;
    return `<div class="row mt-s" style="gap:8px;align-items:center;flex-wrap:wrap"><button class="btn sm" data-svc-act="slack-signin">${icon('plug', 'sm')} ${on ? t('Sign in with Slack again…') : t('Sign in with Slack…')}</button>${on ? `<button class="btn sm ghost" data-svc-act="slack-forget">${t('Forget the user token')}</button>` : ''}${tip(t('Gets the user token from your own Slack app, so you do not copy it by hand. Only what you tick is asked for; nothing is read until a source allows it.'))}</div>
      ${on && (c.userScopes || []).length ? `<div class="xsmall muted mt-s">${t('The user token may: {scopes}', { scopes: esc(c.userScopes.join(', ')) })}</div>` : ''}`;
  };
  const serviceCard = (v, folders) => {
    const d = SERVICES[v.kind], st = draft.svc?.kind === v.kind ? draft.svc : {};
    const have = folders.filter((f) => f.kind === v.kind);
    const tokenOk = d.google ? !!(S.settings.google?.gmail && S.settings.google?.refreshToken) : v.ready;
    return `<div class="card" data-svc="${v.kind}" style="padding:12px 14px"><div class="row between"><div class="strong">${icon(d.ic)} ${d.name}${have.length ? ` <span class="badge ok">${have.length}</span>` : ''}</div>${d.telegram ? '' : `<span class="small ${tokenOk ? '' : 'muted'}">${tokenOk ? `${icon('ok', 'sm')} ${t('Connected')}` : t('Not connected')}</span>`}</div>
      <div class="xsmall muted">${t(d.what)}</div>
      ${d.token && !tokenOk ? `<div class="field mt-s"><label>${t(d.token.label)} ${tip(t(d.token.hint))}</label><input type="password" data-token="${v.kind}" placeholder="${esc(d.token.ph)}" autocomplete="off"><div class="row mt-s"><button class="btn sm" data-svc-act="save-token">${t('Save the key')}</button></div></div>` : ''}
      ${d.token2 && tokenOk ? `<div class="field mt-s"><label>${t(d.token2.label)} ${tip(t(d.token2.hint))}</label><input type="password" data-token2="${v.kind}" value="${S.settings[d.token2.key]?.[d.token2.field] ? '********' : ''}" placeholder="${esc(d.token2.ph)}" autocomplete="off"><div class="row mt-s"><button class="btn sm" data-svc-act="save-token2">${t('Save the key')}</button></div></div>` : ''}
      ${v.kind === 'slack' && tokenOk ? slackSignIn() : ''}
      ${v.kind === 'slack' && tokenOk ? `<div class="field mt-s"><label>${t('Ideas from reactions')} ${tip(t('A message you react to with this emoji is saved to Ideas, with a link back. Needs the user token above with the reactions:read scope. Only the channels this source reads; never your direct messages. Nothing is ever written to Slack.'))}</label><div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"><label class="row" style="gap:6px"><input type="checkbox" data-ideas-on ${S.settings.slack?.ideaReactions ? 'checked' : ''}> ${t('Save my reactions as ideas')}</label><input data-ideas-emoji value="${esc(S.settings.slack?.ideaEmoji || 'bulb')}" size="12" aria-label="${t('Emoji name')}" placeholder="bulb"><button class="btn sm" data-svc-act="save-ideas">${t('Save')}</button></div></div>` : ''}
      ${d.outlook ? `<div class="row mt-s"><button class="btn sm primary" data-svc-act="outlook-add">${icon('mail', 'sm')} ${t('Add a mailbox…')}</button>${tip(t('Uses an app you register in Microsoft Entra (see the docs). You choose what is read and what Microsoft is asked for.'))}</div>` : ''}
      ${d.imap ? `<div class="row mt-s"><button class="btn sm primary" data-svc-act="imap-add">${icon('mail', 'sm')} ${t('Add a mailbox…')}</button>${tip(t('Your password is kept sealed on this computer. Gmail, Outlook and iCloud need an app password.'))}</div>` : ''}
      ${d.telegram ? `<div class="field mt-s"><label for="tg-path">${t('Telegram export')} ${tip(t('In Telegram Desktop: Settings → Advanced → Export Telegram data. Untick the media, choose the format “Machine-readable JSON”, and give its folder (or result.json, or the ZIP) here. It is read in place, with the access you choose; nothing is sent anywhere.'))}</label><input id="tg-path" data-tg-path value="${esc(draft.tgPath || '')}" placeholder="/home/you/Downloads/Telegram Desktop/DataExport_2026-11-04" autocomplete="off" spellcheck="false"><div class="row mt-s"><button class="btn sm primary" data-svc-act="tg-export">${icon('plus', 'sm')} ${t('Choose chats…')}</button></div>${st.msg ? `<div class="small mt-s" style="color:${st.bad ? 'var(--danger)' : 'var(--ok)'}">${esc(st.msg)}</div>` : ''}</div>` : ''}
      ${d.google ? `<div class="row mt-s"><button class="btn sm primary" data-svc-act="gmail-add">${icon('mail', 'sm')} ${t('Add a mailbox…')}</button>${tip(t('You choose what is read and what Google is asked for. Each mailbox is its own source with its own access.'))}</div>` : ''}
      ${d.poll && !tokenOk ? `<div class="hint mt-s">${t(NO_TOKEN_NOTE[v.kind])} <a href="#/integrations">${t('Integrations')}</a></div>` : ''}
      ${d.db && tokenOk ? `<div class="row mt-s"><button class="btn sm primary" data-svc-act="notion-db-add">${icon('plus', 'sm')} ${t('Add a database…')}</button>${tip(t('Pick a Notion database such as Projects or Tasks, say which property is the status, the due date, the owner and the project, and look at five rows before adding it. Nothing is written to Notion.'))}</div>${st.msg ? `<div class="small mt-s" style="color:${st.bad ? 'var(--danger)' : 'var(--ok)'}">${esc(st.msg)}</div>` : ''}<div class="xsmall muted mt-s">${t('Checked every {n} minutes.', { n: v.everyMin })}</div>` : ''}
      ${tokenOk && !d.google && !d.db ? `<div class="row mt-s" style="gap:8px;align-items:end;flex-wrap:wrap"><button class="btn sm" data-svc-act="check">${t('Check')}</button><button class="btn sm primary" data-svc-act="add">${icon('plus', 'sm')} ${t('Add…')}</button></div>
        ${st.msg ? `<div class="small mt-s" style="color:${st.bad ? 'var(--danger)' : 'var(--ok)'}">${esc(st.msg)}</div>` : ''}<div class="xsmall muted mt-s">${t('Checked every {n} minutes.', { n: v.everyMin })}</div>` : ''}</div>`;
  };
  // Telegram: how many of the chats seen are ticked, and the picker to change them (and each chat's own settings)
  const chatsLine = (s) => {
    const all = Object.values(s.config.chats || {}), on = all.filter((c) => c.on).length;
    return `<div class="row between mt-s small"><span>${all.length ? t('{n} of {m} chats are read', { n: on, m: all.length }) : t('Its chats are listed after the first read.')}</span><button class="btn sm" data-tg-chats="${s.id}" ${all.length ? '' : 'disabled'}>${icon('chat', 'sm')} ${t('Chats…')}</button></div>`;
  };
  const label = (s) => ({ native: t('Recorded here and imported files'), notion: 'Notion', linear: 'Linear', obsidian: 'Obsidian' }[s.kind] || s.name);
  const card = (s) => {
    const err = s.lastError;
    const status = s.syncing ? `<span class="spinner" aria-hidden="true"></span> ${s.progress ? t('Reading… {done} of {total}', s.progress) : t('Reading…')}` : !s.enabled ? t('Paused') : err ? `${icon('alert', 'sm')} ${esc(err)}` : `${t('Read {when}', { when: ago(s.lastSyncAt) })}`;
    return `<section class="panel" data-src="${s.id}">
      <div class="panel-head"><h3>${icon(s.kind === 'obsidian' ? 'book' : SERVICES[s.kind]?.ic || 'folder')} ${esc(s.name)}</h3><span class="badge ${s.enabled ? (err ? 'danger' : 'ok') : ''}">${s.enabled ? (err ? t('Problem') : t('On')) : t('Paused')}</span></div>
      <div class="small muted ellipsis" title="${esc(s.config.path || '')}">${esc(s.config.path || (s.config.remote ? (s.config.repos || s.config.channels || []).join(', ') || s.config.query || '' : ''))}</div>
      ${s.kind === 'telegram' ? chatsLine(s) : ''}
      <div class="row between mt-s" style="flex-wrap:wrap;gap:8px">
        <div class="small" ${err && !s.syncing ? 'style="color:var(--danger)"' : ''}>${status}</div>
        <div class="small muted">${s.items} ${s.items === 1 ? t('note') : t('notes')} · <a href="#/documents?source=${s.id}">${t('Open')}</a></div>
      </div>
      <div class="row between mt" style="flex-wrap:wrap;gap:10px">
        <div class="small"><span class="muted">${t('Access')}:</span> ${esc(grantSummary(s))} <button class="btn sm ghost" data-access="${s.id}">${t('Change')}</button></div>
        <div class="row" style="gap:8px">${s.config.needsReconnect ? `<button class="btn sm primary" data-reconnect="${s.id}">${t('Reconnect')}</button>` : ''}<button class="btn sm" data-sync="${s.id}" ${s.syncing || !s.enabled ? 'disabled' : ''}>${icon('refresh', 'sm')} ${t('Read now')}</button>
          <button class="btn sm" data-toggle="${s.id}" data-on="${s.enabled ? 0 : 1}">${s.enabled ? t('Pause') : t('Resume')}</button>
          <button class="btn sm ghost" data-remove="${s.id}">${t('Remove')}</button></div>
      </div>
      <div class="xsmall muted mt-s">${s.config.remote ? t('A copy of the text is kept here so it can be searched. Removing it forgets that copy; nothing at the service is touched.') : `${t('Read in place')} · ${t('Removing it forgets these notes here; your files are not touched.')}`}</div>
    </section>`;
  };
  await draw();

  const serviceAction = async (b) => {
    const kind = b.closest('[data-svc]').dataset.svc, d = SERVICES[kind], act = b.dataset.svcAct;
    const say = (msg, bad = false) => { draft.svc = { kind, msg, bad }; return draw(); };
    if (act === 'save-token') {
      const v = b.closest('[data-svc]').querySelector('[data-token]').value.trim();
      if (!v) return;
      const cur = S.settings[d.token.key] || {};
      S.settings = await api('PUT', '/api/settings', { [d.token.key]: { ...cur, [d.token.field]: v } });
      return say(t('Key saved.'));
    }
    if (act === 'save-token2') {
      const v = b.closest('[data-svc]').querySelector('[data-token2]').value.trim();
      if (!v || v === '********') return;
      const cur = S.settings[d.token2.key] || {};
      S.settings = await api('PUT', '/api/settings', { [d.token2.key]: { ...cur, [d.token2.field]: v } });
      return say(t('Key saved.'));
    }
    if (act === 'save-ideas') {
      const card = b.closest('[data-svc]');
      S.settings = await api('PUT', '/api/settings', { slack: { ...(S.settings.slack || {}), ideaReactions: card.querySelector('[data-ideas-on]').checked, ideaEmoji: card.querySelector('[data-ideas-emoji]').value.trim() } });
      return say(t('Saved'));
    }
    if (act === 'slack-forget') {
      if (!await confirmDialog(t('Forget the Slack user token on this computer? Live search, ideas from reactions and Slack, for me stop until you sign in again. Nothing at Slack is changed.'))) return;
      await api('POST', '/api/slack/disconnect');
      S.settings = await api('GET', '/api/settings');
      return say(t('User token forgotten.'));
    }
    if (act === 'slack-signin') {
      const c = S.settings.slack || {}, port0 = c.oauthPort || 47680;
      const box = (f, label, on) => `<label class="row" style="gap:6px"><input type="checkbox" data-sk-f value="${f}" ${on ? 'checked' : ''}> ${label}</label>`;
      const got = await modal({ title: t('Sign in with Slack'), body: `<div class="stack">
        <div class="hint">${t('In your own Slack app (api.slack.com/apps) → OAuth & Permissions: turn on PKCE (Slack cannot turn it off again), add the redirect URL below exactly, and leave token rotation off.')}</div>
        <div class="field"><label>${t('Redirect URL')}</label><code id="sk-uri">http://localhost:${port0}/callback</code></div>
        <div class="formgrid"><div class="field"><label for="sk-id">${t('Client ID')}</label><input id="sk-id" value="${esc(c.clientId || '')}" placeholder="1234567890.1234567890" autocomplete="off" spellcheck="false"></div><div class="field"><label for="sk-port">${t('Port')}</label><input id="sk-port" value="${port0}" inputmode="numeric"></div></div>
        <div class="field"><label>${t('What the token is for')}</label><div class="stack tight">${box('search', t('Live search (search:read)'), true)}${box('reactions', t('Ideas from reactions (reactions:read)'), c.ideaReactions)}${box('me', t('Direct messages and mentions (Slack, for me)'), (c.userScopes || []).includes('im:history'))}</div></div>
        <div class="small" id="sk-msg" style="color:var(--danger)"></div></div>`,
      foot: `<button class="btn" data-close>${t('Cancel')}</button><button class="btn primary" data-ok>${t('Sign in')}</button>`,
      onMount: (dl, close) => {
        const port = dl.querySelector('#sk-port');
        port.oninput = () => { dl.querySelector('#sk-uri').textContent = `http://localhost:${port.value.trim() || 47680}/callback`; };
        dl.querySelector('[data-ok]').onclick = () => {
          const clientId = dl.querySelector('#sk-id').value.trim(), features = [...dl.querySelectorAll('[data-sk-f]:checked')].map((x) => x.value);
          if (!clientId || !features.length) { dl.querySelector('#sk-msg').textContent = t('Fill in the client ID and tick at least one.'); return; }
          close({ clientId, oauthPort: Number(port.value) || 47680, features });
        };
      } });
      if (!got) return;
      let c2;
      try { c2 = await api('POST', '/api/slack/connect', got); } catch (e) { return say(e.message, true); }
      done(t('Finish the sign-in in your browser.'));
      if (!c2.opened && c2.authUrl) window.open(c2.authUrl, '_blank', 'noopener');
      const ev = await new Promise((resolve) => { const h = (e) => { if (['slack.connected', 'slack.error'].includes(e.detail?.type)) { window.removeEventListener('wb:event', h); resolve(e.detail); } }; window.addEventListener('wb:event', h); setTimeout(() => { window.removeEventListener('wb:event', h); resolve({ type: 'timeout' }); }, 5 * 60_000); });
      if (ev.type === 'slack.error') return say(ev.data?.message || t('Sign-in failed'), true);
      if (ev.type !== 'slack.connected') return say(t('The sign-in did not finish.'), true);
      S.settings = await api('GET', '/api/settings');
      return say(ev.data?.team ? t('Signed in to Slack ({team}).', { team: ev.data.team }) : t('Signed in to Slack.'));
    }
    if (act === 'outlook-add') {
      const ov = await api('GET', '/api/outlook/status');
      const r = await openAccessSheet({ provider: 'outlook', mode: 'connect', accounts: [] });
      if (!r) return;
      let creds = {};
      if (!ov.configured) {
        creds = await modal({ title: t('Your Microsoft app'), body: `<div class="stack"><div class="field"><label for="ol-id">${t('Application (client) ID')}</label><input id="ol-id" autocomplete="off" spellcheck="false"></div><div class="field"><label for="ol-tenant">${t('Tenant (common, organizations or an id)')}</label><input id="ol-tenant" value="common" autocomplete="off"></div><div class="field"><label for="ol-secret">${t('Client secret (only if your app has one)')}</label><input id="ol-secret" type="password" autocomplete="off"></div></div>`, foot: `<button class="btn" data-close>${t('Cancel')}</button><button class="btn primary" data-ok>${t('Sign in')}</button>`, onMount: (dl, close) => { dl.querySelector('[data-ok]').onclick = () => close({ clientId: dl.querySelector('#ol-id').value.trim(), tenant: dl.querySelector('#ol-tenant').value.trim(), clientSecret: dl.querySelector('#ol-secret').value }); } });
        if (!creds?.clientId) return;
      }
      done(t('Finish the sign-in in your browser.'));
      const c = await api('POST', '/api/outlook/connect', { ...creds, level: r.grant.readLevel, actions: r.grant.actions });
      if (!c.opened && c.authUrl) window.open(c.authUrl, '_blank', 'noopener');
      const ev = await new Promise((resolve) => { const h = (e) => { if (['outlook.connected', 'outlook.error'].includes(e.detail?.type)) { window.removeEventListener('wb:event', h); resolve(e.detail); } }; window.addEventListener('wb:event', h); setTimeout(() => { window.removeEventListener('wb:event', h); resolve({ type: 'timeout' }); }, 5 * 60_000); });
      if (ev.type === 'outlook.error') return say(ev.data?.message || t('Sign-in failed'), true);
      if (ev.type !== 'outlook.connected') return say(t('The sign-in did not finish.'), true);
      try { await api('POST', '/api/sources', { service: 'outlook', name: `Outlook ${ev.data?.email || ''}`.trim(), config: r.config, grant: r.grant }); done(t('Added. Reading…')); return draw(); } catch (e) { return say(e.message, true); }
    }
    if (act === 'imap-add') {
      const acc = await modal({ title: t('Add a mailbox (IMAP)'), body: `<div class="stack"><div class="formgrid"><div class="field"><label for="im-host">${t('Server')}</label><input id="im-host" placeholder="imap.fastmail.com" autocomplete="off" spellcheck="false"></div><div class="field"><label for="im-port">${t('Port')}</label><input id="im-port" value="993" inputmode="numeric"></div></div><div class="formgrid"><div class="field"><label for="im-user">${t('User')}</label><input id="im-user" placeholder="you@example.com" autocomplete="off"></div><div class="field"><label for="im-pass">${t('Password')}</label><input id="im-pass" type="password" autocomplete="off"></div></div><div class="hint">${t('Connects over an encrypted connection only. A server with a self-signed certificate is refused.')}</div><div class="small" id="im-msg" style="color:var(--danger)"></div></div>`, foot: `<button class="btn" data-close>${t('Cancel')}</button><button class="btn primary" data-ok>${t('Test and continue')}</button>`, onMount: (dl, close) => { dl.querySelector('[data-ok]').onclick = () => { const host = dl.querySelector('#im-host').value.trim(), user = dl.querySelector('#im-user').value.trim(), password = dl.querySelector('#im-pass').value; if (!host || !user || !password) { dl.querySelector('#im-msg').textContent = t('Fill in the server, the user and the password.'); return; } close({ id: Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => x.toString(16).padStart(2, '0')).join(''), label: user, host, port: Number(dl.querySelector('#im-port').value) || 993, tls: true, user, password, authMethod: 'password' }); }; } });
      if (!acc) return;
      const keep = (S.settings.imapAccounts || []);
      S.settings = await api('PUT', '/api/settings', { imapAccounts: [...keep, acc] });
      let info;
      try { info = await api('POST', '/api/imap/test', { account: acc.id }); } catch (e) { S.settings = await api('PUT', '/api/settings', { imapAccounts: keep }); return say(e.message, true); }
      const r = await openAccessSheet({ provider: 'imap', mode: 'connect', accounts: [] });
      if (!r) { S.settings = await api('PUT', '/api/settings', { imapAccounts: keep }); return; }
      try { await api('POST', '/api/sources', { service: 'imap', name: `Mail ${acc.user}`, config: { ...r.config, account: acc.id }, grant: r.grant }); done(t('Added. Reading…')); return draw(); } catch (e) { return say(e.message, true); }
    }
    if (act === 'gmail-add') {
      const accounts = (await api('GET', '/api/google/accounts').catch(() => [])).filter((x) => x.gmail || x.primary);
      const r = await openAccessSheet({ provider: 'gmail', mode: 'connect', accounts: accounts.length ? accounts : [{ id: 'primary', email: '' }] });
      if (!r) return;
      done(t('Finish the sign-in in your browser.'));
      const ev = await connectGoogle({ account: r.account || 'primary', level: r.grant.readLevel, actions: r.grant.actions });
      if (ev.type === 'google.error') return say(ev.data?.message || t('Sign-in failed'), true);
      if (ev.type !== 'google.connected') return say(t('The sign-in did not finish. Press Add a mailbox again when you are ready.'), true);
      S.settings = await api('GET', '/api/settings').catch(() => S.settings);
      try { await api('POST', '/api/sources', { service: 'gmail', name: `Gmail ${ev.data?.email || ''}`.trim(), config: { ...r.config, account: ev.data?.account || 'primary' }, grant: r.grant }); draft.svc = null; done(t('Added. Reading…')); return draw(); } catch (e) { return say(e.message, true); }
    }
    if (act === 'notion-db-add') {
      let dbs = [];
      try { dbs = await api('GET', '/api/notion/databases'); } catch (e) { return say(e.message, true); }
      if (!dbs.length) return say(t('No database is shared with your Notion integration yet. Open the database in Notion, ••• → Connections, and add it.'), true);
      const opt = (v, text, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(text)}</option>`;
      const picked = await modal({ title: t('Follow a Notion database'), wide: true,
        body: `<div class="stack"><div class="field"><label for="nd-db">${t('Database')}</label><select id="nd-db">${dbs.map((x, i) => opt(x.id, x.title || t('Untitled'), i === 0)).join('')}</select></div>
          <div class="field"><label for="nd-role">${t('Its rows are')}</label><select id="nd-role"><option value="tasks">${t('Tasks')}</option><option value="projects">${t('Projects')}</option></select></div>
          <div class="formgrid" id="nd-map"></div>
          <div class="field" id="nd-done-f" hidden><label for="nd-done">${t('Values that mean done (for a select)')}</label><input id="nd-done" placeholder="Done, Shipped" autocomplete="off"></div>
          <div class="small" id="nd-msg"></div><div id="nd-prev"></div></div>`,
        foot: `<button class="btn" data-close>${t('Cancel')}</button><button class="btn" data-prev>${t('Preview 5 rows')}</button><button class="btn primary" data-ok>${t('Continue')}</button>`,
        onMount: (dl, close) => {
          const q = (s2) => dl.querySelector(s2);
          const KINDS = { status: ['status', 'select', 'checkbox'], date: ['date'], person: ['people'], relation: ['relation'] };
          const LABEL = { status: t('Status (open or done)'), date: t('Due date'), person: t('Owner'), relation: t('Project') };
          let props = [];
          const read = () => ({ databaseId: q('#nd-db').value, role: q('#nd-role').value, mapping: { ...Object.fromEntries(Object.keys(KINDS).map((k) => [k, q(`#nd-m-${k}`)?.value || '']).filter(([, v]) => v)), doneValues: q('#nd-done').value } });
          const load = async () => {
            q('#nd-msg').textContent = ''; q('#nd-prev').innerHTML = '';
            try { props = (await api('GET', `/api/notion/databases/${q('#nd-db').value}`)).properties; } catch (e) { q('#nd-msg').style.color = 'var(--danger)'; q('#nd-msg').textContent = e.message; return; }
            q('#nd-map').innerHTML = Object.keys(KINDS).map((k) => `<div class="field"><label for="nd-m-${k}">${LABEL[k]}</label><select id="nd-m-${k}"><option value="">${t('— none —')}</option>${props.filter((p) => KINDS[k].includes(p.type)).map((p) => opt(p.name, p.name)).join('')}</select></div>`).join('');
            q('#nd-map').onchange = () => { q('#nd-done-f').hidden = props.find((p) => p.name === q('#nd-m-status').value)?.type !== 'select'; };
          };
          q('#nd-db').onchange = load; void load();
          q('[data-prev]').onclick = async () => {
            q('#nd-msg').style.color = ''; q('#nd-msg').textContent = t('Reading…');
            try {
              const r = await api('POST', '/api/sources/check', { service: 'notion-db', config: read() });
              q('#nd-msg').style.color = 'var(--ok)'; q('#nd-msg').textContent = t('Works: {name}', { name: r.title });
              q('#nd-prev').innerHTML = `<div class="stack tight mt-s">${r.preview.map((x) => `<div class="row between small"><span>${esc(x.title)}</span><span class="muted">${[x.status, x.due, x.owners.join(', ')].filter(Boolean).map(esc).join(' · ')}</span></div>`).join('') || `<div class="muted small">${t('No rows yet.')}</div>`}</div>`;
            } catch (e) { q('#nd-msg').style.color = 'var(--danger)'; q('#nd-msg').textContent = e.message; }
          };
          q('[data-ok]').onclick = () => close({ ...read(), name: dbs.find((x) => x.id === q('#nd-db').value)?.title });
        } });
      if (!picked) return;
      const r = await openAccessSheet({ provider: 'notion-db', mode: 'connect' });
      if (!r) return;
      try { await api('POST', '/api/sources', { service: 'notion-db', name: `Notion · ${picked.name || t('database')}`, config: { databaseId: picked.databaseId, role: picked.role, mapping: picked.mapping }, grant: r.grant }); draft.svc = null; done(t('Added. Reading…')); return draw(); } catch (e) { return say(e.message, true); }
    }
    if (act === 'tg-export') {
      const p = (b.closest('[data-svc]').querySelector('[data-tg-path]').value || '').trim();
      draft.tgPath = p;
      if (!p) return say(t('Type where the export is: its folder, its result.json or the ZIP.'), true);
      let scan;
      try { scan = await api('POST', '/api/telegram/export/scan', { path: p }); } catch (e) { return say(e.message, true); }
      if (!scan.chats.length) return say(t('This export has no chats.'), true);
      const pick = await openChatPicker({ chats: scan.chats.map((c) => ({ ...c, on: false })) });
      if (!pick) return;
      const r = await openAccessSheet({ provider: 'telegram', mode: 'connect', current: { readLevel: 'metadata' } });   // chats start at who and when only
      if (!r) return;
      try { await api('POST', '/api/sources/telegram-export', { path: p, name: scan.me?.name ? `Telegram · ${scan.me.name}` : 'Telegram export', chats: pick.chats, autoInclude: pick.autoInclude, defaults: pick.defaults, grant: r.grant }); draft.svc = null; draft.tgPath = ''; done(t('Added. Reading…')); return draw(); } catch (e) { return say(e.message, true); }
    }
    if (act === 'check') { try { const r = await api('POST', '/api/sources/check', { service: kind }); return say(`${t('Works')}: ${r.user || r.team || r.bot || r.email || t('connected')}`); } catch (e) { return say(e.message, true); } }
    if (act === 'add') {
      const r = await openAccessSheet({ provider: kind, mode: 'connect' });
      if (!r) return;
      try { await api('POST', '/api/sources', { service: kind, name: d.name, config: r.config, grant: r.grant }); draft.svc = null; done(t('Added. Reading…')); return draw(); } catch (e) { return say(e.message, true); }
    }
  };
  main.onchange = async (e) => {
    if (e.target.matches('[data-discord-pkg]')) {
      const f = e.target.files[0]; if (!f) return;
      const msg = main.querySelector('#dpk-msg'); msg.textContent = t('Reading…');
      try { const r = await api('POST', '/api/sources/discord-export', f); msg.style.color = 'var(--ok)'; msg.textContent = t('{n} channels imported.', { n: r.channels }); window.dispatchEvent(new Event('wb:refresh')); setTimeout(() => draw().catch(() => {}), 800); } catch (err) { msg.style.color = 'var(--danger)'; msg.textContent = err.message; }
      return;
    }
    if (e.target.id === 'src-kind') { draft.flavour = e.target.value; draft.check = null; return draw(); }
  };
  main.oninput = (e) => { if (e.target.matches('[data-tg-path]')) draft.tgPath = e.target.value; if (e.target.id === 'src-path') { draft.path = e.target.value; if (draft.check || draft.error) { draft.check = null; draft.error = ''; const b = main.querySelector('[data-act="add"]'); if (b) b.disabled = true; } } };
  main.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    try {
      if (b.dataset.act === 'check') {
        draft.busy = true; draft.error = '';
        try { draft.check = await api('POST', '/api/sources/check', { path: draft.path.trim(), flavour: draft.flavour }); } catch (err) { draft.check = null; draft.error = err.message; }
        draft.busy = false; await draw();
      } else if (b.dataset.act === 'add') {
        if (draft.flavour === 'obsidian' && draft.check?.vaults?.length) await api('POST', '/api/sources/obsidian', { path: draft.path.trim() });
        else await api('POST', '/api/sources', { path: draft.path.trim(), flavour: draft.flavour });
        draft = { path: '', flavour: draft.flavour, check: null, busy: false, error: '' }; done(t('Added. Reading the notes…')); await draw();
      } else if (b.dataset.act === 'use-vault') {
        await api('POST', '/api/sources/obsidian', { path: S.settings.obsidian.vaultPath, meetingsFolder: S.settings.obsidian.folder || '' });
        done(t('Added. Reading the notes…')); await draw();
      } else if (b.dataset.act === 'mbox-add') {
        const path = $('#mbox-path', main).value.trim(), msg = $('#mbox-msg', main);
        if (!path) return;
        const r = await openAccessSheet({ provider: 'mbox', mode: 'connect', accounts: [], title: t('What may Undertalk do with this file?') });
        if (!r) return;
        msg.style.color = ''; msg.textContent = t('Reading…');
        try { const out = await api('POST', '/api/sources/mbox', { path, name: path.split('/').pop(), grant: r.grant }); msg.style.color = 'var(--ok)'; msg.textContent = t('{n} conversations imported.', { n: out.threads }); window.dispatchEvent(new Event('wb:refresh')); setTimeout(() => draw().catch(() => {}), 800); }
        catch (err) { msg.style.color = 'var(--danger)'; msg.textContent = err.message; }
      } else if (b.dataset.svcAct) { await serviceAction(b);
      } else if (b.dataset.access) {
        const src = main._sources.find((x) => x.id === b.dataset.access);
        const r = await openAccessSheet({ provider: src.kind, mode: 'change', current: { ...src }, accounts: [] });
        if (r) { await api('PATCH', `/api/sources/${src.id}`, { config: r.config }); const res = await api('PATCH', `/api/sources/${src.id}/grant`, r.grant); done(res.purged ? t('Saved. {n} items were forgotten.', { n: res.purged }) : t('Saved')); await draw(); }
      } else if (b.dataset.tgChats) {
        const src = main._sources.find((x) => x.id === b.dataset.tgChats);
        const pick = await openChatPicker({ chats: Object.entries(src.config.chats || {}).map(([key, c]) => ({ key, ...c })), config: src.config, ok: t('Save') });
        if (pick) { await api('PATCH', `/api/sources/${src.id}`, { config: { chats: pick.chats, autoInclude: pick.autoInclude, defaults: pick.defaults } }); await api('POST', `/api/sources/${src.id}/sync`); done(t('Saved. Reading…')); await draw(); }
      } else if (b.dataset.reconnect) {
        const src = main._sources.find((x) => x.id === b.dataset.reconnect);
        if (src.kind === 'outlook') { const c = await api('POST', '/api/outlook/connect', { level: src.readLevel === 'metadata' ? 'metadata' : 'part', actions: src.actions || [] }); if (!c.opened && c.authUrl) window.open(c.authUrl, '_blank', 'noopener'); done(t('Finish the sign-in in your browser.')); return; }
        await connectGoogle({ account: src.config?.account || 'primary', level: src.readLevel === 'metadata' ? 'metadata' : 'part', actions: src.actions || [] });
        await api('POST', `/api/sources/${src.id}/sync`); await draw();
      } else if (b.dataset.sync) { await api('POST', `/api/sources/${b.dataset.sync}/sync`); await draw(); }
      else if (b.dataset.toggle) { await api('PATCH', `/api/sources/${b.dataset.toggle}`, { enabled: b.dataset.on === '1' }); await draw(); }
      else if (b.dataset.remove && await confirmDialog(t('Forget the notes of this source? Your files are not touched, and you can add the folder again later.'), { ok: t('Remove') })) { await api('DELETE', `/api/sources/${b.dataset.remove}`); await draw(); window.dispatchEvent(new Event('wb:refresh')); }
    } catch (err) { fail(err); }
  };
  const redraw = debounce(() => { if (S.view.name === 'sources' && !document.activeElement?.matches?.('#src-path')) draw().catch(() => {}); }, 400);
  if (onEvent) window.removeEventListener('wb:event', onEvent);
  onEvent = (e) => {
    if (S.view.name !== 'sources') { window.removeEventListener('wb:event', onEvent); onEvent = null; return; }
    if (['sources.changed', 'sources.syncing', 'sources.progress', 'job.changed'].includes(e.detail?.type)) redraw();
  };
  window.addEventListener('wb:event', onEvent, { signal: S.route.signal });   // and gone with the page (app.js route())
}
