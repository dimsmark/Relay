import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {codexQuota, claudeQuota, readClaudeQuota, readCodexQuota, createQuotaMonitor, claudeCredentialVersion} from '../src/agents/provider-quotas.mjs';
import {quotaHTML,studioQuotaHTML} from '../public/agent-quotas.js';

test('Codex preserves actual window duration and named buckets, rejects unknown percentages', () => {
  const result = codexQuota({rateLimits: {primary: {usedPercent: 99}}, rateLimitsByLimitId: {
    codex: {primary: {usedPercent: 0, windowDurationMins: 300, resetsAt: 1797440735}, secondary: {usedPercent: 79, windowDurationMins: 10080}},
    fast: {limitName: 'Fast', primary: {usedPercent: 20, windowDurationMins: 15}, secondary: {usedPercent: null}}
  }});
  assert.deepEqual(result.limits.map(w => w.label), ['5-hour', 'Weekly', '15-minute · Fast']);
  assert.equal(result.limits[0].resetAt, 1797440735000);
  assert.equal(result.limits[0].usedPercent, 0);
});
test('Claude supports current scoped windows and legacy usage without inventing zero', () => {
  assert.deepEqual(claudeQuota({limits: [{kind: 'session', percent: 100}, {kind: 'weekly_scoped', percent: 70, scope: {model: {display_name: 'Fable'}}}, {kind: 'weekly_all'}]}).limits.map(w => [w.label, w.usedPercent]), [['5-hour', 100], ['Weekly · Fable', 70]]);
  assert.equal(claudeQuota({five_hour: {utilization: 0}, seven_day: {utilization: 92}, seven_day_sonnet: {utilization: 40}}).limits.length, 3);
  assert.equal(claudeQuota({five_hour: {utilization: null}}).limits.length, 0);
});
test('Claude credentials are read-only, sent only to the fixed HTTPS endpoint and never returned', async () => {
  let request;
  const result = await readClaudeQuota({readFile: async () => JSON.stringify({claudeAiOauth: {accessToken: 'private-test-token'}}), fetchImpl: async (url, options) => {request = {url, options}; return {ok: true, json: async () => ({five_hour: {utilization: 20}, secret: 'private-test-token'})};}});
  assert.equal(request.url, 'https://api.anthropic.com/api/oauth/usage');
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.options.headers.Authorization, 'Bearer private-test-token');
  assert.ok(!JSON.stringify(result).includes('private-test-token'));
  await assert.rejects(readClaudeQuota({readFile: async () => '{}'}), /check sign-in/);
  await assert.rejects(readClaudeQuota({now: () => 10, readFile: async () => JSON.stringify({claudeAiOauth: {accessToken: 'x', expiresAt: 9}}), fetchImpl: () => assert.fail('Expired token must not be sent')}), /waiting for Claude Code to renew/);
});

test('credential marker follows access-token renewal without exposing credentials', async () => {
  let auth = {accessToken: 'private-old', expiresAt: 123, refreshToken: 'private-refresh'};
  let requestedPath;
  const options = {env: {CLAUDE_CONFIG_DIR: 'custom-claude'}, readFile: async file => {requestedPath = file; return JSON.stringify({claudeAiOauth: auth});}};
  const first = await claudeCredentialVersion(options);
  assert.match(requestedPath, /custom-claude[\\/]\.credentials\.json$/);
  assert.match(first, /^[a-f0-9]{64}$/);
  auth.refreshToken = 'rotated';
  assert.equal(await claudeCredentialVersion(options), first);
  auth.accessToken = 'private-new';
  assert.notEqual(await claudeCredentialVersion(options), first);
  assert.equal(await claudeCredentialVersion({readFile: async () => '{'}), null);
});

test('Claude authorization failures describe the quota request, not a confirmed sign-out', async () => {
  for (const status of [401, 403]) {
    await assert.rejects(readClaudeQuota({readFile: async () => JSON.stringify({claudeAiOauth: {accessToken: 'private'}}), fetchImpl: async () => ({ok: false, status, headers: new Headers()})}), error => {
      assert.ok(error.safe);
      assert.doesNotMatch(error.message, /sign-in expired|signed out|private/);
      assert.match(error.message, status === 401 ? /quota request was not authorized/ : /limits access was denied/);
      return true;
    });
  }
});

test('credential renewal bypasses accumulated backoff, clears stale error and stays private', async () => {
  let clock = 1000, version = 'private-old-token-marker', reads = 0, fail = false;
  const result = {limits: [{label: '5-hour', usedPercent: 25}]};
  const monitor = createQuotaMonitor({now: () => clock, credentialVersions: {claude: async () => version}, readers: {
    codex: async () => result,
    claude: async () => {reads++; if (fail) throw Error('private-token'); return result;}
  }});
  await monitor.refresh(); fail = true;
  for (let i = 0; i < 4; i++) {clock = monitor.view().claude.nextCheckAt; await monitor.refresh();}
  assert.equal(monitor.view().claude.nextCheckAt - clock, 1440000);
  assert.equal(monitor.view().claude.updatedAt, 1000);
  const checked = monitor.view().claude.checkedAt;
  clock += 5000; await monitor.refresh();
  assert.equal(reads, 5); assert.equal(monitor.view().claude.checkedAt, checked);
  version = 'private-new-token-marker'; fail = false; clock += 5000;
  await Promise.all([monitor.refresh(), monitor.refresh()]);
  assert.equal(reads, 6); assert.equal(monitor.view().claude.error, null);
  assert.equal(monitor.view().claude.updatedAt, clock);
  assert.doesNotMatch(JSON.stringify(monitor.view()), /private/);
});

test('credentials appearing after a missing file trigger a prompt retry', async () => {
  let clock = 1000, version = null, reads = 0;
  const result = {limits: [{label: 'Weekly', usedPercent: 20}]};
  const monitor = createQuotaMonitor({now: () => clock, credentialVersions: {claude: async () => version}, readers: {codex: async () => result, claude: async () => {reads++; if (!version) throw Error('missing'); return result;}}});
  await monitor.refresh(); clock += 5000; version = 'signed-in'; await monitor.refresh();
  assert.equal(reads, 2); assert.equal(monitor.view().claude.error, null);
});

test('real Claude reader recovers from an expired credential file on the next renewal check', async () => {
  let clock = 1000, auth = {accessToken: 'old-test-token', expiresAt: 900}, requests = 0;
  const readFile = async () => JSON.stringify({claudeAiOauth: auth});
  const result = {limits: [{label: 'Weekly', usedPercent: 20}]};
  const monitor = createQuotaMonitor({now: () => clock, credentialVersions: {claude: () => claudeCredentialVersion({readFile})}, readers: {
    codex: async () => result,
    claude: () => readClaudeQuota({now: () => clock, readFile, fetchImpl: async (_url, options) => {
      requests++; assert.equal(options.headers.Authorization, 'Bearer renewed-test-token');
      return {ok: true, json: async () => ({five_hour: {utilization: 33}})};
    }})
  }});
  await monitor.refresh();
  assert.equal(requests, 0);
  assert.match(quotaHTML(monitor.view().claude), /waiting for Claude Code to renew/);
  auth = {accessToken: 'renewed-test-token', expiresAt: 999999}; clock += 5000;
  await monitor.refresh();
  assert.equal(requests, 1); assert.equal(monitor.view().claude.error, null);
  assert.match(quotaHTML(monitor.view().claude, clock), /33% used/);
});

test('renewal respects server Retry-After and transient credential reads do not cause extra requests', async () => {
  let clock = 1000, version = 'old', reads = 0;
  const result = {limits: [{label: 'Weekly', usedPercent: 20}]};
  const monitor = createQuotaMonitor({now: () => clock, credentialVersions: {claude: async () => version}, readers: {codex: async () => result, claude: async () => {reads++; if (reads === 1) throw Object.assign(Error('Slow down'), {safe: true, retryMs: 900000}); return result;}}});
  await monitor.refresh(); clock += 5000; version = 'new'; await monitor.refresh();
  assert.equal(reads, 1); assert.equal(monitor.view().claude.nextCheckAt, 901000);
  clock = 901000; await monitor.refresh(); assert.equal(reads, 2);
  clock += 5000; version = null; await monitor.refresh();
  clock += 5000; version = 'new'; await monitor.refresh(); assert.equal(reads, 2);
});
test('Codex only initializes and reads limits, never starts a thread or turn', async () => {
  const requests = [];
  const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough();
  child.stdin.on('data', bytes => {const msg = JSON.parse(bytes); requests.push(msg.method); if (msg.id === 1) queueMicrotask(() => child.stdout.write(JSON.stringify({id: 1, result: {}}) + '\n')); if (msg.id === 2) queueMicrotask(() => child.stdout.write(JSON.stringify({id: 2, result: {rateLimits: {primary: {usedPercent: 23, windowDurationMins: 300}}}}) + '\n'));});
  const result = await readCodexQuota({resolve: () => ({file: 'codex', args: []}), launch: () => child});
  assert.deepEqual(requests, ['initialize', 'initialized', 'account/rateLimits/read']);
  assert.equal(result.limits[0].usedPercent, 23);
});
test('monitor deduplicates reads, preserves stale values, sanitizes errors and backs off', async () => {
  let clock = 1000, count = 0, fail = false;
  const read = async () => {count++; if (fail) throw Error('secret raw provider response'); return {source: 'Account', limits: [{label: 'Weekly', usedPercent: 79, resetAt: null}]};};
  const monitor = createQuotaMonitor({readers: {codex: read, claude: read}, now: () => clock});
  await Promise.all([monitor.refresh(), monitor.refresh()]); assert.equal(count, 2);
  await monitor.refresh(); assert.equal(count, 2);
  clock += 180000; fail = true; await monitor.refresh();
  const stale = monitor.view().codex;
  assert.equal(stale.updatedAt, 1000); assert.equal(stale.limits[0].usedPercent, 79);
  assert.ok(!JSON.stringify(stale).includes('secret')); assert.ok(stale.error);
  clock += 180000; await monitor.refresh(); assert.equal(monitor.view().codex.nextCheckAt, clock + 360000);
  assert.equal(count, 6);
  const disabled = createQuotaMonitor({enabled: false, readers: {codex: read, claude: read}});
  await disabled.refresh(); assert.equal(count, 6);
});
test('Claude Retry-After overrides the normal polling interval', async () => {
  await assert.rejects(readClaudeQuota({readFile: async () => JSON.stringify({claudeAiOauth: {accessToken: 'x'}}), fetchImpl: async () => ({ok: false, status: 429, headers: new Headers({'retry-after': '900'})})}), error => error.safe && error.retryMs === 900000);
});
test('quota UI escapes source fields, marks stale and elapsed resets, never assumes allowance reset', () => {
  const html = quotaHTML({source: '<Account>', updatedAt: 1000, error: 'Offline', limits: [{label: '<Weekly>', usedPercent: 100, resetAt: 2000}]}, 1000000);
  assert.ok(html.includes('100% used')); assert.ok(html.includes('Stale')); assert.ok(html.includes('awaiting reading')); assert.ok(html.includes('&lt;Weekly&gt;')); assert.ok(!html.includes('<Account>'));
  assert.ok(quotaHTML({error: 'Sign in first'}).includes('Sign in first'));
});

test('embedded quota bars distinguish missing, zero, exhausted and disconnected readings',()=>{
  const q={updatedAt:1000,limits:[{label:'5-hour',usedPercent:0,resetAt:90000},{label:'Weekly · <model>',usedPercent:100,resetAt:2000}]};
  const html=studioQuotaHTML(q,1500);
  assert.ok(html.includes('0% used'));assert.ok(html.includes('exhausted'));assert.ok(html.includes('&lt;model&gt;'));
  assert.ok(studioQuotaHTML(q,3000).includes('Awaiting reset reading'));
  assert.ok(studioQuotaHTML(q,1500,true).includes('Stale'));
  assert.ok(studioQuotaHTML({error:'raw private error'}).includes('Limits unavailable'));
  assert.ok(studioQuotaHTML(null).includes('Checking limits'));
});
