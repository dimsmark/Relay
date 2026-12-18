# Studio viewer and PhoneBox

Relay's normal workspace includes the animated Studio. A separate, read-only viewer can show the room on another display or in a PhoneBox page without exposing conversation controls.

## Start the viewer from source

Double-click **Start Studio Widget.cmd**, or run this from the repository root:

```powershell
node studio-widget.mjs
```

Open **http://127.0.0.1:4318/** on the PC. The viewer reads the source instance on port 4317 and can discover a desktop instance when that app advertises its PhoneBox feed. Its project selector lets you choose the source/project to display.

Relay Desktop 0.2.13 and later also package and start the viewer automatically. The desktop-owned viewer reads that app directly and stops with the app; its Studio display does not require the PhoneBox status-feed switch.

## PhoneBox status page

1. In Relay Desktop, open **Settings → PhoneBox status widget** and enable the status feed.
2. Import `integrations/phonebox/relay-studio-page.json` through PhoneBox's page settings. Choose the option that adds the page while preserving existing pages.
3. Keep Relay and PhoneBox running on the PC.

This native page receives a limited status payload through PhoneBox's local webhook and can travel over PhoneBox's USB or Wi-Fi connection. It does not send project names or conversation text. Use Relay's **Check now** control to inspect the connection.

For the full 3D viewer, embed `http://127.0.0.1:4318/` using a PhoneBox web-page element over its USB connection. That loopback address does not identify your PC from a phone on ordinary Wi-Fi; use the optional LAN viewer below for that case. Exact PhoneBox menu names can vary by version.

## Optional Wi-Fi viewer

LAN access is off by default. Enable it for the source viewer by placing `{"enabled":true}` in `.relay/studio-lan.json`, then restart the viewer. You can also set `RELAY_STUDIO_LAN=1` before starting it; `RELAY_STUDIO_LAN=0` explicitly disables it.

Desktop keeps this configuration in `%LOCALAPPDATA%/Relay/studio-lan.json` (or `RELAY_DATA_DIR`). On first launch it imports an existing enabled configuration from a registered project's `.relay/studio-lan.json`, preserving the phone's private URL. Otherwise create the enabled configuration in Desktop's data folder and restart Desktop.

The viewer uses a separate address of the form `http://<private-PC-address>:4319/<key>/`. Its generated key is stored in `studio-lan.json`. Keep that full address private: anyone on your trusted network who has it can see the viewer, including project names in its selector.

| Setting | Default / purpose |
| --- | --- |
| `host` / `RELAY_STUDIO_LAN_HOST` | A private IPv4 address on this PC |
| `port` / `RELAY_STUDIO_LAN_PORT` | `4319` |
| `key` | Generated on first startup; remove it and restart to rotate it |

Allow the viewer's Node runtime on private networks if Windows Firewall prompts. A changed PC address requires an updated viewer link. This is local HTTP, so use a trusted network.

The LAN viewer is read-only. It serves an explicit allowlist of Studio assets and limited status routes. It does not expose prompts, settings, conversation history, action tokens, or Relay's normal API. **Restart viewer** is available only from the local PC.

## Different from Phone access

**Settings → Phone access** pairs a phone with the main Relay app and lets it follow or control conversations. The Studio viewer only displays activity. Choose the feature that matches what you want on the phone.

## Development checks

`test/studio-widget-lan.test.mjs`, `test/studio-project.test.mjs`, and `test/phonebox-widget.test.mjs` cover viewer isolation, project selection, and the native status payload. Browser checks use disposable services; physical-phone and firewall behavior should be checked on the target device.
