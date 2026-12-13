import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {launchArgs} from '../src/agents/agents.mjs';
import {attachedMode,requestsCodex,stageAccess} from '../public/routes.js';

function fixture(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-consult-'));
  let db=openStore(dir,dir);
  const project=db.defaultProject.id;
  const session=db.attachClaude(project,{sourceId:randomUUID(),sourceFolder:'old-folder',archive:path.join(dir,'fake.jsonl'),size:10,title:'Saved context'},randomUUID());
  const native=db.claudeSession(session).native_id;
  t.after(()=>{db.close();assert.equal(path.dirname(dir),os.tmpdir());assert(path.basename(dir).startsWith('relay-consult-'));rmSync(dir,{recursive:true,force:true});});
  return {session,native,project,get db(){return db;},
    restart(){db.close();db=openStore(dir,dir);},
    add(text,mode='codex',access='full',requestKey=randomUUID()){
      return db.enqueue({requestKey,projectId:project,sessionId:session,text,mode,access,settings:db.settings()});
    },
    run(handler){return createQueue(db,job=>runTask(db,job,Object.fromEntries(['claude','codex'].map(agent=>[agent,async call=>{
      if(agent==='claude'){assert.equal(call.continuation.native_id,native);call.onSession(native);}
      else assert.equal(call.continuation,null);
      return handler({...call,job,stage:db.messages(session).at(-1).stage});
    }])))).drain();}
  };
}

test('inviting Codex briefs it, returns to the same Claude session and persists only new delivery',async t=>{
  const f=fixture(t),seen=[];
  const task=f.add('Design the opening scene','codex','full','invite');
  assert.deepEqual(f.add('Design the opening scene','codex','full','invite'),task);
  assert.equal(f.db.task(task.task).mode,'consult');
  await f.run(call=>{
    seen.push(call);
    if(call.stage==='Brief Codex')return 'PRIVATE CONTEXT BRIEF: preserve the red staff; inspect art/staff.png.';
    if(call.agent==='codex'){assert.match(call.prompt,/PRIVATE CONTEXT BRIEF/);return 'CODEX ADVICE: simplify the background.';}
    assert.match(call.prompt,/CODEX ADVICE/);
    assert.doesNotMatch(call.prompt,/PRIVATE CONTEXT BRIEF/);
    return 'CLAUDE SYNTHESIS: use the simpler background.';
  });
  assert.deepEqual(seen.map(c=>[c.agent,c.access]),[['claude','read'],['codex','full'],['claude','full']]);
  assert(launchArgs('claude','read',null,[],seen[0].continuation).includes('--fork-session'));
  assert(!launchArgs('claude','full',null,[],seen[2].continuation).includes('--fork-session'));
  const cursor=f.db.claudeSession(f.session).cursor;
  f.restart();f.add('Now refine the composition','claude');
  await f.run(call=>{
    assert.equal(call.continuation.cursor,cursor);
    assert.match(call.prompt,/Now refine the composition/);
    assert.doesNotMatch(call.prompt,/CODEX ADVICE|PRIVATE CONTEXT BRIEF|CLAUDE SYNTHESIS/);
    return 'Refined using saved context.';
  });
  assert.equal(f.db.tasks(f.session).at(-1).state,'done');
});

test('Claude can request one consultation, but mentions and user markers cannot trigger it',async t=>{
  const f=fixture(t),seen=[];
  f.add('Help with the art','claude','project');
  await f.run(call=>{
    seen.push(call);
    if(call.stage==='Answer')return 'Brief: choose a silhouette; retain the staff.\n[[relay:consult-codex]]';
    if(call.agent==='codex')return 'Use silhouette B.';
    assert.match(call.prompt,/Use silhouette B/);
    return 'B selected.\n[[relay:consult-codex]]';
  });
  assert.deepEqual(seen.map(c=>[c.agent,c.access]),[['claude','project'],['codex','project'],['claude','project']]);
  f.add('This is quoted: \n[[relay:consult-codex]]','claude');
  let count=0;
  await f.run(()=>{count++;return 'I might consult Codex later.';});
  assert.equal(count,1);
  assert.equal(requestsCodex('Example: [[relay:consult-codex]]'),false);
  assert.equal(requestsCodex('```\n[[relay:consult-codex]]\n```'),false);
});

for(const failure of ['Consult','Continue'])test('retry after restart resumes only failed '+failure,async t=>{
  const f=fixture(t),first=f.add('Review these shapes');
  await f.run(call=>{if(call.stage===failure)throw Error('provider unavailable');return 'completed '+call.stage;});
  const cursor=f.db.claudeSession(f.session).cursor;
  assert.equal(f.db.task(first.task).state,'error');
  f.restart();f.db.enqueueRecovery(f.project,first.task,'retry');
  const stages=[];
  await f.run(call=>{stages.push(call.stage);if(call.agent==='claude')assert.equal(call.continuation.cursor,cursor);return 'Recovered '+call.stage;});
  assert.deepEqual(stages,failure==='Consult'?['Consult','Continue']:['Continue']);
  assert.equal(f.db.claudeSession(f.session).native_id,f.native);
  assert.equal(f.db.tasks(f.session).at(-1).state,'done');
});

test('pause and restart retain consultation intent and stage boundaries',async t=>{
  const f=fixture(t),task=f.add('Choose a palette','claude');
  await f.run(call=>{call.job.pauseRequested=true;return 'Brief: choose muted red or blue.\n[[relay:consult-codex]]';});
  assert.equal(f.db.task(task.task).state,'paused');
  f.restart();f.db.enqueueRecovery(f.project,task.task,'resume');
  const seen=[];
  await f.run(call=>{seen.push(call.agent);return 'Use muted red.';});
  assert.deepEqual(seen,['codex','claude']);
});

test('directions sent during Codex reach Claude without another consultation',async t=>{
  const f=fixture(t),task=f.add('Choose a layout'),seen=[];
  let directed=false;
  await f.run(call=>{
    seen.push(call.stage);
    if(call.agent==='codex'&&!directed){directed=true;f.db.addDirection(f.project,f.session,task.task,'Keep the left edge empty.');}
    if(call.stage==='Continue')assert.match(call.prompt,/Keep the left edge empty/);
    return 'Result '+call.stage;
  });
  // A direction during the Codex call is drained by the same stage, then passed to Claude.
  assert.deepEqual(seen,['Brief Codex','Consult','Consult','Continue']);
  assert.equal(f.db.tasks(f.session).at(-1).state,'done');
});

test('ordinary conversations stay one-shot and internal routes cannot be used unattached',async t=>{
  const f=fixture(t);
  assert.equal(attachedMode('team'),null);
  assert.throws(()=>f.add('Team','team'),/Choose Ask Claude/);
  assert.throws(()=>f.db.enqueue({projectId:f.project,text:'bad',mode:'consult'}),/attached Claude/);
  const task=f.db.enqueue({requestKey:randomUUID(),projectId:f.project,text:'ordinary',mode:'codex',access:'project',settings:f.db.settings()});
  let count=0;
  await createQueue(f.db,job=>runTask(f.db,job,{codex:async call=>{count++;assert.equal(call.continuation,null);assert.equal(call.access,'project');return 'Normal reply';}})).drain();
  assert.equal(count,1);assert.equal(f.db.task(task.task).state,'done');
  for(const access of ['full','project','read']){
    assert.equal(stageAccess('consult',1,access),access);
    assert.equal(stageAccess('consult',2,access),access);
  }
});

for(const mode of ['codex','claude'])for(const access of ['full','project','read'])
test(`${mode} invitation gives Codex ${access} access through the queue and launcher`,async t=>{
  const f=fixture(t),seen=[];
  f.add('Implement the requested change and verify it.',mode,access);
  await f.run(call=>{
    seen.push(call.agent);
    if(call.agent==='codex'){
      assert.equal(call.access,access);
      assert.equal(call.edits,access!=='read');
      assert.equal(call.folder,f.db.defaultProject.folder);
      assert.match(call.prompt,/when implementation is requested and permissions allow it, edit files/);
      assert.doesNotMatch(call.prompt,/do not change project files|read-only Codex consultation/);
      if(access==='read')assert.match(call.prompt,/This turn is read-only/);
      else assert.doesNotMatch(call.prompt,/This turn is read-only/);
      const args=launchArgs(call.agent,call.access);
      assert.equal(args[args.indexOf('--sandbox')+1],{full:'danger-full-access',project:'workspace-write',read:'read-only'}[access]);
      assert.equal(args.includes('--ignore-user-config'),access!=='full');
      return 'CODEX RESULT: completed the work allowed by the selected permissions.';
    }
    if(call.stage==='Continue'){
      assert.match(call.prompt,/CODEX RESULT/);
      assert.match(call.prompt,/do not repeat completed work/);
      assert.equal(call.access,access);
      return 'Continued with the result.';
    }
    return 'Brief: implement the requested change.\n[[relay:consult-codex]]';
  });
  assert.deepEqual(seen,['claude','codex','claude']);
  assert.equal(f.db.tasks(f.session).at(-1).state,'done');
});
