import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { launchArgs } from '../src/agents/agents.mjs';

import { brief } from './fixtures.mjs';

function fixture(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-queue-'));
  let db=openStore(dir,dir);
  t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
  return {
    get db(){return db;},
    restart(){db.close();db=openStore(dir,dir);},
    add(text,options={}){
      return db.enqueue({text,requestKey:text,projectId:db.defaultProject.id,mode:'codex',access:'read',settings:db.settings(),...options});
    }
  };
}
test('one worker runs an entire Codex → Claude handoff before taking its queued follow-up',async t=>{
  const f=fixture(t),gate=Promise.withResolvers(),seen=[];
  const first=f.add('First request',{mode:'design',access:'full'});
  const adapter=async call=>{
    seen.push(call.agent);
    if(seen.length===1)await gate.promise;
    if(seen.length<=2)assert.ok(!call.prompt.includes('Follow-up request'));
    if(seen.length===2)assert.ok(call.prompt.includes('reply from codex'));
    if(seen.length===3)assert.ok(call.prompt.includes('reply from claude'));
    return 'reply from '+call.agent;
  };
  const queue=createQueue(f.db,job=>runTask(f.db,job,{codex:adapter,claude:adapter}));
  const draining=queue.drain();
  const next=f.add('Follow-up request',{sessionId:first.session});
  assert.deepEqual(next,f.add('Follow-up request',{sessionId:first.session}));
  await queue.drain();
  assert.deepEqual(seen,['codex']);
  assert.deepEqual(f.db.waiting(f.db.defaultProject.id).map(j=>j.id),[next.task]);
  gate.resolve();await draining;
  assert.deepEqual(seen,['codex','claude','codex']);
  const messages=f.db.messages(first.session);
  assert.ok(messages.every(m=>m.state==='done'),JSON.stringify(messages));
  assert.deepEqual(messages.map(m=>m.author),['user','codex','claude','user','codex']);
  assert.equal(queue.active,null);
});
test('restart resumes only waiting tasks, preserves settings, and cancellation is project-scoped',t=>{
  const f=fixture(t),first=f.add('Interrupted');
  f.db.claimNext();
  const config=f.db.settings();config.codexModel='chosen-model';
  const second=f.add('Waiting',{sessionId:first.session,settings:config,mode:'codex',access:'read'});
  const third=f.add('Remove me',{sessionId:first.session});
  f.restart();
  assert.deepEqual(f.db.waiting(f.db.defaultProject.id).map(j=>j.id),[second.task,third.task]);
  assert.equal(f.db.cancelQueued('other-project',third.task),false);
  assert.equal(f.db.cancelQueued(f.db.defaultProject.id,third.task),true);
  const next=f.db.claimNext();
  assert.equal(next.id,second.task);assert.equal(next.settings.codexModel,'chosen-model');
  assert.equal(next.access,'read');assert.equal(next.session,first.session);
  assert.equal(f.db.claimNext(),undefined);
});
test('a failed task releases the worker for the next task',async t=>{
  const f=fixture(t),first=f.add('Unavailable model'),second=f.add('Next project task');
  const sequence=[];
  const queue=createQueue(f.db,async job=>{
    sequence.push(job.id);
    if(job.id===first.task)throw Error('Model unavailable');
    return 'done';
  });
  await queue.drain();
  assert.deepEqual(sequence,[first.task,second.task]);
  assert.equal(f.db.messages(first.session).at(-1).detail,'Model unavailable');
  assert.equal(queue.active,null);
});

test('discussion responds to the critique before implementation, using submission-time model selections',async t=>{
  const f=fixture(t);
  f.add('Discuss the existing suggestions, then implement.',{mode:'discuss',access:'full',
    settings:{...f.db.settings(),codexModel:'chosen-codex',claudeModel:'sonnet'}});
  f.db.saveSettings({...f.db.settings(),codexModel:'new-default',claudeModel:'opus'});
  const calls=[];
  const adapter=async call=>{
    calls.push(call);
    return 'stage-result-'+calls.length;
  };
  const queue=createQueue(f.db,job=>runTask(f.db,job,{codex:adapter,claude:adapter}));
  await queue.drain();
  assert.deepEqual(calls.map(c=>c.agent),['codex','claude','codex','claude']);
  assert.deepEqual(calls.map(c=>c.access),['read','read','read','full']);
  assert.deepEqual(calls.map(c=>c.model),['chosen-codex','sonnet','chosen-codex','sonnet']);
  assert.match(calls[2].prompt,/stage-result-2/);
  assert.match(calls[3].prompt,/stage-result-3/);
  for(const call of calls){
    const args=launchArgs(call.agent,call.access,call.model);
    assert.equal(args[args.indexOf('--model')+1],call.model);
  }
  assert.ok(!launchArgs('claude','full','').includes('--model'));
  assert.deepEqual(f.db.messages(f.db.sessions()[0].id).slice(1).map(m=>m.stage),['Proposal','Critique','Revised plan','Implementation']);
});

for(const mode of ['codex','claude'])test(mode+' intervention waits for exit and delivers the correction on the original task',async t=>{
  const f=fixture(t),first=f.add('Original goal',{mode,access:'project'});
  const entered=Promise.withResolvers(),exit=Promise.withResolvers(),calls=[];
  const adapter=async call=>{
    calls.push(call);
    if(calls.length===1){
      call.onUpdate('Work so far','Writing');
      entered.resolve();
      await exit.promise;
      call.signal.throwIfAborted();
    }
    return 'Corrected';
  };
  const q=createQueue(f.db,job=>runTask(f.db,job,{[mode]:adapter}));
  const done=q.drain();
  await entered.promise;
  const job=q.active;
  assert.equal(job.steer(),false);
  const message=f.db.addDirection(job.projectId,first.session,first.task,'Use a blue background');
  assert.equal(calls[0].signal.aborted,false);
  assert.equal(job.steer(),true);
  assert.equal(calls[0].signal.aborted,true);
  assert.equal(job.ctrl.signal.aborted,false);
  assert.equal(job.steer(),false);
  assert.equal(calls.length,1);
  exit.resolve();await done;
  assert.equal(calls.length,2);
  assert.equal(calls[1].access,'project');
  assert.match(calls[1].prompt,/Use a blue background/);
  const rows=f.db.messages(first.session);
  assert.equal(rows.find(m=>m.state==='interrupted').text,'Work so far');
  assert.equal(rows.find(m=>m.id===message).receipt,rows.at(-1).id);
  assert.equal(f.db.task(first.task).state,'done');
  assert.equal(job.steer,undefined);
});

test('Stop during intervention prevents a replacement turn',async t=>{
  const f=fixture(t),first=f.add('Stop me');
  let calls=0;
  const job={...f.db.claimNext(),ctrl:new AbortController()};
  const result=await runTask(f.db,job,{codex:async()=>{
    calls++;
    f.db.addDirection(job.projectId,first.session,first.task,'Change course');
    job.steer();job.ctrl.abort();return 'partial';
  }});
  assert.equal(result,'stopped');assert.equal(calls,1);
});
