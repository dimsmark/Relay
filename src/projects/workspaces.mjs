// "Build together": Claude and Codex code at the same time, each in its own Git worktree, then review
// each other's changes. Relay merges the reviewed work in a separate merge worktree and copies the
// result into the project folder as ordinary uncommitted edits (covered by the task's restore point).
//
// Rules this module keeps (see test/workspaces.test.mjs):
// - A project without Git gets a local repository (git init). No remote, no upload, no commit on a branch.
// - Relay's exclusions go to .git/info/exclude, never to the project's .gitignore.
// - The baseline is built with a temporary index (GIT_INDEX_FILE), write-tree and commit-tree, and is
//   stored under refs/relay/base/<task>. The user's HEAD, branch, index and stash are not touched.
// - Relay's commits use a command-local identity (-c user.name/-c user.email); global config is not changed.
// - Worktrees live outside the repository (default %LOCALAPPDATA%\Relay\worktrees).
// - On Windows every Git command runs with -c core.longpaths=true (a copy's paths are longer than the project's).
// - A worktree is handed out only after its setup finished (<task folder>/.<who>.ready). Relay never deletes,
//   moves, prunes or resets a copy it finds in place: an interrupted or unconfirmed one is kept and reported.
// - Nothing is applied when any destination file changed since the baseline.
import { execFile } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { skippedFolders } from './snapshots.mjs';

// Relay's own commits: a command-local identity, no signing, and an empty hooks folder so a project's
// commit hooks don't run on Relay's internal commits.
const noHooks = path.join(os.tmpdir(), 'relay-no-hooks');
const identity = ['-c', 'user.name=Relay', '-c', 'user.email=relay@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + noHooks];
// Untracked files over this size are left out of a baseline (an agent's copy of a large binary is rarely
// what the user wants, and Git would store every one of them). The task goes on without them: they are
// listed in the baseline's `skipped`, never staged, and a merge result that writes one is not applied.
export const largeFile = 50 * 1024 * 1024;
export const relayExcludes = [...skippedFolders].filter(n => !['.git', '.hg', '.svn'].includes(n)).map(n => n + '/');

// Windows: Git for Windows refuses paths over 260 characters unless core.longpaths is on. Relay's copies sit
// deeper than the project (…\Relay\worktrees\<repo>\<task>\<agent>\), so a file that fits in the project can
// be too long in a copy. Every Relay Git command turns it on for itself; no config file is changed.
export const longPaths = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];

// The first words of a command for an error message, without its `-c name=value` settings.
const shownCommand = args => { const s = []; for (let i = 0; i < args.length; i++) { if (args[i] === '-c') i++; else s.push(args[i]); } return s.slice(0, 3).join(' '); };
// Git's error text, or a short explanation when Windows refused a path as too long. Git's output can be cut
// off, so it names the first path it reports ("for example") and never a count.
export function gitFailure(args, stderr) {
  const text = String(stderr || '').trim();
  // The copy's own folder too deep for Git (a long RELAY_WORKTREES): long-path support does not lift this.
  if (/'\$GIT_DIR' too big/.test(text)) return 'git ' + shownCommand(args) + ' failed: the folder for Relay’s copies (' + worktreeRoot() + ') is too deep for Git on Windows. Set RELAY_WORKTREES to a shorter folder outside the project (for example C:\\rw), restart Relay and retry. Git said: ' + text.slice(0, 300);
  const line = text.split(/\r?\n/).find(l => /Filename too long/i.test(l));
  if (!line) return 'git ' + shownCommand(args) + ' failed: ' + text.slice(0, 600);
  const where = (line.match(/'([^']+)'/) || line.match(/(?:file|directory|path)\s+(.+?):\s*Filename too long/i))?.[1];
  return 'git ' + shownCommand(args) + ' failed: a file path is too long for Windows in Relay’s copy of the project' + (where ? ' (for example `' + where.slice(0, 300) + '`)' : '') + '. ' +
    'Relay already turns on Git’s long-path support (core.longpaths) for its own commands, so this Git or Windows setup still refused it. ' +
    'Set RELAY_WORKTREES to a short folder outside the project (for example C:\\rw) and restart Relay, or shorten the project’s deepest folders, then retry. ' +
    'Git said: ' + line.trim().slice(0, 300);
}

export function git(args, {cwd, env, input, buffer = false, allowFail = false, timeout = 120000} = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...longPaths, ...args], {cwd, env: {...process.env, GIT_TERMINAL_PROMPT: '0', ...env}, encoding: buffer ? 'buffer' : 'utf8', maxBuffer: 256 * 1024 * 1024, timeout, windowsHide: true},
      (error, stdout, stderr) => {
        if (error && !allowFail) { error.message = gitFailure(args, stderr || error.message); return reject(error); }
        resolve(allowFail ? {ok: !error, code: error ? (error.code ?? 1) : 0, stdout, stderr: String(stderr || '')} : stdout);
      });
    if (input != null) child.stdin.end(input);
  });
}
const out = s => String(s).trim();

let available = null;
export async function gitAvailable() {
  if (available != null) return available;
  const r = await git(['--version'], {allowFail: true}).catch(() => ({ok: false}));
  available = r.ok ? out(r.stdout) : false;
  return available;
}

// The repository a folder belongs to (the folder itself or a parent), or null.
export async function findRepo(folder) {
  const r = await git(['rev-parse', '--show-toplevel', '--show-prefix', '--git-common-dir'], {cwd: folder, allowFail: true});
  if (!r.ok) return null;
  const [top, prefix = '', common] = r.stdout.split(/\r?\n/);
  return {top: path.resolve(top), prefix: prefix.replace(/\/$/, ''), gitDir: path.resolve(folder, common || '.git')};
}

// Adds Relay's exclusions to .git/info/exclude, keeping what is already there.
export async function addExcludes(gitDir) {
  const file = path.join(gitDir, 'info', 'exclude');
  await fs.mkdir(path.dirname(file), {recursive: true});
  const current = existsSync(file) ? await fs.readFile(file, 'utf8') : '';
  const have = new Set(current.split(/\r?\n/).map(l => l.trim()));
  const missing = relayExcludes.filter(e => !have.has(e) && !have.has('/' + e) && !have.has(e.slice(0, -1)));
  if (!missing.length) return false;
  await fs.writeFile(file, current + (current && !current.endsWith('\n') ? '\n' : '') + '# Added by Relay (local only, not shared)\n' + missing.join('\n') + '\n');
  return true;
}

// Reuses the folder's repository (or a parent's); creates a local one when there is none.
// Returns {top, prefix, gitDir, created}.
export async function ensureRepo(folder) {
  if (!await gitAvailable()) throw new Error('Git is not installed. Build together needs Git (https://git-scm.com/downloads). Questions and one-agent-at-a-time work still run without it.');
  let repo = await findRepo(folder);
  let created = false;
  if (!repo) {
    await git(['init', '--quiet'], {cwd: folder});
    repo = await findRepo(folder);
    created = true;
  }
  await addExcludes(repo.gitDir);
  return {...repo, created};
}

const hasHead = async top => (await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {cwd: top, allowFail: true})).ok;

// Untracked files over `largeFile` under `prefix`: not in HEAD, not in the user's index and not ignored.
// `env` points Git at the baseline's temporary index (holding HEAD). Returns [{path, size}], repository-
// relative. A nested repository is listed as a folder and staged as a link, so it is never one of them.
async function largeUntracked(cwd, prefix, env) {
  const list = async e => new Set((await git(['ls-files', '-o', '--exclude-standard', '-z', '--', prefix || '.'], {cwd, env: e})).split('\0').filter(f => f && !f.endsWith('/')));
  const notInHead = await list(env), notInIndex = await list(undefined);
  const found = [];
  for (const f of notInHead) {
    if (!notInIndex.has(f)) continue;
    const s = await fs.lstat(path.join(cwd, f)).catch(() => null);
    if (s?.isFile() && s.size > largeFile) found.push({path: f, size: s.size});
  }
  return found.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

// Records the folder as it is now (tracked edits and new, non-excluded files) as a commit that no branch
// points to. Returns {commit, ref, files, skipped}: `skipped` lists the untracked files over `largeFile`
// ([{path, size}], repository-relative) that were left out before staging, so Git never stored them.
// Tracked files are always taken, whatever their size (their history is in Git already, and leaving one
// out would show the agents an older version).
export async function baseline(repo, task) {
  await fs.mkdir(noHooks, {recursive: true});
  const tmp = path.join(os.tmpdir(), 'relay-index-' + process.pid + '-' + task + '-' + Date.now());
  const specs = tmp + '.pathspec';
  const env = {GIT_INDEX_FILE: tmp};
  const cwd = repo.top;
  try {
    const parent = await hasHead(cwd);
    if (parent) await git(['read-tree', 'HEAD'], {cwd, env});
    const skipped = await largeUntracked(cwd, repo.prefix, env);
    // Pathspecs from a file (NUL-separated): any number of exclusions without a long command line, and
    // `literal` so names with *, ? or [ ] leave out exactly that file.
    await fs.writeFile(specs, [repo.prefix || '.', ...skipped.map(s => ':(exclude,literal)' + s.path)].join('\0') + '\0');
    await git(['add', '-A', '--pathspec-from-file=' + specs, '--pathspec-file-nul'], {cwd, env, timeout: 600000});
    const tree = out(await git(['write-tree'], {cwd, env}));
    const listed = await git(['ls-files', '-s', '-z', '--', repo.prefix || '.'], {cwd, env});
    const files = listed.split('\0').filter(Boolean).length;
    const commit = out(await git([...identity, 'commit-tree', tree, ...(parent ? ['-p', 'HEAD'] : []), '-m', 'Relay baseline for task ' + task], {cwd}));
    const ref = 'refs/relay/base/' + task;
    await git(['update-ref', ref, commit], {cwd});
    return {commit, ref, files, skipped};
  } finally {
    await fs.rm(tmp, {force: true}).catch(() => {});
    await fs.rm(specs, {force: true}).catch(() => {});
  }
}

// Where worktrees go: outside every project. RELAY_WORKTREES overrides it (tests).
export function worktreeRoot() {
  return process.env.RELAY_WORKTREES || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'Relay', 'worktrees');
}
const repoKey = top => createHash('sha1').update(path.resolve(top).toLowerCase()).digest('hex').slice(0, 10);
export const inside = (parent, child) => { const r = path.relative(path.resolve(parent), path.resolve(child)); return r === '' || (!!r && !r.startsWith('..') && !path.isAbsolute(r)); };

// Whether a copy was set up completely: <task folder>/.<who>.preparing is written before `git worktree add`
// and .<who>.ready after it succeeds (outside the copy, so never committed; discard removes them). A copy
// with `preparing` but no `ready` was interrupted (Relay stopped or Git was killed mid-checkout); no agent was
// ever given it, because the copy is handed out only after `ready`.
const markerFile = (dir, state) => path.join(path.dirname(dir), '.' + path.basename(dir) + '.' + state);
async function readMarker(dir, state) { try { return JSON.parse(await fs.readFile(markerFile(dir, state), 'utf8')); } catch { return null; } }
const writeMarker = (dir, state, data) => fs.writeFile(markerFile(dir, state), JSON.stringify({...data, at: Date.now()}) + '\n');
// A copy without markers (made before they existed): exactly `start`, with no change and no new file.
async function untouched(dir, start) {
  const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {cwd: dir, allowFail: true});
  if (!head.ok || out(head.stdout) !== out(await git(['rev-parse', start + '^{commit}'], {cwd: dir}))) return false;
  const status = await git(['status', '--porcelain', '--untracked-files=all', '-z'], {cwd: dir, allowFail: true, timeout: 600000});
  return status.ok && status.stdout === '';
}

// A worktree for one agent (or 'merge'), on branch relay/<task>/<who>, starting at `start`.
// Returns {dir, branch, folder}: folder is the project folder inside the worktree (differs from dir when
// the project is a subfolder of a larger repository).
// Relay never deletes, moves, prunes or resets a copy it finds in place. An existing copy is reused when it
// was set up completely (`ready`), or when it has no markers (made before they existed) and is exactly `start`
// unchanged. Anything else (a copy whose setup was interrupted, one that moved on, a folder Relay cannot
// identify) is kept as it is and the task stops with its location: it may hold work, and only the user can
// tell. When `git worktree add` fails, Git removes the copy it could not finish (as with "Filename too long"),
// so a retry starts clean; whatever a failed setup does leave behind (a timeout, a failing post-checkout hook)
// is kept and reported in the same way. The agents' branch is not moved back to `start` if it has moved on.
// `disposable` copies (merge, recovery) are reused only with a valid `ready` record (their callers reset and
// clean them, and a clean `git status` cannot prove an unmarked one holds no edits: a clean filter can hide
// them); any other one is kept and reported. Only their branch is reset when they are made. An unmarked agent
// copy that looks unchanged is reused but never reset, so nothing in it is overwritten.
export async function addWorktree(repo, task, who, start, {disposable = false} = {}) {
  const dir = path.join(worktreeRoot(), repoKey(repo.top), String(task), who);
  if (inside(repo.top, dir)) throw new Error('The worktree folder ' + dir + ' is inside the project repository. Set RELAY_WORKTREES to a folder outside it.');
  const branch = 'relay/' + task + '/' + who;
  const result = extra => ({dir, branch, folder: repo.prefix ? path.join(dir, repo.prefix) : dir, ...extra});
  const keep = why => 'The copy for ' + who + ' at ' + dir + ' ' + why + ', so Relay kept it as it is (it may hold work) and did not reuse, reset or delete it. Look at it, move anything you need, then discard the task’s copies in Details → Separate copies and retry.';
  if (existsSync(dir)) {
    const ready = await readMarker(dir, 'ready'), preparing = existsSync(markerFile(dir, 'preparing')); // even unreadable, it means started
    const r = await git(['rev-parse', '--abbrev-ref', 'HEAD'], {cwd: dir, allowFail: true});
    const onBranch = r.ok && out(r.stdout) === branch;
    // `preparing` wins over `ready`: a `ready` left from an earlier copy says nothing about this one.
    if (preparing) throw new Error(keep('was started but its setup never finished'));
    if (ready && ready.branch === branch && onBranch) return result({reused: true});
    // A merge or recovery copy is reset (and recovery cleaned) by its caller, so it is reused only with a valid
    // completion record: a clean `git status` does not prove it holds no edits (a clean filter can hide them).
    if (disposable && onBranch) throw new Error(keep('has no valid record that its setup finished'));
    if (onBranch && await untouched(dir, start)) { await writeMarker(dir, 'ready', {branch, start}); return result({reused: true}); }
    if (onBranch) throw new Error(keep('differs from the task’s starting point and Relay cannot confirm it was set up completely'));
    throw new Error('A different worktree already exists at ' + dir + '. Discard it in Details first.');
  }
  // `-B` would move an existing branch back to `start`; an agent's branch that has moved on keeps its commits.
  if (!disposable) {
    const b = await git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch], {cwd: repo.top, allowFail: true});
    const s = await git(['rev-parse', '--verify', '--quiet', start + '^{commit}'], {cwd: repo.top, allowFail: true});
    if (b.ok && s.ok && out(b.stdout) !== out(s.stdout)) throw new Error('Branch ' + branch + ' already exists and has moved on from the task’s starting point, but its copy at ' + dir + ' is gone, so Relay did not reset it (it may hold work). Look at it (for example `git log ' + branch + '`), then discard the task’s copies in Details → Separate copies and retry.');
  }
  await fs.mkdir(path.dirname(dir), {recursive: true});
  // A `ready` left from an earlier copy (removed by hand) must not vouch for this one if it fails.
  await fs.rm(markerFile(dir, 'ready'), {force: true});
  await writeMarker(dir, 'preparing', {branch, start});
  try {
    await git(['worktree', 'add', '--quiet', '-B', branch, dir, start], {cwd: repo.top, timeout: 600000});
  } catch (e) {
    if (existsSync(dir)) { e.message += '\n' + keep('was left behind by the failed setup'); throw e; }
    await fs.rm(markerFile(dir, 'preparing'), {force: true}).catch(() => {});
    throw e;
  }
  await writeMarker(dir, 'ready', {branch, start});
  await fs.rm(markerFile(dir, 'preparing'), {force: true});
  return result();
}

const nameStatus = text => {
  const parts = text.split('\0').filter(Boolean), list = [];
  for (let i = 0; i < parts.length; i += 2) list.push({status: parts[i][0], path: parts[i + 1]});
  return list;
};
export async function changedFiles(top, from, to) {
  return nameStatus(await git(['diff', '--no-renames', '--name-status', '-z', from, to], {cwd: top}));
}

// Commits everything an agent changed in its worktree. Returns {commit, files}.
export async function commitWork(work, base, message) {
  await fs.mkdir(noHooks, {recursive: true});
  await git(['add', '-A', '.'], {cwd: work.dir, timeout: 600000});
  const staged = await git(['diff', '--cached', '--quiet'], {cwd: work.dir, allowFail: true});
  if (!staged.ok) await git([...identity, 'commit', '--quiet', '--no-verify', '-m', message], {cwd: work.dir});
  const commit = out(await git(['rev-parse', 'HEAD'], {cwd: work.dir}));
  return {commit, files: await changedFiles(work.dir, base, commit)};
}

// Unified diff of one agent's work, cut at `limit` characters. truncated tells the reviewer (and the
// record) that the review could not see everything.
export async function diffText(top, base, commit, limit = 60000) {
  const text = await git(['diff', '--no-renames', '--no-color', '-U4', base, commit], {cwd: top});
  return {text: text.slice(0, limit), truncated: text.length > limit, size: text.length};
}

// Paths an assignment owns: a file, or a folder (ending in "/", or any path that is a parent).
export const owns = (paths, file) => paths.some(p => { const q = String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''); return file === q || file.startsWith(q + '/'); });
export function overlap(a = [], b = []) {
  const clean = p => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const hits = [];
  for (const x of a.map(clean)) for (const y of b.map(clean)) if (x === y || x.startsWith(y + '/') || y.startsWith(x + '/')) hits.push(x === y ? x : x + ' / ' + y);
  return hits;
}

// Merges the agents' commits, one after the other, in a merge worktree started at the baseline.
// `prefer`: [{path, branch}] — files both agents changed whose ownership moved to one of them in a later
// decision (pair.mjs ownership()). The owner's version is taken as is; the other agent's earlier change to
// that file is superseded (the owner was asked to reconcile both). Any other overlap is a real conflict.
// Returns {ok, commit, conflicts:[paths], failed:<branch>, handoff}.
// A recovery handoff for this task (handoffRecovery) is applied last: its files take the reviewed version
// already installed in the project folder from another task, so the merged result (and the combined checks)
// holds what the folder holds and the task's own older versions never replace it. Invalid handoff evidence
// throws with the reason instead of merging.
// `resolutions` (merge-resolution.mjs): {path: {blob|null, mode, stages:{1,2,3}, modes:{1,2,3}}}, the user's saved
// answer to an earlier conflict. A resolution is used only while the conflict still has exactly the sides it was
// made for (the same base, ours and theirs blobs and file modes); otherwise the file stays a conflict and is
// reported in `stale`.
export async function mergeAll(repo, task, base, branches, {prefer = [], resolutions = null} = {}) {
  const handoff = await recoveryHandoff(repo.top, task, base);
  await fs.mkdir(noHooks, {recursive: true});
  const merge = await addWorktree(repo, task, 'merge', base, {disposable: true});
  const cwd = merge.dir;
  await git(['merge', '--abort'], {cwd, allowFail: true});
  await git(['reset', '--hard', '--quiet', base], {cwd});
  const take = async list => {
    for (const p of list) {
      const has = (await git(['rev-parse', '--verify', '--quiet', p.branch + ':' + p.path], {cwd, allowFail: true})).ok;
      if (has) await git(['checkout', p.branch, '--', p.path], {cwd});
      else await git(['rm', '-q', '--force', '--ignore-unmatch', '--', p.path], {cwd});
    }
  };
  const handed = handoff ? Object.keys(handoff.files).map(f => ({path: f, branch: handoff.commit})) : [];
  const stale = [], resolved = [];
  for (const branch of branches) {
    const r = await git([...identity, 'merge', '--no-ff', '--no-commit', '--quiet', branch], {cwd, allowFail: true});
    const merging = (await git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], {cwd, allowFail: true})).ok;
    // The handed-off files supersede the task's own versions, so a conflict in them is resolved too.
    await take(merging ? [...prefer, ...handed] : prefer);
    // NUL-delimited, so names Git would quote (non-ASCII, quotes, newlines) stay literal and match the
    // paths merge-resolution.mjs reads from `merge-tree -z` and `ls-files -u -z`.
    const unmerged = async () => [...new Set(String((await git(['diff', '--name-only', '-z', '--diff-filter=U'], {cwd, allowFail: true})).stdout || '').split('\0').filter(Boolean))];
    let conflicts = await unmerged();
    if (conflicts.length && resolutions) {
      for (const file of conflicts) {
        const want = resolutions[file];
        if (!want) continue;
        const seen = await conflictEntries(cwd, file);
        if (JSON.stringify(seen.stages) !== JSON.stringify(want.stages || {}) || JSON.stringify(seen.modes) !== JSON.stringify(want.modes || null)) { stale.push(file); continue; }
        if (want.blob) {
          await git(['update-index', '--cacheinfo', (want.mode || '100644') + ',' + want.blob + ',' + file], {cwd});
          await git(['checkout', '--', file], {cwd});
        } else await git(['rm', '-q', '--force', '--', file], {cwd});
        resolved.push(file);
      }
      conflicts = await unmerged();
    }
    if (conflicts.length || (!r.ok && !merging)) {
      const head = out(await git(['rev-parse', 'HEAD'], {cwd}));
      await git(['merge', '--abort'], {cwd, allowFail: true});
      return {ok: false, conflicts, failed: branch, head, merge, stale, resolved, detail: r.stderr.trim().slice(0, 400)};
    }
    if (merging) await git([...identity, 'commit', '--quiet', '--no-verify', '-m', 'Merge ' + branch], {cwd});
    else if (!(await git(['diff', '--cached', '--quiet'], {cwd, allowFail: true})).ok) await git([...identity, 'commit', '--quiet', '--no-verify', '-m', 'Merge ' + branch], {cwd});
  }
  if (handoff) {
    await take(handed);
    if (!(await git(['diff', '--cached', '--quiet'], {cwd, allowFail: true})).ok)
      await git([...identity, 'commit', '--quiet', '--no-verify', '-m', 'Reviewed recovery files installed from task ' + handoff.from + ' (revision ' + handoff.revision + ')'], {cwd});
  }
  return {ok: true, commit: out(await git(['rev-parse', 'HEAD'], {cwd})), merge, resolved, handoff: handoff ? {from: handoff.from, revision: handoff.revision, files: Object.keys(handoff.files)} : null};
}
// The index entries of one conflicted file during a merge: {1: base blob, 2: ours, 3: theirs}; a side that
// deleted the file has no entry.
export async function conflictStages(cwd, file) { return (await conflictEntries(cwd, file)).stages; }
// The same with each stage's file mode (100644, 100755, 120000 …): {stages:{1,2,3}, modes:{1,2,3}}.
export async function conflictEntries(cwd, file) {
  const r = await git(['ls-files', '-u', '-z', '--', file], {cwd, allowFail: true});
  const stages = {}, modes = {};
  for (const entry of String(r.stdout || '').split('\0').filter(Boolean)) {
    const m = /^(\d{6}) ([0-9a-f]{40,64}) ([123])\t(.*)$/s.exec(entry);
    if (m && m[4] === file) { stages[m[3]] = m[2]; modes[m[3]] = m[1]; }
  }
  return {stages: {1: stages[1] || null, 2: stages[2] || null, 3: stages[3] || null},
    modes: {1: modes[1] || null, 2: modes[2] || null, 3: modes[3] || null}};
}
// Lines `from` added to `file` (against `base`) that are missing from `owner`'s version, for the merge
// message when a transferred file's owner version is taken. Whitespace-insensitive; blank lines ignored.
export async function droppedLines(top, base, from, owner, file) {
  const diff = await git(['diff', '--no-color', '-U0', base, from, '--', file], {cwd: top, allowFail: true});
  const added = String(diff.stdout || '').split(/\r?\n/).filter(l => l.startsWith('+') && !l.startsWith('+++')).map(l => l.slice(1).trim()).filter(Boolean);
  const kept = await git(['show', owner + ':' + file], {cwd: top, allowFail: true});
  const have = new Set(String(kept.ok ? kept.stdout : '').split(/\r?\n/).map(l => l.trim()));
  return added.filter(l => !have.has(l));
}

// The project's own check command, or null. Reads package.json; falls back to node --test for
// dependency-free Node projects with *.test.* files.
export async function checkCommand(folder) {
  let pkg = null;
  try { pkg = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8')); } catch {}
  const deps = pkg && Object.keys({...pkg.dependencies, ...pkg.devDependencies}).length > 0;
  const test = pkg?.scripts?.test;
  if (test && !/no test specified/.test(test)) return {command: 'npm', args: ['test'], label: 'npm test', deps};
  const dir = path.join(folder, 'test');
  const tests = await fs.readdir(dir).catch(() => []);
  if (tests.some(f => /\.test\.(mjs|js|cjs)$/.test(f))) return {command: process.execPath, args: ['--test'], label: 'node --test', deps};
  return null;
}
// Installs dependencies in the merge copy with the project's own lockfile, when it has some and they
// are not there yet. Returns null when nothing was needed, else {ok, label, output}.
export async function prepareDependencies(folder, {signal} = {}) {
  let pkg = null;
  try { pkg = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8')); } catch { return null; }
  if (!Object.keys({...pkg.dependencies, ...pkg.devDependencies}).length || existsSync(path.join(folder, 'node_modules'))) return null;
  const lock = existsSync(path.join(folder, 'package-lock.json'));
  const args = lock ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund'];
  return {...await run('npm', args, folder, {signal, timeout: 900000}), label: 'npm ' + args[0]};
}
export function run(command, args, cwd, {signal, timeout = 900000, env = {}} = {}) {
  return new Promise(resolve => {
    const shell = process.platform === 'win32' && command === 'npm';
    const child = execFile(shell ? 'npm.cmd' : command, args, {cwd, signal, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true, shell, env: {...process.env, ...env}},
      (error, stdout, stderr) => resolve({ok: !error, code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: (String(stdout) + String(stderr)).slice(-20000)}));
    child.stdin?.end();
  });
}

// Hash as Git would store the file (same line-ending filters as `git add`), so a checkout with CRLF
// line endings still matches its baseline blob.
const hashOf = async (top, file) => out(await git(['hash-object', '--', file], {cwd: top}));
const blobOf = async (top, rev, file) => { const r = await git(['rev-parse', '--verify', '--quiet', rev + ':' + file], {cwd: top, allowFail: true}); return r.ok ? out(r.stdout) : null; };

// Which files in the project folder differ from the baseline among `files` (the ones about to be
// written). Returns a list of {path, reason}. With `result`, a file that already matches the merged
// result (for example after a manual install of the same merge) is not a conflict: it is marked
// f.already = true and is not written again.
// `installed`: {path: blob|null} from a manual install of an earlier result of the same task
// (installRecovery): a file still holding what that install wrote is Relay's work, not the user's edit.
export async function destinationConflicts(top, base, files, result = null, installed = null) {
  const conflicts = [];
  for (const f of files) {
    const abs = path.join(top, f.path);
    const expected = await blobOf(top, base, f.path);
    const exists = existsSync(abs);
    if (result) {
      const wanted = await blobOf(top, result, f.path);
      if (wanted ? exists && await hashOf(top, f.path) === wanted : !exists) { f.already = true; continue; }
    }
    if (installed && Object.hasOwn(installed, f.path)) {
      const mine = installed[f.path];
      if (mine ? exists && await hashOf(top, f.path) === mine : !exists) continue;
    }
    if (!expected) { if (exists) conflicts.push({path: f.path, reason: 'a file with this name was created in the project folder meanwhile'}); continue; }
    if (!exists) { conflicts.push({path: f.path, reason: 'deleted in the project folder meanwhile'}); continue; }
    if (await hashOf(top, f.path) !== expected) conflicts.push({path: f.path, reason: 'changed in the project folder meanwhile'});
  }
  return conflicts;
}

// The changed files (from changedFiles) at paths that were left out of the baseline.
export function omittedChanges(files, omitted = []) {
  const set = new Set(omitted.map(o => typeof o === 'string' ? o : o.path));
  return files.map(f => f.path).filter(f => set.has(f));
}
// The complete list of files left out of a task's copies, for the user and the agents when a note cannot name
// them all: <task folder>/omitted-files.txt, next to the agents' worktrees (outside every copy, so it is never
// merged; discard removes it). One line per file: its size in bytes, a tab, its project-relative path.
// `records` is [{path, size}]. Returns the file's path.
export async function writeOmittedManifest(top, task, records) {
  const file = path.join(taskDir(top, task), 'omitted-files.txt');
  const text = '# Files over ' + (largeFile / 1048576) + ' MB, not tracked by Git, left out of the agents’ copies for task ' + task + ' (' + records.length + ').\n'
    + '# Do not create, change or delete files at these paths: Relay will not copy them back.\n'
    + '# size in bytes<TAB>project-relative path (in JSON quotes when the name has a tab, line break or leading quote)\n'
    + records.map(r => r.size + '\t' + (/[\t\r\n]|^"/.test(r.path) ? JSON.stringify(r.path) : r.path) + '\n').join('');
  if (await fs.readFile(file, 'utf8').catch(() => null) !== text) {
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, text);
  }
  return file;
}
export const omittedReason ='left out of the agents’ copies (over ' + (largeFile / 1048576) + ' MB); your file is kept as it is';

// Copies the merged result into the project folder as uncommitted edits. Checks every destination
// first and writes nothing on a conflict. A journal (in the merge worktree) lists the files before any
// write, so an interrupted apply can be seen and finished or undone with the task's restore point.
// Files are copied from the merge worktree's checkout, so they get the same line endings a normal
// checkout in the project would.
// `omitted`: repository-relative paths left out of the baseline (baseline().skipped). The project folder's
// file at such a path is never written or deleted: a result that changes one is not applied at all.
export async function applyToFolder(top, base, result, mergeDir, {omitted = []} = {}) {
  const journalDir = mergeDir;
  const installed = await readInstalled(mergeDir);
  const files = await changedFiles(top, base, result);
  const blocked = omittedChanges(files, omitted);
  if (blocked.length) return {ok: false, conflicts: blocked.map(f => ({path: f, reason: omittedReason, omitted: true})), files};
  const conflicts = await destinationConflicts(top, base, files, result, installed);
  if (conflicts.length) return {ok: false, conflicts, files};
  const journal = path.join(journalDir, 'relay-apply.json');
  await fs.writeFile(journal, JSON.stringify({base, result, files, started: Date.now()}));
  // Re-check right before each write: an editor outside Relay can still change a file meanwhile.
  const written = [];
  for (const f of files) {
    if (f.already) continue;
    const abs = path.join(top, f.path);
    const again = await destinationConflicts(top, base, [f], result, installed);
    if (f.already) continue;
    if (again.length) return {ok: false, conflicts: again, files, written, partial: written.length > 0};
    if (f.status === 'D') await fs.rm(abs, {force: true});
    else {
      await fs.mkdir(path.dirname(abs), {recursive: true});
      await fs.copyFile(path.join(mergeDir, f.path), abs);
    }
    written.push(f.path);
  }
  await fs.rm(journal, {force: true});
  return {ok: true, files, written};
}

// A manual install's record: <task folder>/installed.json next to the merge and recovery copies, {commit, files:{path: blob|null}}.
const installedFile = mergeDir => path.join(path.dirname(mergeDir), 'installed.json');
async function readInstalled(mergeDir) { try { return JSON.parse(await fs.readFile(installedFile(mergeDir), 'utf8')).files || null; } catch { return null; } }

// Removes a task's worktrees, branches and baseline ref. Safe to repeat.
export async function discard(top, task, who = ['claude', 'codex', 'merge', 'recovery']) {
  const removed = [];
  for (const w of who) {
    const dir = path.join(worktreeRoot(), repoKey(top), String(task), w);
    if (existsSync(dir)) { await git(['worktree', 'remove', '--force', dir], {cwd: top, allowFail: true}); await fs.rm(dir, {recursive: true, force: true}).catch(() => {}); removed.push(w); }
    for (const state of ['ready', 'preparing']) await fs.rm(markerFile(dir, state), {force: true}).catch(() => {});
    await git(['branch', '-D', 'relay/' + task + '/' + w], {cwd: top, allowFail: true});
  }
  await git(['update-ref', '-d', 'refs/relay/base/' + task], {cwd: top, allowFail: true});
  await git(['update-ref', '-d', handoffRef(task)], {cwd: top, allowFail: true});
  await git(['worktree', 'prune'], {cwd: top, allowFail: true});
  await fs.rm(path.join(worktreeRoot(), repoKey(top), String(task)), {recursive: true, force: true}).catch(() => {});
  return removed;
}

// ---------------------------------------------------------------------------------------------------
// Recovery-only install, for a Build together task whose fix for its own blocked merge is inside the task
// (task 163: the running Relay cuts off reviews, so it can never complete the review of the change that
// fixes the cut-off). It installs ONLY the review-delivery files (`recoveryFiles`) from one agent's branch,
// never the rest of the task, and only after an independent review of exactly that revision:
//   node src/projects/workspaces.mjs install --folder <project> --task <id>                     (prepare: checks + review pack; Relay may be open)
//   node src/projects/workspaces.mjs install --folder <project> --task <id> --apply --reviewed <revision>
// Prepare builds the recovery copy (baseline + those files) in the task's worktree folder outside the
// project, runs the project's checks there and writes the complete change as review parts small enough to
// paste into a Relay message. Apply refuses unless --reviewed names the revision the parts were made from;
// the reviewer's verdicts themselves are outside this command, so the guide asks for Pass on every part.
// Everything else in the task (both pilots) still goes through Relay's own Merge, which requires complete
// passing reviews. Same rules as Merge: nothing committed; branch, index and stash untouched; nothing
// written if a destination changed since the baseline; previous versions backed up; Relay must be closed.
// Keep legacy paths eligible so recovery records made before the source reorganization still work.
export const recoveryFiles = ['review-material.mjs', 'pair.mjs', 'workspaces.mjs', 'src/projects/review-material.mjs', 'src/workflows/pair.mjs', 'src/projects/workspaces.mjs', 'test/review-material.test.mjs', 'test/review-recovery.test.mjs'];
// A Relay message holds at most 24,000 characters; each pasted part (header + diff) stays under it.
export const pastePartLimit = 18000;
export async function installRecovery({folder, task, from = 'claude', files: wanted = recoveryFiles, apply = false, reviewed = null, relayPort = Number(process.env.RELAY_PORT || 4317), log = () => {}}) {
  const fail = (code, message, extra = {}) => { log('NOT INSTALLED: ' + message); return {ok: false, code, message, ...extra}; };
  if (!/^\d+$/.test(String(task))) return fail(2, 'Give the task number with --task.');
  if (!['claude', 'codex'].includes(from)) return fail(2, '--from must be claude or codex.');
  const repo = await findRepo(folder);
  if (!repo) return fail(2, folder + ' is not inside a Git repository.');
  const baseRef = 'refs/relay/base/' + task;
  const base = await git(['rev-parse', '--verify', '--quiet', baseRef + '^{commit}'], {cwd: repo.top, allowFail: true});
  if (!base.ok) return fail(2, 'Task ' + task + ' has no baseline (' + baseRef + '): its copies were discarded or it is not a Build together task.');
  const baseCommit = out(base.stdout);
  const branch = 'relay/' + task + '/' + from;
  if (!(await git(['rev-parse', '--verify', '--quiet', branch], {cwd: repo.top, allowFail: true})).ok) return fail(2, 'Task ' + task + ' has no branch ' + branch + '.');
  const local = file => repo.prefix ? repo.prefix + '/' + file : file;
  const changed = new Set((await changedFiles(repo.top, baseCommit, branch)).map(f => f.path));
  const subset = wanted.map(local).filter(f => changed.has(f));
  if (!subset.length) return fail(2, branch + ' changes none of the recovery files (' + wanted.join(', ') + ').');
  // The recovery copy: baseline plus exactly those files from the branch, nothing else.
  await fs.mkdir(noHooks, {recursive: true});
  const copy = await addWorktree(repo, task, 'recovery', baseCommit, {disposable: true});
  const cwd = copy.dir;
  await git(['reset', '--hard', '--quiet', baseCommit], {cwd});
  await git(['clean', '-fdq'], {cwd, allowFail: true});
  for (const f of subset) {
    if ((await git(['rev-parse', '--verify', '--quiet', branch + ':' + f], {cwd, allowFail: true})).ok) await git(['checkout', branch, '--', f], {cwd});
    else await git(['rm', '-q', '--force', '--ignore-unmatch', '--', f], {cwd});
  }
  await git([...identity, 'commit', '--quiet', '--no-verify', '-m', 'Recovery files from ' + branch], {cwd});
  const commit = out(await git(['rev-parse', 'HEAD'], {cwd}));
  // The revision is the content (tree) of the recovery copy: the same files always give the same revision,
  // and any change to them after the review gives a different one.
  const revision = out(await git(['rev-parse', 'HEAD^{tree}'], {cwd}));
  log('Recovery files from ' + branch + ' on baseline ' + baseCommit.slice(0, 10) + ': ' + subset.join(', ') + '. Not included: every other file of task ' + task + '.');
  // Review pack: the complete change, in parts that fit a Relay message.
  const rm = await import('./review-material.mjs');
  const material = await rm.reviewMaterial(repo.top, baseCommit, commit, {limit: pastePartLimit});
  const packDir = path.join(path.dirname(copy.dir), 'recovery-review');
  await fs.rm(packDir, {recursive: true, force: true});
  await fs.mkdir(packDir, {recursive: true});
  const pack = [];
  for (const part of material.parts) {
    const name = 'part-' + (part.index + 1) + '-of-' + material.parts.length + '.md';
    const text = ['Please review this change to Relay on its own merits. Report findings and end with one line: "Verdict: Pass", "Verdict: Changes needed" or "Verdict: Could not verify".',
      'It is the recovery-only part of task ' + task + ' (review delivery and merge recovery). Review revision: ' + revision + '.', '',
      rm.partNote(material, part, {author: from === 'claude' ? 'Claude Code' : 'Codex'})].join('\n') + '\n';
    await fs.writeFile(path.join(packDir, name), text);
    pack.push({file: path.join(packDir, name), size: text.length});
  }
  await fs.writeFile(path.join(packDir, 'manifest.json'), JSON.stringify({task: Number(task), branch, base: baseCommit, revision, files: subset, parts: pack.map(p => path.basename(p.file))}, null, 2));
  log('Review revision ' + revision + '. Review pack (' + pack.length + ' part' + (pack.length === 1 ? '' : 's') + '): ' + packDir);
  const deps = await prepareDependencies(cwd);
  if (deps && !deps.ok) return fail(5, '`' + deps.label + '` failed in the recovery copy (exit ' + deps.code + ').', {output: deps.output, revision, pack});
  const check = await checkCommand(repo.prefix ? path.join(cwd, repo.prefix) : cwd);
  let checks = null;
  if (check) {
    log('Running `' + check.label + '` in the recovery copy…');
    const r = await run(check.command, check.args, repo.prefix ? path.join(cwd, repo.prefix) : cwd);
    checks = {command: check.label, ok: r.ok, exit: r.code, output: r.output};
    if (!r.ok) return fail(5, '`' + check.label + '` exited ' + r.code + ' in the recovery copy. Nothing was copied.', {checks, revision, pack});
    log('Checks passed: `' + check.label + '` (exit 0).');
  } else log('No project check found; none ran.');
  const files = await changedFiles(repo.top, baseCommit, commit);
  const conflicts = await destinationConflicts(repo.top, baseCommit, files, commit, await readInstalled(cwd));
  const pending = files.filter(f => !f.already);
  if (conflicts.length) return fail(6, 'These files changed in the folder since the task started: ' + conflicts.map(c => c.path + ' (' + c.reason + ')').join(', ') + '. Nothing was copied.', {conflicts, checks, revision, pack});
  if (!apply) {
    log('Prepared, nothing copied. ' + (pending.length ? 'Would copy ' + pending.length + ' file(s): ' + pending.map(f => f.path).join(', ') + '.' : 'Nothing to copy: the recovery files are already installed.') + (files.length > pending.length ? ' (' + (files.length - pending.length) + ' already match.)' : ''));
    log('Next: have every part reviewed (all "Verdict: Pass"), then run again with --apply --reviewed ' + revision);
    return {ok: true, code: 0, applied: false, files: pending.map(f => f.path), revision, pack, checks};
  }
  const given = String(reviewed || '').trim().toLowerCase();
  if (!given) return fail(7, 'No --reviewed revision. Have every part in ' + packDir + ' reviewed first, then pass --reviewed ' + revision + '.', {revision, pack, checks});
  if (given.length < 12 || !revision.startsWith(given)) return fail(7, 'The reviewed revision ' + given + ' is not the current recovery revision ' + revision + ': the files changed after that review. Have the new parts in ' + packDir + ' reviewed.', {revision, pack, checks});
  if (await portOpen(relayPort)) return fail(3, 'Relay is running on port ' + relayPort + '. Close it (when no task is running), then run this again.', {revision, pack, checks});
  const backup = path.join(worktreeRoot(), repoKey(repo.top), String(task), 'install-backup-' + Date.now());
  for (const f of pending) {
    const abs = path.join(repo.top, f.path);
    if (!existsSync(abs)) continue;
    await fs.mkdir(path.dirname(path.join(backup, f.path)), {recursive: true});
    await fs.copyFile(abs, path.join(backup, f.path));
  }
  const applied = await applyToFolder(repo.top, baseCommit, commit, cwd);
  if (!applied.ok) return fail(6, (applied.partial ? 'Stopped partway; already copied: ' + applied.written.join(', ') + '. Restore them from ' + backup + '. ' : '') + 'Changed meanwhile: ' + applied.conflicts.map(c => c.path).join(', ') + '.', {backup, checks, revision});
  // Relay's own Merge later treats these files as its earlier result, not as the user's edits.
  const record = {commit, revision, reviewed: given, branch, at: Date.now(), files: {...(await readInstalled(cwd) || {})}};
  for (const f of files) record.files[f.path] = await blobOf(repo.top, commit, f.path);
  await fs.writeFile(installedFile(cwd), JSON.stringify(record));
  log('Copied ' + applied.written.length + ' file(s) into ' + repo.top + ' as uncommitted edits: ' + applied.written.join(', ') + '. Backup of the previous versions: ' + backup + '.');
  return {ok: true, code: 0, applied: true, files: applied.written, backup, revision, checks};
}

// ---------------------------------------------------------------------------------------------------
// Recovery handoff: the recovery files were installed from one task (`from`, e.g. 175) and another task
// (`task`, e.g. 163) still has to be merged by Relay. That task's branches hold older versions of the same
// files and its folder holds no install record, so its Merge would either stop on them ("changed in the
// project folder meanwhile") or, if accepted, put the older versions back. The handoff is explicit:
//   node src/projects/workspaces.mjs handoff --folder <project> --from-task 175 --task 163
// It checks the evidence (the source task's install record, its recovery commit and reviewed revision, the
// installed files still in the folder, and that both tasks started from the same versions of those files),
// pins the recovery commit under refs/relay/handoff/<task> and writes <task folder>/recovery-handoff.json.
// mergeAll(task) then takes exactly those files from the pinned commit, so the merged result equals what is
// installed: applyToFolder finds them already in place and writes nothing over them, while any other change
// in the folder (or a later edit of an installed file) still blocks the Merge as before.
const handoffRef = task => 'refs/relay/handoff/' + task;
const taskDir = (top, task) => path.join(worktreeRoot(), repoKey(top), String(task));
const handoffFile = (top, task) => path.join(taskDir(top, task), 'recovery-handoff.json');
export class HandoffError extends Error {}

// Checks a recovery commit against a record {commit, revision, files:{path: blob|null}}; returns the reason it
// does not match, or null.
async function evidenceProblem(top, record, label) {
  if (!record || typeof record !== 'object' || !/^[0-9a-f]{40}$/.test(String(record.commit)) || !/^[0-9a-f]{40}$/.test(String(record.revision)) || !record.files || typeof record.files !== 'object' || !Object.keys(record.files).length)
    return label + ' is incomplete (it needs the recovery commit, the reviewed revision and the installed files).';
  const commit = await git(['rev-parse', '--verify', '--quiet', record.commit + '^{commit}'], {cwd: top, allowFail: true});
  if (!commit.ok) return label + ' names recovery commit ' + record.commit.slice(0, 12) + ', which is not in the repository any more.';
  const tree = out(await git(['rev-parse', record.commit + '^{tree}'], {cwd: top}));
  if (tree !== record.revision) return label + ' says revision ' + record.revision.slice(0, 12) + ', but its recovery commit holds revision ' + tree.slice(0, 12) + '.';
  const allowed = new Set(recoveryFiles);
  for (const [file, blob] of Object.entries(record.files)) {
    if (![...allowed].some(r => file === r || file.endsWith('/' + r))) return label + ' lists ' + file + ', which is not a recovery file.';
    if ((await blobOf(top, record.commit, file)) !== (blob || null)) return label + ' says ' + file + ' was installed as ' + String(blob).slice(0, 12) + ', which is not the reviewed revision\'s version.';
  }
  return null;
}

// The validated handoff for `task`, {from, commit, revision, files}, or null when there is none. Throws
// HandoffError when a handoff exists but its evidence does not hold.
export async function recoveryHandoff(top, task, base = null) {
  let record;
  try { record = JSON.parse(await fs.readFile(handoffFile(top, task), 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new HandoffError('The recovery handoff for task ' + task + ' cannot be read (' + e.message + '). Run the handoff again or delete ' + handoffFile(top, task) + '.');
  }
  const fail = why => new HandoffError('The recovery handoff from task ' + record.from + ' to task ' + task + ' cannot be used: ' + why + ' Nothing was merged. Run `node src/projects/workspaces.mjs handoff --folder <project> --from-task ' + record.from + ' --task ' + task + '` again after checking the install.');
  if (String(record.task) !== String(task)) throw fail('it was made for task ' + record.task + '.');
  if (base && record.base !== base) throw fail('it was made for another starting point of the task (' + String(record.base).slice(0, 12) + ').');
  const pinned = await git(['rev-parse', '--verify', '--quiet', handoffRef(task)], {cwd: top, allowFail: true});
  if (!pinned.ok || out(pinned.stdout) !== record.commit) throw fail(handoffRef(task) + ' does not point to the recovery commit the handoff names.');
  const problem = await evidenceProblem(top, record, 'its record');
  if (problem) throw fail(problem);
  // The reviewed revision the install was approved with must still be recorded and name this revision.
  const reviewed = typeof record.reviewed === 'string' ? record.reviewed.trim().toLowerCase() : '';
  if (!reviewed) throw fail('it records no reviewed revision.');
  if (!/^[0-9a-f]{12,40}$/.test(reviewed) || !record.revision.startsWith(reviewed)) throw fail('its reviewed revision ' + reviewed.slice(0, 40) + ' is not the recovery revision ' + record.revision.slice(0, 12) + '.');
  return {from: record.from, commit: record.commit, revision: record.revision, files: record.files};
}

export async function handoffRecovery({folder, from, task, log = () => {}}) {
  const fail = (code, message, extra = {}) => { log('NO HANDOFF: ' + message); return {ok: false, code, message, ...extra}; };
  if (!/^\d+$/.test(String(task))) return fail(2, 'Give the task to recover with --task.');
  if (!/^\d+$/.test(String(from))) return fail(2, 'Give the task the recovery files were installed from with --from-task.');
  if (String(from) === String(task)) return fail(2, 'The two tasks are the same: a task\'s own install record already counts in its Merge.');
  const repo = await findRepo(folder);
  if (!repo) return fail(2, folder + ' is not inside a Git repository.');
  const target = await git(['rev-parse', '--verify', '--quiet', 'refs/relay/base/' + task + '^{commit}'], {cwd: repo.top, allowFail: true});
  if (!target.ok) return fail(2, 'Task ' + task + ' has no baseline (refs/relay/base/' + task + '): its copies were discarded or it is not a Build together task.');
  const targetBase = out(target.stdout);
  let record;
  try { record = JSON.parse(await fs.readFile(path.join(taskDir(repo.top, from), 'installed.json'), 'utf8')); } catch {
    return fail(8, 'Task ' + from + ' has no install record: the recovery files were not installed from it (run `install --task ' + from + ' --apply --reviewed <revision>` first).');
  }
  const problem = await evidenceProblem(repo.top, record, 'Task ' + from + '\'s install record');
  if (problem) return fail(8, problem);
  const reviewed = String(record.reviewed || '').toLowerCase();
  if (reviewed.length < 12 || !record.revision.startsWith(reviewed)) return fail(8, 'Task ' + from + '\'s install record has no reviewed revision matching ' + record.revision.slice(0, 12) + '.');
  const sourceBase = await git(['rev-parse', '--verify', '--quiet', record.commit + '^'], {cwd: repo.top, allowFail: true});
  if (!sourceBase.ok) return fail(8, 'Task ' + from + '\'s recovery commit has no starting point to compare.');
  const files = Object.keys(record.files);
  for (const f of files) {
    const want = record.files[f];
    const abs = path.join(repo.top, f);
    const there = existsSync(abs) ? await hashOf(repo.top, f) : null;
    if (there !== (want || null)) return fail(6, f + ' in the project folder no longer holds what task ' + from + ' installed (it was ' + (there ? 'changed' : 'deleted') + ' after the install). Nothing was handed off.');
    if ((await blobOf(repo.top, out(sourceBase.stdout), f)) !== (await blobOf(repo.top, targetBase, f)))
      return fail(8, 'Tasks ' + from + ' and ' + task + ' started from different versions of ' + f + ', so the reviewed change does not replace task ' + task + '\'s version of it.');
  }
  await git(['update-ref', handoffRef(task), record.commit], {cwd: repo.top});
  await fs.mkdir(taskDir(repo.top, task), {recursive: true});
  const handoff = {task: Number(task), from: Number(from), base: targetBase, commit: record.commit, revision: record.revision, reviewed, files: record.files, at: Date.now()};
  await fs.writeFile(handoffFile(repo.top, task), JSON.stringify(handoff, null, 2));
  log('Handed off ' + files.length + ' recovery file(s) installed from task ' + from + ' (revision ' + record.revision + ') to task ' + task + ': ' + files.join(', ') + '.');
  log('Task ' + task + '\'s Merge now keeps these installed versions instead of its own older ones; every other file merges and is checked as before.');
  return {ok: true, code: 0, files, revision: record.revision, commit: record.commit};
}

function portOpen(port) {
  return new Promise(resolve => {
    import('node:net').then(({connect}) => {
      const s = connect({port, host: '127.0.0.1'});
      const done = v => { s.destroy(); resolve(v); };
      s.setTimeout(800, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false));
    });
  });
}
if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase() && process.argv[2] === 'install') {
  const args = process.argv.slice(3), value = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  installRecovery({folder: path.resolve(value('--folder') || process.cwd()), task: value('--task'), from: value('--from') || 'claude', apply: args.includes('--apply'), reviewed: value('--reviewed'), log: line => console.log(line)})
    .then(r => { if (r.checks?.output && !r.checks.ok) console.log(r.checks.output.slice(-4000)); process.exitCode = r.code; })
    .catch(e => { console.error('NOT INSTALLED: ' + e.message); process.exitCode = 1; });
}
if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase() && process.argv[2] === 'handoff') {
  const args = process.argv.slice(3), value = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  handoffRecovery({folder: path.resolve(value('--folder') || process.cwd()), from: value('--from-task'), task: value('--task'), log: line => console.log(line)})
    .then(r => { process.exitCode = r.code; })
    .catch(e => { console.error('NO HANDOFF: ' + e.message); process.exitCode = 1; });
}
