# Relay 0.2.12

- Choose models from compact menus in the composer, Team setup, Settings, retries and question continuations. More models opens a submenu; custom IDs remain available without making typing the main way to choose.
- Model lists come from the installed Codex and Claude Code providers. Codex can fall back to its saved catalog if discovery is unavailable. Account access still applies; Relay does not assume every model shown in another app is available through the CLI.
- Set supported reasoning effort and fast mode in the model menu. Defaults and session choices are saved and passed to agent launches. Fast mode can use more allowance or cost more and may require provider opt-in.
- Menus support keyboard navigation and Escape. Submenus use a Back button on narrow screens.

Changing a session's model or effort during Work together restarts the affected agent with completed work preserved. Settings defaults apply to new tasks. Retrying with a different model resets effort and uses standard speed to avoid carrying unsupported options across models.
