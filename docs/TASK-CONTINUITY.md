# Task continuity

Open Notebook → Task continuity to see up to 30 recent reports in this session. Use **Use as draft** to copy a rule into the decision form. Review the wording and choose **Add** to share it with both agents across future sessions in this project. A quote indicates an exact substring match against a user message in this task. The surrounding context still matters.

Relay asks both agents to report consequential changes during ordinary turns. Completed reports are stored with their messages. A new report under the same agent, task and key updates the current view. Earlier versions remain in chat. Each task briefing considers the last 100 completed agent messages carrying evidence or reports in that task lineage, prioritizing violations within a 3,000-character record budget. The session view uses the same lookback across tasks. Existing conversation history and accepted project decisions remain separate.

Results reflect agent observations. Missing evidence, a failed command in the reporting turn or subsequent recorded file edits can downgrade a pass to unverified. These signals can include unrelated commands and edits. Work together pauses if a peer review reports an evidenced violation and also returns Pass. Actionable fixes still use the regular review findings and repair budget.

Relay does not execute commands supplied in a report. It makes no separate model call to extract decisions. Missing or malformed reports may leave gaps. Existing messages are not backfilled. No global CLI settings change.
