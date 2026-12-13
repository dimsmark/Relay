// Permission requests: when an agent wants to do something its permissions don't already allow, Relay
// asks the user and passes the answer back. Only where the provider has a supported approval channel:
//
// - Claude Code (`claude -p`): `--permission-prompt-tool mcp__relay__approve` with `--permission-prompts host`.
//   Claude calls that MCP tool (served by this file, run as `node permissions.mjs --mcp`) with the tool name,
//   its exact input and the tool_use_id, and waits for {"behavior":"allow"|"deny"}. The helper forwards the
//   call to Relay (POST /api/agent-permission, bound to one run by a random token) and long-polls the answer.
// - Codex (`codex exec`): runs with approval_policy="never". Its sandbox decides on its own and nothing is
//   asked, so a blocked action is shown as "Blocked by policy" — never with an Allow button that can't work.
// - Full access needs no prompts (Claude: bypassPermissions; Codex: no sandbox).
//
// Lifecycle (see test/permissions.test.mjs):
// - One record per (run, tool_use_id): the helper's repeated long-polls never create a second request.
// - pending → allowed | denied (the user, once: a second answer is refused) | expired (no answer within
//   the wait limit) | cancelled (the run ended: Stop, error, finish) | interrupted (Relay restarted).
//   Only "allowed" lets the action run; every other end state answers "deny" with the reason.
// - "Allow" returns the exact input the user was shown (stored at request time), never a later variant.
// - While a request is pending the run's inactivity timer is paused (agents.mjs); the other agent of a
//   Build together stage keeps running.
// - Restart: pending records become "interrupted" (storage.mjs); the agent process is gone, so nothing is
//   approved or replayed later.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';

export const promptTool = 'mcp__relay__approve';
export const defaultWaitMinutes = 15;
export const choices = ['allow', 'deny'];
const self = fileURLToPath(import.meta.url);

// What each provider can do with a permission request at each access level.
// mode: 'prompt' (Relay asks you), 'policy' (the provider's own rules decide; Relay can't ask), 'none' (nothing to ask).
export function support(agent, access) {
  if (access === 'full') return {mode: 'none', text: 'Full access: the agent does not ask for permission.'};
  // Claude runs with --restricted: its file tools are confined to the working folder by the CLI itself,
  // so a read or edit outside it is refused without any prompt. What it can ask for is a command (Bash, or
  // PowerShell on Windows). Claude Code decides which commands need asking: it may run some it treats as safe
  // without a prompt, so this does not promise that every command is asked.
  if (agent === 'claude') return access === 'read'
    ? {mode: 'policy', text: 'Read-only turn: Claude Code can read the project folder only and cannot run commands. Relay cannot grant more in this turn; choose Project edits or Full access for the task.'}
    : {mode: 'prompt', text: 'Claude Code edits project files freely. When it wants to run a command it would ask about, Relay asks you first (Allow once or Deny); it may run some commands it treats as safe without asking. Files outside the project folder stay blocked by policy.'};
  return {mode: 'policy', text: 'Codex runs without approval prompts (approval_policy="never"). Its ' + (access === 'read' ? 'read-only' : 'workspace-write') +
    ' sandbox decides on its own, so Relay cannot ask you: a blocked action shows as Blocked by policy. Choose Full access for the task if Codex needs more.'};
}
export const supportTable = () => Object.fromEntries(['claude', 'codex'].map(a => [a, Object.fromEntries(['read', 'project', 'full'].map(x => [x, support(a, x)]))]));

// Secrets in commands and URLs are masked in what Relay shows and stores; the agent still receives its
// own exact input when you allow it.
const mask = text => String(text ?? '')
  .replace(/(authorization:\s*(?:bearer\s+|basic\s+|token\s+)?|bearer\s+)[^\s"']+/gi, '$1•••')
  .replace(/((?:api[_-]?key|token|secret|password|passwd|pwd)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1•••')
  .replace(/(--?(?:api[_-]?key|token|secret|password)[= ])("[^"]*"|'[^']*'|\S+)/gi, '$1•••')
  .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{12,})\b/g, '•••')
  .replace(/:\/\/[^\s/:@]+:[^\s/@]+@/g, '://•••@');
const clip = (text, n) => { const s = mask(text); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// The exact action as the user sees it. kind: command | read | edit | web | tool.
export function describe(tool, input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const file = i.file_path || i.notebook_path || i.path || '';
  switch (tool) {
    case 'Bash': case 'PowerShell':
      return {kind: 'command', action: 'Run a command: ' + clip(i.command, 2000), scope: i.cwd ? [clip(i.cwd, 400)] : [], reason: clip(i.description, 300) || null};
    case 'Read': case 'NotebookRead':
      return {kind: 'read', action: 'Read ' + clip(file, 600), scope: [clip(file, 600)], reason: null};
    case 'Glob': case 'Grep':
      return {kind: 'read', action: (tool === 'Glob' ? 'List files matching ' : 'Search for ') + clip(i.pattern, 300) + (i.path ? ' in ' + clip(i.path, 400) : ''), scope: i.path ? [clip(i.path, 600)] : [], reason: null};
    case 'Edit': case 'MultiEdit': case 'Write': case 'NotebookEdit':
      return {kind: 'edit', action: (tool === 'Write' ? 'Write ' : 'Edit ') + clip(file, 600), scope: [clip(file, 600)], reason: null};
    case 'WebFetch': case 'WebSearch':
      return {kind: 'web', action: (tool === 'WebFetch' ? 'Fetch ' + clip(i.url, 600) : 'Search the web for ' + clip(i.query, 300)), scope: i.url ? [clip(i.url, 600)] : [], reason: null};
  }
  const keys = Object.keys(i).slice(0, 8).join(', ');
  return {kind: 'tool', action: 'Use ' + clip(tool, 120) + (keys ? ' (' + clip(keys, 200) + ')' : ''), scope: [], reason: null};
}

const ended = {allowed: 1, denied: 1, expired: 1, cancelled: 1, interrupted: 1};
const denyMessage = r => ({
  denied: 'The user denied this in Relay. Do not retry the same action; continue without it or explain what you need.',
  expired: 'Nobody answered this permission request in Relay in time, so it was denied. Continue without it and report what you could not do.',
  cancelled: 'This run ended before the user answered, so the request was denied.',
  interrupted: 'Relay restarted before the user answered, so the request was denied.'
}[r.state] || 'Denied.');
// The answer Claude's permission-prompt tool returns.
export const toolResult = r => r.state === 'allowed' ? {behavior: 'allow', updatedInput: r.input} : {behavior: 'deny', message: denyMessage(r)};

// The broker. `store` persists records (storage.mjs: savePermission, permission); everything else is in memory.
export function createPermissions(store, {url, waitMs = defaultWaitMinutes * 60000, now = Date.now, configDir = process.env.RELAY_PERMISSION_DIR || os.tmpdir()} = {}) {
  const grants = new Map();     // token → grant
  const live = new Map();       // record id → {record, grant, waiters:Set<fn>}
  const settle = (entry, patch) => {
    if (ended[entry.record.state]) return false;
    Object.assign(entry.record, patch, {decided: now()});
    store.savePermission?.(entry.record);
    for (const w of entry.waiters) w(entry.record);
    entry.waiters.clear();
    live.delete(entry.record.id);
    entry.grant.pending.delete(entry.record.id);
    return true;
  };
  const sweep = () => { for (const e of [...live.values()]) if (now() >= e.record.expires) settle(e, {state: 'expired', by: 'timeout'}); };
  const timer = setInterval(sweep, 5000); timer.unref?.();
  // Config files left by runs of a Relay that was killed. Their tokens died with it; anything older than an
  // hour is not a starting run of another Relay instance (Claude reads the file at launch).
  fs.readdir(configDir).then(names => Promise.all(names.filter(n => /^relay-permission-[0-9a-f]{12}\.json$/.test(n)).map(async n => {
    const file = path.join(configDir, n), s = await fs.stat(file).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 3600000) await fs.rm(file, {force: true}).catch(() => {});
  }))).catch(() => {});

  // One grant per agent run that may ask. meta: {message, task, session, project, agent, access}.
  async function open(meta) {
    const token = randomBytes(24).toString('hex');
    const file = path.join(configDir, 'relay-permission-' + token.slice(0, 12) + '.json');
    const config = {mcpServers: {relay: {type: 'stdio', command: process.execPath, args: [self, '--mcp'],
      env: {RELAY_PERMISSION_URL: url, RELAY_PERMISSION_TOKEN: token}}}};
    await fs.writeFile(file, JSON.stringify(config), {mode: 0o600});
    const grant = {token, meta, file, pending: new Set(), byUse: new Map(), closed: false,
      args: () => ['--mcp-config', file, '--permission-prompt-tool', promptTool, '--permission-prompts', 'host'],
      waiting: () => grant.pending.size > 0,
      close: async (reason = 'cancelled') => {
        if (grant.closed) return;
        grant.closed = true;
        for (const id of [...grant.pending]) { const e = live.get(id); if (e) settle(e, {state: reason, by: 'relay'}); }
        grants.delete(token);
        await fs.rm(file, {force: true}).catch(() => {});
      }};
    grants.set(token, grant);
    return grant;
  }

  // From the helper: creates the request once per tool_use_id, or returns the existing one.
  function request(token, {tool_name, input, tool_use_id} = {}) {
    const grant = grants.get(String(token || ''));
    if (!grant || grant.closed) return null;
    const use = String(tool_use_id || '').slice(0, 200) || null;
    if (use && grant.byUse.has(use)) return grant.byUse.get(use);
    const tool = String(tool_name || 'unknown').slice(0, 120);
    const shown = describe(tool, input);
    const m = grant.meta;
    // Scope: what the action names, else the folder the agent runs in (a command without its own cwd runs there).
    const scope = shown.scope.length ? shown.scope : m.folder ? [String(m.folder)] : [];
    const record = {id: randomUUID(), message: m.message ?? null, task: m.task ?? null, session: m.session ?? null, project: m.project ?? null,
      agent: m.agent, access: m.access || null, tool, kind: shown.kind, action: shown.action, scope, reason: shown.reason,
      input: input && typeof input === 'object' ? input : {}, digest: createHash('sha256').update(JSON.stringify(input ?? null)).digest('hex').slice(0, 16),
      toolUse: use, choices, state: 'pending', by: null, created: now(), decided: null, expires: now() + waitMs};
    store.savePermission?.(record);
    const entry = {record, grant, waiters: new Set()};
    live.set(record.id, entry);
    grant.pending.add(record.id);
    if (use) grant.byUse.set(use, record);
    return record;
  }

  // Resolves with the record when it ends, or after `ms` with the still-pending record.
  function wait(id, ms) {
    const e = live.get(id);
    // Ended: the run's own copy (it holds the exact input an "allow" returns), else the saved record.
    if (!e) {
      for (const g of grants.values()) for (const r of g.byUse.values()) if (r.id === id) return Promise.resolve(r);
      return Promise.resolve(store.permission?.(id) || null);
    }
    sweep();
    if (ended[e.record.state]) return Promise.resolve(e.record);
    return new Promise(resolve => {
      const done = r => { clearTimeout(t); resolve(r); };
      const t = setTimeout(() => { e.waiters.delete(done); resolve(e.record); }, Math.max(0, Math.min(ms, e.record.expires - now())));
      e.waiters.add(done);
    });
  }

  // From the user. Only the first answer to a pending request counts.
  function respond(id, decision, {project} = {}) {
    if (!choices.includes(decision)) return {ok: false, status: 400, error: 'Choose Allow or Deny.'};
    const e = live.get(String(id));
    if (!e) {
      const saved = store.permission?.(String(id));
      if (!saved || (project && saved.project !== project)) return {ok: false, status: 404, error: 'Permission request not found.'};
      return {ok: false, status: 409, error: 'This request was already ' + saved.state + '.', record: saved};
    }
    if (project && e.record.project !== project) return {ok: false, status: 404, error: 'Permission request not found.'};
    sweep();
    if (ended[e.record.state]) return {ok: false, status: 409, error: 'This request was already ' + e.record.state + '.', record: e.record};
    // Deny only: an input too large to show in full can't be approved, since you couldn't see what Allow runs.
    if (decision === 'allow' && !approvable(e.record))
      return {ok: false, status: 409, error: 'This request is too large to show in full, so it can only be denied.', record: e.record};
    settle(e, {state: decision === 'allow' ? 'allowed' : 'denied', by: 'user'});
    return {ok: true, record: e.record};
  }

  const pending = filter => [...live.values()].map(e => e.record).filter(r => !filter || filter(r));
  return {open, request, wait, respond, pending, sweep, close: () => clearInterval(timer), grants};
}

// What the browser gets. `action` is a short, masked summary. While a request is pending, `inputPreview` is
// the complete, unmasked tool input — exactly what "allow" authorizes (toolResult returns this same object) —
// and `previewComplete` says so; you can't approve what you can't see. Only the in-memory record of a pending
// request has the input; the saved record keeps the masked summary, so secrets are not written to the database.
// An input over `previewLimit` characters is not offered for approval (Deny only).
export const previewLimit = 100000;
// Whether a pending record's complete input can be shown, and so approved.
export function approvable(r) {
  return !!(r && r.state === 'pending' && r.input && typeof r.input === 'object' && JSON.stringify(r.input).length <= previewLimit);
}
export function publicRecord(r) {
  if (!r) return r;
  const complete = approvable(r);
  return {id: r.id, message: r.message, task: r.task, session: r.session, agent: r.agent, access: r.access, tool: r.tool, kind: r.kind,
    action: r.action, scope: r.scope || [], reason: r.reason, inputPreview: complete ? r.input : null, previewComplete: !!complete, digest: r.digest || null,
    choices: r.state !== 'pending' ? [] : complete ? r.choices || choices : ['deny'], state: r.state, by: r.by, created: r.created, decided: r.decided, expires: r.expires};
}

// ---------------------------------------------------------------------------------------------------
// The MCP helper Claude Code starts (`node permissions.mjs --mcp`): newline-delimited JSON-RPC on stdio.
export async function forward(call, {url, token, fetchImpl = fetch, pollMs = 20000, attempts = 4} = {}) {
  const body = {tool_name: call.tool_name, input: call.input ?? {}, tool_use_id: call.tool_use_id || randomUUID(), wait: pollMs};
  let failures = 0;
  for (;;) {
    try {
      const res = await fetchImpl(url, {method: 'POST', headers: {'content-type': 'application/json', 'x-relay-permission': token}, body: JSON.stringify(body)});
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return {behavior: 'deny', message: 'Relay refused the permission request: ' + (data.error || res.status) + '.'};
      if (data.result) return data.result;
      failures = 0;
    } catch (error) {
      if (++failures >= attempts) return {behavior: 'deny', message: 'Relay could not be reached to ask the user (' + error.message + '), so this was denied.'};
      await new Promise(r => setTimeout(r, 1000));
    }
  }
}
export function serveMcp({input = process.stdin, output = process.stdout, env = process.env, fetchImpl} = {}) {
  const write = msg => output.write(JSON.stringify({jsonrpc: '2.0', ...msg}) + '\n');
  const tool = {name: 'approve', description: 'Asks the user in Relay whether a tool call may run. Used by Claude Code as its permission prompt tool.',
    inputSchema: {type: 'object', properties: {tool_name: {type: 'string'}, input: {type: 'object'}, tool_use_id: {type: 'string'}}, required: ['tool_name', 'input']}};
  const lines = createInterface({input, crlfDelay: Infinity});
  lines.on('line', async line => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id === undefined) return; // notifications
    try {
      if (m.method === 'initialize') return write({id: m.id, result: {protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: {tools: {}}, serverInfo: {name: 'relay', version: '1.0.0'}}});
      if (m.method === 'ping') return write({id: m.id, result: {}});
      if (m.method === 'tools/list') return write({id: m.id, result: {tools: [tool]}});
      if (m.method === 'tools/call' && m.params?.name === 'approve') {
        const result = await forward(m.params.arguments || {}, {url: env.RELAY_PERMISSION_URL, token: env.RELAY_PERMISSION_TOKEN, fetchImpl});
        return write({id: m.id, result: {content: [{type: 'text', text: JSON.stringify(result)}]}});
      }
      write({id: m.id, error: {code: -32601, message: 'Method not found'}});
    } catch (error) { write({id: m.id, error: {code: -32603, message: String(error.message || error)}}); }
  });
  return lines;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href && process.argv.includes('--mcp')) serveMcp();
