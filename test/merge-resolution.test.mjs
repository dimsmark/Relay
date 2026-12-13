// Build together: resolving a merge conflict from Details (merge-resolution.mjs with workspaces.mjs mergeAll).
// Real Git in throwaway folders; nothing outside them is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { git, gitAvailable, ensureRepo, baseline, addWorktree, commitWork, mergeAll, applyToFolder, discard } from '../src/projects/workspaces.mjs';
import { inspect, check, save, current, summary } from '../src/projects/merge-resolution.mjs';

const has = await gitAvailable();
const tmp = async name => fs.mkdtemp(path.join(os.tmpdir(), 'relay-resolve-' + name + '-'));
const isolate = async () => {
  const home = await tmp('home');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  await fs.writeFile(process.env.GIT_CONFIG_GLOBAL, '');
};
const read = (dir, f) => fs.readFile(path.join(dir, f), 'utf8');
const status = async (p, code) => { try { await p; } catch (e) { assert.equal(e.status, code, e.message); return e; } assert.fail('expected ' + code); };
const statusSync = (fn, code) => { try { fn(); } catch (e) { assert.equal(e.status, code, e.message); return e; } assert.fail('expected ' + code); };

// Both agents change the same line of shared.txt; Claude also changes a.txt and Codex adds b.txt.
// name: the conflicting file (shared.txt). exec: Claude's version of shared.txt is also executable (set in the index too, for Windows' core.filemode=false).
async function conflicted(task, {exec = false, name = 'shared.txt'} = {}) {
  await isolate();
  const folder = await tmp('proj');
  await fs.writeFile(path.join(folder, name), 'title\nline two\nend\n');
  await fs.writeFile(path.join(folder, 'a.txt'), 'a\n');
  await fs.writeFile(path.join(folder, 'mine.txt'), 'user file\n');
  const repo = await ensureRepo(folder);
  const base = await baseline(repo, task);
  const c = await addWorktree(repo, task, 'claude', base.commit), x = await addWorktree(repo, task, 'codex', base.commit);
  await fs.writeFile(path.join(c.folder, name), 'title\nline two by claude\nend\n');
  await fs.writeFile(path.join(c.folder, 'a.txt'), 'a by claude\n');
  if (exec) {
    await fs.chmod(path.join(c.folder, name), 0o755);
    await git(['add', name], {cwd: c.folder});
    await git(['update-index', '--chmod=+x', name], {cwd: c.folder});
  }
  await fs.writeFile(path.join(x.folder, name), 'title\nline two by codex\nend\n');
  await fs.writeFile(path.join(x.folder, 'b.txt'), 'b by codex\n');
  const cw = await commitWork(c, base.commit, 'claude'), xw = await commitWork(x, base.commit, 'codex');
  const merged = await mergeAll(repo, task, base.commit, [c.branch, x.branch]);
  assert.equal(merged.ok, false);
  assert.deepEqual(merged.conflicts, [name]);
  assert.equal(merged.failed, x.branch);
  assert.match(merged.head, /^[0-9a-f]{40}$/);
  const work = {base: {commit: base.commit, top: repo.top, prefix: ''},
    claude: {branch: c.branch, commit: cw.commit, files: cw.files}, codex: {branch: x.branch, commit: xw.commit, files: xw.files},
    merge: {dir: merged.merge.dir, state: 'conflict', conflicts: merged.conflicts, failed: merged.failed, head: merged.head}};
  return {folder, repo, base, c, x, work};
}

test('a conflict is shown with all three sides, and a saved resolution merges, checks and applies without touching other edits', {skip: !has && 'git missing'}, async () => {
  const {folder, repo, base, c, x, work} = await conflicted(41);
  const detail = await inspect(work);
  assert.equal(detail.ours, 'claude');
  assert.equal(detail.theirs, 'codex');
  assert.equal(detail.files.length, 1);
  const f = detail.files[0];
  assert.equal(f.path, 'shared.txt');
  assert.equal(f.sides.base.text.replace(/\r/g, ''), 'title\nline two\nend\n');
  assert.match(f.sides.claude.text, /line two by claude/);
  assert.match(f.sides.codex.text, /line two by codex/);
  assert.match(f.marked, /^<{7} /m);
  // Inspecting changes nothing in the merge copy or the folder.
  assert.equal(await read(folder, 'shared.txt'), 'title\nline two\nend\n');
  assert.equal(JSON.stringify(await inspect(work)), JSON.stringify(detail), 'the same conflict gives the same revision');

  // Refused: an answer made for another revision, an incomplete answer, unknown files, and leftover markers.
  statusSync(() => check(detail, {revision: 'old', files: {'shared.txt': {choice: 'claude'}}}), 409);
  statusSync(() => check(detail, {revision: detail.revision, files: {}}), 400);
  statusSync(() => check(detail, {revision: detail.revision, files: {'shared.txt': {choice: 'claude'}, 'other.txt': {choice: 'codex'}}}), 400);
  statusSync(() => check(detail, {revision: detail.revision, files: {'shared.txt': {choice: 'custom', text: '<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n'}}}), 400);
  statusSync(() => check(detail, {revision: detail.revision, files: {'shared.txt': {choice: 'merged'}}}), 400);
  // Preview of each choice.
  assert.match(check(detail, {revision: detail.revision, files: {'shared.txt': {choice: 'codex'}}})[0].preview, /by codex/);
  assert.equal(check(detail, {revision: detail.revision, files: {'shared.txt': {choice: 'base'}}})[0].preview.replace(/\r/g, ''), 'title\nline two\nend\n');
  const custom = 'title\nline two by claude and codex\nend\n';
  const plan = check(detail, {revision: detail.revision, files: {'shared.txt': {choice: 'custom', text: custom}}});
  assert.deepEqual({choice: plan[0].choice, deleted: plan[0].deleted, lines: plan[0].lines}, {choice: 'custom', deleted: false, lines: 4});

  const record = await save(work, detail, {revision: detail.revision, files: {'shared.txt': {choice: 'custom', text: custom}}});
  work.merge.resolution = record;
  assert.equal(current(work), record);
  assert.deepEqual(summary(work).files, [{path: 'shared.txt', file: 'shared.txt', choice: 'custom', mode: '100644'}]);
  assert.equal(await read(folder, 'shared.txt'), 'title\nline two\nend\n', 'saving writes nothing to the folder');

  // The user edits an unrelated file meanwhile; the resolved merge keeps that edit.
  await fs.writeFile(path.join(folder, 'mine.txt'), 'user file, edited meanwhile\n');
  const merged = await mergeAll(repo, 41, base.commit, [c.branch, x.branch], {resolutions: record.files});
  assert.equal(merged.ok, true);
  assert.deepEqual(merged.resolved, ['shared.txt']);
  assert.equal((await read(merged.merge.dir, 'shared.txt')).replace(/\r/g, ''), custom);
  const applied = await applyToFolder(repo.top, base.commit, merged.commit, merged.merge.dir);
  assert.equal(applied.ok, true);
  assert.equal((await read(folder, 'shared.txt')).replace(/\r/g, ''), custom);
  assert.equal(await read(folder, 'a.txt'), 'a by claude\n');
  assert.equal(await read(folder, 'b.txt'), 'b by codex\n');
  assert.equal(await read(folder, 'mine.txt'), 'user file, edited meanwhile\n');
  await discard(repo.top, 41);
});

test('a resolution for a different conflict is not used, and newer agent work makes it stale', {skip: !has && 'git missing'}, async () => {
  const {repo, base, c, x, work} = await conflicted(42);
  const detail = await inspect(work);
  const record = await save(work, detail, {revision: detail.revision, files: {'shared.txt': {choice: 'claude'}}});
  // The conflict's sides no longer match the record (as if Codex's version changed): the file stays a conflict.
  const tampered = {'shared.txt': {...record.files['shared.txt'], stages: {...record.files['shared.txt'].stages, 3: '0'.repeat(40)}}};
  const again = await mergeAll(repo, 42, base.commit, [c.branch, x.branch], {resolutions: tampered});
  assert.equal(again.ok, false);
  assert.deepEqual(again.stale, ['shared.txt']);
  assert.deepEqual(again.conflicts, ['shared.txt']);
  // A newer commit from either agent, or a different baseline, makes the saved record not current.
  work.merge.resolution = record;
  assert.ok(current(work));
  assert.equal(current({...work, codex: {...work.codex, commit: 'f'.repeat(40)}}), null);
  assert.equal(current({...work, base: {...work.base, commit: 'e'.repeat(40)}}), null);
  assert.equal(summary({...work, claude: {...work.claude, commit: 'd'.repeat(40)}}).current, false);
  // Choosing Claude's version resolves it.
  const ok = await mergeAll(repo, 42, base.commit, [c.branch, x.branch], {resolutions: record.files});
  assert.equal(ok.ok, true);
  assert.match(await read(ok.merge.dir, 'shared.txt'), /line two by claude/);
  // No conflict to resolve: refused.
  await status(inspect({...work, merge: {...work.merge, state: 'applied'}}), 409);
  await status(inspect({...work, base: {...work.base, discarded: 1}}), 409);
  await discard(repo.top, 42);
});

test('each choice keeps its own file mode: an executable side stays executable, and a mode change makes the resolution stale', {skip: !has && 'git missing'}, async () => {
  const {repo, base, c, x, work} = await conflicted(43, {exec: true});
  const detail = await inspect(work);
  const f = detail.files[0];
  assert.deepEqual(f.modes, {1: '100644', 2: '100755', 3: '100644'}, 'Claude (merged first) is executable, Codex is not');
  const modeOf = async (commit) => String(await git(['ls-tree', commit, 'shared.txt'], {cwd: repo.top})).split(' ')[0];
  const resolveWith = async (answer) => {
    const record = await save(work, detail, {revision: detail.revision, files: {'shared.txt': answer}});
    const merged = await mergeAll(repo, 43, base.commit, [c.branch, x.branch], {resolutions: record.files});
    assert.equal(merged.ok, true);
    return {record, mode: await modeOf(merged.commit), merged};
  };
  // Claude's version is saved with Claude's executable mode; Codex's and the original with their regular mode.
  let r = await resolveWith({choice: 'claude'});
  assert.equal(r.record.files['shared.txt'].mode, '100755');
  assert.equal(r.mode, '100755');
  assert.equal(check(detail, {revision: detail.revision, files: {'shared.txt': {choice: 'claude'}}})[0].mode, '100755');
  assert.equal((await resolveWith({choice: 'codex'})).mode, '100644');
  assert.equal((await resolveWith({choice: 'base'})).mode, '100644');
  // Custom text keeps the merged-first version's mode unless the user picks one.
  assert.equal((await resolveWith({choice: 'custom', text: 'both\n'})).mode, '100755');
  assert.equal((await resolveWith({choice: 'custom', text: 'both\n', mode: '100644'})).mode, '100644');
  statusSync(() => check(detail, {revision: detail.revision, files: {'shared.txt': {choice: 'custom', text: 'x', mode: '120000'}}}), 400);
  // A saved record whose modes no longer match the conflict is not used.
  const record = (await resolveWith({choice: 'claude'})).record;
  const tampered = {'shared.txt': {...record.files['shared.txt'], modes: {...record.files['shared.txt'].modes, 2: '100644'}}};
  const stale = await mergeAll(repo, 43, base.commit, [c.branch, x.branch], {resolutions: tampered});
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.stale, ['shared.txt']);
  await discard(repo.top, 43);
});

test('a conflict in a file with an accented name (which Git would quote) is listed, resolved and applied by its literal name', {skip: !has && 'git missing'}, async () => {
  const name = 'café.txt';
  // conflicted() asserts mergeAll reports the literal name, not Git's quoted "caf\303\251.txt".
  const {folder, repo, base, c, x, work} = await conflicted(44, {name});
  const detail = await inspect(work);
  assert.deepEqual(detail.files.map(f => f.path), [name], 'the recorded conflict matches the merge-tree path, so Details can resolve it');
  assert.match(detail.files[0].sides.codex.text, /line two by codex/);
  const record = await save(work, detail, {revision: detail.revision, files: {[name]: {choice: 'codex'}}});
  assert.deepEqual(Object.keys(record.files), [name]);
  const merged = await mergeAll(repo, 44, base.commit, [c.branch, x.branch], {resolutions: record.files});
  assert.equal(merged.ok, true);
  assert.deepEqual(merged.resolved, [name]);
  const applied = await applyToFolder(repo.top, base.commit, merged.commit, merged.merge.dir);
  assert.equal(applied.ok, true);
  assert.match(await read(folder, name), /line two by codex/);
  await discard(repo.top, 44);
});

test('a submodule conflict is shown by commit id (never read as a blob) and resolves by choosing a version', {skip: !has && 'git missing'}, async () => {
  await isolate();
  const task = 45;
  // Commits of another repository: none of them exist here, as with a real submodule.
  const [baseLink, claudeLink, codexLink] = ['1', '2', '3'].map(d => d.repeat(40));
  const folder = await tmp('proj');
  await fs.writeFile(path.join(folder, 'a.txt'), 'a\n');
  await fs.mkdir(path.join(folder, 'lib'));
  const setup = await ensureRepo(folder);
  await git(['update-index', '--add', '--cacheinfo', '160000,' + baseLink + ',lib'], {cwd: setup.top});
  await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-verify', '-m', 'submodule'], {cwd: setup.top});
  const repo = await ensureRepo(folder);
  const base = await baseline(repo, task);
  const c = await addWorktree(repo, task, 'claude', base.commit), x = await addWorktree(repo, task, 'codex', base.commit);
  const bump = async (w, link, file) => {
    await git(['update-index', '--cacheinfo', '160000,' + link + ',lib'], {cwd: w.folder});
    await fs.writeFile(path.join(w.folder, file), file + '\n');
    return commitWork(w, base.commit, w === c ? 'claude' : 'codex');
  };
  const cw = await bump(c, claudeLink, 'c.txt'), xw = await bump(x, codexLink, 'x.txt');
  const link = async commit => String(await git(['ls-tree', commit, 'lib'], {cwd: repo.top})).trim().split(/\s+/).slice(0, 3);
  assert.deepEqual(await link(cw.commit), ['160000', 'commit', claudeLink], 'the fixture really records a gitlink');
  const merged = await mergeAll(repo, task, base.commit, [c.branch, x.branch]);
  assert.equal(merged.ok, false);
  assert.deepEqual(merged.conflicts, ['lib']);
  const work = {base: {commit: base.commit, top: repo.top, prefix: ''},
    claude: {branch: c.branch, commit: cw.commit, files: cw.files}, codex: {branch: x.branch, commit: xw.commit, files: xw.files},
    merge: {dir: merged.merge.dir, state: 'conflict', conflicts: merged.conflicts, failed: merged.failed, head: merged.head}};
  const detail = await inspect(work);
  const f = detail.files[0];
  assert.equal(f.path, 'lib');
  assert.deepEqual(f.modes, {1: '160000', 2: '160000', 3: '160000'});
  assert.deepEqual([f.sides.base.commit, f.sides.claude.commit, f.sides.codex.commit], [baseLink, claudeLink, codexLink]);
  assert.ok(f.sides.codex.submodule && f.sides.codex.binary && f.sides.codex.text === null);
  assert.equal(f.marked, null);
  // Custom text is refused as a submodule, not as a missing object.
  const e = statusSync(() => check(detail, {revision: detail.revision, files: {lib: {choice: 'custom', text: 'x'}}}), 400);
  assert.match(e.message, /link or submodule/);
  // Choosing Codex's version records its commit id with the gitlink mode and merges.
  const record = await save(work, detail, {revision: detail.revision, files: {lib: {choice: 'codex'}}});
  assert.deepEqual({blob: record.files.lib.blob, mode: record.files.lib.mode}, {blob: codexLink, mode: '160000'});
  const done = await mergeAll(repo, task, base.commit, [c.branch, x.branch], {resolutions: record.files});
  assert.equal(done.ok, true, done.detail);
  assert.deepEqual(done.resolved, ['lib']);
  assert.deepEqual(await link(done.commit), ['160000', 'commit', codexLink]);
  // Both agents' other files are in the merge.
  for (const file of ['c.txt', 'x.txt']) assert.ok((await git(['cat-file', '-e', done.commit + ':' + file], {cwd: repo.top, allowFail: true})).ok, file);
  await discard(repo.top, task);
});
