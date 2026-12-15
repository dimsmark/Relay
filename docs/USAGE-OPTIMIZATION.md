# Usage diagnostics and efficiency

Open **Usage & costs → Usage diagnostics**. The local log begins with Relay 0.2.8; previous missing usage cannot be recovered. Export JSON to compare work over time without making additional AI calls.

## What changes

- Agents are asked for concise progress, handoffs and completion reports. Important constraints, code, evidence and requested explanations take priority over brevity. No reasoning-effort or hard output-token limit is imposed.
- **Work together** allows two automatic repair rounds by default. Change **Settings → Automatic repair rounds** from 0 to 5. Identical repeated review findings also pause repairs. Work stays on disk; explicit Retry authorizes another bounded attempt.
- A reviewer requesting changes sends its implementation partner back to the affected work. Both agents still review the repair. This follows the existing cross-review ownership convention; broad findings may still need coordination.
- Ordinary follow-ups wait for the next turn instead of killing working agents. **Apply immediately** interrupts for an urgent correction. Messages beginning with “stop”, “wait”, “cancel”, “no”, “actually”, “correction”, “don't” or “do not” also interrupt. Use the task's **Stop** control to cancel the task itself.
- When experimental Codex session reuse is enabled, native compaction keeps its saved context. The next turn still carries the task goal, current project rules and changed-file briefing. Access/model changes and explicit context resets still start fresh.

## Accounting

Each CLI invocation has a separate row in the local `relay.sqlite` database's `usage_invocations` table. Response rewrites, multipart reviews and failed-resume fallbacks add to the Relay message's total instead of overwriting earlier calls. Updates within one invocation replace its snapshot.

Records contain task/session/message identifiers, agent, configured model, workflow stage, reason, repair round, fresh/resumed state, compaction, timestamps, outcome, prompt/history character counts, reply characters, stream-update count, and counts of recorded files/checks. A check count is not proof that checks passed. The policy version enables later comparisons. Prompt measurements cover Relay's supplied text, not provider system prompts, native session context, images, tool results or exact tokenization.

Reported tokens and costs stay separate from character counts. Missing usage is **unknown**, never a fabricated zero. Known subtotals remain visible and are labelled **partial** where an invocation is missing or only intermediate usage was available. An interruption can spend tokens without a final report; Relay cannot reconstruct those unseen tokens.

Codex resumed thread totals are differenced against the previous invocation. Claude assistant steps are deduplicated by message ID; ordinary fresh calls use the final result when available. Resumed Claude results can include the entire session's spend, so Relay records observed current-call steps as a partial subtotal and leaves cost unknown rather than double-counting prior usage. It does not invent a baseline for imported sessions. See [Anthropic's cost-tracking documentation](https://code.claude.com/docs/en/agent-sdk/cost-tracking).

The diagnostics contain no raw prompts, replies, credentials, file contents or tool output. They remain local until you export/share them. Completed records expire after **30 days**, capped at **10,000 calls**; active calls are kept until they finish. Aggregate historical usage stays in the existing usage tables. Deleted sessions retain measurement identifiers for this retention period, alongside the existing aggregate usage retention.

## Evaluate before changing context defaults

Inspect the first 10–20 calls for missing reports and unexpected retries. Compare similar completed tasks over several days: known tokens, incomplete calls, repair rounds, interruptions, reply size, repeated investigations and missed instructions. Do not treat a lower total with more unknown calls as a saving.

Ordinary Claude session persistence, Codex's opt-in default and conversation-history budgets are unchanged. Broad session reuse and compressed task briefs remain separate experiments: first establish reliable usage and quality evidence. No percentage saving is claimed by this release.

API: `GET /api/usage-diagnostics?project=<id>&days=7|30|90` uses the same project selection and access controls as analytics. Diagnostics cover at most their 30-day retention even when historical analytics show 90 days.
