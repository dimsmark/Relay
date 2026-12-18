# Relay Desktop 0.3.1

Task continuity helps Codex and Claude Code stay consistent with decisions made earlier in a task.

- Agents report consequential decisions, assumptions, open questions and verification results during ordinary turns. Relay stores them with the conversation.
- Task briefings, handoffs, retries and session recovery include the relevant records, with violations prioritized within a fixed size budget.
- Open Notebook → Task continuity to review recent reports. Use **Use as draft** to turn one into a project rule that both agents will follow.
- A pass is downgraded to unverified when evidence is missing or later edits follow it. If a peer review reports a violation and also passes, work pauses.
- No extra model calls are made to extract decisions, and Relay never runs commands supplied in a report.

Reports reflect agent observations and may have gaps. This release has been tested with simulated Codex and Claude turns; wider live use will show how well it works. Earlier messages are not backfilled.
