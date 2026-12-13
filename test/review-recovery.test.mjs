// Build together reviews of large changes, with a reviewer that cannot read files: every part of the
// change reaches the reviewer, a part that cannot be verified blocks Check with a reason, and Retry
// reviews only what still needs a verdict (no rebuild, no repeat of valid reviews). The agents work in the
// shared project folder. The recovery-install tests further down cover tasks that used separate copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, realpathSync, readdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { routes } from '../public/routes.js';
import { gitAvailable } from '../src/projects/workspaces.mjs';
import { reviewState } from '../src/projects/review-material.mjs';

const has = await gitAvailable();
const stages = routes.pair.stages;
const reviewStages = ['Cross-review', 'Re-review'];

function fixture(t) {
  const data = mkdtempSync(path.join(os.tmpdir(), 'relay-rr-data-'));
  const folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-rr-proj-')));
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-rr-home-')));
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  writeFileSync(path.join(folder, 'ui.js'), 'ui v1\n');
  writeFileSync(path.join(folder, 'server.js'), 'server v1\n');
  const f = {folder, runs: [], db: openStore(data, folder)};
  t.after(() => { f.db.close(); for (const d of [data, folder, home]) rmSync(d, {force: true, recursive: true}); });
  f.reopen = () => { f.db.close(); f.db = openStore(data, folder); };   // a Relay restart
  f.add = text => f.db.enqueue({text, requestKey: text, projectId: f.db.defaultProject.id, mode: 'pair', access: 'project', settings: f.db.settings()});
  f.run = answer => {
    const queue = createQueue(f.db, job => runTask(f.db, job, new Proxy({}, {get: () => async call => {
      const entry = {agent: call.agent, stage: stages[job.step].stage, prompt: call.prompt, folder: call.folder};
      f.runs.push(entry);
      return answer({...call, stage: entry.stage, job});
    }})));
    return queue.drain();
  };
  f.retry = task => f.db.enqueueRecovery(f.db.defaultProject.id, task, 'retry');
  f.latest = session => f.db.tasks(session).at(-1);
  return f;
}

const big = (tag, n) => Array.from({length: n}, (_, i) => tag + ' line ' + i + ' ' + 'y'.repeat(50)).join('\n') + '\n';
const decision = ['## Chosen approach', 'Split by file.', '## Alternatives considered', 'None.', '## Objections and resolutions', 'None.', '## Remaining uncertainty', 'None.',
  '## Next action', 'Claude: ui. Codex: server.', '## Acceptance checks', 'Files updated.',
  '```relay-assignments', JSON.stringify({claude: {task: 'Big UI change', paths: ['ui.js', 'ui/']}, codex: {task: 'Server', paths: ['server.js']}}), '```'].join('\n');
const review = (v, finding = 'None') => '## Findings\n' + finding + '\n## Coverage\nFull\n## Verdict\n' + v;
const partOf = prompt => { const m = /This is part (\d+) of (\d+)/.exec(prompt); return m ? [+m[1], +m[2]] : [1, 1]; };

// Claude writes ~110,000 characters of diff (well over one 60,000-character part) plus a binary.
// `codexReview(part, total, call)` returns Codex's review text of Claude's work; Claude passes Codex.
function team(codexReview, {fixText} = {}) {
  return async call => {
    if (call.stage === 'Investigate') return '## Findings\nok\n## Suggested approach\nsplit\n## Risks\nnone\n## Checks\ntests';
    if (call.stage === 'Decide') return decision;
    if (call.stage === 'Build' || call.stage === 'Fix') {
      // Edits are reported as the adapters report them (onEvidence), so Relay attributes them.
      const files = [];
      const write = (file, data) => { writeFileSync(path.join(call.folder, file), data); files.push(path.join(call.folder, file)); };
      if (call.agent === 'claude') {
        mkdirSync(path.join(call.folder, 'ui'), {recursive: true});
        write('ui.js', big('ui', 1300) + (call.stage === 'Fix' ? (fixText || 'fixed\n') : ''));
        write(path.join('ui', 'extra.js'), big('extra', 500));
        write(path.join('ui', 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0, 3]));
      } else write('server.js', 'server v2\n');
      call.onEvidence?.({files, checks: []});
      return 'Done. Checks: none.';
    }
    if (reviewStages.includes(call.stage)) {
      if (call.agent === 'claude') return review('Pass');
      const [part, total] = partOf(call.prompt);
      return codexReview(part, total, call);
    }
    return '?';
  };
}
const codexReviews = f => f.runs.filter(r => r.agent === 'codex' && reviewStages.includes(r.stage));

test('a change too large for one prompt reaches a reviewer that cannot read files in full, part by part, and the task finishes', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Large change');
  await f.run(team(() => review('Pass')));
  assert.equal(f.latest(session).state, 'done', f.db.messages(session).filter(m => m.detail).map(m => m.detail).join('\n'));
  const prompts = codexReviews(f).map(r => r.prompt);
  assert.ok(prompts.length >= 2, 'reviewed in several parts');
  const all = prompts.join('\n');
  // Every added line of both files reached the reviewer; nothing was cut.
  for (const [tag, n] of [['ui', 1300], ['extra', 500]]) for (let i = 0; i < n; i += 97) assert.ok(all.includes('+' + tag + ' line ' + i + ' '), tag + ' line ' + i);
  assert.ok(all.includes('+' + 'ui line 1299 '));
  // No truncation note (the old single-prompt diff was "cut at 60,000 characters"). The binary in the change
  // gets the manifest guidance instead: its blob id alone does not verify it.
  assert.doesNotMatch(all, /cut at/);
  const binaryPart = prompts.find(p => /covering: [^\n]*ui\/shot\.png/.test(p));
  assert.ok(binaryPart, 'a part covers the binary');
  assert.match(binaryPart, /A manifest entry or blob id alone does not verify binary contents/);
  assert.match(prompts[0], /ui\/shot\.png \(binary, not shown/);
  assert.match(prompts[0], new RegExp('This is part 1 of ' + prompts.length));
  // The combined review reports full coverage of the reviewed revision and Pass.
  const msg = f.db.messages(session).filter(m => m.author === 'codex' && m.stage === 'Cross-review').at(-1);
  assert.match(msg.text, new RegExp('## Coverage\\nFull: ' + prompts.length + ' of ' + prompts.length + ' parts'));
  assert.match(msg.text, /## Verdict\nPass/);
  assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), big('ui', 1300));
  assert.ok(task);
});

test('a part the reviewer cannot verify blocks Check with the reason; the work stays in the folder; Retry reviews only that part', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Blocked part');
  let refuse = true;
  await f.run(team((part) => part === 2 && refuse ? review('Could not verify', 'I could not follow part 2.') : review('Pass')));
  const first = codexReviews(f);
  const total = partOf(first[0].prompt)[1];
  assert.ok(total >= 2);
  assert.equal(first.length, total, 'each part reviewed once: Re-review did not repeat the identical review');
  assert.equal(f.db.task(task).state, 'blocked');
  assert.equal(stages.at(-1).stage, 'Check');
  const check = f.db.messages(session).find(m => m.stage === 'Check' && m.author === 'relay');
  assert.match(check.detail, /^Checks not run: /);
  assert.match(check.detail, /Codex could not verify parts of this change/);
  assert.match(check.detail, /Not verified: ui\.js/);
  assert.match(check.detail, /an unchanged retry may block again/);
  assert.ok(f.db.messages(session).some(m => m.stage === 'Re-review' && m.state === 'skipped'));
  // Shared folder: the agents' edits are already in the project, uncommitted; no copies were made.
  assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), big('ui', 1300), 'the work is in the folder while blocked');
  assert.ok(!existsSync(process.env.RELAY_WORKTREES) || !readdirSync(process.env.RELAY_WORKTREES).length, 'no separate copies');
  // Details sees the blocked state, reviewer, missing files and the action.
  const work = f.db.pairWorkFor(session)[0];
  const state = reviewState(work.claude, {codex: 'Codex'});
  assert.deepEqual([state.state, state.reason, state.by, state.action], ['blocked', 'reviewer', 'codex', 'retry']);
  assert.equal(state.reviewed, total);
  // Retry: no rebuild, no review of Codex's work again, only part 2 of Claude's.
  refuse = false;
  f.runs.length = 0;
  f.retry(task);
  await f.run(team(() => review('Pass')));
  assert.deepEqual(f.runs.map(r => r.agent + ':' + r.stage), ['codex:Cross-review']);
  assert.equal(partOf(f.runs[0].prompt)[0], 2);
  assert.equal(f.latest(session).state, 'done');
  assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), big('ui', 1300));
});

test('reviewed parts survive Stop and a restart; Retry finishes only the rest', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Stop mid review');
  await f.run(team(async (part, total, call) => {
    if (part === 2) { call.job.lanes.codex.ctrl.abort(); throw new Error('aborted'); }
    return review('Pass');
  }));
  assert.equal(f.db.task(task).state, 'stopped');
  let r = f.db.pairWorkFor(session)[0].claude.review;
  assert.equal(r.reviewed, 1);
  assert.equal(r.reason, 'not-reviewed');
  f.reopen();
  r = f.db.pairWorkFor(session)[0].claude.review;
  assert.equal(r.reviewed, 1, 'coverage kept across a restart');
  assert.equal(f.db.tasks(session).filter(x => x.state === 'running' || x.state === 'queued').length, 0, 'nothing relaunched by itself');
  f.runs.length = 0;
  f.retry(task);
  await f.run(team(() => review('Pass')));
  const parts = f.runs.filter(x => x.agent === 'codex').map(x => partOf(x.prompt)[0]);
  assert.ok(!parts.includes(1), 'part 1 is not reviewed again');
  assert.ok(parts.includes(2));
  assert.ok(!f.runs.some(x => x.stage === 'Build'), 'no rebuild');
  assert.equal(f.latest(session).state, 'done');
});

test('an interrupted review keeps the findings of parts judged before it: the resumed review and the fix both see them', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Interrupted review with findings');
  const finding = '1. ui.js: add the missing header comment (finding from the first run)';
  // Run 1: part 1 asks for changes, then the review stops during part 2.
  await f.run(team(async (part, total, call) => {
    if (part === 1) return review('Changes needed', finding);
    call.job.lanes.codex.ctrl.abort(); throw new Error('aborted');
  }));
  assert.equal(f.db.task(task).state, 'stopped');
  const saved = f.db.pairWorkFor(session)[0].claude.review;
  assert.equal(saved.outcome, 'changes');
  assert.ok(Object.values(saved.parts).some(p => p.index === 0 && p.text.includes(finding)), 'the part review text is saved with its verdict');
  f.reopen();   // a restart in between
  f.runs.length = 0;
  f.retry(task);
  await f.run(team(() => review('Pass')));
  // The resumed review asks only for the remaining parts...
  const resumed = f.runs.filter(r => r.agent === 'codex' && r.stage === 'Cross-review').map(r => partOf(r.prompt)[0]);
  assert.ok(resumed.length >= 1 && !resumed.includes(1), 'part 1 is not reviewed again');
  // ...but its combined review still carries part 1's findings, and the fix receives them.
  const combined = f.db.messages(session).filter(m => m.author === 'codex' && m.stage === 'Cross-review' && m.state === 'done').at(-1);
  assert.match(combined.text, /## Verdict\nChanges needed/);
  assert.ok(combined.text.includes('Part 1 asks for changes (see below).'));
  assert.ok(combined.text.includes(finding), 'the combined review includes the earlier part\'s findings');
  assert.match(combined.text, /#### Part 1 of \d+ \(reviewed in an earlier run\)/);
  const fix = f.runs.find(r => r.agent === 'claude' && r.stage === 'Fix');
  assert.ok(fix, 'the fix ran');
  assert.ok(fix.prompt.includes(finding), 'the fix instructions include the finding from the earlier run');
  assert.match(fix.prompt, /Parts that ask for changes: 1 of \d+/);
  assert.equal(f.latest(session).state, 'done');
});

test('a long part review is kept whole: a finding past 30,000 characters reaches the resumed review and the fix', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Long review interrupted');
  const early = '1. ui.js: first finding near the top';
  const late = '2. ui/extra.js: LATE FINDING past the old 30,000-character cut';
  const padding = Array.from({length: 700}, (_, i) => '   detail ' + i + ' ' + 'z'.repeat(60)).join('\n');   // ~50,000 characters
  const findings = [early, padding, late].join('\n');
  assert.ok(findings.indexOf(late) > 30000, 'the late finding starts beyond 30,000 characters');
  // Run 1: part 1 asks for changes with the long review, then the review stops during part 2.
  await f.run(team(async (part, total, call) => {
    if (part === 1) return review('Changes needed', findings);
    call.job.lanes.codex.ctrl.abort(); throw new Error('aborted');
  }));
  assert.equal(f.db.task(task).state, 'stopped');
  f.reopen();
  const saved = Object.values(f.db.pairWorkFor(session)[0].claude.review.parts).find(p => p.index === 0);
  assert.ok(saved.text.includes(late), 'the saved part review is complete');
  f.runs.length = 0;
  f.retry(task);
  await f.run(team(() => review('Pass')));
  const combined = f.db.messages(session).filter(m => m.author === 'codex' && m.stage === 'Cross-review' && m.state === 'done').at(-1);
  assert.ok(combined.text.includes(late), 'the combined review includes the late finding');
  const fix = f.runs.find(r => r.agent === 'claude' && r.stage === 'Fix');
  assert.ok(fix, 'the fix ran');
  assert.ok(fix.prompt.includes(early) && fix.prompt.includes(late), 'the fix instructions include every finding, including the late one');
  assert.equal(f.latest(session).state, 'done');
});

test('changes requested in one part: the fix makes a new revision, and every part of it is reviewed again', async t => {
  const f = fixture(t);
  const {session} = f.add('Fix round');
  await f.run(team((part, total, call) => call.stage === 'Cross-review' && part === 1 ? review('Changes needed', '1. ui.js: add a final line') : review('Pass')));
  assert.equal(f.latest(session).state, 'done');
  const cross = codexReviews(f).filter(r => r.stage === 'Cross-review'), again = codexReviews(f).filter(r => r.stage === 'Re-review');
  assert.equal(again.length, partOf(again[0].prompt)[1], 'all parts of the new revision reviewed');
  assert.ok(f.runs.some(r => r.agent === 'claude' && r.stage === 'Fix' && /add a final line/.test(r.prompt)), 'the fix sees the finding');
  assert.ok(cross.length >= 2);
  assert.match(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), /fixed\n$/);
});

test('the record left by a cut-off review (before parts) is replaced by a complete review on Retry', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Legacy record');
  await f.run(team(() => review('Could not verify')));
  assert.equal(f.db.task(task).state, 'blocked');
  // The exact shape the user's stuck task has: one review, diff cut at 60,000 characters.
  const commit = f.db.pairWorkFor(session)[0].claude.commit;
  f.db.savePairWork(task, 'claude', {review: {commit, outcome: 'unverified', by: 'codex', message: 1, truncated: true, at: Date.now()}});
  const legacy = reviewState(f.db.pairWorkFor(session)[0].claude);
  assert.deepEqual([legacy.state, legacy.reason], ['blocked', 'truncated']);
  f.runs.length = 0;
  f.retry(task);
  await f.run(team(() => review('Pass')));
  const parts = codexReviews(f).map(r => partOf(r.prompt));
  assert.equal(parts.length, parts[0][1], 'every part reviewed');
  assert.ok(!f.runs.some(x => x.stage === 'Build'));
  assert.equal(f.latest(session).state, 'done');
});

// The recovery-only install (docs/recovery-installation.md) for a task the running Relay cannot merge:
// installs only the recovery files, only after a review of exactly that revision; the rest waits for Merge.
test('recovery install: only the recovery files, only with the reviewed revision; the rest waits for Relay\'s reviewed Merge; HEAD/index/stash untouched', {skip: !has && 'git missing'}, async t => {
  const ws = await import('../src/projects/workspaces.mjs');
  const {spawnSync} = await import('node:child_process');
  const net = await import('node:net');
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-inst-home-')));
  const folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-inst-proj-')));
  t.after(() => { for (const d of [home, folder]) rmSync(d, {force: true, recursive: true}); });
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig'); process.env.GIT_CONFIG_NOSYSTEM = '1';
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  const g = (...a) => ws.git(a, {cwd: folder});
  const id = ['-c', 'user.name=u', '-c', 'user.email=u@u', '-c', 'commit.gpgsign=false'];
  mkdirSync(path.join(folder, 'test'));
  writeFileSync(path.join(folder, 'test', 'ok.test.mjs'), "import test from 'node:test';\ntest('ok', () => {});\n");
  for (const [f, v] of [['pair.mjs', 'fix v1\n'], ['pilot.js', 'pilot v1\n'], ['other.js', 'other v1\n'], ['staged.txt', 'base\n']]) writeFileSync(path.join(folder, f), v);
  await g('init', '-q'); await g('add', '-A'); await g(...id, 'commit', '-qm', 'user commit');
  // The user's own pending state, which must survive untouched.
  writeFileSync(path.join(folder, 'staged.txt'), 'staged by the user\n'); await g('add', 'staged.txt');
  writeFileSync(path.join(folder, 'scratch.txt'), 'untracked\n');
  const repo = await ws.ensureRepo(folder);
  const b = await ws.baseline(repo, 77);
  const lane = async (who, edit) => { const w = await ws.addWorktree(repo, 77, who, b.commit); edit(w.dir); return ws.commitWork({dir: w.dir}, b.commit, who); };
  // Claude: the recovery fix (large, so the pack needs several parts) plus unreviewed pilot work.
  const big = Array.from({length: 1400}, (_, i) => 'export const line' + i + ' = ' + JSON.stringify('recovery code line ' + i) + ';').join('\n') + '\n';
  await lane('claude', dir => { writeFileSync(path.join(dir, 'pair.mjs'), big); writeFileSync(path.join(dir, 'pilot.js'), 'pilot v2 (unreviewed)\n'); });
  await lane('codex', dir => { writeFileSync(path.join(dir, 'other.js'), 'other v2 (codex, unreviewed)\n'); });
  const before = {head: await g('rev-parse', 'HEAD'), index: await g('diff', '--cached', '--name-only'), stash: await g('stash', 'list')};
  const port = 4423;
  const opts = {folder, task: 77, relayPort: port};
  const untouched = () => {
    assert.equal(readFileSync(path.join(folder, 'pilot.js'), 'utf8'), 'pilot v1\n', 'pilot work never installed by this path');
    assert.equal(readFileSync(path.join(folder, 'other.js'), 'utf8'), 'other v1\n', "the other agent's work never installed by this path");
  };

  // Prepare works while Relay is open (the reviewer runs in it) and writes nothing to the folder.
  const relay = net.createServer().listen(port, '127.0.0.1');
  await new Promise(r => relay.once('listening', r));
  const prep = await ws.installRecovery(opts);
  assert.equal(prep.code, 0, prep.message);
  assert.deepEqual(prep.files, ['pair.mjs'], 'only the recovery file');
  assert.match(prep.revision, /^[0-9a-f]{40}$/);
  assert.equal(prep.checks.command, 'node --test'); assert.ok(prep.checks.ok);
  assert.ok(prep.pack.length > 1, 'large change → several parts');
  const packText = prep.pack.map(p => readFileSync(p.file, 'utf8'));
  for (const text of packText) { assert.ok(text.length < 24000, 'each part fits a Relay message'); assert.ok(text.includes(prep.revision)); assert.match(text, /Verdict: Pass/); }
  for (let i = 0; i < 1400; i += 97) assert.ok(packText.some(x => x.includes('recovery code line ' + i + '"')), 'complete change in the pack: line ' + i);
  assert.ok(!packText.some(x => x.includes('pilot.js') || x.includes('other.js')), 'pilot files are not in the recovery review');
  assert.equal(readFileSync(path.join(folder, 'pair.mjs'), 'utf8'), 'fix v1\n', 'prepare writes nothing');
  assert.equal((await ws.installRecovery({...opts, apply: true, reviewed: prep.revision})).code, 3, 'apply refuses while Relay is running');
  relay.close();

  // No review, or a review of another revision → nothing written.
  assert.equal((await ws.installRecovery({...opts, apply: true})).code, 7);
  assert.equal((await ws.installRecovery({...opts, apply: true, reviewed: 'abc'})).code, 7, 'too short to identify a revision');
  assert.equal((await ws.installRecovery({...opts, apply: true, reviewed: '0'.repeat(40)})).code, 7);
  assert.equal(readFileSync(path.join(folder, 'pair.mjs'), 'utf8'), 'fix v1\n');

  writeFileSync(path.join(folder, 'pair.mjs'), 'edited by the user meanwhile\n');
  assert.equal((await ws.installRecovery({...opts, apply: true, reviewed: prep.revision})).code, 6, 'a changed destination blocks');
  writeFileSync(path.join(folder, 'pair.mjs'), 'fix v1\n');

  const done = await ws.installRecovery({...opts, apply: true, reviewed: prep.revision.slice(0, 12)});
  assert.equal(done.code, 0, done.message);
  assert.deepEqual(done.files, ['pair.mjs']);
  assert.equal(readFileSync(path.join(folder, 'pair.mjs'), 'utf8'), big);
  assert.equal(readFileSync(path.join(done.backup, 'pair.mjs'), 'utf8'), 'fix v1\n', 'previous version backed up');
  untouched();
  assert.deepEqual({head: await g('rev-parse', 'HEAD'), index: await g('diff', '--cached', '--name-only'), stash: await g('stash', 'list')}, before);
  assert.equal(readFileSync(path.join(folder, 'scratch.txt'), 'utf8'), 'untracked\n');
  assert.equal(readFileSync(path.join(folder, 'staged.txt'), 'utf8'), 'staged by the user\n');
  const again = await ws.installRecovery({...opts, apply: true, reviewed: prep.revision});
  assert.equal(again.code, 0, again.message); assert.deepEqual(again.files, [], 'a second run writes nothing');

  // The command line, as documented (Relay's own recovery file list; pair.mjs is on it).
  const cliEnv = {cwd: process.cwd(), encoding: 'utf8', env: {...process.env, RELAY_PORT: String(port)}};
  const cli = spawnSync(process.execPath, ['src/projects/workspaces.mjs', 'install', '--folder', folder, '--task', '77'], cliEnv);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /Review revision [0-9a-f]{40}/);
  assert.match(cli.stdout, /Nothing to copy: the recovery files are already installed\. \(1 already match\.\)/);
  const cli2 = spawnSync(process.execPath, ['src/projects/workspaces.mjs', 'install', '--folder', folder, '--task', '77', '--apply'], cliEnv);
  assert.equal(cli2.status, 7, cli2.stdout + cli2.stderr);
  assert.match(cli2.stdout, /NOT INSTALLED: No --reviewed revision/);

  // The recovery files change after the review → new revision; the old review no longer counts.
  const claudeDir = path.join(process.env.RELAY_WORKTREES, readdirSync(process.env.RELAY_WORKTREES)[0], '77', 'claude');
  writeFileSync(path.join(claudeDir, 'pair.mjs'), big + 'export const late = 1;\n');
  await ws.commitWork({dir: claudeDir}, b.commit, 'fix after review');
  const stale = await ws.installRecovery({...opts, apply: true, reviewed: prep.revision});
  assert.equal(stale.code, 7, stale.message);
  assert.notEqual(stale.revision, prep.revision);
  assert.equal(readFileSync(path.join(folder, 'pair.mjs'), 'utf8'), big, 'nothing written for an unreviewed revision');

  // Later, Relay's own Merge (after complete passing reviews) applies the rest; the installed file counts
  // as Relay's earlier result, not as a user edit.
  const merged = await ws.mergeAll(repo, 77, b.commit, ['relay/77/claude', 'relay/77/codex']);
  assert.ok(merged.ok);
  const relayApply = await ws.applyToFolder(folder, b.commit, merged.commit, merged.merge.dir);
  assert.ok(relayApply.ok, JSON.stringify(relayApply.conflicts));
  assert.deepEqual([...relayApply.written].sort(), ['other.js', 'pair.mjs', 'pilot.js']);
  // A real user edit to an installed file still blocks Relay's Merge.
  writeFileSync(path.join(folder, 'pair.mjs'), 'user edit after the install\n');
  writeFileSync(path.join(claudeDir, 'pair.mjs'), 'fix v4\n');
  await ws.commitWork({dir: claudeDir}, b.commit, 'fix 2');
  const merged2 = await ws.mergeAll(repo, 77, b.commit, ['relay/77/claude', 'relay/77/codex']);
  const blocked = await ws.applyToFolder(folder, b.commit, merged2.commit, merged2.merge.dir);
  assert.ok(!blocked.ok);
  assert.equal(readFileSync(path.join(folder, 'pair.mjs'), 'utf8'), 'user edit after the install\n');

});

test('recovery handoff: installing from a later task lets the older task merge without replacing the reviewed files; missing or mismatched evidence and other folder changes still block', {skip: !has && 'git missing'}, async t => {
  const ws = await import('../src/projects/workspaces.mjs');
  const {spawnSync} = await import('node:child_process');
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-hand-home-')));
  const folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-hand-proj-')));
  t.after(() => { for (const d of [home, folder]) rmSync(d, {force: true, recursive: true}); });
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig'); process.env.GIT_CONFIG_NOSYSTEM = '1';
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  const g = (...a) => ws.git(a, {cwd: folder});
  const id = ['-c', 'user.name=u', '-c', 'user.email=u@u', '-c', 'commit.gpgsign=false'];
  mkdirSync(path.join(folder, 'test'));
  writeFileSync(path.join(folder, 'test', 'ok.test.mjs'), "import test from 'node:test';\ntest('ok', () => {});\n");
  for (const [f, v] of [['pair.mjs', 'pair v1\n'], ['workspaces.mjs', 'ws v1\n'], ['pilot.js', 'pilot v1\n'], ['other.js', 'other v1\n']]) writeFileSync(path.join(folder, f), v);
  await g('init', '-q'); await g('add', '-A'); await g(...id, 'commit', '-qm', 'user commit');
  const repo = await ws.ensureRepo(folder);
  const read = f => readFileSync(path.join(folder, f), 'utf8');
  const port = 4424;
  const lane = async (task, base, who, edit) => { const w = await ws.addWorktree(repo, task, who, base); edit(w.dir); return ws.commitWork({dir: w.dir}, base, who); };
  const put = (dir, files) => { for (const [f, v] of Object.entries(files)) writeFileSync(path.join(dir, f), v); };

  // Task 63 (the stuck one): older recovery files plus pilot work; Codex changes another file.
  const b63 = await ws.baseline(repo, 63);
  await lane(63, b63.commit, 'claude', dir => put(dir, {'pair.mjs': 'pair OLD recovery\n', 'workspaces.mjs': 'ws OLD recovery\n', 'pilot.js': 'pilot v2\n'}));
  await lane(63, b63.commit, 'codex', dir => put(dir, {'other.js': 'other v2\n'}));
  // Task 75 (same starting point): the reviewed, newer recovery files only.
  const b75 = await ws.baseline(repo, 75);
  await lane(75, b75.commit, 'claude', dir => put(dir, {'pair.mjs': 'pair NEW reviewed\n', 'workspaces.mjs': 'ws NEW reviewed\n'}));
  const prep = await ws.installRecovery({folder, task: 75, relayPort: port});
  assert.equal(prep.code, 0, prep.message);
  const inst = await ws.installRecovery({folder, task: 75, relayPort: port, apply: true, reviewed: prep.revision});
  assert.equal(inst.code, 0, inst.message);
  assert.equal(read('pair.mjs'), 'pair NEW reviewed\n');
  const merge63 = () => ws.mergeAll(repo, 63, b63.commit, ['relay/63/claude', 'relay/63/codex']);

  // Without a handoff, task 63's Merge stops on the installed files (task 75's install record is not its own).
  const before = await merge63();
  assert.ok(before.ok);
  assert.equal(before.handoff, null);
  const stuck = await ws.applyToFolder(folder, b63.commit, before.commit, before.merge.dir);
  assert.ok(!stuck.ok);
  assert.deepEqual(stuck.conflicts.map(c => c.path).sort(), ['pair.mjs', 'workspaces.mjs']);
  assert.equal(read('pilot.js'), 'pilot v1\n', 'nothing written');

  // Missing or mismatched evidence is refused with the reason, and nothing is recorded.
  const hand = o => ws.handoffRecovery({folder, from: 75, task: 63, ...o});
  assert.equal((await hand({task: 75})).code, 2, 'same task');
  assert.equal((await hand({task: 99})).code, 2, 'the task to recover has no baseline');
  const noRecord = await hand({from: 63, task: 75});
  assert.equal(noRecord.code, 8); assert.match(noRecord.message, /Task 63 has no install record/);
  const installedJson = path.join(path.dirname(inst.backup), 'installed.json');
  const good = readFileSync(installedJson, 'utf8');
  const tamper = (edit, pattern) => async () => {
    writeFileSync(installedJson, JSON.stringify(edit(JSON.parse(good))));
    const r = await hand();
    assert.equal(r.code, 8, r.message); assert.match(r.message, pattern);
    writeFileSync(installedJson, good);
  };
  await tamper(r => ({...r, revision: '0'.repeat(40)}), /holds revision/)();
  await tamper(r => ({...r, files: {...r.files, 'pair.mjs': '1'.repeat(40)}}), /not the reviewed revision's version/)();
  await tamper(r => ({...r, files: {...r.files, 'pilot.js': null}}), /pilot\.js, which is not a recovery file/)();
  await tamper(r => ({...r, reviewed: null}), /no reviewed revision/)();
  await tamper(r => ({...r, commit: 'f'.repeat(40)}), /not in the repository/)();
  writeFileSync(path.join(folder, 'pair.mjs'), 'user edit after the install\n');
  const edited = await hand();
  assert.equal(edited.code, 6); assert.match(edited.message, /pair\.mjs in the project folder no longer holds what task 75 installed/);
  writeFileSync(path.join(folder, 'pair.mjs'), 'pair NEW reviewed\n');
  // A task that started after the install has other versions of the recovery files: no handoff to it.
  await ws.baseline(repo, 80);
  const later = await hand({task: 80});
  assert.equal(later.code, 8); assert.match(later.message, /started from different versions of (pair|workspaces)\.mjs/);
  assert.equal((await merge63()).handoff, null, 'refused handoffs leave no record');

  // The handoff, by the documented command.
  const cli = spawnSync(process.execPath, ['src/projects/workspaces.mjs', 'handoff', '--folder', folder, '--from-task', '75', '--task', '63'], {cwd: process.cwd(), encoding: 'utf8', env: process.env});
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, new RegExp('Handed off 2 recovery file\\(s\\) installed from task 75 \\(revision ' + prep.revision + '\\) to task 63'));

  // Task 63's Merge now holds the reviewed versions; its older ones never reach the folder.
  const merged = await merge63();
  assert.ok(merged.ok);
  assert.deepEqual(merged.handoff, {from: 75, revision: prep.revision, files: ['pair.mjs', 'workspaces.mjs']});
  assert.equal(await ws.git(['show', merged.commit + ':pair.mjs'], {cwd: folder}), 'pair NEW reviewed\n', 'the combined checks see the installed version');
  assert.equal(await ws.git(['show', merged.commit + ':pilot.js'], {cwd: folder}), 'pilot v2\n');
  // An unrelated change in the folder is still protected.
  writeFileSync(path.join(folder, 'other.js'), 'the user edited this meanwhile\n');
  const blocked = await ws.applyToFolder(folder, b63.commit, merged.commit, merged.merge.dir);
  assert.ok(!blocked.ok); assert.deepEqual(blocked.conflicts.map(c => c.path), ['other.js']);
  writeFileSync(path.join(folder, 'other.js'), 'other v1\n');
  // So is a later edit of an installed file.
  writeFileSync(path.join(folder, 'workspaces.mjs'), 'user edit of an installed file\n');
  const blocked2 = await ws.applyToFolder(folder, b63.commit, merged.commit, merged.merge.dir);
  assert.ok(!blocked2.ok); assert.deepEqual(blocked2.conflicts.map(c => c.path), ['workspaces.mjs']);
  writeFileSync(path.join(folder, 'workspaces.mjs'), 'ws NEW reviewed\n');
  const applied = await ws.applyToFolder(folder, b63.commit, merged.commit, merged.merge.dir);
  assert.ok(applied.ok, JSON.stringify(applied.conflicts));
  assert.deepEqual([...applied.written].sort(), ['other.js', 'pilot.js'], 'the installed files are already in place and not written again');
  assert.equal(read('pair.mjs'), 'pair NEW reviewed\n');
  assert.equal(read('workspaces.mjs'), 'ws NEW reviewed\n');
  assert.equal(read('pilot.js'), 'pilot v2\n');
  assert.equal(read('other.js'), 'other v2\n');

  // A handoff whose pinned commit or record no longer matches blocks the Merge with the reason.
  const handJson = path.join(path.dirname(merged.merge.dir), 'recovery-handoff.json');
  await g('update-ref', 'refs/relay/handoff/63', b63.commit);
  await assert.rejects(merge63(), /recovery handoff from task 75 to task 63 cannot be used: refs\/relay\/handoff\/63 does not point/);
  await g('update-ref', 'refs/relay/handoff/63', JSON.parse(readFileSync(handJson, 'utf8')).commit);
  const goodHand = readFileSync(handJson, 'utf8');
  writeFileSync(handJson, JSON.stringify({...JSON.parse(goodHand), base: b75.commit}));
  await assert.rejects(merge63(), /another starting point/);
  // The saved reviewed revision is evidence too: missing, empty or naming another revision blocks the Merge.
  const saved = JSON.parse(goodHand);
  assert.ok(saved.revision.startsWith(saved.reviewed), 'a valid handoff records the reviewed revision');
  const { reviewed: _drop, ...noReviewed } = saved;
  for (const [bad, pattern] of [[noReviewed, /records no reviewed revision/], [{...saved, reviewed: ''}, /records no reviewed revision/],
    [{...saved, reviewed: null}, /records no reviewed revision/], [{...saved, reviewed: 'f'.repeat(40)}, /reviewed revision f{40} is not the recovery revision/],
    [{...saved, reviewed: saved.revision.slice(0, 8)}, /is not the recovery revision/], [{...saved, reviewed: 42}, /records no reviewed revision/]]) {
    writeFileSync(handJson, JSON.stringify(bad));
    await assert.rejects(merge63(), pattern);
    assert.equal(read('pilot.js'), 'pilot v2\n', 'a rejected Merge changes nothing in the folder');
  }
  writeFileSync(handJson, goodHand);
  assert.ok((await merge63()).ok);

  // The pin is kept after task 75 is discarded, and removed with task 63.
  await ws.discard(folder, 75);
  assert.ok((await merge63()).ok, 'the handoff does not depend on task 75\'s copies');
  await ws.discard(folder, 63);
  assert.ok(!(await ws.git(['rev-parse', '--verify', '--quiet', 'refs/relay/handoff/63'], {cwd: folder, allowFail: true})).ok);
});
