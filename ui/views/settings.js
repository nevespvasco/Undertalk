// Settings: account (data, exports, voices, danger zone), appearance, meetings & detection, audio & models,
// AI, templates, dictation and keyboard shortcuts.
import { S, $, api, t, esc, icon, fail, done, go, modal, promptDialog, confirmDialog, switchEl, field, download, tip } from '../lib.js';
import { listMicrophones } from '../capture.js';
import { openExport } from './transfer.js';
import * as meetPanel from './meet-panel.js';
import { openSetup } from './setup.js';
import { SETTINGS_SECTIONS, SETTINGS_GROUPS } from '../nav.js';
import { isThisComputer } from '../locality.js';
import { swapTheme, centreOf } from '../circle-reveal.js';

const SECTIONS = SETTINGS_SECTIONS;   // shared with the Setup door's panel (ui/nav.js)
let modelListener = null; // the Audio section's download listener (see bind)
const save = async (patch) => { S.settings = await api('PUT', '/api/settings', patch); document.documentElement.dataset.theme = S.settings.theme; return S.settings; };
// sub: a very short line kept under the title; about: the longer explanation, behind an (i) next to the title.
const row = (title, sub, control, about) => `<div class="set-row"><div class="l"><b>${esc(title)}${about ? ` ${tip(about)}` : ''}</b>${sub ? `<span>${sub}</span>` : ''}</div>${control}</div>`;
const tog = (id, on, title, sub, about) => row(title, sub, switchEl(id, on, title), about);
const rowTip = (title, about, control) => row(title, '', control, about);
const togTip = (id, on, title, about) => tog(id, on, title, '', about);
// Live drafts need the optional streaming model; say what is missing instead of silently doing nothing.
const draftHint = () => {
  const m = (S.models || []).find((x) => x.role === 'draft');
  const base = t('Grey draft words appear within about a second while someone talks, then the accurate text replaces them. Drafts are never saved.');
  return m && !m.installed ? { about: base, sub: t('Needs the “{name}” download below ({mb} MB).', { name: m.name, mb: m.sizeMB }) } : { about: `<p>${base}</p><p>${t('Uses about 1 GB of memory and some CPU during a recording; turned off automatically on small computers.')}</p>`, sub: '' };
};

// Which speech models suit this computer (from /api/state modelAdvice) and when each one is worth having.
const FIT = { best: ['ok', 'Best for this computer'], good: ['accent', 'Recommended'], optional: ['', 'Only if needed'], skip: ['', 'Not needed here'] };
const WHEN = {
  main: 'Use it for every meeting: the most accurate, and it covers Portuguese, English and 23 other European languages.',
  'main-english': 'The best fit for the memory this computer has, if your meetings are in English.',
  'main-tiny': 'This computer has little memory, so this light model is the safest choice. Expect more mistakes.',
  'low-memory': 'Needs about 1.5 GB of free memory, which this computer is short of.',
  'english-not-needed': 'Parakeet 0.6B already handles English more accurately, and this computer runs it easily.',
  'english-light': 'For English-only meetings when you want to save CPU and battery, e.g. on a laptop that is unplugged.',
  draft: 'Get it if you like to follow the words live during a call. It never changes the saved transcript.',
  'draft-small': 'Needs at least 4 cores and 8 GB of memory. Without it, each line appears when the phrase ends.',
  'other-languages': 'Only for meetings in a language Parakeet does not cover (e.g. Japanese, Chinese, Arabic, Hindi). Slower, and it can invent text during long silences.',
  'other-languages-slow': 'Too slow on this computer; for languages Parakeet does not cover, use Whisper base.',
  'other-languages-light': 'For languages Parakeet does not cover, on a slower computer. Less accurate than Whisper small.',
  'whisper-small-better': 'For languages Parakeet does not cover, Whisper small is more accurate and runs fine here.',
};
// The models the advice says to have (main + live drafts when the computer can carry them) that are not installed yet.
const missingPicks = (adv) => (S.models || []).filter((m) => !m.installed && m.downloading == null && (m.id === adv.main || (adv.draft && m.role === 'draft')));
const adviceCard = (adv) => {
  if (!adv) return '';
  const names = (S.models || []).filter((m) => m.id === adv.main || (adv.draft && m.role === 'draft')).map((m) => esc(m.name));
  const missing = missingPicks(adv);
  const mb = missing.reduce((n, m) => n + m.sizeMB, 0);
  return `<div class="banner small mt-s"><div class="grow"><b>${t('For this computer')}</b> · ${t('{cores} cores, {mem} GB memory', { cores: adv.machine.cores, mem: adv.machine.memGB })}<br>
    ${t('Recommended')}: ${names.join(' + ')}. ${tip(t('Leave “Use” on Automatic and Undertalk picks the best installed model for each recording.'))}</div>
    ${missing.length ? `<button class="btn sm primary" data-act="model-setup">${icon('download', 'sm')} ${t('Set up for me')} (${mb} MB)</button>` : `<span class="badge ok">${t('All set')}</span>`}</div>`;
};

const fitBadge = (id) => { const f = FIT[S.state?.modelAdvice?.models[id]?.fit]; return f ? `<span class="badge ${f[0]}">${t(f[1])}</span>` : ''; };
const whenTip = (id) => { const w = WHEN[S.state?.modelAdvice?.models[id]?.when]; return w ? tip(`<b>${t('When to use')}:</b> ${t(w)}`) : ''; };

// How API keys and tokens rest on disk (src/core/secret-box.js). Only worth a line when the protection is weak.
// What an organisation fixed on this computer (src/core/policy.js): shown so that a setting that will not change is not a mystery.
const policyBanner = () => {
  const p = S.state?.policy;
  if (!p || (!p.managed?.length && !p.problems?.length)) return '';
  if (p.problems?.length && !p.managed?.length) return `<div class="banner warn small mb" role="alert">${icon('lock')}<div class="grow">${t('The policy file on this computer could not be used, so nothing is managed:')} ${esc(p.problems[0])}</div></div>`;
  return `<div class="banner small mb">${icon('lock')}<div class="grow">${t('Your organisation manages these settings, and they cannot be changed here:')} <b>${esc(p.managed.join(', '))}</b></div></div>`;
};

const secretsBanner = () => {
  const st = S.state?.secrets;
  if (!st || !st.warning) return '';
  if (st.warning === 'key-file') return `<div class="banner small mb">${icon('lock')}<div class="grow">${t('API keys and tokens are sealed with a key file next to your data. That keeps them out of a copied database, but anyone who can read both files can read them.')}</div></div>`;
  const why = st.warning === 'no-backend' ? t('This computer has no system keystore available to protect your API keys and tokens.') : t('The system keystore on this computer gives no real protection (it is the “basic text” fallback), so your API keys and tokens are stored as plain text.');
  if (st.needsChoice) return `<div class="banner warn small mb" role="alert">${icon('lock')}<div class="grow">${why} ${t('Choose what to do:')}</div>
    <button class="btn xs" data-act="secrets-plaintext">${t('Keep them as plain text')}</button><button class="btn xs" data-act="secrets-never">${t('Do not save them')}</button></div>`;
  return `<div class="banner small mb">${icon('lock')}<div class="grow">${why} ${st.policy === 'never' ? t('You chose not to save them: they are forgotten when the app closes.') : t('You chose to keep them as plain text.')}</div></div>`;
};

// a model's note: its first sentence on the card, the whole note behind an (i) when there is more
const modelNote = (note = '') => { const first = note.split(/(?<=\.)\s+/)[0]; return first.length < note.length ? `${esc(first)} ${tip(esc(note))}` : esc(note); };

export async function render(main, { parts, alive = () => true }) {
  const sec = SECTIONS.some(([k]) => k === parts[1]) ? parts[1] : 'account';
  const shell = (inner) => `<div class="page"><div class="page-head"><div><h1>${t('Settings')}</h1></div><button class="btn sm" data-setup-check>${icon('check', 'sm')} ${t('Setup check')}</button></div>
    ${policyBanner()}${secretsBanner()}<div class="settings-layout"><nav class="settings-nav">${SETTINGS_GROUPS.map(([g, gl]) => `<div class="side-label">${t(gl)}</div>${SECTIONS.filter((x) => x[3] === g).map(([k, l, ic]) => `<a class="navlink" href="#/settings/${k}" ${k === sec ? 'aria-current="page"' : ''}>${icon(ic)}<span class="lbl">${t(l)}</span></a>`).join('')}`).join('')}</nav>
    <div id="secbody" class="set-section" data-sec="${sec}">${inner}</div></div></div>`;
  // Re-rendering the section already on screen (removing a model, a download finishing…) must not jump the page:
  // build the new content first, swap it in one go, and put the scroll position back.
  const again = main.querySelector('#secbody')?.dataset.sec === sec;
  const y = main.scrollTop;
  if (!again) main.innerHTML = shell('<div class="panel"><div class="skel" style="width:40%"></div></div>');
  const html = await SECTION[sec]();
  if (!alive()) return;   // the user moved on meanwhile (app.js route())
  if (again) main.innerHTML = shell(html);
  else $('#secbody', main).innerHTML = html;
  if (again) main.scrollTop = y;
  bind(main, sec, $('#secbody', main));
  if (sec === 'account') {
    const lockBody = $('#lk-body', main);
    const drawLock = async () => {
      const st = await api('GET', '/api/lock');
      $('#lk-state', main).textContent = st.enabled ? t('On') : t('Off');
      const mins = `<select id="lk-min">${[[0, t('Never')], [5, t('{n} min', { n: 5 })], [15, t('{n} min', { n: 15 })], [60, t('{n} h', { n: 1 })]].map(([v, l]) => `<option value="${v}" ${st.minutes === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
      lockBody.innerHTML = st.enabled
        ? `<div class="stack">${field('lk-cur', t('Current passphrase'), '<input id="lk-cur" type="password" autocomplete="current-password">')}${field('lk-new', t('New passphrase (to change it)'), '<input id="lk-new" type="password" autocomplete="new-password">')}${field('lk-min', t('Lock after'), mins)}
          <div class="row"><button class="btn" data-lk="change">${t('Change')}</button><button class="btn" data-lk="now">${icon('lock', 'sm')} ${t('Lock now')}</button><button class="btn ghost" data-lk="off">${t('Turn off')}</button><span class="small" id="lk-msg"></span></div></div>`
        : `<div class="stack">${field('lk-new', t('Passphrase'), '<input id="lk-new" type="password" autocomplete="new-password" placeholder="≥ 8">')}${field('lk-min', t('Lock after'), mins)}<div class="row"><button class="btn primary" data-lk="on">${t('Turn on')}</button><span class="small" id="lk-msg"></span></div></div>`;
    };
    drawLock().catch(() => {});
    lockBody.onclick = async (e) => {
      const b = e.target.closest('[data-lk]'); if (!b) return;
      const v = (id) => $(`#${id}`, lockBody)?.value || '', msg = (m, bad) => { const el = $('#lk-msg', lockBody); el.style.color = bad ? 'var(--danger)' : 'var(--ok)'; el.textContent = m; };
      try {
        if (b.dataset.lk === 'on') { await api('POST', '/api/lock/enable', { passphrase: v('lk-new'), minutes: Number(v('lk-min')) }); S.lock = { enabled: true }; done(t('App lock is on')); }
        else if (b.dataset.lk === 'change') { if (v('lk-new')) await api('POST', '/api/lock/enable', { passphrase: v('lk-new'), current: v('lk-cur'), minutes: Number(v('lk-min')) }); else await api('POST', '/api/lock/minutes', { passphrase: v('lk-cur'), minutes: Number(v('lk-min')) }); done(t('Saved')); }
        else if (b.dataset.lk === 'off') { await api('POST', '/api/lock/disable', { passphrase: v('lk-cur') }); S.lock = { enabled: false }; done(t('App lock is off')); }
        else if (b.dataset.lk === 'now') { await api('POST', '/api/lock/lock'); location.reload(); return; }
        await drawLock();
      } catch (err) { msg(err.message, true); }
    };
  }
  if (sec === 'account') {
    const box = $('#me-accts', main);
    const drawMine = async () => {
      const r = await api('GET', '/api/me/accounts');
      const mine = new Set(r.saved);
      box.className = '';
      box.innerHTML = `${r.accounts.length ? `<div class="stack">${r.accounts.map((a) => `<label class="row"><input type="checkbox" data-me="${esc(a.account)}" ${mine.has(a.account) || !r.confirmed ? 'checked' : ''}> <span>${esc(a.service === 'slack' ? 'Slack' : 'GitHub')} · ${esc(a.label)}</span> <span class="small muted">${esc(a.account)}</span></label>`).join('')}
        <div class="row"><button class="btn primary" data-me-save>${t('These accounts are me')}</button><span class="small muted">${r.confirmed ? t('Confirmed.') : t('Not confirmed yet.')}</span></div></div>`
        : `<div class="small muted">${t('No account found. Add a GitHub token or a Slack user token in Sources first.')}</div>`}
        ${r.notes.map((n) => `<div class="small muted">${esc(n)}</div>`).join('')}`;
    };
    drawMine().catch((e) => { box.textContent = e.message; });
    box.onclick = async (e) => {
      if (!e.target.closest('[data-me-save]')) return;
      try { await api('POST', '/api/me/accounts', { accounts: [...box.querySelectorAll('[data-me]:checked')].map((c) => c.dataset.me) }); done(t('Saved')); await drawMine(); } catch (err) { fail(err); }
    };
  }
  if (sec === 'account') api('GET', '/api/backup').then((b) => {
    const badge = $('#bk-state', main), detail = $('#bk-detail', main); if (!badge || !detail) return;
    badge.textContent = b.dir ? t('On') : t('Off');
    detail.textContent = b.backups.length ? t('Last backup: {when}', { when: new Date(b.backups[0].at).toLocaleString() }) : (b.dir ? t('No backup yet.') : '');
  }).catch(() => {});
  if (sec === 'ai') api('GET', '/api/index').then((ix) => {
    const badge = $('#ix-state', main), detail = $('#ix-detail', main); if (!badge || !detail) return;
    badge.textContent = ix.model ? (ix.vectors ? t('By meaning and words') : t('Words only')) : t('Words only');
    detail.textContent = `${t('{n} pieces of text are searchable.', { n: ix.chunks })}${ix.model ? ` ${t('{n} of them have been turned into numbers.', { n: ix.embedded })}` : ''}${ix.pending ? ` ${t('{n} notes are still being read.', { n: ix.pending })}` : ''}${ix.reason && ix.model ? ` ${ix.reason}` : ''}`;
  }).catch(() => {});
  $('[data-setup-check]', main)?.addEventListener('click', () => openSetup());
}

const enhanceSelect = (id, v) => `<select id="${id}">${[['auto', t('Automatic')], ['on', t('On')], ['off', t('Off')]].map(([k, l]) => `<option value="${k}" ${v === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;

// What echo cancellation can do on this machine, and what it is doing in the recording that is running.
function aecHint(s, caps, rec) {
  const live = rec?.active && rec.echo?.cancellation;
  // the explanation goes behind the (i); what is true right now (not available, active in this recording) stays on the page
  const now = !live ? '' : live.active ? t('Active in this recording.') : live.active === false ? `${t('Not active in this recording:')} ${esc(live.reason || '')}` : '';
  if (caps?.echoCancel) {
    return caps.echoCancel.available ? { about: t('Uses PipeWire to remove the speakers\' sound from your microphone, so the other side is not transcribed twice.'), sub: now }
      : { about: t('The text-based echo removal still runs.'), sub: `${t('Not available here:')} ${esc(caps.echoCancel.reason)}.${now ? ` ${now}` : ''}` };
  }
  return { about: t('Uses the browser\'s echo cancellation. It only removes sound this app plays itself, so a Zoom or Teams call on your speakers may still leak in; the text-based echo removal catches most of it.'), sub: now };
}

const SECTION = {
  async account() {
    const s = S.settings;
    const [acc, voices] = await Promise.all([api('GET', '/api/account'), api('GET', '/api/voices')]);
    const size = (b) => (b >= 1e9 ? `${(b / 1073741824).toFixed(2)} GB` : `${(Math.max(0, b) / 1048576).toFixed(b > 1e8 ? 0 : 1)} MB`);
    return `<section class="panel"><div class="panel-head"><h3>${t('Account management')}</h3><span class="badge">${t('Local account')}</span></div>
        ${rowTip(t('Your name'), t('So summaries know who “Me” is, and your lines are labelled with it.'), `<input id="set-name" value="${esc(s.userName)}" placeholder="${t('Your name')}">`)}
        ${rowTip(t('Your email'), t('Used to tell internal from external meetings.'), `<input id="set-email" type="email" value="${esc(s.userEmail)}" placeholder="you@company.com">`)}
        ${rowTip(t('Company domains'), t('Attendees from other domains make a meeting “External”.'), `<input id="set-domains" value="${esc(s.myDomains)}" placeholder="company.com, company.pt">`)}
      </section>
      <section class="panel"><div class="panel-head"><h3>${t('Your accounts')} ${tip(t('Your own Slack and GitHub accounts, found from the tokens you added. Confirm which are yours so “a mention of me” and “a review asked of me” can be told apart from other people’s. Slack needs a user token (xoxp-) for this: the app’s own token belongs to the app.'))}</h3></div>
        <div id="me-accts" class="small muted">${t('Looking…')}</div></section>
      <section class="panel"><div class="panel-head"><h3>${t('Your data')}</h3></div>
        <div class="small muted">${t('There is no cloud account: everything stays on this computer.')}</div>
        <div class="stats-row mt-s"><div class="card stat"><b>${acc.stats.notes}</b><span>${t('Meetings')}</span></div><div class="card stat"><b>${acc.stats.segments}</b><span>${t('Transcript lines')}</span></div><div class="card stat"><b>${acc.stats.topics}</b><span>${t('Topics')}</span></div><div class="card stat"><b>${acc.stats.voices}</b><span>${t('Saved voices')}</span></div></div>
        <div class="list mt-s data-where">
          <div class="li">${icon('folder')}<div class="grow"><div class="main-t">${t('Your meetings and notes')}</div><div class="small muted">${size(acc.sizes.dataBytes)}</div></div><button class="btn sm" data-act="reveal-data" title="${esc(acc.dataDir)}">${icon('external', 'sm')} ${t('Open folder')}</button></div>
          <div class="li">${icon('mic')}<div class="grow"><div class="main-t">${t('Speech models')}</div><div class="small muted">${acc.sizes.modelBytes > 1048576 ? size(acc.sizes.modelBytes) : t('None downloaded yet')}</div></div><button class="btn sm" data-act="reveal-models" title="${esc(acc.modelsDir)}">${icon('external', 'sm')} ${t('Open folder')}</button></div>
          <div class="li">${icon('info')}<div class="grow"><div class="main-t">${t('Version')}</div></div><span class="small muted">${esc(S.state?.version || '')}</span></div>
        </div>
        <div class="row wrap mt-s"><button class="btn" data-act="exp-json">${icon('download', 'sm')} ${t('Full backup (JSON)')}</button><button class="btn" data-act="exp-md">${icon('download', 'sm')} ${t('All notes (Markdown)')}</button><button class="btn" data-act="exp-more">${icon('share', 'sm')} ${t('More export options…')}</button></div>
      </section>
      <section class="panel"><div class="panel-head"><h3>${icon('lock')} ${t('App lock')} ${tip(t('A passphrase that locks the app when you open it and after a while without use. This is a lock screen: it keeps someone at your open computer out, but it does not encrypt the files on disk. For that, use your computer’s disk encryption (FileVault, BitLocker, LUKS).'))}</h3><span class="badge" id="lk-state"></span></div>
        <div id="lk-body"></div></section>
      <section class="panel"><div class="panel-head"><h3>${t('Backups')} ${tip(t('A copy of the whole database in a folder you choose, once a day while the app runs, keeping the last ten. It holds your meetings, notes read from folders, people and promises. It does not hold the original files of your folders and vaults, the speech models, or the key that opens saved API keys.'))}</h3><span class="badge" id="bk-state"></span></div>
        ${field('bk-dir', t('Backup folder'), `<input id="bk-dir" value="${esc(s.backupDir || '')}" placeholder="/home/you/Backups/Undertalk" autocomplete="off" spellcheck="false">`, t('Leave empty for no automatic backups.'))}
        <div class="row"><button class="btn" data-act="bk-now" ${s.backupDir ? '' : 'disabled'}>${icon('download', 'sm')} ${t('Back up now')}</button><span class="small muted" id="bk-detail"></span></div>
      </section>
      <section class="panel"><div class="panel-head"><h3>${t('Saved voices')} ${tip(t('People Undertalk recognises by voice. Name a speaker in a transcript and tick “remember” to add one.'))}</h3><span class="badge">${voices.length}</span></div>
        ${voices.length ? `<div class="list">${voices.map((v) => `<div class="li"><span class="av" style="background:var(--accent)">${esc(v.name.slice(0, 2).toUpperCase())}</span><div class="main-t"><div class="t">${esc(v.name)}</div><div class="s">${v.meetings} ${t('meetings')}</div></div><div class="side"><button class="btn xs" data-voice-rename="${v.id}" data-name="${esc(v.name)}">${t('Rename')}</button><button class="btn xs danger-outline" data-voice-del="${v.id}">${t('Forget')}</button></div></div>`).join('')}</div>` : `<div class="small muted">${t('No saved voices yet.')}</div>`}
      </section>
      <section class="panel danger-zone"><div class="panel-head"><h3 style="color:var(--danger)">${icon('alert')} ${t('Danger zone')}</h3></div>
        <div class="dz-row"><div><b>${t('Delete all transcripts')}</b><div class="small muted">${t('Removes every transcript and speaker label. Notes and enhanced notes stay.')}</div></div><button class="btn danger-outline" data-dz="delete-transcripts">${t('Delete transcripts')}</button></div>
        <div class="dz-row"><div><b>${t('Forget all voices')}</b><div class="small muted">${t('Removes every saved voice profile.')}</div></div><button class="btn danger-outline" data-dz="delete-voices">${t('Forget voices')}</button></div>
        <div class="dz-row"><div><b>${t('Delete everything')}</b><div class="small muted">${t('Deletes all meetings, spaces, tags, topics, glossary, transcripts, chats, templates, voices and settings. This cannot be undone.')}</div></div><button class="btn danger" data-dz="delete-everything">${t('Delete everything')}</button></div>
      </section>`;
  },
  async general() {
    const s = S.settings;
    return `<section class="panel"><div class="panel-head"><h3>${t('Appearance')}</h3></div>
      ${row(t('Language'), '', `<select id="set-lang"><option value="en" ${s.language === 'en' ? 'selected' : ''}>English</option><option value="pt" ${s.language === 'pt' ? 'selected' : ''}>Português</option></select>`)}
      ${row(t('Theme'), '', `<div class="seg-ctl" role="tablist">${[['system', t('System'), 'settings'], ['light', t('Light'), 'sun'], ['dark', t('Dark'), 'moon']].map(([v, l, ic]) => `<button type="button" role="tab" data-theme-v="${v}" aria-selected="${s.theme === v}">${icon(ic, 'sm')}${l}</button>`).join('')}</div>`)}
      ${row(t('Workspace'), t('Studio is for recording, importing, setting up and writing. Insights is one clean page to search, see your widgets and ask.'), `<select id="set-workspace"><option value="studio" ${s.workspace !== 'insights' ? 'selected' : ''}>${t('Studio')}</option><option value="insights" ${s.workspace === 'insights' ? 'selected' : ''}>${t('Insights')}</option></select>`)}
      ${row(t('Start page'), t('What you see when you open the app.'), `<select id="set-start"><option value="home" ${s.startPage !== 'meetings' ? 'selected' : ''}>${t('Home')}</option><option value="meetings" ${s.startPage === 'meetings' ? 'selected' : ''}>${t('Meetings')}</option></select>`)}
      ${togTip('set-collapsed', s.sidebarCollapsed, t('Compact sidebar'), t('Only the four doors on the left; the list next to them is hidden.'))}</section>
      <section class="panel"><div class="panel-head"><h3>${t('Updates')}</h3></div>
      ${togTip('set-updates', s.checkUpdates !== false, t('Look for new versions'), t('Checks the project\'s GitHub releases every few hours and downloads a new version in the background; it asks before restarting. Works for the Windows installer, the Linux AppImage and the .deb (installing a .deb asks for your computer password). Nothing else is sent.'))}</section>`;
  },
  async meetings() {
    const s = S.settings;
    return `<section class="panel"><div class="panel-head"><h3>${t('When I join a meeting')}</h3></div>
      ${togTip('set-detect', s.detectMeetings, t('Recognise meetings'), t('Notices when Zoom, Teams, Meet (in a browser), Slack, Discord… start using the microphone, and matches it to your calendar.'))}
      ${row(t('Then'), '', `<select id="set-autorec"><option value="ask" ${s.autoRecord === 'ask' ? 'selected' : ''}>${t('Ask me')}</option><option value="always" ${s.autoRecord === 'always' ? 'selected' : ''}>${t('Start recording automatically')}</option><option value="off" ${s.autoRecord === 'off' ? 'selected' : ''}>${t('Do nothing')}</option></select>`)}
      ${togTip('set-perapp', s.perAppCapture, t('Capture only the meeting app'), t('Records the audio of the call itself, so music or a video playing next to it stays out of the transcript. If the app cannot be told, everything the computer plays is recorded.'))}
      ${togTip('set-autostop', s.autoStop, t('Stop when the call ends'), t('Only for recordings that started automatically.'))}
      ${rowTip(t('Calendar meetings'), t('Record calendar meetings when they start.'), `<select id="set-capture"><option value="off" ${s.captureCalendar === 'off' ? 'selected' : ''}>${t('Off — just remind me')}</option><option value="selected" ${s.captureCalendar === 'selected' ? 'selected' : ''}>${t('Only the ones I switch on')}</option><option value="all" ${s.captureCalendar === 'all' ? 'selected' : ''}>${t('Capture all')}</option></select>`)}
      ${rowTip(t('Recording notice'), t('The sentence you can paste into a meeting chat so the others know it is recorded. A template, not legal advice: what you must say depends on where the people are.'), `<select id="set-consent"><option value="general" ${s.consentPreset === 'general' ? 'selected' : ''}>${t('General: say it is recorded')}</option><option value="eu" ${s.consentPreset === 'eu' ? 'selected' : ''}>${t('EU / Portugal: also say what happens to it')}</option><option value="us" ${s.consentPreset === 'us' ? 'selected' : ''}>${t('US (all-party consent): also ask them to agree by staying')}</option></select>`)}
      ${tog('set-notify', s.notifyUpcoming, t('Remind me when a calendar meeting starts'), '')}
      <div class="xsmall muted mt-s">${S.state?.capabilities?.micActivity === false ? `${icon('alert', 'sm')} ${t('Microphone-use detection is not available on this system.')}` : ''}</div></section>
      <section class="panel"><div class="panel-head"><h3>${t('After a meeting')}</h3></div>
      ${rowTip(t('Platform transcript'), t('After a Teams, Zoom or Google Meet recording, the platform\'s own transcript names every line. It needs the platform connected (Integrations) and the meeting link.'), `<select id="set-ptx"><option value="ask" ${s.platformTranscript === 'ask' ? 'selected' : ''}>${t('Offer it on the note')}</option><option value="auto" ${s.platformTranscript === 'auto' ? 'selected' : ''}>${t('Fetch it automatically')}</option><option value="off" ${s.platformTranscript === 'off' ? 'selected' : ''}>${t('Never')}</option></select>`)}
      ${tog('set-autosum', s.autoSummarize, t('Enhance notes automatically when a recording stops'), t('Needs an AI model.'))}
      ${togTip('set-insights', s.autoInsights, t('Find topics, glossary terms and action items'), t('Runs after enhancing. Without AI, topics are still found offline.'))}
      ${row(t('Default template'), '', `<select id="def-tpl">${S.templates.map((x) => `<option value="${x.id}" ${x.id === s.defaultTemplate ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`)}</section>
      ${await meetPanel.render().catch((e) => `<section class="panel"><div class="small muted">${esc(e.message)}</div></section>`)}`;
  },
  async audio() {
    const s = S.settings;
    S.models = await api('GET', '/api/models');
    const mics = S.state?.capture?.mic === 'native' ? (await api('GET', '/api/audio/devices')).mics : await listMicrophones().catch(() => []);
    const caps = S.state?.capabilities;
    return `<section class="panel"><div class="panel-head"><h3>${t('Capture')}</h3></div>
      ${tog('set-mic', s.micEnabled, t('Record my microphone'), '')}
      ${tog('set-sys', s.systemAudioEnabled, t('Record system audio'), t('The other side of the call.'))}
      ${togTip('set-echo', s.echoDedupe, t('Remove echo'), t('Drops microphone text that only repeats the speakers, by matching the words and the loudness.'))}
      ${(() => { const h = aecHint(s, caps, S.state?.recording); return tog('set-aec', s.echoCancel, t('Cancel echo before transcribing'), h.sub, h.about); })()}
      ${rowTip(t('Noise suppression'), t('Can make speech recognition worse; off is safest unless the room is noisy. Automatic: off on Linux, on in macOS/Windows.'), enhanceSelect('set-ns', s.micNoiseSuppression))}
      ${rowTip(t('Automatic gain'), t('Evens out the microphone level. Automatic: off on Linux, on in macOS/Windows.'), enhanceSelect('set-agc', s.micAutoGain))}
      ${togTip('set-speakers', s.speakerDetection, t('Tell speakers apart'), t('Speaker 1, Speaker 2… or their names, using an on-device voice model.'))}
      ${s.speakerDetection ? togTip('set-splitlive', s.speakerSplitLive, t('Split a line when someone answers straight away'), t('While recording, a line where a second voice comes in without a pause is cut in two, so each person gets their own line right away instead of after you stop. A very short reply stays in the line until the check after recording.')) : ''}
      ${s.speakerDetection ? togTip('set-diarize', s.speakerDiarize, t('Work out who said what after recording'), t('When you stop, Undertalk listens to the whole meeting again and decides who spoke each word, including quick turn changes. It takes a little while on long meetings; capture is never slowed down and the audio is deleted right after.')) : ''}
      ${s.speakerDetection && s.speakerDiarize ? (S.state?.speakerPipelineAvailable === false
        ? row(t('Analyse speakers while recording'), t('Not available on this computer: Undertalk works out who spoke after you stop.'), switchEl('set-pipeline', false, t('Analyse speakers while recording')).replace('<input ', '<input disabled '), t('Needs a part of the speech tools that Intel Macs do not have. Everything else about speakers works the same.'))
        : togTip('set-pipeline', s.speakerPipeline === 'owned', t('Analyse speakers while recording'), t('Who spoke when is worked out during the meeting instead of after it, so the transcript is ready a few seconds after you stop, and the bar shows when people talk over each other. Uses a little processor time while recording.'))) : ''}
      ${s.speakerDetection && s.speakerDiarize ? togTip('set-counthint', s.speakerCountHint, t('Use the calendar guest list as the number of voices'), t('When a meeting comes from your calendar, Undertalk expects as many voices on the call as there are other guests. Exactly right, it is clearly more accurate; if some guests did not come or others joined, it can be worse. Off by default.')) : ''}
      ${s.speakerDetection ? togTip('set-refine', s.speakerRefine, t('Also compare pitch and timbre'), t('An extra acoustic check after recording that merges a person the first pass split in two and fixes odd utterances. The audio is deleted right after.')) : ''}
      ${s.speakerDetection ? rowTip(t('Names from what people say'), t('While you record, and again after, your AI reads the transcript and names voices from things like "I\'m Maria" or "Thanks, George". They are guesses that say so, you can keep or turn down each one, and no voice is saved from them.'), `<select id="set-names-text"><option value="auto" ${s.speakerNamesFromTranscript === 'auto' ? 'selected' : ''}>${t('Only when the AI runs on this computer')}</option><option value="on" ${s.speakerNamesFromTranscript === 'on' ? 'selected' : ''}>${t('Always (sends the transcript to your AI server)')}</option><option value="off" ${s.speakerNamesFromTranscript === 'off' ? 'selected' : ''}>${t('Never')}</option></select>`) : ''}
      ${rowTip(t('Floating recorder'), t('A small recording icon over other apps; click it to read the live transcript.'), `<select id="set-float"><option value="background" ${s.floatingRecorder === 'background' ? 'selected' : ''}>${t('When the app is in the background')}</option><option value="always" ${s.floatingRecorder === 'always' ? 'selected' : ''}>${t('Always while recording')}</option><option value="off" ${s.floatingRecorder === 'off' ? 'selected' : ''}>${t('Off')}</option></select>`)}
      ${s.speakerDetection && S.state?.speakerModel && S.state?.speakerModelUpgrade ? `<div class="banner small">${t('A better voice model is available: more accurate and three times faster. Voices you saved keep working.')}<span class="grow"></span><button class="btn sm primary" data-act="speaker-install">${t('Download')} (${S.state?.speakerModelMB || 30} MB)</button></div>` : ''}
      ${s.speakerDetection && !S.state?.speakerModel ? `<div class="banner small">${t('Speaker recognition needs a small voice model.')}<span class="grow"></span><button class="btn sm primary" data-act="speaker-install">${t('Download')} (${S.state?.speakerModelMB || 26} MB)</button></div>` : ''}
      ${row(t('Microphone'), '', `<select id="set-device"><option value="">${t('System default')}</option>${mics.map((m) => `<option value="${esc(m.id)}" ${s.micDevice === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>`)}
      ${caps?.notes?.length ? `<div class="banner warn small">${caps.notes.map(esc).join('<br>')}</div>` : ''}</section>
      <section class="panel"><div class="panel-head"><h3>${t('Speech model')}</h3></div>
      ${togTip('set-hotwords', s.asrHotwords, t('Recognise names and terms from the meeting'), t('Attendees, glossary terms and saved speakers are given to the speech model as hints, so rare names are spelled right. Uses a little more CPU.'))}
      ${(() => { const h = draftHint(); return tog('set-livedraft', s.liveDraft, t('Show draft words while people speak'), h.sub, h.about); })()}
      ${adviceCard(S.state?.modelAdvice)}
      ${rowTip(t('Which model'), t('Which speech model the meetings, imported audio and dictation use is chosen in Models & performance, where each feature has its own row and the reason for it.'), `<a class="btn sm" href="#/settings/models">${icon('sparkles', 'sm')} ${t('Models & performance')}</a>`)}
      <div class="stack mt-s">${S.models.map((m) => `<div class="card row"><div class="grow"><div class="row wrap" style="gap:6px"><b>${esc(m.name)}</b><span class="badge">${m.sizeMB} MB</span>${m.installed ? `<span class="badge ok">${t('installed')}</span>` : ''}${fitBadge(m.id)}${whenTip(m.id)}</div><div class="small muted">${modelNote(m.note)}</div>
        ${m.downloading != null ? `<div class="progress mt-s"><i data-model-progress="${m.id}" style="width:${Math.round(m.downloading * 100)}%"></i></div>` : ''}</div>
        ${m.installed ? `<button class="btn sm" data-model-remove="${m.id}">${t('Remove')}</button>` : m.downloading != null ? `<button class="btn sm" data-model-cancel="${m.id}">${t('Cancel')}</button>` : `<button class="btn sm primary" data-model-install="${m.id}">${icon('download', 'sm')} ${t('Download')}</button>`}</div>`).join('')}</div></section>`;
  },
  // Which model each feature uses. The adviser (src/asr/choice.js) works it out from the computer, the installed models and the
  // language; the server sends the result in the state. One row per feature, written out in full so the settings search finds each.
  async models() {
    const s = S.settings, adv = S.state?.speechAdvice, f = adv?.features || {};
    const text = (await api('GET', '/api/advice').catch(() => null))?.llm;   // the text models: asked of the server, so it may take a moment
    const builtin = await api('GET', '/api/textai').catch(() => null);   // the built-in text AI (ADR 0010)
    const installed = S.models.filter((m) => m.installed && m.role !== 'draft');
    const name = (id) => installed.find((m) => m.id === id)?.name || id || t('None installed');
    const options = (current) => `<option value="auto" ${!current || current === 'auto' ? 'selected' : ''}>${t('Automatic')}</option>${installed.map((m) => `<option value="${m.id}" ${current === m.id ? 'selected' : ''}>${esc(m.name)} · ${m.sizeMB} MB</option>`).join('')}`;
    // why, in a sentence: the adviser sends a code and the numbers
    const why = (r = {}) => ({
      'chosen': t('You chose this one.'),
      'best-for-computer': t('The best for this computer ({gb} GB of memory, {cores} cores).', { gb: r.memGB, cores: r.cores }),
      'follows-meetings': t('Imported audio uses the same model as meetings.'),
      'same-as-meetings': t('The same model as meetings ({mb} MB): one copy in memory, and it is accurate in every language.', { mb: r.sizeMB }),
      'same-as-meetings-measured': t('The same model as meetings: {rssMB} MB in memory, loads in {s} s, reads {x}× faster than speech.', { rssMB: r.rssMB, s: (r.loadMs / 1000).toFixed(1), x: Math.round(1 / (r.rtf || 1)) }),
      'multilingual-needed': t('A lighter model exists ({mb} MB) but it only knows English. This one is accurate in every language, so it stays.', { mb: r.light }),
      'not-only-english': t('Your dictations are not all in English ({pct}% of the words are another language), so the English-only model is not used.', { pct: r.other }),
      'english-light': t('Your language is English: this model is {mb} MB instead of {big} MB, with the same accuracy in English.', { mb: r.sizeMB, big: r.meetingsMB }),
    }[r.code] || '');
    const pick = (id) => `<b>${esc(name(id))}</b>`;
    const suggestion = (x, key) => (adv?.mode === 'suggest' && x?.differs ? `<button class="btn sm" data-act="mc-apply" data-key="${key}" data-model="${esc(x.auto)}">${t('Apply')}: ${esc(name(x.auto))}</button>` : '');
    const tkeep = s.textAi?.keepReady || 'recent';
    const gb = (mb) => (mb / 1024).toFixed(mb >= 10240 ? 0 : 1);
    const builtinPanel = builtin?.supported ? `<section class="panel"><div class="panel-head"><h3>${t('Built-in text AI')} ${tip(t('A small language model that runs on this computer, so summaries and notes work without Ollama or an API key. Nothing leaves this computer. It is downloaded once, started when it is first needed and stopped when it has been idle for a while.'))}</h3></div>
      <div class="stack">${builtin.models.map((m) => `<div class="card row"><div class="grow"><div class="row wrap" style="gap:6px"><b>${esc(m.name)}</b><span class="badge">${gb(m.sizeMB)} GB</span><span class="badge">${t('{gb} GB of memory', { gb: gb(m.ramMB) })}</span><span class="badge">${esc(m.license)}</span>${m.recommended ? `<span class="badge ok">${t('recommended')}</span>` : ''}${m.installed ? `<span class="badge ok">${t('installed')}</span>` : ''}${m.measured ? `<span class="badge">${t('{n} tokens/s', { n: m.measured.genTps })}</span>` : ''}</div>
        <div class="small muted">${esc(t(m.note))}</div>${!m.installed && m.runtimeMB ? `<div class="small muted">${t('Also downloads the program that runs it ({mb} MB).', { mb: m.runtimeMB })}</div>` : ''}
        ${m.downloading != null ? `<div class="progress mt-s"><i data-model-progress="${m.id}" style="width:${Math.round(m.downloading * 100)}%"></i></div>` : ''}</div>
        ${m.installed ? `<button class="btn sm" data-text-remove="${m.id}">${t('Remove')}</button>` : m.downloading != null ? `<button class="btn sm" data-text-cancel="${m.id}">${t('Cancel')}</button>` : `<button class="btn sm primary" data-text-install="${m.id}">${t('Download')}</button>`}</div>`).join('')}</div>
      ${rowTip(t('Keep the built-in AI ready'), `<p>${t('Always: started with the app and never stopped. Fastest, uses the memory all the time.')}</p><p>${t('When used recently: started at the first request, stopped after 10 minutes without one.')}</p><p>${t('Only when needed: stopped about 30 seconds after each request.')}</p><p>${t('It is never started when the computer does not have the memory for it and the speech engine.')}</p>`, `<select id="mc-text-keep"><option value="always" ${tkeep === 'always' ? 'selected' : ''}>${t('Always')}</option><option value="recent" ${tkeep === 'recent' ? 'selected' : ''}>${t('When used recently')}</option><option value="never" ${tkeep === 'never' ? 'selected' : ''}>${t('Only when needed')}</option></select>`)}
      <div class="small muted mt-s">${builtin.runtime.running ? t('Running now.') : t('Not running.')} ${builtin.runtime.error ? esc(builtin.runtime.error) : ''}</div>
      <div class="row mt-s"><button class="btn" data-act="mc-measure-text" ${builtin.models.some((m) => m.installed) ? '' : 'disabled'}>${icon('refresh', 'sm')} ${t('Measure the built-in AI')}</button><span class="small muted" id="mc-text-status"></span></div></section>` : '';
    const keep = s.dictation.keepReady || 'recent';
    // the small quick text tasks (titles, term cards, rules, ordering excerpts): the adviser's sentence, from a code and numbers
    const q = text?.quick;
    const textWhy = (r = {}) => ({
      'chosen': t('You chose this one.'),
      'same-as-main': t('You chose to use the main model for everything.'),
      'smaller': t('{quick} ({quickMB} MB) is much smaller than {main} ({mainMB} MB), so titles, term cards, rules and the ordering of excerpts come back sooner and hold less memory. Everything else stays on {main}.', { quick: r.quick, quickMB: r.quickMB, main: r.main, mainMB: r.mainMB }),
      'provider-quick': t('{quick} is this company\'s small, fast model: titles, term cards, rules and the ordering of excerpts use it, and everything else stays on {main}.', { quick: r.quick, main: r.main }),
      'one-model': t('No installed model is small enough to help (at most half the size of {main}) and safe to use, so {main} does everything.', { main: r.main }),
      'manual-only': r.ollama ? t('The AI server is not on this computer, so the model for quick tasks is yours to choose.') : t('This server does not say how big its models are, so the model for quick tasks is yours to choose.'),
      'cannot-list': t('The AI server did not answer, so there is nothing to compare yet.'),
      'no-main-model': t('Choose a main model in the AI settings first: the quick one is picked relative to it.'),
      'main-unknown': t('The server does not list {main}, so there is nothing to compare yet.', { main: r.main }),
    }[r.code] || '');
    const quickOptions = () => `<option value="auto" ${s.llm.quickModel === 'auto' ? 'selected' : ''}>${t('Automatic')}</option><option value="" ${s.llm.quickModel === '' ? 'selected' : ''}>${t('The main model for everything')}</option>${s.llm.provider !== 'builtin' ? (builtin?.models || []).filter((m) => m.installed).map((m) => `<option value="builtin:${esc(m.id)}" ${s.llm.quickModel === `builtin:${m.id}` ? 'selected' : ''}>${esc(m.name)} · ${t('built-in, on this computer')}</option>`).join('') : ''}${(text?.models || []).filter((m) => m.name !== s.llm.model).map((m) => `<option value="${esc(m.name)}" ${s.llm.quickModel === m.name ? 'selected' : ''}>${esc(m.name)}${m.sizeMB ? ` · ${m.sizeMB} MB` : ''}</option>`).join('')}`;
    const textPanel = q ? `<section class="panel"><div class="panel-head"><h3>${t('Text AI')} ${tip(t('Most of what the AI does here uses the model you chose in the AI settings. Four small jobs do not need it: the meeting title, term cards, turning a sentence into a rule and ordering excerpts. They can run on a smaller model that answers sooner and holds less memory. It is only chosen when it is safe, and never while the live assistant is working.'))}</h3></div>
      ${rowTip(t('Quick tasks'), `<p>${textWhy(q.reason)}</p>${(text.candidates || []).filter((c) => c.verdict === 'no').slice(0, 4).map((c) => `<p><b>${esc(c.name)}</b>: ${{ 'embedding-model': t('makes search vectors, not text.'), 'thinking-cutoff': t('has been cut off while thinking.'), 'not-much-smaller': t('{mb} MB: not much smaller than the main model.', { mb: c.sizeMB }), 'size-unknown': t('its size is not known.') }[c.why.code] || ''}</p>`).join('')}`, `<select id="mc-quick">${quickOptions()}</select>`)}
      <div class="row between mt-s mc-now"><span class="small muted">${t('Using')}: <b>${esc(q.pick || s.llm.model || t('The main model for everything'))}</b></span>${text.mode === 'suggest' && q.differs ? `<button class="btn sm" data-act="mc-apply-quick" data-model="${esc(q.auto)}">${t('Apply')}: ${esc(q.auto)}</button>` : ''}</div></section>` : '';
    return `<section class="panel"><div class="panel-head"><h3>${t('Models & performance')} ${tip(t('Each feature can use a different model, so a light job does not carry a heavy one. Automatic picks for you from this computer, the models you have installed and your language, and says why. You can choose any feature by hand.'))}</h3></div>
      ${rowTip(t('When models are chosen'), `<p>${t('Automatic: every feature set to Automatic uses what the computer advises.')}</p><p>${t('Only suggest: nothing changes by itself; the advice shows next to each feature with a button to apply it.')}</p>`, `<select id="mc-choice"><option value="auto" ${s.modelChoice !== 'suggest' ? 'selected' : ''}>${t('Automatic')}</option><option value="suggest" ${s.modelChoice === 'suggest' ? 'selected' : ''}>${t('Only suggest')}</option></select>`)}
      <div class="small muted mt-s">${adv ? t('This computer: {gb} GB of memory, {cores} cores.', { gb: adv.machine.memGB, cores: adv.machine.cores }) : ''}</div></section>
      <section class="panel"><div class="panel-head"><h3>${t('Speech recognition')}</h3></div>
      ${rowTip(t('Meetings and imported audio'), `<p>${why(f.meetings?.reason)}</p>`, `<select id="mc-meetings">${options(s.asrModel)}</select>`)}
      <div class="small muted mt-s mc-now">${t('Using')}: ${pick(f.meetings?.pick)}</div>
      ${rowTip(t('Dictation'), `<p>${why(f.dictation?.reason)}</p>${(f.dictation?.alternatives || []).map((a) => `<p><b>${esc(name(a.id))}</b>: ${a.why.code === 'english-only' ? t('{mb} MB, English only.', { mb: a.why.sizeMB }) : a.why.code === 'whisper-less-exact' ? t('{mb} MB, less accurate and cannot be given your own words.', { mb: a.why.sizeMB }) : ''}</p>`).join('')}`, `<select id="mc-dictation">${options(s.dictation.model)}</select>`)}
      <div class="row between mt-s mc-now"><span class="small muted">${t('Using')}: ${pick(f.dictation?.pick)}</span>${suggestion(f.dictation, 'dictation')}</div>
      ${rowTip(t('Keep the dictation engine ready'), `<p>${t('Always: loaded when the app starts and never unloaded. Fastest, uses about 780 MB all the time.')}</p><p>${t('When used recently: loaded at the first dictation, unloaded after 10 minutes without one. The first dictation after a pause shows its words about 1.8 s later; nothing you say is lost.')}</p><p>${t('Only while dictating: unloaded half a minute after each dictation. Uses the least memory.')}</p>`, `<select id="mc-keep"><option value="recent" ${keep === 'recent' ? 'selected' : ''}>${t('When used recently')}</option><option value="always" ${keep === 'always' ? 'selected' : ''}>${t('Always')}</option><option value="never" ${keep === 'never' ? 'selected' : ''}>${t('Only while dictating')}</option></select>`)}
      <p class="small muted mt-s"><a href="#/settings/audio">${t('Download or remove speech models')}</a></p></section>
      ${textPanel}
      ${builtinPanel}
      <section class="panel"><div class="panel-head"><h3>${t('Measure on this computer')} ${tip(t('Loads each installed speech model once, one after the other, and times it on a short clip: how long it takes to load, how much faster than speech it reads, and how much memory it holds. It only runs when you press the button, never while you record or dictate, and it stops if you start. The advice above then quotes these numbers.'))}</h3></div>
        <div class="list">${installed.map((m) => `<div class="li"><div class="grow"><div class="main-t">${esc(m.name)}</div><div class="small muted">${m.measured ? `${t('Loads in {s} s', { s: (m.measured.loadMs / 1000).toFixed(1) })} · ${t('{x}× faster than speech', { x: Math.max(1, Math.round(1 / (m.measured.rtf || 1))) })} · ${m.measured.rssMB} MB` : t('Not measured yet')}</div></div>${m.measured ? `<span class="badge">${new Date(m.measured.at).toLocaleDateString()}</span>` : ''}</div>`).join('') || `<div class="li"><span class="small muted">${t('None installed')}</span></div>`}</div>
        <div class="row mt-s"><button class="btn" data-act="mc-measure" ${installed.length ? '' : 'disabled'}>${icon('refresh', 'sm')} ${t('Measure on this computer')}</button><span class="small muted" id="mc-measure-status"></span></div></section>`;
  },
  async ai() {
    const l = S.settings.llm;
    const ws = S.settings.webSearch;
    const wsAvail = await api('GET', '/api/web-search').catch(() => null);   // can the AI server search the web? who answers today?
    llmProviders = (await api('GET', '/api/llm/providers').catch(() => ({ providers: [] }))).providers;
    const cur = llmProviders.find((p) => p.id === l.provider) || llmProviders[0] || { id: 'ollama', group: 'local', kind: 'http' };
    const optgroup = (label, group) => `<optgroup label="${esc(label)}">${llmProviders.filter((p) => p.group === group).map((p) => `<option value="${esc(p.id)}" ${p.id === cur.id ? 'selected' : ''}>${esc(p.id === 'ollama' ? `Ollama (${t('local')})` : p.id === 'openai' ? t('OpenAI-compatible server') : p.id === 'builtin' ? t('Built-in (on this computer)') : p.name)}${p.kind === 'cli' && !p.installed ? ` — ${t('not installed')}` : ''}</option>`).join('')}</optgroup>`;
    return `<section class="panel"><div class="panel-head"><h3>${t('AI model')} ${tip(t('Run it on this computer (Ollama), use a company\'s API with your key, or use your own Claude, ChatGPT or Gemini subscription through its command-line program. Only text is sent, never audio, and with a cloud AI nothing is sent by itself after a meeting unless you allow it below.'))}</h3></div>
      <div class="stack">${field('llm-provider', t('Provider'), `<select id="llm-provider">${optgroup(t('Built-in'), 'builtin')}${optgroup(t('On this computer'), 'local')}${optgroup(t('With an API key'), 'key')}${optgroup(t('With my subscription'), 'subscription')}</select>`)}
      <div id="llm-row-url">${field('llm-url', t('Server URL'), `<input type="url" id="llm-url" value="${esc(l.baseUrl)}">`)}</div>
      <div id="llm-row-key">${field('llm-key', t('API key'), `<input type="password" id="llm-key" value="${esc(l.apiKey)}" autocomplete="off">`)}<div class="xsmall muted" id="llm-key-link"></div></div>
      ${field('llm-model', t('Model'), `<div class="row"><input id="llm-model" list="llm-models" value="${esc(l.model)}"><datalist id="llm-models"></datalist><button class="btn" data-act="llm-list">${icon('refresh', 'sm')}</button></div>`)}
      <div class="banner small" id="llm-note" hidden>${icon('alert')}<div class="grow" id="llm-note-text"></div></div>
      <div class="row"><button class="btn primary" data-act="llm-save">${t('Save')}</button><button class="btn" data-act="llm-test">${t('Test connection')}</button><span id="llm-result" class="small"></span></div></div></section>
      <section class="panel"><div class="panel-head"><h3>${t('After a meeting, by itself')}</h3></div>
        ${l.baseUrl && !isThisComputer(l.baseUrl) && !S.settings.autoRemote ? `<div class="banner small">${icon('alert')}<div class="grow">${t('Your AI server is not on this computer, so nothing is sent to it by itself after a meeting. Enhance a meeting yourself, or allow it below.')}</div></div>` : ''}
        ${togTip('set-projectStatus', S.settings.projectStatus, t('Write a status on project pages with the AI'), t('A project page can show a short status paragraph that restates only the facts on the page, citing them. What may not leave this computer is never given to a server elsewhere.'))}
        ${togTip('set-dayNarration', S.settings.dayNarration, t('Phrase “Your day” with the AI'), t('Today shows the facts of your day, each opening its source. On: the AI also writes a few lines from those facts, citing them. What may not leave this computer is never given to a server elsewhere.'))}
        ${togTip('set-assertions', S.settings.autoAssertions, t('Look for decisions and commitments'), t('After each meeting the AI reads the whole transcript and suggests the decisions and promises in it, each with its quote. Nothing is accepted by itself.'))}
        ${togTip('set-asks', S.settings.autoAsks, t('Suggest tasks from what people ask me'), t('After Slack direct messages and mentions, and GitHub comments on what waits for you, are read, the AI suggests the tasks in them, each with the exact words it rests on, in the Inbox. Nothing becomes a task until you accept it. Direct messages are only read by an AI server on this computer unless you allowed more for that source.'))}
        ${togTip('set-autoremote', S.settings.autoRemote, t('Also send to an AI server that is not on this computer'), t('Off: what runs by itself after a meeting (enhanced notes, topics and action items, decisions and commitments) only uses an AI server on this computer. On: the whole transcript of every meeting is sent to your server by itself. What you start yourself is always sent.'))}</section>
      <section class="panel"><div class="panel-head"><h3>${t('Morning digest')} ${tip(t('At the time you set, a notification says how many meetings and things are waiting (numbers only). Copying it to your daily note or to Slack writes outside Undertalk, so each is off until you turn it on, and each time you are shown exactly what would be written or sent and must approve it in the Inbox.'))}</h3></div>
        ${togTip('dg-enabled', S.settings.digest.enabled, t('Tell me about my day at a set time'), t('A notification with counts only. Click it to open Your day. If the computer was asleep at that time, it comes once when it wakes.'))}
        ${field('dg-time', t('Time'), `<input type="time" id="dg-time" value="${esc(S.settings.digest.time)}">`)}
        ${togTip('dg-weekdays', S.settings.digest.weekdaysOnly, t('Weekdays only'), '')}
        ${togTip('dg-wrap', S.settings.digest.wrap, t('Tell me when it is time to wrap up the day'), t('An evening notification with counts only. Click it to see what got done, what you promised and what is still open.'))}
        ${field('dg-wraptime', t('Wrap-up time'), `<input type="time" id="dg-wraptime" value="${esc(S.settings.digest.wrapTime)}">`)}
        ${togTip('dg-obsidian', S.settings.digest.obsidian, t('Offer to copy it into my Obsidian daily note'), t('Proposes the digest for your approval. Only a block between <!-- undertalk:day --> markers is written; the rest of the note is never changed. Needs the Obsidian vault in Integrations.'))}
        ${field('dg-note', t('Daily note path in the vault'), `<input id="dg-note" value="${esc(S.settings.digest.dailyNote)}" placeholder="Daily/YYYY-MM-DD" autocomplete="off" spellcheck="false">`)}
        ${togTip('dg-slack', S.settings.digest.slack, t('Offer to send it to me on Slack'), t('Proposes a message to you for your approval, through your own Slack app. Only counts and lines from sources you allow to be shared are included.'))}
        ${field('dg-slackuser', t('My Slack member id'), `<input id="dg-slackuser" value="${esc(S.settings.digest.slackUser)}" placeholder="U012ABCDE" autocomplete="off" spellcheck="false">`)}</section>
      <section class="panel"><div class="panel-head"><h3>${t('Search by meaning')} ${tip(t('Name an embedding model and search finds notes by what they mean, not only by the words in them. For Ollama: pull one (for example embeddinggemma or qwen3-embedding) and type its name. Leave it empty to search by words only. Your notes are sent to this server to be turned into numbers, so private folders are only used when the server is on this computer.'))}</h3><span class="badge" id="ix-state"></span></div>
        ${field('llm-embed', t('Embedding model'), `<input id="llm-embed" value="${esc(S.settings.embeddingModel || '')}" placeholder="embeddinggemma" autocomplete="off" spellcheck="false">`)}
        ${togTip('set-rerank', S.settings.rerank, t('Let the AI order the excerpts'), t('For each question, the AI server rates which excerpts answer it best before they are used. One extra request per question; it only changes the order.'))}
        <div class="small muted" id="ix-detail"></div></section>
      <section class="panel"><div class="panel-head"><h3>${t('Internet research')} ${tip(t('Before a meeting, its brief can look the meeting and the people coming up on the public web (“Search the web”). Nothing is ever searched by itself: the brief first shows the searches it would send (the meeting’s name, its place and year, each person’s name and company), you can change them, and only when you press Search do they go to the provider chosen here. What is found is shown, never kept. A person’s search also leans towards public social profiles; those words are in the list you see first, and a profile is only called theirs when the page itself agrees (their company, or a profile address that is their name).'))}</h3></div>
        ${rowTip(t('Provider'), t('DuckDuckGo needs no key but often refuses automated questions. SearXNG is a search engine you run yourself (for example with Docker): no key, and it asks several engines for you. Wikipedia needs no key and never refuses, but only knows well-known people, companies and events. Brave Search uses your own key (brave.com/search/api). Your AI server answers only if it can search the web (OpenRouter, xAI or the OpenAI API).'), `<select id="ws-provider">
          <option value="duckduckgo" ${ws.provider === 'duckduckgo' ? 'selected' : ''}>${t('DuckDuckGo (no key needed)')}</option>
          <option value="searxng" ${ws.provider === 'searxng' ? 'selected' : ''}>${t('SearXNG (no key needed)')}</option>
          <option value="wikipedia" ${ws.provider === 'wikipedia' ? 'selected' : ''}>${t('Wikipedia (no key needed)')}</option>
          <option value="brave" ${ws.provider === 'brave' ? 'selected' : ''}>Brave Search</option>
          <option value="llm" ${ws.provider === 'llm' ? 'selected' : ''} ${wsAvail && !wsAvail.llmSearch ? 'disabled' : ''}>${t('My AI server')}</option>
        </select>`)}
        ${ws.provider === 'brave' ? field('ws-key', t('Brave Search API key'), `<input type="password" id="ws-key" value="${esc(ws.braveApiKey)}" autocomplete="off">`) : ''}
        ${ws.provider === 'searxng' ? `${field('ws-searx', t('SearXNG address'), `<input type="url" id="ws-searx" value="${esc(ws.searxngUrl || '')}" placeholder="http://localhost:8080" autocomplete="off" spellcheck="false">`)}<div class="xsmall muted">${t('Its JSON answers must be on: add json under search → formats in its settings.yml.')}</div>` : ''}
        ${ws.provider !== 'wikipedia' ? togTip('ws-wiki', ws.wikipediaFallback !== false, t('When it does not answer, ask Wikipedia'), t('If the service above refuses or cannot be reached, the same question (the meeting’s title or a person’s name) goes to Wikipedia instead, so the brief still shows something. The brief says when this happened.')) : ''}
        ${ws.provider === 'llm' && wsAvail && !wsAvail.ok ? `<div class="xsmall muted">${esc(wsAvail.reason || '')}</div>` : ''}</section>`;
  },
  // Translation (src/llm/translate.js): off until switched on. The languages chosen are the ones a meeting offers, in this order; the
  // first is the one live translation uses. Everything goes through the AI server set up above.
  async translation() {
    S.languages ||= await api('GET', '/api/languages');
    const tr = S.settings.translation, langs = S.languages, by = new Map(langs.map((l) => [l.code, l]));
    const local = isThisComputer(S.settings.llm?.baseUrl);
    const option = (l, sel) => `<option value="${l.code}" ${l.code === sel ? 'selected' : ''}>${esc(l.name)}${l.native !== l.name ? ` · ${esc(l.native)}` : ''}</option>`;
    const chosen = tr.targets.map((c, i) => `<span class="chip">${esc(by.get(c)?.name || c)}${i === 0 ? ` <span class="xsmall muted">${t('live')}</span>` : `<button class="btn xs ghost icon" data-tr-first="${esc(c)}" title="${esc(t('Use this one for live translation'))}" aria-label="${esc(t('Use this one for live translation'))}">${icon('chevleft', 'sm')}</button>`}<button class="btn xs ghost icon" data-tr-del="${esc(c)}" title="${esc(t('Remove'))}" aria-label="${esc(t('Remove'))}">${icon('x', 'sm')}</button></span>`).join('');
    return `<section class="panel"><div class="panel-head"><h3>${t('Translation')} ${tip(t('Translate your meetings into other languages with the AI server set up under AI. Off by default: nothing is translated until you turn it on and choose a language.'))}</h3></div>
      ${S.settings.llm?.baseUrl && !local && tr.enabled ? `<div class="banner small">${icon('alert')}<div class="grow">${t('Your AI server is not on this computer: what you translate is sent to it.')}</div></div>` : ''}
      ${togTip('tr-enabled', tr.enabled, t('Translate meetings'), t('Adds a language menu to each meeting and to exports.'))}
      ${tr.enabled ? `${rowTip(t('Languages'), t('The languages a meeting offers. The first one is used for live translation.'), `<div><div class="chips">${chosen || `<span class="xsmall muted">${t('None yet')}</span>`}</div>
        <select id="tr-add" aria-label="${esc(t('Add a language'))}" style="margin-top:6px"><option value="">${t('Add a language…')}</option>${langs.filter((l) => !tr.targets.includes(l.code)).map((l) => option(l, '')).join('')}</select></div>`)}
        ${togTip('tr-live', tr.live, t('Translate while recording'), t('Each line is translated as it is heard, under the original. It keeps the AI busy during the call; if the AI cannot keep up, the rest is translated when you stop.'))}
        ${rowTip(t('Show in meetings'), t('What a meeting with a translation shows first. You can change it in each meeting.'), `<select id="tr-view"><option value="original" ${tr.view === 'original' ? 'selected' : ''}>${t('The original')}</option><option value="translation" ${tr.view === 'translation' ? 'selected' : ''}>${t('The translation')}</option><option value="both" ${tr.view === 'both' ? 'selected' : ''}>${t('Both')}</option></select>`)}
        ${rowTip(t('Write notes in'), t('The language of the notes the AI writes after a meeting.'), `<select id="tr-notes"><option value="">${t('The language of the meeting')}</option>${langs.map((l) => option(l, tr.notesLanguage)).join('')}</select>`)}` : ''}
    </section>`;
  },
  // The live meeting assistant (src/assistant): off by default; only with an AI server on this computer unless allowed.
  async assistant() {
    const a = S.settings.assistant;
    S.languages ||= await api('GET', '/api/languages');
    const local = isThisComputer(S.settings.llm?.baseUrl);
    const sel = (id, value, opts) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const tp = S.settings.teleprompter;
    const withValue = (list, v) => (list.includes(v) ? list : [...list, v].sort((x, y) => x - y)); // a value set with the mouse wheel over the teleprompter
    const keys = [['answer', t('Answer now')], ['regenerate', t('Another angle')], ['ask', t('Ask about the call')], ['toggle', t('Assistant on / off')], ['screenshot', t('Question on screen')],
      ['prompter', t('Teleprompter: show / hide')], ['prompterPause', t('Teleprompter: pause / resume')], ['prompterBack', t('Teleprompter: one sentence back')], ['prompterNext', t('Teleprompter: one sentence on')]];
    return `<section class="panel"><div class="panel-head"><h3>${t('Assistant')} ${tip(t('While a meeting is recorded, the assistant notices questions from the other people on the call and prepares a short suggestion from your briefings (project notes, an agenda, client or company notes) and what was said. It also keeps a live summary and explains technical terms. It is visible to you only on your screen, like any window: it does not hide from screen sharing.'))}</h3><a class="link" href="#/briefings">${icon('doc', 'sm')} ${t('Briefings')}</a></div>
      ${!S.settings.llm?.baseUrl ? `<div class="banner warn small">${icon('alert')}<div class="grow">${t('Set up an AI server under AI first.')}</div></div>` : ''}
      ${S.settings.llm?.baseUrl && !local ? `<div class="banner small">${icon('alert')}<div class="grow">${t('Your AI server is not on this computer. The assistant only runs with it if you allow it below: what is said on the call is then sent to that server.')}</div></div>` : ''}
      ${tog('as-enabled', a.enabled, t('Assistant in every recorded meeting'), t('Visible in a screen share, like any window.'), t('You can also switch it on or off for one meeting from the meeting page.'))}
      ${tp.enabled
        ? rowTip(t('Style'), t('The teleprompter is on, so suggestions are written as a spoken reply to read aloud. Your choice comes back when you switch it off.'), `<select id="as-mode" disabled><option>${esc(t('Spoken reply (teleprompter)'))}</option></select>`)
        : rowTip(t('Style'), t('Bullet points: short points to glance at. Spoken reply: a first-person reply you can say aloud, for example when presenting or answering a client.'), sel('as-mode', a.mode, [['bullets', t('Bullet points')], ['spoken', t('Spoken reply')]]))}
      ${rowTip(t('When'), t('Automatic: a question from the other side prepares help by itself. Manual: only when you press the shortcut or the button.'), sel('as-trigger', a.trigger, [['auto', t('Automatic')], ['manual', t('Manual')]]))}
      ${rowTip(t('Wait before showing'), t('How long the other side must be quiet before a suggestion appears (a question with a question mark is shown sooner).'), sel('as-reveal', a.revealMs, [[800, '0.8 s'], [1500, '1.5 s'], [2500, '2.5 s'], [4000, '4 s']]))}
      ${row(t('Length'), '', sel('as-words', a.words, [[50, t('Very short')], [90, t('Short')], [150, t('Medium')], [250, t('Long')]]))}
      ${row(t('Language'), '', `<select id="as-lang"><option value="">${t('The language of the question')}</option>${S.languages.map((l) => `<option value="${l.code}" ${l.code === a.language ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>`)}
      ${rowTip(t('Live summary'), t('Decisions, action items and open questions, refreshed while the meeting goes on.'), sel('as-summary', a.liveSummaryMin, [[0, t('Only when I ask')], [1, t('Every minute')], [3, t('Every 3 minutes')], [5, t('Every 5 minutes')], [10, t('Every 10 minutes')]]))}
      ${togTip('as-terms', a.termCards, t('Explain technical terms'), t('A one-line explanation of acronyms and technical names the others use, saved to your glossary.'))}
      ${togTip('as-remote', a.allowRemote, t('Allow an AI server that is not on this computer'), t('Off: the assistant only runs with a local AI server. On: what is said on the call is sent to your configured server.'))}
      <div class="divider"></div><div class="xsmall muted strong" style="margin-bottom:6px">${t('Teleprompter')}</div>
      ${tog('tp-enabled', tp.enabled, t('Teleprompter'), t('Visible in a screen share, like any window.'), t('The suggestion in large text, in its own window at the top of the screen, just under the camera, so you can read it while looking at the call. It opens while a meeting is recorded with the assistant on. Like any window, it shows in a screen share.'))}
      ${tp.enabled ? `
      ${rowTip(t('Scrolling'), t('By your voice: the text follows what you read aloud into your microphone. Steady speed: it scrolls at the pace you set.'), sel('tp-scroll', tp.scroll, [['voice', t('By your voice')], ['speed', t('Steady speed')]]))}
      ${tp.scroll === 'speed' ? rowTip(t('Speed'), t('Words per minute. Most people read aloud at 130 to 160.'), sel('tp-wpm', tp.wpm, [80, 100, 120, 140, 160, 180, 200, 220].map((n) => [n, t('{n} words/min', { n })]))) : ''}
      ${rowTip(t('Text size'), t('Also Ctrl + mouse wheel over the teleprompter.'), sel('tp-size', tp.fontSize, withValue([24, 28, 34, 42, 52, 64], tp.fontSize).map((n) => [n, `${n} px`])))}
      ${rowTip(t('Background'), t('Also Shift + mouse wheel over the teleprompter. The text stays fully visible.'), sel('tp-opacity', tp.opacity, withValue([0.4, 0.6, 0.85, 1], tp.opacity).map((n) => [n, `${Math.round(n * 100)}%`])))}
      ${togTip('tp-mirror', tp.mirror, t('Mirror the text'), t('For a teleprompter glass that reflects the screen.'))}` : ''}
      <div class="divider"></div><div class="xsmall muted strong" style="margin-bottom:6px">${t('Global shortcuts')} <span class="muted">(${t('leave empty to switch one off')})</span></div>
      ${keys.map(([k, l]) => row(l, '', `<input id="as-key-${k}" value="${esc(a.hotkeys[k] || '')}" placeholder="CommandOrControl+Alt+…">`)).join('')}
      <div class="row mt-s"><button class="btn primary" data-act="as-save-keys">${t('Save shortcuts')}</button><span id="as-keys-result" class="small"></span></div>
    </section>`;
  },
  async templates() {
    S.templates = await api('GET', '/api/templates');
    return `<section class="panel"><div class="panel-head"><h3>${t('Templates')}</h3><button class="btn sm primary" data-act="tpl-add">${icon('plus', 'sm')} ${t('New template')}</button></div>
      <div class="stack">${S.templates.map((x) => `<div class="card"><div class="row between"><b>${esc(x.name)}</b>${x.builtin ? `<span class="badge">${t('built-in')}</span>` : `<div class="row" style="gap:4px"><button class="btn xs" data-tpl-edit="${x.id}">${t('Edit')}</button><button class="btn xs danger-outline" data-tpl-del="${x.id}">${t('Delete')}</button></div>`}</div><div class="small muted clamp2" style="margin-top:6px" title="${esc(x.prompt)}">${esc(x.prompt)}</div></div>`).join('')}</div></section>`;
  },
  async dictation() {
    const d = S.settings.dictation;
    const fixes = await api('GET', '/api/dictation/fixes').catch(() => []);
    const holdKey = S.state?.dictation?.holdKey;
    const mode = d.mode === 'hold' && holdKey ? 'hold' : d.mode === 'hold' ? 'hold-unsupported' : 'toggle';
    return `<section class="panel"><div class="panel-head"><h3>${t('Dictation')} ${tip(t('Hold the shortcut anywhere and speak: the text is typed where your cursor is when you let go. Tap it twice to keep listening without holding, and press once more to stop.'))}</h3><a class="btn xs" href="#/dictations">${icon('waves', 'sm')} ${t('Everything you dictated')}</a></div>
      ${tog('dict-on', d.enabled, t('Enable dictation'), '')}
      ${row(t('Global shortcut'), 'e.g. CommandOrControl+Shift+Space', `<input id="dict-key" value="${esc(d.hotkey)}">`)}
      ${row(t('How the shortcut works'), '', `<select id="dict-mode"><option value="hold" ${d.mode === 'hold' ? 'selected' : ''}>${t('Hold to talk, double-tap to keep listening')}</option><option value="toggle" ${d.mode === 'toggle' ? 'selected' : ''}>${t('Press to start, press again to stop')}</option></select>`)}
      ${mode === 'hold-unsupported' ? `<div class="banner warn small">${t('Holding the key needs the Linux X11 helper. On this computer the shortcut works as: press to start, press again to stop.')}</div>` : ''}
      ${tog('dict-paste', d.autoPaste, t('Paste into the focused app'), t('Otherwise the text is copied.'))}
      ${rowTip(t('Type the words'), `<p>${t('At each pause: every phrase is typed as soon as you pause, read with all of its context. The most accurate.')}</p><p>${t('As I speak: words are typed while you are still talking. Fastest to appear, but a word already typed is not corrected.')}</p><p>${t('When I stop: everything is typed at once when you let go.')}</p><p>${t('In every case the indicator shows what is being heard while you talk.')}</p>`, `<select id="dict-typing">${[['phrases', 'At each pause'], ['words', 'As I speak'], ['end', 'When I stop']].map(([v, l]) => `<option value="${v}" ${(d.typing || 'phrases') === v ? 'selected' : ''}>${t(l)}</option>`).join('')}</select>`)}
      ${togTip('dict-history', d.history !== false, t('Keep what I dictate'), t('Saved on this computer in Dictations, where you can search and fix it.'))}
      ${row(t('Shortcut for ideas by voice'), t('Empty: off. Hold it and speak: what you say is saved to Ideas instead of typed.'), `<input id="dict-idea-key" value="${esc(d.ideaHotkey || '')}" placeholder="CommandOrControl+Shift+I">`)}
      ${togTip('dict-idea-app', d.ideaSaveApp === true, t('Remember the window an idea was said in'), t('Saves the title of the window you were in with the idea. Off: the window is not even looked at.'))}
      <div class="row mt-s"><button class="btn primary" data-act="dict-save">${t('Save')}</button><button class="btn" data-act="dict-try">${icon('mic', 'sm')} ${t('Try it')}</button><span id="dict-result" class="small"></span></div>
      ${S.state?.capabilities?.paste === false ? `<div class="banner warn small mt-s">${(S.state.capabilities.notes || []).map(esc).join('<br>') || t('Auto-paste is not available here; text is copied instead.')}</div>` : ''}</section>
    <section class="panel"><div class="panel-head"><h3>${t('How you speak')} ${tip(t('Words and names you use, so the speech model listens for them. Your glossary, your name and your saved voices are used too.'))}</h3></div>
      <div class="field"><label for="dict-words">${t('My words and names')}</label><textarea id="dict-words" rows="4" placeholder="${t('One per line: WhisperBrain, Kubernetes, Ana Silva…')}">${esc((d.words || []).join('\n'))}</textarea></div>
      <div class="row mt-s"><button class="btn primary" data-act="dict-words-save">${t('Save words')}</button><span id="dict-words-result" class="small"></span></div></section>
    <section class="panel"><div class="panel-head"><h3>${t('Corrections it learned')} ${tip(t('When you fix a dictation in Dictations, the app remembers what it heard and what you meant, and fixes it next time. A change to a different word is used after you make it twice.'))}</h3><span class="badge">${fixes.length}</span></div>
      ${fixes.length ? `<div class="list">${fixes.map((f) => `<div class="li"><div class="main-t"><span class="muted">${esc(f.from)}</span> → <b>${esc(f.to)}</b>${f.active ? '' : ` <span class="badge" title="${t('Waiting for the same fix a second time')}">${t('waiting')}</span>`}${f.source === 'manual' ? ` <span class="badge">${t('by hand')}</span>` : ''}</div><div class="small faint">${f.hits ? t('used {n} times', { n: f.hits }) : ''}</div><button class="btn ghost icon xs" data-fix-del="${f.id}" aria-label="${t('Delete')}" title="${t('Delete')}">${icon('trash', 'sm')}</button></div>`).join('')}</div>` : `<p class="small muted">${t('Nothing yet.')}</p>`}
      <div class="row mt-s" style="flex-wrap:wrap"><input id="fix-from" placeholder="${t('What it hears')}" style="flex:1;min-width:140px"><span>→</span><input id="fix-to" placeholder="${t('What you mean')}" style="flex:1;min-width:140px"><button class="btn" data-act="fix-add">${icon('plus', 'sm')} ${t('Add')}</button></div></section>`;
  },
  async shortcuts() {
    const mod = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl';
    const list = [[`${mod} K`, t('Search everything')], ['/', t('Search everything')], [`${mod} ⇧ R`, t('Start / stop recording')], [`${mod} I`, t('Import files')], ['G H', t('Go home')], ['G M', t('Go to meetings')], ['G C', t('Go to calendar')], ['G A', t('Go to action items')], ['G T', t('Go to topics')], ['G L', t('Go to glossary')], ['G P', t('Go to people')], ['G S', t('Go to settings')], ['Tab', t('In search: next filter')], [t('Drop files'), t('Import them anywhere in the app')]];
    return `<section class="panel"><div class="panel-head"><h3>${t('Keyboard shortcuts')}</h3></div><div class="list">${list.map(([k, d]) => `<div class="li"><div class="main-t">${esc(d)}</div><kbd>${esc(k)}</kbd></div>`).join('')}</div></section>`;
  },
};

function bind(main, sec, body) {
  const { alive, signal } = S.route;   // a re-render (a download finishing) after the user left must not draw Settings over the next page
  const rerender = () => (alive() ? render(main, { parts: ['settings', sec], alive }) : null);
  const map = {
    'set-lang': (v) => ({ language: v }), 'set-detect': (v) => ({ detectMeetings: v }), 'set-updates': (v) => ({ checkUpdates: v }), 'set-autorec': (v) => ({ autoRecord: v }), 'set-ptx': (v) => ({ platformTranscript: v }), 'set-autostop': (v) => ({ autoStop: v }), 'set-perapp': (v) => ({ perAppCapture: v }), 'set-capture': (v) => ({ captureCalendar: v }), 'set-consent': (v) => ({ consentPreset: v }),
    'set-notify': (v) => ({ notifyUpcoming: v }), 'set-autosum': (v) => ({ autoSummarize: v }), 'set-insights': (v) => ({ autoInsights: v }), 'def-tpl': (v) => ({ defaultTemplate: v }),
    'set-mic': (v) => ({ micEnabled: v }), 'set-sys': (v) => ({ systemAudioEnabled: v }), 'set-echo': (v) => ({ echoDedupe: v }), 'set-speakers': (v) => ({ speakerDetection: v }), 'set-refine': (v) => ({ speakerRefine: v }), 'set-counthint': (v) => ({ speakerCountHint: v }), 'set-diarize': (v) => ({ speakerDiarize: v }), 'set-splitlive': (v) => ({ speakerSplitLive: v }), 'set-pipeline': (v) => ({ speakerPipeline: v ? 'owned' : 'sherpa' }), 'set-float': (v) => ({ floatingRecorder: v }), 'set-names-text': (v) => ({ speakerNamesFromTranscript: v }), 'set-device': (v) => ({ micDevice: v }), 'set-asr': (v) => ({ asrModel: v }), 'set-aec': (v) => ({ echoCancel: v }), 'set-ns': (v) => ({ micNoiseSuppression: v }), 'set-agc': (v) => ({ micAutoGain: v }), 'set-hotwords': (v) => ({ asrHotwords: v }), 'set-livedraft': (v) => ({ liveDraft: v }),
    'mc-choice': (v) => ({ modelChoice: v }), 'mc-meetings': (v) => ({ asrModel: v }), 'mc-dictation': (v) => ({ dictation: { model: v } }), 'mc-keep': (v) => ({ dictation: { keepReady: v } }), 'mc-text-keep': (v) => ({ textAi: { keepReady: v } }), 'mc-quick': (v) => ({ llm: { quickModel: v } }),
    'set-collapsed': (v) => ({ sidebarCollapsed: v }), 'set-start': (v) => ({ startPage: v }), 'set-workspace': (v) => ({ workspace: v }), 'llm-embed': (v) => ({ embeddingModel: String(v).trim() }), 'bk-dir': (v) => ({ backupDir: String(v).trim() }), 'set-rerank': (v) => ({ rerank: v }), 'set-assertions': (v) => ({ autoAssertions: v }), 'set-asks': (v) => ({ autoAsks: v }), 'set-dayNarration': (v) => ({ dayNarration: v }), 'set-projectStatus': (v) => ({ projectStatus: v }), 'set-autoremote': (v) => ({ autoRemote: v }),
    'dg-enabled': (v) => ({ digest: { enabled: v } }), 'dg-time': (v) => ({ digest: { time: v } }), 'dg-wrap': (v) => ({ digest: { wrap: v } }), 'dg-wraptime': (v) => ({ digest: { wrapTime: v } }), 'dg-weekdays': (v) => ({ digest: { weekdaysOnly: v } }), 'dg-obsidian': (v) => ({ digest: { obsidian: v } }), 'dg-note': (v) => ({ digest: { dailyNote: String(v).trim() || 'YYYY-MM-DD' } }), 'dg-slack': (v) => ({ digest: { slack: v } }), 'dg-slackuser': (v) => ({ digest: { slackUser: String(v).trim() } }),
    'tr-enabled': (v) => ({ translation: { enabled: v } }), 'tr-live': (v) => ({ translation: { live: v } }), 'tr-view': (v) => ({ translation: { view: v } }), 'tr-notes': (v) => ({ translation: { notesLanguage: v } }),
    'ws-provider': (v) => ({ webSearch: { provider: v } }), 'ws-key': (v) => ({ webSearch: { braveApiKey: String(v).trim() } }),
    'ws-searx': (v) => ({ webSearch: { searxngUrl: String(v).trim() } }), 'ws-wiki': (v) => ({ webSearch: { wikipediaFallback: v } }),
    'tr-add': (v) => (v ? { translation: { targets: [...S.settings.translation.targets, v] } } : null),
    'as-enabled': (v) => ({ assistant: { enabled: v } }), 'as-mode': (v) => ({ assistant: { mode: v } }), 'as-trigger': (v) => ({ assistant: { trigger: v } }), 'as-reveal': (v) => ({ assistant: { revealMs: Number(v) } }),
    'as-words': (v) => ({ assistant: { words: Number(v) } }), 'as-lang': (v) => ({ assistant: { language: v } }), 'as-summary': (v) => ({ assistant: { liveSummaryMin: Number(v) } }), 'as-terms': (v) => ({ assistant: { termCards: v } }), 'as-remote': (v) => ({ assistant: { allowRemote: v } }),
    'tp-enabled': (v) => ({ teleprompter: { enabled: v } }), 'tp-scroll': (v) => ({ teleprompter: { scroll: v } }), 'tp-wpm': (v) => ({ teleprompter: { wpm: Number(v) } }), 'tp-size': (v) => ({ teleprompter: { fontSize: Number(v) } }),
    'tp-opacity': (v) => ({ teleprompter: { opacity: Number(v) } }), 'tp-mirror': (v) => ({ teleprompter: { mirror: v } }),
  };
  body.addEventListener('change', async (e) => {
    const f = map[e.target.id];
    if (!f) return;
    try {
      const patch = f(e.target.type === 'checkbox' ? e.target.checked : e.target.value);
      if (!patch) return;
      await save(patch);
      if (e.target.id === 'set-workspace') { await window.wb?.setWorkspace?.(S.settings.workspace, { stay: true, origin: centreOf(e.target) }); done(t('Saved')); return; }   // the frame changes at once, the page stays
      if (e.target.id === 'set-collapsed') { document.getElementById('app')?.classList.toggle('collapsed', !!S.settings.sidebarCollapsed); done(t('Saved')); }   // a class on the app: no reload needed
      else if (['set-lang', 'set-speakers'].includes(e.target.id)) location.reload();
      else if (e.target.id.startsWith('mc-')) { S.state = await api('GET', '/api/state'); await rerender(); }   // what is used now follows what was chosen
      else if (e.target.id.startsWith('tr-') || ['tp-enabled', 'tp-scroll', 'ws-provider'].includes(e.target.id)) await rerender();   // what shows depends on these   // the list of languages, and what shows when translation is on
      else done(t('Saved'));
    } catch (err) { fail(err); }
  });
  const text = { 'set-name': 'userName', 'set-email': 'userEmail', 'set-domains': 'myDomains' };
  let timer;
  body.addEventListener('input', (e) => { const k = text[e.target.id]; if (!k) return; clearTimeout(timer); timer = setTimeout(async () => { try { await save({ [k]: e.target.value.trim() }); window.dispatchEvent(new Event('wb:refresh')); } catch (err) { fail(err); } }, 600); });
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.themeV) {
        const r = b.getBoundingClientRect();
        await swapTheme(b.dataset.themeV, { x: r.left + r.width / 2, y: r.top + r.height / 2 }, async () => { await save({ theme: b.dataset.themeV }); await rerender(); });
      }
      else if (b.dataset.trDel) { await save({ translation: { targets: S.settings.translation.targets.filter((c) => c !== b.dataset.trDel) } }); await rerender(); }
      else if (b.dataset.trFirst) { await save({ translation: { targets: [b.dataset.trFirst, ...S.settings.translation.targets.filter((c) => c !== b.dataset.trFirst)] } }); await rerender(); }
      else if (b.dataset.act === 'as-save-keys') {
        const hotkeys = Object.fromEntries([...body.querySelectorAll('input[id^="as-key-"]')].map((el) => [el.id.slice('as-key-'.length), el.value.trim()]));
        await save({ assistant: { hotkeys } });
        body.querySelector('#as-keys-result').textContent = t('Saved');
      }
      else if (b.dataset.act === 'bk-now') { const r = await api('POST', '/api/backup'); done(t('Backup saved: {name}', { name: r.name })); $('#bk-detail')?.replaceChildren(t('Last backup: {when}', { when: new Date().toLocaleString() })); }
      else if (b.dataset.act === 'reveal-data' || b.dataset.act === 'reveal-models') await api('POST', '/api/account/reveal', { what: b.dataset.act === 'reveal-models' ? 'models' : 'data' });
      else if (b.dataset.act === 'mc-measure') {
        b.disabled = true;
        try { await api('POST', '/api/models/measure', {}); $('#mc-measure-status', body).textContent = t('Measuring… one model at a time, this takes about a minute.'); } catch (err) { b.disabled = false; throw err; }
      }
      else if (b.dataset.act === 'mc-apply-quick') { await save({ llm: { quickModel: b.dataset.model } }); await rerender(); }
      else if (b.dataset.act === 'mc-apply') { await save({ dictation: { model: b.dataset.model } }); S.state = await api('GET', '/api/state'); await rerender(); }
      else if (b.dataset.act === 'exp-json') await download('/api/account/export');
      else if (b.dataset.act === 'exp-md') await download('/api/account/export?format=md');
      else if (b.dataset.act === 'exp-more') await openExport([]);
      else if (b.dataset.act === 'speaker-install') { b.disabled = true; await api('POST', '/api/speaker-model/install'); done(t('Downloading…')); }
      else if (b.dataset.fixDel) { await api('DELETE', `/api/dictation/fixes/${b.dataset.fixDel}`); await rerender(); }
      else if (b.dataset.voiceRename) { const n = await promptDialog(t('Rename'), b.dataset.name); if (n) { await api('PATCH', `/api/voices/${b.dataset.voiceRename}`, { name: n }); await rerender(); } }
      else if (b.dataset.voiceDel) { if (await confirmDialog(t('Forget this voice? Past transcripts keep the name you gave.'), { ok: t('Forget') })) { await api('DELETE', `/api/voices/${b.dataset.voiceDel}`); await rerender(); } }
      else if (b.dataset.dz) await danger(b.dataset.dz, rerender);
      else if (b.dataset.act === 'model-setup') { // install what the advice recommends and let "auto" pick it
        const adv = S.state.modelAdvice;
        b.disabled = true;
        await save({ asrModel: 'auto', ...(adv.draft ? { liveDraft: true } : {}) });
        for (const m of missingPicks(adv)) await api('POST', `/api/models/${m.id}/install`);
        done(t('Downloading…')); await rerender();
      }
      else if (b.dataset.textInstall) { await api('POST', `/api/textai/${b.dataset.textInstall}/install`); done(t('Downloading…')); await rerender(); }
      else if (b.dataset.textCancel) { await api('POST', `/api/textai/${b.dataset.textCancel}/cancel`); await rerender(); }
      else if (b.dataset.textRemove) { if (await confirmDialog(t('Remove this model? You can download it again later.'), { ok: t('Remove') })) { await api('DELETE', `/api/textai/${b.dataset.textRemove}`); await rerender(); } }
      else if (b.dataset.act === 'mc-measure-text') {
        b.disabled = true;
        const el = $('#mc-text-status', body); if (el) el.textContent = t('Measuring… the model is loaded first, this can take a minute.');
        try { await api('POST', '/api/textai/measure'); await rerender(); } catch (err) { b.disabled = false; if (el) el.textContent = ''; throw err; }
      }
      else if (b.dataset.modelInstall) { await api('POST', `/api/models/${b.dataset.modelInstall}/install`); await rerender(); }
      else if (b.dataset.modelCancel) { await api('POST', `/api/models/${b.dataset.modelCancel}/cancel`); await rerender(); }
      else if (b.dataset.modelRemove) { if (await confirmDialog(t('Remove this speech model? You can download it again later.'), { ok: t('Remove') })) { await api('DELETE', `/api/models/${b.dataset.modelRemove}`); await rerender(); } }
      else if (b.dataset.act === 'tpl-add' || b.dataset.tplEdit) await editTemplate(S.templates.find((x) => x.id === b.dataset.tplEdit), rerender);
      else if (b.dataset.tplDel) { if (await confirmDialog(t('Delete this template?'))) { await api('DELETE', `/api/templates/${b.dataset.tplDel}`); await rerender(); } }
      else if (b.dataset.act === 'secrets-plaintext') { await save({ secretStorage: 'plaintext' }); S.state = await api('GET', '/api/state'); await rerender(); }
      else if (b.dataset.act === 'secrets-never') {
        if (await confirmDialog(t('Remove your saved API keys and tokens from this computer? You will need to enter them again after restarting.'), { ok: t('Do not save'), danger: false })) { await save({ secretStorage: 'never' }); S.state = await api('GET', '/api/state'); await rerender(); }
      }
      else if (b.dataset.act === 'llm-save') { await save({ llm: llmForm() }); $('#llm-result').textContent = '✓'; S.state = await api('GET', '/api/state'); }
      else if (b.dataset.act === 'llm-list') { await save({ llm: llmForm() }); const r = await api('GET', '/api/llm/models'); $('#llm-models').innerHTML = r.models.map((m) => `<option value="${esc(m)}">`).join(''); $('#llm-result').textContent = t('{n} models', { n: r.models.length }); if (!$('#llm-model').value && r.models[0]) $('#llm-model').value = r.models[0]; }
      else if (b.dataset.act === 'llm-test') { await save({ llm: llmForm() }); $('#llm-result').textContent = '…'; const r = await api('POST', '/api/llm/test'); $('#llm-result').textContent = r.ok ? `✓ ${r.model}` : `✗ ${r.error}`; S.state = await api('GET', '/api/state'); }
      else if (b.dataset.act === 'dict-save') { await save({ dictation: { ...S.settings.dictation, enabled: $('#dict-on').checked, hotkey: $('#dict-key').value.trim(), mode: $('#dict-mode').value, autoPaste: $('#dict-paste').checked, typing: $('#dict-typing').value, history: $('#dict-history').checked, ideaHotkey: $('#dict-idea-key').value.trim(), ideaSaveApp: $('#dict-idea-app').checked } }); $('#dict-result').textContent = '✓'; }
      else if (b.dataset.act === 'dict-words-save') { await save({ dictation: { ...S.settings.dictation, words: $('#dict-words').value.split('\n') } }); $('#dict-words-result').textContent = '✓'; }
      else if (b.dataset.act === 'fix-add') { await api('POST', '/api/dictation/fixes', { from: $('#fix-from').value, to: $('#fix-to').value }); await rerender(); }
      else if (b.dataset.act === 'dict-try') {
        // starting the microphone takes a moment: say so at once, then show what it is doing and offer to stop
        b.disabled = true; $('#dict-result').textContent = t('Starting…');
        try {
          const r = await api('POST', '/api/dictation/toggle');
          const on = r.state === 'listening';
          b.innerHTML = `${icon(on ? 'stop' : 'mic', 'sm')} ${on ? t('Stop') : t('Try it')}`;
          $('#dict-result').textContent = on ? t('Listening: speak, and the text is typed where your cursor is.') : '';
        } finally { b.disabled = false; }
      }
    } catch (err) { fail(err); const el = $('#llm-result'); if (el && b.dataset.act?.startsWith('llm')) el.textContent = `✗ ${err.message}`; }
  });
  $('#llm-provider', body)?.addEventListener('change', (e) => {
    const p = llmProvider(), url = $('#llm-url'), saved = S.settings.llm;
    if (p?.group === 'local' && p.baseUrl && (!url.value || llmProviders.some((o) => o.baseUrl && o.baseUrl === url.value))) url.value = p.baseUrl;
    if (p?.group === 'local' && !p.baseUrl && llmProviders.some((o) => o.baseUrl && o.baseUrl === url.value)) url.value = '';
    $('#llm-key').value = e.target.value === saved.provider ? saved.apiKey : '';   // a key belongs to one server: it never follows you to another
    $('#llm-model').value = e.target.value === saved.provider ? saved.model : '';
    $('#llm-result').textContent = '';
    syncLlmForm();
  });
  if ($('#llm-provider', body)) syncLlmForm();
  // One listener at a time: every render calls bind() again, and stacked listeners each re-rendering on every
  // download event snowballed until the page ran out of memory. Re-renders are coalesced for the same reason.
  if (modelListener) window.removeEventListener('wb:event', modelListener);
  modelListener = null;
  if (sec === 'meetings') meetPanel.bind(body, rerender);
  if (sec !== 'audio' && sec !== 'models') return;   // both pages show models: installed, removed, measured
  let pending = 0;
  const later = (refreshState) => {
    clearTimeout(pending);
    pending = setTimeout(async () => { try { if (refreshState) S.state = await api('GET', '/api/state').catch(() => S.state); await rerender(); } catch (err) { fail(err); } }, 400);
  };
  const onEv = (ev) => {
    const { type, data } = ev.detail;
    if (S.view.name !== 'settings') { window.removeEventListener('wb:event', onEv); if (modelListener === onEv) modelListener = null; return; }
    if (type === 'model.progress') { const bar = $(`[data-model-progress="${data.id}"]`); if (bar) bar.style.width = `${Math.round(data.progress * 100)}%`; else later(false); }
    if (type === 'model.measuring') { const el = $('#mc-measure-status', body); if (el) el.textContent = t('Measuring {name}…', { name: S.models.find((m) => m.id === data.id)?.name || data.id }); }
    if (['model.installed', 'model.removed', 'model.error', 'model.measured', 'model.measure-done'].includes(type)) later(true);
  };
  modelListener = onEv;
  window.addEventListener('wb:event', onEv, { signal });
}
let llmProviders = [];   // GET /api/llm/providers, read when the AI page is drawn
const llmProvider = () => llmProviders.find((p) => p.id === $('#llm-provider')?.value) || null;
// A company's cloud and a subscription have no URL to type: it comes from the table (src/llm/providers.js); only a server on this
// computer or one of your own has a URL field.
const llmForm = () => {
  const p = llmProvider();
  const url = !p || p.group === 'local' ? $('#llm-url').value.trim() : p.baseUrl;
  return { provider: $('#llm-provider').value, baseUrl: url, apiKey: p?.kind === 'cli' || p?.builtin ? '' : $('#llm-key').value, model: $('#llm-model').value.trim() };
};
// What the chosen provider needs: which fields show, the link to get a key, the models it offers, and what the person should know
function syncLlmForm() {
  const p = llmProvider();
  if (!p) return;
  const local = p.group === 'local', cli = p.kind === 'cli';
  $('#llm-row-url').hidden = !local;
  $('#llm-row-key').hidden = cli || !!p.builtin;
  $('#llm-key-link').innerHTML = p.keyUrl ? `<a href="${esc(p.keyUrl)}" target="_blank" rel="noreferrer">${t('Get a key')}</a>` : '';
  $('#llm-models').innerHTML = (p.models || []).map((m) => `<option value="${esc(m)}">`).join('');
  const note = p.builtin ? (!p.supported ? t('The built-in AI has no program for this system yet. Use Ollama or an API key.') : p.installed ? t('Runs on this computer: nothing is sent anywhere. It starts when it is needed and stops when idle; change that in Models & performance.') : t('Not downloaded yet. Download a model in Models & performance (Settings), then come back.'))
    : !local ? (cli
    ? (p.installed ? t('Uses {name} installed on this computer, signed in as you. Each request counts against your plan, and the text goes to the company.', { name: p.name })
      : t('{name} is not installed. Install it with: {cmd} then sign in once with: {login}', { name: p.name, cmd: p.installHint, login: p.loginHint }))
    : t('What the AI reads is sent to {name}. Nothing is sent by itself after a meeting unless you allow it below.', { name: p.name })) : '';
  $('#llm-note').hidden = !note;
  $('#llm-note-text').textContent = note;
}

async function danger(kind, rerender) {
  const word = kind === 'delete-everything' ? 'DELETE EVERYTHING' : 'DELETE';
  const r = await promptDialog(t(kind === 'delete-transcripts' ? 'Delete all transcripts' : kind === 'delete-voices' ? 'Forget all voices' : 'Delete everything'), '', { ok: t('Delete'), hint: t('Type {word} to confirm.', { word }), extra: kind === 'delete-everything' ? `<label class="check"><input type="checkbox" name="models"> ${t('Also delete downloaded speech models')}</label>` : ' ' });
  if (!r) return;
  if (r.value !== word) return fail(t('Type {word} to confirm.', { word }));
  await api('POST', `/api/account/${kind}`, { confirm: word, removeModels: !!r.data?.models });
  done();
  S.state = await api('GET', '/api/state');
  window.dispatchEvent(new Event('wb:refresh'));
  rerender();
}

function editTemplate(tpl, rerender) {
  return modal({
    title: tpl ? t('Edit template') : t('New template'),
    body: `${field('tpl-name', t('Name'), `<input id="tpl-name" value="${esc(tpl?.name || '')}">`)}${field('tpl-prompt', t('What should the notes contain?'), `<textarea id="tpl-prompt" style="min-height:160px">${esc(tpl?.prompt || '')}</textarea>`, t('Describe the sections, e.g. “## Decisions”, “## Risks”, “## Action items as a checklist”.'))}`,
    foot: `<button class="btn" data-close>${t('Cancel')}</button><button class="btn primary" data-ok>${t('Save')}</button>`,
    onMount: (d, close) => {
      $('[data-ok]', d).onclick = async () => {
        try {
          const body = { name: $('#tpl-name', d).value, prompt: $('#tpl-prompt', d).value };
          if (tpl) await api('PATCH', `/api/templates/${tpl.id}`, body); else await api('POST', '/api/templates', body);
          S.templates = await api('GET', '/api/templates'); close(true); rerender();
        } catch (e) { fail(e); }
      };
    },
  });
}
void go;
