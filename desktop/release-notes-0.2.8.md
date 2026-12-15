Relay Desktop 0.2.8

- Add Usage diagnostics with local per-call logs and JSON export, including prompt and reply size, reported tokens, retries, interruptions, context reuse and repair rounds.
- Correct accounting so response repairs and multipart reviews add their usage instead of overwriting earlier calls. Label unknown and partial usage; avoid counting resumed Claude session totals twice.
- Keep diagnostics local and free of raw prompts, replies, credentials and tool contents, with 30-day / 10,000-call retention.
- Default to concise agent progress, handoffs and completion reports while retaining essential requirements and verification.
- Bound Work together repairs to two rounds by default (configurable from zero to five), pause identical repeated findings, and rerun only the affected implementation owner before peer review.
- Queue ordinary follow-ups for the next turn. Use Apply immediately for urgent corrections; explicit Stop remains available.
- Preserve native Codex compaction when experimental session reuse is enabled, including continued context and cumulative usage accounting.
- Include the reorganized source tree and refreshed user documentation from the previous local batch.

Diagnostics start collecting after installation. Session reuse defaults and history budgets remain unchanged; measured savings will depend on actual tasks.
