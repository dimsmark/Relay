// Usage-limit waits: a turn held before it started parks its task as waiting_limit, keeps its stage and
// earlier work, and resumes once per reset: by you (Resume), or by itself only with the setting on.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {waitStatus,resumeAfterResets,providerLimit} from '../src/agents/provider-limits.mjs';
import {brief} from './fixtures.mjs';

const hour=3600000;
function fixture(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-limits-'));
  let db=openStore(path.join(dir,'data'),dir);
  t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
  const folder=path.join(dir,'A');mkdirSync(folder);
  const project=db.createProject('A',folder);
  let n=0;
  const add=(options={})=>db.enqueue({text:'task '+(++n),requestKey:'k'+n,projectId:project.id,mode:'design',access:'read',settings:db.settings(),...options});
  // Runs the next queued task to the end, like the queue does (claim, run, record the final state).
  const runNext=async(turnBlocked,calls=[])=>{
    const job=db.claimNext();
    const reply=async x=>{calls.push(x.agent);return x.agent==='codex'?brief('plan'):'Built it.';};
    const status=await runTask(db,{...job,ctrl:new AbortController(),turnBlocked},{codex:reply,claude:reply});
    db.finishTask(job.id,status);
    return {job,status,calls};
  };
  const reopen=()=>{db.close();db=openStore(path.join(dir,'data'),dir);return db;};
  return {get db(){return db;},project,add,runNext,reopen};
}
// A recorded Claude limit (on the default model) that holds Claude's turns, as server.mjs's turnBlocked does.
const claudeLimit=(resetAt,explicitLog=[])=>(agent,model,{explicit})=>{
  explicitLog.push([agent,explicit]);
  return agent==='claude'&&!explicit?{text:'Not started: Claude Code is at a usage limit.',resetAt}:null;
};

test('a turn held before it starts parks the task as waiting_limit, keeping the finished stage',async t=>{
  const f=fixture(t),reset=Date.now()+hour;
  const task=f.add();
  const {status,calls,job}=await f.runNext(claudeLimit(reset));
  assert.equal(status,'waiting_limit');
  assert.deepEqual(calls,['codex'],'Plan ran; Build never started');
  const saved=f.db.task(job.id);
  assert.equal(saved.state,'waiting_limit');
  assert.deepEqual([saved.wait.agent,saved.wait.step,saved.wait.stage,saved.wait.resetAt],['claude',1,'Build',reset]);
  const last=f.db.messages(task.session).at(-1);
  assert.deepEqual([last.author,last.state,last.stage],['claude','held','Build']);
  // Resume continues at the held stage, not from the beginning.
  assert.equal(f.db.recoveryPoint(f.project.id,job.id).step,1);
});

test('a waiting task survives a Relay restart (it is not marked interrupted)',async t=>{
  const f=fixture(t);
  f.add();
  const {job}=await f.runNext(claudeLimit(Date.now()+hour));
  const db=f.reopen();
  assert.equal(db.task(job.id).state,'waiting_limit');
  assert.equal(db.limitWaits().length,1);
});

test('Resume checks the limit like any turn (no explicit-retry bypass); Retry still bypasses it',async t=>{
  const f=fixture(t);
  f.add();
  const first=await f.runNext(claudeLimit(Date.now()+hour));
  const log=[];
  f.db.enqueueRecovery(f.project.id,first.job.id,'limit');
  const again=await f.runNext(claudeLimit(Date.now()+hour,log));
  assert.equal(again.status,'waiting_limit','still held: the limit is still recorded');
  assert.deepEqual(log,[['claude',false]],'Resume asked as a normal turn');
  assert.deepEqual(again.calls,[]);
  // Retry is the explicit "run it anyway".
  f.db.enqueueRecovery(f.project.id,again.job.id,'retry');
  const retried=await f.runNext(claudeLimit(Date.now()+hour));
  assert.equal(retried.status,'done');
  assert.deepEqual(retried.calls,['claude'],'only the held stage ran');
});

test('Resume is refused for a task that is not waiting for a limit',async t=>{
  const f=fixture(t);
  f.add();
  const {job}=await f.runNext(()=>null);
  assert.equal(f.db.task(job.id).state,'done');
  assert.throws(()=>f.db.enqueueRecovery(f.project.id,job.id,'limit'),/no longer waiting|Only failed/);
});

test('a turn that hits the limit while running stays an error for Retry, never waiting_limit',async t=>{
  const f=fixture(t);
  const task=f.add({mode:'codex'});
  const job=f.db.claimNext();
  const limited=async()=>{throw Object.assign(Error('usage limit reached'),{providerLimit:{detectedAt:Date.now(),resetAt:Date.now()+hour,reason:'limit'}});};
  const status=await runTask(f.db,{...job,ctrl:new AbortController(),turnBlocked:()=>null},{codex:limited,claude:limited});
  f.db.finishTask(job.id,status);
  assert.equal(status,'error');
  assert.equal(f.db.task(job.id).wait,null);
  assert.equal(f.db.limitWaits().length,0);
  assert.ok(task);
});

test('waitStatus: a known reset counts once it passes; an unknown one never does by time alone',()=>{
  const now=Date.now(),wait={agent:'claude',model:null,since:now-hour};
  assert.deepEqual(waitStatus(wait,{claude:{resetAt:now+hour,model:null}},now),{ready:false,resetAt:now+hour});
  assert.deepEqual(waitStatus(wait,{claude:{resetAt:now-1,model:null}},now),{ready:true,resetAt:now-1,key:'reset:'+(now-1)});
  // No reset time: not reached, even 6 hours later (after the recorded limit stops holding turns).
  assert.equal(waitStatus(wait,{claude:{resetAt:null,detectedAt:now-6*hour,model:null}},now).ready,false);
  // Cleared by a successful run, or the limit now concerns another model: available again.
  assert.equal(waitStatus(wait,{},now).ready,true);
  assert.equal(waitStatus(wait,{claude:{resetAt:now+hour,model:'opus'}},now).ready,true);
});

test('automatic restart: off by default, then once per reset, never while new starts are paused',async t=>{
  const f=fixture(t),reset=Date.now()+hour;
  f.add();
  const {job}=await f.runNext(claudeLimit(reset));
  f.db.setProviderLimit('claude',{detectedAt:Date.now(),resetAt:reset,model:null});
  const later=reset+1000;
  assert.equal(resumeAfterResets(f.db,{now:later}),0,'setting off (the default): nothing starts');
  assert.equal(resumeAfterResets(f.db,{auto:true,now:Date.now()}),0,'before the reset: nothing starts');
  assert.equal(resumeAfterResets(f.db,{auto:true,held:true,now:later}),0,'Pause new starts: nothing starts');
  assert.equal(f.db.waiting(f.project.id).length,0);
  assert.equal(resumeAfterResets(f.db,{auto:true,now:later}),1,'after the reset: queued once');
  assert.equal(resumeAfterResets(f.db,{auto:true,now:later+30000}),0,'the next tick does not queue it again');
  const queued=f.db.waiting(f.project.id);
  assert.equal(queued.length,1);
  assert.equal(queued[0].kind,'limit');
  assert.equal(f.db.task(job.id).wait.attempted,'reset:'+reset);
});

test('automatic restart never resumes an unknown reset, even after the 5-hour expiry',async t=>{
  const f=fixture(t);
  f.add();
  await f.runNext(claudeLimit(null));
  f.db.setProviderLimit('claude',{detectedAt:Date.now()-6*hour,resetAt:null,model:null});
  assert.equal(resumeAfterResets(f.db,{auto:true,now:Date.now()}),0);
  assert.equal(f.db.limitWaits().length,1,'still waiting for you');
});

test('a resumed task that is held again waits for a new reset; the old one does not start it twice',async t=>{
  const f=fixture(t),first=Date.now()+hour;
  f.add();
  await f.runNext(claudeLimit(first));
  f.db.setProviderLimit('claude',{detectedAt:Date.now(),resetAt:first,model:null});
  assert.equal(resumeAfterResets(f.db,{auto:true,now:first+1}),1);
  // The estimate was wrong: another project hit the limit again with a later reset, so the resume is held.
  const second=first+2*hour;
  f.db.setProviderLimit('claude',{detectedAt:Date.now(),resetAt:second,model:null});
  const again=await f.runNext(claudeLimit(second));
  assert.equal(again.status,'waiting_limit');
  assert.equal(resumeAfterResets(f.db,{auto:true,now:first+60000}),0,'the old reset is spent; the new one has not arrived');
  assert.equal(resumeAfterResets(f.db,{auto:true,now:second+1}),1,'the new reset resumes it once');
});

test('Stop waiting, a newer task, or a manual Resume each prevent an automatic start',async t=>{
  const f=fixture(t),reset=Date.now()+hour;
  const limit={detectedAt:Date.now(),resetAt:reset,model:null};
  // Stopped while waiting.
  const a=f.add();
  const ra=await f.runNext(claudeLimit(reset));
  assert.ok(f.db.stopWaiting(f.project.id,ra.job.id));
  assert.equal(f.db.task(ra.job.id).state,'stopped');
  f.db.setProviderLimit('claude',limit);
  assert.equal(resumeAfterResets(f.db,{auto:true,now:reset+1}),0);
  // A new message in the same session replaced it.
  const b=f.add();
  const rb=await f.runNext(claudeLimit(reset));
  assert.equal(rb.status,'waiting_limit');
  f.add({sessionId:b.session});
  assert.equal(resumeAfterResets(f.db,{auto:true,now:reset+1}),0,'a newer task in the session wins');
  assert.equal(f.db.waiting(f.project.id).length,1,'only the new message is queued');
  f.db.cancelQueued(f.project.id,f.db.waiting(f.project.id)[0].id);
  // Manual Resume and the timer at the same reset: one start.
  const other=f.add();
  const rc=await f.runNext(claudeLimit(reset));
  assert.equal(rc.job.session,other.session);
  f.db.enqueueRecovery(f.project.id,rc.job.id,'limit');
  assert.equal(resumeAfterResets(f.db,{auto:true,now:reset+1}),0);
  assert.equal(f.db.autoResume(f.project.id,rc.job.id,'reset:x'),null,'the timer finds the recovery already started');
  assert.throws(()=>f.db.enqueueRecovery(f.project.id,rc.job.id,'limit'),/already started/,'a second Resume click is refused');
  assert.equal(f.db.waiting(f.project.id).filter(w=>w.kind==='limit').length,1);
});

test('the resumed stage is told it was held by a usage limit, not paused by the user',async t=>{
  const f=fixture(t);
  f.add();
  const {job}=await f.runNext(claudeLimit(Date.now()+hour));
  f.db.enqueueRecovery(f.project.id,job.id,'limit');
  const next=f.db.claimNext();
  const prompts=[];
  const reply=async x=>{prompts.push(x.prompt);return 'Built it.';};
  assert.equal(await runTask(f.db,{...next,ctrl:new AbortController(),turnBlocked:()=>null},{codex:reply,claude:reply}),'done');
  assert.equal(prompts.length,1);
  assert.match(prompts[0],/held this stage \(Build\) before it started, because Claude Code had reached a usage limit/);
  assert.doesNotMatch(prompts[0],/The user paused this task/);
});

test('a waiting task frees its slot: with one task at a time, the next task starts',async t=>{
  const {createQueue}=await import('../src/workflows/queue.mjs');
  const f=fixture(t);
  const folder=path.join(path.dirname(f.project.folder),'B');mkdirSync(folder);
  const other=f.db.createProject('B',folder);
  f.add();
  const second=f.db.enqueue({text:'other',requestKey:'other',projectId:other.id,mode:'codex',access:'read',settings:f.db.settings()});
  const reply=async x=>x.agent==='codex'?brief('plan'):'Built it.';
  const ran=[];
  const q=createQueue(f.db,job=>{ran.push(job.id);return runTask(f.db,{...job,turnBlocked:claudeLimit(Date.now()+hour)},{codex:reply,claude:reply});},null,{limit:()=>1});
  await q.drain();
  assert.equal(ran.length,2,'both ran, one after the other');
  assert.equal(f.db.task(ran[0]).state,'waiting_limit');
  assert.equal(f.db.task(second.task).state,'done');
  assert.equal(q.running.length,0);
});

// Parser: Claude can report the reset in a rate_limit_event and then end with an error result that
// names the limit but carries no reset time. The later event must not erase the known reset.
test('a later limit event without a reset keeps the reset an earlier event reported',async()=>{
  const {createParser}=await import('../src/agents/agents.mjs');
  const reset=Math.floor(Date.now()/1000)+3600;
  const p=createParser('claude');
  p.feed({type:'rate_limit_event',rate_limit_info:{status:'rejected',resetsAt:reset,rateLimitType:'five_hour'}});
  assert.equal(p.state.limit?.resetAt,reset*1000);
  p.feed({type:'result',subtype:'success',is_error:true,result:'Claude AI usage limit reached'});
  assert.equal(p.state.limit.resetAt,reset*1000,'reset time kept');
  assert.match(p.state.limit.reason,/usage limit reached/,'newer message kept');
  // A later event with its own reset time still replaces it.
  p.feed({type:'rate_limit_event',rate_limit_info:{status:'rejected',resetsAt:reset+600}});
  assert.equal(p.state.limit.resetAt,(reset+600)*1000);
});

test('a held turn is not a failure: its own message state, and not counted as an attempt',async t=>{
  const f=fixture(t);
  const task=f.add();
  const first=await f.runNext(claudeLimit(Date.now()+hour));
  f.db.enqueueRecovery(f.project.id,first.job.id,'limit');
  const resumed=await f.runNext(()=>null);
  assert.equal(resumed.status,'done');
  const build=f.db.messages(task.session).filter(m=>m.stage==='Build');
  assert.deepEqual(build.map(m=>[m.state,m.attempt]),[['held',1],['done',1]],'the resumed Build is its first attempt');
});

test('a transient 429 or retry failure is not a usage limit; real limit notices still are',()=>{
  for(const message of ['exceeded retry limit, last status: 429 Too Many Requests','429 Too Many Requests','stream error: exceeded retry limit'])
    assert.equal(providerLimit({type:'error',message}),null,message);
  for(const message of ['Claude AI usage limit reached',"You've hit your limit · resets 3pm (UTC)","You've hit your usage limit. Try again in 2 hours",'Rate limit exceeded','quota exceeded'])
    assert.ok(providerLimit({type:'error',message}),message);
  assert.ok(providerLimit({type:'error',error:{code:'usage_limit_reached',message:'x'}}));
});


test('manual wake leaves every other waiting session parked even with automatic resumes enabled',async t=>{
  const f=fixture(t),detectedAt=Date.now(),reset=detectedAt+hour;
  const first=f.add();await f.runNext(claudeLimit(reset));
  const second=f.add({projectId:f.db.defaultProject.id});await f.runNext(claudeLimit(reset));
  f.db.setProviderLimit('claude',{detectedAt,resetAt:reset,model:null});
  f.db.wakeAgent(f.project.id,'claude',detectedAt);
  assert.equal(f.db.waiting(f.project.id).length,0);
  assert.equal(waitStatus(f.db.task(first.task).wait,f.db.providerLimits()).confirmed,false);
  assert.equal(resumeAfterResets(f.db,{auto:true,now:reset+1}),0);
  f.db.setProviderLimit('claude',null); // A later successful run must not start the other sessions either.
  assert.equal(resumeAfterResets(f.db,{auto:true,now:reset+1}),0);
  assert.equal(f.reopen().task(second.task).wait.manualHold,true);
});

test('wake and retry queues only the selected task and rejects stale or foreign requests atomically',async t=>{
  const f=fixture(t),detectedAt=Date.now(),reset=detectedAt+hour;
  const first=f.add();await f.runNext(claudeLimit(reset));
  const second=f.add({projectId:f.db.defaultProject.id});await f.runNext(claudeLimit(reset));
  const lim={detectedAt,resetAt:reset,model:'example'};f.db.setProviderLimit('claude',lim);
  assert.throws(()=>f.db.wakeAgent(f.project.id,'claude',detectedAt-1,first.task),/changed/);
  assert.throws(()=>f.db.wakeAgent('other-project','claude',detectedAt,first.task),/not found/);
  assert.deepEqual(f.db.providerLimits().claude,lim);
  const result=f.db.wakeAgent(f.project.id,'claude',detectedAt,first.task);
  assert.equal(f.db.task(result.task).parent,first.task);
  assert.equal(result.step,1,'keeps the completed plan');
  assert.equal(f.db.waiting(f.project.id).length,1);
  assert.equal(f.db.task(second.task).wait.manualHold,true);
  assert.throws(()=>f.db.wakeAgent(f.project.id,'claude',detectedAt,first.task));
  assert.equal(f.db.waiting(f.project.id).length,1,'double click cannot duplicate work');
});


test('a fresh provider rejection after a manual wake restores the hold; a successful retry confirms it',async t=>{
  const f=fixture(t),detectedAt=Date.now(),lim={detectedAt,resetAt:detectedAt+hour,model:null};
  f.db.setProviderLimit('claude',lim);f.db.wakeAgent(f.project.id,'claude',detectedAt);
  f.add({mode:'claude'});const job=f.db.claimNext();
  const status=await runTask(f.db,{...job,ctrl:new AbortController()},{claude:async()=>{throw Object.assign(new Error('Usage limit reached'),{providerLimit:{detectedAt:Date.now()+1,resetAt:Date.now()+hour}});}});
  f.db.finishTask(job.id,status);
  assert.equal(status,'error');assert.equal(f.db.providerLimits().claude.manualWakeAt,undefined);
  f.db.wakeAgent(f.project.id,'claude',f.db.providerLimits().claude.detectedAt,job.id);
  await f.runNext(()=>null);assert.equal(f.db.providerLimits().claude,undefined);
});
