# Claude collaboration session trial

**Settings → Continue Claude collaboration sessions** is experimental and off by default. It applies only to Claude's Full access turns in **Work together**. It does not change access permissions, ordinary Claude tasks, imported Claude sessions, side questions, or Codex's separate setting.

Claude keeps one native session within the current task lineage, including explicit retry and question recovery. The first turn persists a new session; later turns use its exact ID with `--resume`. Every initialization must confirm that identity. Relay does not automatically replay a failed Claude call or silently replace a missing session.

Resumed prompts contain new messages, including partner messages that were still running at the previous prompt, the current goal, rules, team roles, to-dos, stage instructions and changed-file guidance. Historical permission is not new authorization. Files must be inspected again before relying on remembered content. Fingerprints are best-effort evidence, not proof that concurrent changes were observed by the model.

A new task lineage, changed folder/model/access configuration, or 20 turns starts a fresh session. **Task details → Claude Code context → Reset agent context** also starts fresh; reset is unavailable while the conversation is running. Switching the setting off restores fresh future calls. Claude's native transcripts remain under Claude's own retention policy; resetting Relay's pointer does not delete those transcripts.

This experiment takes precedence over Compact history for Claude: saved sessions must never inherit a temporary archive path that disappears after a turn. Fresh collaboration turns can instead use the independent Compact history experiment, which keeps originals retrievable for that turn. Test these changes separately when comparing usage.

Diagnostics label resumed calls. Claude's cumulative result totals are not added again: resumed calls use observed, deduplicated assistant-step usage, explicitly marked **partial**. Missing counters remain unknown. This can limit cost estimates; it is not a complete provider bill or quota measurement.

Tests cover CLI flags and identity checks with a stand-in process, task scope, retry, delta prompts, changed-file guidance, accounting and settings persistence without spending provider tokens. Real-use context quality and savings remain unmeasured.

Provider reference: [Claude Code programmatic sessions](https://code.claude.com/docs/en/headless#continue-conversations).
