# Relay Desktop for Windows

Relay Desktop wraps the local Relay backend in a Tauri window. It bundles Node.js and WebView2, manages the backend process, and stores conversations separately from the installation.

For normal use, [download the latest Windows release](https://github.com/dimsmark/Relay/releases/latest) and follow the [getting-started guide](../README.md#get-started). This page covers development and packaging.

## Build locally

Use Windows x64, Node/npm, Rust with the MSVC toolchain, and the Windows C++ build tools.

```powershell
npm ci --prefix desktop
npm run build --prefix desktop
```

The installer appears in `desktop/app/target/release/bundle/nsis/` as `Relay Desktop_<version>_x64-setup.exe`. Version comes from `desktop/app/tauri.conf.json`. Building downloads pinned runtime components and dependencies, reusing the local cache. Git and provider CLIs are not bundled.

A local build does not publish a GitHub release or install it. Use the [publishing guide](PUBLISHING.md) when a release is requested. OTA signatures and Windows code signing are separate: current OTA downloads are signed with Relay's update key; the Windows installer does not have an Authenticode publisher certificate.

## Development and data

```powershell
$env:RELAY_DATA_DIR = Join-Path $env:TEMP 'relay-desktop-dev'
npm run dev --prefix desktop
```

Use disposable data. Do not stage resources while a test or development app is using them.

| Location | Contents |
| --- | --- |
| `%LOCALAPPDATA%\Relay` | Default application data, conversations, settings, backups, and desktop state |
| `%LOCALAPPDATA%\Relay Desktop` | Installed program, separate from user data |
| `desktop/resources/` | Generated, allowlisted package inputs |
| `desktop/evidence/` | Local verification records; ignored by Git |

Closing the window hides Relay in the tray while work continues. **Quit Relay** saves drafts and stops the app. A second launch activates the existing window. The native host supervises the backend and owns its child-process tree.

## Packaging and checks

Application modules live under `src/`, while `server.mjs` remains the backend entry point. `stage.mjs` explicitly lists each packaged file; relative imports must resolve inside the staged output. Local databases, uploads, tests, and development records are excluded.

```powershell
npm test
node desktop/stage.mjs
node desktop/package-check.mjs
node desktop/usability-browser-check.mjs
node desktop/update-browser-check.mjs
cargo test --locked --manifest-path desktop/app/Cargo.toml
```

Set `RELAY_CHECK_APP` to the absolute path of `desktop/resources/app` to run browser checks against staged files. Use a clean environment: inherited `RELAY_*` variables from an installed app can point test processes at its data or host. `buildEnvironment()` in `publish.mjs` provides the release checks' environment filtering.

Other checks cover onboarding, project management, PhoneBox, phone access, and native updater downloads. Tests using simulated providers don't establish real-provider or physical-phone acceptance. See [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md) for the stricter Windows publisher-signing and clean-machine acceptance checklist; it is separate from publishing an OTA-signed release.

## In-app updates

**Settings → Updates** uses the native Tauri updater and the public GitHub `latest.json` feed. Automatic checks download updates in the background; installation waits for the user's choice.

Before handing off installation, the backend pauses new starts, confirms draft saving, and backs up SQLite. A failed draft acknowledgement cancels installation. The updater's pause cannot be cleared by ordinary Resume. When using **Update when agents finish**, work arriving during preparation cancels that idle installation attempt.

The app keeps a pending-update record and a previous installer for recovery. On a failed startup after updating, the failure screen can offer database restoration and reinstallation of the previous version. See `src/platform/app-update.mjs` and `desktop/app/src/main.rs`.

Release creation is documented in [PUBLISHING.md](PUBLISHING.md). Keep the private signing key outside the repository and back it up securely. Never include it in screenshots, logs, source archives, or installers.

## Phone and Studio

**Settings → Phone access** pairs a browser on trusted local Wi-Fi. The invitation expires, pairing another browser replaces the previous one, and **Forget paired phone** revokes it. Phone requests cannot use desktop-only setup, installation, import, or restart endpoints. Keep the PC awake; access uses local HTTP.

The desktop package also includes an optional **PhoneBox status widget** feed, off by default. The separate 3D Studio viewer is a source-side service and isn't bundled in the desktop installer. See [Studio viewer and PhoneBox](../docs/studio-widget.md).

## Native boundaries

The main UI is served from the supervised loopback origin and has no native Tauri permissions. Backend requests reach the native host through the private bootstrap protocol. Token, Host, and Origin checks remain in force. External HTTP(S) links open in the normal browser.

Setup terminals and explicitly requested external applications use dedicated launch paths. Ordinary processes started by agents remain owned by Relay's backend process tree.
