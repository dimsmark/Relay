# Desktop release acceptance

The development work can run in the background. The user still prohibits desktop control. Do not install Relay, open setup/sign-in terminals, change accounts, activate native windows or run this checklist interactively on their current desktop until that constraint changes.

## Current result, 2026-12-07

- Setup launch/review/cancel/recheck controls are implemented. Tests use a hidden stand-in process and mocked browser launches; no real installer or login was started.
- Explicit **Settings → Desktop actions → Open project in another app** uses Rust to start the chosen `.exe` outside the backend Job Object. It passes the project directory as one argument. That application survives normal shutdown and host crash. Arbitrary apps launched by agent tools remain owned by Relay; they must use this explicit user action if they should outlive Relay. No global breakaway permission was enabled.
- Local UI drafts/preferences are mirrored into `desktop-ui-state.json` in the data folder, restored before the composer initializes, and flushed before in-app restart/native main-window close. Origin changes and deletion tombstones have headless coverage. The native close event hookup compiles but still needs native acceptance.
- Dots/phone/standalone-viewer implementation files are physically absent from staging. Of PhoneBox, only the opt-in status feed and the importable page file ship (`desktop/package-check.mjs` allows exactly three files). Browser Relay retains its optional modules. Phone alerts and in-app Studio remain.
- Notices for 270 locked Rust dependencies, Node's existing bundled license and Three.js's existing notice are included. Some upstream crates omit their workspace license; those texts are fetched from the crate's recorded upstream commit. MPL text comes from Mozilla, with exact corresponding-source URLs in the inventory. A human distribution-notice review is still recorded as pending.
- WebView2's standalone installer is SHA-256 pinned and verified as Microsoft-signed. After packaging, the generated NSIS file must reference that exact cache file. The installed Evergreen runtime continues receiving Microsoft updates; the installer file version is not the browser engine version.
- Both installed CLIs report local sign-in. A real read-only Codex request returned the expected reply. Claude returned its weekly-usage-limit error. This does not establish successful collaboration or real-provider shutdown.
- Signing support is prepared, but **no signing identity was supplied and this installer is unsigned**. No self-signed substitute was created. Clean-machine installation has not been run.

## Build and release commands

```powershell
npm run build --prefix desktop
node desktop/package-check.mjs
node desktop/webview-check.mjs --installer
```

The build prepares dependency notices, stages an explicit file list, verifies the pinned WebView2 file, runs Tauri, audits resources and checks the actual installer input. If Microsoft's selected offline installer changes, packaging fails the final check; review its signature/version and update `webview-runtime.json` deliberately. Do not silently accept new bytes.

For a signed candidate, configure an already installed code-signing identity and its provider's timestamp service. These are public identity/settings, not a private key or password:

```powershell
$env:RELAY_SIGN_THUMBPRINT = '<40-character certificate thumbprint>'
$env:RELAY_SIGN_TIMESTAMP = '<timestamp service URL from your signing provider>'
npm run build:signed --prefix desktop
```

This signs through Tauri's Windows signing configuration, then requires valid Authenticode signatures on both the app and installer. The certificate/private key setup and successful signing are not tested here. Do not commit private keys or credentials.

`acceptance.json` deliberately contains pending results. After performing the tests below on the exact candidate, record its SHA-256 and the actual results, keeping evidence. `npm run check:release --prefix desktop` rejects unsigned binaries, an unmatched installer checksum or any pending required check. An ordinary prototype build does not assert release readiness.

## Interactive and clean-machine checks still required

Use a disposable Windows account/VM or a separate test PC, not the user's busy desktop. Preserve the current machine's accounts and running Relay on port 4317.

1. **Native controls:** first-run folder picker (cancel and choose), long/Unicode paths, startup failure/retry, keyboard focus/Escape, main-window close with a last-keystroke draft, disk-save failure keeping the window open, and second-instance activation. Restart with the remembered port occupied; open each prior session's draft and confirm quotes, attachment references and Studio preferences. Existing pre-migration browser data needs one successful run on its old origin to copy it; the app cannot read another origin's inaccessible browser storage retroactively.
2. **Real onboarding:** on a clean account, use the displayed command confirmation to install each missing agent, cancel during download, retry a failed install, sign in through the provider's own terminal/browser and confirm status rechecks. Test a saved path containing spaces, stale saved paths and npm shims. Cancellation stops owned processes but cannot undo completed installation or authentication. Relay never stores terminal output.
3. **Real agent lifecycle:** after Claude's allowance is available, run a small Work together task in a disposable project. Exercise steering, roles/models, stop/archive/delete, backend restart and host crash. Confirm owned provider workers exit; an editor opened using Desktop actions and a pre-existing unrelated editor remain open. Stand-in workers currently cover containment; local sign-in alone is not this acceptance.
4. **Offline install:** start with no system Node/developer tools and no WebView2, disconnect networking, install the signed candidate and open Relay. Confirm app/data separation, local history/settings, no unexpected elevation and graceful missing-agent messages. Installers/auth need connectivity separately.
5. **Upgrade/uninstall:** create conversations, team settings, UI drafts and preferred images, close Relay, upgrade, then uninstall. Verify `%LOCALAPPDATA%\Relay` and project files are preserved; reinstall and reopen. Inspect the generated NSIS uninstall scope as well as doing the actual test.
6. **Network behavior:** capture idle startup/navigation traffic and listening sockets. No phone/Studio LAN listener or PhoneBox polling should occur while Settings → “Send status to PhoneBox” is off (the default); with it on, expect loopback requests to PhoneBox on port 8765 only. Relay's own update check is expected: one HTTPS request to the GitHub release feed about 30 seconds after opening and every six hours, plus the installer download when a newer version exists; none with Settings → Updates → “Check for updates automatically” off. Distinguish Microsoft WebView2 update traffic, deliberately loaded remote images, provider traffic and configured ntfy traffic from Relay's own actions. Exercise optional phone alerts on a real subscribed phone; a local test receiver only establishes request delivery.
7. **Distribution:** review license inventory/source links and Microsoft redistribution terms, verify signing publisher/timestamp, then record this candidate's results and checksum in `acceptance.json`.

## Repeatable checks without desktop control

```powershell
node desktop/check.mjs
node desktop/agent-setup-browser-check.mjs
cargo clippy --locked --manifest-path desktop/Cargo.toml --all-targets -- -D warnings
cargo clippy --locked --manifest-path desktop/app/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path desktop/app/Cargo.toml
```

`node desktop/real-agent-check.mjs --run` is an **opt-in paid-provider smoke check**: two tiny read-only requests in a temporary project. It does not install/login or use desktop controls. It must not run automatically in the normal test suite or build. Claude's current limit prevents a successful result for that agent. Never switch accounts or models to bypass a limit as part of this check.

References: [Codex commands](https://learn.chatgpt.com/docs/developer-commands?surface=cli), [Claude setup](https://code.claude.com/docs/en/setup), [Tauri signing](https://v2.tauri.app/distribute/sign/windows/), [Microsoft runtime distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution).
