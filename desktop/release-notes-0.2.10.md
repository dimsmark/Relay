# Relay Desktop 0.2.10

## Stop unnecessary collaboration work

- Completion signals now work at the end of a sentence as well as on a separate line. Quoted examples and fenced code do not count as completion signals.
- Collaboration planning can finish when neither agent has work remaining, skipping unnecessary Build and peer-review calls.
- Follow-ups queued during completion still receive a turn.

## Optional context experiments

- Compact history now supports fresh Full access collaboration turns, preserving user instructions, current task lineage and recent work while keeping older reports retrievable.
- A separate Continue Claude collaboration sessions setting lets Claude reuse a native session within one Full access task. Later turns receive new messages, current requirements and changed-file guidance.
- Both agents have independent context reset controls. Resumed Claude usage is recorded as a partial observed subtotal to avoid counting cumulative session totals again.

Both experiments remain off by default. Real-use context quality and token savings still need evaluation; this release makes no quantified savings claim.
