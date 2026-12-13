import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {DatabaseSync} from 'node:sqlite';
import {todoUpdates,todoStore,todoInstruction} from '../src/workflows/session-todos.mjs';
const block=(status,text='Verify recovery')=>'```relay-todos\n'+JSON.stringify({items:[{id:'repair',text,status}]})+'\n```';
test('checklists stream complete updates once, isolate agents and sessions, and survive restart',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-todos-'));let store=openStore(dir,dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const job=store.enqueue({requestKey:'a',projectId:store.defaultProject.id,text:'Fix',mode:'codex',access:'read',settings:{}});
  store.claimNext();const message=store.startAgent(job.session,'codex','codex',false,null,'read','Answer',job.task,0);
  store.progress(message,block('in_progress').slice(0,-3),null);assert.equal(store.sessionTodos(job.session).length,0);
  store.progress(message,block('in_progress'),null);assert.equal(store.sessionTodos(job.session)[0].status,'in_progress');
  store.updateTodo(job.session,{agent:'codex',id:'repair',status:'done'});
  store.progress(message,block('in_progress')+'\nStill streaming',null);assert.equal(store.sessionTodos(job.session)[0].status,'done','stream replay preserves user edit');
  const peer=store.startAgent(job.session,'claude','claude',false,null,'read','Answer',job.task,0);
  store.progress(peer,block('pending','Review'),null);assert.equal(store.sessionTodos(job.session).length,2);
  store.finish(message,'done',block('in_progress')+'\n'+block('done'),null);
  store.progress(message,block('in_progress')+'\n'+block('done')+'\n'+block('in_progress'),null);
  assert.equal(store.sessionTodos(job.session).find(i=>i.agent==='codex').status,'in_progress','a later identical update can reopen work');
  store.finish(message,'done',block('in_progress')+'\n'+block('done')+'\n'+block('in_progress')+'\n'+block('done'),null);
  assert.deepEqual(store.sessionTodos('unrelated'),[]);
  assert.throws(()=>store.updateTodo('unrelated',{agent:'codex',id:'repair',status:'done'}),e=>e.status===404);
  store.close();store=openStore(dir,dir);
  assert.equal(store.sessionTodos(job.session).find(i=>i.agent==='codex').status,'done');
  store.deleteSession(store.defaultProject.id,job.session);assert.deepEqual(store.sessionTodos(job.session),[]);
});
test('checklist parser ignores malformed, partial and invalid status blocks',()=>{
  assert.deepEqual(todoUpdates(block('invented')),[]);
  assert.deepEqual(todoUpdates('```relay-todos\n{bad}\n```'),[]);
  assert.equal(todoUpdates(block('done')).length,1);
});

test('archives persist, exclude agent context, survive repeated completion and restore on reopened work',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-todos-'));let store=openStore(dir,dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const job=store.enqueue({requestKey:'archive',projectId:store.defaultProject.id,text:'Archive',mode:'codex',access:'read',settings:{}});
  const message=store.startAgent(job.session,'codex','codex',false,null,'read','Answer',job.task,0);
  store.progress(message,block('pending'),null);
  assert.throws(()=>store.updateTodo(job.session,{agent:'codex',id:'repair',action:'archive'}),e=>e.status===400);
  store.progress(message,block('pending')+'\n'+block('done'),null);
  const before=store.sessionTodos(job.session)[0].updated;
  store.updateTodo(job.session,{agent:'codex',id:'repair',action:'archive'});
  assert.equal(store.sessionTodos(job.session)[0].updated,before,'archiving preserves work recency');
  assert.ok(!todoInstruction(store.sessionTodos(job.session)).includes('Verify recovery'));
  store.close();store=openStore(dir,dir);
  assert.equal(store.sessionTodos(job.session)[0].archived,1);
  store.progress(message,block('pending')+'\n'+block('done')+'\n'+block('done'),null);
  assert.equal(store.sessionTodos(job.session)[0].archived,1,'repeated completion stays archived');
  assert.equal(store.sessionTodos(job.session)[0].updated,before,'unchanged agent reports do not change recency');
  store.updateTodo(job.session,{agent:'codex',id:'repair',action:'restore'});
  assert.equal(store.sessionTodos(job.session)[0].archived,0);
  store.updateTodo(job.session,{action:'archive_done'});
  store.progress(message,block('pending')+'\n'+block('done')+'\n'+block('done')+'\n'+block('in_progress'),null);
  assert.equal(store.sessionTodos(job.session)[0].archived,0,'agent reopening restores the item');
  store.updateTodo(job.session,{action:'archive_done'});
  assert.equal(store.sessionTodos(job.session)[0].archived,0,'bulk archive leaves unfinished work alone');
  store.updateTodo(job.session,{agent:'codex',id:'repair',status:'done'});
  store.updateTodo('unrelated',{action:'archive_done'});
  assert.equal(store.sessionTodos(job.session)[0].archived,0,'bulk archive stays in the selected session');
  store.updateTodo(job.session,{action:'archive_done'});
  store.updateTodo(job.session,{agent:'codex',id:'repair',status:'pending'});
  assert.equal(store.sessionTodos(job.session)[0].archived,0,'user reopening restores the item');
  assert.throws(()=>store.updateTodo('unrelated',{agent:'codex',id:'repair',action:'restore'}),e=>e.status===404);
  assert.throws(()=>store.updateTodo(job.session,{action:'delete'}),e=>e.status===400);
});

test('existing checklist databases gain an archive column without losing items',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(`PRAGMA foreign_keys=OFF;
      CREATE TABLE session_todos(session TEXT,agent TEXT,item TEXT,text TEXT,status TEXT,task INTEGER,updated INTEGER,PRIMARY KEY(session,agent,item));
      INSERT INTO session_todos VALUES('old','codex','saved','Existing work','done',1,100);`);
    const store=todoStore(db);
    assert.deepEqual(store.sessionTodos('old').map(row=>({...row})),[{agent:'codex',id:'saved',text:'Existing work',status:'done',task:1,updated:100,archived:0}]);
    store.updateTodo('old',{action:'archive_done'});
    assert.equal(todoStore(db).sessionTodos('old')[0].archived,1,'migration is repeatable');
  }finally{db.close();}
});
