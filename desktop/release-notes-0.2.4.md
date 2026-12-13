Claude quota checks now recover promptly when Claude Code renews its credentials.

- An expired quota access token no longer produces a misleading "sign-in expired" warning.
- Relay detects renewed credentials and retries without waiting through the normal error backoff.
- Server retry delays are respected, and the last successful quota reading stays visible as stale until a fresh reading succeeds.
