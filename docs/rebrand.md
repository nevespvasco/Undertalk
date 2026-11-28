# Rebrand: WhisperBrain → Undertalk

Another product is called WhisperBrain, so the app is being renamed **Undertalk**. The brand (name, logo, colours,
type, voice) comes from the new site, `undertalk-site` (`DESIGN.md`, "The Listening Room"): a silver ground, white
surfaces, near-black ink, black pill for the one main action, and the app's violet only as light (voice, live states,
focus). Mona Sans for text, Geist Mono for time.

This file lists every place the old name or look lives, what has changed, and what still waits for a decision because
it can break existing installs, links or integrations.

## Phase 1: done (what a person sees, nothing that moves data)

| Where | What changed |
| --- | --- |
| `ui/**`, `ui/i18n-pt.js` | Every visible "WhisperBrain" reads "Undertalk" (English keys and their pt-PT translations together). Page and window titles: `ui/index.html`, `ui/widget.html`, `ui/prompter.html`. |
| `ui/icons.js`, `ui/app.js` | The new mark: two nested "U" sound arcs in ink around a violet point. No more lavender tile; the rail and the lock screen show the mark itself. |
| `ui/icon.svg`, `scripts/make-icons.js`, `build/icon.png`, `resources/tray*.png` | The app, page and tray icons draw the new mark (white arcs and a lilac point on a near-black rounded square, as the site's favicon). `test/app-icon.test.js` checks that the icon, the page icon and the in-app mark are the same drawing. |
| `ui/styles.css`, `ui/widget.css`, `ui/prompter.css` | New tokens: silver/white/ink in light, the site's night set in dark. Violet is kept for focus, recording/live states, meters and progress; selection, navigation, links, tabs, chips and buttons are monochrome. Buttons are pills: black for the main action, white for the rest. |
| `ui/fonts/` | Mona Sans and Geist Mono (variable, Latin and Latin Extended), bundled so the app works offline. SIL Open Font License, copied next to them. |
| `electron/main.js` | Window titles, tray tooltip and menu, notifications and dialogs say Undertalk. `app.setName('WhisperBrain')` is **kept** (see below). |
| `src/consent/notice.js` | The "I am recording this meeting with …" notice the person pastes into the call says Undertalk. |
| User-facing messages in `src/` | Sign-in result pages, setup hints, error messages and the like say Undertalk. Where the person must find the app in a list the old name still controls (macOS Privacy & Security, the Discord and Google permission pages), the text says "Undertalk (listed as WhisperBrain)"; drop that wording when `productName` changes (search for "listed as WhisperBrain"). |
| `docs/assets/banner.svg`, `docs/assets/logo.svg` | The README banner and the logo file show the new mark and the lowercase wordmark. |
| `extension/meet/` | The extension's visible name and texts ("Undertalk for meetings"). The pairing protocol is unchanged. |
| `README.md`, `SECURITY.md`, `docs/*.md` | The product is called Undertalk ("formerly WhisperBrain" in the README). Links to the GitHub repository, file names and identifiers keep their old spelling until they are renamed. |

## Kept on purpose (internal identifiers; renaming them breaks something and nobody sees them)

| Identifier | Why it stays |
| --- | --- |
| `app.setName('WhisperBrain')` in `electron/main.js` | Decides the data folder (`~/.config/WhisperBrain`, `~/Library/Application Support/WhisperBrain`, `%APPDATA%\WhisperBrain`) **and** the key that encrypts saved passwords and tokens (`safeStorage`: the macOS Keychain item "WhisperBrain Safe Storage", the Linux secret store entry). Changing it makes the app start empty and unable to read its own secrets. |
| `whisperbrain.sqlite`, `whisperbrain.sqlite.before-vN`, `whisperbrain-backup-*` | File names inside the data folder; backups are found and rotated by this prefix. |
| `app: 'whisperbrain'` in JSON exports and `/meet/hello` | Old exports must still import; the extension recognises the app by it. |
| `whisperbrain_id` frontmatter in Obsidian/folder exports | Finds the note written for a meeting, and skips the app's own notes when a vault is read back. |
| `whisperbrain://` meeting links | Already copied into other notes. |
| Native helpers `whisperbrain-x11`, `-atspi`, `-ax`, `-tap`, `-loopback`, `-uia` | Build, packaging and CI paths; invisible. |
| `WHISPERBRAIN_DATA`, `WB_*` environment variables | Scripts and CI use them. Later: also accept `UNDERTALK_DATA`. |
| `/etc/whisperbrain/policy.json` (and macOS/Windows equivalents) | Organisations may have deployed it. Later: read the Undertalk path first, then the old one. |
| `User-Agent: WhisperBrain`, SMTP HELO `whisperbrain.local`, mail Message-ID domain | Invisible to the person; can move with the next phase. |

## Phase 2: needs a decision (can break installs, updates or links)

### 1. `productName` and `appId` (`electron-builder.yml`), `name` (`package.json`)

What they move:

- **`productName`** ("WhisperBrain"): the macOS `.app` name, the Windows install folder, Start menu and shortcut
  names, the Linux `.desktop` name, the executable name, the `NS…UsageDescription` texts macOS shows in its
  permission prompts. It does **not** move the data folder, because `app.setName('WhisperBrain')` fixes that
  independently.
- **`appId`** (`com.whisperbrain.app`): the macOS bundle id (Keychain access, granted Microphone/Screen/Accessibility
  permissions, the auto-update identity) and the Windows uninstall key (how the new installer finds the old one).
- **`package.json` `name`** (`whisperbrain`): the Debian package name and the `.deb` file name, which the .deb updater
  (`electron/deb-update.js`) looks for.

Proposed plan:

1. **Change `productName` to "Undertalk" in one release; keep `appId` and `app.setName('WhisperBrain')` as they are.**
   Data, secrets and the update identity stay where they are. On Windows the installer still finds the old install by
   `appId` and replaces it (shortcuts get the new name). On macOS Squirrel replaces the bundle in place (the folder
   may keep the old name until the person reinstalls; harmless). Update the CI smoke steps that look for
   `WhisperBrain.app` / `WhisperBrain.exe` / `linux-unpacked/whisperbrain` in the same change.
2. **Leave `appId` as it is for good.** VS Code and many other apps keep an old internal id; nobody sees it. Changing
   it would reset macOS permissions, install a second copy on Windows next to the old one and break the update path.
3. **If a clean data folder name is wanted later**: on start, if `…/Undertalk` does not exist and `…/WhisperBrain`
   does, rename the folder (app closed, single-instance lock held), then `setName('Undertalk')`. Secrets need their
   own step: read them with the old safeStorage key before the switch and re-encrypt them, or ask the person to sign in
   again. Not worth doing on its own.
4. **Debian package name**: keep `whisperbrain` until (if ever) the package is renamed; a renamed package needs
   `Replaces/Conflicts/Provides: whisperbrain` and a transition release whose updater looks for both names.

### 2. Renaming the GitHub repository (`nevespvasco/WhisperBrain` → `nevespvasco/Undertalk`)

What depends on it: `electron-builder.yml` `publish.repo` (the update feed of the AppImage, macOS and Windows builds),
`electron/deb-update.js` (`REPO`, used for the API URL **and** to check that a download URL is genuine), README badges
and links, the site's download links, `SECURITY.md`.

GitHub redirects the old web, git, API and release-download URLs after a rename, as long as no new repository takes
the old name. electron-updater follows those redirects. **The .deb updater does not:** `pickAsset` refuses any asset
whose `browser_download_url` does not start with `https://github.com/nevespvasco/WhisperBrain/releases/download/`, and
after a rename the API returns the new URL. Every .deb install would silently stop updating.

Proposed plan:

1. Release N (still under the old name): `deb-update.js` accepts download URLs from both the old and the new
   repository name; `publish.repo` stays.
2. Wait until most installs have release N (a few weeks; the app checks daily).
3. Rename the repository on GitHub. Never create a new repository called WhisperBrain afterwards (it would break the
   redirects).
4. Release N+1: `publish.repo`, `REPO`, README, `SECURITY.md`, badges and the site's links use the new name.
5. Older .deb installs that skipped release N need one manual download; say so in the release notes.

### 3. Installer file names (`WhisperBrain-Setup-*.exe`, `WhisperBrain-*.dmg`, `WhisperBrain-*.AppImage`, `whisperbrain_*.deb`)

The names come from `productName` (and `nsis/portable.artifactName`, and `name` for the .deb).

- **AppImage, dmg/zip, Windows Setup**: electron-updater reads the file name from `latest*.yml`, so renaming is safe for
  updates. It changes with `productName` (decision 1); `artifactName` and the release workflow's notes table
  (`.github/workflows/release.yml`) are updated in the same change, and the site's download links too.
- **.deb**: the old updater looks for exactly `whisperbrain_<version>_<arch>.deb`. Keep that name (it follows
  `package.json` `name`, not `productName`), or upload both names for a few releases.

### 4. Smaller things that need a yes

- **MCP server**: `serverInfo.name` is `whisperbrain`, and the docs tell people to add it as `whisperbrain`. The name
  in a client's config is the person's own; changing `serverInfo.name` to `undertalk` is safe, but the docs change
  means existing setups and new ones differ. Proposed: change `serverInfo.name` and the docs, keep the script path.
- **Webhooks**: receivers may check `X-WhisperBrain-Event` / `X-WhisperBrain-Signature`. Proposed: send both
  `X-Undertalk-*` and `X-WhisperBrain-*` for a few releases, then drop the old ones.
- **Browser extension**: the visible name is changed. If it is ever published to a store, it gets a new listing
  anyway.
- **Export file names** (`whisperbrain-<day>.json`, `.md`, `.zip`): only the name of a downloaded file; can change any
  time (import reads the content, not the name).
- **Domain**: `undertalk.app` is planned, not bought; the trademark search is not done. Nothing in the app depends on a
  domain yet.
