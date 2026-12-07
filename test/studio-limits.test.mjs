import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sleeping, otherModelLimited, restReason, limitLabel } from '../public/studio-limits.js';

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
