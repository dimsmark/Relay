# Relay 0.2.11

- Work together now reserves automatic repairs for actionable defects and unmet requirements. Optional improvements remain non-blocking.
- Reviewers batch evidence, impact, fixes and verification into readable findings. Repair turns address those findings; focused rechecks run only for the reviewers who raised them.
- Repair budgets now span the original task and its retries, answers and continuations. Retry no longer resets the count. Raise Automatic repair rounds before retrying an exhausted task; completed work is preserved.
- Unclassified or inconsistent repair requests pause without spending an extra agent call on response formatting.

Context-trial and session-reuse settings are unchanged. Actual usage savings depend on the work and remain to be measured.
