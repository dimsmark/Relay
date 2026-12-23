// Build together (route `pair`): both agents investigate and code at the same time, directly in the
// project folder (each on its own files), review each other, and Relay runs the project's checks once
// at the end. The shared-folder rules themselves are in test/shared-folder.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { routes, assignments } from '../public/routes.js';
import { largeFile, writeOmittedManifest } from '../src/projects/workspaces.mjs';
import { limits } from '../src/projects/snapshots.mjs';
import { omittedNote, omittedForAgent, agentBudget, sharedDir } from '../src/workflows/pair.mjs';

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

function fixture(t) {
  const data = mkdtempSync(path.join(os.tmpdir(), 'relay-pair-data-'));
  const folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-pair-proj-')));
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-pair-home-')));
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  writeFileSync(path.join(folder, 'ui.js'), 'ui v1\n');
  writeFileSync(path.join(folder, 'server.js'), 'server v1\n');
  const db = openStore(data, folder);
  t.after(() => { db.close(); for (const d of [data, folder, home]) rmSync(d, {force: true, recursive: true}); });
  const runs = [];
  return {
    db, folder, home, runs,
    add(text) { return db.enqueue({text, requestKey: text, projectId: db.defaultProject.id, mode: 'pair', access: 'project', settings: db.settings()}); },
    run(answer, onJob) {
      const queue = createQueue(db, job => { onJob?.(job); return runTask(db, job, new Proxy({}, {get: () => async call => {
        const entry = {agent: call.agent, stage: stages[job.step].stage, role: stages[job.step].role, folder: call.folder, access: call.access, prompt: call.prompt, start: Date.now()};
        runs.push(entry);
        try { return await answer({...call, stage: entry.stage, job}); } finally { entry.end = Date.now(); }
      }}))});
      return queue.drain();
    }
  };
}

const findings = who => '## Findings\n' + who + ' looked at ui.js and server.js.\n## Suggested approach\nSplit by file.\n## Risks\nNone.\n## Checks\nRead the files.';
const decision = (claude = ['ui.js'], codex = ['server.js']) => ['## Chosen approach', 'Both agents change their own file.', '## Alternatives considered', 'One agent.', '## Objections and resolutions', 'None.',
  '## Remaining uncertainty', 'None.', '## Next action', 'Claude edits ui.js, Codex edits server.js.', '## Acceptance checks', 'Both files updated.',
  '```relay-assignments', JSON.stringify({claude: claude && {task: 'Update the UI', paths: claude}, codex: codex && {task: 'Update the server', paths: codex}}), '```'].join('\n');
const review = v => '## Findings\n' + (v === 'Pass' ? 'None' : '1. ui.js: say v2') + '\n## Coverage\nFull\n## Verdict\n' + v;

// Default team: overlapping turns, each build writes its own file in the project folder.
function team({reviews = {}, build} = {}) {
  return async call => {
    if (call.stage === 'Investigate') { await sleep(150); return findings(call.agent); }
    if (call.stage === 'Decide') return decision();
    if (call.stage === 'Build' || call.stage === 'Fix') {
      await sleep(150);
      if (build) return build(call);
      const file = call.agent === 'claude' ? 'ui.js' : 'server.js';
      edit(call, file, (call.agent === 'claude' ? 'ui' : 'server') + ' v2 by ' + call.agent + (call.stage === 'Fix' ? ' (fixed)' : '') + '\n');
      return 'Changed ' + file + '.';
    }
    if (call.stage === 'Cross-review' || call.stage === 'Re-review') {
      const list = reviews[call.agent + ':' + call.stage];
      return review(list || 'Pass');
    }
    return '?';
  };
}
const overlaps = (a, b) => a.start < b.end && b.start < a.end;

test('assignments: parsed, null allowed, overlap and outside paths rejected', () => {
  assert.deepEqual(assignments(decision()).value.claude.paths, ['ui.js']);
  assert.equal(assignments(decision(['ui.js'], null)).value.codex, null);
  assert.match(assignments(decision(['src/'], ['src/a.js'])).problem, /same files/);
  assert.match(assignments(decision(['../x'], ['a'])).problem, /not inside|invalid path/);
  assert.equal(assignments('no block').found, false);
});

test('both agents investigate and build at the same time in the project folder, review each other, and the changes are simply there', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Update ui and server');
  await f.run(team());
  assert.equal(f.db.task(task).state, 'done');
  const by = (stage, agent) => f.runs.find(r => r.stage === stage && r.agent === agent);
  assert.ok(overlaps(by('Investigate', 'claude'), by('Investigate', 'codex')), 'investigations overlap');
  assert.ok(overlaps(by('Build', 'claude'), by('Build', 'codex')), 'builds overlap');
  // Every turn works in (or reads) the project folder itself: no copies.
  for (const r of f.runs) assert.equal(r.folder, f.folder, r.stage + ' ' + r.agent);
  assert.equal(by('Investigate', 'codex').access, 'read');
  assert.equal(by('Cross-review', 'claude').access, 'read');
  assert.match(by('Build', 'claude').prompt, /directly in the user’s project folder/);
  assert.match(by('Build', 'claude').prompt, /Do not run builds, tests/);
  assert.doesNotMatch(by('Build', 'claude').prompt, /own copy|worktree/i);
  assert.match(by('Cross-review', 'codex').prompt, /\+ui v2 by claude/, 'the diff from the starting point is in the review prompt');
  assert.match(by('Cross-review', 'codex').prompt, /-ui v1/);
  assert.doesNotMatch(by('Cross-review', 'codex').prompt, /server v2/, 'only the author’s files');
  assert.deepEqual(f.runs.map(r => r.stage).filter(s => s === 'Fix' || s === 'Re-review'), []);
  assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), 'ui v2 by claude\n');
  assert.equal(readFileSync(path.join(f.folder, 'server.js'), 'utf8'), 'server v2 by codex\n');
  // No Git repository, copy or merge was made.
  assert.ok(!existsSync(path.join(f.folder, '.git')), 'no repository created');
  assert.ok(!existsSync(process.env.RELAY_WORKTREES), 'no copies');
  const check = f.db.messages(session).find(m => m.author === 'relay' && m.step === last);
  assert.equal(check.state, 'done');
  assert.match(check.text, /No build or test command was found/);
  assert.ok(!f.db.messages(session).some(m => /Copied \d+ files|created a local Git repository/.test(m.text || '')));
  // Per-agent attempt numbers in a two-lane stage.
  assert.deepEqual(f.db.messages(session).filter(m => m.stage === 'Build').map(m => m.attempt), [1, 1]);
  assert.equal(f.db.pairWorkFor(session)[0].base.shared, true);
});

test('a review that asks for changes sends only that agent back, and only its fix is re-reviewed', async t => {
  const f = fixture(t);
  const {task} = f.add('Update with a fix round');
  await f.run(team({reviews: {'codex:Cross-review': 'Changes needed'}}));
  assert.equal(f.db.task(task).state, 'done');
  assert.deepEqual(f.runs.filter(r => r.stage === 'Fix').map(r => r.agent), ['claude']);
  assert.deepEqual(f.runs.filter(r => r.stage === 'Re-review').map(r => r.agent), ['codex']);
  assert.match(f.runs.find(r => r.stage === 'Fix').prompt, /ui\.js: say v2/);
  assert.match(f.runs.find(r => r.stage === 'Re-review').prompt, /\+ui v2 by claude \(fixed\)/);
  assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), 'ui v2 by claude (fixed)\n');
});

test('when one investigator fails, the other’s findings are kept and Retry runs only the failed one', async t => {
  const f = fixture(t);
  const {task} = f.add('One fails');
  let fail = true;
  const answer = team();
  await f.run(call => { if (call.stage === 'Investigate' && call.agent === 'codex' && fail) { fail = false; throw new Error('codex crashed'); } return answer(call); });
  assert.equal(f.db.task(task).state, 'error');
  const point = f.db.recoveryPoint(f.db.defaultProject.id, task);
  assert.equal(point.step, 0, 'resume at Investigate even though Claude’s lane finished last');
  assert.throws(() => f.db.enqueueRecovery(f.db.defaultProject.id, task, 'switch', 'claude'), /Retry this stage/);
  f.runs.length = 0;
  f.db.enqueueRecovery(f.db.defaultProject.id, task, 'retry');
  await f.run(answer);
  assert.deepEqual(f.runs.filter(r => r.stage === 'Investigate').map(r => r.agent), ['codex']);
  const latest = f.db.tasks(f.db.task(task).session).at(-1);
  assert.equal(latest.state, 'done');
});

test('Stop on one agent stops only that lane; the other finishes', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Stop codex');
  const answer = team();
  await f.run(async call => {
    if (call.stage === 'Investigate' && call.agent === 'codex') {
      setTimeout(() => call.job.lanes.codex.ctrl.abort(), 30);
      await new Promise((_, reject) => call.signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true}));
    }
    return answer(call);
  });
  assert.equal(f.db.task(task).state, 'stopped');
  const inv = f.db.messages(session).filter(m => m.stage === 'Investigate');
  assert.deepEqual(inv.map(m => [m.author, m.state]).sort(), [['claude', 'done'], ['codex', 'stopped']]);
});

test('with a daily spending limit the lanes take turns', async t => {
  const f = fixture(t);
  f.add('Sequential');
  await f.run(team(), job => { job.sequential = true; });
  const a = f.runs.find(r => r.stage === 'Investigate' && r.agent === 'claude'), b = f.runs.find(r => r.stage === 'Investigate' && r.agent === 'codex');
  assert.ok(!overlaps(a, b));
  assert.match(b.prompt, /One at a time/);
  const x = f.runs.find(r => r.stage === 'Build' && r.agent === 'claude'), y = f.runs.find(r => r.stage === 'Build' && r.agent === 'codex');
  assert.ok(!overlaps(x, y));
});

test('an assigned file too large to keep a copy of is named before the agents start; the task goes on and the file is the agent’s to change', async t => {
  const f = fixture(t);
  const big = path.join(f.folder, 'assets', 'taunt2_keyed.npy');
  mkdirSync(path.dirname(big), {recursive: true});
  writeFileSync(big, Buffer.alloc(limits.fileSize + 1024, 7));
  const {task, session} = f.add('Update ui and the asset');
  const base = team();
  await f.run(call => call.stage === 'Decide' ? decision(['ui.js', 'assets/'], ['server.js']) : base(call));
  assert.equal(f.db.task(task).state, 'done');
  const messages = f.db.messages(session);
  const notes = messages.filter(m => m.author === 'relay' && /too large for Relay to keep a copy of/.test(m.text || ''));
  assert.equal(notes.length, 1, 'one note, not one per stage');
  assert.match(notes[0].text, /`assets\/taunt2_keyed\.npy` \(15 MB\)/);
  assert.match(notes[0].text, /Undo can’t put it back/);
  const firstBuild = messages.find(m => m.stage === 'Build');
  assert.ok(notes[0].id < firstBuild.id, 'said before the agents start');
  assert.equal(readFileSync(big).length, limits.fileSize + 1024, 'the file is untouched');
  assert.deepEqual(f.db.pairWorkFor(session)[0].base.skipped, [{path: 'assets/taunt2_keyed.npy', size: limits.fileSize + 1024}]);
});

// review-material.mjs filesystemReviewMaterial: a change to a file Relay keeps no copy of by design (too
// large) is reviewed like a binary change, from its manifest entry, and can pass; the checks then run.
test('a changed large assigned file reaches the review as a manifest entry, not as contents, and can pass', async t => {
  const f = fixture(t);
  const big = path.join(f.folder, 'big.bin');
  writeFileSync(big, Buffer.alloc(limits.fileSize + 1024, 7));
  const {task, session} = f.add('Change the large file');
  const base = team({build: call => {
    if (call.agent === 'claude') { edit(call, 'ui.js', 'ui v2\n'); edit(call, 'big.bin', Buffer.alloc(limits.fileSize + 2048, 8)); }
    else edit(call, 'server.js', 'server v2\n');
    return 'Done.';
  }});
  await f.run(call => call.stage === 'Decide' ? decision(['ui.js', 'big.bin'], ['server.js']) : base(call));
  const prompt = f.runs.find(r => r.stage === 'Cross-review' && r.agent === 'codex').prompt;
  assert.match(prompt, /big\.bin \(binary, not shown[^\n]*contents not kept/);
  assert.ok(prompt.length < 100000, 'contents not embedded');
  assert.equal(f.db.task(task).state, 'done');
  const check = f.db.messages(session).filter(m => m.author === 'relay' && m.step === last).at(-1);
  assert.doesNotMatch(check.text, /Relay did not run the checks/);
});

test('the starting point is kept outside the project and removed once the checks pass', async t => {
  const f = fixture(t);
  const {task} = f.add('Clean up after');
  let dir = null;
  await f.run(call => { if (call.stage === 'Cross-review' && !dir) { dir = sharedDir(f.folder, task); assert.ok(existsSync(path.join(dir, 'start.json'))); } return team()(call); });
  assert.equal(f.db.task(task).state, 'done');
  assert.ok(dir && path.relative(f.folder, dir).startsWith('..'), 'outside the project');
  assert.ok(!existsSync(dir), 'removed after the task');
});

test('more left-out files than a note names: the manifest has every one, and the notes say how many are missing and where the list is', async t => {
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-pair-omit-')));
  const prev = process.env.RELAY_WORKTREES;
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  t.after(() => { process.env.RELAY_WORKTREES = prev; rmSync(home, {force: true, recursive: true}); });
  const top = path.join(home, 'project');
  const rec = (n, i) => ({path: 'game/assets/clip_' + String(i).padStart(4, '0') + '.npy', size: largeFile + i});
  const odd = {path: 'game/odd\tname[1].npy', size: largeFile + 5};
  const names = text => [...text.matchAll(/`([^`]+)` \(/g)].map(m => m[1]);
  const records = text => text.split('\n').filter(l => l && !l.startsWith('#'));

  // 25 files: more than the user note's 10 and the old 20-file limit for agents.
  const some = Array.from({length: 24}, rec).concat(odd);
  const manifest = await writeOmittedManifest(top, 'T1', some.map(s => ({...s, path: s.path.slice(5)})));
  assert.ok(manifest.startsWith(process.env.RELAY_WORKTREES + path.sep), 'outside the project and every copy');
  const user = omittedNote(some, 'game', manifest);
  assert.equal(names(user).length, 10);
  assert.ok(user.includes(' and 15 more. The complete list of all 25, with sizes, is in `' + manifest + '`'));
  const agent = omittedForAgent(some, 'game', manifest);
  assert.deepEqual(names(agent), some.map(s => s.path.slice(5)), 'agents see all 25 by name');
  assert.ok(!agent.includes(' more') && agent.includes('The same list, with exact sizes, is in `' + manifest + '`'));
  const lines = records(readFileSync(manifest, 'utf8'));
  assert.equal(lines.length, 25);
  assert.ok(lines.includes((largeFile + 3) + '\tassets/clip_0003.npy'));
  assert.ok(lines.includes((largeFile + 5) + '\t' + JSON.stringify('odd\tname[1].npy')), 'a tab in a name is quoted');

  // Far more than fit in a prompt: the agents' note stops at the budget and points to the manifest.
  const many = Array.from({length: 3000}, rec);
  const full = await writeOmittedManifest(top, 'T2', many);
  const long = omittedForAgent(many, '', full);
  const shown = names(long);
  assert.ok(shown.length > 20 && shown.length < 3000, String(shown.length));
  assert.deepEqual(shown, many.slice(0, shown.length).map(s => s.path));
  assert.ok(long.length < agentBudget + 1500, 'bounded: ' + long.length);
  assert.ok(long.includes(' and ' + (3000 - shown.length) + ' more. The complete list of all 3000, with sizes, is in `' + full + '`'));
  assert.ok(long.includes('Read that file before you create, change or delete anything'));
  assert.equal(records(readFileSync(full, 'utf8')).length, 3000);
  // Rewriting the same list leaves the file alone; a removed manifest is written again.
  const stamp = statSync(full).mtimeMs;
  await writeOmittedManifest(top, 'T2', many);
  assert.equal(statSync(full).mtimeMs, stamp);
  rmSync(full);
  await writeOmittedManifest(top, 'T2', many);
  assert.equal(records(readFileSync(full, 'utf8')).length, 3000);

  // Without a manifest (it could not be written) neither note cuts the list.
  assert.equal(names(omittedForAgent(many, '', null)).length, 3000);
  assert.equal(names(omittedNote(some, 'game', null)).length, 25);
});

test('intervening in Build together redirects both active lanes',async t=>{
  const f=fixture(t),{task,session}=f.add('Change both files'),answer=team();
  let started=0;
  await f.run(async call=>{
    if(call.stage==='Investigate'&&++started<=2){
      if(started===2){
        f.db.addDirection(call.job.projectId,session,task,'Check both files before editing');
        call.job.steer();
      }
      await sleep(30);
      call.signal.throwIfAborted();
      throw Error('Expected lane interruption');
    }
    return answer(call);
  });
  assert.equal(f.db.task(task).state,'done');
  assert.equal(started,4);
  for(const row of f.runs.slice(2,4))assert.match(row.prompt,/Check both files before editing/);
  assert.equal(f.db.messages(session).filter(m=>m.state==='interrupted').length,2);
});
