import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createPermissions, describe, support, toolResult, publicRecord, previewLimit, serveMcp, forward, promptTool } from '../src/platform/permissions.mjs';
import { launchArgs, createParser, commandTools, runAgent } from '../src/agents/agents.mjs';
import { openStore } from '../src/core/storage.mjs';

const memoryStore = () => { const saved = new Map(); return {saved, savePermission: r => saved.set(r.id, (({input, ...rest}) => structuredClone(rest))(r)), permission: id => saved.get(id) || null}; };

test('what each provider can ask for: Claude prompts for commands with Project edits; Codex and read-only turns are policy blocks', () => {
  assert.equal(support('claude', 'project').mode, 'prompt');
  assert.equal(support('claude', 'read').mode, 'policy');
  for (const access of ['read', 'project']) assert.equal(support('codex', access).mode, 'policy');
  for (const agent of ['claude', 'codex']) assert.equal(support(agent, 'full').mode, 'none');
  assert.match(support('codex', 'read').text, /approval_policy="never"/);
});

test('launch arguments: the prompt tool and Bash are added only for a Claude Project-edits turn with a grant', () => {
  const grant = {args: () => ['--mcp-config', 'cfg.json', '--permission-prompt-tool', promptTool, '--permission-prompts', 'host']};
  const asking = launchArgs('claude', 'project', null, [], null, {permission: grant});
  assert.ok(asking.includes('--restricted') && asking.includes('--strict-mcp-config'));
  assert.equal(asking[asking.indexOf('--permission-prompt-tool') + 1], promptTool);
  assert.equal(asking[asking.indexOf('--tools') + 1], 'Read,Glob,Grep,Edit,Write,' + commandTools);
  assert.equal(commandTools, process.platform === 'win32' ? 'Bash,PowerShell' : 'Bash');
  assert.equal(asking[asking.indexOf('--permission-mode') + 1], 'acceptEdits');
  const plain = launchArgs('claude', 'project');
  assert.equal(plain[plain.indexOf('--tools') + 1], 'Read,Glob,Grep,Edit,Write');
  assert.ok(!plain.includes('--permission-prompt-tool'));
  const read = launchArgs('claude', 'read', null, [], null, {permission: grant});
  assert.ok(!read.includes('--permission-prompt-tool') && read.includes('dontAsk'));
  assert.ok(!launchArgs('codex', 'project', null, [], null, {permission: grant}).includes('--permission-prompt-tool'));
  // Without a grant, and for read-only, Full access and Codex turns, the arguments are exactly what they were.
  for (const [agent, access] of [['claude', 'project'], ['claude', 'read'], ['claude', 'full'], ['codex', 'read'], ['codex', 'project'], ['codex', 'full']]) {
    const sandbox = {windowsSandbox: 'unelevated'};
    assert.deepEqual(launchArgs(agent, access, null, [], null, sandbox), launchArgs(agent, access, null, [], null, {...sandbox, permission: null}));
    if (agent === 'codex' || access !== 'project') assert.deepEqual(launchArgs(agent, access, null, [], null, {...sandbox, permission: grant}), launchArgs(agent, access, null, [], null, sandbox), agent + ' ' + access);
  }
  // The Codex Windows sandbox option still applies when a grant is passed.
  assert.ok(launchArgs('codex', 'project', null, [], null, {windowsSandbox: 'unelevated', permission: grant}).includes('windows.sandbox="unelevated"'));
});

test('the action shown is exact but masks secrets; "allow" returns the stored input unchanged', () => {
  const d = describe('Bash', {command: 'curl -H "Authorization: Bearer abc123" https://x.test --token=s3cret', description: 'fetch'});
  assert.equal(d.kind, 'command');
  assert.match(d.action, /^Run a command: curl/);
  assert.ok(!d.action.includes('abc123') && !d.action.includes('s3cret'), d.action);
  assert.equal(describe('Read', {file_path: 'C:/x/y.txt'}).action, 'Read C:/x/y.txt');
  assert.deepEqual(toolResult({state: 'allowed', input: {command: 'ls'}}), {behavior: 'allow', updatedInput: {command: 'ls'}});
  for (const state of ['denied', 'expired', 'cancelled', 'interrupted']) assert.equal(toolResult({state}).behavior, 'deny');
});

test('broker lifecycle: one request per tool use, one answer, expiry, cancellation, tokens and projects', async () => {
  let clock = 1000;
  const store = memoryStore();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-perm-'));
  const broker = createPermissions(store, {url: 'http://127.0.0.1:1/api/agent-permission', waitMs: 60000, now: () => clock, configDir: dir});
  try {
    const grant = await broker.open({message: 7, task: 3, session: 's1', project: 'p1', agent: 'claude', access: 'project'});
    const config = JSON.parse(await fs.readFile(grant.file, 'utf8'));
    assert.equal(config.mcpServers.relay.env.RELAY_PERMISSION_TOKEN, grant.token);
    assert.deepEqual(config.mcpServers.relay.args.slice(-1), ['--mcp']);
    assert.equal(broker.request('wrong-token', {tool_name: 'Bash', input: {}}), null);

    const input = {command: 'node --test', description: 'tests'};
    const a = broker.request(grant.token, {tool_name: 'Bash', input, tool_use_id: 'tu1'});
    assert.equal(broker.request(grant.token, {tool_name: 'Bash', input: {command: 'rm -rf /'}, tool_use_id: 'tu1'}).id, a.id, 'same tool use → same request');
    assert.equal(broker.pending().length, 1);
    assert.ok(grant.waiting());
    assert.equal(store.saved.get(a.id).state, 'pending');
    assert.ok(!('input' in store.saved.get(a.id)), 'raw input is not persisted');

    // Long-poll: returns pending after the window, then resolves on the answer.
    assert.equal((await broker.wait(a.id, 10)).state, 'pending');
    const waiting = broker.wait(a.id, 5000);
    assert.equal(broker.respond(a.id, 'allow', {project: 'other'}).status, 404, 'another project cannot answer');
    assert.equal(broker.respond(a.id, 'maybe').status, 400);
    assert.ok(broker.respond(a.id, 'allow', {project: 'p1'}).ok);
    const settled = await waiting;
    assert.equal(settled.state, 'allowed');
    assert.deepEqual(toolResult(settled).updatedInput, input, 'exact input the user saw');
    assert.equal(broker.respond(a.id, 'deny', {project: 'p1'}).status, 409, 'second answer refused');
    assert.equal((await broker.wait(a.id, 10)).input.command, 'node --test', 'an ended request still answers the helper with its input');
    assert.ok(!grant.waiting());

    const b = broker.request(grant.token, {tool_name: 'Bash', input: {command: 'npm i'}, tool_use_id: 'tu2'});
    clock += 60001; broker.sweep();
    assert.equal(store.saved.get(b.id).state, 'expired');
    assert.equal(toolResult(await broker.wait(b.id, 10)).behavior, 'deny');

    const c = broker.request(grant.token, {tool_name: 'Bash', input: {command: 'git status'}, tool_use_id: 'tu3'});
    const pendingWait = broker.wait(c.id, 5000);
    await grant.close('cancelled');
    assert.equal((await pendingWait).state, 'cancelled');
    assert.equal(store.saved.get(c.id).state, 'cancelled');
    assert.ok(!existsSync(grant.file), 'config file removed');
    assert.equal(broker.request(grant.token, {tool_name: 'Bash', input: {}, tool_use_id: 'tu4'}), null, 'a closed run cannot ask');
    assert.deepEqual(publicRecord(store.saved.get(c.id)).choices, [], 'no choices once ended');
  } finally { broker.close(); await fs.rm(dir, {recursive: true, force: true}); }
});

test('broker: an input too large to show in full is Deny only (Allow refused, choices are deny)', async () => {
  const store = memoryStore();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-perm-big-'));
  const broker = createPermissions(store, {url: 'http://127.0.0.1:1/api/agent-permission', waitMs: 60000, configDir: dir});
  try {
    const grant = await broker.open({message: 1, task: 1, session: 's', project: 'p', agent: 'claude', access: 'project'});
    const big = broker.request(grant.token, {tool_name: 'Bash', input: {command: 'echo ' + 'x'.repeat(previewLimit)}, tool_use_id: 'big'});
    const shown = publicRecord(big);
    assert.equal(shown.previewComplete, false);
    assert.equal(shown.inputPreview, null);
    assert.deepEqual(shown.choices, ['deny']);
    const refused = broker.respond(big.id, 'allow', {project: 'p'});
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 409);
    assert.equal(big.state, 'pending', 'a refused Allow leaves the request waiting');
    assert.ok(broker.respond(big.id, 'deny', {project: 'p'}).ok);
    assert.equal(big.state, 'denied');

    // Just under the limit: complete, both choices, Allow works.
    const small = broker.request(grant.token, {tool_name: 'Bash', input: {command: 'echo ok'}, tool_use_id: 'small'});
    assert.deepEqual(publicRecord(small).choices, ['allow', 'deny']);
    assert.ok(broker.respond(small.id, 'allow', {project: 'p'}).ok);
    await grant.close('cancelled');
  } finally { broker.close(); await fs.rm(dir, {recursive: true, force: true}); }
});

test('parser: PowerShell commands, like Bash, keep the command limit while open and are saved as evidence', () => {
  for (const name of ['Bash', 'PowerShell']) {
    const p = createParser('claude');
    p.feed({type: 'assistant', message: {content: [{type: 'tool_use', id: 'c1', name, input: {command: 'Get-ChildItem'}}]}});
    assert.ok(p.state.open.has('c1'), name + ' is open (command limit applies)');
    p.feed({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 'c1', is_error: false}]}});
    assert.equal(p.state.open.size, 0, name + ' closed on its result');
    assert.deepEqual(p.evidence().checks, [{command: 'Get-ChildItem', ok: true, exit: null}], name + ' saved as evidence');
  }
});

test('storage: a request still pending when Relay closed becomes interrupted (never approved later)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-perm-db-'));
  try {
    let store = openStore(dir, dir);
    store.savePermission({id: 'r1', message: 1, task: 1, session: 's', project: 'p', agent: 'claude', tool: 'Bash', action: 'Run a command: ls', input: {command: 'ls'}, state: 'pending', created: 1, decided: null});
    assert.equal(store.permission('r1').state, 'pending');
    assert.ok(!('input' in store.permission('r1')));
    store.close();
    store = openStore(dir, dir);
    assert.equal(store.permission('r1').state, 'interrupted');
    assert.equal(store.permissionsFor('s').length, 1);
    store.close();
  } finally { await fs.rm(dir, {recursive: true, force: true}); }
});

test('parser: denials say whether Relay asked or the action was blocked by policy', () => {
  for (const [prompting, pattern] of [[false, /Blocked by policy \(Relay could not ask you\): Glob/], [true, /Not allowed: Glob/]]) {
    const p = createParser('claude', {prompting});
    p.feed({type: 'result', subtype: 'success', result: 'done', permission_denials: [{tool_name: 'Glob', tool_use_id: 'x'}]});
    assert.match(p.state.answer, pattern);
  }
});

test('MCP helper: initialize, list the approve tool, and forward a call until Relay answers', async () => {
  const input = new PassThrough(), output = new PassThrough();
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls++;
    assert.equal(opts.headers['x-relay-permission'], 'tok');
    const body = JSON.parse(opts.body);
    assert.equal(body.tool_use_id, 'tu9');
    return {ok: true, json: async () => calls < 2 ? {state: 'pending'} : {state: 'allowed', result: {behavior: 'allow', updatedInput: body.input}}};
  };
  serveMcp({input, output, env: {RELAY_PERMISSION_URL: 'http://x', RELAY_PERMISSION_TOKEN: 'tok'}, fetchImpl});
  const replies = [];
  output.on('data', b => replies.push(...String(b).split('\n').filter(Boolean).map(l => JSON.parse(l))));
  const send = m => input.write(JSON.stringify({jsonrpc: '2.0', ...m}) + '\n');
  send({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18'}});
  send({method: 'notifications/initialized'});
  send({id: 2, method: 'tools/list'});
  send({id: 3, method: 'tools/call', params: {name: 'approve', arguments: {tool_name: 'Bash', input: {command: 'ls'}, tool_use_id: 'tu9'}}});
  for (let i = 0; i < 50 && replies.length < 3; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(replies.find(r => r.id === 1).result.serverInfo.name, 'relay');
  assert.equal(replies.find(r => r.id === 2).result.tools[0].name, 'approve');
  assert.deepEqual(JSON.parse(replies.find(r => r.id === 3).result.content[0].text), {behavior: 'allow', updatedInput: {command: 'ls'}});
  assert.equal(calls, 2, 'pending → asked again with the same tool_use_id');
  // Relay unreachable: denied, never allowed.
  const down = await forward({tool_name: 'Bash', input: {}}, {url: 'http://x', token: 't', attempts: 1, fetchImpl: async () => { throw new Error('ECONNREFUSED'); }});
  assert.equal(down.behavior, 'deny');
});

// End to end through the real server, queue, runAgent and helper: a stand-in `claude` reads the
// --mcp-config Relay wrote, starts the real helper from it, asks for a command and reports the answer.
test('end to end: a Claude command request appears once, waits for Allow/Deny, resumes; Stop cancels; restart interrupts', {timeout: 120000}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-perm-e2e-'));
  const folder = path.join(root, 'project'), data = path.join(root, 'data'), bin = path.join(root, 'bin');
  await fs.mkdir(folder); await fs.mkdir(bin);
  const fake = `import {spawn} from 'node:child_process';import fs from 'node:fs';import {createInterface} from 'node:readline';
let prompt='';for await(const c of process.stdin)prompt+=c;
const args=process.argv.slice(2),emit=e=>console.log(JSON.stringify(e));
const at=f=>args[args.indexOf(f)+1];
if(!args.includes('--permission-prompt-tool')||!at('--tools').startsWith('Read,Glob,Grep,Edit,Write,Bash')){emit({type:'result',subtype:'success',result:'NO PROMPT TOOL '+args.join(' ')});process.exit(0);}
const cfg=JSON.parse(fs.readFileSync(at('--mcp-config'),'utf8')).mcpServers.relay;
const mcp=spawn(cfg.command,cfg.args,{env:{...process.env,...cfg.env},stdio:['pipe','pipe','inherit']});
const lines=createInterface({input:mcp.stdout});const waiting=new Map();
lines.on('line',l=>{const m=JSON.parse(l);waiting.get(m.id)?.(m);});
const call=(id,method,params)=>new Promise(r=>{waiting.set(id,r);mcp.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\\n');});
await call(1,'initialize',{protocolVersion:'2025-06-18'});
emit({type:'assistant',message:{content:[{type:'tool_use',id:'tu1',name:'Bash',input:{command:'node --test',description:'Run the tests'}}]}});
const answer=JSON.parse((await call(2,'tools/call',{name:'approve',arguments:{tool_name:'Bash',input:{command:'node --test',description:'Run the tests'},tool_use_id:'tu1'}})).result.content[0].text);
mcp.kill();
emit({type:'result',subtype:'success',result:answer.behavior==='allow'?'ALLOWED '+answer.updatedInput.command:'DENIED '+answer.message});
`;
  await fs.writeFile(path.join(bin, 'claude.mjs'), fake);
  if (process.platform === 'win32') await fs.writeFile(path.join(bin, 'claude.cmd'), '@node "%~dp0\\claude.mjs" %*');
  else { await fs.writeFile(path.join(bin, 'claude'), '#!/usr/bin/env node\n' + fake); await fs.chmod(path.join(bin, 'claude'), 0o755); }
  const setup = openStore(data, process.cwd()), project = setup.createProject('Permission test', await fs.realpath(folder)); setup.close();
  const port = 4421, base = 'http://127.0.0.1:' + port;
  const env = {...process.env, RELAY_PORT: String(port), RELAY_DATA_DIR: data, RELAY_PERMISSION_DIR: root};
  // No widget service: with STUDIO_WIDGET_PORT set, server.mjs would start a detached one this test never stops.
  for (const key of Object.keys(env)) if (['PATH', 'STUDIO_WIDGET_PORT'].includes(key.toUpperCase())) delete env[key];
  env.PATH = bin + path.delimiter + process.env.PATH;
  let child, log = '';
  const start = async (extra = {}) => {
    child = spawn(process.execPath, ['server.mjs'], {cwd: process.cwd(), windowsHide: true, env: {...env, ...extra}, stdio: 'pipe'});
    child.stderr.on('data', b => log += b); child.stdout.on('data', b => log += b);
    for (let i = 0; i < 100; i++) {
      if (child.exitCode != null) throw new Error(log);
      try { const s = await (await fetch(base + '/api/state?project=' + project.id)).json(); if (s.project?.id === project.id) return s; } catch {}
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('server did not start: ' + log);
  };
  const stop = async () => { if (child.exitCode == null) { child.kill(); await new Promise(r => child.once('close', r)); } };
  try {
    let state = await start();
    const post = async (route, body) => { const res = await fetch(base + '/api/' + route, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Relay-Token': state.token}, body: JSON.stringify({project: project.id, ...body})}); return {status: res.status, body: await res.json()}; };
    const poll = async (check, what) => { for (let i = 0; i < 200; i++) { const s = await (await fetch(base + '/api/state?project=' + project.id)).json(); const v = check(s); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error('timed out waiting for ' + what + '\n' + log); };
    const session = async id => (await fetch(base + '/api/session?id=' + id + '&project=' + project.id)).json();
    assert.equal(state.permissions.support.codex.project.mode, 'policy');
    assert.equal(state.permissions.support.claude.project.mode, 'prompt');

    // 1. Allow.
    const run1 = await post('run', {mode: 'claude', access: 'project', text: 'Run the tests', requestKey: randomUUID()});
    assert.equal(run1.status, 202, JSON.stringify(run1));
    const req1 = await poll(s => s.permissions.pending[0], 'first request');
    assert.equal(req1.agent, 'claude');
    assert.equal(req1.action, 'Run a command: node --test');
    assert.equal(req1.reason, 'Run the tests');
    assert.deepEqual(req1.choices, ['allow', 'deny']);
    assert.ok(!('input' in req1));
    // What the UI needs to offer Allow: the complete input that will run, and where it runs.
    assert.deepEqual(req1.inputPreview, {command: 'node --test', description: 'Run the tests'});
    assert.equal(req1.previewComplete, true);
    assert.deepEqual(req1.scope, [await fs.realpath(folder)], 'a command without its own cwd runs in the project folder');
    await new Promise(r => setTimeout(r, 400));
    assert.equal((await (await fetch(base + '/api/state?project=' + project.id)).json()).permissions.pending.length, 1, 'long-polls do not create a second request');
    // The helper endpoint refuses browsers and unknown runs.
    assert.equal((await fetch(base + '/api/agent-permission', {method: 'POST', headers: {'Content-Type': 'application/json', 'x-relay-permission': 'nope'}, body: '{}'})).status, 403);
    assert.equal((await fetch(base + '/api/agent-permission', {method: 'POST', headers: {'Content-Type': 'application/json', Origin: base}, body: '{}'})).status, 403);
    assert.equal((await post('permissions/answer', {id: req1.id, decision: 'allow'})).status, 200);
    assert.equal((await post('permissions/answer', {id: req1.id, decision: 'deny'})).status, 409, 'only the first answer counts');
    await poll(s => !s.active && s.permissions.pending.length === 0, 'run 1 to finish');
    let transcript = await session(run1.body.session);
    assert.equal(transcript.tasks.at(-1).state, 'done', JSON.stringify(transcript.tasks));
    assert.match(transcript.messages.at(-1).text, /^ALLOWED node --test/);
    assert.equal(transcript.permissions.at(-1).state, 'allowed');
    assert.deepEqual([transcript.permissions.at(-1).inputPreview, transcript.permissions.at(-1).previewComplete, transcript.permissions.at(-1).choices], [null, false, []], 'an answered request offers nothing and keeps no input');
    assert.equal(transcript.permissions.at(-1).message, transcript.messages.at(-1).id);

    // 2. Deny.
    const run2 = await post('run', {id: run1.body.session, mode: 'claude', access: 'project', text: 'Again', requestKey: randomUUID()});
    const req2 = await poll(s => s.permissions.pending[0], 'second request');
    assert.notEqual(req2.id, req1.id);
    assert.equal((await post('permissions/answer', {id: req2.id, decision: 'deny'})).status, 200);
    await poll(s => !s.active, 'run 2 to finish');
    transcript = await session(run2.body.session);
    assert.match(transcript.messages.at(-1).text, /^DENIED The user denied this in Relay/);

    // 3. Stop while waiting: the request is cancelled, not left pending.
    const run3 = await post('run', {id: run1.body.session, mode: 'claude', access: 'project', text: 'Third', requestKey: randomUUID()});
    const req3 = await poll(s => s.permissions.pending[0], 'third request');
    await poll(s => s.active?.phase === 'Waiting for your permission' && s.active, 'the waiting phase');
    assert.equal((await post('stop', {id: run3.body.session, task: run3.body.task})).status, 200);
    await poll(s => !s.active, 'run 3 to stop');
    transcript = await session(run1.body.session);
    assert.equal(transcript.permissions.find(p => p.id === req3.id).state, 'cancelled');
    assert.equal((await post('permissions/answer', {id: req3.id, decision: 'allow'})).status, 409, 'a cancelled request cannot be allowed later');

    // 4. Restart while waiting: interrupted, never approved.
    await post('run', {id: run1.body.session, mode: 'claude', access: 'project', text: 'Fourth', requestKey: randomUUID()});
    const req4 = await poll(s => s.permissions.pending[0], 'fourth request');
    await stop();
    state = await start();
    transcript = await session(run1.body.session);
    assert.equal(transcript.permissions.find(p => p.id === req4.id).state, 'interrupted');
    assert.equal(state.permissions.pending.length, 0);
    assert.equal((await post('permissions/answer', {id: req4.id, decision: 'allow'})).status, 409);

    // 5. Nobody answers: the request expires and is denied (wait shortened for the test).
    await stop();
    state = await start({RELAY_PERMISSION_WAIT_MS: '1500'});
    assert.equal(state.permissions.waitMinutes, 0.025);
    const run5 = await post('run', {id: run1.body.session, mode: 'claude', access: 'project', text: 'Fifth', requestKey: randomUUID()});
    const req5 = await poll(s => s.permissions.pending[0], 'fifth request');
    await poll(s => !s.active, 'run 5 to finish after expiry');
    transcript = await session(run5.body.session);
    assert.equal(transcript.permissions.find(p => p.id === req5.id).state, 'expired');
    assert.match(transcript.messages.at(-1).text, /^DENIED Nobody answered this permission request/);
    assert.equal((await post('permissions/answer', {id: req5.id, decision: 'allow'})).status, 409, 'an expired request cannot be allowed later');
  } finally {
    await stop();
    await fs.rm(root, {recursive: true, force: true}).catch(() => {});
  }
});

// The inactivity limit does not stop a run while its permission request waits for you; the grant always closes.
test('runAgent: the inactivity limit pauses while a request waits, and the grant is closed when the run ends', {timeout: 30000}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-perm-idle-'));
  const bin = path.join(root, 'bin');
  await fs.mkdir(bin);
  // Silent for 1.5 s (three times the inactivity limit below), then answers with the arguments it got.
  const fake = "let p='';for await(const c of process.stdin)p+=c;await new Promise(r=>setTimeout(r,1500));" +
    "console.log(JSON.stringify({type:'result',subtype:'success',result:'DONE '+process.argv.slice(2).join(' ')}));";
  await fs.writeFile(path.join(bin, 'claude.mjs'), fake);
  if (process.platform === 'win32') await fs.writeFile(path.join(bin, 'claude.cmd'), '@node "%~dp0\\claude.mjs" %*');
  else { await fs.writeFile(path.join(bin, 'claude'), '#!/usr/bin/env node\n' + fake); await fs.chmod(path.join(bin, 'claude'), 0o755); }
  const savedPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + savedPath;
  try {
    const run = (access, permissions, phases = []) => runAgent({agent: 'claude', access, folder: root, prompt: 'x', permissions,
      timeouts: {idle: 500, command: 500}, signal: new AbortController().signal, onUpdate: (_, phase) => phases.push(phase), onUsage() {}});
    // Without a waiting request the silent run is stopped for inactivity.
    await assert.rejects(run('project', null), /no progress events/);
    let closed = null, opened = null;
    const grant = {args: () => ['--marker'], waiting: () => true, close: async reason => { closed = reason; }};
    const phases = [];
    const answer = await run('project', {broker: {open: async meta => { opened = meta; return grant; }}, meta: {message: 1, task: 2, session: 's', project: 'p'}}, phases);
    assert.match(answer, /^DONE .*--marker/, 'the grant arguments reach the CLI');
    assert.ok(phases.includes('Waiting for your permission'), phases.join());
    assert.deepEqual(opened, {message: 1, task: 2, session: 's', project: 'p', agent: 'claude', access: 'project', folder: root});
    assert.equal(closed, 'cancelled', 'closed when the run ended');
    // A read-only turn never opens a grant (and so is stopped for inactivity as before).
    let asked = 0;
    await assert.rejects(run('read', {broker: {open: async () => { asked++; return grant; }}, meta: {}}), /no progress events/);
    assert.equal(asked, 0);
  } finally {
    process.env.PATH = savedPath;
    await fs.rm(root, {recursive: true, force: true}).catch(() => {});
  }
});
