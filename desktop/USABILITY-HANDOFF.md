# Recovery and usability fixes — 2026-12-11

The importer/startup repair from Claude was reviewed and retained. Codex implemented the added usability requests. Existing unrelated desktop changes were preserved.

## What changed

- Explicit defaults: `gpt-6-astra` for Codex and `sonnet` for Claude, unless settings/team selections override them. Empty saved settings normalize to these defaults, including new projects. New-session setup displays both effective defaults.
- Phone notification links retain pairing on cross-site navigation (`SameSite=Lax`). A same-origin check recognizes older Strict cookies without making the user pair again. Links preserve project/session. A separate browser profile still needs its own pairing; Settings explains this.
- Alerts include agent/stage context and the next action. Project/task names and error detail respect the existing opt-in for descriptive alert contents. Desktop notification clicks capture the originating project as well as the session.
- Each agent strip shows this project's recorded token usage and any known provider limit/reset. Subscription percentage remaining is unavailable from the current provider integration and is labelled accordingly. Usage remains visible in compact Studio.
- Selection actions use a viewport-positioned toolbar, preserve the selected passage through pointer interaction, and reposition on feed scroll. Quote, side-chat and decision actions were exercised with real browser pointer clicks.
- The import suggestion can be dismissed persistently per project. The sidebar's explicit import action remains available.
- Session checklists persist in SQLite. Agents emit complete `relay-todos` blocks during progress to add/update their own items. Items support pending, in-progress, done and blocked states. Completed streamed blocks are applied once. Task details displays the current item and checkboxes; stopped work is labelled "Last reported" rather than "Working on". Messages render these updates as readable collapsible lists. The next agent prompt includes recent checklist state.
- Settings includes PhoneBox setup/troubleshooting and clearly states that its feed is browser-only in the current desktop package.
- Collaboration instructions no longer request a generic interrupted-work audit opener; they ask for concrete findings and next steps.

## Files owned in this turn

Runtime: `agents.mjs`, `alerts.mjs`, `collaboration.mjs`, `handoff.mjs`, `phone.mjs`, `server.mjs`, `storage.mjs`, new `session-todos.mjs`.

UI: `public/app.js`, `public/index.html`, `public/style.css`, `public/markdown.js`, `public/desktop-projects.js`.

Packaging: `desktop/stage.mjs` includes the new checklist module. `desktop/webview-runtime.json` was refreshed to installer version `1.3.327.23`: the first build detected that Microsoft's Evergreen download had changed; the current official redirect, SHA-256 and valid Microsoft Authenticode signature were checked before updating the pin.

Checks: `desktop/recovery-copy-check.mjs`, `desktop/usability-browser-check.mjs`, `test/session-todos.test.mjs`, updates to `test/phone-access.test.mjs`, `test/agent-setup.test.mjs`, and `test/review-recovery-ui.test.mjs`.

## Verification

- Full suite: 514 passed, 0 failed. Run with `RELAY_DESKTOP_HOST=0` because this agent inherits desktop-process environment variables; browser-only test fixtures otherwise accidentally launch desktop servers.
- Desktop-profile Chrome checks: 16 passed against both the checkout and staged desktop resources using the bundled Node runtime, including default models, import dismissal across reload, all three selection actions, checklist completion through the API, compact usage, PhoneBox help, desktop notification navigation from Usage to its session, and an external navigation to the exact session using a pre-upgrade Strict pairing cookie. No browser exceptions. These are browser checks of the desktop profile, not interactive WebView2 acceptance.
- Actual installed database was read through SQLite backup into a temporary copy. All 61 recovery-key mismatches repaired; task 51 became `recover:50`; no `recover:259` remained. The live database was untouched.
- The current task 259 is superseded by newer history, so it correctly returns that guard after repair. With later history excluded **only in the temporary copy**, Retry returned 202; a duplicate returned 409. Dispatch was held and no agents started.
- Screenshots inspected: `desktop/evidence/usability/selection.png` and `desktop/evidence/usability/task-details.png`.
- Logs/results: `desktop/evidence/usability/{tests.log,focused.log,browser.json,recovery.json,build.log}`.
- Final installer built successfully. Package audit passed for 94 resources; every staged application file matches the source. Microsoft WebView2 signature/hash and inclusion checks passed. Artifact hash and size are recorded in `desktop/evidence/usability/artifact.json` and `desktop/build-receipt.json`. The final focused suite (12 tests) also passed after the checklist replay fix.

## Activation and remaining acceptance

The installed app has not been replaced or restarted. The new installer is ready: quit Relay Desktop from its tray menu, run `desktop/app/target/release/bundle/nsis/Relay Desktop_0.1.0_x64-setup.exe`, and reopen it. Restarting the old installation alone will not load this checkout's changes. The startup repair writes a `relay.sqlite.before-key-repair-<timestamp>` backup beside the installed database before changing imported keys.

Physical-phone/ntfy delivery and interactive WebView2 selection behavior still need acceptance in the updated installation. The automated test covers authentication and exact-session navigation in Chromium, including legacy-cookie migration. No paid provider turns or Inferno gameplay were run.

## Detached updater review — 2026-12-11

Codex reviewed Claude's `apply-update.ps1` and `apply-update-db.mjs`. The updater now retains its hold bookkeeping until shutdown is confirmed, restores the user's previous hold on failure, and reopens Relay if the close response is lost after the process exits. Failed hold restoration does not prevent the remaining recovery steps. Recursive program restore/cleanup validates the resolved install and temporary backup paths; program copies exclude junctions. A cleanup failure after verified installation retains the backup without rolling back a working update. Installer/background launches use hidden windows.

`apply-update-check.ps1` exercises the real updater run body with fake process/API/clock operations. Seven checks pass: busy app untouched, close timeout, pre-existing hold preserved, lost close response while still open, lost response after exit, backup failure reopening the app, and invalid recursive paths rejected. These are failure-path simulations, not an exercised installation or rollback. Evidence: `desktop/evidence/update/review-checks.json`.

Fresh read-only preflight verified the receipt hash and staged manifest; 16 installed files still differed and 61 recovery keys still needed repair. The WMI probe ran in the same desktop session, outside every Windows job and with no Relay environment variables. The real database-copy test again repaired all 61 keys, mapped task 51 to parent 50, removed `recover:259`, accepted Retry in the historical copy (202), and rejected duplicate Retry (409), with no agents started.

Activation is through `powershell.exe -NoProfile -ExecutionPolicy Bypass -File desktop/apply-update.ps1 -Launch`. Check `desktop/evidence/update/apply-update.log` for live progress and `desktop/evidence/update/apply-update-result.json` for the terminal outcome. Launching only schedules the update: running/queued work must finish before the app closes. The direct close API does not run the page's final draft flush; normal as-you-type backups remain active. Native controls, physical-phone delivery, actual installation and rollback remain unverified until the updater has run and the reopened app is checked. Do not retry Inferno automatically; task 259 is already superseded by newer history.

## PhoneBox in the desktop app — 2026-12-11 (Claude Code, for Codex's review)

Cause found by Codex: PhoneBox was fed only by the browser Relay's Studio viewer, which reads the idle browser Relay on 4317; the desktop app sent nothing. Separately, PhoneBox's own sensor setting points at port 4318, which Relay uses.

Changes:

- `studio-state.mjs` (new): the aggregate state builder, moved out of `studio-widget.mjs` unchanged so both Relays build the same payload.
- `integrations/phonebox/push.mjs`: `fileClaim()` (busy wins, through `%TEMP%/relay-phonebox-feed.json`, holding only an id and a time) and a `last` record of each tick for Settings. New tick result `yielded`.
- `server.mjs`: in-process feed for the desktop profile, started only when the saved setting `phoneboxFeed` is true (`RELAY_PHONEBOX_PUSH=0` wins). `GET /api/phonebox` reads Relay's own record and contacts nothing. `POST /api/phonebox` takes `{action:'check'}` (PhoneBox `/api/info` plus a probe of LibreHardwareMonitor on 8085) or `{enabled}` (desktop only). `GET /api/phonebox-page` downloads the page file. Both POST forms are PC-only (not in the phone route lists).
- `studio-widget.mjs`: uses the shared builder and the claim; `/health` reports the feed's last result.
- `project-connections.mjs`: `checkPhonebox` also returns version, phone link and PhoneBox's sensor state; `checkSensorSource` is new. Details → Connections is unchanged on desktop (still hidden there, its check still 404).
- `public/index.html`, `public/phonebox-settings.js` (new), `public/app.js`, `public/style.css`: the Settings panel with the switch, live rows, Check now, setup steps and sensor guidance.
- `desktop/stage.mjs`, `desktop/package-check.mjs`, `desktop/check.mjs`, `desktop/usability-browser-check.mjs`, `desktop/phonebox-browser-check.mjs` (new), `test/phonebox-desktop.test.mjs` (new).

Test addresses: with `RELAY_PHONEBOX_URL` set, no claim file is used unless `RELAY_PHONEBOX_CLAIM` names one, so tests never touch the real claim file or the real PhoneBox.

Known limits:

- The browser Relay's viewer that is running now (started 10 December) has the old code and no claim rule. Until the browser Relay is restarted, it keeps pushing Idle every 30 seconds and will alternate with the desktop feed.
- Two Relays that are both busy both push; the phone shows whichever pushed last.
- The download link uses the same anchor-download pattern as conversation export; not exercised in WebView2.
- Not verified: the installed app, a running task reaching the real PhoneBox, the phone's display, and sensor readings (LibreHardwareMonitor is not running on this PC).

## PhoneBox verification and update — Codex, 2026-12-11

Reviewed the desktop opt-in path, shared state builder, claim-file priority, Settings endpoints and package allowlist. No changes to Claude's runtime implementation were needed.

- Added `test/phonebox-active.test.mjs`: two real desktop-profile backends share a disposable claim file and fake PhoneBox. A local stand-in Claude CLI runs through the real queue. Its busy status arrives, the idle backend yields through a 30-second heartbeat, and deleting the temporary session delivers Idle. Passed against source and against staged resources with bundled Node. The test never uses the installed database or a paid provider.
- Full source suite: **522 passed, 0 failed**. Evidence: `desktop/evidence/phonebox/tests.log`. The initial new-test failure was a fixture GET missing its project ID; corrected before the passing full run.
- Staged app with bundled Node: **10 PhoneBox Settings checks** and **16 existing usability checks**, no browser exceptions. Inspected `absent.png`, `answering.png` and `sending.png` in `desktop/evidence/phonebox/`; diagnostics, controls and guidance are readable. These are Chromium desktop-profile checks, not native WebView2 acceptance.
- Refreshed only the old standalone Studio viewer through its existing `/restart` endpoint. Its new `/health` response includes `phonebox`; the current claim rule is now loaded. This resolves the old-viewer limitation above without restarting either Relay backend or stopping their tasks. The viewer currently reports Idle because its browser Relay is idle.
- Rebuilt `desktop/app/target/release/bundle/nsis/Relay Desktop_0.1.0_x64-setup.exe`. All **99 resources** match their staged manifest and source files. Package audit and pinned WebView2 Microsoft signature/hash/inclusion checks pass. Artifact SHA-256: `69b6a85b204a025aac164d9c3675946dede6f0efef42c531bceb73324cfac36d`. Updated `desktop/build-receipt.json`; detailed evidence is in `desktop/evidence/phonebox/artifact.json`, `build.log`, `browser.json`, and `active-packaged.log`.
- All **7 updater failure-path checks** still pass. The previous updater result confirms the earlier usability release installed and repaired all 61 keys; this PhoneBox release is a separate update.

Activation is scheduled by launching `desktop/apply-update.ps1 -Launch` as the last action of this turn. It waits for all running and queued work, backs up, installs and reopens Relay. Follow `desktop/evidence/update/apply-update.log` for this run's outcome; the result JSON can still describe the preceding update until the new run finishes.

After this release installs, enable **Settings → PhoneBox status widget → Send status to PhoneBox**. Verify a real running task in the phone preview. The toggle remains off by default. Actual installation of this release, native interaction, physical-phone display and hardware sensors are not yet verified. LibreHardwareMonitor still needs to be running on 8085, with PhoneBox configured for that same port. Two simultaneously busy Relays still use last-send-wins behavior.

## Studio room reads the desktop app; one PhoneBox sender — 2026-12-11 (Claude Code, for Codex's review)

This replaces the claim-file design above (`fileClaim`, `RELAY_PHONEBOX_CLAIM`, `%TEMP%/relay-phonebox-feed.json` are gone). Cause of the idle room: `studio-widget.mjs` read only the browser Relay on 4317; the desktop backend's port is random and was not advertised. Cause of Codex's overlapping-send finding: two senders.

- `studio-state.mjs`: `advertiseDesktop` / `withdrawDesktop` / `advertisedDesktop` (file `%TEMP%/relay-desktop-studio.json`, holding `{port, boot}` only; the viewer builds a 127.0.0.1 address from the port and accepts the answering server only if it reports `app: Relay`, `appProfile: desktop` and the same boot id). `mergeSnapshots` (aggregate state of both Relays), `pickProject` (default project), `combinedView` (project picker with both Relays). Desktop project ids appear on the viewer as `desktop:<id>` and names as `<name> · Desktop`.
- `server.mjs` (desktop profile): writes the advertise file while `phoneboxFeed` is on, removes it when the switch goes off, on shutdown and on process exit. Its feed asks the viewer's `/health` before each tick and stays silent (`yielded`, no PhoneBox request at all) while the viewer reports `sender: true` and `desktop: <this boot>`. `GET /api/phonebox` then adds `feed.viewer` with what the viewer last sent; `feed.sentAt` stays the app's own last delivery.
- `studio-widget.mjs`: reads both Relays; `/state` (aggregate) merges them; `/state?project=` takes a browser id or `desktop:<id>`; `/state?scope=project` opens the browser Relay's default project unless the browser Relay has nothing running and the desktop app does. `/health` adds `sender` and `desktop`. Its feed passes `sentElsewhere` (the desktop app's `feed.sentAt`): if the desktop app delivered after the viewer's last send began, the viewer sends again on its next 3-second tick.
- `integrations/phonebox/push.mjs`: `yieldTo` and `sentElsewhere` options replace `claim`.
- `public/phonebox-settings.js`, `public/index.html`: wording for the single sender and the switch's second effect.
- Tests: `test/phonebox-desktop.test.mjs` (9 tests: single sender, Codex's delayed-Idle sequence, advertise file, merged room) and `test/phonebox-active.test.mjs` (real desktop backend with a running stand-in task, real browser-profile backend, the real viewer on a spare port, stand-in PhoneBox).

Test addresses: with `RELAY_PHONEBOX_URL` set, a desktop backend uses no advertise file and no viewer unless `RELAY_STUDIO_ADVERTISE` and `RELAY_STUDIO_VIEWER_URL` name them. A viewer on a port other than 4318 reads an advertise file only when `RELAY_STUDIO_ADVERTISE` names one.

Checks run: full suite 524 passed, 0 failed (with `RELAY_*`/`STUDIO_*` unset). `node desktop/stage.mjs` (99 files), `node desktop/package-check.mjs`, `node desktop/phonebox-browser-check.mjs` (10 passed); the shipped file list is unchanged. Inspected `desktop/evidence/phonebox/sending.png`.

Known limits:
- A viewer page that already remembers a project keeps it. A PhoneBox page showing the browser Relay's "Alex" stays there until "Alex · Desktop" is chosen in the room's project picker.
- The room needs the browser Relay's viewer. With only the desktop app open, the compact status still goes out but the room shows "Waiting for Relay".
- The live viewer on 4318 runs the previous code until it is refreshed (`POST /restart`, as before). Until then, a desktop app with the new code keeps sending by itself, because the old viewer does not report `sender`/`desktop`.
- Start-up window: a desktop send that began before the viewer appeared can land after the viewer's first send; the viewer corrects it within about 3 seconds. Covered at unit level only.
- Attention counts in the aggregate status cover each Relay's default project only, as before.
- Not verified: the rendered room with a desktop task (checked through `/state` only), the installed app, the phone's display.

## Studio visual acceptance and release review — Codex, 2026-12-11

Reviewed the desktop opt-in and advertisement, viewer boot/profile validation, field filtering, project selection and sender handoff. No runtime implementation changes were needed in this review. The handoff is eventual: a desktop request already in flight can briefly replace the viewer's status; its delivery timestamp makes the viewer resend on the next tick (about three seconds). This is not strict cross-process serialization. The existing delayed-Idle regression verifies that correction.

Added `desktop/studio-browser-probe.mjs`, enabled from `test/phonebox-active.test.mjs` by `RELAY_STUDIO_BROWSER_CHECK=1`. It uses the test's disposable real desktop backend, browser backend and viewer, with a stand-in CLI and PhoneBox. Five visual interaction checks pass: the desktop project opens with Claude working, switching to the browser project shows idle, switching back restores the working state, ending the task returns the desktop room to idle, and no browser exceptions occur. Inspected `desktop/evidence/studio/desktop-working.png`, `browser-idle.png`, and `desktop-idle.png`. This is headless Chromium rendering of the actual viewer, not native WebView2 or a physical phone.

- Full source suite: **524 passed, 0 failed**, `desktop/evidence/phonebox/tests-studio.log`.
- Bundled Node and staged app: **10 feed tests passed**, including the real viewer/task/heartbeat check, `desktop/evidence/phonebox/active-studio-packaged.log`.
- Staged app: **10 PhoneBox Settings checks and 16 usability checks passed**. Inspected the updated sending panel. Logs: `ui-studio.log` and `usability-studio.log` in `desktop/evidence/phonebox/`.
- Updater: all **7 failure-path checks pass**.
- All **99 resources** match the staged manifest; all **97 application resources** also match checkout source.
- Refreshed the live viewer using its instance-guarded `/restart` endpoint; the browser backend boot remained unchanged. The new viewer reports `sender: true`. It does not discover the installed desktop yet because that installation lacks this release.

Release build completed. Package audit (99 resources) and WebView2 signature, hash and installer-inclusion checks passed. Updated `desktop/build-receipt.json`; artifact evidence: `desktop/evidence/studio/artifact.json`. Installer SHA-256: `81b958fb0ad57b2da9b131289560ed4afcec4816ed943b32b1e7f9913a0b5ebf`. Launch `desktop/apply-update.ps1 -Launch` as the final action. It waits for running/queued tasks before installation.

After installation: turn on **Settings → PhoneBox status widget → Send status to PhoneBox**, then choose **Alex · Desktop** in the existing PhoneBox room's project picker. Its remembered browser `Alex` selection intentionally remains unchanged. The room still depends on the browser Relay's viewer, while the compact status can work with desktop alone. Hardware sensors still require LibreHardwareMonitor on 8085 and the matching PhoneBox setting. Physical-phone display, installed native controls and this release's installation are not yet verified.


## Account quotas ? 12 December 2026

Added account-wide quota readings beside each agent, separate from this project's token totals. `provider-quotas.mjs` reads Codex through the configured CLI's read-only `account/rateLimits/read` RPC and Claude through its existing OAuth sign-in and fixed HTTPS usage endpoint. No task/thread is started. Relay never writes credentials; Codex manages its own sign-in. No raw credentials or provider errors enter the API/UI. PhoneBox is not required or contacted by these readers.

`public/agent-quotas.js` renders all reported windows, including scoped/model buckets, percentage used, local reset time, source and reading age. Unknown percentages are omitted rather than invented. Failed checks retain the last good reading with a stale label; elapsed reset times say they await a reading. These values do not change scheduling holds or auto-resume decisions.

Reads are lazy on state requests, run asynchronously, and share an in-flight request per provider. Successful reads are cached for three minutes; failures back off and Claude Retry-After is honored up to one hour. Claude's endpoint is undocumented; expired sign-in and unsupported/API-key accounts get explanatory errors. This Windows implementation reads Claude's credentials file (including CLAUDE_CONFIG_DIR), not macOS Keychain or WSL credentials. RELAY_QUOTAS=0 disables readers for isolated automated checks.

Verification this round:
- 531 tests passed with inherited RELAY_* variables removed and RELAY_QUOTAS=0; seven new reader/parser/cache/privacy/UI tests in `test/provider-quotas.test.mjs`.
- Direct read-only checks on the actual signed-in accounts succeeded: Codex weekly 79%; Claude five-hour 100%, weekly 92%, scoped Fable weekly 70%. These are point-in-time readings, not fixed values.
- 19 usability browser checks passed against source and staged resources, including account quota/reset visibility, compact Studio, stale values and sign-in errors. Quota UI data is simulated in those browser checks; direct provider reads were checked separately.
- A disposable desktop-profile server using the staged resources and bundled runtime returned both real accounts through `/api/state`, with no task started and no live database used. Evidence: `desktop/evidence/quotas/live.json` (the later Codex reading was 80% weekly).
- Screenshots inspected: `desktop/evidence/usability/account-quotas.png` and `account-quotas-stale.png`.
- Package audit passed for 101 resources; seven updater failure-path checks passed.
- Build/test/UI logs: `desktop/evidence/quotas/`. Native WebView2 display and post-install acceptance remain unverified.

Protocol references: https://learn.chatgpt.com/docs/app-server (account/rateLimits/read); PhoneBox's own Claude usage reader at https://github.com/ersinkoc/phonebox/blob/main/agent/PhoneBox.Agent/QuotaMonitor.cs was used to verify current and legacy response shapes. This is an independent implementation.


## In-app (OTA) updates — 12 December 2026 (Claude Code, for Codex's review)

The installed app can now check a signed release feed, download in the background and install itself. Nothing is published and nothing is installed; the running app is unchanged.

**How it fits together**
- `desktop/src/lib.rs`: new `Hooks`/`Backend::start_with`. The backend may send `RELAY_DESKTOP_UPDATE {id,action}`; the host answers `RELAY_DESKTOP_UPDATE_PROGRESS` / `RELAY_DESKTOP_UPDATE_RESULT`. `RELAY_APP_VERSION` is passed to the backend only when the host has an updater (and is removed from the inherited environment otherwise).
- `desktop/app/src/main.rs`: Tauri updater plugin; `update_handler` (check / download / install); the supervisor stops the backend before `Update::install`, which runs the NSIS installer (`/P /UPDATE /R`) and exits. Recovery commands for the setup window only: `update_recovery`, `restore_update_backup`, `reinstall_previous`. Updater is on in release builds, or in any build when `RELAY_UPDATE_FEED` is set.
- `desktop/bootstrap.mjs`: `process.relayUpdater(action,onProgress)`, present only with `RELAY_APP_VERSION`.
- `app-update.mjs` (new, staged): phases idle → checking → available → downloading → ready → waiting → flush → installing; `settleUpdate` on the next start writes `update-last.json` and prunes `<data>/updates/`.
- `server.mjs`: `GET/POST /api/app-update` (not reachable from the phone), `appUpdate` in `/api/state`, `store.queuedCount()` in `storage.mjs`, setting `autoUpdate` (default on).
- `public/app-update.js` (new), `public/index.html`, `public/style.css`, `public/app.js`: Settings → Updates and the “ready to install” notice. On phase `flush` the page calls `relayDraftBackup.flush()` and reports the result.
- `desktop/shell/*`: recovery section on the failure screen.
- `desktop/app/tauri.conf.json`: version 0.2.0, `createUpdaterArtifacts`, `plugins.updater` (public key, GitHub feed, passive install). `desktop/version.mjs`, `desktop/release.mjs` (new); `desktop/build.mjs` loads the signing key; `desktop/release-check.mjs` reads the version; `desktop/notices.mjs` also looks for Tauri's `LICENSE_MIT` / `LICENSE_APACHE-2.0` names (the new `tauri-plugin` crate ships no license file).
- Signing key: `~/.tauri/relay-updater.key` (no password), public half in the config.

**Points to review closely**
1. `dangerousInsecureTransportProtocol: true` is set so a loopback test feed works in a release build. The default feed is HTTPS and the only override is `RELAY_UPDATE_FEED`, limited by `allowed_feed` to HTTPS or `http://127.0.0.1`. The download URL inside a feed is not restricted by scheme (the plugin never did); the signature check is the control.
2. “Update when agents finish” does not pause new starts while waiting (queued tasks must be able to run); it pauses at the moment nothing is running or queued. A steady stream of new tasks can therefore postpone it indefinitely.
3. Corrected in Codex's review: if no page confirms its drafts within 90 seconds, the update cancels, restores the previous hold and stays ready to retry. An unavailable draft bridge also cancels.
4. `reinstall_previous` runs a kept installer after comparing its SHA-256 with the pending record. Both live in the user's data folder; this guards against corruption, not against someone who can already write there.
5. `restore_update_backup` renames the live database and its `-wal`/`-shm` files to `relay.sqlite.failed-update-<time>` and copies the backup in. It refuses while the backend runs.
6. A failed installer launch writes `update-install-error.txt`, restarts the backend, and the next Settings view reports “was not installed”.

**Not verified here (yours, per the plan)**
- A real download with signature verification, a rejected signature, and an interrupted download through the plugin: only simulated at the host boundary.
- The NSIS hand-off: Relay closing, installing and reopening, and the 0.2.0 → 0.2.1 upgrade keeping sessions and drafts.
- The recovery screen in the real setup window, including both buttons.
- Pre-update backups accumulate in the data folder; nothing prunes them.
- Release notes are shown as plain text, so Markdown marks are visible.
- The installer is about 330 MB, so each update downloads that much.

**Checks run this round (Claude Code)**
- Full suite: **546 passed, 0 failed** with `RELAY_*` unset; 15 new in `test/app-update.test.mjs` (version guard, feed states, both install modes, draft failure, flush timeout, failed backup, cancel, next-start record, and the real bootstrap + backend with the test as host).
- Rust: 4 unit tests pass in `desktop/app` (`cargo test --locked`), including the feed-address rule and recovery-file containment.
- `node desktop/update-browser-check.mjs`: **13 passed**; inspected `feed-unreachable.png`, `downloading.png`, `ready.png` and `notice.png` in `desktop/evidence/update-ui/`.
- `node desktop/update-native-check.mjs`: **11 passed** with the real plugin in a debug app built under a separate identity (`TAURI_CONFIG='{"identifier":"local.relay.desktop.check"}'`), against a loopback feed: unavailable feed, nothing newer, mismatched signature refused (“The signature verification failed”), download cut off midway refused, correctly signed download accepted and kept. No installation was started. The installed Relay (process started 00:20) stayed running.
- `node desktop/build.mjs` completed: `Relay Desktop_0.2.0_x64-setup.exe` and its `.sig` were produced, package audit passed with 103 resources, WebView2 check passed (`desktop/evidence/ota/build.log`). `node desktop/release.mjs 0.2.0 --published v0.1.2 --skip-build` wrote a valid `latest.json`; I deleted that output folder afterwards.
- Existing UI checks still pass: 19 usability, 10 PhoneBox.

**Rebuild before using the installer.** After that build I changed `desktop/app/src/main.rs` (download time limit raised from the check's 30 seconds, “Installing the update” screen), `desktop/shell/shell.js` and `public/app-update.js`. The staged resources are current (restaged, audit passed); the 0.2.0 installer on disk is not. `desktop/app/target/debug/relay-desktop.exe` currently carries the check identity; a plain `cargo build` restores it. `desktop/build-receipt.json` is untouched and still describes the installed 0.1.0 build.

**Isolated upgrade test:** an install with the normal identity will hand off to the running Relay (single-instance) instead of starting. Either close the installed Relay for the test or build the test pair with a `--config` overlay that changes `identifier` and `productName`.

## OTA acceptance and bootstrap — Codex, 12 December 2026

Implemented the review fixes before releasing:
- `app-update.mjs` and `test/app-update.test.mjs`: a missing draft acknowledgement now cancels installation after 90 seconds, restores the prior task hold, and creates no pending record or backup. `public/app-update.js` also refuses to acknowledge when the draft bridge is unavailable.
- `desktop/app/src/main.rs`: restore the backup into a staged file first, require every database/journal move to succeed, and roll back completed moves on failure. A Rust regression covers a failure after moving the database but before moving its WAL. Alternate application identities use their own default data folder, including after an installer relaunch.
- `desktop/apply-update.ps1`: retain the verified bootstrap installer for the first OTA recovery; check the native executable against its receipt hash; allow the receipt to identify its saved bootstrap binary while a subsequent release is built. Use local process enumeration for the installed app because filtered WMI queries intermittently omitted it during this review.

Verification completed:
- 546 full-suite tests, 15 final focused update tests, 5 Rust tests, 13 packaged update UI checks, 19 packaged usability checks, 10 packaged PhoneBox checks, and 7 detached-updater failure checks pass.
- 11 native download checks pass: unreachable feed, nothing newer, rejected signature, interrupted download, correctly signed download, and no install after a refusal. This uses the separate debug identity, not a mock native updater.
- `desktop/update-isolated-build.mjs` and `desktop/update-isolated-check.mjs`: 10 checks passed in a separate installed **Relay OTA Check** application (distinct identifier, executable name and data folder). The real signed NSIS installer upgraded 0.2.0 to 0.2.1 and reopened automatically. A conversation and a draft entered in the native WebView survived. A deliberately damaged test database displayed the native recovery screen; its buttons restored the backup and reinstalled/reopened 0.2.0 with the conversation and draft intact. The production Relay process stayed running. The test installation was then uninstalled; test data/evidence were retained.
- Inspected native screenshots `desktop/evidence/ota/native-ready.png`, `native-recovery.png`, and `native-restored.png`. The first harness attempt had conflicting CDP ports for the two WebViews; the final harness discovers each listener and passes without manual intervention.
- The 103-resource package audit and pinned WebView2 Microsoft signature/hash checks pass. Both production versions have the same staged-resource manifest; they differ in native version metadata.

Release arrangement: public `v0.2.0` is the bootstrap; `v0.2.1` exercises the public OTA channel with the same application behavior. `desktop/source-snapshot.mjs` attaches the exact application/build source and SHA-256 manifest, excluding data, credentials and local handoff/evidence files. The repository working tree is uncommitted, so the GitHub tags point to the preceding commit; release notes explicitly distinguish the attached current source snapshot from GitHub's automatic tag archive. The existing unnamed draft release is untouched.

`desktop/build-receipt.json` intentionally targets the retained **0.2.0** bootstrap installer and native executable, even though source version configuration is now 0.2.1. Do not replace its native hash with the current 0.2.1 executable. The detached updater must be launched last and wait for all running/queued work. Its old installed close endpoint does not force a final draft flush, so finish draft typing before bootstrap closure. Future OTA updates use the verified draft-confirmation flow.

Evidence: `desktop/evidence/ota/tests-codex.log`, `update-tests-final.log`, `native.json`, `isolated.json`, `isolated-check-final.log`, `ui-codex.log`, `usability-codex.log`, `phonebox-codex.log`, and `updater-final.json`. Build logs are `build-codex.log` (0.2.0) and `build-0.2.1.log`. `update-github-check.mjs` verifies discovery and signature/hash through the actual public GitHub feed without installing. Live bootstrap installation and subsequent OTA application can only be confirmed after active work ends.

Final release evidence: both https://github.com/dimsmark/Relay/releases/tag/v0.2.0 and https://github.com/dimsmark/Relay/releases/tag/v0.2.1 are public with installer, signature, feed, source snapshot and source manifest. Native 0.2.0 discovered 0.2.1 from the default public feed, verified its signature, and downloaded the exact published installer (`c35b8a06d28ca8cc5620724f8403a8ea179dad02a351b9abae02f3917ee09439`); no installation was requested by that check. See `github.json` and `github-check.log`. The detached probe is outside every Windows job and Relay's process tree, in the same desktop session. The bootstrap preflight sees two active tasks and validates its installer, retained native executable, staged manifest and database backup. Launch the updater as the final action, then use its live log to confirm installation after the tasks finish.

## OTA pause correction — Codex, 12 December 2026

Supersedes the bootstrap instructions above: the waiting 0.2.0 updater was stopped during review. Install corrected **0.2.2** directly; do not bootstrap through 0.2.0 or 0.2.1.

- `server.mjs` owns two independent pauses: the ordinary user pause and the OTA pause. Scheduling, automatic limit resumes, state `hold`/`startsNow`, and `/api/hold` all respect their combination. Ordinary Resume cannot clear OTA's pause. Cancelling OTA releases only its own pause and preserves the user's latest setting.
- `app-update.mjs` checks for new running/queued work before backup and again after asynchronous backup/installer hashing. For "Update when agents finish", new work cancels preparation, removes the pending record, releases OTA's pause and reports that the user should retry after work finishes. "Restart and update" retains its existing explicit interrupt behavior.
- `test/app-update.test.mjs` adds four regressions: independent pause ownership, new work during draft saving, Resume/new work during asynchronous backup, and a real desktop backend receiving Resume plus both normal and side-task submissions. No real provider task is started by these tests. The real backend rejects installation when that new work is queued.

Current verification: **550 source tests**, **19 focused update tests**, **42 packaged UI checks** (13 Updates, 19 usability, 10 PhoneBox), **11 native signed-download checks**, and **7 detached-updater checks** pass. Inspected the Updates ready screenshot. Logs use the `0.2.2` suffix under `desktop/evidence/ota/`; `hold-tests.log` contains the focused source run. Native download checks use the existing separate 0.2.0 debug host and current staged backend; no production app is closed.

The earlier real isolated upgrade/recovery result remains historical evidence; that full installer round trip was not rerun for this backend-only pause fix. Native installer/recovery code is unchanged. The live 0.2.2 installation remains pending until the detached updater runs after active tasks finish. The bootstrap still uses the old app's close path, so finish draft typing before it closes; subsequent in-app updates require draft-save confirmation.

Release completed: https://github.com/dimsmark/Relay/releases/tag/v0.2.2 is public and latest, with signed installer, feed and exact 201-file source snapshot. Installer SHA-256: `3f99c7ef8aaf7820f4f76515cbfcfc4639a3f8305a8e83d9cc5a2de277460374`. All 101 staged application files match source; all 103 packaged resources pass audit. The bundled runtime also passed all 19 update tests. Native 0.2.0 discovered 0.2.2 through the public feed, verified its signature and downloaded the exact published bytes (`github-0.2.2.log`, `github-0.2.2.json`). `desktop/build-receipt.json` now targets the retained corrected 0.2.2 installer/native binary. Preflight verified its hashes and backup, with one active task. The detached-process probe runs outside Relay's job and process tree in the same desktop session. Launch the corrected updater as the final action; use `desktop/evidence/update/apply-update.log` for live installation status.
# Studio account-quota sleep — 0.2.5

`public/studio-limits.js` now combines recorded model limits with fresh account quota readings for visual sleep decisions. Account-wide exhausted windows cover any selected model; scoped windows require a matching model (including Claude family/version aliases). Active tasks and parallel lanes take precedence. Failed, disconnected, old or reset-passed readings indicate uncertain availability rather than asserting exhaustion. A manual wake suppresses older quota readings until a newer exhausted reading arrives. This is visual state only; task scheduling remains unchanged.

Both the embedded viewer and Relay's own Studio pass account readings to the shared rule. Their roster and room labels agree. The project projection also retains the safe manual-wake timestamp. Quota-only details do not offer actions intended for recorded task-limit errors.

Added seven regression tests in `test/studio-limits.test.mjs`; 28 focused tests passed. Extended `desktop/studio-quota-browser-check.mjs` to verify the rendered 3D bed state, working transition, recovered quota, unrelated scoped quota and uncertain reset/stale state, alongside three viewport sizes. Inspected `desktop/evidence/studio-quotas/quota-sleep.png` with Claude lying in bed. This uses a disposable backend and headless Chrome, not a physical phone.

## Session checklist organization — 0.2.6

The checklist follows task and side-question activity, sorts most recently updated first, and remembers collapsed/expanded state per session. Archive buttons apply only to done items; Archive done handles all completed items in the selected session. Archived items remain in SQLite and are available in an expandable Archived section with Restore controls. Reopening work restores it automatically; repeated agent completion reports preserve the archive. Agent checklist context excludes archived items. Unchanged reports preserve item recency.

`session-todos.mjs` adds an idempotent archive-column migration and action validation through the existing project-scoped `/api/todos` endpoint. Four focused persistence/parser tests pass, including existing-schema migration, restart, replay, reopen and session isolation. The expanded usability probe passes 27 checks, including archive/restore, bulk persistence, collapse/reload, newest-first ordering, placement below both activity logs and a 390px viewport. Inspected `desktop/evidence/usability/todos-below-activity.png` and `todos-phone.png`; physical-device appearance is not verified. Release command: `node desktop/publish.mjs 0.2.6 --notes desktop/release-notes-0.2.6.md`.
