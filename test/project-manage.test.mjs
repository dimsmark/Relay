// Renaming and deleting projects, renaming sessions: storage (what is removed and kept, which project
// becomes the main one) and the real HTTP endpoints. Throwaway folders and databases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/core/storage.mjs';

function scratch(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'relay-manage-'))), closing = [];
  t.after(async () => { for (const close of closing.reverse()) await close(); rmSync(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}); });
  const folder = name => { const f = path.join(dir, name); mkdirSync(f, {recursive: true}); return f; };
  return {dir, closing, folder};
}
// Every table with a project column, and how many of its rows belong to each project.
function projectRows(file, projectId) {
  const raw = new DatabaseSync(file, {readOnly: true});
  try {
    const out = {};
    for (const {name} of raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
      const cols = raw.prepare('PRAGMA table_info(' + name + ')').all().map(c => c.name);
      for (const col of ['project_id', 'project'].filter(c => cols.includes(c))) {
        const n = raw.prepare('SELECT count(*) n FROM ' + name + ' WHERE ' + col + '=?').get(projectId).n;
        if (n) out[name + '.' + col] = n;
      }
    }
    return out;
  } finally { raw.close(); }
}
// Fills a project with a conversation and every kind of saved project data.
function seed(db, projectId, label) {
  const settings = db.settings();
  const job = db.enqueue({text: label + ' request', requestKey: label + '-1', projectId, mode: 'claude', access: 'read', settings});
  db.claimNext();
  const m = db.startAgent(job.session, 'claude', 'claude', false, {}, 'read', 'Answer', job.task, 0);
  db.recordUsage(m, {input: 600, read: 0, write: 0, output: 400, cost: 0.4, model: 'm'}, {});
  db.finish(m, 'done', 'ok', null);
  db.finishTask(job.task, 'done');
  db.createSideChat({projectId, parent: job.session, title: label + ' side'});
  db.saveSessionTeam(projectId, job.session, {codex: {model: '', roles: 'Art'}, claude: {model: '', roles: 'Code'}, both: {roles: ''}});
  db.addDecision(projectId, label + ' decision');
  db.addPrompt(projectId, {title: label + ' prompt', text: 'Do it', mode: 'claude'});
  db.saveNotes(projectId, label + ' notes');
  db.saveProfile(projectId, {build: 'npm test'});
  db.addConnection(projectId, {name: label + ' site', kind: 'url', target: 'https://example.com', access: 'read'});
  const brief = db.addBrief(projectId, {title: label + ' brief', text: 'Brief'});
  db.reviewOutput(projectId, {path: 'out.png', hash: 'a'.repeat(64), decision: 'approved', text: ''});
  db.addPreferred({projectId, path: 'out.png', name: 'out.png', kind: 'image', size: 1, file: label + '-preferred.png', hash: 'a'.repeat(64)});
  const ref = db.addReference({projectId, ref: label + '-ref', path: 'ref.png', name: 'ref.png', kind: 'image', size: 1, hash: 'b'.repeat(64), file: label + '-reference.png'});
  db.setBriefReference(projectId, brief, label + '-ref', 'style', '', ref.id);
  db.savePermission({id: label + '-perm', session: job.session, task: job.task, project: projectId, agent: 'claude', state: 'pending', created: Date.now()});
  db.beginSnapshot(job.task, job.session, projectId, db.project(projectId).folder);
  return {session: job.session, task: job.task};
}

test('deleting a project removes all its data, keeps other projects and spend, and moves the main project', async t => {
  const {dir, closing, folder} = scratch(t);
  const a = folder('a'), b = folder('b'), data = path.join(dir, 'data'), file = path.join(data, 'relay.sqlite');
  let db = openStore(data, a);
  closing.push(() => db.close());
  const A = db.defaultProject.id, B = db.createProject('Bee', b).id;
  db.addPrompt(A, {title: 'Everywhere', text: 'Shared', mode: 'claude'}, true);
  seed(db, A, 'a');
  seed(db, B, 'b');
  // Queued work in both projects (added after seeding, so seeding's claims don't start it).
  const follow = (P, label) => db.enqueue({text: label, requestKey: label, projectId: P, mode: 'claude', access: 'read', settings: db.settings()}).task;
  follow(A, 'a-later');
  const keptQueued = follow(B, 'b-later');
  const before = projectRows(file, B), spend = db.spendToday();
  assert.ok(Object.keys(projectRows(file, A)).length >= 15, 'the fixture fills most project tables: ' + JSON.stringify(projectRows(file, A)));

  const result = db.deleteProject(A);
  assert.equal(result.sessions, 2, 'two conversations; the side chat is not counted');
  assert.equal(result.project, B);
  assert.deepEqual(result.files, {preferred: ['a-preferred.png'], references: ['a-reference.png']});
  assert.equal(db.project(A), undefined);
  assert.deepEqual(projectRows(file, A), {'removed_usage.project_id': 1}, 'only the spend record of the deleted project remains');
  assert.deepEqual(projectRows(file, B), before, 'the other project is untouched');
  assert.deepEqual({...db.spendToday()}, {...spend}, 'today’s spend keeps the deleted project’s usage');
  assert.equal(db.task(keptQueued).state, 'queued', 'the other project’s queued work stays queued');
  assert.ok(db.prompts(B).some(p => p.title === 'Everywhere'), 'prompts saved for every project stay');
  assert.equal(db.defaultProject.id, B, 'the remaining project becomes the main one');
  assert.equal(db.settings().folder, db.project(B).folder);
  const check = new DatabaseSync(file, {readOnly: true});
  assert.equal(check.prepare('PRAGMA foreign_key_check').all().length, 0);
  check.close();

  assert.throws(() => db.deleteProject(B), e => e.status === 400 && /at least one project/.test(e.message));
  assert.throws(() => db.deleteProject(A), e => e.status === 404);

  // A restart doesn't bring it back, even with the deleted project's folder passed as the initial folder.
  db.close();
  db = openStore(data, a);
  assert.deepEqual(db.projects().map(p => p.id), [B]);
  assert.equal(db.defaultProject.id, B);
  // The folder is free for a new project again.
  assert.notEqual(db.createProject('A again', a).id, A);
});

test('a project with a running task cannot be deleted; its queued and waiting work is cancelled by a delete', t => {
  const {dir, closing, folder} = scratch(t);
  const db = openStore(path.join(dir, 'data'), folder('a'));
  closing.push(() => db.close());
  const B = db.createProject('Bee', folder('b')).id, settings = db.settings();
  const job = db.enqueue({text: 'Run', requestKey: 'r1', projectId: B, mode: 'claude', access: 'read', settings});
  db.claimNext();
  assert.throws(() => db.deleteProject(B), e => e.status === 409);
  assert.ok(db.project(B), 'nothing was removed');
  db.finishTask(job.task, 'stopped');
  db.enqueue({text: 'Later', requestKey: 'r2', projectId: B, mode: 'claude', access: 'read', settings});
  assert.equal(db.deleteProject(B).stopped, 1);
  assert.equal(db.waiting(B).length, 0);
  assert.equal(db.claimNext(), undefined, 'nothing of the deleted project is left to start');
});

test('renaming projects and sessions: validation, ownership, archived sessions, and the names survive a restart', t => {
  const {dir, closing, folder} = scratch(t);
  const data = path.join(dir, 'data');
  let db = openStore(data, folder('a'));
  closing.push(() => db.close());
  const A = db.defaultProject.id, B = db.createProject('Bee', folder('b')).id, settings = db.settings();
  const s = db.enqueue({text: 'First message title', requestKey: 's1', projectId: A, mode: 'claude', access: 'read', settings}).session;
  const other = db.enqueue({text: 'Other', requestKey: 's2', projectId: B, mode: 'claude', access: 'read', settings}).session;

  assert.equal(db.renameProject(A, '  Main   game  ').name, 'Main game');
  assert.equal(db.defaultProject.name, 'Main game', 'the main project shows its new name');
  assert.equal(db.renameProject(B, 'Main game').name, 'Main game', 'names don’t have to be unique');
  for (const bad of ['', '   ', 'x'.repeat(81), null, 7]) assert.throws(() => db.renameProject(A, bad), e => e.status === 400);
  assert.throws(() => db.renameProject('nope', 'Name'), e => e.status === 404);

  assert.equal(db.renameSession(A, s, ' Boss  fight\nideas '), 'Boss fight ideas');
  assert.equal(db.renameSession(A, s, 'x'.repeat(120)).length, 120);
  for (const bad of ['', ' ', 'x'.repeat(121), undefined]) assert.throws(() => db.renameSession(A, s, bad), e => e.status === 400);
  assert.throws(() => db.renameSession(A, other, 'Mine'), e => e.status === 404, 'a session of another project');
  assert.throws(() => db.renameSession(A, 'missing', 'Mine'), e => e.status === 404);
  const updated = db.session(s).updated;
  db.renameSession(A, s, 'Boss fight ideas');
  assert.equal(db.session(s).updated, updated, 'renaming doesn’t move the session to the top');
  db.archiveSession(A, s, true);
  db.renameSession(A, s, 'Archived and renamed');
  // A further message keeps the chosen title; search finds it by the new name.
  db.enqueue({text: 'Another message', requestKey: 's3', projectId: A, sessionId: s, mode: 'claude', access: 'read', settings});
  assert.equal(db.session(s).title, 'Archived and renamed');
  assert.ok(db.search('Archived and').some(r => r.session === s));

  db.close();
  db = openStore(data, folder('a'));
  assert.equal(db.session(s).title, 'Archived and renamed');
  assert.equal(db.project(A).name, 'Main game');
});

test('a deleted project’s conversations can be imported again from its folder', t => {
  const {dir, closing, folder} = scratch(t);
  const b = folder('b');
  const old = openStore(path.join(b, '.relay'), b);
  old.enqueue({text: 'Old conversation', requestKey: 'o1', projectId: old.defaultProject.id, mode: 'claude', access: 'read', settings: {}});
  old.close();
  const db = openStore(path.join(dir, 'data'), folder('a'));
  closing.push(() => db.close());
  const first = db.createProject('Bee', b);
  assert.equal(db.importRelay(first).conversations, 1);
  assert.equal(db.relayImportInfo(first).available, false);
  db.deleteProject(first.id);
  const again = db.createProject('Bee', b);
  assert.equal(db.relayImportInfo(again).conversations, 1);
  assert.equal(db.importRelay(again).conversations, 1);
  assert.equal(db.sessions(again.id).length, 1);
});

test('end to end: rename and delete endpoints, running-task block, file cleanup and restart', {timeout: 120000}, async t => {
  const {spawn} = await import('node:child_process');
  const {randomUUID} = await import('node:crypto');
  const {dir, closing, folder} = scratch(t);
  const a = folder('a'), b = folder('b'), bin = folder('bin'), data = path.join(dir, 'data');
  const fake = `let p='';for await(const c of process.stdin)p+=c;
console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'Working on it'}]}}));
setInterval(()=>{},1000);`;
  writeFileSync(path.join(bin, 'claude.mjs'), fake);
  if (process.platform === 'win32') writeFileSync(path.join(bin, 'claude.cmd'), '@node "%~dp0\\claude.mjs" %*');
  else { writeFileSync(path.join(bin, 'claude'), '#!/usr/bin/env node\n' + fake, {mode: 0o755}); }
  const setup = openStore(data, a), A = setup.defaultProject.id, B = setup.createProject('Bee', b).id;
  seed(setup, A, 'a');
  setup.close();
  for (const [sub, name] of [['preferred', 'a-preferred.png'], ['references', 'a-reference.png']]) { mkdirSync(path.join(data, sub), {recursive: true}); writeFileSync(path.join(data, sub, name), 'x'); }
  writeFileSync(path.join(data, 'preferred', 'unrelated.png'), 'x');

  const port = 4436, base = 'http://127.0.0.1:' + port;
  // Nothing inherited from a Relay this test may be running under (desktop host channel, data folder, port).
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(RELAY_|PATH$|STUDIO_WIDGET_PORT$)/i.test(key)));
  Object.assign(env, {RELAY_PORT: String(port), RELAY_DATA_DIR: data});
  env.PATH = bin + path.delimiter + process.env.PATH;
  let child, log = '', token;
  const start = async () => {
    log = '';
    child = spawn(process.execPath, ['server.mjs'], {cwd: process.cwd(), windowsHide: true, env, stdio: 'pipe'});
    child.stderr.on('data', c => log += c); child.stdout.on('data', c => log += c);
    for (let i = 0; i < 100; i++) {
      if (child.exitCode != null) throw new Error(log);
      try { const s = await (await fetch(base + '/api/state')).json(); if (s.token) { token = s.token; return s; } } catch {}
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('server did not start\n' + log);
  };
  const stop = async () => { if (child.exitCode == null) { child.kill(); await new Promise(r => child.once('close', r)); } };
  closing.push(stop);
  await start();
  const post = async (route, body) => { const res = await fetch(base + '/api/' + route, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Relay-Token': token}, body: JSON.stringify(body)}); return {status: res.status, body: await res.json()}; };
  const state = async project => (await fetch(base + '/api/state?project=' + project)).json();

  // Renaming.
  const renamed = await post('projects/rename', {project: B, name: ' Bee game '});
  assert.equal(renamed.status, 200, JSON.stringify(renamed));
  assert.deepEqual(renamed.body.project, {id: B, name: 'Bee game', folder: realpathSync.native(b)});
  assert.equal((await post('projects/rename', {project: B, name: ''})).status, 400);
  assert.equal((await post('projects/rename', {project: 'missing', name: 'X'})).status, 404);
  const aSession = (await state(A)).sessions[0].id;
  const titled = await post('session/rename', {project: A, session: aSession, title: 'Renamed session'});
  assert.deepEqual(titled, {status: 200, body: {ok: true, title: 'Renamed session'}});
  assert.equal((await state(A)).sessions[0].title, 'Renamed session');
  assert.equal((await post('session/rename', {project: B, session: aSession, title: 'X'})).status, 404, 'a session of another project');
  assert.equal((await post('session/rename', {project: A, session: aSession, title: 'x'.repeat(121)})).status, 400);

  // A running task blocks the delete.
  const run = await post('run', {project: B, mode: 'claude', access: 'read', text: 'Keep running', requestKey: randomUUID()});
  assert.equal(run.status, 202, JSON.stringify(run));
  for (let i = 0; i < 200 && !(await state(B)).blockers.some(x => x.project === B); i++) await new Promise(r => setTimeout(r, 100));
  const blocked = await post('projects/delete', {project: B});
  assert.equal(blocked.status, 409, JSON.stringify(blocked));
  assert.ok((await state(B)).project, 'still there');

  // Deleting the main project: the other one takes over, Relay's copies go, project files stay.
  writeFileSync(path.join(a, 'keep.txt'), 'project file');
  const del = await post('projects/delete', {project: A});
  assert.equal(del.status, 200, JSON.stringify(del));
  assert.deepEqual(del.body, {ok: true, sessions: 1, project: B});
  assert.equal((await fetch(base + '/api/state?project=' + A)).status, 404);
  assert.equal((await (await fetch(base + '/api/state')).json()).project.id, B, 'the page without a project opens the new main project');
  assert.ok(!existsSync(path.join(data, 'preferred', 'a-preferred.png')));
  assert.ok(!existsSync(path.join(data, 'references', 'a-reference.png')));
  assert.ok(existsSync(path.join(data, 'preferred', 'unrelated.png')), 'other Gallery copies stay');
  assert.ok(existsSync(path.join(a, 'keep.txt')), 'files in the project folder are never touched');
  assert.equal((await post('projects/delete', {project: B})).status, 409, 'still running');

  // After a restart the deleted project stays gone.
  await stop();
  const restarted = await start();
  assert.equal(restarted.project.id, B);
  assert.deepEqual(restarted.projects.map(p => p.id), [B]);
  assert.equal(restarted.projects[0].name, 'Bee game');
  assert.equal((await post('projects/delete', {project: B})).status, 400, 'the last project can’t be deleted');
});
