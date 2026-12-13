# Publish an OTA update

Run from the repository root, after preparing release notes describing the changes:

```powershell
node desktop/publish.mjs 0.2.3 --notes release-notes.md
```

Equivalent npm command: `npm run release --prefix desktop -- 0.2.3 --notes ../release-notes.md`.
Choose a version above every published release. The example does not reserve 0.2.3.

The command runs the JavaScript test suite, calls the existing version/build/signing script (including package and WebView2 audits), checks that staged application files match their sources, verifies the installer's OTA signature against the configured public key, and archives the build inputs. It then creates a GitHub **draft**, uploads the installer, signature, `latest.json`, source archive and source manifest, and compares every uploaded asset's SHA-256 and size with the local files. Only then does it publish the release as **latest** and verify the public OTA feed.

Test/build subprocesses discard the running Relay's inherited profile, data-directory, supervisor and port settings. This makes the command usable from an agent inside the installed app as well as from a terminal.

The installed apps check `https://github.com/dimsmark/Relay/releases/latest/download/latest.json`. Publishing makes the update available to users; it does not install it on this PC. No GitHub web UI step is required. Ordinary `npm run build --prefix desktop` and `desktop/release.mjs` still only build locally.

## Prerequisites

- The existing Windows desktop build dependencies and `gh`, signed in with write access to `dimsmark/Relay` (`gh auth login` if needed).
- The original updater key at `%USERPROFILE%\.tauri\relay-updater.key`, or the existing `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PATH` configuration. The command never uploads this key. OTA signing is separate from Windows Authenticode signing; this command does not assert the pending acceptance checks in `RELEASE-CHECKLIST.md` are complete.
- A nonempty UTF-8 release-notes file. Its contents become public release notes and appear in the app's update panel.
- HEAD must already exist in the GitHub repository. The script does not commit or push code. Uncommitted build inputs are included in the existing source snapshot allowlist; the release notes explicitly distinguish that snapshot from the base-commit tag. Avoid editing build inputs while the command is running.

## Preview without building or publishing

```powershell
node desktop/publish.mjs 0.2.3 --notes release-notes.md --dry-run
```

This checks arguments, GitHub access, version availability, notes, the remote base commit and key availability. It does not change versions, build files, or GitHub. Actual signature, tests and build verification happen during the real run.

## Resume an interrupted upload or verify a published release

```powershell
node desktop/publish.mjs 0.2.3 --resume
```

The command writes `desktop/app/target/release/bundle/ota/<version>/publish-receipt.json` before touching GitHub. Resume verifies these saved files and their signature, uploads only missing assets, and can finish publishing that same draft. It never rebuilds, overwrites a mismatched upload, modifies unrelated drafts, or replaces another published release. If a newer version has been published meanwhile, it stops rather than moving users backwards. Keep the release folder until publication succeeds.

If the release is already public but the feed check fails (for example due to GitHub caching), the error says it is public. Use the same `--resume` command to verify again. It does not republish that release. If a test/build fails before a receipt exists, fix the problem and rerun the original command. Failed builds may leave the requested source version set, as with the existing release preparation script.

Implementation references: [GitHub release creation](https://cli.github.com/manual/gh_release_create), [publishing a draft](https://cli.github.com/manual/gh_release_edit), [Minisign signature format](https://jedisct1.github.io/minisign/#signature-format).
