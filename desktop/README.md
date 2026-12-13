# Relay Desktop for Windows

The Rust supervisor has a Tauri desktop app and an unsigned NSIS installer prototype. It bundles a private Node runtime and the existing JavaScript backend/interface. Setup terminal launchers, explicit persistent-app launch, draft recovery across ports and package exclusions are implemented. **Release acceptance is still incomplete:** signing needs a release identity and interactive native/clean-machine acceptance remains pending. The December 9 rebuild passed both real-provider smoke replies; Claude's earlier usage limit did not recur.

Read `HANDOFF.md` for Claude's current handoff and `RELEASE-CHECKLIST.md` for exact external acceptance steps. No desktop control, visible setup window or installation was performed this round. The live Relay on 4317 is untouched.

## Implemented

- Native Tauri window; first-run project-folder picker, startup progress and retryable startup/crash errors.
- Data defaults to `%LOCALAPPDATA%\Relay`; absolute `RELAY_DATA_DIR` overrides it. The installer uses `%LOCALAPPDATA%\Relay Desktop`, separate from conversations. The chosen folder seeds a new database; in-app project controls manage later projects.
- The project selector has an actions menu for Rename project and Delete project. Deleting permanently removes the project and its conversations from Relay after confirmation, while leaving its folder files on disk. Running work and deletion of the last project are blocked. Session menus offer Rename for recent and archived sessions; names persist after messages and restarts. These management actions are available on the desktop/local browser, with the existing paired-phone API restrictions preserved.
- Add project has a desktop-only Browse button. A project containing `.relay/relay.sqlite` offers a one-time conversation import. The source is read-only, unfinished work arrives stopped, and the two histories remain independent. Restore points, saved agent sessions, side chats, project notes and shared-work/collaboration retry state are excluded.
- **Import from another Relay…** in the sidebar can read another folder's `.relay/relay.sqlite`. Select the destination project first, choose the old Relay folder, check the matching conversation count, then import. For Inferno history stored by Alex, select Inferno Game and choose `D:\Apps\Alex` as the old Relay folder. Only conversations matching Inferno's project path are copied; repeated imports skip conversations already present.
- The tray menu offers Open Relay and Quit Relay; left-click reopens the window.
- Second app launch activates the existing window, including when hidden in the tray. The OS data lock also prevents duplicate backend ownership. Tauri's activation is Windows-session-scoped; cross-session activation has not been tested.
- Private Node **26.14.0 x64**, checked against a pinned SHA-256 and tested with `node:sqlite`. Its license is shipped and hash checked. npm, Git and agent CLIs are not supplied.
- An OS-assigned loopback port is remembered across launches. If occupied, a new port is chosen without contacting its occupant. UI drafts/preferences are mirrored atomically to the data folder and restored before the composer initializes on a new origin. In-app restart and Quit Relay flush outstanding edits; failures keep the window open. Closing the main window hides it to the system tray and leaves tasks running. Existing pre-migration browser data needs a visit on its original origin before it can be mirrored.
- Restart preserves the URL and data lock. Unexpected exits show a recovery shell. Closing during startup cancels promptly; shutdown allows three seconds before terminating the owned process tree. A Windows Job Object removes backend descendants if the host crashes.
- Backend token, Host and Origin checks stay in force. Main-window navigation is limited to the owned origin; HTTP(S) popup links open in the normal browser. No native capability is granted to the HTTP page. Setup commands separately validate the local window and origin.
- Desktop startup suppresses detached Studio and automatic browser opening. Phone access is off by default and restores only after explicitly enabling it in Settings. In-app Studio and optional ntfy alerts remain available.
- Desktop routes reject Dots previews and the standalone viewer. Their built-in connection entries and Dots controls are hidden; standalone viewer entry files are omitted from the package. PhoneBox is handled in Settings → PhoneBox status widget: the app sends its own status only while “Send status to PhoneBox” is on (off by default), and “Check now” is the only other PhoneBox request. The browser version retains its existing features.
- Settings → Agent setup discovers installed programs, saves manual executable paths and checks version/sign-in on request. Checks and actual tasks use the same resolver. A saved program that goes missing is reported instead of silently replaced. Auth output is not stored; locally detected sign-in does not verify network, model access or project tools. Blank model settings resolve to explicit defaults: gpt-6-astra for Codex and sonnet for Claude. New-session setup displays the effective model selections.
- Each agent has an install/sign-in guide with copyable PowerShell commands. Sign-in uses the selected program, including the private runtime for npm shims. Copying never runs a command. Windows tools checks report PowerShell, Git and optional Git Bash separately; they do not install software, launch providers or validate provider shell configuration. Desktop also offers reviewed terminal launch, cancellation and recheck after sign-in. Opening Settings never installs anything.
- Explicit staging excludes `.relay`, attachments, agent homes, tests, development screenshots and credentials. A hash manifest and import audit check the payload.

## Recovery and session usability update

See `USABILITY-HANDOFF.md` for the current changes and exact verification scope. Imported recovery keys are repaired transactionally after a SQLite backup. New features include a persistent session checklist with current-item visibility, per-agent recorded usage/known limits, dismissible import suggestions, PhoneBox setup guidance, and selection/notification navigation fixes. Provider subscription percentage remaining is not exposed by the current integrations.

The installed application is not updated by editing this checkout. Quit it from the tray, install the rebuilt package, and reopen it; the startup repair then runs against its saved database. Browser-profile checks do not establish physical-phone notification delivery or native WebView2 interaction acceptance.

## Build

Windows x64, Rust/MSVC and development Node/npm are required **to build**. The recipient does not need system Node. Cargo/npm lockfiles are included. Building fetches dependencies, pinned Node and Microsoft's WebView2 offline installer; caches are reused. This is not a byte-for-byte reproducibility claim.

```powershell
npm ci --prefix desktop
npm run build --prefix desktop
```

Output: `desktop/app/target/release/bundle/nsis/Relay Desktop_0.1.0_x64-setup.exe`.

The installer embeds WebView2 using [Tauri's offlineInstaller option](https://v2.tauri.app/distribute/windows-installer/). Building it is verified; clean-machine offline installation, upgrade and uninstall are not. It is unsigned, unpublished and has not been installed on this machine.

Development:

```powershell
$env:RELAY_DATA_DIR = 'D:\temp\relay-desktop-dev'
npm run dev --prefix desktop
```

Use separate data. The development build rejects this checkout's live `.relay` and data inside the application installation folder. Do not stage resources while a test/app is using them.

## Checks

```powershell
cargo build --locked --manifest-path desktop/Cargo.toml
cargo clippy --locked --manifest-path desktop/Cargo.toml --all-targets -- -D warnings
cargo clippy --locked --manifest-path desktop/app/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path desktop/app/Cargo.toml
cargo build --locked --manifest-path desktop/app/Cargo.toml
node desktop/check.mjs
node desktop/app-check.mjs
node desktop/package-check.mjs
```

The browser check also accepts `RELAY_CHECK_APP`, `RELAY_CHECK_NODE` and `RELAY_CHECK_OUT` to validate bundled files and keep evidence separate.

Repeat supervisor checks with absolute `RELAY_CHECK_APP` pointing at `desktop/resources/app` and `RELAY_CHECK_NODE` at `desktop/resources/runtime/node.exe` to check the packaged backend. The native check uses hidden WebView windows in debug-only check mode, a throwaway project and HTTP; no UI inputs or providers. Do not run it while another Relay Desktop instance is open. Run checks sequentially with staging/builds.

`check.mjs`: sixteen checks covering real backend startup/authentication, saved agent selection/probes/launch/persistence, desktop feature gates and retained test alerts, duplicate hosts, occupied ports, restart, shutdown, crash containment, failed/pending startup and bootstrap ordering, plus the folder-picker channel (selected path, Cancel, authentication and unavailable dialog). No native windows are opened.

`node desktop/agent-setup-browser-check.mjs`: 28 headless Chrome interface checks using disposable data and a stand-in CLI. Opens no visible windows and saves screenshots in `desktop/evidence/agent-setup-ui/`. No real provider is contacted; clipboard writes are mocked and never reach the Windows clipboard.

`node desktop/project-browser-check.mjs`: headless checks for Browse, cancellation, errors, stale replies, existing/new project import offers, read-only copying, refresh recovery and responsive layouts. Native folder selection and tray interaction still need manual acceptance.

`app-check.mjs` passed on December 9 using hidden debug-only windows, without desktop input or activation of visible windows. It covers Tauri event loop/window construction, packaged runtime, persisted origin, second-instance exit, backend restart, crash cleanup, occupied-port fallback and retryable startup errors. This does not establish visual correctness or folder-picker completion.

## In-app updates

The installed app updates itself from the public GitHub releases of `dimsmark/Relay` (Settings → Updates).

- **Who does what:** the native host (`desktop/app/src/main.rs`, Tauri updater plugin) checks the feed, downloads and verifies the installer's signature against the public key in `desktop/app/tauri.conf.json`, and runs it. The page has no native access; it talks to the backend (`app-update.mjs`, `/api/app-update`), which asks the host over the private pipe.
- **Install sequence:** wait for running and queued tasks (“Update when agents finish”) or go at once (“Restart and update”); pause new starts; the page saves drafts; the database is copied to `relay.sqlite.before-update-<time>`; `update-pending.json` is written; the host stops the backend and runs the installer, which reopens Relay.
- **If the updated app cannot start its workspace:** the failure screen offers to restore that database copy and to reinstall the previous version from `<data>/updates/` (kept only for versions that arrived through the updater).
- **Signing key:** `~/.tauri/relay-updater.key`, outside the repository. Every build needs it (`TAURI_SIGNING_PRIVATE_KEY` or that file). Keep a backup: without it, installed copies can never accept another update. This is separate from Windows code signing.
- **Releasing:** `node desktop/publish.mjs <version> --notes notes.md` tests, builds, signs and publishes a new OTA release. See [PUBLISHING.md](PUBLISHING.md) for dry runs, prerequisites and resuming uploads. `desktop/release.mjs` remains the build-only preparation command; ordinary builds do not publish.
- **Testing against a local feed:** start the installed app with `RELAY_UPDATE_FEED` set to `http://127.0.0.1:<port>/latest.json` (or any HTTPS address). The signature is still required. `RELAY_UPDATE_AUTO=0` turns automatic checks off.
- **Checks:** `node --test test/app-update.test.mjs`, `node desktop/update-browser-check.mjs`, and the Rust unit tests in `desktop/app`.

## Supervisor-only usage

```powershell
desktop/target/debug/relay-desktop-host.exe --node 'C:\Program Files\nodejs\node.exe' --app-root 'D:\path\to\Relay' --data-dir 'D:\temp\Relay-host-data' --project-dir 'D:\path\to\project'
```

The host emits a JSON ready event. Send `stop` on stdin, close stdin or press Ctrl+C to shut down. Bootstrap waits for Job Object assignment before importing Relay. Paths are arguments, never composed shell commands. Exit-code-75 restarts are capped at 20.

## Release status

OTA checks: `node desktop/update-native-check.mjs` exercises the real updater's download/signature handling using a separate debug identity. `node desktop/update-isolated-build.mjs` and `node desktop/update-isolated-check.mjs` build and install a separate `Relay OTA Check` application for a real 0.2.0 → 0.2.1 upgrade and recovery. The isolated check requires a fresh `%LOCALAPPDATA%/local.relay.desktop.ota-check` folder and retains its test data and screenshots for inspection. It never uses the production Relay identity or executable name. `node desktop/update-github-check.mjs 0.2.1` verifies the public feed and exact signed installer through the separate debug 0.2.0 host, without installing.

See `RELEASE-CHECKLIST.md` and `acceptance.json`. No signing certificate was supplied. The December 9 bundled-app smoke requests passed for both Codex and Claude. A real two-agent read-only handoff and active-provider Stop/Retry with new direction also passed. Interactive provider onboarding, editing collaboration, shutdown during real-provider work, native window/folder-picker behavior, clean Windows installation/upgrade/uninstall and network/phone acceptance remain pending.

`npm run build:signed --prefix desktop` requires `RELAY_SIGN_THUMBPRINT` and `RELAY_SIGN_TIMESTAMP` for an already installed signing identity. `npm run check:release --prefix desktop` verifies app/installer signatures and acceptance against the exact artifact checksum. It deliberately rejects the current unsigned prototype.

Explicit persistent apps: **Settings → Desktop actions → Open project in another app** reviews an absolute `.exe` path and passes the project folder as one argument. Rust launches it outside the backend Job Object. Other applications launched by agent tools still end with Relay; existing unrelated processes are unaffected.

The package includes the opt-in phone listener and local QR generator. It includes the opt-in PhoneBox status feed (`integrations/phonebox/push.mjs`, `feed.mjs` and the importable page file) and excludes the PhoneBox page builder, Dots backend modules and standalone Studio entry files; browser builds retain their optional features. Dependency notices are in `desktop/notices/` and bundled resources. WebView2's installer pin/signature and generated NSIS input are checked in the build; installed Evergreen updates remain managed by Microsoft.

### Phone access on the same Wi-Fi

Open **Settings → Phone access**, select the PC's private network adapter, and turn access on. Scan the QR code with the phone camera and tap **Connect**. The QR is generated locally; its one-use invitation expires after 30 minutes. One browser is remembered, and pairing another replaces it. **Forget paired phone** revokes its session and outstanding invitation immediately. **Turn off phone access** closes the LAN listener; enabling again keeps the remembered browser unless forgotten.

The LAN port (default 4318) persists separately from the Rust host's ephemeral loopback port. Relay retries when Wi-Fi returns, and follows address changes on the selected adapter. If DHCP changes the address, use the new link in Settings; the phone's browser storage is tied to the old origin. A DHCP reservation keeps links and drafts stable. Port conflicts and missing adapters appear in Settings. Windows Firewall must allow the packaged Node runtime on private networks, and Wi-Fi client isolation must be off. Relay does not change firewall rules automatically.

The phone opens with a compact team strip and full conversation controls: projects/sessions, tasks, replies, questions, permissions, progress, Stop and Retry. Drafts and navigation remain local to each device. Pending message submissions retain their request ID and target across reloads, so a retry after a lost response does not enqueue a second task. PC-only APIs are denied by a server-side allowlist, including agent setup/sign-in, native folder selection/application launching, imports, restarts and pairing management. The desktop draft backup endpoint is inaccessible to phones.

Use trusted Wi-Fi: transport is local HTTP. Keep the PC awake and Relay running; closing its main window leaves the existing tray host running. Quitting Relay or sleeping the PC interrupts access. The phone shows reconnecting/revoked states and preserves unsent text. Phone access is separate from ntfy **Phone alerts**.

Automated checks: `node --test test/phone-access.test.mjs test/phone.test.mjs`, then `node desktop/stage.mjs`, `node desktop/package-check.mjs`, and `node desktop/phone-browser-check.mjs`. The browser check uses the real Rust host, staged Node/resources and headless Chrome over the LAN at 390px, with disposable data and dispatch held. Evidence is under `desktop/evidence/phone-access/`. Physical iOS/Android pairing, actual Wi-Fi loss/sleep, tray access and firewall behavior still need device acceptance.

No additional installation is required from the user to continue development. Do not take desktop control while the user's restriction remains in effect.
