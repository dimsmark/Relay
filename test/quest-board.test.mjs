import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../src/core/storage.mjs';

test('board spans projects, removes superseded questions and scopes the history book',t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'quest-test-'));
  const db=openStore(folder,folder);
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
  const project=db.defaultProject.id,other=db.createProject('Other',path.join(folder,'other')).id;
  const enqueue=(projectId,requestKey,sessionId)=>db.enqueue({text:requestKey,requestKey,projectId,sessionId,mode:'codex',access:'read',settings:db.settings()});
  const a=enqueue(project,'first');
  db.claimNext();db.finishTask(a.task,'done');
  const b=enqueue(other,'second');
  db.claimNext();db.finishTask(b.task,'asking');
  const c=enqueue(project,'third');
  db.claimNext();
  const d=enqueue(project,'fourth');
  const result=db.questBoard(project);
  assert.deepEqual(result.cards.map(r=>[r.id,r.state]),[[a.task,'done'],[b.task,'asking'],[c.task,'running'],[d.task,'queued']]);
  assert.equal(result.completed,1);
  assert.equal(db.questBoard(other).completed,0);
  assert.equal(db.questHistory(project,999)[0].id,a.task);
  assert.deepEqual(db.questHistory(project,a.task),[]);
  enqueue(other,'replacement',b.session);
  assert.ok(!db.questBoard(project).cards.some(r=>r.id===b.task));
});

test('a finished task stays on the board until its session was seen',t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'quest-test-'));
  let db=openStore(folder,folder);
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
  const project=db.defaultProject.id;
  const enqueue=(requestKey,sessionId,extra={})=>db.enqueue({text:requestKey,requestKey,projectId:project,sessionId,mode:'codex',access:'read',settings:db.settings(),...extra});
  const finish=state=>db.finishTask(db.claimNext().id,state);
  const done=()=>db.questBoard(project).cards.filter(c=>c.state==='done').map(c=>c.id);
  const first=enqueue('first');finish('done');
  assert.deepEqual(done(),[first.task]);
  // A side question or a cancelled follow-up doesn't hide or replace the result.
  const side=enqueue('side',first.session,{side:true});finish('done');
  assert.throws(()=>db.markSeen(project,first.session,side.task),{status:404});
  const cancelled=enqueue('cancelled',first.session);db.cancelQueued(project,cancelled.task);
  assert.deepEqual(done(),[first.task]);
  const other=enqueue('other');finish('done');
  assert.throws(()=>db.markSeen(project,first.session,other.task),{status:404});
  db.markSeen(project,first.session,first.task);
  assert.deepEqual(done(),[other.task]);
  // Seen survives a restart; the next result in that session is new again.
  db.close();db=openStore(folder,folder);
  assert.deepEqual(done(),[other.task]);
  const next=enqueue('next',first.session);finish('done');
  assert.deepEqual(done(),[other.task,next.task]);
  // Seeing an older result late doesn't clear or rewind a newer one.
  db.markSeen(project,first.session,first.task);assert.deepEqual(done(),[other.task,next.task]);
  db.markSeen(project,first.session,next.task);db.markSeen(project,first.session,first.task);
  assert.deepEqual(done(),[other.task]);
});

test('results finished before the Done column existed count as seen',t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'quest-test-'));
  let db=openStore(folder,folder);
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
  const project=db.defaultProject.id;
  db.enqueue({text:'old',requestKey:'old',projectId:project,mode:'codex',access:'read',settings:db.settings()});
  db.finishTask(db.claimNext().id,'done');
  const pending=db.enqueue({text:'pending',requestKey:'pending',projectId:project,mode:'codex',access:'read',settings:db.settings()});
  db.close();
  const file=readdirSync(folder).find(f=>/\.(db|sqlite)$/.test(f));
  const raw=new DatabaseSync(path.join(folder,file));raw.exec('ALTER TABLE sessions DROP COLUMN seen');raw.close();
  db=openStore(folder,folder);
  assert.deepEqual(db.questBoard(project).cards.map(c=>c.state),['queued']);
  db.finishTask(db.claimNext().id,'done');
  assert.deepEqual(db.questBoard(project).cards.map(c=>c.id),[pending.task]);
});
