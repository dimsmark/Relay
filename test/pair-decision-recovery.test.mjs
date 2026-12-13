// Build together: a Decide output without usable work assignments must stop at Decide (after one rewrite),
// never skip Build and block at Check with "nothing to check". Tasks already stuck that way (a saved Decide
// with no usable assignments) recover at Decide, judged by parsing the saved decision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { routes } from '../public/routes.js';
import { planOf, unusableDecision } from '../src/workflows/pair.mjs';

const stages = routes.pair.stages;
const decideAt = stages.findIndex(s => s.role === 'assign');
const buildAt = stages.findIndex(s => s.role === 'pair-build');
const checkAt = stages.length - 1;

function fixture(t) {
  const data = mkdtempSync(path.join(os.tmpdir(), 'relay-decide-data-'));
  const folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-decide-proj-')));
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-decide-home-')));
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  writeFileSync(path.join(folder, 'ui.js'), 'ui v1\n');
  writeFileSync(path.join(folder, 'server.js'), 'server v1\n');
  const db = openStore(data, folder);
  const raw = new DatabaseSync(path.join(data, 'relay.sqlite'));
  t.after(() => { raw.close(); db.close(); for (const d of [data, folder, home]) rmSync(d, {force: true, recursive: true}); });
  const runs = [];
  return {
    db, raw, folder, runs,
    add(text) { return db.enqueue({text, requestKey: text, projectId: db.defaultProject.id, mode: 'pair', access: 'project', settings: db.settings()}); },
    run(answer) {
      const queue = createQueue(db, job => runTask(db, job, new Proxy({}, {get: () => async call => {
        runs.push({agent: call.agent, stage: stages[job.step].stage, prompt: call.prompt});
        return answer({...call, stage: stages[job.step].stage, job});
      }})));
      return queue.drain();
    }
  };
}

const findings = who => '## Findings\n' + who + ' looked at ui.js and server.js.\n## Suggested approach\nSplit by file.\n## Risks\nNone.\n## Checks\nRead the files.';
const sections = ['## Chosen approach', 'Treat the message as a connectivity check.', '## Alternatives considered', 'None.', '## Objections and resolutions', 'None.',
  '## Remaining uncertainty', 'None.', '## Next action', 'Nothing to build.', '## Acceptance checks', 'Relay responds.'];
const block = value => ['```relay-assignments', JSON.stringify(value), '```'];
const noBlock = sections.join('\n');
const bothNull = [...sections, ...block({claude: null, codex: null})].join('\n');
const valid = [...sections, ...block({claude: {task: 'Update the UI', paths: ['ui.js']}, codex: {task: 'Update the server', paths: ['server.js']}})].join('\n');

function edit(call, file, data) {
  const full = path.join(call.folder, file);
  writeFileSync(full, data);
  call.edited = [...(call.edited || []), full];
  call.onEvidence?.({files: call.edited, checks: []});
}
// decide(n): the Decide output for the n-th Decide call of the test (0-based).
function team(decide) {
  let decisions = 0;
  return async call => {
    if (call.stage === 'Investigate') return findings(call.agent);
    if (call.stage === 'Decide') return decide(decisions++, call);
    if (call.stage === 'Build' || call.stage === 'Fix') {
      const file = call.agent === 'claude' ? 'ui.js' : 'server.js';
      edit(call, file, file + ' v2\n');
      return 'Changed ' + file + '.';
    }
    return '## Findings\nNone\n## Coverage\nFull\n## Verdict\nPass';
  };
}

test('a Decide without a relay-assignments block is rewritten once, then stops at Decide before Build', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Okay this should be working now');
  await f.run(team(() => noBlock));
  assert.equal(f.db.task(task).state, 'error');
  assert.equal(f.runs.filter(r => r.stage === 'Decide').length, 2, 'one bounded rewrite');
  assert.match(f.runs.filter(r => r.stage === 'Decide')[1].prompt, /no fenced relay-assignments block/);
  assert.match(f.runs.filter(r => r.stage === 'Decide')[1].prompt, /do not invent work/);
  assert.ok(!f.runs.some(r => r.stage === 'Build'), 'Build never ran');
  const decide = f.db.messages(session).filter(m => m.step === decideAt).at(-1);
  assert.equal(decide.state, 'error');
  assert.match(decide.detail, /relay-assignments/);
  assert.ok(!f.db.messages(session).some(m => m.step === checkAt), 'Check never ran');
  assert.equal(f.db.recoveryPoint(f.db.defaultProject.id, task).step, decideAt);
});

test('a Decide that assigns no work to either agent is refused like a missing block', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Both null');
  await f.run(team(() => bothNull));
  assert.equal(f.db.task(task).state, 'error');
  assert.equal(f.runs.filter(r => r.stage === 'Decide').length, 2);
  assert.match(f.db.messages(session).filter(m => m.step === decideAt).at(-1).detail, /assigns no work to either agent/);
  assert.ok(!f.runs.some(r => r.stage === 'Build'));
});

test('a malformed decision repaired by the rewrite builds normally', async t => {
  const f = fixture(t);
  const {task} = f.add('Repaired decision');
  await f.run(team(n => n === 0 ? [...sections, '```relay-assignments', '{not json', '```'].join('\n') : valid));
  assert.equal(f.db.task(task).state, 'done');
  assert.match(f.runs.filter(r => r.stage === 'Decide')[1].prompt, /is not valid JSON/);
  assert.deepEqual(f.runs.filter(r => r.stage === 'Build').map(r => r.agent).sort(), ['claude', 'codex']);
});

// Recreates the stuck task from before the fix: a Decide saved as done without usable assignments,
// Build to Re-review skipped, and Check blocked with "nothing to check".
function legacyStuck(f, text) {
  const {task, session} = f.add('Legacy ' + text.length);
  f.raw.prepare("UPDATE tasks SET state='running', started=? WHERE id=?").run(Date.now(), task);
  for (let step = 0; step < checkAt; step++) {
    const agent = step === decideAt ? 'codex' : 'claude';
    const id = f.db.startAgent(session, agent, 'pair', false, null, 'read', stages[step].stage, task, step);
    f.db.finish(id, step < buildAt ? 'done' : 'skipped', step === decideAt ? text : step === 0 ? findings(agent) : '', step < buildAt ? null : 'No assignments');
  }
  const id = f.db.startAgent(session, 'relay', 'pair', true, null, 'project', 'Check', task, checkAt);
  f.db.finish(id, 'error', '', 'There is nothing to check: no agent saved changes.');
  f.raw.prepare("UPDATE tasks SET state='blocked', finished=? WHERE id=?").run(Date.now(), task);
  return {task, session};
}

test('an already blocked task whose saved decision assigned no work recovers at Decide, not Cross-review', async t => {
  const f = fixture(t);
  const {task} = legacyStuck(f, bothNull);
  assert.equal(f.db.task(task).state, 'blocked');
  assert.equal(f.db.recoveryPoint(f.db.defaultProject.id, task).step, decideAt);
  f.db.enqueueRecovery(f.db.defaultProject.id, task, 'retry');
  await f.run(team(() => valid));
  const prompt = f.runs.find(r => r.stage === 'Decide').prompt;
  assert.match(prompt, /previous decision at this stage could not be built/);
  assert.match(prompt, /assigns no work to either agent/);
  // Earlier attempts may have saved work: the note must not deny it, and must ask the agent to keep it.
  assert.doesNotMatch(prompt, /no agent changed any files/);
  assert.match(prompt, /may already have changed files: inspect the current state of the relevant files, keep changes that are already in place/);
  assert.deepEqual(f.runs.map(r => r.stage)[0], 'Decide', 'Investigate is not repeated');
  assert.deepEqual(f.runs.filter(r => r.stage === 'Build').map(r => r.agent).sort(), ['claude', 'codex']);
  assert.equal(f.db.tasks(f.db.task(task).session).at(-1).state, 'done');
});

test('a saved decision without a block also recovers at Decide; a valid one keeps normal recovery', async t => {
  const f = fixture(t);
  const missing = legacyStuck(f, noBlock);
  assert.equal(f.db.recoveryPoint(f.db.defaultProject.id, missing.task).step, decideAt);
  // A valid plan with no saved work stays a Check problem (resumes at the review, as before), not a re-decide.
  const g = fixture(t);
  const kept = legacyStuck(g, valid);
  assert.equal(g.db.recoveryPoint(g.db.defaultProject.id, kept.task).step, stages.findIndex(s => s.role === 'cross-review'));
});

test('Build stops with an actionable error when the saved decision is unusable', async t => {
  const f = fixture(t);
  const {task, session} = legacyStuck(f, bothNull);
  // Continue past Decide on purpose: Build must refuse rather than skip every later stage.
  f.raw.prepare("UPDATE tasks SET state='error' WHERE id=?").run(task);
  const point = f.db.recoveryPoint(f.db.defaultProject.id, task);
  assert.equal(point.step, decideAt);
  f.db.enqueueRecovery(f.db.defaultProject.id, task, 'continue');
  await f.run(team(() => valid));
  assert.ok(!f.runs.some(r => r.stage === 'Build'), 'no agent was asked to build');
  const build = f.db.messages(session).filter(m => m.step === buildAt).at(-1);
  assert.equal(build.author, 'relay');
  assert.equal(build.state, 'error');
  assert.match(build.detail, /Decide produced no usable work assignments \(its relay-assignments block assigns no work to either agent\)/);
  assert.match(build.detail, /retry from Decide/);
  assert.ok(!f.db.messages(session).some(m => m.step === checkAt && m.task !== task), 'Check is not reached');
  const latest = f.db.tasks(session).at(-1);
  assert.equal(latest.state, 'error');
  assert.equal(f.db.recoveryPoint(f.db.defaultProject.id, latest.id).step, decideAt, 'and Retry goes back to Decide');
});

test('planOf refuses decisions the parser flags, and says why', () => {
  const store = text => ({lineage: () => [{id: 1, step: decideAt, state: 'done', text}]});
  const job = {id: 1, mode: 'pair'};
  assert.deepEqual(planOf(job, store(valid)).assignments.claude.paths, ['ui.js']);
  for (const [text, why] of [[noBlock, /no fenced relay-assignments block/], [bothNull, /assigns no work/],
    [[...sections, ...block({claude: {task: 'a', paths: ['src/']}, codex: {task: 'b', paths: ['src/a.js']}})].join('\n'), /same files/]]) {
    const plan = planOf(job, store(text));
    assert.equal(plan.assignments, null);
    assert.match(plan.problem, why);
    assert.match(unusableDecision(plan), /retry from Decide/);
    // Scoped to the decision: it must not claim that no saved work exists.
    assert.match(unusableDecision(plan), /cannot continue with this decision\. Existing files were left unchanged\./);
    assert.doesNotMatch(unusableDecision(plan), /nothing was built/);
  }
  assert.match(planOf(job, {lineage: () => []}).problem, /no Decide stage has completed/);
});
