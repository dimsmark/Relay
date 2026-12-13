import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, utimesSync, statSync, unlinkSync, chmodSync, existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {launchArgs, runAgent, buildPrompt} from '../src/agents/agents.mjs';
import {configureAgentPaths} from '../src/agents/agent-setup.mjs';
import {fileFingerprint, fileChanges, changeBriefing, usageDelta, threadContext, tooLarge, unseen, configKey, turnLimit, threadLogSize, compactedSince, freshReasons} from '../src/agents/agent-threads.mjs';

const temp = (t, name) => { const dir = mkdtempSync(path.join(os.tmpdir(), name)); t.after(() => rmSync(dir, {recursive: true, force: true})); return dir; };

/* ---------- Helpers ---------- */
test('launch arguments: resume continues a saved thread, sandbox options stay on exec, default stays ephemeral', () => {
  const id = randomUUID();
  const fresh = launchArgs('codex', 'read', 'm', [], null, {windowsSandbox: null});
  assert(fresh.includes('--ephemeral'));
  assert(!fresh.includes('resume'));
  const saved = launchArgs('codex', 'read', 'm', [], null, {windowsSandbox: null, persist: true});
  assert(!saved.includes('--ephemeral') && !saved.includes('resume'));
  assert.deepEqual(saved.filter(a => a !== '--ephemeral'), fresh.filter(a => a !== '--ephemeral'));
  const resumed = launchArgs('codex', 'project', 'm', ['a.png'], null, {windowsSandbox: null, thread: id});
  assert(!resumed.includes('--ephemeral'));
  const at = resumed.indexOf('resume');
  assert.equal(resumed[at + 1], id);
  assert(resumed.indexOf('--sandbox') < at, 'sandbox is an exec option, before resume');
  assert.equal(resumed[resumed.indexOf('--sandbox') + 1], 'workspace-write');
  assert(resumed.indexOf('--image=a.png') > at && resumed.indexOf('--model') > at);
  assert.equal(resumed.at(-1), '-');
  assert.throws(() => launchArgs('codex', 'read', 'm', [], null, {thread: 'x; rm -rf'}), /Invalid Codex thread ID/);
});

test('file comparison finds edits made outside any agent tool, including same-size same-time edits', async t => {
  const dir = temp(t, 'relay-fp-');
  writeFileSync(path.join(dir, 'a.txt'), 'alpha');
  writeFileSync(path.join(dir, 'b.txt'), 'bravo');
  writeFileSync(path.join(dir, 'gone.txt'), 'x');
  mkdirSync(path.join(dir, '.hidden'));
  writeFileSync(path.join(dir, '.hidden', 'skip.txt'), 'x');
  const before = await fileFingerprint(dir);
  assert.deepEqual(Object.keys(before.files).sort(), ['a.txt', 'b.txt', 'gone.txt']);
  // Same size and modification time, different content: only the hash can tell.
  const {mtime} = statSync(path.join(dir, 'a.txt'));
  writeFileSync(path.join(dir, 'a.txt'), 'ALPHA');
  utimesSync(path.join(dir, 'a.txt'), mtime, mtime);
  // Touched but unchanged: not reported.
  utimesSync(path.join(dir, 'b.txt'), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  writeFileSync(path.join(dir, 'new.txt'), 'n');
  unlinkSync(path.join(dir, 'gone.txt'));
  const changes = fileChanges(before, await fileFingerprint(dir));
  assert.deepEqual(changes, {added: ['new.txt'], changed: ['a.txt'], deleted: ['gone.txt'], complete: true});
  const lines = changeBriefing(changes);
  assert.match(lines[0], /changed on disk since your last turn/);
  assert(lines.includes('- added: new.txt') && lines.includes('- changed: a.txt') && lines.includes('- deleted: gone.txt'));
  // Above the file cap the list is marked incomplete.
  const capped = await fileFingerprint(dir, {maxFiles: 1});
  assert.equal(capped.complete, false);
  assert.match(changeBriefing(fileChanges(capped, capped)).join('\n'), /may be incomplete/);
  assert.match(changeBriefing(null)[0], /no record of the project files/);
  assert.match(changeBriefing({added: [], changed: [], deleted: [], complete: true})[0], /No project files changed/);
});

test('usage after a resume is the difference from the starting totals', () => {
  const base = {input: 100, read: 50, write: 0, output: 9, model: 'm'};
  assert.deepEqual(usageDelta({input: 130, read: 1000, write: 0, output: 18, model: 'm', cost: null}, base), {input: 30, read: 950, write: 0, output: 9, model: 'm', cost: null});
  assert.deepEqual(usageDelta({input: 5, read: 0, write: 0, output: 1}, null), {input: 5, read: 0, write: 0, output: 1});
  // Totals below the start: the CLI reported per-run usage, which is used as it is.
  const own = {input: 40, read: 10, write: 0, output: 3};
  assert.deepEqual(usageDelta(own, base), own);
});

test('thread size comes from Codex’s saved session file, with a turn cap when it cannot be read', async t => {
  const home = temp(t, 'relay-codexhome-'), id = randomUUID();
  const day = path.join(home, 'sessions', '2026', '12', '09');
  mkdirSync(day, {recursive: true});
  const record = (n, window) => JSON.stringify({type: 'event_msg', payload: {type: 'token_count', info: {last_token_usage: {input_tokens: n}, model_context_window: window}}});
  writeFileSync(path.join(day, 'rollout-2026-12-09T10-00-00-' + id + '.jsonl'), [record(1000, 258400), '{"type":"other"}', record(160000, 258400), '{"type":"tail"}'].join('\n') + '\n');
  assert.deepEqual(await threadContext(id, home), {tokens: 160000, window: 258400});
  assert.equal(await threadContext(randomUUID(), home), null);
  assert.equal(await threadContext('../../etc', home), null);
  assert.equal(tooLarge({context_tokens: 160000, context_window: 258400, turns: 1}), true);
  assert.equal(tooLarge({context_tokens: 100000, context_window: 258400, turns: 1}), false);
  assert.equal(tooLarge({context_tokens: 100000, context_window: 128000, turns: 1}), true, '60% of a smaller window');
  assert.equal(tooLarge({context_tokens: null, turns: turnLimit}), true);
  assert.equal(tooLarge({context_tokens: null, turns: 2}), false);
});

test('a resumed thread is sent later messages and earlier ones that were still running', () => {
  const list = [1, 2, 3, 4, 5, 6].map(id => ({id}));
  assert.deepEqual(unseen(list, 4, [2]).map(m => m.id), [2, 5, 6]);
  assert.notEqual(configKey({folder: 'D:/p', access: 'read', model: 'm'}), configKey({folder: 'D:/p', access: 'project', model: 'm'}));
});

/* ---------- Turns through runTask, with a stand-in Codex ---------- */
// A stand-in for runAgent that behaves like codex exec with threads: it reports a thread ID, reports running
// totals for the whole thread, and fails before any event when asked to resume a thread it does not have.
function standIn() {
  const threads = new Map(), calls = [];
  let behaviour = null;
  const adapter = async call => {
    calls.push(call);
    if (behaviour) { const b = behaviour; behaviour = null; const out = await b(call); if (out !== undefined) return out; }
    if (!call.thread) return 'ephemeral reply';
    let id = call.thread.id;
    if (id && !threads.has(id)) throw Object.assign(new Error('thread/resume failed: no rollout found'), {beforeWork: true});
    if (!id) { id = randomUUID(); threads.set(id, {input: 0, read: 0, write: 0, output: 0}); }
    call.onThread(id);
    const totals = threads.get(id), size = Math.ceil(call.prompt.length / 4);
    Object.assign(totals, {input: totals.input + size, read: totals.read + 500, output: totals.output + 10});
    call.onUsage({...totals, cost: null, model: 'm'});
    return 'reply ' + calls.length;
  };
  return {threads, calls, adapter, next(fn) { behaviour = fn; }};
}
function fixture(t) {
  const data = mkdtempSync(path.join(os.tmpdir(), 'relay-threads-data-')), folder = mkdtempSync(path.join(os.tmpdir(), 'relay-threads-project-'));
  writeFileSync(path.join(folder, 'app.js'), 'console.log(1)\n');
  let db = openStore(data, folder);
  // The database closes before its folders are removed.
  t.after(() => { db.close(); for (const dir of [data, folder]) rmSync(dir, {recursive: true, force: true}); });
  db.saveSettings({...db.settings(), codexThreadResume: true});
  const codex = standIn();
  const f = {
    folder, codex, get db() { return db; },
    restart() { db.close(); db = openStore(data, folder); },
    add(text, options = {}) { return db.enqueue({text, requestKey: randomUUID(), projectId: db.defaultProject.id, mode: 'codex', access: 'read', settings: db.settings(), ...options}); },
    run() { return createQueue(db, job => runTask(db, job, {codex: codex.adapter, claude: async () => 'claude reply'})).drain(); },
    notes(session) { return db.messages(session).filter(m => m.author === 'relay').map(m => m.text); },
    last(session) { return db.messages(session).filter(m => m.author === 'codex').at(-1); },
  };
  return f;
}

test('off by default: Codex runs ephemeral and no thread is kept', async t => {
  const f = fixture(t);
  f.db.saveSettings({...f.db.settings(), codexThreadResume: false});
  const {session} = f.add('Hello');
  await f.run();
  assert.equal(f.codex.calls[0].thread, undefined);
  assert.equal(f.db.agentThreads(session).codex, null);
  assert.deepEqual(f.notes(session), []);
});

test('the second turn resumes the thread with only new messages, a file briefing and per-turn usage, across a restart', async t => {
  const f = fixture(t);
  const {session} = f.add('FIRST REQUEST: plan the menu');
  await f.run();
  const first = f.codex.calls[0];
  assert.deepEqual(first.thread, {id: null});
  assert.match(first.prompt, /This is a conversation in Relay/);
  const saved = f.db.agentThread(session, 'codex');
  assert(saved.thread && saved.turns === 1 && saved.files.files['app.js']);
  assert.deepEqual(f.db.agentThreads(session).codex, {active: true, turns: 1, contextTokens: null, updated: saved.updated, lastReset: null});
  assert.match(f.notes(session)[0], /started a saved session/);
  const firstUsage = f.last(session);
  // A shell command (not an agent tool) changes a file between turns; Relay restarts in between.
  writeFileSync(path.join(f.folder, 'app.js'), 'console.log(2)\n');
  writeFileSync(path.join(f.folder, 'added.css'), 'body{}');
  f.restart();
  f.add('SECOND REQUEST: now the colours', {sessionId: session});
  await f.run();
  const second = f.codex.calls[1];
  assert.equal(second.thread.id, saved.thread);
  assert.match(second.prompt, /continuing your earlier session/);
  assert.match(second.prompt, /SECOND REQUEST/);
  assert.doesNotMatch(second.prompt, /FIRST REQUEST|This is a conversation in Relay/);
  assert.match(second.prompt, /- changed: app\.js/);
  assert.match(second.prompt, /- added: added\.css/);
  assert.deepEqual(f.notes(session).slice(-1), ['Codex continued its earlier session.']);
  // Recorded usage is this turn's share of the running totals, not the totals.
  const turn = f.last(session), totals = f.codex.threads.get(saved.thread);
  assert.equal(turn.read, 500);
  assert.equal(turn.output, 10);
  assert.equal(turn.input + firstUsage.input, totals.input);
  assert.equal(f.db.agentThread(session, 'codex').turns, 2);
});

test('two conversations keep separate threads', async t => {
  const f = fixture(t);
  const a = f.add('Conversation A'), b = f.add('Conversation B');
  await f.run();
  f.add('A again', {sessionId: a.session});
  f.add('B again', {sessionId: b.session});
  await f.run();
  const ta = f.db.agentThread(a.session, 'codex').thread, tb = f.db.agentThread(b.session, 'codex').thread;
  assert.notEqual(ta, tb);
  const resumed = f.codex.calls.slice(2);
  assert.equal(resumed.find(c => /A again/.test(c.prompt)).thread.id, ta);
  assert.equal(resumed.find(c => /B again/.test(c.prompt)).thread.id, tb);
  assert(resumed.every(c => !/Conversation [AB]/.test(c.prompt)));
});

test('a changed access level starts a fresh thread with the full conversation', async t => {
  const f = fixture(t);
  const {session} = f.add('Read the code');
  await f.run();
  const old = f.db.agentThread(session, 'codex').thread;
  f.add('Now change it', {sessionId: session, access: 'project'});
  await f.run();
  const call = f.codex.calls[1];
  assert.deepEqual(call.thread, {id: null});
  assert.match(call.prompt, /This is a conversation in Relay[\s\S]*Read the code/);
  assert.match(f.notes(session).at(-1), /started fresh: the project folder, access level, model or sandbox changed/);
  assert.notEqual(f.db.agentThread(session, 'codex').thread, old);
  assert.equal(f.db.agentThreads(session).codex.lastReset, 'config');
});

test('a resume that fails before any work is retried once as a fresh thread', async t => {
  const f = fixture(t);
  const {session} = f.add('Start');
  await f.run();
  f.codex.threads.clear(); // the saved session is gone
  f.add('Continue', {sessionId: session});
  await f.run();
  const [, failed, retried] = f.codex.calls;
  assert(failed.thread.id);
  assert.deepEqual(retried.thread, {id: null});
  assert.match(retried.prompt, /This is a conversation in Relay[\s\S]*Start[\s\S]*Continue/);
  assert.equal(f.db.tasks(session).at(-1).state, 'done');
  assert.match(f.notes(session).at(-1), /could not be resumed.*nothing from the failed attempt ran/);
  assert.equal(f.db.agentThreads(session).codex.lastReset, 'resume-failed');
  assert.equal(f.codex.calls.length, 3);
});

test('a resumed turn that fails after work began is not repeated, and the thread is left where it was', async t => {
  const f = fixture(t);
  const {session} = f.add('Start');
  await f.run();
  const before = f.db.agentThread(session, 'codex');
  f.codex.next(call => { call.onThread(call.thread.id); throw new Error('turn failed midway'); });
  f.add('Edit things', {sessionId: session});
  await f.run();
  assert.equal(f.codex.calls.length, 2);
  assert.equal(f.db.tasks(session).at(-1).state, 'error');
  assert.match(f.last(session).detail, /turn failed midway.*Retry continues it, or Reset agent context starts it fresh/);
  const after = f.db.agentThread(session, 'codex');
  assert.equal(after.thread, before.thread);
  assert.equal(after.cursor, before.cursor);
  // A failure before work on a fresh thread (no saved thread yet) is not retried either.
  const other = f.add('Elsewhere');
  f.codex.next(() => { throw Object.assign(new Error('CLI missing'), {beforeWork: true}); });
  await f.run();
  assert.equal(f.db.tasks(other.session).at(-1).state, 'error');
  assert.equal(f.codex.calls.length, 3);
});

test('stopping a turn keeps the old cursor, so the next turn re-sends what the stopped one was given', async t => {
  const f = fixture(t);
  const {session} = f.add('Start');
  await f.run();
  const cursor = f.db.agentThread(session, 'codex').cursor;
  const queue = createQueue(f.db, job => runTask(f.db, job, {codex: f.codex.adapter}));
  f.codex.next(call => new Promise((_, reject) => call.signal.addEventListener('abort', () => reject(new Error('Stopped by you.')))));
  const {task} = f.add('INTERRUPTED REQUEST', {sessionId: session});
  const draining = queue.drain();
  while (f.codex.calls.length < 2) await new Promise(r => setTimeout(r, 10));
  // Reset is refused while the session runs a task.
  assert.throws(() => f.db.resetAgentThread(session, 'codex'), e => e.status === 409);
  queue.find(task).ctrl.abort();
  await draining;
  assert.equal(f.db.agentThread(session, 'codex').cursor, cursor);
  f.add('After the stop', {sessionId: session});
  await f.run();
  assert.match(f.codex.calls.at(-1).prompt, /INTERRUPTED REQUEST[\s\S]*After the stop/);
  assert(f.codex.calls.at(-1).thread.id);
});

// Review finding (docs/agent-context-ui/review-notes.md): cumulative input 100, 200, 300 with the middle turn
// failing after it reported usage recorded 400.
test('usage a failed turn already reported is not counted again by the next turn', async t => {
  const f = fixture(t);
  const report = (call, input) => {
    const totals = f.codex.threads.get(call.thread.id);
    Object.assign(totals, {input, read: totals.read + 50, output: totals.output + 5});
    call.onUsage({...totals, cost: null, model: 'm'});
  };
  f.codex.next(call => { const id = randomUUID(); f.codex.threads.set(id, {input: 0, read: 0, write: 0, output: 0}); call.onThread(id); call.thread.id = id; report(call, 100); return 'first'; });
  const {session} = f.add('Start');
  await f.run();
  const id = f.db.agentThread(session, 'codex').thread;
  f.codex.next(call => { call.onThread(call.thread.id); report(call, 200); throw new Error('turn failed after reporting usage'); });
  f.add('Fails midway', {sessionId: session});
  await f.run();
  assert.equal(f.db.tasks(session).at(-1).state, 'error');
  f.codex.next(call => { call.onThread(call.thread.id); report(call, 300); return 'third'; });
  f.add('Then succeeds', {sessionId: session});
  await f.run();
  const recorded = f.db.messages(session).filter(m => m.author === 'codex');
  assert.deepEqual(recorded.map(m => m.input), [100, 100, 100]);
  const totals = f.codex.threads.get(id);
  for (const key of ['input', 'read', 'output']) assert.equal(recorded.reduce((sum, m) => sum + (m[key] ?? 0), 0), totals[key], key);
  assert.equal(f.codex.calls.at(-1).thread.id, id);
  // The failed turn's messages are still re-sent: its cursor was not moved.
  assert.match(f.codex.calls.at(-1).prompt, /Fails midway[\s\S]*Then succeeds/);
});

test('a first turn that fails after its thread started keeps the thread: Retry continues it, also after a restart', async t => {
  const f = fixture(t);
  let started;
  f.codex.next(call => {
    started = randomUUID();
    f.codex.threads.set(started, {input: 40, read: 0, write: 0, output: 1});
    call.onThread(started);
    call.onUsage({...f.codex.threads.get(started), cost: null, model: 'm'});
    throw new Error('first turn failed midway');
  });
  const {session, task} = f.add('FIRST: build the menu');
  await f.run();
  assert.match(f.last(session).detail, /first turn failed midway.*Retry continues it/);
  const kept = f.db.agentThread(session, 'codex');
  assert.equal(kept.thread, started);
  assert.equal(kept.cursor, 0);
  assert.equal(kept.files, null);
  assert.deepEqual(kept.totals, {input: 40, read: 0, write: 0, output: 1, cost: null, model: 'm'});
  // Reset agent context stays available for it.
  assert.equal(f.db.agentThreads(session).codex.active, true);
  f.restart();
  f.db.enqueueRecovery(f.db.defaultProject.id, task, 'retry');
  await f.run();
  const retried = f.codex.calls.at(-1);
  assert.equal(retried.thread.id, started);
  assert.match(retried.prompt, /continuing your earlier session/);
  assert.match(retried.prompt, /no record of the project files/);
  assert.equal(f.db.tasks(session).at(-1).state, 'done');
  // Usage across both attempts equals the thread's running total.
  const input = f.db.messages(session).filter(m => m.author === 'codex').reduce((sum, m) => sum + (m.input ?? 0), 0);
  assert.equal(input, f.codex.threads.get(started).input);
  assert.equal(f.db.agentThread(session, 'codex').thread, started);
});

test('stopping a first turn after its thread started keeps the thread for the next turn', async t => {
  const f = fixture(t);
  let started;
  f.codex.next(call => new Promise((_, reject) => {
    started = randomUUID();
    f.codex.threads.set(started, {input: 0, read: 0, write: 0, output: 0});
    call.onThread(started);
    call.signal.addEventListener('abort', () => reject(new Error('Stopped by you.')));
  }));
  const queue = createQueue(f.db, job => runTask(f.db, job, {codex: f.codex.adapter}));
  const {session, task} = f.add('STOPPED FIRST REQUEST');
  const draining = queue.drain();
  while (!started) await new Promise(r => setTimeout(r, 10));
  queue.find(task).ctrl.abort();
  await draining;
  assert.equal(f.db.tasks(session).at(-1).state, 'stopped');
  assert.equal(f.db.agentThread(session, 'codex').thread, started);
  f.add('After the stop', {sessionId: session});
  await f.run();
  assert.equal(f.codex.calls.at(-1).thread.id, started);
  assert.match(f.codex.calls.at(-1).prompt, /STOPPED FIRST REQUEST[\s\S]*After the stop/);
});

test('reset agent context starts the next turn fresh and says so', async t => {
  const f = fixture(t);
  const {session} = f.add('Start');
  await f.run();
  const view = f.db.resetAgentThread(session, 'codex');
  assert.deepEqual({active: view.codex.active, turns: view.codex.turns, lastReset: view.codex.lastReset}, {active: false, turns: 0, lastReset: 'reset'});
  f.add('Again', {sessionId: session});
  await f.run();
  assert.deepEqual(f.codex.calls[1].thread, {id: null});
  assert.match(f.notes(session).at(-1), /started fresh: you reset its context/);
  assert.equal(f.db.agentThreads(session).codex.active, true);
  // Deleting the session removes its thread record.
  f.db.deleteSession(f.db.defaultProject.id, session);
  assert.equal(f.db.agentThread(session, 'codex'), undefined);
});

test('side questions and Claude stay fresh even with resume on', async t => {
  const f = fixture(t);
  const {session} = f.add('Main');
  await f.run();
  f.db.enqueue({text: 'Side?', requestKey: randomUUID(), projectId: f.db.defaultProject.id, sessionId: session, mode: 'codex', access: 'read', settings: f.db.settings(), side: true});
  await f.run();
  assert.equal(f.codex.calls.at(-1).thread, undefined);
  assert.equal(f.db.agentThread(session, 'codex').turns, 1);
});

/* ---------- The real launcher against a stand-in codex CLI ---------- */
test('runAgent launches resume, reports the thread ID, and marks a missing thread as failing before work', async t => {
  const dir = temp(t, 'relay-fakecodex-');
  const log = path.join(dir, 'calls.jsonl'), state = path.join(dir, 'threads.json');
  const script = path.join(dir, 'fake-codex.mjs');
  writeFileSync(script, `#!/usr/bin/env node
import {appendFileSync, readFileSync, writeFileSync, existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const args = process.argv.slice(2), log = ${JSON.stringify(log)}, file = ${JSON.stringify(state)};
appendFileSync(log, JSON.stringify(args) + '\\n');
const threads = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const at = args.indexOf('resume');
let id = at >= 0 ? args[at + 1] : randomUUID();
if (at >= 0 && !threads[id]) { process.stderr.write('Error: thread/resume failed: no rollout found for thread id ' + id); process.exit(1); }
let input = ''; process.stdin.on('data', d => input += d); process.stdin.on('end', () => {
  const t = threads[id] ||= {input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0};
  t.input_tokens += 1000; t.cached_input_tokens += at >= 0 ? 800 : 0; t.output_tokens += 5;
  writeFileSync(file, JSON.stringify(threads));
  for (const e of [{type: 'thread.started', thread_id: id}, {type: 'turn.started'}, {type: 'item.completed', item: {id: 'i', type: 'agent_message', text: 'ok ' + input.length}}, {type: 'turn.completed', usage: t}]) console.log(JSON.stringify(e));
});
`);
  let program;
  if (process.platform === 'win32') { program = path.join(dir, 'codex.cmd'); writeFileSync(program, '@node "%~dp0\\fake-codex.mjs" %*\r\n'); }
  else { program = script; chmodSync(script, 0o755); }
  configureAgentPaths(() => ({codex: program}));
  t.after(() => configureAgentPaths(() => ({})));
  const call = async thread => {
    const seen = {usage: [], thread: null};
    const text = await runAgent({agent: 'codex', access: 'read', model: 'm', folder: dir, prompt: 'hello', thread, signal: new AbortController().signal,
      onThread: id => { seen.thread = id; }, onUsage: u => seen.usage.push(u), onUpdate() {}});
    return {...seen, text};
  };
  const first = await call({id: null});
  assert.match(first.thread, /^[0-9a-f-]{36}$/);
  assert.equal(first.text, 'ok 5');
  const second = await call({id: first.thread});
  assert.equal(second.thread, first.thread);
  // Running totals as reported (the caller takes the difference).
  assert.deepEqual([second.usage[0].input + second.usage[0].read, second.usage[0].read], [2000, 800]);
  const args = readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert(!args[0].includes('--ephemeral') && !args[0].includes('resume'));
  assert.deepEqual(args[1].slice(args[1].indexOf('resume'), args[1].indexOf('resume') + 2), ['resume', first.thread]);
  const missing = await call({id: randomUUID()}).catch(e => e);
  assert(missing instanceof Error);
  assert.equal(missing.beforeWork, true);
  assert.match(missing.message, /no rollout found/);
  // Without a thread the run stays ephemeral.
  await call(null);
  assert(JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)).includes('--ephemeral'));
  assert(existsSync(state));
});

/* ---------- Compaction ---------- */
// A temporary CODEX_HOME whose session files the stand-in writes, like codex exec does.
function codexHomeFor(t) {
  const home = temp(t, 'relay-codexhome-'), before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = before; });
  const day = path.join(home, 'sessions', '2026', '12', '09');
  mkdirSync(day, {recursive: true});
  const file = id => path.join(day, 'rollout-2026-12-09T10-00-00-' + id + '.jsonl');
  return {home, file, append(id, ...records) { writeFileSync(file(id), records.map(r => JSON.stringify(r) + '\n').join(''), {flag: 'a'}); }};
}
const compactedRecord = {type: 'compacted', payload: {message: '', replacement_history: []}};
const compactionItem = {type: 'response_item', payload: {type: 'compaction', id: 'cmp_1', encrypted_content: 'gAAAA'}};
const turnRecord = n => ({type: 'event_msg', payload: {type: 'token_count', info: {last_token_usage: {input_tokens: n}, model_context_window: 258400}}});

test('compaction is found in either record form, only after the given offset', async t => {
  const codex = codexHomeFor(t), a = randomUUID(), b = randomUUID();
  codex.append(a, {type: 'session_meta'}, turnRecord(1000));
  const size = await threadLogSize(a, codex.home);
  assert.equal(size, statSync(codex.file(a)).size);
  assert.equal(await compactedSince(a, 0, codex.home), false);
  codex.append(a, compactedRecord, turnRecord(20000));
  assert.equal(await compactedSince(a, 0, codex.home), true);
  assert.equal(await compactedSince(a, size, codex.home), true);
  assert.equal(await compactedSince(a, statSync(codex.file(a)).size, codex.home), false, 'nothing new after the end');
  codex.append(b, {type: 'session_meta'}, {type: 'response_item', payload: {type: 'message', content: [{text: 'we talked about compaction'}]}});
  assert.equal(await compactedSince(b, 0, codex.home), false, 'the word alone is not a record');
  codex.append(b, compactionItem);
  assert.equal(await compactedSince(b, 0, codex.home), true);
  assert.equal(await compactedSince(randomUUID(), 0, codex.home), false);
  assert.equal(await compactedSince('../../etc', 0, codex.home), false);
  assert.equal(await threadLogSize('../../etc', codex.home), null);
  assert.match(freshReasons.compacted, /compacted/);
});

test('a thread that compacts during a turn is retired, and the next turn starts fresh from Relay\'s conversation', async t => {
  const f = fixture(t), codex = codexHomeFor(t);
  // Each run writes to the thread's session file, as codex exec does.
  const writing = compact => call => { const id = call.thread.id || randomUUID(); if (!f.codex.threads.has(id)) f.codex.threads.set(id, {input: 0, read: 0, write: 0, output: 0});
    call.onThread(id); call.thread.id = id; codex.append(id, turnRecord(5000), ...(compact ? [compactedRecord, turnRecord(800)] : []));
    const totals = f.codex.threads.get(id); totals.input += 100; call.onUsage({...totals, cost: null, model: 'm'}); return compact ? 'compacted reply' : 'reply'; };
  const {session} = f.add('FIRST REQUEST: plan the menu');
  f.codex.next(writing(false));
  await f.run();
  const id = f.db.agentThread(session, 'codex').thread;
  // A compaction already in the file before the turn starts does not count against it.
  codex.append(id, compactedRecord);
  f.codex.next(writing(false));
  f.add('SECOND REQUEST', {sessionId: session});
  await f.run();
  assert.equal(f.codex.calls[1].thread.id, id);
  assert.equal(f.db.agentThreads(session).codex.active, true, 'an old record does not retire the thread');
  f.codex.next(writing(true));
  f.add('THIRD REQUEST', {sessionId: session});
  await f.run();
  assert.equal(f.codex.calls[2].thread.id, id);
  assert.equal(f.db.tasks(session).at(-1).state, 'done');
  assert.deepEqual(f.db.agentThreads(session).codex, {...f.db.agentThreads(session).codex, active: false, lastReset: 'compacted'});
  assert.match(f.notes(session).at(-1), /compacted its session during this turn.*starts fresh from Relay's saved conversation.*shortened to fit/);
  f.add('FOURTH REQUEST', {sessionId: session});
  await f.run();
  const fourth = f.codex.calls[3];
  assert.deepEqual(fourth.thread, {id: null});
  assert.match(fourth.prompt, /This is a conversation in Relay/);
  assert.match(fourth.prompt, /FIRST REQUEST[\s\S]*THIRD REQUEST[\s\S]*FOURTH REQUEST/);
  assert(f.notes(session).includes('Codex started fresh: ' + freshReasons.compacted + '.'));
  const fresh = f.db.agentThread(session, 'codex');
  assert(fresh.thread && fresh.thread !== id && fresh.last_reset === 'compacted');
  // The new thread's usage is its own, not measured from the retired thread's totals.
  assert.equal(f.last(session).input, f.codex.threads.get(fresh.thread).input);
});

test('a turn that compacts and then fails retires the thread, and the error says Retry starts fresh', async t => {
  const f = fixture(t), codex = codexHomeFor(t);
  const {session} = f.add('Start');
  await f.run();
  const id = f.db.agentThread(session, 'codex').thread;
  f.codex.next(call => { call.onThread(call.thread.id); codex.append(call.thread.id, compactedRecord); throw new Error('turn failed after compacting'); });
  f.add('Long work', {sessionId: session});
  await f.run();
  assert.equal(f.codex.calls.length, 2, 'not repeated automatically');
  assert.match(f.last(session).detail, /turn failed after compacting.*Retry starts fresh from Relay’s saved conversation, shortened to fit/);
  assert.equal(f.db.agentThread(session, 'codex').thread, null);
  f.add('Retry it', {sessionId: session});
  await f.run();
  assert.equal(f.codex.calls[2].thread.id, null);
  assert.match(f.codex.calls[2].prompt, /This is a conversation in Relay[\s\S]*Long work/);
  assert.notEqual(f.db.agentThread(session, 'codex').thread, id);
});

test('every resumed turn repeats the core briefing: rules, project context and the task goal', async t => {
  const f = fixture(t);
  const {session} = f.add('First');
  await f.run();
  f.add('Second', {sessionId: session});
  await f.run();
  const resumedPrompt = f.codex.calls[1].prompt;
  assert.match(resumedPrompt, /continuing your earlier session/);
  assert.match(resumedPrompt, /Core Relay rules, repeated each turn/);
  assert.match(resumedPrompt, /say so rather than guess/);
  // Unchanged project context and a goal that differs from the latest message are sent too.
  const prompt = buildPrompt('codex', [{id: 9, author: 'user', state: 'done', text: 'A follow-up'}], true, true, 'collaborate', 'Do the stage.',
    {notes: 'Always use tabs.', goal: 'Build the menu', directions: [], resumed: {headChanged: false, briefing: ['No project files changed.']}});
  assert.match(prompt, /Current project context and team roles \(unchanged\):[\s\S]*Always use tabs\./);
  assert.match(prompt, /Task goal \(the request that started this task\):\nBuild the menu/);
  const changed = buildPrompt('codex', [], true, true, 'collaborate', 'x', {notes: 'New rule', resumed: {headChanged: true, briefing: []}});
  assert.match(changed, /changed since your last turn\. They are now:[\s\S]*New rule/);
  assert.doesNotMatch(changed, /\(unchanged\)/);
});
