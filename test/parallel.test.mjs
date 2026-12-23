// Parallel projects: tasks in different projects run side by side, bounded by a limit; sessions can share a project,
// separate projects with folders that overlap take turns, and each task's controls reach only that task.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,symlinkSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {runTask} from '../src/workflows/handoff.mjs';

function fixture(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-parallel-'));
  const db=openStore(path.join(dir,'data'),dir);
  t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
  const folder=name=>{const f=path.join(dir,name);mkdirSync(f,{recursive:true});return f;};
  const project=name=>db.createProject(name,folder(name));
  let n=0;
  const add=(p,text=`task ${++n}`,options={})=>db.enqueue({text,requestKey:text+':'+n,projectId:p.id,mode:'codex',access:'read',settings:db.settings(),...options});
  return {db,dir,folder,project,add};
}
// A runner whose tasks wait until released; records which tasks were running together.
function gated(){
  const gates=new Map(),running=new Set(),together=[];
  const execute=job=>{
    running.add(job.id);together.push([...running].sort());
    const g=Promise.withResolvers();gates.set(job.id,g);
    job.ctrl.signal.addEventListener('abort',()=>g.reject(new Error('Stopped by you.')));
    return g.promise.finally(()=>running.delete(job.id)).then(()=>'done');
  };
  const release=id=>gates.get(id)?.resolve();
  const started=id=>gates.has(id);
  return {execute,release,started,together,running};
}
const tick=()=>new Promise(r=>setTimeout(r,10));

test('tasks in different projects run at the same time, up to the limit',async t=>{
  const f=fixture(t),a=f.project('A'),b=f.project('B'),c=f.project('C');
  const ta=f.add(a),tb=f.add(b),tc=f.add(c);
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>2});
  const done=q.drain();await tick();
  assert.ok(g.started(ta.task)&&g.started(tb.task),'A and B start together');
  assert.ok(!g.started(tc.task),'C waits for a free slot');
  assert.deepEqual(q.running.map(j=>j.id).sort(),[ta.task,tb.task].sort());
  assert.equal(q.forProject(b.id).id,tb.task);
  g.release(ta.task);await tick();
  assert.ok(g.started(tc.task),'C starts when A finishes');
  g.release(tb.task);g.release(tc.task);await done;
  assert.equal(q.running.length,0);
  for(const x of [ta,tb,tc])assert.equal(f.db.task(x.task).state,'done');
});

test('a limit of 1 runs one task at a time',async t=>{
  const f=fixture(t),a=f.project('A'),b=f.project('B');
  const ta=f.add(a),tb=f.add(b);
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>1});
  const done=q.drain();await tick();
  assert.ok(g.started(ta.task)&&!g.started(tb.task));
  g.release(ta.task);await tick();g.release(tb.task);await done;
  assert.ok(g.together.every(set=>set.length===1),JSON.stringify(g.together));
});

test('an unconfirmed writer waits even when a slot is free',async t=>{
  const f=fixture(t),a=f.project('A'),b=f.project('B');
  const a1=f.add(a),a2=f.add(a,'writer',{access:'project'}),b1=f.add(b);
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>3});
  const done=q.drain();await tick();
  assert.ok(g.started(a1.task)&&g.started(b1.task)&&!g.started(a2.task));
  // The queue reports A's waiting task in order.
  assert.deepEqual(f.db.waiting(a.id).map(w=>w.id),[a2.task]);
  g.release(a1.task);await tick();
  assert.ok(g.started(a2.task));
  g.release(a2.task);g.release(b1.task);await done;
});

test('projects whose folders overlap take turns: nested folders, and a junction to the same folder',async t=>{
  const f=fixture(t),outer=f.project('outer');
  const inner=f.db.createProject('inner',f.folder(path.join('outer','game')));
  const other=f.project('other');
  const to=f.add(outer),ti=f.add(inner),tt=f.add(other);
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>3});
  const done=q.drain();await tick();
  assert.ok(g.started(to.task),'outer starts');
  assert.ok(!g.started(ti.task),'inner waits: its folder is inside outer');
  assert.ok(g.started(tt.task),'an unrelated project still starts');
  g.release(to.task);await tick();
  assert.ok(g.started(ti.task));
  g.release(ti.task);g.release(tt.task);await done;
  // A second name for the same folder (a directory junction) is the same folder.
  const link=path.join(f.dir,'alias');
  try{symlinkSync(f.folder('other'),link,'junction');}catch(e){t.diagnostic('junction not created: '+e.message);return;}
  assert.ok(f.db.foldersOverlap(link,path.join(f.dir,'other')));
  assert.ok(f.db.foldersOverlap(path.join(f.dir,'OUTER','game'),path.join(f.dir,'outer')),'case is ignored');
  assert.ok(!f.db.foldersOverlap(path.join(f.dir,'outer'),f.folder('outer-2')),'a common prefix is not nesting');
  assert.ok(f.db.foldersOverlap(path.join(f.dir,'missing'),path.join(f.dir,'other')),'an unknown folder counts as overlapping');
});

test('stopping one task leaves the other running; close stops every task',async t=>{
  const f=fixture(t),a=f.project('A'),b=f.project('B'),c=f.project('C');
  const ta=f.add(a),tb=f.add(b);
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>2});
  const done=q.drain();await tick();
  q.find(ta.task).ctrl.abort();await tick();
  assert.equal(f.db.task(ta.task).state,'stopped');
  assert.ok(g.running.has(tb.task)&&q.find(tb.task),'B keeps running');
  assert.equal(q.find(ta.task),null);
  const tc=f.add(c);const more=q.drain();await tick();
  assert.ok(g.started(tc.task),'the freed slot is used');
  q.close();await done;await more;await tick();
  assert.equal(f.db.task(tb.task).state,'stopped');
  assert.equal(f.db.task(tc.task).state,'stopped');
  assert.equal(q.running.length,0);
});

test('while new starts are held, running tasks finish and queued ones wait',async t=>{
  const f=fixture(t),a=f.project('A'),b=f.project('B');
  let held=false;
  const ta=f.add(a);
  const g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>2,held:()=>held});
  const done=q.drain();await tick();
  held=true;
  const tb=f.add(b);await q.drain();
  assert.ok(!g.started(tb.task),'B waits while held');
  g.release(ta.task);await tick();
  assert.equal(q.running.length,0,'nothing runs: Relay can restart');
  assert.equal(f.db.task(tb.task).state,'queued');
  held=false;const resumed=q.drain();await tick();
  assert.ok(g.started(tb.task),'resuming starts it');
  g.release(tb.task);await resumed;await done;
});

test('a recorded usage limit holds automatic turns, but an explicit retry runs',async t=>{
  const f=fixture(t),a=f.project('A');
  const calls=[];
  const adapter=async x=>{calls.push(x.agent);return 'reply';};
  const blocked=[];
  const turnBlocked=(agent,model,{explicit})=>{blocked.push(explicit);return explicit?null:'Not started: Codex is at a usage limit.';};
  const ta=f.add(a);
  const job=f.db.claimNext();
  const status=await runTask(f.db,{...job,ctrl:new AbortController(),turnBlocked},{codex:adapter,claude:adapter});
  assert.equal(status,'error');
  assert.deepEqual(calls,[],'the agent was not started');
  const m=f.db.messages(ta.session).at(-1);
  assert.deepEqual([m.author,m.state,m.stage],['codex','held','Answer']);
  assert.match(m.detail,/Not started/);
  f.db.finishTask(job.id,'error');
  // Retrying is explicit: the first turn runs.
  const retry=f.db.enqueueRecovery(a.id,ta.task,'retry');
  const next=f.db.claimNext();
  assert.equal(next.id,retry.task);
  assert.equal(await runTask(f.db,{...next,ctrl:new AbortController(),turnBlocked},{codex:adapter,claude:adapter}),'done');
  assert.deepEqual(calls,['codex']);
  assert.deepEqual(blocked,[false,true]);
});

test('only approved writers overlap, with undo protected on both sides',async t=>{
  const f=fixture(t),p=f.project('shared'),g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>4});
  const first=f.add(p,'first',{access:'full'});
  const second=f.add(p,'second',{access:'project',alongside:[first.task]});
  const stale=f.add(p,'stale',{access:'full',alongside:[first.task]});
  const later=f.add(p,'later',{sessionId:stale.session});
  const reader=f.add(p,'reader');
  const same=f.add(p,'same',{sessionId:first.session,access:'full',alongside:[first.task,second.task,reader.task]});
  const done=q.drain();
  assert.deepEqual([...g.running],[first.task,second.task,reader.task]);
  assert.ok(f.db.sharedChanges(first.task)&&f.db.sharedChanges(second.task));
  assert.equal(f.db.sharedChanges(reader.task),false);
  g.release(first.task);await tick();
  assert.ok(!g.started(stale.task)&&!g.started(later.task));
  assert.ok(g.started(same.task));
  q.close();await done;
});

test('read-only work shares a slot pool without disabling writer undo',async t=>{
  const f=fixture(t),p=f.project('shared'),g=gated(),q=createQueue(f.db,g.execute,null,{limit:()=>2});
  const writer=f.add(p,'writer',{access:'project'}),reader=f.add(p),extra=f.add(p);
  const done=q.drain();
  assert.deepEqual([...g.running],[writer.task,reader.task]);
  assert.equal(f.db.sharedChanges(writer.task),false);
  g.release(reader.task);await tick();
  assert.ok(g.started(extra.task));
  q.close();await done;
});

test('Send now starts only the selected row once and keeps its prompt and attachments',async t=>{
  const f=fixture(t),p=f.project('A'),g=gated();
  const q=createQueue(f.db,g.execute,null,{limit:()=>1});
  const first=f.add(p,'busy',{access:'project'}),older=f.add(p,'older',{access:'project'});
  const files=[{name:'example.png',path:'relay-attachments/example.png'}];
  const selected=f.add(p,'selected',{access:'project',attachments:files,mode:'claude'});
  const done=q.drain(),start=options=>q.sendNow(f.db.task(selected.task),options);
  const prompt=start();
  assert.equal(prompt.extra,true);
  assert.deepEqual(prompt.peers.map(j=>j.id),[first.task]);
  assert.equal(f.db.task(selected.task).state,'queued');
  assert.equal(f.db.sharedChanges(first.task),false);
  const approval={extra:true,alongside:[first.task]};
  assert.ok(start({...approval,dailyLimit:true}).blocked);
  assert.ok(start(approval).started);
  assert.ok(start(approval).blocked);
  assert.deepEqual([...g.running],[first.task,selected.task]);
  assert.equal(f.db.task(older.task).state,'queued');
  assert.deepEqual(q.find(selected.task).attachments,files);
  assert.equal(q.find(selected.task).agent,'claude');
  assert.deepEqual(f.db.messages(selected.session).map(m=>m.text),['selected']);
  assert.ok(f.db.sharedChanges(first.task)&&f.db.sharedChanges(selected.task));
  q.close();await done;await tick();
});

test('Send now rechecks peers, pauses, session order and cancellation',async t=>{
  const f=fixture(t),p=f.project('A'),g=gated();
  let held=false;
  const q=createQueue(f.db,g.execute,null,{limit:()=>3,held:()=>held});
  const a=f.add(p,'first',{access:'project'}),b=f.add(p,'second',{access:'project'});
  const c=f.add(p,'third',{access:'project'}),d=f.add(p,'fourth',{sessionId:c.session});
  const done=q.drain(),start=(row,alongside=[])=>q.sendNow(f.db.task(row.task),{alongside});
  assert.ok(start(c).confirm);
  assert.ok(start(d).blocked);
  held=true;assert.ok(start(b,[a.task]).blocked);held=false;
  assert.ok(start(b,[a.task]).started);
  assert.ok(start(c,[a.task]).confirm);
  assert.equal(f.db.task(c.task).state,'queued');
  assert.ok(f.db.cancelQueued(p.id,c.task));
  assert.ok(start(c).blocked);
  assert.ok(start(d).started);
  const same=f.add(p,'followup',{sessionId:a.session});
  assert.ok(start(same).blocked);
  q.close();await done;await tick();
});
