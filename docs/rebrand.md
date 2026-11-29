# Rebrand: WhisperBrain → Undertalk

Another product is called WhisperBrain, so the app is being renamed **Undertalk**. The brand (name, logo, colours,
type, voice) comes from the new site, `undertalk-site` (`DESIGN.md`, "The Listening Room"): a silver ground, white
surfaces, near-black ink, black pill for the one main action, and the app's violet only as light (voice, live states,
focus). Mona Sans for text, Geist Mono for time.

This file lists every place the old name or look lived and how each one moved: the look and the visible name in 0.9.0,
everything else (data folder, secrets, app identity, packages, repository, identifiers) in 0.9.1.

## Phase 1, 0.9.0: what a person sees, nothing that moves data

| Where | What changed |
| --- | --- |
| `ui/**`, `ui/i18n-pt.js` | Every visible "WhisperBrain" reads "Undertalk" (English keys and their pt-PT translations together). Page and window titles: `ui/index.html`, `ui/widget.html`, `ui/prompter.html`. |
| `ui/icons.js`, `ui/app.js` | The new mark: two nested "U" sound arcs in ink around a violet point. No more lavender tile; the rail and the lock screen show the mark itself. |
| `ui/icon.svg`, `scripts/make-icons.js`, `build/icon.png`, `resources/tray*.png` | The app, page and tray icons draw the new mark (white arcs and a lilac point on a near-black rounded square, as the site's favicon). `test/app-icon.test.js` checks that the icon, the page icon and the in-app mark are the same drawing. |
| `ui/styles.css`, `ui/widget.css`, `ui/prompter.css` | New tokens: silver/white/ink in light, the site's night set in dark. Violet is kept for focus, recording/live states, meters and progress; selection, navigation, links, tabs, chips and buttons are monochrome. Buttons are pills: black for the main action, white for the rest. **Changed after 0.9.1** (the app felt too grey, the dark theme most of all): the main action is a violet pill again, and where you are (open door, page, tab, chosen chip, option or menu item) is a violet tint with `--accent-text`; hover and the rest stay neutral. |
| `ui/fonts/` | Mona Sans and Geist Mono (variable, Latin and Latin Extended), bundled so the app works offline. SIL Open Font License, copied next to them. |
| `electron/main.js` | Window titles, tray tooltip and menu, notifications and dialogs say Undertalk. `app.setName('WhisperBrain')` is **kept** (see below). |
| `src/consent/notice.js` | The "I am recording this meeting with …" notice the person pastes into the call says Undertalk. |
| User-facing messages in `src/` | Sign-in result pages, setup hints, error messages and the like say Undertalk. Where the person must find the app in a list the old name still controls (macOS Privacy & Security, the Discord and Google permission pages), the text says "Undertalk (listed as WhisperBrain)"; drop that wording when `productName` changes (search for "listed as WhisperBrain"). |
| `docs/assets/banner.svg`, `docs/assets/logo.svg` | The README banner and the logo file show the new mark and the lowercase wordmark. |
| `extension/meet/` | The extension's visible name and texts ("Undertalk for meetings"). The pairing protocol is unchanged. |
| `README.md`, `SECURITY.md`, `docs/*.md` | The product is called Undertalk ("formerly WhisperBrain" in the README). Links to the GitHub repository, file names and identifiers keep their old spelling until they are renamed. |

## Phase 2, 0.9.1: everything else (decided 2026-11-28: rename the repository right after 0.9.0, migrate the internal names)

| What | Before | Now | How existing installs get across |
| --- | --- | --- | --- |
| Data folder | `<appData>/WhisperBrain` | `<appData>/Undertalk` | `electron/main.js` + `src/core/data-files.js` `moveAppData`: renamed on the first start, unless WhisperBrain is still running from it (its `SingletonLock`, or Windows refusing the rename), in which case that start keeps the old folder. |
| Saved secrets | sealed under "WhisperBrain Safe Storage" | sealed under "Undertalk Safe Storage" | `electron/legacy-secrets.js`: after the move, the app starts a copy of itself under the old name (flag `--undertalk-open-legacy-secrets`, throwaway profile) that opens the old secrets and hands them back through a pipe; they are sealed again under the new name. Windows needs none of this (the key is in the moved folder). A secret neither name opens is asked for again in Settings. Tested end to end on Linux with libsecret. |
| Database | `whisperbrain.sqlite` (+ `-wal`, `-shm`, `.before-vN`) | `undertalk.sqlite` | `renameLegacyDb` in `createApp`, so the headless server gets it too. |
| Server/MCP folder | `~/.local/share/whisperbrain`, `$WHISPERBRAIN_DATA` | `~/.local/share/undertalk`, `$UNDERTALK_DATA` | `serverDataDir`: moved once; the old variable still works. |
| `appId` | `com.whisperbrain.app` | `com.undertalk.app` | Windows: `nsis.guid` keeps the old install's uninstall key, so the installer replaces WhisperBrain instead of installing next to it (the install folder may keep its old name). macOS: a new app; permissions are granted again and the old app can be deleted (said in the release notes). |
| `productName`, executable, `.desktop` | WhisperBrain, `whisperbrain` | Undertalk, `undertalk` | — |
| Installers | `WhisperBrain-*`, `whisperbrain_*.deb` | `Undertalk-*`, `undertalk_*.deb` | electron-updater reads the file name from `latest*.yml`. The `.deb` declares `Replaces/Conflicts/Provides: whisperbrain`. A `.deb` on 0.9.0 or older does not find 0.9.1 by itself (its updater only trusts the old repository's links): it is installed by hand once (release notes). |
| Repository | `nevespvasco/WhisperBrain` | `nevespvasco/Undertalk` | GitHub redirects the old URLs. `publish.repo`, `deb-update.js` (which also accepts links under the old name), README, SECURITY and the site point at the new one. Never create a new repository called WhisperBrain: it would break the redirects. |
| Native helpers | `whisperbrain-x11`, `-atspi`, `-ax`, `-tap`, `-loopback`, `-uia` | `undertalk-…` | Shipped inside the app. |
| Webhooks | `X-WhisperBrain-Event/-Signature` | `X-Undertalk-…` | Both are sent, so receivers made for the old names keep working. |
| Exports, backups | `app: "whisperbrain"`, `whisperbrain_id`, `whisperbrain-backup-*`, `whisperbrain-<day>.json` | `undertalk…` | Imports, Obsidian exports, folder sources and backup rotation read both. |
| Browser launchers | `X-WhisperBrain-Accessibility` | `X-Undertalk-Accessibility` | Launchers made before are still recognised (and can be switched off). |
| Admin policy | `/etc/whisperbrain/policy.json` … | `/etc/undertalk/policy.json` … | Both paths are read, the Undertalk one first. |
| Meeting links | `whisperbrain://note/…` | `undertalk://note/…` | Only copied as text; nothing opens either yet. |
| MCP server | `serverInfo.name: whisperbrain` | `undertalk` | The name in a client's config is the person's own. |
| User-Agent, SMTP HELO, Message-ID host | WhisperBrain, `whisperbrain.local` | Undertalk, `undertalk.local` | — |

Still under the old name, outside this repository: the Google OAuth client and the Discord application are registered
as WhisperBrain on Google's and Discord's consoles (the hints say "it may be listed as WhisperBrain"). Rename them there.
