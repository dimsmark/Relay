import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sleeping, otherModelLimited, restReason, limitLabel, effectiveLimit, quotaUncertain, restLabel } from '../public/studio-limits.js';
import {interpret} from '../public/studio-life.js';
import {projectWidgetState} from '../public/studio-project.js';

const now = 1_000_000;
const fable = {model: 'fable', resetAt: now + 3_600_000};

test('a usage limit on one model does not put the agent to sleep when Relay launches another', () => {
  // Settings now say Opus: Claude stays awake, and the other model's limit is still reported.
  assert.equal(sleeping(fable, now, 'opus'), false);
  assert.equal(otherModelLimited(fable, now, 'opus'), true);
  assert.equal(restReason({limits: {claude: fable}, models: {claude: 'opus'}}, 'claude', now), null);
  // Same model (any case) or the CLI default: Relay cannot tell it is different, so the agent sleeps.
  assert.equal(sleeping(fable, now, 'Fable'), true);
  assert.equal(sleeping(fable, now, ''), true);
  assert.equal(restReason({limits: {claude: fable}, models: {claude: 'fable'}}, 'claude', now), 'limit');
  // A limit that does not say which model hit it is treated as covering the agent.
  assert.equal(sleeping({resetAt: now + 1000}, now, 'opus'), true);
  // Expired limits cover nothing.
  assert.equal(sleeping({...fable, resetAt: now - 1}, now, 'fable'), false);
  assert.equal(otherModelLimited({...fable, resetAt: now - 1}, now, 'opus'), false);
  // An active run and a missing CLI take precedence, as before.
  assert.equal(restReason({limits: {claude: fable}, models: {claude: 'fable'}, active: {agent: 'claude'}}, 'claude', now), null);
  assert.equal(restReason({agents: {claude: false}}, 'claude', now), 'offline');
});

test('limit labels name the model that hit the limit', () => {
  assert.equal(limitLabel(fable, now), 'fable limit · Wakes in 1h 0m');
  assert.equal(limitLabel({resetAt: null}, now), 'Asleep · reset time unavailable');
});

const quotaState = (limits = [{label: '5-hour', usedPercent: 100, resetAt: now + 3600000}]) => ({
  agents: {claude: true}, limits: {claude: fable}, models: {claude: 'opus'},
  accountQuotas: {claude: {updatedAt: now, error: null, limits}}, skew: now - Date.now()
});

test('exhausted account quota overrides an unrelated model error and puts the idle actor in bed', () => {
  const state = quotaState();
  assert.equal(restReason(state, 'claude', now), 'limit');
  assert.equal(interpret(state).agents.claude.place, 'bed');
  assert.match(restLabel(state, 'claude', now), /Account limit/);
  state.accountQuotas.claude.limits[0].usedPercent = 99;
  assert.equal(restReason(state, 'claude', now), null);
  assert.notEqual(interpret(state).agents.claude.place, 'bed');
});

test('all active work overrides exhausted quotas, including parallel lanes and other tasks', () => {
  for (const work of [{active: {agent: 'claude', mode: 'claude'}}, {active: {agent: 'codex', lanes: [{agent: 'claude', state: 'running'}]}}, {busy: {claude: 1}}, {running: [{agent: 'claude'}]}]) {
    assert.equal(restReason({...quotaState(), ...work}, 'claude', now), null);
    assert.notEqual(interpret({...quotaState(), ...work}).agents.claude.place, 'bed');
  }
});

test('scoped quotas cover matching models only, including versioned Claude model IDs', () => {
  const state = quotaState([{label: 'Weekly · Sonnet', usedPercent: 100, resetAt: now + 1000}]);
  for (const model of ['opus', '', 'sonnetish']) {
    state.models.claude = model;
    state.limits = {};
    assert.equal(restReason(state, 'claude', now), null);
  }
  for (const model of ['sonnet', 'claude-sonnet-4-5', 'Sonnet 4.5']) {
    state.models.claude = model;
    assert.equal(restReason(state, 'claude', now), 'limit');
  }
});

test('stale, failed and disconnected readings cannot assert sleep or availability', () => {
  for (const change of [s => s.accountQuotas.claude.updatedAt = now - 600001, s => s.accountQuotas.claude.error = 'Unavailable', s => s.stale = true, s => s.accountQuotas.claude.updatedAt = null]) {
    const state = quotaState(); change(state);
    assert.equal(restReason(state, 'claude', now), null);
    assert.equal(quotaUncertain(state, 'claude', now), true);
    assert.match(restLabel(state, 'claude', now), /availability unknown/);
  }
});

test('expired windows await a new reading; remaining exhausted windows still cause sleep', () => {
  const state = quotaState([{label: '5-hour', usedPercent: 100, resetAt: now - 1}]);
  assert.equal(restReason(state, 'claude', now), null);
  assert.match(restLabel(state, 'claude', now), /availability unknown/);
  state.accountQuotas.claude.limits.push({label: 'Weekly', usedPercent: 100, resetAt: now + 86400000});
  assert.equal(effectiveLimit(state, 'claude', now).resetAt, now + 86400000);
  state.accountQuotas.claude.limits.push({label: '5-hour', usedPercent: 100, resetAt: null});
  assert.equal(effectiveLimit(state, 'claude', now).resetAt, null);
});

test('manual wake overrides an older quota but a newer exhausted reading confirms sleep', () => {
  const state = quotaState(); state.limits.claude = {...fable, manualWakeAt: now + 1};
  assert.equal(restReason(state, 'claude', now + 2), null);
  state.accountQuotas.claude.updatedAt = now + 2;
  assert.equal(restReason(state, 'claude', now + 2), 'limit');
});

test('the sanitized project viewer state retains enough information for quota sleep', () => {
  const state = quotaState();
  const view = projectWidgetState({now, project: {id: 'test'}, agents: state.agents, providerLimits: state.limits,
    settings: {claudeModel: 'opus'}, accountQuotas: state.accountQuotas}, 'test');
  assert.equal(restReason(view, 'claude', now), 'limit');
  view.accountQuotas.claude.limits[0].usedPercent = 20;
  assert.equal(restReason(view, 'claude', now), null);
  state.limits.claude = {...fable, manualWakeAt: now + 1};
  const awake = projectWidgetState({now, project: {id: 'test'}, agents: state.agents, providerLimits: state.limits,
    settings: {claudeModel: 'opus'}, accountQuotas: state.accountQuotas}, 'test');
  assert.equal(restReason(awake, 'claude', now + 2), null);
});
