// Build together in the shared project folder (pair.mjs "Shared folder"): no copies, no commits, no merge;
// a change outside the assignments stops both agents without reverting anything; the project's checks run
// once at the end and a failure is fixed by one agent at a time (Claude Code, Codex, Claude Code), at most
// three attempts per task; tasks that used separate copies can't continue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync, symlinkSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { routes } from '../public/routes.js';
import { gitAvailable, git } from '../src/projects/workspaces.mjs';
import { maxFixes, fixerFor, restorePointFor, sharedDir } from '../src/workflows/pair.mjs';
import { createSnapshots } from '../src/projects/snapshots.mjs';

const has = await gitAvailable();
const stages = routes.pair.stages;
const last = stages.length - 1;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// An agent’s edit through its file tools: the file is written and named in the agent’s edit records, as
// the adapters report them (onEvidence). Relay checks that every change to an agent’s files is in its records.
function edit(call, file, data) {
  const full = path.join(call.folder, file);
  writeFileSync(full, data);
  call.edited = [...(call.edited || []), full];
  call.onEvidence?.({files: call.edited, checks: []});
}

// A project with ui.js (Claude's), server.js (Codex's) and, with `checks`, a test folder whose check passes
// only when ui.js contains "passes"; each run appends to RELAY_CHECK_LOG and writes coverage.txt (a file
// nobody is assigned) in the project.
async function fixture(t, {repo = false, checks = false} = {}) {
  const data = mkdtempSync(path.join(os.tmpdir(), 'relay-shared-data-'));
  const folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-shared-proj-')));
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-shared-home-')));
  const saved = {worktrees: process.env.RELAY_WORKTREES, log: process.env.RELAY_CHECK_LOG, context: process.env.NODE_TEST_CONTEXT};
  // The project's own node --test must run as a top-level run, not as a child of this test runner.
  delete process.env.NODE_TEST_CONTEXT;
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.RELAY_CHECK_LOG = path.join(home, 'checks.log');
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  writeFileSync(path.join(folder, 'ui.js'), 'ui v1\n');
  writeFileSync(path.join(folder, 'server.js'), 'server v1\n');
  if (checks) {
    mkdirSync(path.join(folder, 'test'));
    writeFileSync(path.join(folder, 'test', 'ui.test.mjs'), [
      "import { test } from 'node:test';", "import assert from 'node:assert';", "import fs from 'node:fs';",
      "test('ui', () => {",
      "  fs.appendFileSync(process.env.RELAY_CHECK_LOG, Date.now() + '\\n');",
      "  fs.writeFileSync('coverage.txt', String(Date.now()));",
      "  assert.ok(fs.readFileSync('ui.js', 'utf8').includes('passes'), 'ui.js does not pass yet');",
      "});", ''].join('\n'));
  }
  if (repo) {
    await git(['init', '-q'], {cwd: folder});
    await git(['add', '-A'], {cwd: folder});
    await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start'], {cwd: folder});
  }
  const db = openStore(data, folder);
  t.after(() => {
    db.close();
    process.env.RELAY_WORKTREES = saved.worktrees; process.env.RELAY_CHECK_LOG = saved.log;
    if (saved.context != null) process.env.NODE_TEST_CONTEXT = saved.context;
    for (const d of [data, folder, home]) rmSync(d, {force: true, recursive: true});
  });
  const runs = [];
  return {
    db, folder, home, runs,
    checkRuns: () => existsSync(process.env.RELAY_CHECK_LOG) ? readFileSync(process.env.RELAY_CHECK_LOG, 'utf8').trim().split('\n').map(Number) : [],
    add(text) { return db.enqueue({text, requestKey: text, projectId: db.defaultProject.id, mode: 'pair', access: 'project', settings: db.settings()}); },
    retry(task) { const latest = db.tasks(db.task(task).session).at(-1); return db.enqueueRecovery(db.defaultProject.id, latest.id, 'retry'); },
    latest(task) { return db.tasks(db.task(task).session).at(-1); },
    // around(job, go): what the server does around a task (server.mjs executeJob); go() runs it.
    run(answer, onJob, around = (job, go) => go()) {
      const queue = createQueue(db, job => { onJob?.(job); return around(job, () => runTask(db, job, new Proxy({}, {get: () => async call => {
        const entry = {agent: call.agent, stage: stages[job.step].stage, step: job.step, folder: call.folder, prompt: call.prompt, start: Date.now()};
        runs.push(entry);
        try { return await answer({...call, stage: entry.stage, job}); } finally { entry.end = Date.now(); }
      }})))});
      return queue.drain();
    }
  };
}

const decision = (claude = ['ui.js'], codex = ['server.js']) => ['## Chosen approach', 'Split by file.', '## Alternatives considered', 'None.', '## Objections and resolutions', 'None.',
  '## Remaining uncertainty', 'None.', '## Next action', 'Build.', '## Acceptance checks', 'Tests pass.',
  '```relay-assignments', JSON.stringify({claude: {task: 'UI', paths: claude}, codex: {task: 'Server', paths: codex}}), '```'].join('\n');
const pass = '## Findings\nNone\n## Coverage\nFull\n## Verdict\nPass';
// build(call) runs for Build turns; fix(call) for the turns that fix failed checks (Relay's last stage).
// investigate(call) runs at the start of each Investigate turn (for example, you editing a file meanwhile).
function team({build, fix, investigate} = {}) {
  return async call => {
    if (call.stage === 'Investigate') investigate?.(call);
    if (call.stage === 'Investigate') return '## Findings\nui.js and server.js.\n## Suggested approach\nSplit.\n## Risks\nNone.\n## Checks\nTests.';
    if (call.stage === 'Decide') return decision();
    if (call.stage === 'Build' || call.stage === 'Fix') {
      if (build) return build(call);
      const file = call.agent === 'claude' ? 'ui.js' : 'server.js';
      edit(call, file, file + ' v2 by ' + call.agent + '\n');
      return 'Changed ' + file + '.';
    }
    if (call.stage === 'Cross-review' || call.stage === 'Re-review') return pass;
    if (call.stage === stages[last].stage) return fix ? fix(call) : 'Nothing to fix.';
    return '?';
  };
}
const relayAt = (f, session, step) => f.db.messages(session).filter(m => m.author === 'relay' && m.step === step);

test('in a Git project nothing Git-side changes: no copy, branch, commit, stash or index write; the edits are uncommitted', {skip: !has && 'git missing'}, async t => {
  const f = await fixture(t, {repo: true});
  const gitFile = name => readFileSync(path.join(f.folder, '.git', name));
  const before = {index: gitFile('index'), head: gitFile('HEAD'), refs: await git(['for-each-ref'], {cwd: f.folder}), worktrees: await git(['worktree', 'list'], {cwd: f.folder})};
  const {task} = f.add('Shared in a repository');
  await f.run(team());
  assert.equal(f.db.task(task).state, 'done');
  for (const r of f.runs) assert.equal(r.folder, f.folder);
  assert.deepEqual(gitFile('index'), before.index, '.git/index byte for byte');
  assert.deepEqual(gitFile('HEAD'), before.head);
  assert.equal(await git(['for-each-ref'], {cwd: f.folder}), before.refs, 'no branch, tag or Relay ref');
  assert.equal(await git(['worktree', 'list'], {cwd: f.folder}), before.worktrees);
  assert.equal(await git(['stash', 'list'], {cwd: f.folder}), '');
  assert.equal(await git(['rev-list', '--count', 'HEAD'], {cwd: f.folder}), '1\n', 'no commit');
  assert.match(await git(['status', '--porcelain'], {cwd: f.folder}), /^ M server\.js\n M ui\.js\n$/);
  assert.ok(!existsSync(process.env.RELAY_WORKTREES));
});

for (const repo of [false, true]) {
  test('a change outside both assignments stops both agents, keeps the file and blocks; Retry continues without stopping for it again' + (repo ? ' (Git project)' : ' (no Git)'), {skip: repo && !has && 'git missing'}, async t => {
    const f = await fixture(t, {repo});
    const {task, session} = f.add('Wander outside');
    let first = true;
    await f.run(team({build: async call => {
      if (call.agent === 'codex') {
        edit(call, 'server.js', 'server v2\n');
        if (first) edit(call, 'extra.js', 'not anyone’s\n');
        first = false;
        return 'Done.';
      }
      // Claude is still working when Codex finishes: Relay stops it.
      await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 3000); call.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, {once: true}); });
      edit(call, 'ui.js', 'ui v2\n');
      return 'Done.';
    }}));
    assert.equal(f.db.task(task).state, 'blocked');
    assert.equal(readFileSync(path.join(f.folder, 'extra.js'), 'utf8'), 'not anyone’s\n', 'nothing reverted');
    const stop = relayAt(f, session, stages.findIndex(s => s.role === 'pair-build')).at(-1);
    assert.equal(stop.state, 'error');
    assert.match(stop.text, /Files outside both agents’ assignments changed: `extra\.js`/);
    assert.match(stop.text, /Nothing was reverted/);
    const builds = f.db.messages(session).filter(m => m.stage === 'Build' && m.author !== 'relay');
    assert.deepEqual(builds.map(m => [m.author, m.state]).sort(), [['claude', 'stopped'], ['codex', 'done']]);
    assert.match(builds.find(m => m.author === 'claude').detail, /Stopped by Relay/);
    // Retry: only Claude builds again; extra.js (unchanged) no longer stops the task.
    f.runs.length = 0;
    f.retry(task);
    await f.run(team({build: call => { edit(call, 'ui.js', 'ui v2\n'); return 'Done.'; }}));
    assert.equal(f.latest(task).state, 'done', JSON.stringify(f.db.messages(session).filter(m => m.state === 'error').map(m => m.detail)));
    assert.deepEqual(f.runs.filter(r => r.stage === 'Build').map(r => r.agent), ['claude']);
    assert.ok(existsSync(path.join(f.folder, 'extra.js')));
  });
}

test('an agent that edits the other agent’s file is reported from its own edit records, and nothing is reverted', async t => {
  const f = await fixture(t);
  const {task, session} = f.add('Edit the other file');
  await f.run(team({build: call => {
    if (call.agent === 'claude') {
      const theirs = path.join(call.folder, 'server.js');
      writeFileSync(theirs, 'server changed by claude\n');
      call.onEvidence?.({files: [theirs], checks: []});
    }
    return 'Done.';
  }}));
  assert.equal(f.db.task(task).state, 'blocked');
  const stop = f.db.messages(session).filter(m => m.author === 'relay' && m.state === 'error').at(-1);
  assert.match(stop.text, /Claude Code edited files assigned to Codex: `server\.js`/);
  assert.equal(readFileSync(path.join(f.folder, 'server.js'), 'utf8'), 'server changed by claude\n');
});

test('checks run once, after every agent turn; a file the checks write does not stop the task', async t => {
  const f = await fixture(t, {checks: true});
  const {task, session} = f.add('Checks pass');
  await f.run(team({build: call => {
    edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', call.agent === 'claude' ? 'ui passes\n' : 'server v2\n');
    return 'Done.';
  }}));
  assert.equal(f.db.task(task).state, 'done', JSON.stringify(f.db.messages(session).filter(m => m.state === 'error').map(m => m.detail)));
  const runs = f.checkRuns();
  assert.equal(runs.length, 1, 'once');
  assert.ok(runs[0] >= Math.max(...f.runs.map(r => r.end)), 'after every agent turn');
  const check = relayAt(f, session, last).at(-1);
  assert.match(check.text, /Checks passed: `node --test` \(exit 0\) in your folder/);
  assert.match(check.text, /The checks wrote 1 file in your folder \(for example `coverage\.txt`\)/);
  assert.ok(existsSync(path.join(f.folder, 'coverage.txt')));
  assert.equal(f.db.pairWorkFor(session)[0].check.state, 'passed');
});

test('failed checks: Claude Code, Codex, Claude Code fix one at a time, then Relay stops and asks; the count survives Retry, and Retry re-runs the checks after a fix by hand', async t => {
  const f = await fixture(t, {checks: true});
  const {task, session} = f.add('Checks keep failing');
  const fixes = [];
  const answer = team({fix: call => { fixes.push({agent: call.agent, start: Date.now()}); edit(call, 'ui.js', 'still failing ' + fixes.length + '\n'); return 'Tried.'; }});
  await f.run(answer);
  assert.equal(f.db.task(task).state, 'blocked');
  assert.equal(maxFixes, 3);
  assert.deepEqual(fixes.map(x => x.agent), ['claude', 'codex', 'claude']);
  assert.deepEqual([0, 1, 2].map(fixerFor), ['claude', 'codex', 'claude']);
  assert.equal(f.checkRuns().length, 4, 'one run, then one after each fix');
  // Fix turns never overlap, and each gets the failure output and its attempt number.
  const turns = f.runs.filter(r => r.step === last);
  for (let i = 1; i < turns.length; i++) assert.ok(turns[i].start >= turns[i - 1].end);
  turns.forEach((r, i) => { assert.match(r.prompt, new RegExp('fix attempt ' + (i + 1) + ' of 3')); assert.match(r.prompt, /ui\.js does not pass yet/); assert.match(r.prompt, /server\.js/, 'may change either agent’s files'); });
  const stop = relayAt(f, session, last).at(-1);
  assert.equal(stop.state, 'error');
  assert.match(stop.detail, /after 3 fix attempts/);
  assert.match(stop.text, /used all 3 fix attempts/);
  assert.equal(f.db.pairWorkFor(session)[0].check.attempts, 3);
  // Retry: no more fix turns; the checks run once more.
  f.runs.length = 0;
  f.retry(task);
  await f.run(answer);
  assert.equal(f.latest(task).state, 'blocked');
  assert.equal(f.runs.length, 0, 'no agent turn');
  assert.equal(f.checkRuns().length, 5);
  // Fixed by hand: Retry passes.
  writeFileSync(path.join(f.folder, 'ui.js'), 'ui passes (by hand)\n');
  f.retry(task);
  await f.run(answer);
  assert.equal(f.latest(task).state, 'done');
  assert.equal(f.checkRuns().length, 6);
});

test('a fix on the second attempt finishes the task', async t => {
  const f = await fixture(t, {checks: true});
  const {task, session} = f.add('Second fix works');
  const fixes = [];
  await f.run(team({fix: call => { fixes.push(call.agent); edit(call, 'ui.js', fixes.length === 2 ? 'ui passes\n' : 'nope\n'); return 'Fixed.'; }}));
  assert.equal(f.db.task(task).state, 'done');
  assert.deepEqual(fixes, ['claude', 'codex']);
  assert.equal(f.checkRuns().length, 3);
  assert.equal(f.db.pairWorkFor(session)[0].check.attempts, 2);
});

test('a test fix that changes a file outside both assignments stops the task', async t => {
  const f = await fixture(t, {checks: true});
  const {task, session} = f.add('Fix wanders');
  await f.run(team({fix: call => { edit(call, 'other.js', 'x\n'); return 'Fixed elsewhere.'; }}));
  assert.equal(f.db.task(task).state, 'blocked');
  assert.match(f.db.messages(session).filter(m => m.author === 'relay' && m.state === 'error').at(-1).text, /`other\.js`/);
  assert.equal(f.checkRuns().length, 1, 'checks do not run again after a stop');
});

test('the restore point for the assigned files is requested before the agents edit, with both agents’ paths', async t => {
  const f = await fixture(t);
  const calls = [];
  const {task} = f.add('Restore point');
  await f.run(team({build: call => { calls.push({build: call.agent}); edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', 'v2\n'); return 'Done.'; }}),
    job => { job.scopedRestorePoint = async paths => { calls.push({paths: [...paths].sort()}); return true; }; });
  assert.equal(f.db.task(task).state, 'done');
  assert.deepEqual(calls[0], {paths: ['server.js', 'ui.js']});
  assert.ok(calls.findIndex(c => c.build) > 0);
});

test('a task that used separate Git copies can’t continue: no agent edits, and it says to start a new task', async t => {
  const f = await fixture(t);
  const {task, session} = f.add('Old task');
  let fail = true;
  const answer = team();
  await f.run(call => { if (call.stage === 'Investigate' && call.agent === 'codex' && fail) { fail = false; throw new Error('crash'); } return answer(call); });
  assert.equal(f.db.task(task).state, 'error');
  f.db.savePairWork(task, 'base', {commit: 'abc123', top: f.folder, prefix: '', at: Date.now()});
  f.runs.length = 0;
  f.retry(task);
  await f.run(answer);
  assert.equal(f.latest(task).state, 'blocked');
  assert.ok(!f.runs.some(r => r.stage === 'Build'), 'no Build turn');
  const stop = f.db.messages(session).filter(m => m.author === 'relay' && m.state === 'error').at(-1);
  assert.match(stop.text, /separate Git copies[^]*Start a new task/);
  assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), 'ui v1\n');
});

// A project whose package.json has a "build" script (build.mjs: passes once server.js contains "builds") and,
// with `tests`, a "test" script (node --test on the fixture's ui test). Every run appends its name to
// RELAY_CHECK_LOG.
function buildScripts(folder, {tests = true} = {}) {
  writeFileSync(path.join(folder, 'package.json'), JSON.stringify({name: 'fixture', private: true, scripts: {build: 'node build.mjs', ...(tests ? {test: 'node --test'} : {})}}));
  writeFileSync(path.join(folder, 'build.mjs'), [
    "import fs from 'node:fs';", "fs.appendFileSync(process.env.RELAY_CHECK_LOG, 'build\\n');",
    "if (!fs.readFileSync('server.js', 'utf8').includes('builds')) { console.error('server.js does not build'); process.exit(3); }", ''].join('\n'));
}
const checkLog = () => existsSync(process.env.RELAY_CHECK_LOG) ? readFileSync(process.env.RELAY_CHECK_LOG, 'utf8').trim().split('\n').map(l => /^\d+$/.test(l) ? 'test' : l) : [];

test('Check runs the build, then the tests; a failing build goes to the fix loop and the tests wait for it', async t => {
  const f = await fixture(t, {checks: true});
  buildScripts(f.folder);
  const {task, session} = f.add('Build and test');
  const fixes = [];
  await f.run(team({
    build: call => { edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', call.agent === 'claude' ? 'ui passes\n' : 'server v2\n'); return 'Done.'; },
    fix: call => { fixes.push(call); edit(call, 'server.js', 'server builds\n'); return 'Fixed the build.'; }}));
  assert.equal(f.db.task(task).state, 'done', JSON.stringify(f.db.messages(session).filter(m => m.state === 'error').map(m => m.detail)));
  assert.deepEqual(checkLog(), ['build', 'build', 'test'], 'the tests ran only once the build passed');
  assert.deepEqual(fixes.map(c => c.agent), ['claude']);
  assert.match(fixes[0].prompt, /`npm run build`/);
  assert.match(fixes[0].prompt, /server\.js does not build/, 'the build output reaches the fixer');
  const [failed, passed] = relayAt(f, session, last);
  assert.match(failed.text, /Checks failed: `npm run build` exited 3 in your folder\. `npm test` did not run\./);
  assert.match(passed.text, /Checks passed: `npm run build` \(exit 0\), `npm test` \(exit 0\) in your folder/);
  const check = f.db.pairWorkFor(session)[0].check;
  assert.equal(check.command, 'npm run build && npm test');
  assert.deepEqual(check.runs.map(r => [r.command, r.ok]), [['npm run build', false], ['npm run build', true], ['npm test', true]]);
});

test('a project with only a build script still gets checked', async t => {
  const f = await fixture(t);
  buildScripts(f.folder, {tests: false});
  const {task, session} = f.add('Build only');
  await f.run(team({build: call => { edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', call.agent === 'claude' ? 'ui v2\n' : 'server builds\n'); return 'Done.'; }}));
  assert.equal(f.db.task(task).state, 'done');
  assert.deepEqual(checkLog(), ['build']);
  assert.match(relayAt(f, session, last).at(-1).text, /Checks passed: `npm run build` \(exit 0\) in your folder/);
});

for (const how of ['fails', 'hits a usage limit']) {
  test('an agent whose turn ' + how + ' after changing an unassigned file still stops both agents; its own error is kept', async t => {
    const f = await fixture(t);
    const {task, session} = f.add('Fail after wandering ' + how);
    await f.run(team({build: async call => {
      if (call.agent === 'codex') {
        edit(call, 'extra.js', 'not anyone’s\n');
        throw Object.assign(new Error('Codex ' + how), how === 'fails' ? {} : {providerLimit: {resetAt: Date.now() + 3600000}});
      }
      await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 3000); call.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, {once: true}); });
      edit(call, 'ui.js', 'ui v2\n');
      return 'Done.';
    }}));
    assert.equal(f.db.task(task).state, 'blocked');
    const builds = f.db.messages(session).filter(m => m.stage === 'Build');
    const codex = builds.find(m => m.author === 'codex'), claude = builds.find(m => m.author === 'claude');
    assert.equal(codex.state, 'error');
    assert.equal(codex.detail, 'Codex ' + how, 'the original error');
    assert.equal(claude.state, 'stopped');
    assert.match(claude.detail, /Stopped by Relay/);
    assert.match(builds.find(m => m.author === 'relay').text, /Files outside both agents’ assignments changed: `extra\.js`/);
    assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), 'ui v1\n', 'Claude was stopped before writing');
    assert.ok(existsSync(path.join(f.folder, 'extra.js')), 'nothing reverted');
    assert.deepEqual(f.db.pairWorkFor(session)[0].base.lastStop.files, ['extra.js']);
  });
}

test('a failed turn that edited the other agent’s file is caught from its edit records', async t => {
  const f = await fixture(t);
  const {task, session} = f.add('Fail after editing the other file');
  await f.run(team({build: call => {
    if (call.agent === 'claude') {
      const theirs = path.join(call.folder, 'server.js');
      writeFileSync(theirs, 'server changed by claude\n');
      call.onEvidence?.({files: [theirs], checks: []});
      throw new Error('Claude crashed');
    }
    return 'Done.';
  }}));
  assert.equal(f.db.task(task).state, 'blocked');
  assert.equal(f.db.messages(session).find(m => m.stage === 'Build' && m.author === 'claude').detail, 'Claude crashed');
  assert.match(f.db.messages(session).filter(m => m.author === 'relay' && m.state === 'error').at(-1).text, /Claude Code edited files assigned to Codex: `server\.js`/);
});

test('a file reassigned to the other agent is no longer its earlier owner’s: an edit to it stops the task', async t => {
  const f = await fixture(t);
  writeFileSync(path.join(f.folder, 'shared.js'), 'shared v1\n');
  const {task, session} = f.add('Reassign shared.js');
  const first = decision(['ui.js', 'shared.js'], ['server.js']);
  let crash = true;
  await f.run(call => {
    if (call.stage === 'Decide') return first;
    if (call.stage === 'Build' && call.agent === 'claude' && crash) { crash = false; throw new Error('Claude crashed'); }
    return team()(call);
  });
  assert.equal(f.db.task(task).state, 'error');
  // A later decision of the same task gives shared.js to Codex.
  const decide = stages.findIndex(s => s.role === 'assign');
  const id = f.db.startAgent(session, 'codex', 'pair', false, null, 'read', stages[decide].stage, task, decide);
  f.db.finish(id, 'done', decision(['ui.js'], ['server.js', 'shared.js']), null);
  f.retry(task);
  await f.run(team({build: call => {
    if (call.agent === 'claude') {
      const file = path.join(call.folder, 'shared.js');
      writeFileSync(file, 'shared changed by claude\n');
      call.onEvidence?.({files: [file], checks: []});
    }
    return 'Done.';
  }}));
  assert.equal(f.latest(task).state, 'blocked');
  assert.match(f.db.messages(session).filter(m => m.author === 'relay' && m.state === 'error').at(-1).text, /Claude Code edited files assigned to Codex: `shared\.js`/);
});

test('an assigned path through a link is refused before any agent edits, and nothing outside the project is read', async t => {
  const f = await fixture(t);
  const outside = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-shared-outside-')));
  t.after(() => rmSync(outside, {force: true, recursive: true}));
  writeFileSync(path.join(outside, 'inner.js'), 'SECRET outside the project\n');
  symlinkSync(outside, path.join(f.folder, 'linked'), 'junction');
  const {task, session} = f.add('Through a link');
  await f.run(call => call.stage === 'Decide' ? decision(['ui.js', 'linked/inner.js'], ['server.js']) : team()(call));
  assert.equal(f.db.task(task).state, 'error');
  assert.ok(!f.runs.some(r => r.stage === 'Build'), 'no agent edited');
  const stop = f.db.messages(session).filter(m => m.author === 'relay' && m.state === 'error').at(-1);
  assert.match(stop.text, /could not record the assigned files[^]*link/);
  assert.equal(readFileSync(path.join(outside, 'inner.js'), 'utf8'), 'SECRET outside the project\n');
  const dir = sharedDir(f.folder, task);
  const copied = existsSync(path.join(dir, 'snapshots', 'objects')) ? readdirSync(path.join(dir, 'snapshots', 'objects'), {recursive: true}).map(n => path.join(dir, 'snapshots', 'objects', n)).filter(p => !existsSync(p) || !/\.tmp$/.test(p)) : [];
  for (const p of copied) { try { assert.doesNotMatch(readFileSync(p, 'utf8'), /SECRET/); } catch (e) { if (e.code !== 'EISDIR') throw e; } }
});

test('a link inside an assigned folder is named before the agents start, and the task goes on', async t => {
  const f = await fixture(t);
  const outside = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-shared-outside-')));
  t.after(() => rmSync(outside, {force: true, recursive: true}));
  writeFileSync(path.join(outside, 'lib.js'), 'outside\n');
  mkdirSync(path.join(f.folder, 'src'));
  writeFileSync(path.join(f.folder, 'src', 'ui.js'), 'ui v1\n');
  symlinkSync(outside, path.join(f.folder, 'src', 'ext'), 'junction');
  const {task, session} = f.add('Link in a folder');
  await f.run(call => {
    if (call.stage === 'Decide') return decision(['src/'], ['server.js']);
    if (call.stage === 'Build') { edit(call, call.agent === 'claude' ? 'src/ui.js' : 'server.js', 'v2\n'); return 'Done.'; }
    return team()(call);
  });
  assert.equal(f.db.task(task).state, 'done', JSON.stringify(f.db.messages(session).filter(m => m.state === 'error').map(m => m.detail)));
  const messages = f.db.messages(session);
  const note = messages.find(m => m.author === 'relay' && /assigned entry is a link/.test(m.text || ''));
  assert.ok(note, 'the link is reported');
  assert.match(note.text, /`src\/ext`[^]*never follows links/);
  assert.ok(note.id < messages.find(m => m.stage === 'Build').id, 'before the agents start');
  assert.deepEqual(f.db.pairWorkFor(session)[0].base.links, ['src/ext']);
});

// server.mjs executeJob: restorePointFor, then the task, then snapshots.finish when one was taken.
function withRestorePoint(f, plan, snapshots, seen) {
  return async (job, go) => {
    const restore = await restorePointFor(job, {plan, folder: f.folder, snapshots, store: f.db});
    seen.push(restore.kind);
    try { return await go(); }
    finally { if (restore.taken()) await snapshots.finish(job.id); }
  };
}

test('restore points: Build together’s Undo covers only the assigned files, even when whole-project restore points are on', async t => {
  const f = await fixture(t, {checks: true});
  writeFileSync(path.join(f.folder, 'notes.txt'), 'notes v1\n');
  const snapshots = createSnapshots(path.join(f.home, 'restore'), f.db);
  const seen = [];
  const {task, session} = f.add('Undo only the assigned files');
  await f.run(team({build: call => {
    edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', call.agent === 'claude' ? 'ui passes\n' : 'server v2\n');
    return 'Done.';
  }, investigate: () => writeFileSync(path.join(f.folder, 'notes.txt'), 'notes edited by you while the agents investigate\n')}), null, withRestorePoint(f, {on: true}, snapshots, seen));
  assert.equal(f.db.task(task).state, 'done', JSON.stringify(f.db.messages(session).filter(m => m.state === 'error').map(m => m.detail)));
  assert.deepEqual(seen, ['scoped']);
  const info = snapshots.combined(task);
  assert.deepEqual(info.changes.map(c => c.path), ['server.js', 'ui.js'], 'not your notes.txt, not the coverage.txt the checks wrote');
  const result = await snapshots.restore(task);
  assert.equal(result.restored, 2);
  assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), 'ui v1\n');
  assert.equal(readFileSync(path.join(f.folder, 'server.js'), 'utf8'), 'server v1\n');
  assert.equal(readFileSync(path.join(f.folder, 'notes.txt'), 'utf8'), 'notes edited by you while the agents investigate\n', 'your edit is kept');
  assert.ok(existsSync(path.join(f.folder, 'coverage.txt')), 'the checks’ file is not Undo’s');
});

test('restore points: turned off for the project means none for Build together either; other routes get the whole project', async t => {
  const f = await fixture(t);
  const snapshots = createSnapshots(path.join(f.home, 'restore'), f.db);
  const seen = [];
  const {task} = f.add('Restore points off');
  let asked = false;
  await f.run(team(), job => { Object.defineProperty(job, 'scopedRestorePoint', {set: () => { asked = true; }, get: () => undefined, configurable: true}); },
    withRestorePoint(f, {on: false, setting: 'off', reason: 'Restore points are turned off for this project.'}, snapshots, seen));
  assert.equal(f.db.task(task).state, 'done');
  assert.deepEqual(seen, ['off']);
  assert.ok(!asked, 'no scoped restore point offered');
  assert.equal(f.db.snapshotOf?.(task)?.state ?? 'off', 'off');
  const calls = [];
  const fake = {begin: async (...args) => { calls.push(args.length); }};
  const other = await restorePointFor({id: 1, mode: 'code', session: 1, projectId: 1}, {plan: {on: true}, folder: f.folder, snapshots: fake, store: f.db});
  assert.equal(other.kind, 'whole');
  assert.ok(other.taken());
  assert.deepEqual(calls, [3], 'whole project: no `only`');
  const auto = await restorePointFor({id: 2, mode: 'pair', session: 1, projectId: 1}, {plan: {on: false, auto: true}, folder: f.folder, snapshots: fake, store: f.db});
  assert.equal(auto.kind, 'scoped', 'a project too big for whole-project restore points still gets Build together’s scoped one');
});

// Ownership (pair.mjs scopeCheck): only two rules stop the task — a change outside both assignments, and an
// agent's own edit records naming a file it may not change. Any other change to an assigned file that the
// ending turn's edit records don't name is noted on its message and in Details (Relay can't tell who wrote
// it), including a shell write to an agent's file after that agent finished.
const working = (call, ms) => new Promise((resolve, reject) => { const timer = setTimeout(resolve, ms); call.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, {once: true}); });
const stopOf = (f, session) => f.db.messages(session).filter(m => m.author === 'relay' && m.state === 'error').at(-1);
const buildOf = (f, session, agent) => f.db.messages(session).filter(m => m.stage === 'Build' && m.author === agent).at(-1);

test('a shell write to an agent’s file while that agent is still working is noted on its turn, not stopped: Relay can’t tell who wrote it', async t => {
  const f = await fixture(t);
  const {task, session} = f.add('Shell into the other file');
  await f.run(team({build: async call => {
    if (call.agent === 'claude') {
      edit(call, 'ui.js', 'ui v2\n');
      // A script run through the shell rewrites server.js while Codex is still working.
      writeFileSync(path.join(call.folder, 'server.js'), 'server changed by a Claude command\n');
      call.onEvidence?.({files: call.edited, checks: [{command: 'node scripts/tidy.mjs', ok: true}]});
      return 'Done.';
    }
    await sleep(400);
    return 'Nothing to change.';
  }}));
  assert.equal(f.latest(task).state, 'done');
  assert.match(buildOf(f, session, 'codex').text, /without an edit record naming them: `server\.js`/);
  assert.deepEqual(f.db.pairWorkFor(session)[0].base.unrecorded.map(u => [u.file, u.owner, u.turn]), [['server.js', 'codex', 'codex']]);
  assert.equal(readFileSync(path.join(f.folder, 'server.js'), 'utf8'), 'server changed by a Claude command\n', 'nothing reverted');
});

test('a command that only reads a file does not make another agent’s write to it the reader’s own', async t => {
  const f = await fixture(t);
  const {task, session} = f.add('Read while the other writes');
  await f.run(team({build: async call => {
    if (call.agent === 'claude') {
      edit(call, 'ui.js', 'ui v2\n');
      await sleep(100);
      writeFileSync(path.join(call.folder, 'server.js'), 'server rewritten by a Claude command\n');
      return 'Done.';
    }
    // Codex reads server.js (its command names the file) and finishes after Claude wrote it.
    await sleep(400);
    call.onEvidence?.({files: [], checks: [{command: 'cat server.js', ok: true}]});
    return 'Read it.';
  }}));
  assert.equal(f.latest(task).state, 'done');
  // Not accepted silently as Codex's edit: noted as unrecorded.
  assert.match(buildOf(f, session, 'codex').text, /without an edit record naming them: `server\.js`/);
});

test('a shell write to an agent’s file after that agent finished is noted, not stopped, even if the owner’s commands named it', async t => {
  const f = await fixture(t);
  const {task, session} = f.add('Shell into a finished agent’s file');
  await f.run(team({build: async call => {
    if (call.agent === 'codex') {
      edit(call, 'server.js', 'server v2\n');
      call.onEvidence?.({files: call.edited, checks: [{command: 'cat server.js', ok: true}]});
      return 'Done.';
    }
    edit(call, 'ui.js', 'ui v2\n');
    await sleep(400);
    writeFileSync(path.join(call.folder, 'server.js'), 'server v2, then rewritten by a Claude command\n');
    return 'Done.';
  }}));
  assert.equal(f.latest(task).state, 'done', 'no idle-owner rule: only outside changes and recorded cross edits stop');
  assert.equal(stopOf(f, session), undefined);
  assert.match(buildOf(f, session, 'claude').text, /without an edit record naming them: `server\.js`/);
  assert.deepEqual(f.db.pairWorkFor(session)[0].base.unrecorded.map(u => [u.file, u.owner, u.turn]), [['server.js', 'codex', 'claude']]);
  assert.equal(readFileSync(path.join(f.folder, 'server.js'), 'utf8'), 'server v2, then rewritten by a Claude command\n', 'nothing reverted');
});

test('an agent may change its own files through a shell command: noted, not stopped', async t => {
  const f = await fixture(t);
  const {task, session} = f.add('Own file by command');
  await f.run(team({build: call => {
    const file = call.agent === 'claude' ? 'ui.js' : 'server.js';
    writeFileSync(path.join(call.folder, file), file + ' v2 by a command\n');
    call.onEvidence?.({files: [], checks: [{command: 'sed -i s/v1/v2/ ' + file, ok: true}]});
    return 'Done.';
  }}));
  assert.equal(f.db.task(task).state, 'done');
  assert.match(buildOf(f, session, 'claude').text, /without an edit record naming them: `ui\.js`/);
});

// Files Git ignores are project files too (pair.mjs folderState): only tooling and engine cache folders are
// left out.
async function ignoringFixture(t) {
  const f = await fixture(t, {repo: true});
  writeFileSync(path.join(f.folder, '.gitignore'), '.env*.local\nnode_modules/\nSaved/\n');
  writeFileSync(path.join(f.folder, '.env.local'), 'SECRET=1\n');
  writeFileSync(path.join(f.folder, 'Game.uproject'), '{}\n');
  await git(['add', '.gitignore', 'Game.uproject'], {cwd: f.folder});
  await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'ignore'], {cwd: f.folder});
  return f;
}

test('changing an existing Git-ignored file outside the assignments stops the task', {skip: !has && 'git missing'}, async t => {
  const f = await ignoringFixture(t);
  const {task, session} = f.add('Change an ignored file');
  await f.run(team({build: call => {
    edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', 'v2\n');
    if (call.agent === 'codex') writeFileSync(path.join(call.folder, '.env.local'), 'SECRET=2\n');
    return 'Done.';
  }}));
  assert.equal(f.db.task(task).state, 'blocked');
  assert.match(stopOf(f, session).text, /Files outside both agents’ assignments changed: `\.env\.local`/);
  assert.equal(readFileSync(path.join(f.folder, '.env.local'), 'utf8'), 'SECRET=2\n', 'nothing reverted');
});

test('creating a new Git-ignored file outside the assignments stops the task; tooling and engine cache folders don’t', {skip: !has && 'git missing'}, async t => {
  const f = await ignoringFixture(t);
  const {task, session} = f.add('Create an ignored file');
  await f.run(team({build: call => {
    edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', 'v2\n');
    if (call.agent === 'codex') {
      writeFileSync(path.join(call.folder, '.env.production.local'), 'NEW=1\n');
      mkdirSync(path.join(call.folder, 'node_modules', 'pkg'), {recursive: true});
      writeFileSync(path.join(call.folder, 'node_modules', 'pkg', 'index.js'), 'dependency\n');
      mkdirSync(path.join(call.folder, 'Saved', 'Logs'), {recursive: true});
      writeFileSync(path.join(call.folder, 'Saved', 'Logs', 'Game.log'), 'editor log\n');
    }
    return 'Done.';
  }}));
  assert.equal(f.db.task(task).state, 'blocked');
  assert.match(stopOf(f, session).text, /Files outside both agents’ assignments changed: `\.env\.production\.local`\./);
  assert.deepEqual(f.db.pairWorkFor(session)[0].base.lastStop.files, ['.env.production.local']);
});
// Links outside the assignments (pair.mjs entryPrint): read without being followed, by their target, so
// adding, retargeting or removing one stops the task. On Windows a junction (no admin rights needed).
const linkType = process.platform === 'win32' ? 'junction' : 'dir';
for (const repo of [false, true]) {
  const mode = repo ? 'with Git' : 'without Git';
  test('a new link outside the assignments stops the task (' + mode + '), and Relay does not follow it', {skip: repo && !has && 'git missing'}, async t => {
    const f = await fixture(t, {repo});
    const outside = mkdtempSync(path.join(os.tmpdir(), 'relay-shared-target-'));
    writeFileSync(path.join(outside, 'secret.txt'), 'outside the project\n');
    t.after(() => rmSync(outside, {force: true, recursive: true}));
    const {task, session} = f.add('New link');
    await f.run(team({build: call => {
      if (call.agent === 'claude') symlinkSync(outside, path.join(call.folder, 'linked'), linkType);
      edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', 'v2\n');
      return 'Done.';
    }}));
    assert.equal(f.db.task(task).state, 'blocked');
    assert.match(stopOf(f, session).text, /Files outside both agents’ assignments changed: `linked`\./);
    assert.deepEqual(f.db.pairWorkFor(session)[0].base.lastStop.files, ['linked'], 'the file behind the link is not listed');
  });

  test('retargeting an existing link outside the assignments stops the task (' + mode + ')', {skip: repo && !has && 'git missing'}, async t => {
    const f = await fixture(t);
    const a = mkdtempSync(path.join(os.tmpdir(), 'relay-shared-a-')), b = mkdtempSync(path.join(os.tmpdir(), 'relay-shared-b-'));
    t.after(() => { for (const d of [a, b]) rmSync(d, {force: true, recursive: true}); });
    symlinkSync(a, path.join(f.folder, 'cfg'), linkType);
    if (repo) {
      await git(['init', '-q'], {cwd: f.folder});
      await git(['add', '-A'], {cwd: f.folder});
      await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start'], {cwd: f.folder});
    }
    const {task, session} = f.add('Retarget link');
    await f.run(team({build: call => {
      if (call.agent === 'claude') { rmSync(path.join(call.folder, 'cfg'), {force: true, recursive: false}); symlinkSync(b, path.join(call.folder, 'cfg'), linkType); }
      edit(call, call.agent === 'claude' ? 'ui.js' : 'server.js', 'v2\n');
      return 'Done.';
    }}));
    assert.equal(f.db.task(task).state, 'blocked');
    assert.match(stopOf(f, session).text, /Files outside both agents’ assignments changed: `cfg`\./);
  });
}

// Checks that are stopped (or fail to run) still record the files they wrote (pair.mjs check), so Retry
// doesn't blame an agent for them.
test('a stopped check keeps its record of the files it wrote: Retry does not stop for them', async t => {
  const f = await fixture(t);
  const hang = path.join(f.home, 'hang');
  writeFileSync(hang, '');
  writeFileSync(path.join(f.folder, 'package.json'), JSON.stringify({name: 'fixture', private: true, scripts: {build: 'node build.mjs'}}));
  writeFileSync(path.join(f.folder, 'build.mjs'), [
    "import fs from 'node:fs';",
    "if (fs.existsSync(process.env.RELAY_HANG)) {",
    "  fs.mkdirSync('dist', {recursive: true}); fs.writeFileSync('dist/out.txt', String(Date.now()));",
    "  setTimeout(() => {}, 15000);",
    "}", ''].join('\n'));
  process.env.RELAY_HANG = hang;
  t.after(() => { delete process.env.RELAY_HANG; });
  const {task, session} = f.add('Stopped check');
  await f.run(team(), job => {
    const timer = setInterval(() => {
      if (job.phase === 'Running npm run build' && existsSync(path.join(f.folder, 'dist', 'out.txt'))) { clearInterval(timer); job.ctrl.abort(); }
    }, 50);
    job.ctrl.signal.addEventListener('abort', () => clearInterval(timer), {once: true});
  });
  assert.equal(f.latest(task).state, 'stopped');
  const work = f.db.pairWorkFor(session)[0];
  assert.ok(work.check.written['dist/out.txt'], 'the file the stopped check wrote is recorded');
  rmSync(hang);
  f.retry(task);
  await f.run(team());
  assert.equal(f.latest(task).state, 'done', JSON.stringify(f.db.messages(session).filter(m => m.state === 'error').map(m => m.text)));
});
