// Archiving and deleting sessions: storage (what is hidden, stopped, removed and kept) and the real HTTP
// endpoints, including stopping a session whose task is running.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../src/core/storage.mjs';

function fixture(t) {
  const folder = mkdtempSync(path.join(tmpdir(), 'relay-archive-'));
  const db = openStore(folder, folder);
  t.after(() => {db.close(); rmSync(folder, {recursive:true, force:true});});
  const projectId = db.defaultProject.id;
  const settings = db.settings();
  const send = (text, sessionId, extra={}) => db.enqueue({text, requestKey:'k'+Math.random(), projectId, sessionId, mode:'collaborate', access:'read', settings, ...extra});
  // A finished agent turn that cost $0.40 and 1,000 tokens.
  const turn = (session, task, agent='claude') => {
    const m = db.startAgent(session, agent, 'collaborate', false, {}, 'read', 'Plan', task, 0);
    db.recordUsage(m, {input:600, read:0, write:0, output:400, cost:0.4, model:'m'}, {});
    db.finish(m, 'done', 'ok', null);
    return m;
  };
  return {folder, db, projectId, send, turn};
}
const raw = folder => new DatabaseSync(path.join(folder, 'relay.sqlite'));
const ids = list => list.map(s => s.id);

test('archive hides a session, lists it as archived, and restore or a new message brings it back', t => {
  const {db, projectId, send} = fixture(t);
  const a = send('First').session, b = send('Second').session;
  db.archiveSession(projectId, a, true);
  assert.deepEqual(ids(db.sessions(projectId)), [b]);
  assert.deepEqual(ids(db.sessions(projectId, {archived:true})), [a]);
  assert.equal(db.session(a).archived, 1);
  db.archiveSession(projectId, a, false);
  assert.deepEqual(ids(db.sessions(projectId)).sort(), [a, b].sort());
  db.archiveSession(projectId, a, true);
  send('Carry on', a);
  assert.equal(db.session(a).archived, 0, 'sending a message in an archived session restores it');
});

test('archiving cancels queued work and stops waiting work, which Retry can pick up after a restore', t => {
  const {db, projectId, send} = fixture(t);
  const first = send('Asking');
  db.claimNext();
  db.finishTask(first.task, 'asking');
  const queued = send('Queued follow-up', first.session);
  const other = send('Other session');
  const result = db.archiveSession(projectId, first.session, true);
  assert.equal(result.stopped, 2);
  assert.equal(db.task(first.task).state, 'stopped');
  assert.equal(db.task(queued.task).state, 'cancelled');
  assert.equal(db.task(other.task).state, 'queued', 'other sessions keep their work');
});

test('delete removes the session, its side chats and their records; other sessions and today’s spend stay', t => {
  const {folder, db, projectId, send, turn} = fixture(t);
  const gone = send('Broken session', null, {team:{codex:{model:'', roles:'Art'}, claude:{model:'', roles:'Code'}, both:{roles:''}}});
  const kept = send('Good session');
  db.claimNext();
  const m = turn(gone.session, gone.task);
  db.saveChild(m, {ref:'child-1', label:'helper', state:'done'});
  turn(kept.session, kept.task, 'codex');
  db.finishTask(gone.task, 'done');
  const side = db.createSideChat({projectId, parent:gone.session});
  send('Side question', side, {side:true, mode:'claude'});
  const spendBefore = db.spendToday();
  const usageBefore = db.analytics(1, projectId);
  assert.equal(spendBefore.runs, 2);

  const result = db.deleteSession(projectId, gone.session);
  assert.equal(result.ids.length, 2, 'the side chat goes with it');
  assert.equal(db.session(gone.session), undefined);
  assert.deepEqual(ids(db.sessions(projectId)), [kept.session]);
  assert.equal(db.sessionTeam(gone.session), null);
  assert.deepEqual(db.messages(gone.session), []);
  assert.deepEqual(db.tasks(gone.session), []);
  assert.deepEqual(db.spendToday(), spendBefore, 'today’s spend is unchanged');
  assert.deepEqual(db.analytics(1, projectId), usageBefore, 'the Usage page is unchanged');
  assert.equal(db.messages(kept.session).length > 0, true);

  const check = raw(folder);
  try {
    for (const [table, where] of [['messages','session'],['tasks','session'],['side_chats','parent'],['session_teams','session'],['questions','session']])
      assert.equal(check.prepare(`SELECT count(*) n FROM ${table} WHERE ${where}=?`).get(gone.session).n, 0, table);
    assert.equal(check.prepare('SELECT count(*) n FROM child_runs WHERE message=?').get(m).n, 0);
    assert.equal(check.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {check.close();}
});

test('delete refuses a session with a running task and sessions of another project', t => {
  const {folder, db, projectId, send} = fixture(t);
  const s = send('Running');
  db.claimNext();
  assert.throws(() => db.deleteSession(projectId, s.session), {status:409});
  assert.equal(db.task(s.task).state, 'running');
  const otherFolder = path.join(folder, 'other');
  mkdirSync(otherFolder);
  const other = db.createProject('Other', otherFolder);
  assert.throws(() => db.deleteSession(other.id, s.session), {status:404});
  assert.throws(() => db.archiveSession(other.id, s.session, true), {status:404});
  assert.throws(() => db.archiveSession(projectId, 'no-such-session', true), {status:404});
});


// Through the real server, queue and agent runner: a stand-in `claude` that never finishes. Deleting its
// session stops the turn and removes the session; archiving another running session stops it and hides it.
test('end to end: archive and delete stop a running task first', {timeout:120000}, async t => {
  const {spawn} = await import('node:child_process');
  const fs = (await import('node:fs')).promises;
  const os = await import('node:os');
  const {randomUUID} = await import('node:crypto');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-archive-e2e-'));
  const folder = path.join(root, 'project'), data = path.join(root, 'data'), bin = path.join(root, 'bin');
  await fs.mkdir(folder); await fs.mkdir(bin);
  const fake = `let p='';for await(const c of process.stdin)p+=c;
console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'Working on it'}]}}));
setInterval(()=>{},1000);`;
  await fs.writeFile(path.join(bin, 'claude.mjs'), fake);
  if (process.platform === 'win32') await fs.writeFile(path.join(bin, 'claude.cmd'), '@node "%~dp0\claude.mjs" %*');
  else { await fs.writeFile(path.join(bin, 'claude'), '#!/usr/bin/env node\n' + fake); await fs.chmod(path.join(bin, 'claude'), 0o755); }
  const setup = openStore(data, process.cwd()), project = setup.createProject('Archive test', await fs.realpath(folder));
  // A session continued from a Claude session; archiving must keep its Claude details (they choose its workflows).
  const attached = setup.attachClaude(project.id, {title:'Continued from Claude', sourceId:'claude-src-1', sourceFolder:'C:/claude/project', archive:path.join(data, 'claude-src-1.jsonl'), size:42}, randomUUID());
  setup.close();
  const port = 4433, base = 'http://127.0.0.1:' + port;
  const env = {...process.env, RELAY_PORT:String(port), RELAY_DATA_DIR:data};
  for (const key of Object.keys(env)) if (['PATH', 'STUDIO_WIDGET_PORT'].includes(key.toUpperCase())) delete env[key];
  env.PATH = bin + path.delimiter + process.env.PATH;
  let log = '';
  const child = spawn(process.execPath, ['server.mjs'], {cwd:process.cwd(), windowsHide:true, env, stdio:'pipe'});
  child.stderr.on('data', b => log += b); child.stdout.on('data', b => log += b);
  t.after(async () => {
    if (child.exitCode == null) { child.kill(); await new Promise(r => child.once('close', r)); }
    await fs.rm(root, {recursive:true, force:true}).catch(() => {});
  });
  const getState = async () => (await fetch(base + '/api/state?project=' + project.id)).json();
  let state;
  for (let i = 0; i < 100 && !state; i++) {
    if (child.exitCode != null) throw new Error(log);
    try { const s = await getState(); if (s.project?.id === project.id) state = s; } catch {}
    if (!state) await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(state, 'server started\n' + log);
  const post = async (route, body) => { const res = await fetch(base + '/api/' + route, {method:'POST', headers:{'Content-Type':'application/json', 'X-Relay-Token':state.token}, body:JSON.stringify({project:project.id, ...body})}); return {status:res.status, body:await res.json()}; };
  const running = async session => { for (let i = 0; i < 200; i++) { const s = await getState(); if (s.blockers.some(b => b.session === session)) return; await new Promise(r => setTimeout(r, 100)); } throw new Error('never started\n' + log); };
  const start = async text => { const r = await post('run', {mode:'claude', access:'read', text, requestKey:randomUUID()}); assert.equal(r.status, 202, JSON.stringify(r)); return r.body.session ?? (await getState()).sessions[0].id; };

  const doomed = await start('Broken session');
  await running(doomed);
  const del = await post('session/delete', {session:doomed});
  assert.equal(del.status, 200, JSON.stringify(del));
  assert.ok(del.body.stopped >= 1);
  assert.equal((await fetch(base + '/api/session?id=' + doomed + '&project=' + project.id)).status, 404);
  const after = await getState();
  assert.ok(!after.sessions.some(s => s.id === doomed));
  assert.ok(!after.blockers.some(b => b.session === doomed), 'no task of the deleted session is running');

  const shelved = await start('Session to archive');
  await running(shelved);
  const arc = await post('session/archive', {session:shelved, archived:true});
  assert.equal(arc.status, 200, JSON.stringify(arc));
  assert.ok(arc.body.stopped >= 1);
  const s2 = await getState();
  assert.ok(!s2.sessions.some(s => s.id === shelved), 'hidden from the session list');
  assert.ok(!s2.blockers.some(b => b.session === shelved), 'its task stopped');
  const listed = await (await fetch(base + '/api/sessions?archived=1&project=' + project.id)).json();
  assert.deepEqual(listed.sessions.map(s => s.id), [shelved]);
  const opened = await (await fetch(base + '/api/session?id=' + shelved + '&project=' + project.id)).json();
  assert.equal(opened.archived, true);
  assert.ok(opened.messages.length > 0, 'its conversation is kept');
  assert.equal((await post('session/archive', {session:shelved, archived:false})).status, 200);
  assert.ok((await getState()).sessions.some(s => s.id === shelved), 'restored');

  const expectClaude = (c, where) => { assert.ok(c, where + ' carries the attached-Claude details'); assert.equal(c.sourceId, 'claude-src-1'); assert.equal(c.sourceFolder, 'C:/claude/project'); assert.equal(c.size, 42); assert.equal(c.ready, false); };
  expectClaude((await getState()).sessions.find(s => s.id === attached)?.claude, 'the session list');
  assert.equal((await post('session/archive', {session:attached, archived:true})).status, 200);
  expectClaude((await (await fetch(base + '/api/sessions?archived=1&project=' + project.id)).json()).sessions.find(s => s.id === attached)?.claude, 'the archived list');
  const reopened = await (await fetch(base + '/api/session?id=' + attached + '&project=' + project.id)).json();
  assert.equal(reopened.archived, true);
  expectClaude(reopened.claude, 'the opened archived session');
  assert.equal(opened.claude, null, 'an ordinary session has no Claude details');
  assert.equal((await post('session/archive', {session:attached, archived:false})).status, 200);
  expectClaude((await getState()).sessions.find(s => s.id === attached)?.claude, 'the session list after a restore');

  assert.equal((await post('session/delete', {session:'missing'})).status, 404);
  assert.equal((await post('session/archive', {session:shelved})).status, 400);
});
