# Relay

**Codex and Claude Code, working together in one local workspace.**

Give your agents a goal and steer their work from a shared conversation. The Quest Board shows which projects need your input, what's running, and what's queued. Watch Codex and Claude Code move between workstations in the pixel-art Studio as they work.

**[Download for Windows](https://github.com/dimsmark/Relay/releases/latest)** · [Get started](#get-started) · [Feature tour](#feature-tour) · [Run from source](#run-from-source) · [Contributing](#development)

![Codex and Claude Code in the rooftop Studio](assets/readme/rooftop.png)

*Screenshots use staged tasks, conversations, quotas, and update versions.*

## Get started

### 1. Install Relay

Open the **[latest GitHub release](https://github.com/dimsmark/Relay/releases/latest)**, expand **Assets**, and download the Windows x64 installer ending in **`_x64-setup.exe`**. Run it, then open **Relay Desktop**.

The installer includes Node.js and WebView2. You don't need to clone this repository or install npm dependencies to use the desktop app. Windows may show an unknown-publisher warning: the installer is not Windows code-signed. Relay's in-app updates use a separate signature to verify downloads.

### 2. Connect your agents

Install and sign in to **Codex CLI**, **Claude Code**, or both. In Relay, open **Settings → Agent setup** to check each installation and see setup instructions. Relay uses your existing provider accounts; subscriptions and model access are not included.

### 3. Choose a project and start a conversation

1. **Add project** and choose the folder you want to work in.
2. Open **Team setup** to choose models and give each agent a role.
3. Select an agent or **Work together**, check the access setting, and describe your goal. Press **Ctrl+Enter** to send.

For a first look, choose **Read only** and try:

> Read this project and explain how it is organized. Suggest three useful improvements without changing any files.

**Check permissions before sending.** Full access is the default. Agents can change files and run commands in your selected project; keep your work in version control. Stopping a task doesn't undo edits already made.

## Feature tour

### Follow work across projects

Different sessions in a project can run together. When another task is running, send a new editing task and choose **Run anyway**, **Add to queue** or **Cancel**. Read-only messages can start without confirmation. The global task limit applies to automatic starts. Choose **Send now** in the queue or on an Up next card to start a waiting task. Relay asks before sharing files or using an extra slot for this task. Daily spending limits and pauses still apply. Concurrent writers share files, so their changes may conflict and Relay disables Undo and Redo for both tasks. Tasks in one session stay in order.

The **Quest Board** opens by default in desktop windows at least 1150 pixels wide. Use the menus above the Studio to switch projects or sessions. Leave **All projects** selected to keep an eye on background work, or choose **This project** to narrow the board.

| Column | What you can do |
| --- | --- |
| **Needs you** | Open a question or permission request, or see why a task is waiting. |
| **Running** | Select a task to open its conversation and follow the agent in the Studio. |
| **Up next** | Check queued work or use **+ To-do** to save a reminder for the current session. Reminders stay on this device and never start an agent. |
| **Done** | See results you haven't looked at yet. A card leaves when you open its session. |

Open **History** to revisit completed tasks in the selected project. A star, moon, and crown appear in the Studio after 1, 5, and 20 completed tasks respectively.

Drag the vertical divider to resize chat. Pin **Task details** to dock it above the conversation while keeping the composer visible. For a wider conversation, select **Chat focus**. Select **Quest Board** in the top bar to return. Narrower windows use the conversation layout.

### Rooftop Studio

Click an agent or desk to inspect activity. Select the noticeboard to see task stages or a question bubble to answer. Agents follow the aisles around the desks and take the stairs to the lounge. After 20 completed tasks, select **Garden** to visit the conservatory.

![Codex working at the desk while Claude Code rests in the lounge](assets/readme/rooftop-rest.png)

### More space for the conversation

Messages run from oldest to newest in the timeline, chat bubbles, and each side-by-side column. Scroll up to read earlier messages. Select **Jump to latest** to return to the bottom and follow new replies.

![Studio focus with connected rooms framing a shared conversation](assets/readme/studio.png)

**Chat focus** uses the available conversation width and keeps the Studio shallow above it. Drag the divider (or use its arrow keys) to adjust the room height. Choose **Classic rooms** and then **Studio focus** to see the connected rooms shown above. Your focus and chat-height preferences are saved.

Agent status and quota indicators stay in a compact row; **Agent details** expands the full readings. A pinned **Task details** panel can collapse without losing its pin. On narrow screens it sits below the conversation, leaving the composer accessible.

### A team you can direct

Use either agent on its own or let both plan, build, and review together. Give them separate responsibilities, shared instructions, and models available to your accounts. Follow streamed replies and tool activity, answer questions, and send follow-ups as the work develops.

![Team setup with models, individual responsibilities, and shared instructions](assets/readme/team-setup.png)

### Progress that stays within reach

Pin **Task details** beside the conversation to keep progress visible. The session checklist sits below Activity, with the most recently updated items first.

- **Click an item's text** to add it to your prompt without sending it.
- **Collapse** the checklist when you need more space.
- **Archive done** items individually or together, and restore them later.
- Your pin and collapse preferences survive reloads.

![Pinned Task details with a session checklist and a clicked item inserted into the prompt](assets/readme/task-details.png)

### Know when your agents can work

A **zZ** badge appears when a recent quota reading for the agent's model reaches 80% used. Open **Agent details** to check the exact usage and reset time.

The compact agent row shows the most-used reported quota window. Expand **Agent details** for all available windows, percentages used, reset times, and reading freshness. Idle agents rest when a fresh, applicable limit is exhausted; agents doing work stay awake. Missing or stale readings are labeled rather than treated as confirmed availability.

![Agent cards showing example account quota bars and reset times](assets/readme/account-quotas.png)

### Keep the whole project together

| Feature | What it helps you do |
| --- | --- |
| **Projects and sessions** | Separate work by folder, rename conversations, archive old sessions, and restore them later. |
| **Search and conversation layouts** | Search saved history; switch between a timeline, side-by-side replies, and chat bubbles. |
| **Notebook** | Keep project notes, decisions, connections, and pinned references available to your agents. |
| **Task continuity** | Review decisions, assumptions, open questions and verification reports from recent turns, and promote a rule into the Notebook for both agents. See [Task continuity](docs/TASK-CONTINUITY.md). |
| **Gallery** | Browse outputs, compare images, annotate references, and keep preferred versions. |
| **Side chats** | Ask a focused question about selected text while keeping a separate conversation and draft. |
| **Continue Claude session** | Bring a saved Claude Code conversation into Relay without modifying the original transcript. |
| **Usage and costs** | Inspect reported tokens and available cost estimates, and configure usage limits. |
| **Phone access** | Pair a phone on trusted local Wi-Fi from Settings to follow conversations and control tasks. |
| **Studio and PhoneBox** | Watch agents work and rest, explore connected rooms, adjust lights and sounds, or use the separate Studio viewer. |

<details>
<summary><strong>See archived sessions</strong></summary>

![Archived demo conversations with Restore and Delete actions](assets/readme/sessions.png)

Archive hides a conversation without deleting it. Find it in **All sessions → Archived**. Deleting a session requires confirmation and removes its conversation records, not its project files.

</details>

### Updates arrive inside Relay

The installed desktop app checks GitHub Releases and downloads signed updates in the background. Nothing installs until you choose **Restart and update**, or **Update when agents finish** while work is active. Relay saves drafts, backs up its database, installs, and reopens.

Use **Settings → Updates → Check now** whenever you want to check manually. Automatic checks can be turned off there too. Source/browser runs use the checkout and don't receive desktop OTA updates.

<details>
<summary><strong>See the update panel</strong></summary>

![Settings showing an example signed update ready to install, release notes, and automatic check controls](assets/readme/updates.png)

*Demo update state; use the version offered in your own Settings panel.*

</details>

## Local data and privacy

Relay's interface and storage run locally. Agent prompts and project context still go to the providers used by Codex and Claude Code. Optional integrations and notifications can contact external services.

| Run mode | Default data location |
| --- | --- |
| Desktop | `%LOCALAPPDATA%\Relay` |
| Source / browser | `.relay/` inside this checkout |

To back up conversations and settings, quit Relay and copy the entire data folder. Back up project files separately; update backups and restore points aren't complete project backups. Uploads may also live in `relay-attachments/` inside a project.

Phone access is optional and uses local HTTP. Use trusted Wi-Fi, keep the PC awake, and keep Relay running. Closing the desktop window leaves Relay in the tray; **Quit Relay** stops it.

Usage figures reflect provider reports and available pricing, not your subscription invoice. Spending checks happen between stages, so they aren't a hard real-time billing cap.

## Run from source

Use **Windows**, **Node.js 24 or later**, and at least one installed, signed-in agent CLI. Other platforms haven't been validated. The browser app has no npm dependencies to install.

```powershell
git clone https://github.com/dimsmark/Relay.git
cd Relay
npm start
```

Open **http://127.0.0.1:4317**, or double-click **Start Relay.cmd** to start the server and open your browser. Keep its terminal running. The 3D Studio needs WebGL; a flat fallback is available.

To use a separate data folder or port:

```powershell
$env:RELAY_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Relay-source'
$env:RELAY_PORT = '4320'
npm start
```

Give each running instance its own data folder. Browser drafts belong to the local address, so keep the port stable.

## Troubleshooting

| Problem | Try this |
| --- | --- |
| Agent missing or unable to sign in | Open **Settings → Agent setup** and check the executable path and setup instructions. |
| Selected model rejected | Choose a model your provider account can use. |
| Agent sleeping or quota unavailable | Check the reading's age and provider allowance. Use **Wake up** or **Wake and retry** when allowance is restored; a stale reading isn't a confirmed sign-out. |
| Update not appearing | Open **Settings → Updates → Check now**. Desktop updates require a published release; pushing source code alone doesn't create one. |
| `node` not recognized | Install Node.js, reopen the terminal, and run `node --version`. Desktop users don't need a separate Node installation. |
| Source changes not appearing | Wait for active work to finish, then restart the source instance. |
| Phone can't connect | Keep Relay running, check trusted Wi-Fi and private-network firewall access, and use the current pairing address in Settings. |

## Development

The backend uses JavaScript ES modules and Node's SQLite support. The interface lives in `public/`; the Windows desktop host uses Rust and Tauri.

```text
src/            Backend modules grouped by responsibility
  agents/       Provider execution, setup, sessions, and quotas
  workflows/    Collaboration, task queues, questions, and to-dos
  projects/     Project files, worktrees, snapshots, and review
  content/      Gallery, references, import, and export
  platform/     Desktop updates, permissions, phone, and Studio state
  core/         Storage, static assets, and usage metrics
public/         Browser interface and Studio
integrations/   PhoneBox and optional integrations
desktop/        Native app, packaging, release tools, and UI checks
test/           Automated regression tests
tools/          Development utilities and screenshot capture
checks/         Opt-in live-provider checks
docs/           Guides and project map
assets/readme/  Public demo screenshots
```

`server.mjs` and `studio-widget.mjs` remain the root entry points so existing launch commands continue to work.

```powershell
npm test
node desktop/stage.mjs
node desktop/package-check.mjs
```

Start with the **[project map](docs/project-structure.md)**, **[desktop build guide](desktop/README.md)**, or **[publishing guide](desktop/PUBLISHING.md)**. More guides are in the **[documentation index](docs/README.md)**.

To investigate token usage, open **Usage & costs → Usage diagnostics**. Relay records local per-call measurements, labels missing usage, and lets you export them. **Settings → Automatic repair rounds** limits repeated collaboration repairs (default: two). For urgent corrections, type your message and choose **Intervene**. You can also choose **Intervene** on a waiting follow-up. Relay interrupts active agent turns, keeps existing edits and continues the same task with your correction. **Stop** ends the task. See the [usage guide](docs/USAGE-OPTIMIZATION.md) for accounting limits and context-preservation details.

Use disposable data for testing. Live-provider checks are opt-in and consume provider quota. Include reproduction steps and relevant versions in bug reports; remove private conversations, credentials, and project paths from shared evidence.

## License

Relay is licensed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE). Bundled components retain their own licenses, including [Three.js](public/three.LICENSE.txt) and the [desktop dependency notices](desktop/notices/THIRD-PARTY-NOTICES.txt).
