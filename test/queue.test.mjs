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
