# Project structure

Relay has two root entry points: `server.mjs` runs the app; `studio-widget.mjs` runs the separate, read-only Studio viewer. Keep launch commands stable and place backend modules under `src/`.

| Folder | Responsibilities and starting points |
| --- | --- |
| `src/agents/` | `agents.mjs` runs provider CLIs and builds prompts. Setup, saved agent threads, provider limits, and quota monitoring live beside it. |
| `src/workflows/` | `handoff.mjs`, `collaboration.mjs`, and `pair.mjs` coordinate work. Queue, questions, side chats, and session to-dos belong here. |
| `src/projects/` | Project file access, profiles, connections, snapshots, worktrees, merge resolution, and review material. |
| `src/content/` | Gallery, pinned references, conversation import/export, and browser-only Dots export. |
| `src/platform/` | Desktop state and updates, permission broker, phone access, notifications, and shared Studio state. |
| `src/core/` | `storage.mjs` owns SQLite persistence; `assets.mjs` loads browser assets; `metrics.mjs` handles usage estimates. |
| `public/` | Browser UI, styles, shared pure modules, and Studio rendering. Some modules are also imported by the backend. |
| `desktop/` | Native host, bootstrap, packaging allowlist, signing/publishing tools, and packaged browser checks. |
| `integrations/` | Optional external-service adapters and PhoneBox page assets. |
| `test/` | Node regression tests. |
| `tools/` / `checks/` | Development utilities / explicitly opt-in real-provider checks. |

## Paths that must remain stable

- `npm start` and **Start Relay.cmd** launch `server.mjs`. Native bootstrap uses the same entry point.
- **Start Studio Widget.cmd** launches `studio-widget.mjs`.
- Browser/source data still defaults to the checkout's `.relay/`; desktop data still defaults to `%LOCALAPPDATA%\Relay`.
- Public files remain under `public/`; moving backend modules must not change public URLs.
- `ROADMAP.md` stays at the root because the app serves it through its read-only roadmap endpoint.
- The recovery helper is now `node src/projects/workspaces.mjs`. Its allowlist retains the old root file names for existing recovery records.

This is a folder reorganization, not a new dependency or service boundary. Cross-folder imports are explicit relative ES module imports.

## Adding or moving a backend file

1. Choose the folder for its main responsibility and update imports, including tests and development utilities.
2. If desktop needs it, update the explicit resource list in `desktop/stage.mjs`. Do not replace the list with a recursive checkout copy: local data must stay out of installers.
3. Run `npm test`, `node desktop/stage.mjs`, and `node desktop/package-check.mjs`. For UI changes, run the applicable packaged browser check too.
4. Check runtime path strings, child-process entry points, and `new URL(..., import.meta.url)` references—not just import statements.

Source-change detection scans `src/` recursively. Release source archives derive application paths from the staged manifest, so they follow this layout too.

## README screenshots

Run `node tools/readme-screenshots.mjs` with Chrome installed to capture the Studio, team setup, checklist, quotas, and archived sessions. It creates disposable data, holds task dispatch, and uses synthetic quota readings. It never calls agents. Use `CHROME_PATH` for a non-default Chrome installation.

The Updates image comes from `node desktop/update-browser-check.mjs`, which uses a simulated native host and feed. Copy `desktop/evidence/update-ui/ready.png` to `assets/readme/updates.png` after inspecting it. It does not install an update.

Only curated PNGs go into `assets/readme/`; logs, failure images, private uploads, and local evidence do not belong there. Review every screenshot before publishing it.
