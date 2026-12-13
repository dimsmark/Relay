// Account-wide readings, separate from project token accounting and scheduling holds.
// Credentials stay in this process. No prompts, login output or raw errors reach the UI.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn, execFile} from 'node:child_process';
import {createInterface} from 'node:readline';
import {command} from './agent-setup.mjs';

const clean = value => typeof value === 'string' ? value.replace(/[\x00-\x1f]/g, '').slice(0, 80) : null;
const stamp = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? (value < 1e12 ? value * 1000 : value) : typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const windowLabel = minutes => minutes === 300 ? '5-hour' : minutes === 10080 ? 'Weekly' : Number.isFinite(minutes) && minutes > 0 ? minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute` : 'Quota';
function limit(label, percent, resetsAt) {
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) return null;
  return {label: clean(label) || 'Quota', usedPercent: Math.min(100, percent), resetAt: stamp(resetsAt)};
}
export function codexQuota(data) {
  const buckets = data?.rateLimitsByLimitId && Object.keys(data.rateLimitsByLimitId).length ? Object.entries(data.rateLimitsByLimitId) : [['codex', data?.rateLimits]];
  const limits = [];
  for (const [id, bucket] of buckets.slice(0, 8)) {
    for (const key of ['primary', 'secondary']) {
      const w = bucket?.[key];
      if (!w) continue;
      limits.push(limit(windowLabel(w.windowDurationMins) + (id !== 'codex' ? ' · ' + (clean(bucket.limitName) || clean(id)) : ''), w.usedPercent, w.resetsAt));
    }
  }
  return {source: 'Codex account', limits: limits.filter(Boolean)};
}
export function claudeQuota(data) {
  let limits = [];
  if (Array.isArray(data?.limits)) limits = data.limits.slice(0, 16).map(w => limit(
    w.kind === 'session' ? '5-hour' : w.kind === 'weekly_all' ? 'Weekly' : w.kind === 'weekly_scoped' ? 'Weekly · ' + (clean(w.scope?.model?.display_name) || 'model') : clean(w.kind), w.percent, w.resets_at));
  if (!limits.some(Boolean)) limits = Object.entries(data || {}).filter(([key]) => key === 'five_hour' || key.startsWith('seven_day')).slice(0, 16).map(([key, w]) => limit(key === 'five_hour' ? '5-hour' : key === 'seven_day' ? 'Weekly' : 'Weekly · ' + key.slice(10), w?.utilization, w?.resets_at));
  return {source: 'Claude account', limits: limits.filter(Boolean)};
}
function failure(message, retryMs = 0) { return Object.assign(new Error(message), {safe: true, retryMs}); }
async function claudeCredentials(readFile, env) {
  try { return JSON.parse(await readFile(path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), '.credentials.json'), 'utf8'))?.claudeAiOauth; } catch { return null; }
}
// Private change marker only: never include credentials or this digest in state/logs.
export async function claudeCredentialVersion({readFile = fs.readFile, env = process.env} = {}) {
  const auth = await claudeCredentials(readFile, env);
  return auth?.accessToken ? createHash('sha256').update(JSON.stringify([auth.accessToken, auth.expiresAt ?? null])).digest('hex') : null;
}
export async function readClaudeQuota({fetchImpl = fetch, readFile = fs.readFile, env = process.env, now = Date.now} = {}) {
  const auth = await claudeCredentials(readFile, env);
  if (!auth?.accessToken) throw failure('Claude account limits unavailable; open Claude Code to check sign-in.');
  if (auth.expiresAt && auth.expiresAt <= now()) throw failure('Claude account limits are waiting for Claude Code to renew its access token.');
  const response = await fetchImpl('https://api.anthropic.com/api/oauth/usage', {headers: {Authorization: 'Bearer ' + auth.accessToken, 'anthropic-beta': 'oauth-2025-04-20'}, redirect: 'error', signal: AbortSignal.timeout(10000)});
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    const retryMs = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - now()) || 0;
    throw failure(response.status === 401 ? 'Claude quota request was not authorized; waiting for renewed Claude Code credentials.' : response.status === 403 ? 'Claude account limits access was denied; Claude Code may still be signed in.' : `Claude quota check failed (HTTP ${response.status}).`, Math.min(3600000, retryMs));
  }
  return claudeQuota(await response.json());
}
export function readCodexQuota({resolve = command, launch = spawn, timeout = 15000} = {}) {
  const bin = resolve('codex');
  if (!bin) return Promise.reject(failure('Install or select Codex to read account limits.'));
  return new Promise((resolveResult, reject) => {
    let settled = false, child, lines, timer;
    const finish = (error, data) => {
      if (settled) return; settled = true;
      clearTimeout(timer); lines?.close(); child?.stdin?.end();
      if (child?.pid) {
        if (process.platform === 'win32') execFile(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true}, () => {});
        else child.kill('SIGKILL');
      }
      error ? reject(error) : resolveResult(codexQuota(data));
    };
    try { child = launch(bin.file, [...bin.args, 'app-server'], {cwd: os.homedir(), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore']}); }
    catch { finish(failure('Codex quota reader could not start.')); return; }
    timer = setTimeout(() => finish(failure('Codex quota check timed out.')), timeout);
    child.on('error', () => finish(failure('Codex quota reader could not start.')));
    child.on('exit', () => finish(failure('Codex quota reader exited before returning limits.')));
    child.stdin.on('error', () => finish(failure('Codex quota reader disconnected.')));
    const send = message => { if (!settled) child.stdin.write(JSON.stringify(message) + '\n'); };
    let bytes = 0;
    child.stdout.on('data', chunk => { bytes += chunk.length; if (bytes > 1024 * 1024) finish(failure('Codex quota response was too large.')); });
    lines = createInterface({input: child.stdout});
    lines.on('line', line => {
      if (settled) return;
      let msg; try { msg = JSON.parse(line); } catch { return; }
      if (msg.id === 1) {
        if (msg.error) return finish(failure('Codex quota interface unavailable; update the CLI.'));
        send({method: 'initialized'});
        send({id: 2, method: 'account/rateLimits/read'});
      } else if (msg.id === 2) {
        finish(msg.error ? failure('Codex account limits unavailable; check Codex sign-in.') : null, msg.result);
      }
    });
    send({id: 1, method: 'initialize', params: {clientInfo: {name: 'relay_quota', title: 'Relay account limits', version: '1.0.0'}}});
  });
}
export function createQuotaMonitor({readers = {codex: readCodexQuota, claude: readClaudeQuota}, credentialVersions = readers.claude === readClaudeQuota ? {claude: claudeCredentialVersion} : {}, now = Date.now, enabled = true} = {}) {
  const entries = Object.fromEntries(['codex', 'claude'].map(id => [id, {limits: [], updatedAt: null, checkedAt: null, nextCheckAt: 0, error: null, checking: false}]));
  const pending = {}, failures = {}, versions = {}, credentialCheckAt = {}, retryNotBefore = {};
  const view = () => structuredClone(entries);
  function refresh() {
    if (!enabled) return Promise.resolve(view());
    return Promise.all(Object.keys(entries).map(id => {
      const entry = entries[id];
      if (pending[id]) return pending[id];
      pending[id] = Promise.resolve().then(async () => {
        if (credentialVersions[id] && now() >= (credentialCheckAt[id] || 0)) {
          credentialCheckAt[id] = now() + 5000;
          // Failed/partial file reads must not erase the last known marker.
          const version = await credentialVersions[id]().catch(() => null);
          if (version != null || !Object.hasOwn(versions, id)) {
            if (Object.hasOwn(versions, id) && version !== versions[id]) {
              failures[id] = 0;
              entry.nextCheckAt = retryNotBefore[id] || 0;
            }
            versions[id] = version;
          }
        }
        if (now() < entry.nextCheckAt) return;
        entry.checking = true;
        const result = await readers[id]();
        if (!result.limits?.length) throw failure('This account did not report quota windows.');
        Object.assign(entry, result, {updatedAt: now(), error: null}); failures[id] = 0;
        retryNotBefore[id] = 0;
        entry.nextCheckAt = now() + 180000;
      }).catch(error => {
        failures[id] = (failures[id] || 0) + 1;
        entry.error = error.safe ? error.message : 'Account quota check failed; retrying automatically.';
        retryNotBefore[id] = now() + Math.min(3600000, error.retryMs || 0);
        entry.nextCheckAt = Math.max(now() + 180000 * 2 ** Math.min(failures[id] - 1, 3), retryNotBefore[id]);
      }).finally(() => {if (entry.checking) entry.checkedAt = now(); entry.checking = false; delete pending[id];});
      return pending[id];
    })).then(view);
  }
  return {view, refresh};
}
