# Compact history trial

An opt-in, local experiment to reduce repeated agent reports without replacing the conversation with an AI summary. Enable **Settings → Compact history trial** in a build containing this change. It is off by default and does not change native session-reuse settings.

## First trial scope

Fresh turns in single-agent **Codex**, **Claude Code**, and **Work together** tasks with **Full access** qualify. Read-only, Project edits, imported Claude sessions, saved Codex threads, side questions and other multi-agent workflows keep their existing behavior. Do not increase a task's permissions just to use this trial. Restricted-mode retrieval needs a dedicated scoped tool before those modes can participate.

Work together retains the complete current task lineage, including earlier attempts, plans, peer findings and queued directions. Each concurrent turn owns a separate archive; one agent finishing cannot remove the other's snapshot. This does not yet reduce reports accumulated within a single long task. Codex's separate session-reuse option already supports Work together; when it is enabled, saved context takes precedence over this trial.

Eligible prompts retain every non-withdrawn user message verbatim, in chronological order, with message IDs and pointers to the preceding message. They also retain the last six completed non-user messages, partial work labelled by status, and all messages in the current task. Withdrawn/skipped directions remain labelled in the archive and are excluded from active instructions. Existing goal, follow-up, project-rule, accepted-decision and to-do briefing remains in place. This is a protected source ledger, not an automatically inferred list of active decisions.

Older agent reports remain in Relay's database. During an eligible turn, a private temporary snapshot exposes this session's messages, original attachment references, and recorded file/check evidence through a read-only Node helper. Agents can search literal text, page through results, retrieve a message by ID, and recover every chunk of a long message. The prompt requires retrieval before relying on ambiguous approvals, older decisions, rejected approaches or missing references. A proposal is not automatically treated as a decision; historical approvals are not ongoing authorization. Historical checks still require current-file verification.

If the snapshot fails, protected context exceeds the prompt budget, or the resulting prompt is not smaller, Relay uses its **existing** prompt builder and records a bypass reason. The existing builder can truncate long history; fallback is not a promise of complete context preservation.

## Privacy and cleanup

The snapshot contains conversation text, so it may contain sensitive information already present in the conversation. It stays outside the project, under the current user's temporary directory in `relay-context-trial`, and is removed after the turn finishes, fails, pauses for questions or is interrupted. If the host is killed or removal fails, abandoned snapshots older than 24 hours are removed at the next eligible trial. This is opportunistic cleanup, not a background retention service. The original conversation remains in Relay.

Snapshots are capped at 10 MiB per turn. Retrieval is local and adds no AI summarization calls. Retrieval responses still consume model input. The helper records only lookup counts and returned character counts in usage diagnostics; it does not copy queries or retrieved text into those logs.

## Evaluation

Usage diagnostics shows applied trial calls, the difference from the ordinary prompt's character count, and helper lookups. JSON exports include `contextTrial` (policy, applied status, reason, baseline prompt characters and retained/omitted counts), `historyRetrievals`, and `historyRetrievedChars`. These are character measurements, not estimated token savings. Provider-reported usage remains the token measure.

Compare representative completed tasks with the trial on/off, keeping model, permissions and session-reuse settings fixed. Record missed constraints, incorrect acceptance/permission inferences, repeated investigation, unnecessary retrieval and user corrections alongside tokens, retries and outcome. Disable the toggle to return future turns to ordinary prompts. Already running turns finish with the snapshot they started with.

Automated tests verify prompt preservation, archive recovery, pagination, opt-out, scope gates, overflow fallback, measurement and cleanup without provider calls. They cannot establish model recall, zero context rot or production savings. [Claude collaboration session reuse](CLAUDE-THREADS.md) is a separate opt-in experiment and takes precedence for Claude. Semantic task-state summaries remain future work.
