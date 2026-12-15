import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {stageAccess} from '../public/routes.js';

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

test('identical review findings pause repairs and explicit Retry continues affected work',async t=>{
  const f=fixture(t);let rounds=0;
  await f.run(call=>{
    if(call.phase===3&&call.agent==='codex'&&rounds++<4)return 'Lighting still needs adjustment.\n## Verdict\nChanges needed';
    return normal(call);
  });
  assert.equal(rounds,2);
  assert.equal(f.db.task(f.task).state,'blocked');
  assert.match(f.db.task(f.task).note,/repeated/);
  assert.equal(f.db.collaborationWork(f.task).round,1);
  f.restart();
  const resumed=f.db.enqueueRecovery(f.db.defaultProject.id,f.task,'retry'),calls=[];
  await f.run(call=>{calls.push([call.phase,call.agent]);return normal(call);});
  assert.deepEqual(calls,[[2,'claude'],[3,'claude'],[3,'codex']]);
  assert.equal(f.db.task(resumed.task).state,'done');
});

test('different findings stop at the configured repair budget and retain passing work',async t=>{
  const f=fixture(t,{settings:{rates:{},collaborationRepairs:2}}),builds=[];let reviews=0;
  await f.run(call=>{if(call.phase===2)builds.push(call.agent);if(call.phase===3&&call.agent==='codex')return 'Finding '+(++reviews)+'\n## Verdict\nChanges needed';return normal(call);});
  assert.equal(reviews,3);assert.deepEqual(builds,['claude','codex','claude','claude']);
  assert.equal(f.db.task(f.task).state,'blocked');assert.match(f.db.task(f.task).note,/limit reached/);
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
