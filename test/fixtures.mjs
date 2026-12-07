// Shared test helpers (no tests here).

// A handoff brief that passes Relay's structure check.
export const brief=tag=>['## Goal','Ship the request ('+tag+').','## Constraints','Keep the style.','## Decisions','Use the existing queue.',
  '## Assumptions','Defaults are fine.','## Relevant files','None mentioned.','## Acceptance checks','Tests pass.','## Next action','Implement it.','## Blockers','None.'].join('\n');
