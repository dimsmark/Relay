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
