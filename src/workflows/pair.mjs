// "Build together" (route `pair`): stages whose two lanes (Claude Code and Codex) run at the same time,
// and the final Check stage that Relay itself runs. Called by runTask (handoff.mjs) for stages with
// `parallel` or role 'integrate' (or 'check').
//
// Both agents work directly in the project folder, at the same time, each on the files the decision
// assigned to it. Nothing is copied, committed or merged (see "Shared folder" below):
// - Before the first Build, Relay records a starting point: the contents of every assigned file (for the
//   reviews; snapshots.mjs capture) and a fingerprint of the rest of the folder (Git status, or sizes and
//   times without Git). Relay never follows links.
// - After each Build or Fix turn, whether it succeeded or failed, Relay checks the folder. A changed file
//   outside both assignments, or a file the agent edited outside its own files (including one now assigned
//   to the other agent), stops both agents and blocks the task. Nothing is reverted; Retry continues and
//   leaves the files Relay showed as they are.
// - Reviews read the same folder; the diff is taken from the starting point (filesystemReviewMaterial).
// - Check runs the project's build and tests once, after the reviews. When they fail one agent fixes it
//   (Claude Code first, then they take turns), at most 3 attempts per task, then Relay asks the user.
// - Tasks from before this (separate Git copies) cannot continue; their copies can still be discarded.
//
// Per-lane rules:
// - A lane that already finished this stage (in this task's lineage) is not run again: a retry or a
//   resume after a usage limit runs only the lane that didn't finish.
// - Each lane has its own Stop (job.lanes[agent].ctrl); Stop on the task stops both.
// - With a daily spending limit set (job.sequential) the lanes run one after the other.
// - Questions (Build and Fix only): a lane whose reply ends with a relay-questions block (questions.mjs) has
//   not finished. Its folder is checked and its work saved as usual, then its turn is parked ('asked') and
//   the task waits for the user ('asking', with a form) or for direction ('paused': the form is off, the
//   lane's round is spent, or the block can't be read). The other lane finishes its turn first and is not
//   run again; answering through the form (or resuming) runs only the parked lane(s), at the same stage.
//   Direction typed in the composer is not tied to the questions and may change the scope, so it reopens
//   Decide first (handoff.mjs). Answers clarify the work; they never change the rules or permissions below.
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { skipIn, skippedFolders, limits as restoreLimits } from '../projects/snapshots.mjs';
import * as snap from '../projects/snapshots.mjs';
import { buildPrompt, routes, verdict, timeoutsFrom, childTracking } from '../agents/agents.mjs';
import { absoluteAttachment } from '../projects/project-files.mjs';
import { assignments, section } from '../../public/routes.js';
import * as ws from '../projects/workspaces.mjs';
import { projectRelative } from './handoff.mjs';
import * as rm from '../projects/review-material.mjs';
import { readQuestions, questionsEnabled, questionsMarkdown } from './questions.mjs';

const names = {codex: 'Codex', claude: 'Claude Code', relay: 'Relay'};
const other = a => a === 'claude' ? 'codex' : 'claude';
const ports = {claude: '4400–4449', codex: '4450–4499'};
const done = m => m.state === 'done';

// Project-relative path of a repository path ("game/Source/x.cpp" → "Source/x.cpp" when the project is
// the "game" folder of a larger repository).
const local = (prefix, file) => prefix && file.startsWith(prefix + '/') ? file.slice(prefix.length + 1) : file;

export function pairInstruction(stage, agent, ctx = {}) {
  const peer = names[other(agent)];
  switch (stage.role) {
    case 'investigate':
      return ['Investigate the user’s request. ' + peer + ' is investigating the same request at the same time, independently; you will not see its findings until the decision. Inspect the relevant project files yourself. Do not edit files.',
        'Use these headings: "## Findings" (what the relevant code does now, with file paths), "## Suggested approach" (how you would make the change, and which files it touches), "## Risks", and "## Checks" (how to verify the result).'].join('\n');
    case 'assign':
      return ['Claude Code and Codex investigated the request at the same time; both findings are above (one may be missing if it failed and the user continued without it). Record the decision and split the work so both agents can code at the same time in the same project folder, each on its own files. Relay runs the project’s build and tests once, after both have finished and reviewed each other. Use exactly these headings:',
        '## Chosen approach — what will be built and why, reconciling the two investigations (say where they disagreed and what you chose).',
        '## Alternatives considered','## Objections and resolutions — disagreements between the investigations and how you resolved them, or "None".',
        '## Remaining uncertainty','## Next action — what each agent builds.','## Acceptance checks — how the combined result will be verified.',
        'End with one fenced code block labelled relay-assignments containing JSON like {"claude":{"task":"…","paths":["public/app.js","docs/"]},"codex":{"task":"…","paths":["server.mjs"]}}.',
        '"paths" are the project-relative files or folders (a folder ends with "/") that agent may change, including new files it will create. The two lists must not share any file: a file belongs to one agent, so put a shared file (a central stylesheet, a test index) with one of them. Give an agent null instead of an object when the work cannot be split; that agent then only reviews the other’s work.',
        'Follow the user’s constraints over anything the agents proposed. Do not ask the user to approve.'].join('\n');
    case 'pair-build':
      return ['Carry out your assignment from the decision above. The user’s request and constraints take priority.',
        'You are working directly in the user’s project folder: ' + ctx.folder + ' is your working directory. ' + peer + ' is coding its own assignment in the same folder at the same time, on other files.',
        'Only change these files and folders: ' + scopeText(ctx, agent) + '. Do not create, change, delete, move or reformat any other file, including ' + peer + '’s files: Relay checks the folder after your turn and stops both agents if a file outside the assignments changed.',
        sharedRules(agent), askRule(ctx),
        'Report what you changed and anything left undone. Do not claim checks you did not run. ' + peer + ' reviews your changes next.'].join('\n');
    case 'cross-review':
      return ['Review ' + names[ctx.author] + '’s changes. ' + names[ctx.author] + ' coded its assignment directly in the user’s project folder, which is your working directory (' + ctx.folder + '); you can read every file there. Do not edit files, and do not run builds or tests: Relay runs them after the reviews.',
        names[ctx.author] + '’s assignment: ' + (ctx.task || '(see the decision)') + ' — files: ' + scopeText(ctx, ctx.author) + '.',
        'Check the change against the decision, the assignment and the acceptance checks. Treat ' + names[ctx.author] + '’s report as a claim; the diff below is what it actually changed.',
        'Use these headings:','## Findings — numbered problems that must be fixed, each with the file and the required change; or "None".',
        '## Coverage — "Full" if you saw the whole change, otherwise "Partial" and what you could not see.',
        '## Verdict — exactly one of: Pass, Changes needed, Could not verify.'].join('\n');
    case 'pair-fix':
      return [peer + ' reviewed your changes and asked for changes. Fix each item under its Findings in the project folder (' + ctx.folder + '), inspect the current files first (your earlier changes are in place), and stay within your files: ' + scopeText(ctx, agent) + '. ' + peer + ' may be fixing its own files in the same folder at the same time.',
        sharedRules(agent), askRule(ctx),
        'Report what you changed. ' + peer + ' reviews the fix next.'].join('\n');
    case 'test-fix':
      return ['Both agents finished and reviewed each other’s work. Relay then ran the project’s checks (`' + ctx.check + '`) in the project folder (' + ctx.folder + ') and they failed; the output is below. Fix the failure. This is fix attempt ' + ctx.attempt + ' of ' + maxFixes + '.',
        'You are the only agent working now, so you may change any file in either agent’s assignment: ' + (ctx.paths.join(', ') || '(none)') + '. Do not change any other file: Relay checks the folder after your turn and stops if a file outside the assignments changed.',
        'Relay runs the checks again after your turn, so you do not need to run the whole suite; you may run a single failing test to confirm your fix. Do not run Git commands that change anything (add, commit, stash, checkout, reset, restore, clean, switch).',
        'Report the cause of the failure, what you changed, and anything you ran with its actual result.'].join('\n');
  }
  return null;
}
// Rules for every agent that edits the shared project folder.
const sharedRules = agent => ['Do not run builds, tests, installs, formatters or code generators: they write files in the folder ' + names[other(agent)] + ' is working in. Relay runs the project’s build and tests once, after both agents have finished and the reviews are done.',
  'Do not run Git commands that change anything (add, commit, stash, checkout, reset, restore, clean, switch, merge, rebase): the folder is shared and they would change ' + names[other(agent)] + '’s work too. Relay commits nothing; your changes stay in the folder as uncommitted edits.',
  'If you start a server or other service, use a port in ' + ports[agent] + ' so you do not collide with ' + names[other(agent)] + '.'].join('\n');
// Build and Fix: what to do when the assignment can't be finished within these rules. A request for a
// decision or permission is only seen when it is a relay-questions block (ctx.ask: this turn may end with
// one: every Build and Fix lane of a task, including after its question round is spent); a reply without one
// is taken as the lane's finished turn.
const askRule = ctx => ctx.ask
  ? 'If you cannot finish your assignment without a decision only the user can make (including work that needs something these rules forbid, such as a build, a code generator or an editor), finish everything else first, then end your reply with a relay-questions block as described under "Questions for the user". Do not ask in prose and do not report unfinished work as finished: Relay takes a reply without that block as your finished turn and moves on to the reviews. An answer clarifies the work; it never permits a command these rules forbid.'
  : 'If part of your assignment needs something these rules forbid (a build, a code generator, an editor), do not do it and do not ask in prose: finish everything else and report that part as not done, with the exact command it needs and why.';

// Review outcome, treating a partial view as not verified.
export function reviewOutcome(text) {
  const v = verdict(text);
  const coverage = section(text, 'coverage');
  if (v === 'pass' && coverage && /^\W*partial/i.test(coverage.trim())) return 'unverified';
  return v;
}

// Build and Fix lanes stopped by their own questions at this stage ({lanes: Map agent → its 'asked'
// message}), and, while any is, the lanes that finished the stage in the same run (`finished`: not run
// again). A lane is parked when it asked after the stage before last completed, has not finished the stage
// since, and the task has not gone past this stage since it asked (a later run that went on to the reviews
// or Check settled it).
export function parkedLanes(lineage, stage, index, prevDone) {
  const out = {lanes: new Map(), finished: []};
  if (stage.role !== 'pair-build' && stage.role !== 'pair-fix') return out;
  const since = lineage.filter(m => m.step === index && m.id > prevDone);
  const passed = id => lineage.some(m => m.step != null && m.step > index && m.id > id);
  for (const agent of ['claude', 'codex']) {
    const mine = since.filter(m => m.author === agent);
    const asked = mine.filter(m => m.state === 'asked').at(-1);
    if (asked && !mine.some(m => done(m) && m.id > asked.id) && !passed(asked.id)) out.lanes.set(agent, asked);
  }
  if (out.lanes.size) out.finished = ['claude', 'codex'].filter(a => !out.lanes.has(a) && since.some(m => m.author === a && done(m)));
  return out;
}

// Lanes that should run at this stage, with what each one needs. [] means the stage is skipped.
// `parked`: lanes stopped by their own questions at this stage (parkedLanes); they run again whatever their
// saved work says, since they saved it before they finished.
async function lanesFor(store, job, stage, index, root, parked = new Map()) {
  const work = store.pairWork(root);
  const plan = planOf(job, store);
  const both = ['claude', 'codex'];
  switch (stage.role) {
    case 'investigate': return both.map(agent => ({agent}));
    // A lane whose work is already saved (from an earlier attempt) is not built again.
    case 'pair-build': return both.filter(a => plan.assignments?.[a] && (parked.has(a) || !(work[a]?.commit && work[a].plan === plan.message))).map(agent => ({agent}));
    case 'cross-review': {
      // Reviewer = the other agent. Only the parts of the current revision that still need a verdict
      // are reviewed (review-material.mjs): a part already judged is kept, and a part the reviewer
      // could not verify is not asked again in the same task run.
      const list = [];
      for (const author of both) {
        const w = work[author];
        if (!w?.commit || !w.files?.length) continue;
        // A verdict from before review parts existed (no key) still counts when it is Pass or Changes needed.
        if (w.review && !w.review.key && w.review.commit === w.commit && w.review.outcome !== 'unverified') continue;
        const material = work.base?.shared ? await sharedMaterial(work.base, w) : await rm.reviewMaterial(work.base.top, w.base, w.commit);
        if (material.tooLarge) { saveReview(store, root, author, material, w.review?.key === material.key ? w.review : null, {by: other(author)}); continue; }
        const pending = rm.pendingParts(material, w.review, job.id ?? null);
        if (pending.length) list.push({agent: other(author), author, material, pending});
      }
      return list;
    }
    case 'pair-fix': return both.filter(a => parked.has(a) || (work[a]?.review?.outcome === 'changes' && work[a].review.commit === work[a].commit)).map(agent => ({agent}));
  }
  return [];
}

export async function runPairStage(store, job, context) {
  const {session, stages, index, requested} = context;
  const stage = stages[index];
  const root = job.root ?? job.id;
  if (stage.role === 'assign') return null;
  if (stage.role !== 'investigate' && legacyCopies(store.pairWork(root))) return legacyBlock(store, job, stage, index);
  if (stage.role === 'integrate' || stage.role === 'check') return check(store, job, {...context, stage, root});
  // Build needs a usable decision. Without one every later stage would skip and Check would block with
  // nothing to check, so stop here; recovery (storage.mjs) restarts such a task at Decide.
  if (stage.role === 'pair-build') {
    const plan = planOf(job, store);
    if (!plan.assignments) {
      const why = unusableDecision(plan);
      const id = store.startAgent(job.session, 'relay', job.mode, true, null, job.access || 'project', stage.stage, job.id ?? null, index);
      store.finish(id, 'error', why, why);
      return 'error';
    }
  }
  if (stage.role !== 'investigate' && requested === 'read') throw new Error('Build together needs Project edits or Full access: both agents change files.');
  // Lanes that finished this stage since the stage before it last completed are kept.
  const prevDone = Math.max(0, ...context.lineage.filter(m => m.step != null && m.step < index && done(m)).map(m => m.id));
  // (Investigate only: later stages know from the saved work which lanes are still needed. Build and Fix
  // after a question round: parkedLanes.)
  const parked = parkedLanes(context.lineage, stage, index, prevDone);
  const finished = new Set(stage.role === 'investigate' ? context.lineage.filter(m => m.step === index && done(m) && m.id > prevDone).map(m => m.author) : parked.finished);
  const lanes = (await lanesFor(store, job, stage, index, root, parked.lanes)).filter(l => !finished.has(l.agent));
  for (const l of lanes) l.parked = parked.lanes.get(l.agent) || null;
  if ((stage.role === 'pair-build' || stage.role === 'pair-fix') && lanes.length) {
    // No agent edits until the starting point is recorded: a failure here (a link on an assigned path, an
    // unreadable file) stops the stage with the reason.
    try { await prepareShared(store, job, session, root); }
    catch (e) {
      if (job.ctrl.signal.aborted) return 'stopped';
      const id = store.startAgent(job.session, 'relay', job.mode, true, null, job.access || 'project', stage.stage, job.id ?? null, index);
      store.finish(id, 'error', e.message, e.message);
      return 'error';
    }
  }
  if (!lanes.length) {
    if (!finished.size) store.skipStage(job.session, stage.agent, job.mode, stage.stage, job.id ?? null, index, stage.role === 'pair-fix' ? 'No changes requested' : stage.role === 'cross-review' ? 'Nothing new to review (a part that could not be verified is not asked again in the same run)' : 'No assignments');
    return 'next';
  }
  return runLanes(store, job, lanes, {...context, stage});
}

// Runs `lanes` of one stage (both at once, or in turn with job.sequential) and returns the stage outcome.
async function runLanes(store, job, lanes, context) {
  const {session, stage, index} = context;
  const work = store.pairWork(job.root ?? job.id);
  const plan = planOf(job, store);
  job.lanes = {};
  job.scopeStop = null;
  for (const lane of lanes) {
    // Every lane works in (or reads) the project folder itself.
    lane.folder = session.folder;
    lane.ctrl = new AbortController();
    job.lanes[lane.agent] = {agent: lane.agent, phase: 'Waiting', state: 'queued', started: null, folder: lane.folder, author: lane.author || null, ctrl: lane.ctrl};
  }
  const stopAll = () => { for (const l of lanes) l.ctrl.abort(); };
  job.ctrl.signal.addEventListener('abort', stopAll, {once: true});
  job.sequentialNote = job.sequential && lanes.length > 1 ? 'One at a time: a daily spending limit is set (Settings), so the agents take turns.' : null;
  let redirected=false;
  job.steer=()=>{
    if(redirected||job.scopeStop||job.ctrl.signal.aborted||!store.pendingDirections(job.id))return false;
    redirected=true;
    job.phase='Picking up your correction';
    for(const lane of lanes)lane.redirected=true;
    stopAll();
    return true;
  };
  const run = lane => job.scopeStop || redirected ? {agent: lane.agent, state: 'stopped'} : laneTurn(store, job, {...context, lane, plan, work});
  let results;
  try {
    if (job.sequential) { results = []; for (const lane of lanes) results.push(await run(lane)); }
    else results = await Promise.all(lanes.map(run));
  } finally {
    delete job.steer;
    job.ctrl.signal.removeEventListener('abort', stopAll);
  }
  job.lanes = null;
  if (job.ctrl.signal.aborted) return 'stopped';
  // A change outside the assignments stops both agents: the task is blocked, whatever the other lane did.
  if (job.scopeStop || results.some(r => r.state === 'blocked')) { job.scopeStop = null; return 'blocked'; }
  // A lane stopped by its questions: the stage is unfinished, so the task waits for the user ('asking' when a
  // form is open, otherwise 'paused') instead of going on. Every lane that did not finish (asked, held by a
  // limit, failed) runs again when the task continues; the task note says why each one is waiting.
  const asking = results.some(r => r.state === 'asking');
  if (asking || results.some(r => r.state === 'paused')) {
    const notes = results.filter(r => r.state === 'paused' ? r.note : r.state !== 'asking' && r.state !== 'done')
      .map(r => r.state === 'paused' ? r.note : names[r.agent] + (r.held ? ' was held by a usage limit' : ' did not finish its turn (see its message)') + '; it runs again when the task continues.');
    if (notes.length) store.noteTask?.(job.id, notes.join(' '));
    return asking ? 'asking' : 'paused';
  }
  const held = results.find(r => r.held);
  if (held) {
    store.holdTask?.(job.id, {agent: held.agent, model: held.model || null, resetAt: held.resetAt ?? null, stage: stage.stage, step: index, since: Date.now()});
    return 'waiting_limit';
  }
  if (redirected && results.every(r=>['stopped','done','interrupted'].includes(r.state))) return 'steered';
  if (results.some(r => r.state === 'stopped')) return 'stopped';
  if (results.some(r => r.state !== 'done')) return 'error';
  return 'next';
}

// Untracked files over the size limit stay out of the agents' copies (ws.baseline `skipped`).
const megabytes = n => (n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0) + ' MB';
// Every left-out file is in a manifest (ws.writeOmittedManifest: one line per file with its exact size).
// The user's note names the first 10; the agents' note names every file that fits in `agentBudget`
// characters. When either stops short it gives the number left and the manifest's path. Without a manifest
// (it could not be written) the agents' note lists every file, however long that makes it.
const omittedEntry = (s, prefix) => '`' + local(prefix, s.path) + '` (' + megabytes(s.size) + ')';
export const agentBudget = 40000;
function omittedList(skipped, prefix, {count = Infinity, budget = Infinity, manifest = null}) {
  if (!manifest) count = budget = Infinity;
  const shown = [];
  let used = 0;
  for (const s of skipped) {
    const e = omittedEntry(s, prefix);
    if (shown.length >= count || (shown.length && used + e.length + 2 > budget)) break;
    shown.push(e); used += e.length + 2;
  }
  const rest = skipped.length - shown.length;
  return {text: shown.join(', ') + (rest ? ' and ' + rest + ' more' + (manifest ? '. The complete list of all ' + skipped.length + ', with sizes, is in `' + manifest + '`' : '') : ''), rest};
}
export function omittedNote(skipped, prefix = '', manifest = null) {
  const one = skipped.length === 1;
  return (one ? 'This file is' : 'These ' + skipped.length + ' files are') + ' over ' + (ws.largeFile / 1048576) + ' MB and not tracked by Git, so Relay left ' + (one ? 'it' : 'them') + ' out of the agents’ copies: ' + omittedList(skipped, prefix, {count: 10, manifest}).text + '. Your ' + (one ? 'file is' : 'files are') + ' unchanged and nothing from the agents is written over ' + (one ? 'it' : 'them') + '. If the agents need ' + (one ? 'it' : 'them') + ', add ' + (one ? 'it' : 'them') + ' to Git first and start the task again.';
}
// What each agent is told while it works in (or reviews) a copy without those files.
export function omittedForAgent(skipped, prefix = '', manifest = null) {
  if (!skipped?.length) return '';
  const list = omittedList(skipped, prefix, {budget: agentBudget, manifest});
  return 'These files exist in the user’s project folder but were left out of your copy because they are over ' + (ws.largeFile / 1048576) + ' MB and not tracked by Git: ' + list.text + '.' + (list.rest ? ' Read that file before you create, change or delete anything: every path in it counts as listed here.' : manifest ? ' The same list, with exact sizes, is in `' + manifest + '`.' : '') + ' Do not create, change or delete files at these paths: Relay will not copy them back. If a check needs one of them, report that check as blocked by the missing file instead of claiming it passed.';
}
/* ---------- Shared folder ---------- */
// Both agents work in the project folder. The task's starting point (pairWork 'base', shared: true) is:
// - start.json in sharedDir(): `state`, the folder's fingerprint (folderState), and `files`, every assigned
//   file as snapshots.mjs records it (scan with `only`: hash, size, times, type). The contents are kept under
//   snapshots/objects/ in the same folder, for the reviews (review-material.mjs filesystemReviewMaterial).
// - covered: the assigned paths recorded so far (a path a later decision assigns is added before its turn).
// - skipped: assigned files Relay keeps no copy of (too large, or past the snapshot budget); links: assigned
//   entries that are links, which Relay never follows. The user is told about both before the agents start.
// - accepted: files outside the assignments that Relay showed the user when it stopped the task. Retry
//   leaves them as they are and Relay does not stop for them again unless they change.
// - lastStop: {job, files} of the stop that ended the latest run (cleared when the task goes on), for Details.
// pairWork 'check' records the final Check: attempts (fix turns started, at most maxFixes for the task,
// kept across Retry and restarts), runs, and `written`, the files the checks themselves wrote.
export const maxFixes = 3;
// Who fixes failed checks: attempt 1 Claude Code, 2 Codex, 3 Claude Code (`made` = attempts already made).
export const fixerFor = made => made % 2 === 0 ? 'claude' : 'codex';
const legacyCopies = work => !!(work.base && !work.base.shared && (work.base.commit || work.base.top));
const digest = (algo, data) => createHash(algo).update(data).digest('hex');
const posix = file => file.split(path.sep).join('/');
const cleanPath = p => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
// Tooling, dependency and Relay folders (.git, node_modules, .relay, relay-attachments …) are never project work.
const ignored = file => file.split('/').some(s => skippedFolders.has(s));
const fingerprint = stat => stat ? stat.size + ':' + Math.round(stat.mtimeMs) : 'gone';
// The fingerprint of one folder entry, read with lstat so a link is never followed: a file by size and time,
// a link (a Windows junction too) by its target, so adding, retargeting or removing one is a change; any
// other special entry by its type.
async function entryPrint(full) {
  const stat = await fs.lstat(full).catch(() => null);
  if (!stat) return 'gone';
  if (stat.isSymbolicLink()) return 'link:' + await fs.readlink(full).catch(() => '?');
  if (stat.isFile()) return fingerprint(stat);
  if (stat.isDirectory()) return 'dir';
  return 'special:' + (stat.isFIFO() ? 'fifo' : stat.isSocket() ? 'socket' : 'device');
}
const unchanged = mode => mode === 'git' ? 'clean' : 'gone';
// Paths compare as the file system does: without case on Windows and macOS.
const fold = process.platform === 'win32' || process.platform === 'darwin' ? s => String(s).toLowerCase() : s => String(s);
const within = (paths, file) => ws.owns((paths || []).map(fold), fold(file));
// Whether `file` is one an agent may change, for its scope {paths, except} (ownedScope).
const permitted = (scope, file) => within(scope.paths, file) && !within(scope.except, file);
// A file neither agent may change.
const unowned = (own, file) => classify(own, 'claude', file) === 'outside' && classify(own, 'codex', file) === 'outside';

// Where a task's starting point is kept: outside the project, next to Relay's copies folder.
export function sharedDir(folder, root) {
  const key = digest('sha1', path.resolve(folder).toLowerCase()).slice(0, 10);
  return path.join(path.dirname(ws.worktreeRoot()), 'shared', key, String(root));
}

// A fingerprint of the project folder: {file: "size:mtime" or "gone"}. With Git ('git' mode) only the files
// Git reports as changed, deleted or untracked are listed, so a large project is not read file by file; a
// file not listed matches the last commit ("clean"). Files Git ignores (.env.local, build output) are listed
// too: an agent may not change those either. Without Git ('files' mode) every file is listed. Links and other
// special entries are listed without being followed (entryPrint).
// Relay's own and tooling folders are left out (see `ignored`), and so are an engine's cache and build
// folders next to its project file (snapshots.mjs skipIn: Saved, Intermediate … beside a .uproject), as the
// restore points leave them out.
// The links and other special entries (not regular files or folders) in the project, by fingerprint, found
// by listing folders without following links; tooling and engine cache folders are left out.
async function specialEntries(folder) {
  const out = {};
  async function walk(dir) {
    let entries;
    try { entries = await fs.readdir(dir, {withFileTypes: true}); } catch { return; }
    const skip = skipIn(entries);
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) { if (!skippedFolders.has(e.name) && !skip(e.name)) await walk(full); continue; }
      if (e.isFile()) continue;
      const file = posix(path.relative(folder, full));
      if (!ignored(file)) out[file] = await entryPrint(full);
    }
  }
  await walk(folder);
  return out;
}
export async function folderState(folder, base) {
  const out = {};
  if (base.mode === 'git') {
    // Git need not list the skipped folders at all: tooling folders at any depth, engine folders at the top.
    let top = [];
    try { top = await fs.readdir(folder, {withFileTypes: true}); } catch {}
    const skipTop = skipIn(top);
    const excludes = [...[...skippedFolders].flatMap(name => [':(exclude,glob)' + name + '/**', ':(exclude,glob)**/' + name + '/**']),
      ...top.filter(e => e.isDirectory() && !skippedFolders.has(e.name) && skipTop(e.name)).map(e => ':(exclude,literal)' + e.name)];
    const r = await ws.git(['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=traditional', '--', '.', ...excludes], {cwd: folder, allowFail: true, timeout: 600000});
    if (!r.ok) throw new Error('Relay could not read the project’s Git status to check which files changed: ' + String(r.stderr).trim().slice(0, 300));
    const entries = String(r.stdout).split('\0'), listed = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.length < 4) continue;
      listed.push(e.slice(3));
      // A rename or copy is followed by its source path.
      if (/[RC]/.test(e.slice(0, 2))) listed.push(entries[++i] || '');
    }
    const prefix = base.prefix ? base.prefix + '/' : '';
    // Engine folders deeper down (a .uproject in a subfolder) are skipped as the files-mode walk skips them.
    const skips = new Map();
    const skipFor = async dir => {
      if (!skips.has(dir)) skips.set(dir, fs.readdir(path.join(folder, ...dir.split('/').filter(Boolean)), {withFileTypes: true}).then(skipIn, () => () => false));
      return skips.get(dir);
    };
    const engineSkipped = async file => {
      const parts = file.split('/');
      for (let i = 0; i < parts.length - 1; i++) if ((await skipFor(parts.slice(0, i).join('/')))(parts[i])) return true;
      return false;
    };
    // Git doesn't report every link (a Windows junction looks like a folder to it, and it lists the files
    // behind one): links and other special entries are found by listing folders (no file is read or
    // stat-ed), and what Git lists behind a link is reported as the link.
    const special = await specialEntries(folder);
    Object.assign(out, special);
    const links = Object.keys(special).map(l => fold(l) + '/');
    for (const p of listed) {
      if (!p || (prefix && !p.startsWith(prefix))) continue;
      const file = p.slice(prefix.length).replace(/\/$/, '');
      if (!file || Object.hasOwn(out, file) || links.some(l => fold(file).startsWith(l)) || ignored(file) || await engineSkipped(file)) continue;
      out[file] = await entryPrint(path.join(folder, ...file.split('/')));
    }
    return out;
  }
  async function walk(dir) {
    let entries;
    try { entries = await fs.readdir(dir, {withFileTypes: true}); } catch { return; }
    const skip = skipIn(entries);
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) { if (!skip(e.name)) await walk(full); continue; }
      const file = posix(path.relative(folder, full));
      if (!ignored(file)) out[file] = await entryPrint(full);
    }
  }
  await walk(folder);
  return out;
}
// Files whose fingerprint differs between two folder states.
export function changedSince(before, after, mode) {
  const none = unchanged(mode);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(f => (before[f] ?? none) !== (after[f] ?? none)).sort();
}

// The task's own snapshot store (snapshots.mjs), kept in its starting-point folder, apart from Undo's.
const snapshotsIn = dir => snap.createSnapshots(dir, {});
const objectsIn = dir => hash => snapshotsIn(dir).readObject(hash);
// The assigned files under `paths` (minus `except`), recorded by snapshots.mjs, with a copy of each file's
// contents kept in `dir`. Returns {files, skipped: [{path, size}] (no copy kept: over the size limit or the
// snapshot budget), links: [path] (links and other entries that are not regular files)}.
// Relay never follows a link: an assigned path that passes through a link (or through a file) fails the
// capture with an error naming it, so nothing outside the project is read; a link inside an assigned folder
// is recorded as a link, without contents, and reported (`links`).
async function captureScope(folder, dir, paths, except = []) {
  const only = [...new Set(paths.map(cleanPath).filter(Boolean))];
  if (!only.length) return {files: {}, skipped: [], links: []};
  let shot;
  try { shot = await snapshotsIn(dir).capture(folder, {only}); }
  catch (e) { throw new Error('Relay could not record the assigned files (' + e.message + '), so it can’t check or review the agents’ changes. Nothing in your folder was changed.'); }
  const files = {};
  for (const [file, entry] of Object.entries(shot.files)) if (!ignored(file) && !within(except, file)) files[file] = entry;
  const kind = entry => entry.type || 'file';
  return {files,
    skipped: Object.entries(files).filter(([, e]) => kind(e) === 'file' && !e.hash).map(([file, e]) => ({path: file, size: e.size})),
    links: Object.entries(files).filter(([, e]) => kind(e) !== 'file').map(([file]) => file)};
}

const startFile = dir => path.join(dir, 'start.json');
async function readStart(base) {
  try { return JSON.parse(await fs.readFile(startFile(base.dir), 'utf8')); }
  catch { throw new Error('Relay’s record of this task’s starting point (' + base.dir + ') is missing, so it can’t check or review the agents’ changes. Start a new task; your files are as the agents left them.'); }
}
async function writeStart(dir, data) {
  await fs.mkdir(dir, {recursive: true});
  const temp = startFile(dir) + '.' + process.pid + '.tmp';
  await fs.writeFile(temp, JSON.stringify(data));
  await fs.rename(temp, startFile(dir));
}

// Told once, before the agents start: assigned files Undo and the reviews can't cover, and assigned links.
export function uncoveredNote(skipped = [], links = []) {
  const list = (items, show) => items.slice(0, 10).map(show).join(', ') + (items.length > 10 ? ' and ' + (items.length - 10) + ' more' : '');
  const out = [];
  if (skipped.length) {
    const one = skipped.length === 1;
    out.push((one ? 'This assigned file is' : 'These ' + skipped.length + ' assigned files are') + ' too large for Relay to keep a copy of (over ' + Math.round(restoreLimits.fileSize / 1048576) + ' MB, or past the ' + Math.round(restoreLimits.total / 1073741824) + ' GB snapshot budget): ' + list(skipped, s => '`' + s.path + '` (' + megabytes(s.size) + ')') +
      '. If an agent changes ' + (one ? 'it' : 'them') + ', Undo can’t put ' + (one ? 'it' : 'them') + ' back and the reviews can’t verify the change. Back ' + (one ? 'it' : 'them') + ' up now if you may need the current version.');
  }
  if (links.length) {
    const one = links.length === 1;
    out.push((one ? 'This assigned entry is a link' : 'These ' + links.length + ' assigned entries are links') + ' (a symbolic link or junction) or another special file: ' + list(links, f => '`' + f + '`') +
      '. Relay never follows links, so a change made through ' + (one ? 'it' : 'them') + ' is not checked, reviewed or undone by Relay, and may land outside your project.');
  }
  return out.join('\n');
}

// Before agents edit (Build, Fix, Check): the starting point, recorded once per task (paths assigned by a
// later decision are added before their first turn), and this run's restore point for the assigned paths
// (job.scopedRestorePoint, set by the server: see restorePointFor).
async function prepareShared(store, job, session, root) {
  const folder = session.folder;
  const own = ownership(job, store);
  const paths = [...new Set([...own.earlier.claude, ...own.earlier.codex].map(cleanPath))].filter(Boolean);
  let base = store.pairWork(root).base;
  if (!base?.shared) {
    job.phase = 'Recording the starting point';
    const repo = await ws.gitAvailable() ? await ws.findRepo(folder).catch(() => null) : null;
    const dir = sharedDir(folder, root);
    base = {shared: true, folder, dir, mode: repo ? 'git' : 'files', prefix: repo?.prefix || '', covered: paths, skipped: [], links: [], at: Date.now()};
    const state = await folderState(folder, base);
    const scope = await captureScope(folder, dir, paths);
    await writeStart(dir, {state, files: scope.files});
    base.skipped = scope.skipped; base.links = scope.links;
    store.savePairWork(root, 'base', base);
    if (scope.skipped.length || scope.links.length) store.relayNote?.(job.session, job.id ?? null, null, 'Note', uncoveredNote(scope.skipped, scope.links));
  } else {
    const missing = paths.filter(p => !within(base.covered || [], p));
    if (missing.length) {
      job.phase = 'Recording the starting point';
      const start = await readStart(base);
      const scope = await captureScope(folder, base.dir, missing);
      for (const [file, entry] of Object.entries(scope.files)) if (!start.files[file]) start.files[file] = entry;
      await writeStart(base.dir, start);
      const added = scope.skipped.filter(s => !(base.skipped || []).some(k => k.path === s.path));
      const links = scope.links.filter(l => !(base.links || []).includes(l));
      base = {...base, covered: [...(base.covered || []), ...missing], skipped: [...(base.skipped || []), ...added], links: [...(base.links || []), ...links]};
      store.savePairWork(root, 'base', {covered: base.covered, skipped: base.skipped, links: base.links});
      if (added.length || links.length) store.relayNote?.(job.session, job.id ?? null, null, 'Note', uncoveredNote(added, links));
    }
    await settleBetweenRuns(store, job, base);
  }
  // The task goes on: the stop that ended the last run is no longer the current state.
  if (base.lastStop) { store.savePairWork(root, 'base', {lastStop: null}); base = {...base, lastStop: null}; }
  if (job.scopedRestorePoint && paths.length) {
    await Promise.resolve().then(() => job.scopedRestorePoint(paths)).catch(error => store.relayNote?.(job.session, job.id ?? null, null, 'Note',
      'Relay could not save a restore point for the assigned files (' + error.message + '), so Undo may not cover this run.'));
  }
  job.phase = 'Starting';
  return base;
}

// One agent's work as it is in the folder now, against the starting point: {commit, changes, snapshot}.
// `snapshot` holds the before and after records of the changed files only ({before, after}: {file: entry}),
// so the review material can be rebuilt exactly after a restart; `commit` is its content revision
// (filesystemReviewMaterial), so the reviews of earlier work are kept exactly while it is unchanged.
async function revisionOf(store, job, base, agent) {
  const start = await readStart(base);
  const scope = ownedScope(job, store, agent);
  const now = await captureScope(base.folder, base.dir, scope.paths, scope.except);
  const before = {files: Object.fromEntries(Object.entries(start.files).filter(([file]) => permitted(scope, file)))};
  const changes = snap.snapshotChanges(before, now);
  const pick = files => Object.fromEntries(changes.filter(c => Object.hasOwn(files, c.path)).map(c => [c.path, files[c.path]]));
  const snapshot = {before: pick(before.files), after: pick(now.files)};
  const material = await sharedMaterial(base, {snapshot});
  return {commit: material.commit, changes, snapshot};
}

// Files that changed since the starting point and belong to neither agent, except those Relay accounts for:
// files its own checks wrote (unchanged since), and files it already showed the user in an earlier run of
// the task (unchanged since).
async function strayFiles(store, job, base, now) {
  const start = await readStart(base);
  const own = ownership(job, store);
  const none = unchanged(base.mode);
  const written = store.pairWork(job.root ?? job.id).check?.written || {};
  const accepted = base.accepted || {};
  const current = f => now[f] ?? none;
  return changedSince(start.state, now, base.mode).filter(f => unowned(own, f) && written[f] !== current(f) &&
    !(accepted[f] && accepted[f].job !== (job.id ?? null) && accepted[f].fp === current(f)));
}
// Project files an agent's own edit records name (absolute or relative paths), as project paths.
function touchedFiles(lane, folder) {
  return [...new Set((lane.touched || []).map(f => {
    const rel = path.relative(folder, path.resolve(folder, String(f)));
    return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? null : posix(rel);
  }).filter(Boolean))];
}
// Whether an agent's own edit records (the files its edit tools changed) name `file`. Only edit records
// count: a command that merely mentions a file (`cat src/x.js`) proves nothing about who wrote it.
function recorded(records, file) {
  if (!records) return false;
  const f = fold(file);
  return records.some(t => fold(t) === f);
}
// Which changes in the agents' own files Relay can attribute. Only two things stop the task (scopeCheck):
// a change outside both assignments, and an agent's own edit records naming a file it may not change.
// Everything else here is a note, by design (a shared folder has no per-agent isolation, and shell commands
// leave no edit records): a changed file of an agent that isn't working, or of the agent whose turn just
// ended, that the ending turn's edit records don't name is `unrecorded` — shown on the turn's message and in
// Details, not stopped, since Relay can't tell who wrote it. A test fix may change either agent's files, so
// its records cover both. The agent still working is left alone: its own turn's check covers its files.
// Files are accounted for (pairWork base.settled {file: fingerprint}) when this check reports them, when the
// checks wrote them, when Relay showed them to you in a stop, and at the start of each run (between runs
// only you edit).
// Returns {unrecorded: {agent: [file]}, settle: {file: fingerprint}}.
function accountFor(store, job, base, start, now, {agent, records, role}) {
  const root = job.root ?? job.id;
  const work = store.pairWork(root);
  const none = unchanged(base.mode);
  const settled = work.base?.settled || {}, written = work.check?.written || {}, accepted = work.base?.accepted || {};
  const working = a => a !== agent && job.lanes?.[a]?.state === 'running';
  const files = [...new Set([...Object.keys(start.state), ...Object.keys(now)])];
  const unrecorded = {}, settle = {};
  for (const owner of ['claude', 'codex']) {
    if (working(owner)) continue;
    const scope = ownedScope(job, store, owner);
    for (const f of files) {
      if (ignored(f) || !permitted(scope, f)) continue;
      const current = now[f] ?? none;
      if (current === (settled[f] ?? start.state[f] ?? none)) continue;
      settle[f] = current;
      // The ending turn's records naming the other agent's file are a stop (scopeCheck foreign), not a note.
      if (!(written[f] === current || accepted[f]?.fp === current || recorded(records, f))) (unrecorded[owner] ||= []).push(f);
    }
  }
  return {unrecorded, settle};
}
// Saves files as accounted for (accountFor), merged into the latest record (both lanes save).
function settleFiles(store, root, settle) {
  if (!Object.keys(settle).length) return;
  store.savePairWork(root, 'base', {settled: {...(store.pairWork(root).base?.settled || {}), ...settle}});
}
// At the start of a run nobody is working: changes since Relay last accounted for the assigned files are
// yours (a fix by hand before Retry, for example), so they don't stop the agents.
async function settleBetweenRuns(store, job, base) {
  const start = await readStart(base);
  const now = await folderState(base.folder, base);
  const none = unchanged(base.mode), settled = base.settled || {};
  const assigned = [...ownedPaths(job, store, 'claude'), ...ownedPaths(job, store, 'codex')];
  const settle = {};
  for (const f of new Set([...Object.keys(start.state), ...Object.keys(now)])) {
    const current = now[f] ?? none;
    if (!ignored(f) && within(assigned, f) && current !== (settled[f] ?? start.state[f] ?? none)) settle[f] = current;
  }
  settleFiles(store, job.root ?? job.id, settle);
}
// The folder check after an agent's edit turn (whether the turn succeeded or not): {now, outside, foreign,
// unrecorded}. The two stops: outside — changed files that belong to neither agent (strayFiles); foreign —
// files the agent's own edit records name that it may not change (anything outside its ownedScope, including
// files reassigned to the other agent), other than those already in `outside`. A test fix may change either
// agent's files. unrecorded (accountFor) is only noted. A command that mentions a file is not an edit record.
async function scopeCheck(store, job, base, lane, role, folder) {
  const own = ownership(job, store);
  const scope = ownedScope(job, store, lane.agent);
  const touched = touchedFiles(lane, folder);
  const foreign = role === 'test-fix' ? [] : touched.filter(f => !ignored(f) && !permitted(scope, f) && !unowned(own, f));
  const now = await folderState(folder, base);
  const start = await readStart(base);
  const outside = await strayFiles(store, job, base, now);
  const {unrecorded, settle} = accountFor(store, job, base, start, now, {agent: lane.agent, role, records: touched});
  const root = job.root ?? job.id;
  settleFiles(store, root, settle);
  // Changes Relay can't attribute are kept for Details (pairWork base.unrecorded: the latest 200).
  const noted = Object.entries(unrecorded).flatMap(([owner, files]) => files.map(file => ({file, owner, turn: lane.agent, job: job.id ?? null, at: Date.now()})));
  if (noted.length) {
    const previous = (store.pairWork(root).base?.unrecorded || []).filter(u => !noted.some(n => n.file === u.file));
    store.savePairWork(root, 'base', {unrecorded: [...previous, ...noted].slice(-200)});
  }
  return {now, outside, foreign, unrecorded};
}
// The note on a turn's message about changed files its own edit records don't name (scopeCheck unrecorded).
export function unrecordedNote(unrecorded = {}) {
  const files = Object.values(unrecorded).flat();
  if (!files.length) return '';
  const list = files.slice(0, 20).map(f => '`' + f + '`').join(', ') + (files.length > 20 ? ' and ' + (files.length - 20) + ' more' : '');
  return 'Relay note: these assigned files changed during this turn without an edit record naming them: ' + list + '. A shell command or another program wrote them; Relay can’t tell whether it was this agent or the other one. Look at them before relying on the reviews.';
}
// Stops both agents and blocks the task: shows the files, reverts nothing.
function stopForScope(store, job, {stage, index, base, now, outside, foreign, agent}) {
  const root = job.root ?? job.id;
  const none = unchanged(base.mode);
  const accepted = {...(store.pairWork(root).base?.accepted || base.accepted || {})};
  for (const f of outside) accepted[f] = {fp: now[f] ?? none, job: job.id ?? null};
  const assigned = foreign;
  // Shown to you now: the assigned files in this stop are accounted for as they are (Retry goes on).
  settleFiles(store, root, Object.fromEntries(assigned.map(f => [f, now[f] ?? none])));
  const previous = store.pairWork(root).base?.lastStop;
  const files = [...new Set([...(previous?.job === (job.id ?? null) ? previous.files : []), ...outside, ...assigned])];
  store.savePairWork(root, 'base', {accepted, lastStop: {job: job.id ?? null, files}});
  const list = files => files.slice(0, 20).map(f => '`' + f + '`').join(', ') + (files.length > 20 ? ' and ' + (files.length - 20) + ' more' : '');
  const why = [outside.length ? 'Files outside both agents’ assignments changed: ' + list(outside) + '.' : '',
    foreign.length ? names[agent] + ' edited files assigned to ' + names[other(agent)] + ': ' + list(foreign) + '.' : ''].filter(Boolean).join(' ');
  const text = ['Relay stopped both agents. ' + why,
    outside.length ? 'Relay can’t tell which agent, or which other program, changed the files outside the assignments.' : '',
    'Nothing was reverted: every file is as it was when Relay stopped, so a file the other agent was writing may be half-done.',
    'Look at these files, then Retry to continue. Relay leaves them as they are and won’t stop for them again unless they change. To move a file into an agent’s assignment, send a follow-up asking for a new decision, then Retry.'].filter(Boolean).join('\n');
  const id = store.startAgent(job.session, 'relay', job.mode, true, null, job.access || 'project', stage.stage, job.id ?? null, index);
  store.finish(id, 'error', text, 'Stopped: ' + why);
  job.scopeStop = job.scopeStop || why;
  for (const l of Object.values(job.lanes || {})) l.ctrl.abort();
}

// Review material for one agent's saved work in the shared folder (review-material.mjs
// filesystemReviewMaterial over the saved before/after records): {commit, key, manifest, parts, tooLarge}.
// A change whose contents Relay has no copy of (too large) is a part the reviewers cannot verify.
async function sharedMaterial(base, w, {limit = rm.partLimit} = {}) {
  const s = w.snapshot || {before: {}, after: {}};
  return rm.filesystemReviewMaterial({files: s.before}, {files: s.after}, {readObject: objectsIn(base.dir), limit});
}


// A task from before shared-folder Build together (its work is in separate Git copies) can't continue.
function legacyBlock(store, job, stage, index) {
  const id = store.startAgent(job.session, 'relay', job.mode, true, null, job.access || 'project', stage.stage, job.id ?? null, index);
  const text = 'This Build together task was started when the agents worked in separate Git copies. Relay no longer uses copies: both agents now work directly in your folder, so this task can’t continue. Start a new task with the same request. Its copies are still on disk; remove them in Details → Separate copies → Discard. Your project folder was not changed.';
  store.finish(id, 'error', text, 'This task used separate copies, which Relay no longer uses. Start a new task.');
  return 'blocked';
}

// Runs one check command in the folder: {ok, code, output}. Stopping it (or the time limit) ends the whole
// process tree, not just the shell, so no build or test process keeps writing in the folder after Relay has
// recorded what the checks wrote: taskkill /T on Windows (npm runs through cmd.exe there), the process group
// elsewhere.
export function runCheck(command, args, cwd, {signal, timeout = 900000} = {}) {
  return new Promise(resolve => {
    const win = process.platform === 'win32';
    const shell = win && command === 'npm';
    const child = spawn(shell ? 'npm.cmd' : command, args, {cwd, shell, windowsHide: true, detached: !win, stdio: ['ignore', 'pipe', 'pipe']});
    let output = '', ended = false, killed = false;
    const keep = d => { output = (output + d).slice(-40000); };
    child.stdout.on('data', keep); child.stderr.on('data', keep);
    const kill = () => {
      if (ended || killed) return;
      killed = true;
      if (win) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], {windowsHide: true}, () => {});
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } }
    };
    const timer = setTimeout(kill, timeout);
    const onAbort = () => kill();
    signal?.addEventListener('abort', onAbort, {once: true});
    if (signal?.aborted) kill();
    const finish = code => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ok: code === 0 && !killed, code: typeof code === 'number' ? code : 1, output: output.slice(-20000)});
    };
    child.on('error', e => { keep(String(e.message)); finish(1); });
    child.on('close', finish);
  });
}

// The project's build and test commands, in the order Check runs them: package.json's "build" script, then
// the test command (workspaces.mjs checkCommand: the "test" script, or node --test for a test folder).
export async function checkCommands(folder) {
  let pkg = null;
  try { pkg = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8')); } catch {}
  const list = [];
  const build = pkg?.scripts?.build;
  if (typeof build === 'string' && build.trim()) list.push({command: 'npm', args: ['run', 'build'], label: 'npm run build'});
  const test = await ws.checkCommand(folder);
  if (test) list.push(test);
  return list;
}

// Check (the last stage, run by Relay): the reviews must have passed; then the project's build and tests
// (checkCommands) run once in the folder, in order, stopping at the first that fails. When one fails, one
// agent fixes it (fixerFor), the checks run again, at most maxFixes fix turns per task; after that the task
// is blocked with the last output. Retry then runs the checks once more without a fix turn (the user may
// have fixed it by hand).
async function check(store, job, context) {
  const {session, index, stage, root} = context;
  const folder = session.folder;
  const fixTurn = {...stage, role: 'test-fix', planning: false, parallel: undefined};
  let id = null, lines = [];
  const open = phase => { id = store.startAgent(job.session, 'relay', job.mode, true, null, job.access || 'project', stage.stage, job.id ?? null, index); lines = []; job.agent = 'relay'; job.phase = phase; store.progress(id, '', phase); };
  const close = (state, why = null) => { store.finish(id, state, lines.join('\n'), why); id = null; };
  const quoted = labels => labels.map(l => '`' + l + '`').join(', ');
  try {
    open('Checking reviews');
    let work = store.pairWork(root);
    const authors = ['claude', 'codex'].filter(a => work[a]?.commit);
    if (!work.base?.shared || !authors.length) {
      const plan = planOf(job, store);
      const why = plan.assignments ? 'There is nothing to check: no agent saved changes.' : unusableDecision(plan);
      lines.push(why); close('error', why); return 'blocked';
    }
    const changed = authors.filter(a => work[a].files?.length);
    if (!changed.length) { lines.push('Neither agent changed any files, so Relay ran no checks.'); close('done'); return 'next'; }
    const problems = changed.map(a => ({a, r: rm.reviewState(work[a], names)})).filter(x => x.r.state !== 'pass').map(x => names[x.a] + '’s work: ' + x.r.text);
    if (problems.length) { lines.push('Relay did not run the checks:', ...problems.map(p => '- ' + p)); close('error', 'Checks not run: ' + problems.join(' ')); return 'blocked'; }
    lines.push('Reviews: ' + changed.map(a => names[work[a].review.by] + ' passed ' + names[a] + '’s changes').join('; ') + '.');
    const base = await prepareShared(store, job, session, root);
    job.agent = 'relay'; job.phase = 'Checking the folder';
    const stray = await strayFiles(store, job, base, await folderState(folder, base));
    if (stray.length) {
      close('done');
      stopForScope(store, job, {stage, index, base, now: await folderState(folder, base), outside: stray, foreign: [], agent: 'claude'});
      job.scopeStop = null;
      return 'blocked';
    }
    for (;;) {
      job.ctrl.signal.throwIfAborted();
      work = store.pairWork(root);
      const state = {attempts: 0, runs: [], written: {}, ...work.check};
      const commands = await checkCommands(folder);
      if (!commands.length) {
        lines.push('No build or test command was found (no "build" or "test" script in package.json and no test folder), so Relay ran no build or tests.', 'The changes are in your folder as uncommitted edits; nothing was committed.');
        store.savePairWork(root, 'check', {state: 'none', command: null, output: null, at: Date.now()});
        close('done');
        await fs.rm(base.dir, {recursive: true, force: true}).catch(() => {});
        return 'next';
      }
      const before = await folderState(folder, base);
      const passed = [], runs = [];
      let failed = null;
      // Files the checks wrote are Relay's, not an agent's: they don't stop the task later. They are saved
      // however the run ends (passed, failed, stopped or an error), before the outcome goes on.
      const account = async () => {
        const after = await folderState(folder, base);
        const wrote = changedSince(before, after, base.mode);
        const written = {...state.written};
        for (const f of wrote) written[f] = after[f] ?? unchanged(base.mode);
        store.savePairWork(root, 'check', {written, runs: [...state.runs, ...runs].slice(-20)});
        return wrote;
      };
      try {
        for (const command of commands) {
          job.phase = 'Running ' + command.label;
          store.progress(id, lines.join('\n'), job.phase);
          const result = await runCheck(command.command, command.args, folder, {signal: job.ctrl.signal});
          job.ctrl.signal.throwIfAborted();
          runs.push({at: Date.now(), job: job.id ?? null, command: command.label, ok: result.ok, exit: result.code});
          if (!result.ok) { failed = {label: command.label, ...result}; break; }
          passed.push(command.label);
        }
      } catch (e) {
        // Stopped or failed to start: the original error goes on even if the folder can't be read now.
        await account().catch(() => {});
        throw e;
      }
      const wrote = await account();
      store.savePairWork(root, 'check', {state: failed ? 'failed' : 'passed',
        command: commands.map(c => c.label).join(' && '), output: failed ? failed.output.slice(-8000) : null});
      store.evidence?.(id, {checks: runs.map(r => ({command: r.command, ok: r.ok, exit: r.exit}))});
      const wroteNote = wrote.length ? ' The checks wrote ' + wrote.length + ' file' + (wrote.length === 1 ? '' : 's') + ' in your folder (for example `' + wrote[0] + '`).' : '';
      if (!failed) {
        lines.push('Checks passed: ' + passed.map(l => '`' + l + '` (exit 0)').join(', ') + ' in your folder.' + wroteNote, 'The changes are in your folder as uncommitted edits; nothing was committed. Undo this task to reverse them.');
        close('done');
        await fs.rm(base.dir, {recursive: true, force: true}).catch(() => {});
        return 'next';
      }
      const failure = 'Checks failed: `' + failed.label + '` exited ' + failed.code + ' in your folder.' + (passed.length ? ' (' + quoted(passed) + ' passed first.)' : '') +
        (commands.length > passed.length + 1 ? ' ' + quoted(commands.slice(passed.length + 1).map(c => c.label)) + ' did not run.' : '') + wroteNote;
      const output = ['```', failed.output.slice(-4000), '```'];
      if (state.attempts >= maxFixes) {
        lines.push(failure, ...output,
          'The agents used all ' + maxFixes + ' fix attempts for this task. Your folder has the changes as they are now; nothing was reverted. Fix it yourself and Retry to run the checks again, or start a new task.');
        close('error', 'Checks still fail after ' + maxFixes + ' fix attempts: `' + failed.label + '` exited ' + failed.code + '.');
        return 'blocked';
      }
      const fixer = fixerFor(state.attempts);
      const attempt = state.attempts + 1;
      store.savePairWork(root, 'check', {attempts: attempt, fixer, state: 'fixing'});
      lines.push(failure, ...output, names[fixer] + ' fixes it (attempt ' + attempt + ' of ' + maxFixes + '); Relay then runs the checks again.');
      close('done');
      const outcome = await runLanes(store, job, [{agent: fixer, check: failed.label, attempt, failure: failed.output.slice(-12000)}], {...context, stage: fixTurn});
      if (outcome !== 'next') return outcome;
      open('Checking again');
    }
  } catch (e) {
    const stopped = job.ctrl.signal.aborted;
    if (id != null) close(stopped ? 'stopped' : 'error', stopped ? 'Stopped by you.' : e.message);
    else if (!stopped) { open('Failed'); close('error', e.message); }
    return stopped ? 'stopped' : 'error';
  }
}

// The restore point of a task that may edit files (server.mjs executeJob). `plan` is the project's restore
// plan ({on, setting, auto, …}). Build together always gets one that covers only the assigned files and
// folders, taken just before the agents first edit (prepareShared calls job.scopedRestorePoint), so Undo
// never includes your own edits elsewhere or files the checks write; other routes get the whole project when
// plan.on. Nothing when restore points are turned off for the project.
// Returns {kind: 'scoped'|'whole'|'off', taken()} — finish the snapshot after the task only when taken().
export async function restorePointFor(job, {plan, folder, snapshots, store}) {
  let taken = false;
  const off = () => store.skipSnapshot(job.id, job.session, job.projectId, folder, {off: true, auto: !!plan.auto, git: !!plan.git, reason: plan.reason, at: Date.now()});
  if (plan.setting === 'off' || (!plan.on && job.mode !== 'pair')) { off(); return {kind: 'off', taken: () => false}; }
  if (job.mode === 'pair') {
    job.scopedRestorePoint = async paths => {
      if (taken || !paths.length) return false;
      job.phase = 'Saving a restore point for the assigned files';
      try { await snapshots.begin(job, folder, job.projectId, {only: paths}); }
      catch (error) { store.saveSnapshot(job.id, {state: 'failed', changes: []}); throw error; }
      taken = true;
      return true;
    };
    return {kind: 'scoped', taken: () => taken};
  }
  try { await snapshots.begin(job, folder, job.projectId); taken = true; }
  catch (error) { console.error('Restore point:', error.message); store.saveSnapshot(job.id, {state: 'failed', changes: []}); }
  return {kind: 'whole', taken: () => taken};
}


async function laneTurn(store, job, {session, stage, index, lineage, decisions, notes, profile, adapters, requested, lane, plan, work}) {
  const agent = lane.agent, state = job.lanes[agent];
  const root = job.root ?? job.id;
  const configured = {codex: job.settings.codexModel, claude: job.settings.claudeModel}[agent];
  const access = stage.planning ? 'read' : requested;
  const edits = access !== 'read';
  const rates = job.settings.rates?.[agent] || null;
  const held = job.turnBlocked?.(agent, configured, {explicit: false});
  if (held) {
    const blocked = store.startAgent(job.session, agent, job.mode, edits, rates, access, stage.stage, job.id ?? null, index);
    store.finish(blocked, 'held', '', typeof held === 'string' ? held : held.text);
    state.state = 'held';
    return {agent, held: true, resetAt: held.resetAt ?? null, model: configured};
  }
  // Per-lane context.
  const mine = store.pairWork(root)[lane.author || agent] || {};
  const assignment = plan.assignments?.[lane.author || agent] || null;
  // Reviews see everything the author may change in this task (all of its assignments so far).
  // A test fix may change any file of either agent.
  const owned = stage.role === 'test-fix' ? {paths: [...new Set([...ownedPaths(job, store, 'claude'), ...ownedPaths(job, store, 'codex')])], except: []}
    : stage.role === 'cross-review' || stage.role === 'pair-fix' ? ownedScope(job, store, lane.author || agent) : {paths: assignment?.paths || [], except: []};
  // Questions (Build and Fix): one round per lane per run of the stage, counted per agent (storage.mjs
  // questionRounds). Settings → "Agents may ask questions" off: no form, but a request still pauses the task
  // (questions.mjs 'pause'), so a lane that can't finish never reports its turn as finished.
  const asks = (stage.role === 'pair-build' || stage.role === 'pair-fix') && job.id != null && !!store.askQuestions;
  const questionsOn = asks && questionsEnabled(store.settings?.());
  const lastDone = lineage.filter(m => m.step === index && m.author === agent && done(m)).at(-1)?.id || 0;
  const rounds = asks && store.questionRounds ? store.questionRounds(job.id, index, agent).filter(m => m > lastDone).length : 0;
  const canAsk = questionsOn && rounds < 1;
  // A spent round ('blocker') opens no new form, but a remaining blocker still pauses the task: running out
  // of questions never turns an unfinished assignment into a finished lane.
  const questions = !asks ? null : !questionsOn ? 'pause' : canAsk ? 'full' : 'blocker';
  const ctx = {folder: lane.folder, paths: owned.paths, except: owned.except, task: assignment?.task, author: lane.author, check: lane.check, attempt: lane.attempt, ask: !!questions};
  let note = '';
  // Shared-folder work is recorded with project paths; older (copy) records with repository paths.
  const shared = !!store.pairWork(root).base?.shared;
  const prefix = shared ? '' : store.pairWork(root).base?.prefix || '';
  if (stage.role === 'test-fix') note = 'Output of the failed checks (last part):\n```\n' + String(lane.failure || '').replace(/```/g, '`​``') + '\n```';
  if (stage.role === 'pair-fix') {
    // Findings come from the saved review record when it has them: it keeps every part's review, including
    // parts judged in an earlier run of the review (Stop, an error or a restart in between), which the
    // latest review message does not repeat word for word.
    const outstanding = outstandingFindings(mine.review, mine.commit, f => local(prefix, f));
    const review = lineage.filter(m => done(m) && m.author === other(agent) && stages(job)[m.step]?.role === 'cross-review').at(-1);
    if (outstanding) note = 'Review of your changes by ' + names[other(agent)] + ':\n' + outstanding;
    else if (review) note = 'Review of your changes by ' + names[other(agent)] + ':\n' + review.text.slice(0, 60000);
  }
  if (stage.role === 'cross-review' && !shared) {
    const mine = transfers(job, store, store.pairWork(root), prefix).filter(t => t.owner === lane.author && t.from === agent);
    if (mine.length) note = [note, 'These files are ' + names[lane.author] + '’s now, but you changed them under an earlier decision: ' + mine.map(t => t.file).join(', ') + '. Relay merges ' + names[lane.author] + '’s version of them, so check that your earlier changes are kept or deliberately replaced.'].filter(Boolean).join('\n');
  }
  if ((job.kind === 'limit' || job.kind === 'retry') && stage.role !== 'test-fix') note = [note, 'Relay is running this stage again for you only; ' + names[other(agent)] + '’s part of it is kept.'].filter(Boolean).join('\n');
  // This lane stopped at this stage with questions (parkedLanes): it continues where it stopped.
  if (lane.parked) {
    note = [note, job.kind === 'answer'
      ? 'You asked the user questions at this stage (' + stage.stage + ') and Relay paused the task. Their answers are among the user’s messages below (the ones addressed to ' + names[agent] + '). Finish your assignment now using them.'
      : 'You stopped at this stage (' + stage.stage + ') with questions for the user, and the task waited before you finished. Use any direction the user added since; if it does not settle your questions, ' + (questions ? 'ask again or ' : '') + 'state your assumptions and finish your assignment.',
    'Your earlier changes are in place: inspect the current files first and continue from where you stopped; do not redo finished work.' + (job.lanes[other(agent)] ? '' : ' Only you run at this stage now; whatever ' + names[other(agent)] + ' finished is kept.'),
    lane.parked.text?.trim() ? 'What you wrote before asking:\n' + lane.parked.text.slice(-6000) : ''].filter(Boolean).join('\n');
  }
  if (job.sequentialNote) note = [note, job.sequentialNote].join('\n');
  const instruction = pairInstruction(stage, agent, ctx);
  const history = store.messages(job.session);
  const inbox = lineage.filter(m => m.stage === 'Direction');
  const directions = inbox.map(m => m.text);
  const attached = [...new Map([...(job.attachments || []), ...inbox.flatMap(m => m.attachments || [])].map(a => [a.path, a])).values()];
  const images = (await Promise.all(attached.filter(a => a.kind === 'image').map(a => absoluteAttachment(session.folder, a.path).catch(() => null)))).filter(Boolean);
  const promptWith = extra => buildPrompt(agent, history, true, edits, job.mode, instruction, {continuity:store.continuity?.(job.session,root),decisions, notes, profile, note: [extra, note].filter(Boolean).join('\n'), goal: job.text, directions, attachments: attached, questions});
  const prompt = stage.role === 'cross-review' ? null : promptWith('');
  const id = store.startAgent(job.session, agent, job.mode, edits, rates, access, stage.stage, job.id ?? null, index);
  const pending = inbox.filter(m => !m.delivered);
  if (pending.length) store.claimDirections?.(pending.map(m => ({id: m.id, version: m.version ?? 0})), id);
  store.configureRun?.(id, configured, childTracking[agent] ?? null);
  state.state = 'running'; state.started = Date.now(); state.phase = 'Starting'; state.message = id;
  if (!job.agent || !job.lanes[job.agent] || job.lanes[job.agent].state !== 'running') job.agent = agent;
  let partial = '';
  // Edit records for the whole turn. An adapter reports the evidence of one invocation, so a second invocation
  // in the same turn (the questions-block correction below) adds to what the first recorded instead of
  // replacing it: an edit made before the correction still counts for the folder check (scopeCheck).
  let carried = {files: [], checks: []}, recordedSoFar = carried;
  const signal = AbortSignal.any ? AbortSignal.any([job.ctrl.signal, lane.ctrl.signal]) : lane.ctrl.signal;
  const measured=measuredCalls(store,id,rates,{mode:job.mode,stage:stage.stage,step:index});
  const call = text => measured(adapters[agent],{agent, model: configured, folder: lane.folder, prompt: text, edits, access, images, continuation: null,
    onSession: () => {}, signal, timeouts: timeoutsFrom(job.settings),
    // A permission request waits for the user in this lane only; the other lane keeps running.
    permissions: job.permissions ? {broker: job.permissions, meta: {message: id, task: job.id ?? null, session: job.session, project: job.projectId ?? null}} : null,
    onUpdate: (value, phase) => { partial = value; state.phase = phase; job.phase = phase; store.progress(id, value, phase); },
    onEvidence: evidence => {
      const merged = {...evidence, files: [...new Set([...carried.files, ...(evidence?.files || [])])], checks: [...carried.checks, ...(evidence?.checks || [])]};
      recordedSoFar = merged;
      lane.touched = state.touched = merged.files;
      store.evidence?.(id, merged);
    },
    onChildren: list => { for (const c of list) store.saveChild?.(id, c); },
    onActivity: entry => { job.lastEvent = Date.now(); if (entry) { job.activity = job.activity || []; job.activity.push({...entry, text: projectRelative(projectRelative(entry.text, lane.folder), session.folder), message: id, agent}); if (job.activity.length > 80) job.activity.splice(0, job.activity.length - 80); } }},
    {reason:stage.role==='cross-review'?'review-part':undefined});
  // Build, Fix and test-fix turns edit the folder: after each one, whether it succeeded, failed, hit a limit or
  // was stopped, Relay checks the folder (scopeCheck) and stops both agents on a change outside the agents'
  // files (nothing is reverted). The agent's own outcome and error are kept as they were.
  const editTurn = stage.role === 'pair-build' || stage.role === 'pair-fix' || stage.role === 'test-fix';
  // Outside files the stop that is already under way has shown are not reported twice.
  const violation = scoped => {
    const outside = job.scopeStop ? [] : scoped.outside;
    return outside.length || scoped.foreign.length ? {outside, foreign: scoped.foreign} : null;
  };
  let text, failure = null, ask = {found: false};
  try {
    if (stage.role === 'cross-review') {
      const reviewed = await reviewParts(store, job, {root, lane, agent, call, promptWith, id, prefix, state, signal, onText: t => { partial = t; }});
      if (reviewed.error) { store.finish(id, 'error', reviewed.text, reviewed.error); state.state = 'error'; return {agent, state: 'error'}; }
      text = reviewed.text;
    } else text = await call(prompt);
    signal.throwIfAborted();
    // A reply that ends with a questions block (read in every Build and Fix turn, whatever the settings: the
    // agent may write one anyway). An unreadable block gets one correction while the lane may still ask.
    if (asks) {
      ask = readQuestions(text);
      if (ask.found && ask.problem && canAsk) {
        state.phase = 'Fixing its questions';
        store.progress(id, text, state.phase);
        carried = recordedSoFar;
        text = await call(prompt + '\n\nYour previous reply ended with a relay-questions block that Relay could not use because ' + ask.problem + '.\nPrevious reply:\n' + text.slice(0, 8000) +
          '\n\nYour changes from that turn are in place; do not redo them. Reply again in full: either end with one valid relay-questions block, or leave it out and report your finished assignment.');
        signal.throwIfAborted();
        ask = readQuestions(text);
      }
      // The message keeps the reply without the raw block: the questions written out, or what could not be read.
      if (ask.found) text = [ask.body.trim(), ask.questions ? questionsMarkdown(ask.questions)
        : '(Relay could not read the questions block at the end of this reply because ' + ask.problem + ', so no form was shown. Unreadable block: ' + String(ask.raw || '').replace(/\s+/g, ' ').slice(0, 600) + ')'].filter(Boolean).join('\n\n');
    }
  } catch (e) { failure = e; }
  if (failure) {
    const stopped = signal.aborted;
    if (!stopped && failure.providerLimit) store.setProviderLimit?.(agent, {...failure.providerLimit, model: configured || null});
    let scoped = null, unchecked = null;
    if (editTurn) {
      state.phase = 'Checking the folder';
      try { scoped = await scopeCheck(store, job, store.pairWork(root).base, lane, stage.role, session.folder); }
      catch (e) { unchecked = e; }
    }
    const interrupted = stopped && lane.redirected && !job.ctrl.signal.aborted && !job.scopeStop && !unchecked;
    const reason = interrupted ? 'Interrupted for your correction. Changes already made are kept.' : stopped ? (job.scopeStop && !job.ctrl.signal.aborted ? 'Stopped by Relay: ' + job.scopeStop : 'Stopped by you.') : failure.message;
    const note = scoped ? unrecordedNote(scoped.unrecorded) : '';
    store.finish(id, interrupted ? 'interrupted' : stopped ? 'stopped' : 'error', [partial, note].filter(Boolean).join('\n\n'), unchecked ? reason + ' Relay also could not check the folder after this turn: ' + unchecked.message : reason);
    state.state = unchecked ? 'error' : interrupted ? 'interrupted' : stopped ? 'stopped' : 'error';
    const found = scoped && violation(scoped);
    if (found) {
      stopForScope(store, job, {stage, index, base: store.pairWork(root).base, now: scoped.now, ...found, agent});
      return {agent, state: 'blocked'};
    }
    return {agent, state: state.state};
  }
  if (editTurn) {
    state.phase = 'Checking the folder';
    try {
      const base = store.pairWork(root).base;
      const scoped = await scopeCheck(store, job, base, lane, stage.role, session.folder);
      const noted = unrecordedNote(scoped.unrecorded);
      if (noted) text = [text, noted].filter(Boolean).join('\n\n');
      // The agent's work against the starting point, for the reviews (also when it must be shown to you).
      if (stage.role !== 'test-fix') {
        const rev = await revisionOf(store, job, base, agent);
        store.savePairWork(root, agent, {commit: rev.commit, files: rev.changes.map(c => ({path: c.path, status: {added: 'A', modified: 'M', deleted: 'D'}[c.status] || c.status})),
          changes: rev.changes, snapshot: rev.snapshot, outside: [], state: 'saved', saved: Date.now(), plan: plan.message, shared: true});
      }
      const found = violation(scoped);
      if (found) {
        store.finish(id, 'done', text, null);
        store.setProviderLimit?.(agent, null);
        state.state = 'done';
        stopForScope(store, job, {stage, index, base, now: scoped.now, ...found, agent});
        return {agent, state: 'blocked', text};
      }
    } catch (e) {
      store.finish(id, 'error', text, 'Relay could not check the folder after this turn: ' + e.message);
      state.state = 'error';
      return {agent, state: 'error'};
    }
  }
  // Questions: the folder is checked and the work saved (above); the turn is parked, not finished, so the
  // stage does not go on to the reviews. A form only while this lane has its round; otherwise the task
  // pauses with the questions (or the unreadable reply) in the conversation.
  if (ask.found) {
    const form = !!ask.questions && canAsk, name = names[agent];
    store.askQuestions({session: job.session, task: job.id, step: index, agent, message: id, questions: form ? ask.questions : null, text});
    store.setProviderLimit?.(agent, null);
    state.state = form ? 'asking' : 'paused';
    if (form) return {agent, state: 'asking', text};
    const why = !ask.questions ? name + '’s reply at ' + stage.stage + ' ended with a questions block Relay could not read (' + ask.problem + '), so its part of this stage is unfinished.'
      : questionsOn ? name + ' asked for more clarification after its question round at ' + stage.stage + '.'
      : name + ' asked questions at ' + stage.stage + ', but questions are turned off in Relay.';
    return {agent, state: 'paused', text, note: why + ' Its reply is in the conversation: add direction, then resume (Decide checks the assignments against your direction first; Resume without direction lets ' + name + ' continue on its own assumptions).'};
  }
  store.finish(id, 'done', text, null);
  store.setProviderLimit?.(agent, null);
  state.state = 'done';
  return {agent, state: 'done', text};
}
const stages = job => routes[job.mode]?.stages || [];
// The assignments from the latest completed Decide stage of this task. A decision the parser refuses
// (no block, invalid JSON, no work for either agent, shared files) has no assignments; `problem` says why.
export function planOf(job, store) {
  const st = stages(job);
  const lineage = job.id != null && store.lineage ? store.lineage(job.id) : [];
  const decided = lineage.filter(m => done(m) && st[m.step]?.role === 'assign').at(-1);
  const a = decided ? assignments(decided.text) : {found: false};
  const problem = !decided ? 'no Decide stage has completed' : !a.found ? 'it has no fenced relay-assignments block' : a.problem ? 'its relay-assignments block ' + a.problem : null;
  return {assignments: problem ? null : a.value, message: decided?.id ?? null, problem};
}
// What the user sees when the saved decision gives nobody work: only a new Decide can fix it.
export function unusableDecision(plan) {
  return 'Decide produced no usable work assignments (' + plan.problem + '), so Relay cannot continue with this decision. Existing files were left unchanged. Add direction that says what to change, then retry from Decide.';
}

// File ownership across the task's decisions (a re-decide after a blocked merge can reassign files):
// - final: the paths each agent has in the latest decision. The decision parser refuses lists that share a
//   file, so every file has at most one final owner.
// - earlier: every path each agent had in any decision of the task.
export function ownership(job, store) {
  const st = stages(job);
  const lineage = job.id != null && store.lineage ? store.lineage(job.id) : [];
  const decided = lineage.filter(m => done(m) && st[m.step]?.role === 'assign').map(m => assignments(m.text).value).filter(Boolean);
  const latest = decided.at(-1) || {};
  const all = a => [...new Set(decided.flatMap(d => d[a]?.paths || []))];
  return {final: {claude: latest.claude?.paths || [], codex: latest.codex?.paths || []}, earlier: {claude: all('claude'), codex: all('codex')}};
}
// How one changed file of `agent` relates to the ownership:
// 'own' — in its latest assignment; 'earlier' — assigned to it before and to nobody now (its earlier work
// stays valid); 'transferred' — assigned to it before and to the other agent now (no longer its file: an
// edit to it stops the task, as for 'outside'); 'outside' — never its file.
export function classify(own, agent, file) {
  if (within(own.final[agent], file)) return 'own';
  const mine = within(own.earlier[agent], file);
  if (within(own.final[other(agent)], file)) return mine ? 'transferred' : 'outside';
  return mine ? 'earlier' : 'outside';
}
// The files an agent may change now, as {paths, except}: its latest assignment first, then earlier paths
// the other agent does not own as a whole now. A file or folder inside a kept path that the other agent
// owns now is listed under `except` (a folder stays the agent's when only part of it was reassigned).
// A file is permitted exactly when it is under `paths` and not under `except`, which matches classify()
// returning 'own' or 'earlier'.
export function ownedScope(job, store, agent) {
  const own = ownership(job, store);
  const theirs = own.final[other(agent)];
  const paths = [...new Set([...own.final[agent], ...own.earlier[agent].filter(p => !theirs.some(q => within([q], p)))])];
  const except = [...new Set(theirs.filter(q => paths.some(p => within([p], q))))];
  return {paths, except};
}
// Paths shown to an agent as its files (see ownedScope; give its `except` list alongside).
export function ownedPaths(job, store, agent) {
  return ownedScope(job, store, agent).paths;
}
// "a, b" or "a, b — except c (now Codex’s)" for the review and fix instructions.
export function scopeText(scope, owner) {
  const except = scope.except || [];
  return (scope.paths || []).join(', ') + (except.length ? ' — except ' + except.join(', ') + ' (now ' + names[other(owner)] + '’s)' : '');
}
// Files both agents changed whose final owner is one of them while the other changed it under an earlier
// decision. [{path (repository path), file (project path), owner, from}].
export function transfers(job, store, work, prefix = '') {
  const own = ownership(job, store);
  const list = [];
  for (const from of ['claude', 'codex']) {
    const owner = other(from);
    const theirs = new Set((work[owner]?.files || []).map(f => f.path));
    for (const f of work[from]?.files || []) {
      const file = local(prefix, f.path);
      if (theirs.has(f.path) && classify(own, from, file) === 'transferred') list.push({path: f.path, file, owner, from});
    }
  }
  return list;
}

// Saves one reviewer verdict (or none) into the author's review record and recomputes the aggregate.
// Each part keeps its complete review text (never cut: the fix reads its findings from here), so its findings
// survive a review that is resumed in a later run.
function saveReview(store, root, author, material, previous, {by, part, outcome, message, job, coverage, text}) {
  const parts = {...(previous?.key === material.key ? previous.parts : {})};
  if (part) parts[part.id] = {index: part.index, outcome, message, job: job ?? null, coverage: coverage || null, files: part.files, text: text == null ? null : String(text), at: Date.now()};
  const review = {commit: material.commit, key: material.key, by, parts, at: Date.now(), message: message ?? previous?.message ?? null};
  const sum = rm.summarize(material, review);
  Object.assign(review, {outcome: sum.outcome, reason: sum.reason, reviewed: sum.reviewed, total: sum.total, missing: sum.missing});
  store.savePairWork(root, author, {review});
  return review;
}

// One reviewer turn per pending part. Each verdict is saved as soon as it arrives, so Stop, an error or
// a restart keeps the parts already reviewed. Returns {text} (one combined review) or {error, text}.
async function reviewParts(store, job, {root, lane, agent, call, promptWith, id, prefix, state, signal, onText}) {
  const {material, pending, author} = lane;
  const name = f => local(prefix, f);
  const check = t => reviewOutcome(t) ? [] : ['it has no "## Verdict" of Pass, Changes needed, or Could not verify'];
  const texts = [];
  for (const part of pending) {
    const n = material.parts.length;
    state.phase = n > 1 ? 'Reviewing part ' + (part.index + 1) + ' of ' + n : 'Reviewing';
    const prompt = promptWith(rm.partNote(material, part, {author: names[author], name}));
    let text = await call(prompt);
    signal.throwIfAborted();
    if (check(text).length) {
      state.phase = 'Revising its review';
      text = await call(prompt + '\n\nYour previous review could not be used because ' + check(text).join('; ') + '.\nPrevious review:\n' + text.slice(0, 8000) + '\n\nRewrite the complete review now using the required headings.');
      signal.throwIfAborted();
      if (check(text).length) return {error: 'The review still had no verdict after one revision. Retry this stage.', text: [...texts, text].join('\n\n')};
    }
    const outcome = reviewOutcome(text);
    const coverage = (section(text, 'coverage') || '').trim().split(/\r?\n/)[0].slice(0, 300);
    const previous = store.pairWork(root)[author]?.review;
    saveReview(store, root, author, material, previous, {by: agent, part, outcome, message: id, job: job.id ?? null, coverage, text});
    texts.push({index: part.index, text: n > 1 ? partHeading(part, n, name) + '\n' + demote(text) : text});
    onText(texts.map(t => t.text).join('\n\n'));
  }
  const review = store.pairWork(root)[author].review;
  if (material.parts.length === 1 && texts.length === 1) return {text: texts[0].text};
  // A part judged in an earlier run that did not pass keeps its findings in the combined review, so the
  // fix (and the user) sees every outstanding finding, not only those of this run.
  const now = new Set(pending.map(p => p.id));
  for (const p of material.parts) {
    const r = review.parts?.[p.id];
    if (now.has(p.id) || !r || r.outcome === 'pass') continue;
    texts.push({index: p.index, text: partHeading(p, material.parts.length, name, ' (reviewed in an earlier run)') + '\n' + (r.text ? demote(r.text) : '(The text of this review was not saved; see message ' + r.message + '.)')});
  }
  texts.sort((a, b) => a.index - b.index);
  // Several parts: Relay's summary first (so the verdict parser reads the aggregate), then each part.
  const verdictText = {pass: 'Pass', changes: 'Changes needed', unverified: 'Could not verify'}[review.outcome];
  const findings = Object.values(review.parts).filter(p => p.outcome === 'changes').map(p => 'Part ' + (p.index + 1) + ' asks for changes (see below).');
  return {text: ['## Findings', findings.length ? findings.join('\n') : review.outcome === 'pass' ? 'None' : 'See the parts below.',
    '## Coverage', (review.reviewed === review.total && review.outcome !== 'unverified' ? 'Full' : 'Partial') + ': ' + review.reviewed + ' of ' + review.total + ' parts of revision ' + material.commit.slice(0, 10) + ' reviewed' +
      (review.missing.length && review.outcome !== 'pass' ? '; not verified: ' + review.missing.map(name).slice(0, 12).join(', ') : '') + '.',
    '## Verdict', verdictText, '## Part reviews', ...texts.map(t => t.text)].join('\n')};
}
const partHeading = (part, n, name, extra = '') => '#### Part ' + (part.index + 1) + ' of ' + n + extra + ': ' + part.files.map(name).join(', ');
// The saved findings of every part that asks for changes in the review of `commit`, or '' when the record
// cannot supply them (a review from before parts existed, or a part whose text was not saved).
export function outstandingFindings(review, commit, name = f => f) {
  if (!review?.key || review.commit !== commit || review.outcome !== 'changes') return '';
  const parts = Object.values(review.parts || {}).filter(p => p.outcome === 'changes').sort((a, b) => a.index - b.index);
  if (!parts.length || parts.some(p => !p.text)) return '';
  const n = review.total || parts.length;
  if (n === 1) return parts[0].text;
  return ['Parts that ask for changes: ' + parts.map(p => p.index + 1).join(', ') + ' of ' + n + '. Fix every finding below.',
    ...parts.map(p => partHeading(p, n, name) + '\n' + demote(p.text))].join('\n\n');
}
// Lowers a part review's headings so they don't shadow the combined review's own sections.
const demote = text => String(text).replace(/^(\s*)#{1,4}(\s+)/gm, '$1#####$2').replace(/^(\s*)\*\*(\s*)(findings|coverage|verdict)/gim, '$1*·*$2$3');
import { measuredCalls } from '../core/metrics.mjs';
