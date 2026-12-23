# Usage diagnostics and efficiency

Open **Usage & costs → Usage diagnostics**. The local log begins with Relay 0.2.8; previous missing usage cannot be recovered. Export JSON to compare work over time without making additional AI calls.

## What changes

- Agents are asked for concise progress, handoffs and completion reports. Important constraints, code, evidence and requested explanations take priority over brevity. No reasoning-effort or hard output-token limit is imposed.
- **Work together** allows two repair rounds per original task by default. Change **Settings → Automatic repair rounds** from 0 to 5. Retries, answers, restarts and other continuations retain the original task's spent count. An exhausted task makes no further repair calls on Retry; raise the setting before retrying, or start a new task for a new scope. Raising the limit changes the total allowance, not the number already spent. An interrupted round resumes without charging another round.
- Reviews batch consequential defects and unmet explicit requirements into one `relay-review` findings block, with evidence, impact, the smallest fix and an acceptance check. The app displays it as readable findings. Optional improvements are non-blocking. A bare “Changes needed”, malformed findings or a conflicting verdict pauses the task without an automatic format-repair call. This validates the handoff, not the truth or importance of the reviewer's claims.
- Only affected implementation owners repair. Only the reviewers who raised those blockers recheck them, using the saved findings and original message IDs. Rechecks cover those issues and regressions directly caused by the repairs; they must not reopen settled decisions or unrelated improvements. Explicit new user direction still takes priority. Both reviewers run for the initial review, or after user direction opens a broader work pass.
- Repeated identical blockers pause early, ignoring changes to narration and finding order. An explicit Retry can use a remaining round; it never resets the budget. Existing saved cursors retain their recorded round count; rounds discarded by older versions cannot be reconstructed by this change.
- Ordinary follow-ups wait for the next turn instead of killing working agents. **Intervene** interrupts active agent turns for an urgent correction, keeping partial work. In Work together, messages beginning with “stop”, “wait”, “cancel”, “no”, “actually”, “correction”, “don't” or “do not” also interrupt. Use the task's **Stop** control to cancel the task itself.
- When experimental Codex session reuse is enabled, native compaction keeps its saved context. The next turn still carries the task goal, current project rules and changed-file briefing. Access/model changes and explicit context resets still start fresh.

## Accounting

Each CLI invocation has a separate row in the local `relay.sqlite` database's `usage_invocations` table. Response rewrites, multipart reviews and failed-resume fallbacks add to the Relay message's total instead of overwriting earlier calls. Updates within one invocation replace its snapshot.

Records contain task/session/message identifiers, agent, configured model, workflow stage, reason, repair round, fresh/resumed state, compaction, timestamps, outcome, prompt/history character counts, reply characters, stream-update count, and counts of recorded files/checks. A check count is not proof that checks passed. The policy version enables later comparisons. Prompt measurements cover Relay's supplied text, not provider system prompts, native session context, images, tool results or exact tokenization.

Reported tokens and costs stay separate from character counts. Missing usage is **unknown**, never a fabricated zero. Known subtotals remain visible and are labelled **partial** where an invocation is missing or only intermediate usage was available. An interruption can spend tokens without a final report; Relay cannot reconstruct those unseen tokens.

Codex resumed thread totals are differenced against the previous invocation. Claude assistant steps are deduplicated by message ID; ordinary fresh calls use the final result when available. Resumed Claude results can include the entire session's spend, so Relay records observed current-call steps as a partial subtotal and leaves cost unknown rather than double-counting prior usage. It does not invent a baseline for imported sessions. See [Anthropic's cost-tracking documentation](https://code.claude.com/docs/en/agent-sdk/cost-tracking).

The diagnostics contain no raw prompts, replies, credentials, file contents or tool output. They remain local until you export/share them. Completed records expire after **30 days**, capped at **10,000 calls**; active calls are kept until they finish. Aggregate historical usage stays in the existing usage tables. Deleted sessions retain measurement identifiers for this retention period, alongside the existing aggregate usage retention.

## Evaluate before changing context defaults

Inspect the first 10–20 calls for missing reports and unexpected retries. Compare similar completed tasks over several days: known tokens, incomplete calls, repair rounds, interruptions, reply size, repeated investigations and missed instructions. Do not treat a lower total with more unknown calls as a saving.

Ordinary Claude session persistence and Codex's opt-in default are unchanged. Full access Work together tasks can now use either the [protected-history trial](CONTEXT-TRIAL.md) or the separate [Claude session-reuse trial](CLAUDE-THREADS.md). Both remain off by default. First establish reliable usage and quality evidence; no percentage saving is claimed.

Work together accepts a terminal `[[relay:done]]` inline or on its own line in Start or Plan. The Plan agent is instructed to use it only when no implementation, investigation or verification remains. This skips unnecessary Build and review calls. Quoted or fenced examples do not count; questions and queued user direction still take priority. A completion marker during Build cannot bypass peer review.

API: `GET /api/usage-diagnostics?project=<id>&days=7|30|90` uses the same project selection and access controls as analytics. Diagnostics cover at most their 30-day retention even when historical analytics show 90 days.
