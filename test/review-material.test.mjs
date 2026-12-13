// Review material for Build together: complete, bounded parts tied to one revision, and the coverage
// record that decides whether the merge may go ahead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as ws from '../src/projects/workspaces.mjs';
import { gitAvailable, git } from '../src/projects/workspaces.mjs';
import { reviewMaterial, filesystemReviewMaterial, pendingParts, summarize, reviewState, partNote, maxParts } from '../src/projects/review-material.mjs';
import { createSnapshots } from '../src/projects/snapshots.mjs';
import { ownedPaths, ownedScope, ownership, classify, transfers, pairInstruction, runPairStage } from '../src/workflows/pair.mjs';
import { routes } from '../public/routes.js';

const has = await gitAvailable();
const id = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false'];
const lines = (tag, n) => Array.from({length: n}, (_, i) => tag + ' line ' + i + ' ' + 'x'.repeat(40)).join('\n') + '\n';

async function repo(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-material-')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  await git(['init', '--quiet'], {cwd: dir});
  writeFileSync(path.join(dir, 'app.js'), 'v1\n');
  writeFileSync(path.join(dir, 'old.js'), 'to delete\n');
  await git(['add', '-A'], {cwd: dir});
  await git([...id, 'commit', '--quiet', '-m', 'base'], {cwd: dir});
  const base = String(await git(['rev-parse', 'HEAD'], {cwd: dir})).trim();
  const commit = async () => { await git(['add', '-A'], {cwd: dir}); await git([...id, 'commit', '--quiet', '-m', 'work'], {cwd: dir}); return String(await git(['rev-parse', 'HEAD'], {cwd: dir})).trim(); };
  return {dir, base, commit};
}

test('a large change is split into bounded parts that together carry every line, code first, binaries listed', {skip: !has && 'git missing'}, async t => {
  const r = await repo(t);
  mkdirSync(path.join(r.dir, 'docs', 'screenshots'), {recursive: true});
  writeFileSync(path.join(r.dir, 'app.js'), lines('app', 400));            // ~20k chars
  writeFileSync(path.join(r.dir, 'docs', 'screenshots', 'log.txt'), lines('log', 300));
  writeFileSync(path.join(r.dir, 'docs', 'guide.md'), lines('doc', 50));
  writeFileSync(path.join(r.dir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1, 2, 3, 0]));
  rmSync(path.join(r.dir, 'old.js'));
  const commit = await r.commit();
  const m = await reviewMaterial(r.dir, r.base, commit, {limit: 8000});
  // Manifest: every changed file, with status and blob; the binary is flagged.
  assert.deepEqual(m.manifest.map(f => f.path).sort(), ['app.js', 'docs/guide.md', 'docs/screenshots/log.txt', 'old.js', 'pic.png']);
  assert.equal(m.manifest.find(f => f.path === 'pic.png').binary, true);
  assert.equal(m.manifest.find(f => f.path === 'old.js').status, 'D');
  assert.ok(m.manifest.every(f => f.blob), 'every file has a blob id');
  // Code before docs before logs.
  const order = m.manifest.map(f => f.path);
  assert.ok(order.indexOf('app.js') < order.indexOf('docs/guide.md') && order.indexOf('docs/guide.md') < order.indexOf('docs/screenshots/log.txt'));
  // Bounded and complete: every part is within the limit and every added line appears in exactly one part.
  assert.ok(m.parts.length > 2);
  assert.ok(m.parts.every(p => p.text.length <= 8000), 'parts are bounded');
  const all = m.parts.map(p => p.text).join('');
  for (const tag of ['app', 'log', 'doc']) for (const n of [0, 49, tag === 'doc' ? 49 : 299]) assert.equal(all.split('+' + tag + ' line ' + n + ' ').length - 1, 1, tag + ' line ' + n);
  assert.ok(all.includes('-to delete'), 'deletions are shown');
  assert.ok(!all.includes('pic.png') || !/^\+.*PNG/m.test(all), 'binary content is not inlined');
  assert.equal(m.parts.filter(p => p.files.includes('pic.png')).length, 1, 'the binary belongs to a review part');
  const binaryPart = m.parts.find(p => p.files.includes('pic.png'));
  assert.match(binaryPart.text, /Binary change \(content not embedded\):\n- added pic\.png/);
  const binaryNote = partNote(m, binaryPart, {author: 'Claude Code'});
  assert.match(binaryNote, /Verdict as Could not verify/);
  assert.doesNotMatch(binaryNote, /judge them from the report and the text files/);
  assert.ok(m.parts.some(p => p.files.some(f => /app\.js \(section 1 of \d\)/.test(f))), 'a file over the limit spans sections');
  // The same revision reproduces the same parts; the prompt for a part says which part it is and has no cut-off.
  const again = await reviewMaterial(r.dir, r.base, commit, {limit: 8000});
  assert.equal(again.key, m.key);
  const note = partNote(m, m.parts[1], {author: 'Claude Code'});
  assert.match(note, new RegExp('part 2 of ' + m.parts.length));
  assert.match(note, /pic\.png \(binary, not shown/);
  assert.doesNotMatch(note, /cut at/);
  // A new commit gives a new key, so earlier verdicts no longer count.
  writeFileSync(path.join(r.dir, 'app.js'), lines('app2', 10));
  const next = await reviewMaterial(r.dir, r.base, await r.commit(), {limit: 8000});
  assert.notEqual(next.key, m.key);
});

test('binary-only additions, modifications and deletions have bounded, stable review parts', {skip: !has && 'git missing'}, async t => {
  const r = await repo(t);
  const bytes = n => Buffer.from([0, 1, 2, n, 0]);
  writeFileSync(path.join(r.dir, 'modified.bin'), bytes(3));
  writeFileSync(path.join(r.dir, 'deleted.bin'), bytes(4));
  const base = await r.commit();
  writeFileSync(path.join(r.dir, 'modified.bin'), bytes(5));
  writeFileSync(path.join(r.dir, 'added.bin'), bytes(6));
  rmSync(path.join(r.dir, 'deleted.bin'));
  const commit = await r.commit();
  const m = await reviewMaterial(r.dir, base, commit, {limit: 200});
  assert.ok(m.parts.length > 0, 'binary-only changes must reach a reviewer');
  assert.deepEqual(m.manifest.map(f => [f.path, f.status, f.binary]), [
    ['added.bin', 'A', true], ['deleted.bin', 'D', true], ['modified.bin', 'M', true]
  ]);
  assert.ok(m.parts.every(p => p.text.length <= 200));
  for (const f of m.manifest) {
    assert.equal(m.parts.filter(p => p.files.includes(f.path)).length, 1);
    assert.ok(m.parts.some(p => p.text.includes(f.blob.slice(0, 12))));
    const revision = f.status === 'D' ? base : commit;
    assert.equal(f.blob, String(await git(['rev-parse', revision + ':' + f.path], {cwd: r.dir})).trim());
  }
  assert.deepEqual(await reviewMaterial(r.dir, base, commit, {limit: 200}), m);
  assert.equal(summarize(m, null).reason, 'not-reviewed');
  const single = await reviewMaterial(r.dir, base, commit);
  assert.equal(single.parts.length, 1);
  const note = partNote(single, single.parts[0], {author: 'Claude Code'});
  assert.match(note, /binary contents are not embedded/i);
  assert.match(note, /manifest entry or blob id alone does not verify binary contents/);
  assert.match(note, /Coverage as Partial and Verdict as Could not verify/);
  assert.doesNotMatch(note, /This is the complete change: nothing is cut/);
});

// Build together reviews the shared folder against the starting point (pair.mjs sharedMaterial over the
// saved before/after records); no Git is needed.
for (const mixed of [false, true]) test((mixed ? 'mixed' : 'binary-only') + ' changes invoke a reviewer, retain an unverified verdict and only retry it in a later run', async t => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-material-')));
  const saved = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-material-start-')));
  t.after(() => { for (const d of [dir, saved]) rmSync(d, {recursive: true, force: true}); });
  writeFileSync(path.join(dir, 'app.js'), 'v1\n');
  const snaps = createSnapshots(saved, {});
  const only = ['app.js', 'pic.png'];
  const before = await snaps.capture(dir, {only});
  writeFileSync(path.join(dir, 'pic.png'), Buffer.from([0, 1, 2, 0, 3]));
  if (mixed) writeFileSync(path.join(dir, 'app.js'), 'changed text\n');
  const after = await snaps.capture(dir, {only});
  const material = await filesystemReviewMaterial({files: before.files}, {files: after.files}, {readObject: snaps.readObject});
  let work = {base: {shared: true, dir: saved, folder: dir}, claude: {
    commit: material.commit, files: material.manifest.map(f => ({path: f.path, status: f.status})), snapshot: {before: before.files, after: after.files}, shared: true
  }};
  const r = {dir};
  const prompts = [], finished = [], skipped = [];
  const store = {
    pairWork: () => work,
    savePairWork: (root, author, value) => Object.assign(work[author], value),
    lineage: () => [], messages: () => [],
    startAgent: () => finished.length + 1,
    finish: (id, state, text, error) => finished.push({state, text, error}),
    progress: () => {}, recordUsage: () => {},
    skipStage: (...args) => skipped.push(args)
  };
  let outcome = 'Could not verify';
  const adapter = async call => {
    prompts.push(call.prompt);
    assert.equal(call.agent, 'codex');
    assert.equal(call.access, 'read');
    assert.equal(call.folder, r.dir);
    const verdict = call.prompt.includes('+changed text') ? 'Pass' : outcome;
    return '## Findings\n' + (verdict === 'Pass' ? 'None' : 'Cannot inspect the binary contents.') +
      '\n## Coverage\n' + (verdict === 'Pass' ? 'Full' : 'Partial') + '\n## Verdict\n' + verdict;
  };
  const stages = routes.pair.stages;
  const indexes = stages.flatMap((s, i) => s.role === 'cross-review' ? [i] : []);
  const run = (id, index) => runPairStage(store, {id, root: 7, session: 1, mode: 'pair', settings: {}, ctrl: new AbortController()}, {
    session: {folder: r.dir}, stages, index, lineage: [], decisions: [], notes: [], profile: {},
    adapters: {codex: adapter}, requested: 'project'
  });
  assert.equal(await run(7, indexes[0]), 'next', JSON.stringify(finished));
  const initialTurns = mixed ? 2 : 1;
  assert.equal(prompts.length, initialTurns, 'text and binary changes get independent reviewer turns');
  assert.match(prompts.at(-1), /Binary change \(content not embedded\):\n- added pic\.png/);
  if (mixed) assert.match(prompts[0], /\+changed text/);
  assert.deepEqual(finished.map(f => f.state), ['done']);
  assert.equal(work.claude.review.outcome, 'unverified');
  assert.equal(work.claude.review.reason, 'reviewer');
  assert.deepEqual(work.claude.review.missing, ['pic.png']);
  const binaryReview = Object.values(work.claude.review.parts).find(p => p.outcome === 'unverified');
  assert.equal(binaryReview.job, 7);
  assert.match(binaryReview.text, /Cannot inspect the binary contents/);
  // Reconstruct the persisted record, then run Re-review in the same task: no repeat.
  work = JSON.parse(JSON.stringify(work));
  assert.equal(await run(7, indexes[1]), 'next');
  assert.equal(prompts.length, initialTurns);
  assert.equal(skipped.length, 1);
  // A later Retry may ask once more; another unverified answer still must not loop.
  assert.equal(await run(8, indexes[0]), 'next');
  assert.equal(prompts.length, initialTurns + 1);
  assert.doesNotMatch(prompts.at(-1), /\+changed text/, 'retry retains the passing text part');
  assert.equal(await run(8, indexes[1]), 'next');
  assert.equal(prompts.length, initialTurns + 1);
  outcome = 'Pass';
  assert.equal(await run(9, indexes[0]), 'next');
  assert.equal(work.claude.review.outcome, 'pass');
  assert.equal(await run(10, indexes[0]), 'next');
  assert.equal(prompts.length, initialTurns + 2, 'a passing review stays valid in later runs');
});

test('coverage: pass only when every part passed; unverified parts are not repeated in the same run; too large blocks', {skip: !has && 'git missing'}, async t => {
  const r = await repo(t);
  writeFileSync(path.join(r.dir, 'app.js'), lines('app', 600));
  const commit = await r.commit();
  const m = await reviewMaterial(r.dir, r.base, commit, {limit: 10000});
  const n = m.parts.length;
  assert.ok(n >= 3);
  const rec = parts => ({commit, key: m.key, parts: Object.fromEntries(parts.map(([i, outcome, job]) => [m.parts[i].id, {index: i, outcome, job}]))});
  assert.equal(pendingParts(m, null, 7).length, n);
  const one = rec([[0, 'pass', 7], [1, 'unverified', 7]]);
  assert.deepEqual(pendingParts(m, one, 7).map(p => p.index), m.parts.slice(2).map(p => p.index), 'same run: the unverified part is not asked again');
  assert.deepEqual(pendingParts(m, one, 8).map(p => p.index), m.parts.slice(1).map(p => p.index), 'a later run (the user’s Retry) asks it once more');
  let s = summarize(m, one);
  assert.equal(s.outcome, 'unverified');
  assert.equal(s.reason, 'reviewer');
  assert.ok(s.missing.length > 0 && s.missing.every(f => f.startsWith('app.js')));
  assert.equal(summarize(m, rec(m.parts.map(p => [p.index, 'pass', 7]))).outcome, 'pass');
  assert.equal(summarize(m, rec([[0, 'pass', 7]])).reason, 'not-reviewed');
  assert.equal(summarize(m, rec([[0, 'pass', 7], [1, 'changes', 7]])).outcome, 'changes');
  // A record for another revision counts for nothing.
  assert.equal(pendingParts(m, {...rec(m.parts.map(p => [p.index, 'pass', 7])), key: 'other'}, 7).length, n);
  // Over the part limit: no review is attempted.
  const huge = await reviewMaterial(r.dir, r.base, commit, {limit: Math.ceil(lines('app', 600).length / (maxParts + 2))});
  assert.equal(huge.tooLarge, true);
  assert.equal(summarize(huge, null).reason, 'too-large');
});

test('review state for Details and the merge: blocked reasons are distinct from requested changes', () => {
  const names = {claude: 'Claude Code', codex: 'Codex'};
  const w = review => ({commit: 'c2', files: [{path: 'a.js'}], review});
  assert.equal(reviewState({commit: 'c', files: []}).state, 'none');
  assert.equal(reviewState(w(null)).state, 'waiting');
  assert.equal(reviewState(w({commit: 'c1', by: 'codex', outcome: 'pass'})).state, 'stale');
  assert.equal(reviewState(w({commit: 'c2', by: 'codex', outcome: 'pass'})).state, 'pass', 'a verdict from before review parts still counts');
  const changes = reviewState(w({commit: 'c2', key: 'k', by: 'codex', outcome: 'changes', reason: 'changes'}), names);
  assert.deepEqual([changes.state, changes.reason], ['changes', 'changes']);
  // The record that stopped the user's task: one review of a diff cut at 60,000 characters.
  const legacy = reviewState(w({commit: 'c2', by: 'codex', outcome: 'unverified', truncated: true}), names);
  assert.deepEqual([legacy.state, legacy.reason, legacy.action], ['blocked', 'truncated', 'retry']);
  assert.match(legacy.text, /complete change in parts/);
  const notYet = reviewState(w({commit: 'c2', key: 'k', by: 'codex', outcome: 'unverified', reason: 'not-reviewed', reviewed: 1, total: 3, missing: ['b.js']}), names);
  assert.deepEqual([notYet.state, notYet.reason, notYet.action], ['blocked', 'not-reviewed', 'retry']);
  assert.match(notYet.text, /1 of 3 parts.*b\.js.*only the rest/);
  const reviewer = reviewState(w({commit: 'c2', key: 'k', by: 'codex', outcome: 'unverified', reason: 'reviewer', reviewed: 3, total: 3, missing: ['b.js']}), names);
  assert.match(reviewer.text, /verdicts recorded, not necessarily passed/);
  assert.match(reviewer.text, /Supply reviewable files or supporting evidence/);
  assert.doesNotMatch(reviewer.text, /received the complete change/);
  const large = reviewState(w({commit: 'c2', key: 'k', by: 'codex', outcome: 'unverified', reason: 'too-large', total: 40}), names);
  assert.deepEqual([large.state, large.action], ['blocked', 'split']);
});

const savedReview = (material, outcome = p => p.binary ? 'unverified' : 'pass') => ({
  commit: material.commit, key: material.key, by: 'codex',
  parts: Object.fromEntries(material.parts.map(p => [p.id, {index: p.index, files: p.files, outcome: outcome(p), job: 7}]))
});
function assertSeparateParts(material) {
  assert.deepEqual(material.parts.map(p => p.files), [['a.py', 'c.py'], ['b.uasset']]);
  assert.deepEqual(material.parts.map(p => p.binary), [false, true]);
  assert.doesNotMatch(partNote(material, material.parts[0], {author: 'Claude Code'}), /For binaries covered by this part|Use the working files or other evidence/);
  assert.match(partNote(material, material.parts[1], {author: 'Claude Code'}), /manifest entry or blob id alone does not verify binary contents/);
  const review = savedReview(material), summary = summarize(material, review);
  assert.equal(summary.reviewed, summary.total, 'every part has a verdict');
  assert.equal(summary.outcome, 'unverified', 'receiving every part cannot pass missing evidence');
  assert.deepEqual(summary.missing, ['b.uasset'], 'passing scripts are not missing binary evidence');
  assert.deepEqual(pendingParts(material, review, 7), [], 'no unchanged automatic repeat');
  assert.deepEqual(pendingParts(material, review, 8).map(p => p.files), [['b.uasset']], 'passing parts survive a retry');
  assert.equal(reviewState({commit: material.commit, files: material.manifest, review: {...review, ...summary}}).state, 'blocked');
}

test('Git review material groups adjacent scripts before assets', {skip: !has && 'git missing'}, async t => {
  const r = await repo(t);
  writeFileSync(path.join(r.dir, 'a.py'), 'print("first")\n');
  writeFileSync(path.join(r.dir, 'b.uasset'), Buffer.from([0, 1, 2, 0]));
  writeFileSync(path.join(r.dir, 'c.py'), 'print("last")\n');
  const commit = await r.commit(), material = await reviewMaterial(r.dir, r.base, commit);
  assertSeparateParts(material);
  const again = await reviewMaterial(r.dir, r.base, commit);
  assert.deepEqual(again, material, 'the same revision reproduces part identities');
  assert.deepEqual(pendingParts(again, savedReview(material, () => 'pass'), 9), []);
});

function memorySnapshot(contents) {
  const files = {}, objects = new Map();
  for (const [file, content] of Object.entries(contents)) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const hash = createHash('sha256').update(buffer).digest('hex');
    files[file] = {hash, size: buffer.length, type: 'file', mode: 33188};
    objects.set(hash, buffer);
  }
  return {snapshot: {files}, readObject: async hash => objects.get(hash)};
}

test('snapshot parts isolate binaries, survive restart, and invalidate changed material or revision', async () => {
  const before = {files: {}}, data = memorySnapshot({'a.py': 'print("first")\n', 'b.uasset': Buffer.from([0, 1, 0]), 'c.py': 'print("last")\n'});
  const material = await filesystemReviewMaterial(before, data.snapshot, data);
  assertSeparateParts(material);
  const saved = JSON.parse(JSON.stringify(savedReview(material)));
  const again = await filesystemReviewMaterial(before, data.snapshot, data);
  assert.deepEqual(again, material);
  assert.deepEqual(pendingParts(again, saved, 8).map(p => p.files), [['b.uasset']]);
  // An old mixed part must never lend its verdict to either newly separated part.
  const sha = text => createHash('sha1').update(text).digest('hex').slice(0, 16);
  const oldId = sha(material.commit + '\0' + material.parts.map(p => p.text).join(''));
  const old = {...saved, key: sha(material.commit + '\0' + oldId), parts: {[oldId]: {outcome: 'pass', job: 7}}};
  assert.notEqual(old.key, material.key, 'separating a formerly mixed part changes its material identity');
  assert.equal(pendingParts(material, old, 8).length, material.parts.length);
  assert.equal(summarize(material, old).reviewed, 0);
  const changed = memorySnapshot({'a.py': 'print("updated")\n', 'b.uasset': Buffer.from([0, 1, 0]), 'c.py': 'print("last")\n'});
  const next = await filesystemReviewMaterial(before, changed.snapshot, changed);
  assert.notEqual(next.commit, material.commit);
  assert.notEqual(next.key, material.key);
  assert.equal(pendingParts(next, saved, 8).length, next.parts.length, 'a new revision invalidates all previous verdicts');
});

for (const source of ['Git', 'snapshot']) test(source + ' alternating tiny files stay below the part limit', {skip: source === 'Git' && !has && 'git missing'}, async t => {
  const contents = Object.fromEntries(Array.from({length: maxParts + 2}, (_, i) => [
    String(i).padStart(2, '0') + (i % 2 ? '.uasset' : '.py'), i % 2 ? Buffer.from([0, i, 0]) : 'print("ok")\n'
  ]));
  let material;
  if (source === 'Git') {
    const r = await repo(t);
    for (const [file, content] of Object.entries(contents)) writeFileSync(path.join(r.dir, file), content);
    material = await reviewMaterial(r.dir, r.base, await r.commit());
  } else {
    const data = memorySnapshot(contents);
    material = await filesystemReviewMaterial({files: {}}, data.snapshot, data);
  }
  assert.equal(material.tooLarge, false);
  assert.deepEqual(material.parts.map(p => p.binary), [false, true]);
  assert.deepEqual(material.parts.map(p => p.files), [
    Object.keys(contents).filter(f => f.endsWith('.py')),
    Object.keys(contents).filter(f => f.endsWith('.uasset'))
  ]);
  assert.deepEqual(summarize(material, savedReview(material)).missing, material.parts[1].files);
});

test('metadata-only and unavailable snapshot contents stay separate from readable scripts', async () => {
  for (const unavailable of [false, true]) {
    const data = memorySnapshot({'a.py': 'print("first")\n', 'b.uasset': Buffer.from([0, 1, 0]), 'c.py': 'print("last")\n'});
    if (unavailable) data.readObject = async hash => hash === data.snapshot.files['b.uasset'].hash ? null : Buffer.from(hash === data.snapshot.files['a.py'].hash ? 'print("first")\n' : 'print("last")\n');
    else data.snapshot.files['b.uasset'].hash = null;
    const material = await filesystemReviewMaterial({files: {}}, data.snapshot, data);
    assertSeparateParts(material);
    assert.equal(material.manifest.find(f => f.path === 'b.uasset').unavailable, unavailable);
    if (unavailable) assert.equal(summarize(material, savedReview(material, () => 'pass')).outcome, 'unverified');
  }
});

test('one author can need both repairs and evidence, including when saved contents are unavailable', async () => {
  // A later review rank keeps the passing script in its own part.
  const data = memorySnapshot({'a.py': 'print("bug")\n', 'b.uasset': Buffer.from([0, 1, 0]), 'docs/c.py': 'print("ok")\n'});
  const material = await filesystemReviewMaterial({files: {}}, data.snapshot, data);
  const review = savedReview(material, p => p.binary ? 'unverified' : p.files.includes('a.py') ? 'changes' : 'pass');
  const summary = summarize(material, review);
  assert.equal(summary.outcome, 'changes');
  const lane = {commit: material.commit, files: material.manifest, review: {...review, ...summary}};
  const state = reviewState(lane, {codex: 'Codex'});
  assert.equal(state.state, 'changes');
  assert.match(state.text, /Outstanding repairs: a\.py/);
  assert.match(state.text, /Missing verification evidence: b\.uasset/);
  assert.match(state.text, /unchanged retry may block again/);
  assert.doesNotMatch(state.text, /c\.py/);
  lane.review = {...review, ...summarize({...material, unavailable: ['b.uasset']}, review)};
  const unavailable = reviewState(lane);
  assert.equal(unavailable.action, 'split');
  assert.match(unavailable.text, /Outstanding repairs: a\.py/);
  assert.match(unavailable.text, /Missing verification evidence: b\.uasset/);
});

test('ownership: the latest decision decides; earlier work nobody owns stays valid; a reassigned file is a transfer, never shared', () => {
  const assign = routes.pair.stages.findIndex(s => s.role === 'assign');
  const decision = (c, x) => ['## Chosen approach', 'x', '```relay-assignments', JSON.stringify({claude: {task: 't', paths: c}, codex: {task: 't', paths: x}}), '```'].join('\n');
  // Task 163's history: PhoneBox/Dots, then recovery (server.mjs to Claude), then permissions
  // (phone-checklist.md moved from Claude to Codex). A failed decision does not count.
  const store = {lineage: () => [
    {id: 1, step: assign, state: 'done', text: decision(['integrations/phonebox/', 'studio-widget.mjs', 'docs/phone-checklist.md'], ['dots-export.mjs', 'server.mjs'])},
    {id: 2, step: assign, state: 'error', text: decision(['ignored.js'], ['ignored.js'])},
    {id: 3, step: assign, state: 'done', text: decision(['pair.mjs', 'server.mjs', 'integrations/phonebox/'], ['public/app.js', 'docs/phone-checklist.md', 'dots-export.mjs'])}]};
  const job = {id: 9, mode: 'pair'};
  const own = ownership(job, store);
  assert.deepEqual(own.final, {claude: ['pair.mjs', 'server.mjs', 'integrations/phonebox'], codex: ['public/app.js', 'docs/phone-checklist.md', 'dots-export.mjs']});
  assert.equal(classify(own, 'claude', 'integrations/phonebox/feed.mjs'), 'own');
  assert.equal(classify(own, 'claude', 'studio-widget.mjs'), 'earlier', 'earlier work that nobody owns now stays valid');
  assert.equal(classify(own, 'claude', 'docs/phone-checklist.md'), 'transferred');
  assert.equal(classify(own, 'codex', 'server.mjs'), 'transferred');
  assert.equal(classify(own, 'codex', 'pair.mjs'), 'outside', 'never its file');
  assert.equal(classify(own, 'claude', 'README.md'), 'outside');
  // No file is owned by both: shown paths leave out what the other agent owns now.
  assert.ok(!ownedPaths(job, store, 'codex').includes('server.mjs'));
  assert.ok(!ownedPaths(job, store, 'claude').includes('docs/phone-checklist.md'));
  assert.ok(ownedPaths(job, store, 'claude').includes('studio-widget.mjs'));
  // A transfer needs both agents to have changed the file; otherwise the single change merges normally.
  const work = {claude: {files: [{path: 'server.mjs'}, {path: 'docs/phone-checklist.md'}]}, codex: {files: [{path: 'server.mjs'}, {path: 'dots-export.mjs'}]}};
  assert.deepEqual(transfers(job, store, work), [{path: 'server.mjs', file: 'server.mjs', owner: 'claude', from: 'codex'}]);
});

test('ownership: reassigning part of a folder keeps the rest of it, with the reassigned part listed as an exception', () => {
  const assign = routes.pair.stages.findIndex(s => s.role === 'assign');
  const decision = (c, x) => ['## Chosen approach', 'x', '```relay-assignments', JSON.stringify({claude: {task: 't', paths: c}, codex: x && {task: 't', paths: x}}), '```'].join('\n');
  const history = (...ds) => ({lineage: () => ds.map(([c, x], i) => ({id: i + 1, step: assign, state: 'done', text: decision(c, x)}))});
  const job = {id: 9, mode: 'pair'};
  const permitted = (scope, f) => ws.owns(scope.paths, f) && !ws.owns(scope.except, f);
  const sample = ['src/ui.mjs', 'src/new.mjs', 'src/server.mjs', 'src/lib/a.mjs', 'src/lib/deep/b.mjs', 'docs/a.md', 'lib/x.mjs', 'README.md'];
  const consistent = (store, agent) => {
    const own = ownership(job, store), scope = ownedScope(job, store, agent);
    for (const f of sample) assert.equal(permitted(scope, f), ['own', 'earlier'].includes(classify(own, agent, f)), agent + ' ' + f);
  };

  // One file inside Claude's earlier folder moves to Codex: the folder stays Claude's, minus that file.
  const part = history([['src/'], null], [['docs/'], ['src/server.mjs']]);
  const scope = ownedScope(job, part, 'claude');
  assert.deepEqual(scope, {paths: ['docs', 'src'], except: ['src/server.mjs']});
  assert.deepEqual(ownedPaths(job, part, 'claude'), ['docs', 'src']);
  const own = ownership(job, part);
  assert.equal(classify(own, 'claude', 'src/ui.mjs'), 'earlier');
  assert.equal(classify(own, 'claude', 'src/new.mjs'), 'earlier', 'a new file in the kept folder is allowed');
  assert.equal(classify(own, 'claude', 'src/server.mjs'), 'transferred');
  consistent(part, 'claude');
  consistent(part, 'codex');
  // The fix and review instructions name both the folder and the exception.
  const fix = pairInstruction({role: 'pair-fix'}, 'claude', {folder: 'F', ...scope});
  assert.match(fix, /stay within your files: docs, src — except src\/server\.mjs \(now Codex’s\)\./);
  const review = pairInstruction({role: 'cross-review'}, 'codex', {folder: 'F', author: 'claude', task: 't', ...scope});
  assert.match(review, /files: docs, src — except src\/server\.mjs \(now Codex’s\)\./);
  assert.match(pairInstruction({role: 'pair-fix'}, 'codex', {folder: 'F', ...ownedScope(job, part, 'codex')}), /your files: src\/server\.mjs\. (?!.*except)/, 'no exception when nothing was carved out');

  // A nested folder moves: it is the exception, and everything inside it is excluded.
  const nested = history([['src/'], null], [['docs/'], ['src/lib/']]);
  assert.deepEqual(ownedScope(job, nested, 'claude'), {paths: ['docs', 'src'], except: ['src/lib']});
  assert.ok(!permitted(ownedScope(job, nested, 'claude'), 'src/lib/deep/b.mjs'));
  consistent(nested, 'claude');
  consistent(nested, 'codex');

  // The whole folder moves: it is no longer Claude's at all.
  const whole = history([['src/', 'docs/'], null], [['docs/'], ['src/']]);
  assert.deepEqual(ownedScope(job, whole, 'claude'), {paths: ['docs'], except: []});
  assert.equal(classify(ownership(job, whole), 'claude', 'src/ui.mjs'), 'transferred');
  consistent(whole, 'claude');
  consistent(whole, 'codex');
});
