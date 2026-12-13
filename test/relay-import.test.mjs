// Importing a project's conversations from the Relay database inside its folder (<folder>/.relay).
// Stand-in databases and throwaway folders only; the source must never be written.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/core/storage.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
// A throwaway folder. Everything in `closing` is closed before the folder is removed (Windows locks open databases).
function scratch(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-import-')), closing = [];
  t.after(async () => {
    for (const close of closing.reverse()) await close();
    rmSync(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
  });
  return {dir, closing};
}

// A project folder whose own Relay (data in <folder>/.relay) holds three conversations for it and one
// for another project. Returns ids so the tests can follow each record into the importing Relay.
function source(t) {
  const {dir, closing} = scratch(t);
  const folder = path.join(dir, 'project'), other = path.join(dir, 'other');
  mkdirSync(folder); mkdirSync(other);
  const store = openStore(path.join(folder, '.relay'), folder), P = store.defaultProject.id;
  const settings = {};
  // 1: a finished conversation with usage, a question round and a direction with a receipt.
  const done = store.enqueue({requestKey: 'done-1', projectId: P, sessionId: null, text: 'Finished request', mode: 'claude', access: 'read', settings});
  store.claimNext();
  const answer = store.startAgent(done.session, 'claude', 'claude', false, null, 'read', 'Answer', done.task, 0);
  store.recordUsage?.(answer, {input: 11, read: 0, write: 0, output: 5, cost: 0, model: 'fixture'});
  store.finish(answer, 'done', 'Finished answer', null);
  store.finishTask(done.task, 'done');
  // 2: a conversation whose turn is still running, plus a queued follow-up and a later task waiting on a limit.
  const live = store.enqueue({requestKey: 'live-1', projectId: P, sessionId: null, text: 'Running request', mode: 'codex', access: 'project', settings});
  store.claimNext();
  const running = store.startAgent(live.session, 'codex', 'codex', true, null, 'project', 'Build', live.task, 0);
  // 3: a conversation that belongs to another project in the same database.
  const elsewhere = store.createProject('Other', other);
  const foreign = store.enqueue({requestKey: 'other-1', projectId: elsewhere.id, sessionId: null, text: 'Private to the other project', mode: 'claude', access: 'read', settings});
  store.close();
  // Rows the store API does not make convenient: written directly, as the real database holds them.
  const file = path.join(folder, '.relay', 'relay.sqlite'), db = new DatabaseSync(file);
  const now = Date.now();
  const task = (key, session, state, extra = {}) => Number(db.prepare("INSERT INTO tasks(request_key,session,text,mode,access,settings,state,created,root,parent,kind,wait) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(key, session, key, 'claude', 'read', '{}', state, now, extra.root ?? null, extra.parent ?? null, extra.kind ?? 'new', extra.wait ?? null).lastInsertRowid);
  const message = (session, author, text, state, extra = {}) => Number(db.prepare('INSERT INTO messages(session,author,text,state,created,task,stage,receipt,submission,delivered) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(session, author, text, state, now, extra.task ?? null, extra.stage ?? null, extra.receipt ?? null, extra.submission ?? null, extra.delivered ?? null).lastInsertRowid);
  const retry = task('done-retry', done.session, 'asking', {root: done.task, parent: done.task, kind: 'retry'});
  message(foreign.session,'user','Private to the other project','done',{task:foreign.task});
  const asked = message(done.session, 'claude', 'Which colour?', 'asked', {task: retry});
  // The direction's receipt points at a message with a HIGHER id, as real directions do.
  const direction = message(done.session, 'user', 'Use blue', 'done', {task: retry, stage: 'Direction', submission: 'sub-1', delivered: now});
  const receiver = message(done.session, 'claude', 'Used blue', 'done', {task: retry});
  db.prepare('UPDATE messages SET receipt=? WHERE id=?').run(receiver, direction);
  db.prepare("INSERT INTO questions(request,session,task,step,agent,message,questions,draft,state,created) VALUES('q-1',?,?,0,'claude',?,'[]','{\"a\":1}','pending',?)").run(done.session, retry, asked, now);
  db.prepare("INSERT INTO child_runs(message,provider_ref,label,state,started) VALUES(?,'child-1','Explore','running',?)").run(answer, now);
  db.prepare("INSERT INTO session_teams(session,project_id,data,updated) VALUES(?,?,'{\"claude\":{\"model\":\"opus\"}}',?)").run(done.session, P, now);
  task('live-queued', live.session, 'queued');
  task('live-waiting', live.session, 'waiting_limit', {wait: '{"agent":"codex"}'});
  db.close();
  return {dir, closing, folder, other, file, P, done, live, foreign, answer, running, retry};
}

test('import copies the folder\'s conversations with remapped ids, and leaves the source untouched', t => {
  const f = source(t), before = digest(f.file);
  const store = openStore(path.join(f.dir, 'data'), f.dir);
  f.closing.push(() => store.close());
  // Ids in the importing Relay must differ from the source's, or the remapping is not exercised.
  const filler = store.enqueue({requestKey: 'filler', projectId: store.defaultProject.id, sessionId: null, text: 'Already here', mode: 'claude', access: 'read', settings: {}});
  store.claimNext(); store.finishTask(filler.task, 'done');
  for (let n = 0; n < 5; n++) store.finish(store.startAgent(filler.session, 'claude', 'claude', false, null, 'read', 'Answer', filler.task, 0), 'done', 'filler ' + n, null);
  const project = store.createProject('Imported', f.folder);

  assert.deepEqual(store.relayImportInfo(project), {available: true, conversations: 2, imported: 0, reason: null});
  const result = store.importRelay(project);
  assert.deepEqual(result, {conversations: 2, messages: 7, tasks: 5, skipped: 0});
  assert.equal(digest(f.file), before, 'the source database is byte-for-byte unchanged');

  const sessions = store.sessions(project.id);
  assert.deepEqual(sessions.map(s => s.id).sort(), [f.done.session, f.live.session].sort());
  assert.ok(sessions.every(s => s.project_id === project.id));
  assert.equal(store.session(f.foreign.session), undefined, 'another project\'s conversation is not imported');
  assert.equal(store.messages(filler.session).length, 6, 'existing conversations are untouched');

  const db = new DatabaseSync(path.join(f.dir, 'data', 'relay.sqlite'), {readOnly: true});
  f.closing.push(() => db.close());
  const rows = sql => db.prepare(sql).all();
  // Finished conversation: order, text, task links and the forward-pointing receipt all survive.
  const done = rows("SELECT id,author,text,state,task,receipt,submission FROM messages WHERE session='" + f.done.session + "' ORDER BY id");
  assert.deepEqual(done.map(m => [m.author, m.text, m.state]), [['user', 'Finished request', 'done'], ['claude', 'Finished answer', 'done'], ['claude', 'Which colour?', 'asked'], ['user', 'Use blue', 'done'], ['claude', 'Used blue', 'done']]);
  assert.ok(done.every(m => m.id > 6), 'messages got new ids after the existing ones');
  assert.equal(done[3].receipt, done[4].id, 'receipt follows the receiving message to its new id');
  assert.equal(done[3].submission, null);
  const tasks = rows("SELECT id,request_key,state,root,parent,kind,wait,note FROM tasks WHERE session='" + f.done.session + "' ORDER BY id");
  assert.deepEqual(tasks.map(x => x.request_key), ['done-1', 'done-retry']);
  assert.notEqual(tasks[0].id, f.done.task);
  assert.deepEqual([tasks[1].root, tasks[1].parent], [tasks[0].id, tasks[0].id], 'retry still points at its original task');
  assert.deepEqual(done.map(m => m.task), [tasks[0].id, tasks[0].id, tasks[1].id, tasks[1].id, tasks[1].id]);
  assert.equal(tasks[0].state, 'done');
  // A task that was waiting for answers is stopped, so no question form opens for it here.
  assert.equal(tasks[1].state, 'stopped');
  const question = rows('SELECT task,message,draft,state FROM questions')[0];
  assert.deepEqual({...question}, {task: tasks[1].id, message: done[2].id, draft: null, state: 'pending'});
  assert.equal(store.openQuestions(), 0);
  const child = rows('SELECT message,state FROM child_runs')[0];
  assert.deepEqual({...child}, {message: done[1].id, state: 'interrupted'});
  assert.deepEqual({...rows('SELECT session,project_id FROM session_teams')[0]}, {session: f.done.session, project_id: project.id});
  // Unfinished work arrives stopped: nothing is queued, running or waiting to resume.
  const live = rows("SELECT request_key,state,wait FROM tasks WHERE session='" + f.live.session + "' ORDER BY id");
  assert.deepEqual(live.map(x => [x.request_key, x.state, x.wait]), [['live-1', 'interrupted', null], ['live-queued', 'cancelled', null], ['live-waiting', 'stopped', null]]);
  const turn = rows("SELECT state,detail,finished FROM messages WHERE session='" + f.live.session + "' AND author='codex'")[0];
  assert.equal(turn.state, 'interrupted'); assert.match(turn.detail, /Imported while this turn was still running/); assert.ok(turn.finished);
  assert.equal(store.claimNext(), undefined, 'no imported task can be claimed to run');
  assert.equal(rows("SELECT count(*) n FROM tasks WHERE state IN ('queued','running','waiting_limit','asking','paused','blocked')")[0].n, 0);
  // Usage recorded on imported turns counts for the importing project.
  assert.ok(store.messages(f.done.session).some(m => m.text === 'Finished answer'));

  // A second import copies nothing and says why.
  assert.deepEqual(store.relayImportInfo(project), {available: false, conversations: 0, imported: 2, reason: 'Every conversation from this folder has already been imported.'});
  assert.deepEqual(store.importRelay(project), {conversations: 0, messages: 0, tasks: 0, skipped: 2});
  assert.equal(rows('SELECT count(*) n FROM messages')[0].n, 13);
  // After deleting an imported conversation, it can be imported again without a request-key clash.
  store.deleteSession(project.id, f.done.session);
  assert.equal(store.relayImportInfo(project).conversations, 1);
  assert.deepEqual(store.importRelay(project), {conversations: 1, messages: 5, tasks: 2, skipped: 1});
  assert.equal(digest(f.file), before);
});

test('external Relay folder copies only the target project and never changes either source project', t => {
  const f=source(t),before=digest(f.file),store=openStore(path.join(f.dir,'external-data'),f.dir);
  f.closing.push(()=>store.close());
  const project=store.createProject('Other project',f.other);
  assert.equal(store.relayImportInfo(project).available,false,'target has no local database');
  assert.deepEqual(store.relayImportInfo(project,f.folder),{available:true,conversations:1,imported:0,reason:null});
  assert.equal(store.sessions(project.id).length,0,'preview copies nothing');
  assert.deepEqual(store.importRelay(project,f.folder),{conversations:1,messages:1,tasks:1,skipped:0});
  assert.deepEqual(store.sessions(project.id).map(s=>s.id),[f.foreign.session]);
  assert.equal(store.session(f.done.session),undefined);
  assert.equal(store.session(f.live.session),undefined);
  assert.equal(store.claimNext(),undefined);
  assert.deepEqual(store.importRelay(project,f.folder),{conversations:0,messages:0,tasks:0,skipped:1});
  assert.equal(store.relayImportInfo(store.defaultProject,f.folder).available,false,'unmatched target gets no conversations');
  for(const value of ['', 'relative', null, {}, 123, 'bad\0path']){
    assert.throws(()=>store.relayImportInfo(project,value),e=>e.status===400);
    assert.throws(()=>store.importRelay(project,value),e=>e.status===400);
  }
  assert.equal(digest(f.file),before);
});

// A task that ran and failed: the kind Retry applies to.
function failed(store, projectId, key) {
  const made = store.enqueue({requestKey: key, projectId, sessionId: null, text: key, mode: 'claude', access: 'read', settings: {}});
  store.claimNext(); store.finishTask(made.task, 'error');
  return made;
}
const already = e => e.status === 409 && /Recovery has already started/.test(e.message);

test('imported keys that name a task or message follow it, and never block a local task with the same number', t => {
  const {dir, closing} = scratch(t), folder = path.join(dir, 'project');
  mkdirSync(folder);
  // The other Relay: task 1 failed and was retried, so its retry holds the key 'recover:1'.
  const old = openStore(path.join(folder, '.relay'), folder);
  const origin = failed(old, old.defaultProject.id, 'old-failed');
  const retried = old.enqueueRecovery(old.defaultProject.id, origin.task, 'retry');
  old.claimNext(); old.finishTask(retried.task, 'error');
  old.close();
  const seeded = new DatabaseSync(path.join(folder, '.relay', 'relay.sqlite'));
  const extra = seeded.prepare("INSERT INTO tasks(request_key,session,text,mode,access,settings,state,created,side) VALUES(?,?,?,'claude','read','{}','done',1,1)");
  // Keys naming rows that cannot be followed: a recovery without its parent, and keys naming messages.
  for (const key of ['recover:77', 'ask:' + origin.task, 'review:' + origin.task + ':codex']) extra.run(key, origin.session, key);
  seeded.close();

  // This Relay already has a failed task with the same number as the other Relay's first task.
  const store = openStore(path.join(dir, 'data'), dir);
  closing.push(() => store.close());
  const mine = failed(store, store.defaultProject.id, 'mine-failed');
  assert.equal(mine.task, origin.task, 'the local task has the number the imported key names');
  const project = store.createProject('Imported', folder);
  assert.equal(store.importRelay(project).tasks, 5);

  const db = new DatabaseSync(path.join(dir, 'data', 'relay.sqlite'), {readOnly: true});
  closing.push(() => db.close());
  const tasks = db.prepare('SELECT id,request_key,parent FROM tasks WHERE session=? ORDER BY id').all(origin.session);
  assert.notEqual(tasks[0].id, origin.task);
  assert.deepEqual([tasks[1].parent, tasks[1].request_key], [tasks[0].id, 'recover:' + tasks[0].id], 'the recovery key follows its parent');
  for (const task of tasks.slice(2)) assert.match(task.request_key, /^(recover:77|ask:1|review:1:codex):import:\d+:\d+$/, 'unfollowable keys name no row');
  assert.equal(db.prepare("SELECT count(*) n FROM tasks WHERE request_key IN ('recover:77','ask:1','review:1:codex','recover:'||?)").get(mine.task).n, 0);

  // Retry on the local task works once, and only once.
  const recovery = store.enqueueRecovery(store.defaultProject.id, mine.task, 'retry');
  assert.equal(recovery.session, mine.session);
  assert.throws(() => store.enqueueRecovery(store.defaultProject.id, mine.task, 'retry'), already);
  // The imported task that was already retried still counts as retried.
  assert.throws(() => store.enqueueRecovery(project.id, tasks[0].id, 'retry'), already);
});

test('opening a store repairs keys an earlier import left pointing at the wrong rows, once, after a backup', t => {
  const {dir, closing} = scratch(t), data = path.join(dir, 'data'), file = path.join(data, 'relay.sqlite');
  let store = openStore(data, dir);
  const P = store.defaultProject.id;
  const mine = failed(store, P, 'mine-failed'), kept = failed(store, P, 'kept-failed');
  const native = store.enqueueRecovery(P, kept.task, 'retry');
  const asked = store.startAgent(mine.session, 'claude', 'claude', false, null, 'read', 'Answer', mine.task, 0);
  store.finish(asked, 'error', '', 'failed');
  store.close();
  // What the old importer wrote: parents remapped, keys still carrying the other Relay's numbers.
  let db = new DatabaseSync(file);
  const session = 'imported-session';
  db.prepare('INSERT INTO sessions(id,title,folder,updated,project_id) VALUES(?,?,?,1,?)').run(session, 'Imported', dir, P);
  const add = (key, parent, side = 0) => Number(db.prepare("INSERT INTO tasks(request_key,session,text,mode,access,settings,state,created,started,parent,kind,side) VALUES(?,?,?,'claude','read','{}','stopped',1,1,?,?,?)")
    .run(key, session, key, parent, parent == null ? 'new' : 'retry', side).lastInsertRowid);
  const first = add('imported-first', null);
  const blocker = add('recover:' + mine.task, first);          // blocks Retry on the local task
  // Two keys that each hold the value the other one needs: fixing them one by one would break UNIQUE.
  const second = add('recover:' + (blocker + 3), blocker), third = add('recover:' + blocker, second);
  assert.equal(third, blocker + 2);
  const orphan = add('recover:9999', null), ask = add('ask:' + asked, null, 1), review = add('review:9999:codex', null, 1);
  const inert = add('recover:' + kept.task + ':import:1:1', first);  // already inert: must not be touched
  db.close();

  store = openStore(data, dir);
  const backups = () => readdirSync(data).filter(name => name.includes('.before-key-repair-'));
  assert.equal(backups().length, 1);
  const saved = new DatabaseSync(path.join(data, backups()[0]), {readOnly: true});
  assert.equal(saved.prepare('SELECT request_key k FROM tasks WHERE id=?').get(blocker).k, 'recover:' + mine.task, 'the backup holds the keys as they were');
  saved.close();
  db = new DatabaseSync(file, {readOnly: true});
  closing.push(() => db.close());
  const key = id => db.prepare('SELECT request_key k FROM tasks WHERE id=?').get(id).k;
  assert.equal(key(blocker), 'recover:' + first);
  assert.equal(key(second), 'recover:' + blocker);
  assert.equal(key(third), 'recover:' + second);
  assert.equal(key(orphan), 'recover:9999:import:repair:' + orphan);
  assert.equal(key(ask), 'ask:' + asked + ':import:repair:' + ask, 'a key naming a message of another conversation');
  assert.equal(key(review), 'review:9999:codex:import:repair:' + review);
  assert.equal(key(inert), 'recover:' + kept.task + ':import:1:1');
  assert.equal(key(native.task), 'recover:' + kept.task, 'a real recovery keeps its key');
  assert.equal(key(first), 'imported-first');
  const mismatched = () => db.prepare("SELECT count(*) n FROM tasks WHERE request_key GLOB 'recover:[0-9]*' AND substr(request_key,9) NOT GLOB '*[^0-9]*' AND request_key IS NOT 'recover:'||parent").get().n;
  assert.equal(mismatched(), 0);

  // Retry on the local task is no longer blocked, and a second Retry still is.
  store.enqueueRecovery(P, mine.task, 'retry');
  assert.throws(() => store.enqueueRecovery(P, mine.task, 'retry'), already);
  assert.throws(() => store.enqueueRecovery(P, kept.task, 'retry'), already);

  // Later starts find nothing to repair: no second backup, no key changes.
  const keys = () => JSON.stringify(db.prepare('SELECT id,request_key FROM tasks ORDER BY id').all());
  const repaired = keys();
  store.close();
  store = openStore(data, dir);
  closing.push(() => store.close());
  assert.equal(backups().length, 1);
  assert.equal(keys(), repaired);
});

test('import refuses a Relay\'s own database, folders without one, and unreadable or old data', t => {
  const {dir, closing} = scratch(t);
  const own = path.join(dir, 'own'), empty = path.join(dir, 'empty'), broken = path.join(dir, 'broken'), old = path.join(dir, 'old');
  for (const folder of [own, empty, path.join(broken, '.relay'), path.join(old, '.relay')]) mkdirSync(folder, {recursive: true});
  writeFileSync(path.join(broken, '.relay', 'relay.sqlite'), 'not a database');
  const legacy = new DatabaseSync(path.join(old, '.relay', 'relay.sqlite'));
  legacy.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY,title TEXT NOT NULL,folder TEXT NOT NULL,updated INTEGER NOT NULL)'); legacy.close();
  // The browser Relay keeps its data in its own folder: that database is the one already open.
  const store = openStore(path.join(own, '.relay'), own);
  closing.push(() => store.close());
  store.enqueue({requestKey: 'mine', projectId: store.defaultProject.id, sessionId: null, text: 'Mine', mode: 'claude', access: 'read', settings: {}});
  assert.deepEqual(store.relayImportInfo(store.defaultProject), {available: false, conversations: 0, imported: 0, reason: 'These conversations are already in this Relay.'});
  assert.throws(() => store.importRelay(store.defaultProject), e => e.status === 409);
  for (const [folder, reason] of [[empty, /no Relay conversations/], [broken, /could not read/], [old, /older version/]]) {
    const project = store.createProject(path.basename(folder), folder);
    const info = store.relayImportInfo(project);
    assert.equal(info.available, false); assert.match(info.reason, reason);
    assert.throws(() => store.importRelay(project), e => e.status === 409 && reason.test(e.message));
  }
  assert.equal(store.sessions(store.defaultProject.id).length, 1);
  // Opening a source read-only must not leave new files beside a database that had none.
  assert.deepEqual(readdirSync(path.join(broken, '.relay')), ['relay.sqlite']);
});

test('import and folder-dialog endpoints through the real server', async t => {
  const f = source(t), before = digest(f.file);
  const port = 4447, url = 'http://127.0.0.1:' + port;
  const env = {...process.env, RELAY_PORT: String(port), RELAY_DATA_DIR: path.join(f.dir, 'data')};
  for (const key of ['STUDIO_WIDGET_PORT', 'RELAY_DESKTOP_HOST', 'RELAY_SUPERVISED', 'RELAY_RESTARTING']) delete env[key];
  const child = spawn(process.execPath, ['server.mjs'], {cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  let log = ''; child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
  f.closing.push(async () => { if (child.exitCode === null) { const ended = new Promise(resolve => child.once('exit', resolve)); child.kill(); await ended; } });
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null) throw Error(log);
    try { const r = await fetch(url + '/api/studio-instance'); if (r.ok) break; } catch {}
    if (attempt === 80) throw Error('Server startup timed out: ' + log);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const {token} = await (await fetch(url + '/api/state')).json();
  const post = (route, data = {}, headers = {'X-Relay-Token': token}) => fetch(url + route, {method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(data)});
  assert.equal((await post('/api/hold', {hold: true})).status, 200);
  const created = await post('/api/projects', {name: 'Imported', folder: f.folder});
  assert.equal(created.status, 201);
  const project = await created.json(), route = '/api/projects/' + project.id + '/relay-import';
  assert.deepEqual(await (await fetch(url + route)).json(), {available: true, conversations: 2, imported: 0, reason: null});
  assert.equal((await fetch(url + '/api/projects/missing/relay-import')).status, 404);
  assert.equal((await post(route, {}, {'X-Relay-Token': 'wrong'})).status, 403, 'importing needs the page token');
  const imported = await post(route);
  assert.equal(imported.status, 200);
  assert.deepEqual(await imported.json(), {conversations: 2, messages: 7, tasks: 5, skipped: 0});
  const state = await (await fetch(url + '/api/state?project=' + project.id)).json();
  assert.deepEqual(state.sessions.map(s => s.id).sort(), [f.done.session, f.live.session].sort());
  assert.deepEqual(await (await post(route)).json(), {conversations: 0, messages: 0, tasks: 0, skipped: 2});
  const other=await (await post('/api/projects',{name:'Other project',folder:f.other})).json();
  const external='/api/projects/'+other.id+'/relay-import';
  assert.equal((await post(external,{preview:true,sourceFolder:f.folder},{'X-Relay-Token':'wrong'})).status,403);
  assert.deepEqual(await (await post(external,{preview:true,sourceFolder:f.folder})).json(),{available:true,conversations:1,imported:0,reason:null});
  assert.equal((await (await fetch(url+'/api/state?project='+other.id)).json()).sessions.length,0);
  assert.equal((await post(external,{sourceFolder:'relative'})).status,400);
  assert.deepEqual(await (await post(external,{sourceFolder:f.folder})).json(),{conversations:1,messages:1,tasks:1,skipped:0});
  assert.deepEqual((await (await fetch(url+'/api/state?project='+other.id)).json()).sessions.map(s=>s.id),[f.foreign.session]);
  // The native folder dialog exists only in the desktop app.
  assert.equal((await post('/api/desktop/choose-folder')).status, 404);
  assert.equal(digest(f.file), before);
});
