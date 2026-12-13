import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {esc} from '../public/markdown.js';
import {routes, assignments} from '../public/routes.js';
import {isSharedWork, sharedRecovery, sharedFolderHTML} from '../public/shared-folder.js';
import {reviewState} from '../src/projects/review-material.mjs';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const start = source.indexOf('function pairRecovery('), end = source.indexOf('function pairHTML(', start);
assert.ok(start > 0 && end > start);
const ui = vm.createContext({esc, routes, assignments, isSharedWork, sharedRecovery, recoveryPoint: () => ({step: 3})});
vm.runInContext(source.slice(source.indexOf('function recoveryStep('), source.indexOf('function recoveryPoint(')), ui);
vm.runInContext(source.slice(start, end), ui);
const names = {claude: 'Claude Code', codex: 'Codex'};
const decision = {step: 1, state: 'done', text: '```relay-assignments\n{"claude":{"task":"Build","paths":["a.py"]},"codex":null}\n```'};
const chain = {mode: 'pair', latest: {state: 'blocked'}, messages: [decision, {step: 6}]};
function lane(by, outcome, file, reason = outcome === 'unverified' ? 'reviewer' : outcome) {
  const review = {commit: 'current', key: 'material', by, outcome, reason, total: 1, reviewed: 1,
    missing: outcome === 'pass' ? [] : [file], parts: {part: {outcome, files: [file]}}};
  const status = reviewState({commit: 'current', files: [{path: file}], review}, names);
  // The browser receives summary/status, not the internal part records.
  return {files: 1, review: {by, outcome, current: true}, status};
}
const fixture = () => ({shared: true,
  claude: lane('codex', 'unverified', 'CombatLab.umap'),
  codex: lane('claude', 'changes', 'author_assets.py'), check: {state: 'failed', attempts: 3}});

test('mixed review evidence and repair blockers both appear before check recovery', () => {
  const work = fixture(), recovery = ui.pairRecovery(chain, work);
  assert.equal(recovery.action, 'Resume review');
  assert.equal(recovery.blockers.length, 2);
  const html = ui.pairRecoveryHTML(recovery, work);
  assert.match(html, /Missing review evidence · Claude Code/);
  assert.match(html, /Outstanding repairs · Codex/);
  assert.match(html, /CombatLab\.umap/);
  assert.match(html, /author_assets\.py/);
  assert.match(html, /An unchanged retry may block again/);
  assert.match(html, /Check waits for independent review and completion of requested repairs/);
  assert.doesNotMatch(html, /Run checks again|Accept binary/);
});

test('a split-only blocker cannot hide the other author’s requested repairs', () => {
  const work = fixture();
  work.claude = lane('codex', 'unverified', 'CombatLab.umap', 'unavailable');
  const recovery = ui.pairRecovery(chain, work);
  assert.equal(recovery.action, null);
  const html = ui.pairRecoveryHTML(recovery, work);
  assert.match(html, /Saved contents are unavailable/);
  assert.match(html, /Outstanding repairs · Codex/);
  assert.match(html, /author_assets\.py/);
});

test('one author’s changes verdict retains its separate missing-evidence explanation', () => {
  const work = fixture();
  const review = {commit: 'current', key: 'material', by: 'codex', outcome: 'changes', reason: 'changes', reviewed: 2, total: 2,
    missing: ['build.py', 'level.uasset'], parts: {
      script: {outcome: 'changes', files: ['build.py']}, asset: {outcome: 'unverified', files: ['level.uasset']}
    }};
  work.claude = {files: 2, review: {by: 'codex', outcome: 'changes', current: true},
    status: reviewState({commit: 'current', files: [{path: 'build.py'}, {path: 'level.uasset'}], review}, names)};
  work.codex = lane('claude', 'pass', 'other.py');
  const recovery = ui.pairRecovery(chain, work), html = ui.pairRecoveryHTML(recovery, work);
  assert.equal(recovery.action, 'Retry fixes');
  assert.match(html, /Outstanding repairs: build\.py/);
  assert.match(html, /Missing verification evidence: level\.uasset/);
  assert.match(html, /Supply reviewable evidence/);
  assert.doesNotMatch(html, /Checks still failing/);
});

test('all recorded verdicts never imply verification; filenames and reasons are escaped', () => {
  const work = fixture();
  work.claude = lane('codex', 'unverified', '<img src=x>.uasset');
  work.claude.status.reviewed = work.claude.status.total = 10;
  const html = sharedFolderHTML(work, {review: ui.reviewCoverageHTML});
  assert.match(html, /10 of 10 parts reviewed/);
  assert.match(html, /reviewed does not mean passed/);
  assert.match(html, /Receiving every part does not establish/);
  assert.match(html, /may need repairs, review evidence, or an initial review/);
  assert.match(html, /&lt;img src=x&gt;\.uasset/);
  assert.doesNotMatch(html, /<img/);
  const recoveryHTML = ui.pairRecoveryHTML(ui.pairRecovery(chain, work), work);
  assert.match(recoveryHTML, /&lt;img src=x&gt;\.uasset/);
  assert.doesNotMatch(recoveryHTML, /<img/);
});

test('legacy unknown coverage is not invented and stale passes still need review', () => {
  const work = fixture();
  work.claude = {files: 1, review: {by: 'codex', current: false, outcome: 'pass'}};
  const html = ui.reviewCoverageHTML(work.claude.review);
  assert.match(html, /not recorded/);
  assert.match(html, /out of date/);
  assert.doesNotMatch(html, /parts reviewed/);
  assert.equal(ui.pairRecovery(chain, work).action, 'Resume review');
});

test('Decide recovery and active question states keep precedence over review blockers', () => {
  const work = fixture();
  const invalid = {...chain, messages: [{step: 1, state: 'done', text: 'No assignments'}, {step: 6}]};
  assert.equal(ui.pairRecovery(invalid, work).action, 'Retry Decide');
  for (const state of ['asking', 'running', 'queued', 'paused', 'waiting_limit'])
    assert.equal(ui.pairRecovery({...chain, latest: {state}}, work), null);
});

test('passing reviews keep no-checks-configured distinct from passed checks', () => {
  const work = {shared: true, claude: lane('codex', 'pass', 'a.py'), check: {state: 'unavailable'}};
  assert.equal(ui.pairRecovery(chain, work), null);
  const html = sharedFolderHTML(work, {review: ui.reviewCoverageHTML});
  assert.match(html, /Check · No checks configured/);
  assert.doesNotMatch(html, /Check · Passed/);
});
