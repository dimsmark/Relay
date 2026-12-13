// GET /api/session → pairWork[].claude/.codex.status: the bounded review status Details shows for each
// Build together lane (server.mjs reviewStatus over review-material.mjs reviewState). Runs the real server
// on disposable data; every task is finished before the server starts, so no agent is ever launched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/core/storage.mjs';

const secret = 'INTERNAL-REVIEW-TEXT-must-not-leak';
const keys = ['state', 'reason', 'by', 'reviewed', 'total', 'missing', 'missingCount', 'action', 'text'];
const many = Array.from({length: 120}, (_, i) => 'gen/file' + i + '.js');
const part = (outcome, files) => ({index: 0, outcome, message: 9, job: 1, coverage: 'Full', files, text: secret + ' ' + outcome, at: 1});
const review = (fields) => ({commit: 'c1', key: 'k1', by: 'codex', at: 1, message: 9, parts: {p1: part('pass', ['a.js'])}, ...fields});
const lane = (fields = {}) => ({folder: 'C:/copies/lane', branch: 'relay/1/x', base: 'b0', state: 'committed', commit: 'c1', files: ['a.js', 'b.js'], outside: [], plan: secret, ...fields});

// Each Build together task has two lanes; [claude lane, codex lane, expected claude status, expected codex status].
const cases = {
  'empty and waiting': [lane({commit: null, files: []}), lane({review: undefined}),
    {state: 'none', reason: null, by: null, reviewed: null, total: null, missing: [], missingCount: 0, action: null, text: ''},
    {state: 'waiting', reason: null, by: null, reviewed: null, total: null, missing: [], missingCount: 0, action: 'retry', text: 'Not reviewed yet.'}],
  'legacy and partial': [
    // A review from before parts existed: no key, no counts. Counts stay unknown, never 0 of 0.
    lane({review: {commit: 'c1', by: 'codex', outcome: 'unverified', truncated: true, message: secret}}),
    lane({review: review({by: 'claude', outcome: 'unverified', reason: 'not-reviewed', reviewed: 1, total: 3, missing: ['b.js', 'c.js']})}),
    {state: 'blocked', reason: 'truncated', by: 'codex', reviewed: null, total: null, missing: [], missingCount: 0, action: 'retry'},
    {state: 'blocked', reason: 'not-reviewed', by: 'claude', reviewed: 1, total: 3, missing: ['b.js', 'c.js'], missingCount: 2, action: 'retry'}],
  'unverified and changes requested': [
    lane({review: review({outcome: 'unverified', reason: 'reviewer', reviewed: 3, total: 3, missing: ['b.js']})}),
    // Changes needed counts as a recorded verdict (reviewed), and its files are still listed as not passing.
    lane({review: review({by: 'claude', outcome: 'changes', reason: 'changes', reviewed: 2, total: 2, missing: ['a.js', 'b.js']})}),
    {state: 'blocked', reason: 'reviewer', by: 'codex', reviewed: 3, total: 3, missing: ['b.js'], missingCount: 1, action: 'retry'},
    {state: 'changes', reason: 'changes', by: 'claude', reviewed: 2, total: 2, missing: ['a.js', 'b.js'], missingCount: 2, action: 'retry'}],
  'stale and passing': [
    lane({commit: 'c2', review: review({outcome: 'pass', reviewed: 1, total: 1, missing: []})}),
    lane({review: review({by: 'claude', outcome: 'pass', reviewed: 2, total: 2, missing: []})}),
    {state: 'stale', reason: null, by: 'codex', reviewed: 1, total: 1, missing: [], missingCount: 0, action: 'retry'},
    {state: 'pass', reason: null, by: 'claude', reviewed: 2, total: 2, missing: [], missingCount: 0, action: null}],
  'too large and long file lists': [
    lane({files: many, review: review({outcome: 'unverified', reason: 'too-large', reviewed: 0, total: 14, missing: many})}),
    lane({files: many, review: review({by: 'claude', outcome: 'unverified', reason: 'not-reviewed', reviewed: 4, total: 9, missing: many})}),
    {state: 'blocked', reason: 'too-large', by: 'codex', reviewed: 0, total: 14, missing: many.slice(0, 50), missingCount: 120, action: 'split'},
    {state: 'blocked', reason: 'not-reviewed', by: 'claude', reviewed: 4, total: 9, missing: many.slice(0, 50), missingCount: 120, action: 'retry'}],
  'malformed records': [
    // Counts that are not whole numbers, or more parts reviewed than exist, are unknown; an unknown reviewer is null.
    lane({review: review({by: 'someone', outcome: 'unverified', reason: 'not-reviewed', reviewed: '3', total: -1, missing: ['a.js', 7, null, '']})}),
    // A record the engine cannot read at all (a file list that is not a list) still answers, and offers Retry.
    lane({review: review({by: 'claude', outcome: 'unverified', reason: 'reviewer', reviewed: 5, total: 2, missing: 'a.js'})}),
    {state: 'blocked', reason: 'not-reviewed', by: null, reviewed: null, total: null, missing: ['a.js'], missingCount: 1, action: 'retry'},
    {state: 'blocked', reason: null, by: null, reviewed: null, total: null, missing: [], missingCount: 0, action: 'retry',
      text: 'Relay could not read this review record. Retry reviews the work again.'}],
  'reviewed more parts than exist': [
    lane({review: review({outcome: 'unverified', reason: 'reviewer', reviewed: 5, total: 2, missing: ['a.js']})}),
    lane({commit: 'c1', files: ['a.js'], review: review({by: 'claude', outcome: 'pass', reviewed: 1, total: 1, missing: []})}),
    {state: 'blocked', reason: 'reviewer', by: 'codex', reviewed: null, total: null, missing: ['a.js'], missingCount: 1, action: 'retry'},
    {state: 'pass', reason: null, by: 'claude', reviewed: 1, total: 1, missing: [], missingCount: 0, action: null, text: 'Claude Code passed it.'}]
};

test('session API: each Build together lane carries a bounded review status that leaks no review text', {timeout: 30000}, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-review-status-'));
  const root = fileURLToPath(new URL('..', import.meta.url));
  const store = openStore(dir, root), project = store.defaultProject;
  let session = null;
  const roots = {};
  for (const [name, [claude, codex]] of Object.entries(cases)) {
    const queued = store.enqueue({requestKey: 'review-status-' + name, projectId: project.id, sessionId: session, text: 'Fixture: ' + name, mode: 'pair', access: 'project', settings: {}});
    session = queued.session;
    // Finished before the server starts: nothing is queued, so no agent runs.
    store.claimNext();
    store.finishTask(queued.task, 'done');
    store.savePairWork(queued.task, 'base', {commit: 'b0'.padEnd(40, '0'), top: root});
    store.savePairWork(queued.task, 'claude', claude);
    store.savePairWork(queued.task, 'codex', codex);
    roots[name] = queued.task;
  }
  // A Build together task with no saved work yet is not listed.
  const bare = store.enqueue({requestKey: 'review-status-bare', projectId: project.id, sessionId: session, text: 'No copies', mode: 'pair', access: 'project', settings: {}});
  store.claimNext(); store.finishTask(bare.task, 'done');
  store.close();

  const port = 4425, base = 'http://127.0.0.1:' + port;
  const env = {...process.env, RELAY_PORT: String(port), RELAY_DATA_DIR: dir}; delete env.STUDIO_WIDGET_PORT;
  const child = spawn(process.execPath, ['server.mjs'], {cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  let log = ''; child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
  t.after(async () => {
    if (child.exitCode === null) { const ended = new Promise(resolve => child.once('exit', resolve)); child.kill(); await ended; }
    const resolved = path.resolve(dir);
    assert.ok(resolved.startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(resolved).startsWith('relay-review-status-'));
    rmSync(resolved, {recursive: true, force: true});
  });
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null) throw Error(log);
    try { const r = await fetch(base + '/api/studio-instance'); if (r.ok) break; } catch {}
    if (attempt === 80) throw Error('Server startup timed out: ' + log);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const response = await fetch(base + '/api/session?id=' + session + '&project=' + project.id);
  assert.equal(response.status, 200);
  const raw = await response.text(), data = JSON.parse(raw);
  assert.ok(!raw.includes(secret), 'no review text, part text, review message or plan in the session response');
  assert.ok(data.tasks.every(task => task.state === 'done'), 'no task was started');
  assert.deepEqual(data.pairWork.map(w => w.root).sort((a, b) => a - b), Object.values(roots).sort((a, b) => a - b), 'tasks without saved copies are not listed');
  for (const [name, [, , claude, codex]] of Object.entries(cases)) {
    const work = data.pairWork.find(w => w.root === roots[name]);
    for (const [agent, expected] of [['claude', claude], ['codex', codex]]) {
      const status = work[agent].status;
      assert.deepEqual(Object.keys(status), keys, name + ' ' + agent + ': exactly the documented fields');
      const {text, ...rest} = status;
      const {text: expectedText, ...expectedRest} = expected;
      assert.deepEqual(rest, {...expectedRest}, name + ' ' + agent);
      if (expectedText !== undefined) assert.equal(text, expectedText, name + ' ' + agent);
      else assert.ok(typeof text === 'string' && text.length > 0 && text.length <= 1000, name + ' ' + agent + ': has an explanation');
      assert.ok(status.missing.length <= 50);
    }
  }
  // The explanation names the reviewer and the cause, from the current engine.
  const at = (name, agent) => data.pairWork.find(w => w.root === roots[name])[agent].status.text;
  assert.match(at('legacy and partial', 'claude'), /^Codex could not verify it \(the change was too large to show in full\)/);
  assert.match(at('legacy and partial', 'codex'), /^Claude Code has not reviewed all of it yet\. Reviewed 1 of 3 parts\. Not verified: b\.js, c\.js\. Retry reviews only the rest\.$/);
  assert.match(at('stale and passing', 'claude'), /out of date/);
  assert.match(at('too large and long file lists', 'claude'), /too large to review \(14 parts, limit 12\)/);
  // The existing review summary is unchanged next to the new status.
  const passing = data.pairWork.find(w => w.root === roots['stale and passing']);
  assert.deepEqual(passing.claude.review, {by: 'codex', outcome: 'pass', current: false});
  assert.deepEqual(passing.codex.review, {by: 'claude', outcome: 'pass', current: true});
  assert.deepEqual(Object.keys(passing.claude), ['folder', 'branch', 'files', 'outside', 'review', 'status']);
});
