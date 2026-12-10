# Relay

**A shared workspace for Codex and Claude Code, with a living Studio around the conversation.**

Give the agents a goal, let them plan and build together, and follow their work in one place. Relay brings conversations, project context, agent activity and reviews into a local interface. The Studio reflects that activity: characters work at their desks, meet to discuss a plan, and rest between tasks.

Relay is built for Windows. You can run it from source in your browser today. A Rust/Tauri desktop app is also in development; its installer is currently an **unsigned prototype**, with release testing still in progress.

![Relay's connected Studio surrounds a shared conversation, with Codex and Claude replies in the centre and rooms on either side](assets/readme/studio.png)

*A workspace with room to think: the Workshop, Lounge, Rest room, Art room and Library surround your conversation. Screenshots use staged demo content, not private conversations.*

[Get started](#run-from-source) · [Team workflow](#how-collaboration-works) · [Desktop app](#desktop-app--experimental) · [Contribute](#development-and-contributions)

## What you can do

- **Work with either agent or both.** Use Codex or Claude on its own, or choose **Work together** for planning, implementation and review in your project folder.
- **Set up your team.** Choose models, give each agent responsibilities, and add shared instructions per session.
- **Steer work as it happens.** See streamed replies and tool activity, send follow-ups, answer questions, stop work and retry interrupted tasks.
- **Recover from usage limits.** Use **Wake up** after restoring an agent’s allowance, or **Wake and retry** for the current conversation. Other waiting sessions stay waiting.
- **Browse long conversations.** Open the latest 50 messages and load older history on demand. Search still covers the full conversation.
- **Keep projects organized.** Separate projects and sessions, archive old conversations, restore them later, or delete broken sessions.
- **Give agents shared context.** Use the Notebook for project notes and decisions, and the Gallery for outputs, references, annotations and comparisons.
- **Continue a Claude conversation.** Attach a saved Claude Code session and optionally consult Codex without modifying the original transcript.
- **Watch the Studio come alive.** Connected rooms surround the conversation. Move idle characters, toggle individual lamps, pet the cat and adjust ambience, footsteps and keyboard sounds. Sound starts muted.
- **Track reported usage.** Inspect tokens and available cost estimates, and configure spending or token limits.

## Run from source

### Requirements

- **Windows**. Other platforms have not been validated.
- **Node.js 24 or later**, available on your `PATH`.
- **Codex CLI and/or Claude Code**, installed and signed in. Using both agents together requires both CLIs and access through their respective provider accounts.
- A browser. The 3D Studio uses WebGL; a flat fallback is available when WebGL is unavailable.

Relay uses your existing agent installations and accounts. It does not include provider subscriptions or model access. The browser app has no npm dependencies to install.

### Start Relay

Clone or download this repository, open a terminal in its folder, then run:

```powershell
node --version
npm start
```

Open **http://127.0.0.1:4317**.

On Windows, you can also double-click **Start Relay.cmd** to start Relay and open the browser. Keep its terminal running while you use the app.

### Your first session

1. Open **Settings → Agent setup**. Check that Relay can find your agents and that they are signed in. If needed, save a custom executable path or use the displayed setup instructions.
2. Use the project menu to **Add project** and select the folder you want the agents to work in.
3. Start a session. In **Team setup**, choose models available to your accounts and optionally assign responsibilities.
4. Choose a single agent or **Work together**, check the permissions in the composer, and describe your goal. **Ctrl+Enter** sends the message.
5. Follow the replies and activity. In Work together, send another message to steer the task, or use **Stop** to end it.

For a first read-only task, try:

> Read this project and explain how it is organized. Suggest three useful improvements without changing any files.

If a model is unavailable to your account, choose another in Settings or Team setup. Model availability comes from the provider, not Relay.

## How collaboration works

**Work together** is the default team workflow. The agents can inspect the project, divide the work, implement changes and review each other's results. Independent work can run concurrently; shared files and tools need coordination.

The agents work directly in your selected folder. Their assignments are coordination instructions, not enforced file boundaries. Review the resulting changes as you would any other contribution.

Sending a follow-up during active Work together stops the current agent turns, waits for their processes to exit, then starts replacement turns with your message and the existing work. Partial edits stay on disk. Older staged workflows are also available, but have different handoff and retry behavior.

Use **Team setup** to change responsibilities or models later. During Work together, changing an active agent's model restarts that agent after its old turn exits; its partner can keep working.

![Team setup with separate model and responsibility fields for Codex and Claude Code, plus instructions shared by both agents](assets/readme/team-setup.png)

*Give each agent a focus and set shared expectations. Roles shown here are examples; choose the split that fits your project.*

### Permissions and project changes

The composer offers **Read only**, **Project edits** and **Full access**. **Full access is the default**, so check this before sending your first task. It permits broad file and command access through the agent tools.

Use a trusted project folder and version control or your own backups. Relay's restore points have size and coverage limits; they are not a complete project backup. Stopping a task does not undo edits already made.

### Archive and delete

Open a session's **⋯** menu:

- **Archive** hides it from the normal list while keeping the conversation. Find it under **All sessions → Archived**, then restore it. Sending a message in an archived session also restores it.
- **Delete…** permanently removes the conversation and its related session records after confirmation. Project files are not deleted; recorded usage remains in the totals.

Archiving or deleting a session stops its active work and cancels pending work first.

![Archived demo session with its action menu open, offering Restore and Delete](assets/readme/sessions.png)

*Keep older work within reach through the Archived view.*

## Local data and privacy

Relay's interface and storage run locally. **Agent requests still go to the providers used by Codex and Claude Code.** Project context, prompts and attachments may be included in those requests. Configured integrations and optional notifications can also contact external services.

| Run mode | Default data location |
| --- | --- |
| Browser / source | `.relay/` inside the Relay checkout |
| Desktop prototype | `%LOCALAPPDATA%\Relay` |

Local data includes conversations, settings, usage and saved references. To back it up, close Relay and copy its entire data folder. Back up your project files separately.

Uploaded files can also live in `relay-attachments/`. The repository's ignore rules exclude local session data, uploads and development evidence. Check what you are committing before sharing logs or screenshots; ignore rules do not remove files already tracked by Git.

To use a different data folder or browser port:

```powershell
$env:RELAY_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Relay-source'
$env:RELAY_PORT = '4320'
npm start
```

Use a separate data folder for each running instance. In the browser version, drafts and browser preferences belong to the local address, so keep the port stable. The desktop prototype includes recovery across port changes.

Usage totals reflect what providers report and what Relay can price. They are not your subscription invoice. Spending checks happen between stages, so they are not a hard real-time billing cap.

## Desktop app — experimental

The desktop app wraps Relay in a native Tauri window and uses a Rust supervisor to manage its backend. It bundles Node and WebView2, provides a project-folder picker and agent setup controls, and keeps application data separate from the installation.

**The installer is not yet release-ready.** Signing, native UI acceptance, clean Windows installation/upgrade/uninstall and complete real-provider lifecycle testing remain pending. Automated checks do not establish those results.

To build on Windows x64, you need Rust with the MSVC toolchain, the Windows C++ build tools, and Node/npm:

```powershell
npm ci --prefix desktop
npm run build --prefix desktop
```

Building downloads dependencies and runtime components. Agent CLIs and Git are not bundled.

See [desktop build instructions](desktop/README.md) and the [release checklist](desktop/RELEASE-CHECKLIST.md) for details and verification limits.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| `node` is not recognized | Install Node.js, reopen your terminal and check `node --version`. |
| An agent is missing or signed out | Open **Settings → Agent setup**, check its executable path and follow the sign-in instructions. |
| The selected model is rejected | Choose a model your provider account can use. |
| An agent reaches its usage limit | Check the provider's allowance, then use **Wake up** or **Wake and retry** in the Studio or team strip. Manual availability and reset countdowns remain unconfirmed until a run succeeds. |
| Changes to Relay are not appearing | Wait until active tasks finish, then restart Relay to load the interface and backend together. |
| Port 4317 is already occupied | Check whether Relay is already running, or set `RELAY_PORT` to an unused port before starting. |
| A session is broken or no longer needed | Use its **⋯** menu to archive or delete it. |

## Development and contributions

The main app uses JavaScript ES modules, Node's built-in SQLite support and a browser interface. The desktop host is written in Rust with Tauri.

| Location | Purpose |
| --- | --- |
| `server.mjs` | HTTP server and application endpoints |
| `storage.mjs` | SQLite storage |
| `agents.mjs` | Provider CLI execution and prompts |
| `collaboration.mjs` | Work together orchestration |
| `public/` | Interface and interactive Studio |
| `test/` | Automated regression tests |
| `desktop/` | Rust supervisor, Tauri app and packaging |

Run the app's automated tests from the repository root:

```powershell
npm test
```

Use disposable project and data folders when testing changes. Keep real-provider checks opt-in: they can consume account quota. For interface changes, check desktop and narrow layouts; for agent behavior, distinguish simulated-agent results from real-provider verification.

Bug reports and pull requests are welcome. Include reproduction steps, the relevant versions and what you expected to happen. Remove conversations, account details, tokens and private project paths from evidence before sharing it.

## License

Relay is licensed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE).

Bundled third-party components retain their own licenses and notices, including [Three.js](public/three.LICENSE.txt) and the desktop dependency notices in `desktop/notices/`.
