import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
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
  assert.deepEqual(result.cards.map(r=>[r.id,r.state]),[[b.task,'asking'],[c.task,'running'],[d.task,'queued']]);
  assert.equal(result.completed,1);
  assert.equal(db.questBoard(other).completed,0);
  assert.equal(db.questHistory(project,999)[0].id,a.task);
  assert.deepEqual(db.questHistory(project,a.task),[]);
  enqueue(other,'replacement',b.session);
  assert.ok(!db.questBoard(project).cards.some(r=>r.id===b.task));
});
