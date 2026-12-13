import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { git, gitAvailable, ensureRepo, baseline, addWorktree, commitWork, mergeAll, applyToFolder, destinationConflicts, changedFiles, omittedChanges, largeFile, diffText, discard, overlap, owns, inside, worktreeRoot, longPaths, gitFailure } from '../src/projects/workspaces.mjs';

const has = await gitAvailable();
const tmp = async name => fs.mkdtemp(path.join(os.tmpdir(), 'relay-ws-' + name + '-'));
// No Git name or email configured, and the user's global config not read: like a fresh PC.
const isolate = async () => {
  const home = await tmp('home');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  await fs.writeFile(process.env.GIT_CONFIG_GLOBAL, '');
};

test('ownership overlap and path checks', () => {
  assert.deepEqual(overlap(['src/a.js', 'docs/'], ['src/b.js']), []);
  assert.deepEqual(overlap(['src/'], ['src/b.js']), ['src / src/b.js']);
  assert.deepEqual(overlap(['./x.js'], ['x.js']), ['x.js']);
  assert.ok(owns(['public/'], 'public/app.js'));
  assert.ok(!owns(['public/app.js'], 'public/app.json'));
  assert.ok(inside('/a/b', '/a/b/c'));
  assert.ok(!inside('/a/b', '/a/bc'));
});

test('a folder without Git: local repo, Relay data excluded, user state untouched, concurrent work merged back', {skip: !has && 'git missing'}, async () => {
  await isolate();
  const folder = await tmp('proj');
  await fs.writeFile(path.join(folder, 'a.txt'), 'one\n');
  await fs.writeFile(path.join(folder, 'b.txt'), 'two\n');
  await fs.mkdir(path.join(folder, '.relay'));
  await fs.writeFile(path.join(folder, '.relay', 'relay.db'), 'secret');
  await fs.mkdir(path.join(folder, 'relay-attachments'));
  await fs.writeFile(path.join(folder, 'relay-attachments', 'x.png'), 'img');
  const repo = await ensureRepo(folder);
  assert.equal(repo.created, true);
  assert.ok(!existsSync(path.join(folder, '.gitignore')), 'no .gitignore written');
  const exclude = await fs.readFile(path.join(repo.gitDir, 'info', 'exclude'), 'utf8');
  assert.match(exclude, /^\.relay\/$/m);
  const base = await baseline(repo, 7);
  const tracked = (await git(['ls-tree', '-r', '--name-only', base.commit], {cwd: folder})).split(/\r?\n/).filter(Boolean);
  assert.deepEqual(tracked.sort(), ['a.txt', 'b.txt']);
  // The user's repository has no commit, no index and no branch change.
  assert.equal((await git(['rev-parse', '--verify', '--quiet', 'HEAD'], {cwd: folder, allowFail: true})).ok, false);
  assert.equal(existsSync(path.join(repo.gitDir, 'index')), false);
  const c = await addWorktree(repo, 7, 'claude', base.commit), x = await addWorktree(repo, 7, 'codex', base.commit);
  assert.ok(!inside(folder, c.dir) && inside(worktreeRoot(), c.dir));
  await fs.writeFile(path.join(c.folder, 'a.txt'), 'one by claude\n');
  await fs.writeFile(path.join(x.folder, 'b.txt'), 'two by codex\n');
  await fs.writeFile(path.join(x.folder, 'new.txt'), 'added\n');
  const cw = await commitWork(c, base.commit, 'claude'), xw = await commitWork(x, base.commit, 'codex');
  assert.deepEqual(cw.files, [{status: 'M', path: 'a.txt'}]);
  assert.deepEqual(xw.files.map(f => f.path).sort(), ['b.txt', 'new.txt']);
  assert.match((await diffText(folder, base.commit, cw.commit)).text, /one by claude/);
  const merged = await mergeAll(repo, 7, base.commit, [c.branch, x.branch]);
  assert.equal(merged.ok, true);
  const applied = await applyToFolder(repo.top, base.commit, merged.commit, merged.merge.dir);
  assert.equal(applied.ok, true);
  assert.equal(await fs.readFile(path.join(folder, 'a.txt'), 'utf8'), 'one by claude\n');
  assert.equal(await fs.readFile(path.join(folder, 'new.txt'), 'utf8'), 'added\n');
  assert.equal((await git(['rev-parse', '--verify', '--quiet', 'HEAD'], {cwd: folder, allowFail: true})).ok, false, 'still no commit on the user side');
  await discard(repo.top, 7);
  assert.ok(!existsSync(c.dir));
  assert.equal((await git(['branch', '--list', 'relay/*'], {cwd: folder})).trim(), '');
});

test('existing repo with staged and untracked work: HEAD, index and stash unchanged; newer user edits block the apply', {skip: !has && 'git missing'}, async () => {
  await isolate();
  const folder = await tmp('repo');
  const g = args => git(['-c', 'user.name=U', '-c', 'user.email=u@x', ...args], {cwd: folder});
  await g(['init', '-q']);
  await fs.writeFile(path.join(folder, 'a.txt'), 'v1\n');
  await g(['add', 'a.txt']); await g(['commit', '-qm', 'first']);
  await fs.writeFile(path.join(folder, 'a.txt'), 'v2 staged\n'); await g(['add', 'a.txt']);
  await fs.writeFile(path.join(folder, 'loose.txt'), 'untracked\n');
  await fs.writeFile(path.join(folder, 'a.txt'), 'v2 staged\nplus');
  await g(['stash', 'push', '-q', '--keep-index', '-m', 'mine']).catch(() => {});
  await fs.writeFile(path.join(folder, 'a.txt'), 'v3 working\n');
  const before = {head: await g(['rev-parse', 'HEAD']), index: await g(['diff', '--cached']), stash: await g(['stash', 'list']), status: await g(['status', '--porcelain'])};
  const repo = await ensureRepo(folder);
  assert.equal(repo.created, false);
  const base = await baseline(repo, 9);
  assert.equal((await git(['show', base.commit + ':a.txt'], {cwd: folder})), 'v3 working\n');
  assert.equal((await git(['show', base.commit + ':loose.txt'], {cwd: folder})), 'untracked\n');
  const after = {head: await g(['rev-parse', 'HEAD']), index: await g(['diff', '--cached']), stash: await g(['stash', 'list']), status: await g(['status', '--porcelain'])};
  assert.deepEqual(after, before);
  const c = await addWorktree(repo, 9, 'claude', base.commit);
  await fs.writeFile(path.join(c.folder, 'a.txt'), 'agent\n');
  const cw = await commitWork(c, base.commit, 'claude');
  const merged = await mergeAll(repo, 9, base.commit, [c.branch]);
  // The user edits the same file while the agents work: nothing is written.
  await fs.writeFile(path.join(folder, 'a.txt'), 'user again\n');
  const conflicts = await destinationConflicts(repo.top, base.commit, await changedFiles(folder, base.commit, merged.commit));
  assert.deepEqual(conflicts.map(x => x.path), ['a.txt']);
  const applied = await applyToFolder(repo.top, base.commit, merged.commit, merged.merge.dir);
  assert.equal(applied.ok, false);
  assert.equal(await fs.readFile(path.join(folder, 'a.txt'), 'utf8'), 'user again\n');
  assert.equal(cw.files.length, 1);
  await discard(repo.top, 9);
});

test('untracked files over the limit are left out before staging: never stored, never written back; tracked ones stay', {skip: !has && 'git missing'}, async () => {
  await isolate();
  const folder = await tmp('large');
  const g = args => git(['-c', 'user.name=U', '-c', 'user.email=u@x', ...args], {cwd: folder});
  const big = async (rel, fill) => { const abs = path.join(folder, rel); await fs.mkdir(path.dirname(abs), {recursive: true}); await fs.writeFile(abs, Buffer.alloc(largeFile + 1024, fill)); };
  await g(['init', '-q']);
  await fs.writeFile(path.join(folder, 'a.txt'), 'v1\n');
  await fs.writeFile(path.join(folder, 'grown.bin'), 'small\n');
  await g(['add', '.']); await g(['commit', '-qm', 'first']);
  // Untracked and large, in a nested folder; a name that is a glob pattern next to a small file it would match.
  await big('tools/_check/taunt2_keyed.npy', 1);
  await big('big[1].bin', 2);
  await fs.writeFile(path.join(folder, 'big1.bin'), 'small, matched by the pattern big[1].bin\n');
  // Tracked and large: a committed file that grew, and a new file the user staged. Both stay in the baseline.
  await big('grown.bin', 3);
  await big('staged.bin', 4); await g(['add', 'staged.bin']);
  // A nested repository with a commit: staged as a link, its large file is not looked at.
  const nested = path.join(folder, 'vendor', 'lib');
  await fs.mkdir(nested, {recursive: true});
  await git(['init', '-q'], {cwd: nested});
  await fs.writeFile(path.join(nested, 'x.txt'), 'x\n');
  await git(['-c', 'user.name=U', '-c', 'user.email=u@x', 'add', 'x.txt'], {cwd: nested}); await git(['-c', 'user.name=U', '-c', 'user.email=u@x', 'commit', '-qm', 'n'], {cwd: nested});
  await fs.writeFile(path.join(nested, 'huge.dat'), Buffer.alloc(largeFile + 1024, 5));
  const hashes = {};
  for (const f of ['tools/_check/taunt2_keyed.npy', 'big[1].bin']) hashes[f] = (await git(['hash-object', '--', f], {cwd: folder})).trim();
  const stored = async h => (await git(['cat-file', '-e', h], {cwd: folder, allowFail: true})).ok;
  const before = {head: await g(['rev-parse', 'HEAD']), index: await g(['diff', '--cached', '--stat']), status: await g(['status', '--porcelain'])};
  const repo = await ensureRepo(folder);
  const base = await baseline(repo, 11);
  assert.deepEqual(base.skipped.map(s => s.path), ['big[1].bin', 'tools/_check/taunt2_keyed.npy']);
  assert.ok(base.skipped.every(s => s.size === largeFile + 1024));
  const tree = (await git(['ls-tree', '-r', '--name-only', base.commit], {cwd: folder})).split(/\r?\n/).filter(Boolean);
  assert.ok(!tree.includes('big[1].bin') && !tree.includes('tools/_check/taunt2_keyed.npy'), 'left out of the baseline');
  assert.ok(tree.includes('big1.bin'), 'literal exclusion: the small file the pattern would match is kept');
  assert.ok(tree.includes('grown.bin') && tree.includes('staged.bin'), 'tracked large files stay');
  assert.ok(tree.includes('vendor/lib') && !tree.includes('vendor/lib/huge.dat'), 'nested repository kept as a link');
  for (const [f, h] of Object.entries(hashes)) assert.equal(await stored(h), false, f + ' contents never entered the object store');
  assert.equal((await git(['cat-file', '-s', base.commit + ':grown.bin'], {cwd: folder})).trim(), String(largeFile + 1024), 'the grown tracked file is the current version');
  // A second baseline (retry) leaves them out the same way.
  const again = await baseline(repo, 12);
  assert.deepEqual(again.skipped, base.skipped);
  for (const h of Object.values(hashes)) assert.equal(await stored(h), false);
  const after = {head: await g(['rev-parse', 'HEAD']), index: await g(['diff', '--cached', '--stat']), status: await g(['status', '--porcelain'])};
  assert.deepEqual(after, before, 'HEAD, index and status unchanged');
  assert.ok(!existsSync(path.join(folder, '.gitignore')));
  // The agent's copy has no such file; a merge that does not touch it leaves the original alone.
  const c = await addWorktree(repo, 11, 'claude', base.commit);
  assert.ok(!existsSync(path.join(c.folder, 'tools', '_check', 'taunt2_keyed.npy')));
  await fs.writeFile(path.join(c.folder, 'a.txt'), 'agent\n');
  await commitWork(c, base.commit, 'claude');
  const merged = await mergeAll(repo, 11, base.commit, [c.branch]);
  const applied = await applyToFolder(repo.top, base.commit, merged.commit, merged.merge.dir, {omitted: base.skipped});
  assert.equal(applied.ok, true);
  assert.equal(await fs.readFile(path.join(folder, 'a.txt'), 'utf8'), 'agent\n');
  assert.equal((await git(['hash-object', '--', 'tools/_check/taunt2_keyed.npy'], {cwd: folder})).trim(), hashes['tools/_check/taunt2_keyed.npy'], 'original unchanged');
  await discard(repo.top, 11);
  // An agent that writes at an omitted path: nothing is applied, the original is kept.
  const d = await addWorktree(repo, 12, 'claude', again.commit);
  await fs.writeFile(path.join(d.folder, 'big[1].bin'), 'replaced by the agent\n');
  await fs.writeFile(path.join(d.folder, 'a.txt'), 'second\n');
  await commitWork(d, again.commit, 'claude');
  const m2 = await mergeAll(repo, 12, again.commit, [d.branch]);
  assert.deepEqual(omittedChanges(await changedFiles(folder, again.commit, m2.commit), again.skipped), ['big[1].bin']);
  const blocked = await applyToFolder(repo.top, again.commit, m2.commit, m2.merge.dir, {omitted: again.skipped});
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.conflicts.map(x => x.path), ['big[1].bin']);
  assert.equal(await fs.readFile(path.join(folder, 'a.txt'), 'utf8'), 'agent\n', 'nothing written');
  assert.equal((await git(['hash-object', '--', 'big[1].bin'], {cwd: folder})).trim(), hashes['big[1].bin']);
  await discard(repo.top, 12);
});

// A project file whose path fits in the project but not in Relay's copy (…\Relay\worktrees\<repo>\<task>\<agent>\).
const deep = ['assets', 'a'.repeat(50), 'b'.repeat(50), 'c'.repeat(40), 'aerial_armed_00_hd_v1_body.png'].join('/');
test('Windows: a path too long for the copy (not the project) survives both copies, commit, merge, copy-back and cleanup; user Git config untouched', {skip: (!has && 'git missing') || (process.platform !== 'win32' && 'Windows only')}, async () => {
  await isolate();
  process.env.RELAY_WORKTREES = path.join(path.dirname(process.env.RELAY_WORKTREES), 'w'.repeat(60), 'x'.repeat(50));
  const folder = await tmp('long');
  const g = args => git(['-c', 'user.name=U', '-c', 'user.email=u@x', ...args], {cwd: folder});
  await g(['init', '-q']);
  await fs.mkdir(path.join(folder, path.dirname(deep)), {recursive: true});
  await fs.writeFile(path.join(folder, deep), 'body v1\n');
  const other = deep.replace('body.png', 'cape.png');
  await fs.writeFile(path.join(folder, other), 'cape v1\n');
  await fs.writeFile(path.join(folder, 'a.txt'), 'a\n');
  await g(['add', '-A']); await g(['commit', '-qm', 'assets']);
  assert.ok(path.join(folder, deep).length < 260, 'fits in the project');
  const config = async () => (await git(['config', '--local', '--get', 'core.longpaths'], {cwd: folder, allowFail: true})).stdout;
  const before = {head: await g(['rev-parse', 'HEAD']), config: await config(), configFile: await fs.readFile(path.join(folder, '.git', 'config'), 'utf8')};
  assert.equal(before.config, '', 'the project does not turn long paths on itself');
  const repo = await ensureRepo(folder);
  const base = await baseline(repo, 21);
  const c = await addWorktree(repo, 21, 'claude', base.commit), x = await addWorktree(repo, 21, 'codex', base.commit);
  assert.ok(path.join(c.folder, deep).length > 260, 'too long in the copy: ' + path.join(c.folder, deep).length);
  assert.equal(await fs.readFile(path.join(c.folder, deep), 'utf8'), 'body v1\n');
  assert.equal(await fs.readFile(path.join(x.folder, other), 'utf8'), 'cape v1\n');
  await fs.writeFile(path.join(c.folder, deep), 'body v2 by claude\n');
  await fs.writeFile(path.join(x.folder, 'a.txt'), 'a by codex\n');
  const cw = await commitWork(c, base.commit, 'claude'), xw = await commitWork(x, base.commit, 'codex');
  assert.deepEqual(cw.files, [{status: 'M', path: deep}]);
  assert.deepEqual(xw.files, [{status: 'M', path: 'a.txt'}]);
  const merged = await mergeAll(repo, 21, base.commit, [c.branch, x.branch]);
  assert.equal(merged.ok, true);
  const applied = await applyToFolder(repo.top, base.commit, merged.commit, merged.merge.dir);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(await fs.readFile(path.join(folder, deep), 'utf8'), 'body v2 by claude\n');
  assert.equal(await fs.readFile(path.join(folder, other), 'utf8'), 'cape v1\n', 'the untouched asset is as it was');
  assert.equal(await fs.readFile(path.join(folder, 'a.txt'), 'utf8'), 'a by codex\n');
  await discard(repo.top, 21);
  assert.ok(!existsSync(path.dirname(c.dir)), 'copies removed');
  assert.deepEqual({head: await g(['rev-parse', 'HEAD']), config: await config(), configFile: await fs.readFile(path.join(folder, '.git', 'config'), 'utf8')}, before, 'HEAD and the project’s Git config unchanged');
  assert.equal((await git(['config', '--global', '--get', 'core.longpaths'], {cwd: folder, allowFail: true})).stdout, '', 'global config unchanged');
});

// A copy's `preparing` / `ready` markers sit next to it in the task's folder.
const marker = (dir, state) => path.join(path.dirname(dir), '.' + path.basename(dir) + '.' + state);

test('an interrupted or unconfirmed copy is never deleted, reset or reused: kept with its markers and reported; Git-removed failures retry; complete copies keep their work', {skip: !has && 'git missing'}, async () => {
  await isolate();
  const folder = await tmp('retry');
  const g = args => git(['-c', 'user.name=U', '-c', 'user.email=u@x', ...args], {cwd: folder});
  await g(['init', '-q']);
  await fs.writeFile(path.join(folder, 'a.txt'), 'a\n'); await fs.writeFile(path.join(folder, 'b.txt'), 'b\n');
  await fs.writeFile(path.join(folder, 'run.sh'), 'echo hi\n');
  // Executable in the commit and on disk before the baseline: baseline() runs `git add -A`, which reads the mode
  // from disk on macOS and Linux (and keeps the index's on Windows, where there is no executable bit on disk).
  if (process.platform !== 'win32') await fs.chmod(path.join(folder, 'run.sh'), 0o755);
  await g(['add', '-A']); await g(['update-index', '--chmod=+x', 'run.sh']); await g(['commit', '-qm', 'first']);
  const repo = await ensureRepo(folder);
  const base = await baseline(repo, 22);
  assert.match(await g(['ls-tree', base.commit, 'run.sh']), /^100755 /, 'the baseline keeps run.sh executable');
  const clean = async dir => (await git(['status', '--porcelain', '--untracked-files=all'], {cwd: dir})) === '';

  // A failed `git worktree add` that Git cleaned up itself (here: a start that does not exist, like the
  // "Filename too long" failure) leaves no copy and no marker, and the retry makes a complete copy.
  await assert.rejects(addWorktree(repo, 22, 'codex', 'f'.repeat(40)), /git worktree add/);
  const x = await addWorktree(repo, 22, 'codex', base.commit);
  assert.ok(!x.reused && await clean(x.dir) && existsSync(marker(x.dir, 'ready')) && !existsSync(marker(x.dir, 'preparing')), 'the retry made a complete copy');

  // Interrupted: Relay started the copy and never marked it complete. Whatever it holds, even nothing changed,
  // it is kept as it is (same files, same branch, same commit, index, markers) and the retry stops with its location.
  const c = await addWorktree(repo, 22, 'claude', base.commit);
  const wg = args => git(['-c', 'user.name=U', '-c', 'user.email=u@x', ...args], {cwd: c.dir});
  await fs.rm(marker(c.dir, 'ready'));
  const started = JSON.stringify({branch: c.branch, start: base.commit});
  await fs.writeFile(marker(c.dir, 'preparing'), started);
  const state = async () => ({head: await wg(['rev-parse', 'HEAD']), branch: await wg(['rev-parse', '--abbrev-ref', 'HEAD']), status: await wg(['status', '--porcelain', '--untracked-files=all', '--ignored']), staged: await wg(['diff', '--cached', '--name-status'])});
  const kept = async (why, check = async () => {}) => {
    const before = await state();
    const err = await addWorktree(repo, 22, 'claude', base.commit).catch(e => e);
    assert.ok(err instanceof Error, why + ': rejected');
    assert.match(err.message, /never finished[\s\S]*kept it as it is/, why);
    assert.ok(err.message.includes(c.dir), why + ': the error names the copy');
    assert.deepEqual(await state(), before, why + ': branch, commit, files and index unchanged');
    assert.equal(await fs.readFile(marker(c.dir, 'preparing'), 'utf8'), started, why + ': marker unchanged');
    assert.ok(!existsSync(marker(c.dir, 'ready')), why + ': not marked complete');
    await check();
  };
  const undo = async () => { await wg(['reset', '-q', '--hard', base.commit]); await wg(['clean', '-qfdx']); };
  const ino = (await fs.stat(path.join(c.dir, 'a.txt'))).ino;
  await kept('nothing changed', async () => assert.equal((await fs.stat(path.join(c.dir, 'a.txt'))).ino, ino, 'the same file, not a fresh checkout'));
  const edits = [
    ['missing file', () => fs.rm(path.join(c.dir, 'b.txt')), async () => assert.ok(!existsSync(path.join(c.dir, 'b.txt')), 'not brought back')],
    ['modified file', () => fs.writeFile(path.join(c.dir, 'a.txt'), 'edit\n'), 'a.txt', 'edit\n'],
    ['staged change', async () => { await fs.writeFile(path.join(c.dir, 'a.txt'), 'staged\n'); await wg(['add', 'a.txt']); }, 'a.txt', 'staged\n'],
    ['untracked file', async () => { await fs.mkdir(path.join(c.dir, 'new')); await fs.writeFile(path.join(c.dir, 'new', 'n.txt'), 'n\n'); }, 'new/n.txt', 'n\n'],
    ['ignored file', async () => { await fs.writeFile(path.join(c.dir, '.gitignore'), 'secret.env\n'); await fs.writeFile(path.join(c.dir, 'secret.env'), 'KEY=1\n'); }, 'secret.env', 'KEY=1\n'],
    ['shortened file', () => fs.writeFile(path.join(c.dir, 'a.txt'), 'a'), 'a.txt', 'a'],
    ['emptied file', () => fs.writeFile(path.join(c.dir, 'a.txt'), ''), 'a.txt', ''],
    ['line-ending edit', () => fs.writeFile(path.join(c.dir, 'a.txt'), 'a\r\n'), 'a.txt', 'a\r\n'],
    ['another branch', () => wg(['switch', '-q', '-c', 'mine']), async () => assert.equal(await wg(['rev-parse', '--abbrev-ref', 'HEAD']), 'mine\n')],
    ['new commit', async () => { await fs.writeFile(path.join(c.dir, 'a.txt'), 'committed\n'); await wg(['commit', '-qam', 'user commit']); }, async () => assert.match(await wg(['log', '-1', '--format=%s']), /user commit/)],
  ];
  if (process.platform !== 'win32') edits.push(
    ['chmod -x', () => fs.chmod(path.join(c.dir, 'run.sh'), 0o644), async () => assert.ok(!((await fs.stat(path.join(c.dir, 'run.sh'))).mode & 0o100), 'the -x survives')],
    ['chmod +x', () => fs.chmod(path.join(c.dir, 'a.txt'), 0o755), async () => assert.ok((await fs.stat(path.join(c.dir, 'a.txt'))).mode & 0o100, 'the +x survives')]);
  for (const [why, edit, file, content] of edits) {
    await edit();
    await kept(why, typeof file === 'function' ? file : async () => assert.equal(await fs.readFile(path.join(c.dir, file), 'utf8'), content, why + ': the work survives'));
    await wg(['switch', '-q', c.branch]).catch(() => {});
    await undo();
    if (process.platform !== 'win32') { await fs.chmod(path.join(c.dir, 'a.txt'), 0o644); await fs.chmod(path.join(c.dir, 'run.sh'), 0o755); }
  }
  // Any marker content, even an empty or unreadable one, keeps it too.
  for (const m of ['{}', 'not json']) {
    await fs.writeFile(marker(c.dir, 'preparing'), m);
    await assert.rejects(addWorktree(repo, 22, 'claude', base.commit), /never finished[\s\S]*kept it as it is/, 'marker ' + m);
  }
  await fs.writeFile(marker(c.dir, 'preparing'), started);
  // A folder that is not a copy at all, and an empty one, with a `preparing` marker: kept too.
  const stray = path.join(path.dirname(c.dir), 'stray');
  await fs.mkdir(stray); await fs.writeFile(path.join(stray, 'notes.txt'), 'mine\n');
  await fs.writeFile(marker(stray, 'preparing'), JSON.stringify({branch: 'relay/22/stray', start: base.commit}));
  await assert.rejects(addWorktree(repo, 22, 'stray', base.commit), /never finished[\s\S]*kept it as it is/);
  assert.equal(await fs.readFile(path.join(stray, 'notes.txt'), 'utf8'), 'mine\n');
  await fs.rm(path.join(stray, 'notes.txt'));
  await assert.rejects(addWorktree(repo, 22, 'stray', base.commit), /kept it as it is/);
  assert.ok(existsSync(stray), 'the empty folder is kept');

  // Complete: an agent's work in it is kept and the copy reused.
  await fs.rm(marker(c.dir, 'preparing'));
  await fs.writeFile(marker(c.dir, 'ready'), started);
  await fs.writeFile(path.join(c.dir, 'a.txt'), 'agent work\n');
  assert.equal((await addWorktree(repo, 22, 'claude', base.commit)).reused, true);
  assert.equal(await fs.readFile(path.join(c.dir, 'a.txt'), 'utf8'), 'agent work\n');

  // No markers (a copy from before them) with changes: kept as it is, and the reason is given.
  await fs.rm(marker(c.dir, 'ready'));
  await assert.rejects(addWorktree(repo, 22, 'claude', base.commit), /differs from the task’s starting point[\s\S]*kept it as it is/);
  assert.equal(await fs.readFile(path.join(c.dir, 'a.txt'), 'utf8'), 'agent work\n', 'work kept');
  assert.ok(!existsSync(marker(c.dir, 'ready')));
  // No markers and exactly the starting point: reused, and now marked complete.
  await fs.rm(marker(x.dir, 'ready'));
  assert.equal((await addWorktree(repo, 22, 'codex', base.commit)).reused, true);
  assert.ok(existsSync(marker(x.dir, 'ready')));

  // The merge copy: a complete one is reused and reset by mergeAll. Without a valid completion record it is kept
  // and reported, changed or not (mergeAll would reset it, and a clean `git status` does not prove it unchanged).
  await fs.writeFile(marker(c.dir, 'ready'), started);
  const cw = await commitWork(c, base.commit, 'claude');
  assert.equal(cw.files.length, 1);
  const first = await mergeAll(repo, 22, base.commit, [c.branch]);
  await fs.writeFile(path.join(first.merge.dir, 'b.txt'), 'leftover\n');
  const merged = await mergeAll(repo, 22, base.commit, [c.branch]);
  assert.equal(merged.ok, true);
  assert.equal(await fs.readFile(path.join(merged.merge.dir, 'b.txt'), 'utf8'), 'b\n', 'a complete merge copy is reset');
  await fs.rm(marker(merged.merge.dir, 'ready'));
  await fs.writeFile(path.join(merged.merge.dir, 'b.txt'), 'leftover\n');
  await assert.rejects(mergeAll(repo, 22, base.commit, [c.branch]), /has no valid record that its setup finished[\s\S]*kept it as it is/);
  assert.equal(await fs.readFile(path.join(merged.merge.dir, 'b.txt'), 'utf8'), 'leftover\n', 'an unconfirmed merge copy keeps its changes');
  assert.ok(!existsSync(marker(merged.merge.dir, 'ready')), 'and is not marked complete');
  const mg = args => git(args, {cwd: merged.merge.dir});
  // Unmarked and exactly the starting point: still kept, since only a completion record vouches for it.
  await fs.writeFile(path.join(merged.merge.dir, 'b.txt'), 'b\n');
  assert.equal(await mg(['status', '--porcelain', '--untracked-files=all']), '');
  await assert.rejects(mergeAll(repo, 22, base.commit, [c.branch]), /has no valid record that its setup finished[\s\S]*kept it as it is/);
  assert.ok(!existsSync(marker(merged.merge.dir, 'ready')), 'an unmarked merge copy is not marked complete');
  // A clean filter hides an edit from `git status`: the edit survives and the copy is not marked complete.
  await g(['config', 'filter.hide.clean', 'sed -e s/x/b/']);
  await fs.writeFile(path.join(folder, '.git', 'info', 'attributes'), 'b.txt filter=hide\n');
  // Same size as 'b\n', so Git compares (filtered) content instead of reporting the size change.
  await fs.writeFile(path.join(merged.merge.dir, 'b.txt'), 'x\n');
  assert.equal(await mg(['status', '--porcelain', '--untracked-files=all']), '', 'the filter hides the edit from git status');
  await assert.rejects(mergeAll(repo, 22, base.commit, [c.branch]), /has no valid record[\s\S]*kept it as it is/);
  assert.equal(await fs.readFile(path.join(merged.merge.dir, 'b.txt'), 'utf8'), 'x\n', 'the hidden edit survives');
  assert.ok(!existsSync(marker(merged.merge.dir, 'ready')), 'and the copy is not marked complete');
  // A completion record for another branch does not vouch for it either.
  await fs.writeFile(marker(merged.merge.dir, 'ready'), JSON.stringify({branch: 'relay/22/other', start: base.commit}));
  await assert.rejects(mergeAll(repo, 22, base.commit, [c.branch]), /has no valid record[\s\S]*kept it as it is/);
  assert.equal(await fs.readFile(path.join(merged.merge.dir, 'b.txt'), 'utf8'), 'x\n', 'still kept');
  await fs.rm(path.join(folder, '.git', 'info', 'attributes')); await g(['config', '--unset', 'filter.hide.clean']);
  await fs.writeFile(marker(merged.merge.dir, 'ready'), JSON.stringify({branch: merged.merge.branch, start: base.commit}));

  // An agent's branch that moved on while its copy is gone is not reset to the start by `worktree add -B`.
  const moved = (await g(['rev-parse', c.branch])).trim();
  assert.notEqual(moved, base.commit);
  await git(['worktree', 'remove', '--force', c.dir], {cwd: folder});
  await fs.rm(marker(c.dir, 'ready'));
  await assert.rejects(addWorktree(repo, 22, 'claude', base.commit), /has moved on[\s\S]*did not reset it/);
  assert.equal((await g(['rev-parse', c.branch])).trim(), moved, 'the branch keeps its commit');
  assert.ok(!existsSync(c.dir) && !existsSync(marker(c.dir, 'preparing')), 'nothing started');

  await discard(repo.top, 22);
  assert.ok(!existsSync(path.dirname(c.dir)), 'copies and markers removed');
  assert.equal((await g(['status', '--porcelain'])), '', 'the user’s folder is unchanged');
});

test('a failed setup that leaves a copy behind keeps it with its marker, whatever it holds, and says where it is', {skip: !has && 'git missing'}, async () => {
  await isolate();
  const folder = await tmp('failhook');
  const g = args => git(['-c', 'user.name=U', '-c', 'user.email=u@x', ...args], {cwd: folder});
  await g(['init', '-q']);
  await fs.writeFile(path.join(folder, 'a.txt'), 'a\n');
  await g(['add', '-A']); await g(['commit', '-qm', 'first']);
  const repo = await ensureRepo(folder);
  const base = await baseline(repo, 31);
  // `git worktree add` fails when its post-checkout hook fails, after the checkout itself finished, and Git
  // leaves the copy. The hook stands in for anything that leaves a copy behind (a hook, or a timeout).
  const hook = path.join((await g(['rev-parse', '--path-format=absolute', '--git-path', 'hooks'])).trim(), 'post-checkout');
  await fs.mkdir(path.dirname(hook), {recursive: true});
  // Git skips a hook that isn't executable on macOS and Linux, so set the mode explicitly (the `mode` option of
  // writeFile only applies when the file is created, and the umask can strip bits). Windows ignores it.
  const failing = async body => {
    await fs.writeFile(hook, '#!/bin/sh\n' + body + '\nexit 1\n');
    await fs.chmod(hook, 0o755);
  };
  for (const [who, body, file, content, stale] of [
    ['codex', '', 'a.txt', 'a\n'], // nothing but checkout output: still kept, Relay does not judge
    ['claude', 'printf "hook note\\n" > hook-note.txt', 'hook-note.txt', 'hook note\n'],
    ['stray', 'printf "changed by hook\\n" > a.txt', 'a.txt', 'changed by hook\n'],
    // A completed copy removed by hand leaves its `ready` behind; it must not vouch for the next, failed setup.
    ['late', 'printf "hook note\\n" > hook-note.txt', 'hook-note.txt', 'hook note\n', true],
  ]) {
    if (stale) {
      const done = await addWorktree(repo, 31, who, base.commit);
      await git(['worktree', 'remove', '--force', done.dir], {cwd: folder});
      assert.ok(!existsSync(done.dir) && existsSync(marker(done.dir, 'ready')), who + ': stale ready left behind');
    }
    await failing(body);
    const err = await addWorktree(repo, 31, who, base.commit).catch(e => e);
    await fs.rm(hook);
    assert.ok(err instanceof Error, who + ': rejected');
    assert.match(err.message, /^git worktree add[\s\S]*left behind by the failed setup[\s\S]*kept it as it is/, who);
    const copy = err.message.match(/The copy for \S+ at (.+?) was left/)?.[1];
    assert.ok(copy && inside(worktreeRoot(), copy) && path.basename(copy) === who && existsSync(copy), who + ': the error names the copy');
    assert.equal(await fs.readFile(path.join(copy, file), 'utf8'), content, who + ': the written file survives');
    assert.ok(existsSync(marker(copy, 'preparing')) && !existsSync(marker(copy, 'ready')), who + ': marker kept, not marked complete');
    // The retry keeps it too.
    await assert.rejects(addWorktree(repo, 31, who, base.commit), /never finished[\s\S]*kept it as it is/, who + ': retry');
    assert.equal(await fs.readFile(path.join(copy, file), 'utf8'), content, who + ': survives the retry');
  }
  await discard(repo.top, 31);
  assert.equal(await g(['status', '--porcelain']), '', 'the user’s folder is unchanged');
});

test('a "Filename too long" failure says what to do, names a path only as an example, and hides Relay’s -c settings', () => {
  assert.deepEqual(longPaths, process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []);
  const screenshot = 'error: unable to create file assets/art_direction/chapter01/high-resolution-v3/characters/dante/aerial_armed_00_hd_v1_body.png: Filename too long\nerror: unable to create file assets/x/y.png: Filename too long\nfatal: Could not reset index file to revision';
  const m = gitFailure(['worktree', 'add', '--quiet', '-B', 'relay/1/claude'], screenshot);
  assert.match(m, /^git worktree add --quiet failed: a file path is too long for Windows in Relay’s copy/);
  assert.match(m, /for example `assets\/art_direction\/[^`]*aerial_armed_00_hd_v1_body\.png`/);
  assert.match(m, /RELAY_WORKTREES/);
  assert.doesNotMatch(m, /\d+ (files|paths)/, 'no count from output that may be cut off');
  assert.match(gitFailure(['worktree', 'add'], "fatal: cannot create directory at 'ddd/eee': Filename too long"), /for example `ddd\/eee`/);
  assert.match(gitFailure(['worktree', 'add'], "fatal: '$GIT_DIR' too big"), /^git worktree add failed: the folder for Relay’s copies \(.+\) is too deep[^]*RELAY_WORKTREES/);
  assert.equal(gitFailure(['-c', 'user.name=Relay', '-c', 'commit.gpgsign=false', 'commit-tree', 'abc', '-p', 'HEAD'], 'fatal: bad tree'), 'git commit-tree abc -p failed: fatal: bad tree');
});
