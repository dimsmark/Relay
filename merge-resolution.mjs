// Build together: resolve a merge conflict from Details instead of retrying the agents.
//
// When Relay's Merge stage finds that Claude's and Codex's changes conflict, pair.mjs keeps the merge copy and
// records which branch failed and the merge copy's HEAD at that moment. This module:
// - inspect(): shows each conflicting file's three sides (the baseline, the branch already merged, the branch
//   that conflicted) and Git's conflict-marked text, without changing the merge copy (git merge-tree);
// - check(): validates the user's answer for every conflicting file (take Claude's, take Codex's, keep the
//   baseline, or custom text) against the exact conflict it was made for, and previews the result;
// - save(): stores the answer as Git objects plus a record. Nothing is written to the project folder here.
//   The next Merge stage (pair.mjs integrate → workspaces.mjs mergeAll) uses it only while the conflict still
//   has the same three sides, then runs the combined checks and copies into the folder with the usual
//   destination checks, so edits made in the folder meanwhile are never overwritten.
import { createHash } from 'node:crypto';
import { git } from './workspaces.mjs';

const issue = (status, message) => Object.assign(new Error(message), {status});
export const sideLimit = 200000;         // characters of each side shown in Details
export const customLimit = 120000;       // characters of custom text (the request body is limited to 140 KB)
export const fileLimit = 40;             // conflicting files Relay offers to resolve here
const names = {claude: 'Claude Code', codex: 'Codex'};
const markers = /^(<{7}|>{7})( |$)/m;

const local = (prefix, file) => prefix && file.startsWith(prefix + '/') ? file.slice(prefix.length + 1) : file;
const out = s => String(s).trim();

// mode: that stage's file mode. A submodule (gitlink, 160000) records a commit of another repository, which
// usually isn't in this one, so it is shown by its commit id and never read; it can only be chosen as a whole.
async function blobText(cwd, oid, mode) {
  if (!oid) return {exists: false};
  if (mode === '160000') return {exists: true, submodule: true, commit: oid, blob: oid, size: 0, binary: true, text: null, truncated: false};
  const data = await git(['cat-file', 'blob', oid], {cwd, buffer: true});
  const binary = data.subarray(0, 8000).includes(0);
  const text = binary ? null : data.toString('utf8');
  return {exists: true, blob: oid, size: data.length, binary, text: text == null ? null : text.slice(0, sideLimit), truncated: !!text && text.length > sideLimit};
}

// The branch that conflicted and the merge copy's HEAD when it did. Records from before this feature have
// neither: then the conflicting branch is the changed author's branch that HEAD does not contain yet.
async function sidesOf(work) {
  const dir = work.merge?.dir;
  if (!dir) throw issue(409, 'This task has no merge copy any more. Retry the task to merge again.');
  const authors = ['claude', 'codex'].filter(a => work[a]?.branch && work[a]?.files?.length);
  const head = work.merge.head || out(await git(['rev-parse', 'HEAD'], {cwd: dir}).catch(() => { throw issue(409, 'The merge copy is missing. Retry the task to merge again.'); }));
  let theirs = authors.find(a => work[a].branch === work.merge.failed);
  if (!theirs) {
    for (const a of authors) {
      const tip = out(await git(['rev-parse', work[a].branch], {cwd: dir}));
      if (!(await git(['merge-base', '--is-ancestor', tip, head], {cwd: dir, allowFail: true})).ok) { theirs = a; break; }
    }
  }
  if (!theirs) throw issue(409, 'Relay could not tell which copy conflicted. Retry the task to merge again.');
  const ours = authors.find(a => a !== theirs) || null;
  const theirsCommit = out(await git(['rev-parse', work[theirs].branch], {cwd: dir}));
  return {dir, head, theirs, ours, theirsCommit};
}

// Everything Details needs to resolve the conflict. `revision` identifies this exact conflict: an answer
// made for another revision is refused (the work changed since the user looked at it).
export async function inspect(work) {
  if (!['conflict', 'resolved'].includes(work.merge?.state)) throw issue(409, 'This task has no merge conflict to resolve.');
  if (work.base?.discarded) throw issue(409, 'The separate copies were deleted, so this conflict can no longer be resolved here.');
  const {dir, head, theirs, ours, theirsCommit} = await sidesOf(work);
  const r = await git(['merge-tree', '--write-tree', '-z', head, theirsCommit], {cwd: dir, allowFail: true});
  const parts = String(r.stdout || '').split('\0');
  const tree = parts[0];
  const stages = new Map();
  for (const entry of parts.slice(1)) {
    if (!entry) break;
    const m = /^(\d{6}) ([0-9a-f]{40,64}) ([123])\t(.*)$/s.exec(entry);
    if (!m) break;
    if (!stages.has(m[4])) stages.set(m[4], {1: null, 2: null, 3: null, modes: {1: null, 2: null, 3: null}});
    const s = stages.get(m[4]); s[m[3]] = m[2]; s.modes[m[3]] = m[1];
  }
  const recorded = new Set(work.merge.conflicts || []);
  const paths = [...stages.keys()].filter(p => !recorded.size || recorded.has(p)).sort();
  if (!paths.length) throw issue(409, r.ok ? 'These copies merge cleanly now. Retry the merge.' : 'Git reported a conflict Relay cannot show file by file. Retry the task instead.');
  if (paths.length > fileLimit) throw issue(409, paths.length + ' files conflict; Details resolves up to ' + fileLimit + '. Retry the task instead.');
  const files = [];
  for (const p of paths) {
    const s = stages.get(p);
    const merged = await git(['cat-file', '-p', tree + ':' + p], {cwd: dir, allowFail: true});
    const [base, mine, other] = await Promise.all([1, 2, 3].map(n => blobText(dir, s[n], s.modes[n])));
    files.push({path: p, file: local(work.base?.prefix || '', p), stages: {1: s[1], 2: s[2], 3: s[3]}, modes: s.modes,
      sides: {base, [ours || 'merged']: mine, [theirs]: other},
      marked: merged.ok && !base.binary && !mine.binary && !other.binary ? String(merged.stdout).slice(0, sideLimit) : null});
  }
  const commits = {claude: work.claude?.commit || null, codex: work.codex?.commit || null};
  const revision = createHash('sha256').update(JSON.stringify({base: work.base?.commit, head, theirsCommit, commits, files: files.map(f => [f.path, f.stages, f.modes])})).digest('hex').slice(0, 24);
  return {revision, base: work.base?.commit || null, head, ours, theirs, theirsCommit, commits,
    note: (ours ? names[ours] + '’s changes were merged first; ' : '') + names[theirs] + '’s changes conflict with them in these files.', files};
}

// The mode custom text is saved with: the one the user chose (a regular or an executable file), otherwise the
// mode of the version merged first, then the conflicting one, then the original. A symbolic link or submodule
// can't be edited as text, so custom text is refused for those.
const textModes = ['100644', '100755'];
function customMode(f, wanted) {
  if (Object.values(f.modes).some(x => x && !textModes.includes(x))) throw issue(400, f.file + ' is a link or submodule in one version: choose one version instead of editing it.');
  if (wanted != null) {
    if (!textModes.includes(wanted)) throw issue(400, 'Custom text is saved as a regular (100644) or executable (100755) file.');
    return wanted;
  }
  return f.modes[2] || f.modes[3] || f.modes[1] || '100644';
}

// Validates an answer for every conflicting file. input: {revision, files: {path: {choice, text?, mode?}}};
// choice claude|codex (that agent's version, or its deletion), base (the version before both), custom (text, with
// optional mode '100644'|'100755'). Every choice keeps that version's own file mode, so an executable stays one.
export function check(detail, input) {
  if (!input || typeof input !== 'object') throw issue(400, 'Choose how to resolve each file.');
  if (input.revision !== detail.revision) throw issue(409, 'This conflict changed since you opened it. Reload Details and resolve it again.');
  const given = input.files && typeof input.files === 'object' ? input.files : {};
  const known = new Set(detail.files.map(f => f.path));
  const unknown = Object.keys(given).filter(p => !known.has(p));
  if (unknown.length) throw issue(400, 'These files are not part of the conflict: ' + unknown.slice(0, 5).join(', '));
  const missing = detail.files.filter(f => !given[f.path]).map(f => f.file);
  if (missing.length) throw issue(400, 'Choose a resolution for every conflicting file. Still open: ' + missing.slice(0, 10).join(', '));
  const sideOf = {base: 1, [detail.ours || 'merged']: 2, [detail.theirs]: 3};
  return detail.files.map(f => {
    const a = given[f.path];
    const choice = a.choice;
    if (choice === 'custom') {
      const mode = customMode(f, a.mode);
      if (Object.values(f.sides).some(s => s.binary)) throw issue(400, f.file + ' is a binary file: choose one version instead of editing it.');
      if (typeof a.text !== 'string' || a.text.length > customLimit) throw issue(400, 'Custom text for ' + f.file + ' must be up to ' + customLimit.toLocaleString('en-US') + ' characters.');
      if (markers.test(a.text)) throw issue(400, f.file + ' still contains conflict markers (<<<<<<< or >>>>>>>). Remove them before saving.');
      return {path: f.path, file: f.file, choice, text: a.text, mode, deleted: false, size: Buffer.byteLength(a.text), lines: a.text ? a.text.split('\n').length : 0, preview: a.text.slice(0, 4000)};
    }
    if (!Object.hasOwn(sideOf, choice) || choice === 'merged') throw issue(400, 'Choose Claude Code’s version, Codex’s version, the original or your own text for ' + f.file + '.');
    const stage = sideOf[choice];
    const side = stage === 1 ? f.sides.base : stage === 2 ? f.sides[detail.ours || 'merged'] : f.sides[detail.theirs];
    return {path: f.path, file: f.file, choice, blob: f.stages[stage] || null, mode: f.modes[stage] || null, deleted: !side.exists, size: side.size ?? 0,
      lines: side.text ? side.text.split('\n').length : 0, preview: side.binary ? null : (side.text || '').slice(0, 4000)};
  });
}

// Stores custom text as Git blobs (in the repository the copies share) and returns the record pair.mjs saves
// under merge.resolution. The project folder is not touched.
export async function save(work, detail, input) {
  const plan = check(detail, input);
  const files = {};
  for (const p of plan) {
    const f = detail.files.find(x => x.path === p.path);
    let blob = p.blob ?? null;
    if (p.choice === 'custom') blob = out(await git(['hash-object', '-w', '--stdin', '--path=' + p.path], {cwd: work.merge.dir, input: p.text}));
    files[p.path] = {choice: p.choice, blob, mode: blob ? p.mode : null, stages: f.stages, modes: f.modes};
  }
  return {revision: detail.revision, base: detail.base, head: detail.head, theirs: detail.theirs, theirsCommit: detail.theirsCommit, commits: detail.commits, files, at: Date.now()};
}

// Whether a saved resolution still belongs to the current work (both agents' commits and the baseline are the
// ones it was made for). A newer fix makes it stale: the merge then reports the conflict again.
export function current(work) {
  const r = work.merge?.resolution;
  if (!r?.files) return null;
  if (r.base !== work.base?.commit) return null;
  for (const a of ['claude', 'codex']) if ((r.commits?.[a] ?? null) !== (work[a]?.commit ?? null)) return null;
  return r;
}

// What Details shows about a saved resolution (no blob contents).
export function summary(work) {
  const r = work.merge?.resolution;
  if (!r?.files) return null;
  const prefix = work.base?.prefix || '';
  return {at: r.at || null, current: !!current(work), files: Object.entries(r.files).map(([p, f]) => ({path: p, file: local(prefix, p), choice: f.choice, mode: f.mode ?? null}))};
}
