import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {stageAccess} from '../public/routes.js';
import {collaborationMarker} from '../src/workflows/collaboration.mjs';
import {randomUUID} from 'node:crypto';

function fixture(t, options={}) {
  const folder=mkdtempSync(path.join(tmpdir(),'relay-collaboration-'));
  let db=openStore(folder,folder), active;
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
  const added=db.enqueue({text:'Make a playable level',requestKey:'goal',projectId:db.defaultProject.id,mode:'collaborate',access:'full',settings:db.settings(),...options});
  return {folder,...added,get db(){return db;},get job(){return active;},
    restart(){db.close();db=openStore(folder,folder);},
    run(answer){return createQueue(db,job=>{
      active=job;
      const adapter=async call=>{
        const message=db.messages(job.session).findLast(m=>m.author===call.agent&&m.state==='running');
        return answer({...call,phase:message.step,job,message});
      };
      return runTask(db,job,{claude:adapter,codex:adapter});
    }).drain();}
  };
}
const normal=call=>call.phase===0?'Codex handles scenery; Claude handles controls.':call.phase===1?'Use the same project and separate files.\n[[relay:parallel]]':call.phase===2?'Implemented and checked my task.':'Inspected the actual result.\n## Verdict\nPass';
const blocker=(issue='The jump control does not work',extra={})=>'```relay-review\n'+JSON.stringify({findings:[{kind:'defect',issue,evidence:'controls.js: the jump handler is not connected',impact:'The requested level cannot be played',fix:'Connect the jump handler',check:'Press jump and verify the player jumps',...extra}]})+'\n```\n## Verdict\nChanges needed';

test('completion accepts terminal inline markers but ignores examples, quotes and nonterminal markers',()=>{
  for(const text of ['All handled. [[relay:done]]','All handled.\r\n [[relay:done]]  \n','[[relay:done]]'])assert(collaborationMarker(text,'done'),text);
  for(const text of ['Not done yet.','[[relay:done]]\nStill working','`[[relay:done]]`','> [[relay:done]]','    [[relay:done]]',
    '```text\n[[relay:done]]\n```','```text\n[[relay:done]]','~~~~\n[[relay:done]]','[[relay:parallel]]'])assert(!collaborationMarker(text,'done'),text);
});

for(const phase of [0,1])test('explicit completion at phase '+phase+' skips all remaining calls',async t=>{
  const f=fixture(t,{text:'The flashing has stopped.'}),calls=[];
  await f.run(call=>{calls.push(call.phase);return call.phase===phase?'No work remains. [[relay:done]]':normal(call);});
  assert.deepEqual(calls,phase===0?[0]:[0,1]);assert.equal(f.db.task(f.task).state,'done');
});

for(const phase of [0,1])test('queued direction wins over early completion at phase '+phase,async t=>{
  const f=fixture(t),calls=[];let sent=false;
  await f.run(call=>{
    calls.push(call.phase);
    if(call.phase===phase&&!sent){sent=true;f.db.addDirection(f.db.defaultProject.id,f.session,f.task,'Also answer this new question',[],'late');return 'Handled. [[relay:done]]';}
    if(sent){assert.match(call.prompt,/Also answer this new question/);return 'New question answered. [[relay:done]]';}
    return normal(call);
  });
  assert.deepEqual(calls,phase===0?[0,0]:[0,1,0]);assert.equal(f.db.pendingDirections(f.task),0);
});

test('a completion marker cannot override a question or skip verification during build',async t=>{
  const f=fixture(t),calls=[];
  await f.run(call=>{calls.push(call.phase);return call.phase===2?'My part is done. [[relay:done]]':normal(call);});
  assert.deepEqual(calls,[0,1,2,2,3,3]);
  const q=fixture(t);
  await q.run(()=> 'Which map? [[relay:done]]\n```relay-questions\n{"questions":[{"id":"map","text":"Which map?","type":"text"}]}\n```');
  assert.equal(q.db.task(q.task).state,'asking');
});

test('opt-in Claude collaboration resumes with delta context, changed files and independent usage',async t=>{
  const f=fixture(t),native=randomUUID(),calls=[];
  f.db.saveSettings({...f.db.settings(),claudeThreadResume:true,compactContextTrial:true});
  await f.run(call=>{
    if(call.agent==='claude'){
      calls.push(call);assert(call.thread);assert.equal(call.thread.id,calls.length===1?null:native);
      call.onThread(native);call.onUsage({input:100,read:20,write:0,output:5,partial:calls.length>1});
      if(calls.length>1){assert.match(call.prompt,/Messages added since your last turn/);assert.doesNotMatch(call.prompt,/Codex handles scenery/);}
      if(call.phase===3){assert.match(call.prompt,/partner.txt/);assert.match(call.prompt,/Implemented and checked my task/);}
    }else if(call.phase===2)writeFileSync(path.join(f.folder,'partner.txt'),'changed by Codex');
    return call.phase===1?'Claude builds first; Codex adds the partner file next.':normal(call);
  });
  assert.equal(f.db.task(f.task).state,'done',JSON.stringify(f.db.messages(f.session).filter(m=>m.state==='error').map(m=>m.detail)));assert.equal(calls.length,3);
  assert.equal(f.db.agentThread(f.session,'claude').turns,3);
  const usage=f.db.usageDiagnostics(f.db.defaultProject.id).calls.filter(c=>c.agent==='claude');
  assert.deepEqual(usage.map(c=>c.resumed),[true,true,false]);assert(usage.every(c=>c.usage.input===100));
  f.db.enqueue({text:'Unrelated task',requestKey:randomUUID(),sessionId:f.session,projectId:f.db.defaultProject.id,mode:'collaborate',access:'full',settings:f.db.settings()});
  await f.run(call=>{if(call.agent==='claude'){assert.equal(call.thread.id,null);call.onThread(randomUUID());return 'No work remains. [[relay:done]]';}return normal(call);});
});

test('Claude failed turns retain their session without automatic replay; Retry resumes it',async t=>{
  const f=fixture(t),native=randomUUID();f.db.saveSettings({...f.db.settings(),claudeThreadResume:true});
  await f.run(call=>{if(call.agent==='claude'){call.onThread(native);throw Error('Connection lost after editing');}return normal(call);});
  assert.equal(f.db.task(f.task).state,'error');assert.equal(f.db.agentThread(f.session,'claude').thread,native);
  f.restart();f.db.enqueueRecovery(f.db.defaultProject.id,f.task,'retry');
  await f.run(call=>{assert.equal(call.agent,'claude');assert.equal(call.thread.id,native);call.onThread(native);return 'Existing work checked; nothing remains. [[relay:done]]';});
});

for(const access of ['project','read'])test('Claude reuse never expands '+access+' permissions',async t=>{
  const f=fixture(t,{access});f.db.saveSettings({...f.db.settings(),claudeThreadResume:true});
  await f.run(call=>{assert.equal(call.thread,undefined);assert.equal(call.access,access);return call.phase===1?'Handled. [[relay:done]]':normal(call);});
  assert.equal(f.db.agentThread(f.session,'claude'),undefined);
});

test('small requests complete in one turn without a plan or review ceremony',async t=>{
  const f=fixture(t,{text:'Send a screenshot'}),calls=[];
  await f.run(call=>{calls.push(call);return '![Current level](screenshots/level.png)\n[[relay:done]]';});
  assert.equal(calls.length,1);
  assert.equal(f.db.task(f.task).state,'done');
});

test('both agents retain selected access; full-access visual reviews keep editor tools',()=>{
  for(const access of ['full','project','read'])for(let i=0;i<4;i++)assert.equal(stageAccess('collaborate',i,access),access);
});

test('large tasks share one folder, build concurrently, and cross-review actual files',async t=>{
  const f=fixture(t),calls=[],working=new Set();let release;
  const bothStarted=new Promise(resolve=>{release=resolve;});
  await f.run(async call=>{
    calls.push(call);
    assert.equal(call.folder,realpathSync.native(f.folder));assert.equal(call.access,'full');
    if(call.phase===2){
      working.add(call.agent);if(working.size===2)release();await bothStarted;
      writeFileSync(path.join(call.folder,call.agent+'.txt'),call.agent);
      call.onEvidence({files:[call.agent+'.txt'],checks:[]});
    }
    if(call.phase===3){
      assert.equal(readFileSync(path.join(call.folder,(call.agent==='claude'?'codex':'claude')+'.txt'),'utf8'),call.agent==='claude'?'codex':'claude');
      assert.match(call.prompt,/inspect actual screenshots|actual screenshots/i);
      assert.match(call.prompt,/exercise gameplay/);
      assert.match(call.prompt,/Files changed:.*\.txt/);
      assert.doesNotMatch(call.prompt,/Only change these files|Do not run builds|relay-assignments/);
    }
    return normal(call);
  });
  assert.equal(f.db.task(f.task).state,'done',JSON.stringify(f.db.messages(f.session).map(m=>m.detail)));
  assert.deepEqual(calls.map(c=>c.phase),[0,1,2,2,3,3]);
  assert.equal(f.db.task(f.task).state,'done');
  assert.equal(existsSync(path.join(f.folder,'.git')),false);
});

test('dependent work takes turns without copies or assignment-path enforcement',async t=>{
  const f=fixture(t),builders=[];
  await f.run(call=>{
    if(call.phase===1)return 'Claude sets up the scene, then Codex lights the same scene.';
    if(call.phase===2){
      builders.push(call.agent);
      if(call.agent==='claude')writeFileSync(path.join(f.folder,'shared.scene'),'geometry');
      else {assert.equal(readFileSync(path.join(f.folder,'shared.scene'),'utf8'),'geometry');writeFileSync(path.join(f.folder,'shared.scene'),'geometry + light');}
    }
    return normal(call);
  });
  assert.deepEqual(builders,['claude','codex']);
  assert.equal(readFileSync(path.join(f.folder,'shared.scene'),'utf8'),'geometry + light');
  assert.equal(f.db.task(f.task).state,'done');
});

test('new direction interrupts both writers, waits for them to exit, and preserves partial work',async t=>{
  const f=fixture(t),first=new Set(),exited=new Set(),restarted=[];let sent=false;
  await f.run(async call=>{
    if(call.phase!==2)return normal(call);
    if(!first.has(call.agent)){
      first.add(call.agent);
      writeFileSync(path.join(f.folder,call.agent+'.partial'),'keep me');
      call.onUpdate('Started real work','Working');
      const stopped=new Promise((resolve,reject)=>call.signal.addEventListener('abort',()=>{
        exited.add(call.agent);reject(new Error('aborted'));
      },{once:true}));
      if(first.size===2&&!sent){
        sent=true;
        f.db.addDirection(f.db.defaultProject.id,f.session,f.task,'Make the sky red',[],'red');
        assert.equal(call.job.steer(),true);
      }
      return stopped;
    }
    restarted.push(call.agent);
    assert.equal(exited.size,2);
    assert.equal(readFileSync(path.join(f.folder,call.agent+'.partial'),'utf8'),'keep me');
    assert.match(call.prompt,/Make the sky red/);
    return normal(call);
  });
  assert.deepEqual(new Set(restarted),new Set(['claude','codex']));
  assert.equal(f.db.task(f.task).state,'done');
  assert.equal(f.db.messages(f.session).filter(m=>m.state==='interrupted').length,2);
  assert.equal(f.db.pendingDirections(f.task),0);
});

test('identical review findings pause repairs and Retry consumes the remaining root budget',async t=>{
  const f=fixture(t);let rounds=0;
  await f.run(call=>{
    if(call.phase===3&&call.agent==='codex'&&rounds++<4)return blocker();
    return normal(call);
  });
  assert.equal(rounds,2);
  assert.equal(f.db.task(f.task).state,'blocked');
  assert.match(f.db.task(f.task).note,/repeated/);
  assert.equal(f.db.collaborationWork(f.task).round,1);
  f.restart();
  const resumed=f.db.enqueueRecovery(f.db.defaultProject.id,f.task,'retry'),calls=[];
  await f.run(call=>{calls.push([call.phase,call.agent]);return normal(call);});
  assert.deepEqual(calls,[[2,'claude'],[3,'codex']]);
  assert.equal(f.db.task(resumed.task).state,'done');
  assert.equal(f.db.collaborationWork(f.task).round,2);
});

test('different findings stop at the configured repair budget and retain passing work',async t=>{
  const f=fixture(t,{settings:{rates:{},collaborationRepairs:2}}),builds=[];let reviews=0;
  await f.run(call=>{if(call.phase===2)builds.push(call.agent);if(call.phase===3&&call.agent==='codex')return blocker('Finding '+(++reviews));return normal(call);});
  assert.equal(reviews,3);assert.deepEqual(builds,['claude','codex','claude','claude']);
  assert.equal(f.db.task(f.task).state,'blocked');assert.match(f.db.task(f.task).note,/limit reached/);
});

test('exhausted repair budget survives restart, Retry and Continue without agent calls',async t=>{
  const f=fixture(t,{settings:{rates:{},collaborationRepairs:1}});let reviews=0;
  await f.run(call=>call.phase===3&&call.agent==='codex'?blocker('Finding '+(++reviews)):normal(call));
  assert.equal(f.db.collaborationWork(f.task).round,1);
  f.restart();
  let current=f.task;
  for(const kind of ['retry','retry']){
    const next=f.db.enqueueRecovery(f.db.defaultProject.id,current,kind);let calls=0;
    await f.run(()=>{calls++;return normal({phase:3});});
    assert.equal(calls,0);assert.equal(f.db.task(next.task).state,'blocked');
    assert.match(f.db.task(next.task).note,/1\/1/);current=next.task;
  }
  assert.throws(()=>f.db.enqueueRecovery(f.db.defaultProject.id,current,'continue'),/no later step/i);
  f.db.saveSettings({...f.db.settings(),collaborationRepairs:2});
  const next=f.db.enqueueRecovery(f.db.defaultProject.id,current,'retry'),calls=[];
  await f.run(call=>{calls.push([call.phase,call.agent]);return normal(call);});
  assert.equal(f.db.task(next.task).state,'done');assert.equal(f.db.collaborationWork(f.task).round,2);
  assert.deepEqual(calls,[[2,'claude'],[3,'codex']]);
});

test('repair handoff batches blockers, keeps optional work out, and rechecks only the affected reviewer',async t=>{
  const f=fixture(t),calls=[];let checked=false;
  await f.run(call=>{
    calls.push([call.phase,call.agent]);
    if(call.phase===3&&call.agent==='codex'&&!checked){checked=true;return blocker();}
    if(call.phase===2&&checked){
      assert.match(call.prompt,/Fix only your assigned blocking findings/);
      assert.match(call.prompt,/controls.js: the jump handler/);
      assert.match(call.prompt,/original review message IDs/);
    }
    if(call.phase===3&&checked&&calls.length>6){assert.equal(call.agent,'codex');assert.match(call.prompt,/focused recheck/);assert.match(call.prompt,/regressions directly introduced/);}
    return normal(call);
  });
  assert.deepEqual(calls.slice(6),[[2,'claude'],[3,'codex']]);
});

test('optional suggestions never schedule a repair even with a Changes needed verdict',async t=>{
  const f=fixture(t),calls=[];
  await f.run(call=>{calls.push(call.phase);return call.phase===3?'```relay-review\n{"findings":[{"kind":"suggestion","issue":"Rename a helper for readability"}]}\n```\n## Verdict\nChanges needed':normal(call);});
  assert.equal(calls.length,6);assert.equal(f.db.task(f.task).state,'done');
  assert.match(f.db.task(f.task).note,/verification gaps/);
});

for(const output of ['A nicer colour would help.\n## Verdict\nChanges needed',
  '```relay-review\n{"findings":[{"kind":"defect","issue":"Something is wrong"}]}\n```\n## Verdict\nChanges needed',
  blocker().replace('Changes needed','Pass')])test('unclassified or inconsistent blocking review pauses without formatting retries: '+output.slice(0,30),async t=>{
  const f=fixture(t);let calls=0;
  await f.run(call=>{calls++;return call.phase===3?output:normal(call);});
  assert.equal(calls,6);assert.equal(f.db.task(f.task).state,'blocked');assert.match(f.db.task(f.task).note,/actionable blocking findings/);
  assert.equal(f.db.collaborationWork(f.task).round,0);
});

test('answers during repair preserve its round and finished partner',async t=>{
  const f=fixture(t);let review=false;
  await f.run(call=>{
    if(call.phase===3&&call.agent==='codex'){review=true;return blocker();}
    if(call.phase===2&&review)return '```relay-questions\n{"questions":[{"id":"key","text":"Which jump key?","type":"text"}]}\n```';
    return normal(call);
  });
  assert.equal(f.db.task(f.task).state,'asking');assert.equal(f.db.collaborationWork(f.task).round,1);
  f.restart();const q=f.db.questionsFor(f.session).find(q=>q.open);
  const next=f.db.answerQuestions(f.db.defaultProject.id,q.request,{answers:{key:{text:'Space'}}}),calls=[];
  await f.run(call=>{calls.push([call.phase,call.agent]);assert.match(call.prompt,/Space/);return normal(call);});
  assert.equal(f.db.task(next.task).state,'done');assert.equal(f.db.collaborationWork(f.task).round,1);
  assert.deepEqual(calls,[[2,'claude'],[3,'codex']]);
});

test('both owners receive consolidated findings and both affected reviewers recheck',async t=>{
  const f=fixture(t),seen=new Set(),calls=[];
  await f.run(call=>{
    calls.push([call.phase,call.agent]);
    if(call.phase===3&&!seen.has(call.agent)){
      seen.add(call.agent);
      const first=JSON.parse(blocker(call.agent+' issue').split('\n')[1]).findings[0];
      return '```relay-review\n'+JSON.stringify({findings:[first,{...first,issue:call.agent+' second issue'}]})+'\n```\n## Verdict\nChanges needed';
    }
    if(call.phase===2&&seen.size===2){
      const batch=f.db.collaborationWork(f.task).repairBatch;
      assert.equal(batch.length,4);assert.equal(batch.filter(f=>f.owner===call.agent).length,2);
    }
    return normal(call);
  });
  assert.equal(f.db.task(f.task).state,'done');assert.equal(f.db.collaborationWork(f.task).round,1);
  assert.deepEqual(calls.slice(6),[[2,'codex'],[2,'claude'],[3,'claude'],[3,'codex']]);
});

test('zero repair allowance blocks before any repair and interrupted rounds are not charged twice',async t=>{
  const zero=fixture(t,{settings:{rates:{},collaborationRepairs:0}});let calls=0;
  await zero.run(call=>{calls++;return call.phase===3&&call.agent==='codex'?blocker():normal(call);});
  assert.equal(calls,6);assert.equal(zero.db.task(zero.task).state,'blocked');assert.equal(zero.db.collaborationWork(zero.task).round,0);
  const f=fixture(t);let reviewed=false;
  await f.run(call=>{
    if(call.phase===3&&call.agent==='codex'){reviewed=true;return blocker();}
    if(call.phase===2&&reviewed)throw Error('Provider disconnected during repair');
    return normal(call);
  });
  assert.equal(f.db.task(f.task).state,'error');assert.equal(f.db.collaborationWork(f.task).round,1);
  f.restart();const next=f.db.enqueueRecovery(f.db.defaultProject.id,f.task,'retry'),after=[];
  await f.run(call=>{after.push([call.phase,call.agent]);return normal(call);});
  assert.equal(f.db.task(next.task).state,'done');assert.equal(f.db.collaborationWork(f.task).round,1);
  assert.deepEqual(after,[[2,'claude'],[3,'codex']]);
});

test('ordinary queued additions do not interrupt either builder and reach the next turn',async t=>{
  const f=fixture(t),builds=[];let sent=false,saw=false;
  await f.run(call=>{if(call.phase===2){builds.push(call.agent);if(!sent){sent=true;f.db.addDirection(f.db.defaultProject.id,f.session,f.task,'Also document the controls',[],'queued');}assert.equal(call.signal.aborted,false);}
    if(call.phase===3)saw=call.prompt.includes('Also document the controls');return normal(call);});
  assert.deepEqual(builds,['claude','codex']);assert.ok(saw);assert.equal(f.db.task(f.task).state,'done');
  assert.equal(f.db.messages(f.session).filter(m=>m.state==='interrupted').length,0);
});

test('restart and retry preserve the completed partner and resume unfinished work',async t=>{
  const f=fixture(t);
  await f.run(call=>{if(call.phase===2&&call.agent==='codex')throw new Error('temporary provider outage');return normal(call);});
  assert.equal(f.db.task(f.task).state,'error');
  f.restart();
  const recovery=f.db.enqueueRecovery(f.db.defaultProject.id,f.task,'retry');
  const calls=[];
  await f.run(call=>{calls.push([call.phase,call.agent]);return normal(call);});
  assert.deepEqual(calls,[[2,'codex'],[3,'claude'],[3,'codex']]);
  assert.equal(f.db.task(recovery.task).state,'done');
});

test('essential questions work without enabling a separate setting; partner finishes useful work',async t=>{
  const f=fixture(t),calls=[];
  await f.run(call=>{
    calls.push([call.phase,call.agent]);
    if(call.phase===2&&call.agent==='claude')return 'I need the target map.\n```relay-questions\n{"questions":[{"id":"map","text":"Which map?","type":"text"}]}\n```';
    return normal(call);
  });
  assert.equal(f.db.task(f.task).state,'asking');
  assert.ok(calls.some(([p,a])=>p===2&&a==='codex'));
  const question=f.db.questionsFor(f.session).find(q=>q.open);
  assert.ok(question);
  const resumed=f.db.answerQuestions(f.db.defaultProject.id,question.request,{answers:{map:{text:'Chapter01'}}});
  const after=[];
  await f.run(call=>{after.push([call.phase,call.agent]);if(call.phase===2)assert.match(call.prompt,/Chapter01/);return normal(call);});
  assert.deepEqual(after,[[2,'claude'],[3,'claude'],[3,'codex']]);
  assert.equal(f.db.task(resumed.task).state,'done');
});

test('plain-text or incomplete review output never becomes a fake verification pass or a format gate',async t=>{
  const f=fixture(t);
  await f.run(call=>call.phase===3?'Could not inspect the running game.':normal(call));
  assert.equal(f.db.task(f.task).state,'done');
  assert.match(f.db.task(f.task).note,/verification gaps/);
  assert.equal(f.db.messages(f.session).filter(m=>m.author!=='user').length,6);
});

test('stop aborts all concurrent turns without automatically restarting them',async t=>{
  const f=fixture(t);let started=0;
  await f.run(async call=>{
    if(call.phase!==2)return normal(call);
    const stopped=new Promise((resolve,reject)=>call.signal.addEventListener('abort',()=>reject(new Error('stopped')),{once:true}));
    if(++started===2)call.job.ctrl.abort();
    return stopped;
  });
  assert.equal(started,2);
  assert.equal(f.db.task(f.task).state,'stopped');
});

test('live activity is visible on the main task while both partners work',async t=>{
  const f=fixture(t);
  await f.run(call=>{
    call.onActivity({kind:'read',text:'Read level.scene',at:Date.now()});
    assert.match(call.job.phase,/Read level.scene/);
    assert.ok(call.job.activity.some(a=>a.text.includes('level.scene')));
    return call.phase===0?'Here is the screenshot.\n[[relay:done]]':normal(call);
  });
});

test('a typed answer resumes a question without a form or separate Resume click',async t=>{
  const f=fixture(t);
  await f.run(call=>call.phase===0?'Which map?\n```relay-questions\n{"questions":[{"id":"map","text":"Which map?","type":"text"}]}\n```':normal(call));
  const message=f.db.addDirection(f.db.defaultProject.id,f.session,f.task,'Use Chapter02',[],'answer-in-chat');
  const resumed=f.db.continueCollaboration(f.db.defaultProject.id,f.task,message);
  assert.ok(resumed);
  assert.equal(f.db.questionsFor(f.session).some(q=>q.open),false);
  await f.run(call=>{assert.match(call.prompt,/Use Chapter02/);return 'Done.\n[[relay:done]]';});
  assert.equal(f.db.task(resumed.task).state,'done');
});

test('new messages do not override an explicit user stop',async t=>{
  const f=fixture(t);
  await f.run(call=>{call.job.ctrl.abort();return normal(call);});
  const message=f.db.addDirection(f.db.defaultProject.id,f.session,f.task,'More context',[],'context');
  assert.equal(f.db.continueCollaboration(f.db.defaultProject.id,f.task,message),null);
  assert.equal(f.db.task(f.task).state,'stopped');
});

test('switching the initial agent is honored without changing access',async t=>{
  const f=fixture(t,{access:'read'});
  await f.run(()=>{throw new Error('Codex offline');});
  const next=f.db.enqueueRecovery(f.db.defaultProject.id,f.task,'switch','claude');
  await f.run(call=>{
    assert.equal(call.agent,'claude');assert.equal(call.access,'read');
    return 'Answered.\n[[relay:done]]';
  });
  assert.equal(f.db.task(next.task).state,'done');
});
