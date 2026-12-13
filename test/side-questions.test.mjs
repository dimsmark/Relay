// Side questions ("Ask Codex now"): a read-only question to one agent that runs next to the session's
// running task in the same project, without becoming that session's current task.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {createQueue} from '../src/workflows/queue.mjs';

function fixture(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-side-'));
  const db=openStore(path.join(dir,'data'),dir);
  t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
  const folder=path.join(dir,'A');mkdirSync(folder,{recursive:true});
  const p=db.createProject('A',folder);
  let n=0;
  const add=(options={})=>db.enqueue({text:'task '+(++n),requestKey:'k'+n,projectId:p.id,mode:'team',access:'full',settings:db.settings(),...options});
  const ask=(session,agent='codex',text='a question '+(++n))=>db.enqueue({text,requestKey:'q'+n,projectId:p.id,sessionId:session,mode:agent,access:'read',settings:db.settings(),side:true});
  return {db,p,add,ask};
}
function gated(){
  const gates=new Map();
  const execute=job=>{const g=Promise.withResolvers();gates.set(job.id,g);job.ctrl.signal.addEventListener('abort',()=>g.reject(new Error('Stopped by you.')));return g.promise.then(()=>'done');};
  return {execute,release:id=>gates.get(id)?.resolve(),started:id=>gates.has(id)};
}
const tick=()=>new Promise(r=>setTimeout(r,10));

test('a side question starts while the project’s task runs; a second main task still waits',async t=>{
  const f=fixture(t);
  const build=f.add();
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>2,sideLimit:()=>2});
  const done=q.drain();await tick();
  assert.ok(g.started(build.task));
  const other=f.add();
  const question=f.ask(build.session);
  q.drain();await tick();
  assert.ok(g.started(question.task),'the question runs next to the build');
  assert.ok(!g.started(other.task),'a second main task in the same project still waits');
  assert.equal(q.forProject(f.p.id).id,build.task,'the project’s task is still the build');
  assert.deepEqual(q.sides(f.p.id).map(j=>j.id),[question.task]);
  assert.equal(f.db.task(question.task).side,1);
  g.release(question.task);await tick();
  assert.equal(f.db.task(question.task).state,'done');
  g.release(build.task);await tick();g.release(other.task);await done;
});

test('side questions have their own slots, and share the one slot when sideLimit is 0',async t=>{
  const f=fixture(t);
  const build=f.add();
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>1,sideLimit:()=>1});
  q.drain();await tick();
  const a=f.ask(build.session),b=f.ask(build.session,'claude');
  q.drain();await tick();
  assert.ok(g.started(a.task)&&!g.started(b.task),'one side slot: the second question waits');
  g.release(a.task);await tick();
  assert.ok(g.started(b.task));
  g.release(b.task);g.release(build.task);await tick();

  // sideLimit 0 (daily spending limit): everything runs one at a time.
  const f2=fixture(t),build2=f2.add();
  const g2=gated(),q2=createQueue(f2.db,g2.execute,null,{limit:()=>1,sideLimit:()=>0});
  q2.drain();await tick();
  const c=f2.ask(build2.session);
  q2.drain();await tick();
  assert.ok(!g2.started(c.task),'with a shared single slot the question waits for the build');
  g2.release(build2.task);await tick();
  assert.ok(g2.started(c.task));
  g2.release(c.task);await tick();
});

test('a side question never replaces the session’s task: Retry, follow-ups and waiting still target it',async t=>{
  const f=fixture(t);
  const build=f.add();
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>2,sideLimit:()=>2});
  q.drain();await tick();
  const question=f.ask(build.session);
  q.drain();await tick();
  // Follow-ups still reach the build, never the side question.
  const m=f.db.addDirection(f.p.id,build.session,build.task,'more detail',[],'d1');
  assert.ok(Number.isInteger(m));
  assert.throws(()=>f.db.addDirection(f.p.id,build.session,question.task,'x',[],'d2'),/side/);
  g.release(question.task);await tick();
  // Stop the build: it stays recoverable although the question task is newer.
  q.find(build.task).ctrl.abort();await tick();
  assert.equal(f.db.task(build.task).state,'stopped');
  const point=f.db.recoveryPoint(f.p.id,build.task);
  assert.equal(point.task.id,build.task);
  assert.throws(()=>f.db.recoveryPoint(f.p.id,question.task),/side/);
});

test('only one-agent read-only questions in a plain conversation can be asked on the side',t=>{
  const f=fixture(t);
  const build=f.add();
  assert.throws(()=>f.db.enqueue({text:'x',requestKey:'s1',projectId:f.p.id,sessionId:build.session,mode:'team',access:'read',settings:f.db.settings(),side:true}),/one agent, read-only/);
  assert.throws(()=>f.db.enqueue({text:'x',requestKey:'s2',projectId:f.p.id,sessionId:build.session,mode:'codex',access:'full',settings:f.db.settings(),side:true}),/one agent, read-only/);
  assert.throws(()=>f.db.enqueue({text:'x',requestKey:'s3',projectId:f.p.id,mode:'codex',access:'read',settings:f.db.settings(),side:true}),/open conversation/);
  // The same submission ID can't switch between a side question and a normal task.
  f.db.enqueue({text:'same',requestKey:'same',projectId:f.p.id,sessionId:build.session,mode:'codex',access:'read',settings:f.db.settings(),side:true});
  assert.throws(()=>f.db.enqueue({text:'same',requestKey:'same',projectId:f.p.id,sessionId:build.session,mode:'codex',access:'read',settings:f.db.settings()}),/already used/);
});

test('“Ask now” on a waiting follow-up moves it to a side question exactly once',async t=>{
  const f=fixture(t);
  const build=f.add();
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>2,sideLimit:()=>2});
  q.drain();await tick();
  const m=f.db.addDirection(f.p.id,build.session,build.task,'what happened to Dots?',[],'d1');
  const asked=f.db.askDirection(f.p.id,build.session,m,'codex',f.db.settings());
  assert.equal(asked.side,true);
  const t2=f.db.task(asked.task);
  assert.equal(t2.text,'what happened to Dots?');assert.equal(t2.mode,'codex');assert.equal(t2.access,'read');
  const moved=f.db.messages(build.session).find(x=>x.id===m);
  assert.equal(moved.stage,'Withdrawn');assert.match(moved.detail,/Asked separately: Codex/);
  assert.equal(f.db.pendingDirections(build.task),0,'the build no longer receives it');
  assert.throws(()=>f.db.askDirection(f.p.id,build.session,m,'codex',f.db.settings()),/withdrawn/);
  // A follow-up the build already took can't be asked again.
  const m2=f.db.addDirection(f.p.id,build.session,build.task,'taken',[],'d2');
  f.db.claimDirections([{id:m2,version:0}],'r');
  assert.throws(()=>f.db.askDirection(f.p.id,build.session,m2,'claude',f.db.settings()),/already included/);
  q.drain();await tick();
  assert.ok(g.started(asked.task));
  g.release(asked.task);g.release(build.task);await tick();
});
