# Relay Desktop for Windows

The Rust supervisor has a Tauri desktop app and an unsigned NSIS installer prototype. It bundles a private Node runtime and the existing JavaScript backend/interface. Setup terminal launchers, explicit persistent-app launch, draft recovery across ports and package exclusions are implemented. **Release acceptance is still incomplete:** signing needs a release identity, Claude is currently usage-limited, and native/clean-machine tests have not been completed.

Read `HANDOFF.md` for Claude's current handoff and `RELEASE-CHECKLIST.md` for exact external acceptance steps. No desktop control, visible setup window or installation was performed this round. The live Relay on 4317 is untouched.

## Implemented

- Native Tauri window; first-run project-folder picker, startup progress and retryable startup/crash errors.
- Data defaults to `%LOCALAPPDATA%\Relay`; absolute `RELAY_DATA_DIR` overrides it. The installer uses `%LOCALAPPDATA%\Relay Desktop`, separate from conversations. The chosen folder seeds a new database; in-app project controls manage later projects.
- Second app launch activates the existing window. The OS data lock also prevents duplicate backend ownership. Tauri's activation is Windows-session-scoped; cross-session activation has not been tested.
- Private Node **26.14.0 x64**, checked against a pinned SHA-256 and tested with `node:sqlite`. Its license is shipped and hash checked. npm, Git and agent CLIs are not supplied.
- An OS-assigned loopback port is remembered across launches. If occupied, a new port is chosen without contacting its occupant. UI drafts/preferences are mirrored atomically to the data folder and restored before the composer initializes on a new origin. In-app restart and main-window close flush outstanding edits; failures keep the window open. Existing pre-migration browser data needs a visit on its original origin before it can be mirrored.
- Restart preserves the URL and data lock. Unexpected exits show a recovery shell. Closing during startup cancels promptly; shutdown allows three seconds before terminating the owned process tree. A Windows Job Object removes backend descendants if the host crashes.
- Backend token, Host and Origin checks stay in force. Main-window navigation is limited to the owned origin; HTTP(S) popup links open in the normal browser. No native capability is granted to the HTTP page. Setup commands separately validate the local window and origin.
- Desktop startup suppresses detached Studio, automatic browser opening and the saved phone listener. In-app Studio and optional ntfy alerts remain available.
- Desktop routes reject PhoneBox checks, Dots previews and the standalone viewer. Their built-in connection entries and Dots controls are hidden; standalone viewer entry files are omitted from the package. The browser version retains its existing features.
- Settings → Agent setup discovers installed programs, saves manual executable paths and checks version/sign-in on request. Checks and actual tasks use the same resolver. A saved program that goes missing is reported instead of silently replaced. Auth output is not stored; locally detected sign-in does not verify network, model access or project tools. Blank desktop model settings use CLI defaults.
- Each agent has an install/sign-in guide with copyable PowerShell commands. Sign-in uses the selected program, including the private runtime for npm shims. Copying never runs a command. Windows tools checks report PowerShell, Git and optional Git Bash separately; they do not install software, launch providers or validate provider shell configuration. Desktop also offers reviewed terminal launch, cancellation and recheck after sign-in. Opening Settings never installs anything.
- Explicit staging excludes `.relay`, attachments, agent homes, tests, development screenshots and credentials. A hash manifest and import audit check the payload.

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

Repeat supervisor checks with absolute `RELAY_CHECK_APP` pointing at `desktop/resources/app` and `RELAY_CHECK_NODE` at `desktop/resources/runtime/node.exe` to check the packaged backend. The native check uses hidden WebView windows in debug-only check mode, a throwaway project and HTTP; no UI inputs or providers. Do not run it while another Relay Desktop instance is open. Run checks sequentially with staging/builds.

`check.mjs`: fifteen checks covering real backend startup/authentication, saved agent selection/probes/launch/persistence, desktop feature gates and retained test alerts, duplicate hosts, occupied ports, restart, shutdown, crash containment, failed/pending startup and bootstrap ordering. No native windows are opened.

`node desktop/agent-setup-browser-check.mjs`: 28 headless Chrome interface checks using disposable data and a stand-in CLI. Opens no visible windows and saves screenshots in `desktop/evidence/agent-setup-ui/`. No real provider is contacted; clipboard writes are mocked and never reach the Windows clipboard.

`app-check.mjs`: Tauri event loop/window construction, packaged runtime, persisted origin, second-instance exit, backend restart, crash cleanup, occupied-port fallback and retryable startup errors. This does not establish visual correctness or folder-picker completion.

## Supervisor-only usage

```powershell
desktop/target/debug/relay-desktop-host.exe --node 'C:\Program Files\nodejs\node.exe' --app-root 'D:\path\to\Relay' --data-dir 'D:\temp\Relay-host-data' --project-dir 'D:\path\to\project'
```

The host emits a JSON ready event. Send `stop` on stdin, close stdin or press Ctrl+C to shut down. Bootstrap waits for Job Object assignment before importing Relay. Paths are arguments, never composed shell commands. Exit-code-75 restarts are capped at 20.

## Release status

See `RELEASE-CHECKLIST.md` and `acceptance.json`. No signing certificate was supplied. A real Codex smoke request passed; Claude hit its weekly usage limit. Interactive provider onboarding, successful two-agent lifecycle checks, native window/folder-picker behavior, clean Windows installation/upgrade/uninstall and network/phone acceptance remain pending.

`npm run build:signed --prefix desktop` requires `RELAY_SIGN_THUMBPRINT` and `RELAY_SIGN_TIMESTAMP` for an already installed signing identity. `npm run check:release --prefix desktop` verifies app/installer signatures and acceptance against the exact artifact checksum. It deliberately rejects the current unsigned prototype.

Explicit persistent apps: **Settings → Desktop actions → Open project in another app** reviews an absolute `.exe` path and passes the project folder as one argument. Rust launches it outside the backend Job Object. Other applications launched by agent tools still end with Relay; existing unrelated processes are unaffected.

The package excludes PhoneBox, Dots backend modules, the phone listener and standalone Studio entry files; browser builds retain their optional features. Dependency notices are in `desktop/notices/` and bundled resources. WebView2's installer pin/signature and generated NSIS input are checked in the build; installed Evergreen updates remain managed by Microsoft.

No additional installation is required from the user to continue development. Do not take desktop control while the user's restriction remains in effect.
