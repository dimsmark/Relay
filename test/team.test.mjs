import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { routes, objections, verdict, stageAccess } from '../public/routes.js';

const stages=routes.team.stages;
const at=name=>stages.findIndex(s=>s.stage===name);

function fixture(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-team-'));
  let db=openStore(dir,dir);
  t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
  return {
    get db(){return db;},
    restart(){db.close();db=openStore(dir,dir);},
    add(text,options={}){
      return db.enqueue({text,requestKey:text+(options.sessionId||''),projectId:db.defaultProject.id,mode:'team',access:'project',settings:db.settings(),...options});
    },
    // Each call receives {agent,prompt,access,stage} and returns the agent's answer.
    run(answer,onJob){
      const queue=createQueue(db,job=>{onJob?.(job);return runTask(db,job,new Proxy({},{get:()=>async call=>answer({...call,stage:stages[job.step].stage,job})}));});
      return queue.drain();
    }
  };
}

const proposal='## Approach\nAdd a compact studio strip and a task summary line, keeping the pixel-art look.\n## Steps\n1. Layout\n2. Summary';
const challenge=list=>'## Review\nChecked public/app.js.\n## Objections\n'+(list.length?list.map((o,i)=>(i+1)+'. '+o).join('\n'):'None');
const revision=tag=>'## Resolutions\n1. Resolved by '+tag+'.\n## Revised plan\nUse the queue for state and persist the strip preference ('+tag+').';
const decision='## Chosen approach\nCompact strip.\n## Alternatives considered\nFull redesign.\n## Objections and resolutions\nNone raised.\n## Remaining uncertainty\nNone.\n## Next action\nEdit public/app.js.\n## Acceptance checks\nnpm test passes.';
const check=v=>'## Findings\n'+(v==='Pass'?'None':'1. app.js: missing null check')+'\n## Checks\nnpm test confirmed.\n## Verdict\n'+v;

// A cooperative team: no objections, the build passes verification.
function smooth(call){
  return {Propose:proposal,Challenge:challenge([]),Decide:decision,Build:'Built it.',Verify:check('Pass'),Repair:'Fixed.','Re-verify':check('Pass')}[call.stage]??'?';
}

test('section parsers read objections and verdicts, and planning stages stay read-only',()=>{
  assert.deepEqual(objections(challenge(['Too slow','No tests'])),['Too slow','No tests']);
  assert.deepEqual(objections(challenge([])),[]);
  assert.equal(objections('Looks fine to me.'),null);
  assert.equal(verdict(check('Pass')),'pass');
  assert.equal(verdict(check('Changes needed')),'changes');
  assert.equal(verdict('**Verdict:** Could not verify'),'unverified');
  const editing=stages.map((s,i)=>stageAccess('team',i,'full')!=='read'?s.stage:null).filter(Boolean);
  assert.deepEqual(editing,['Build','Repair']);
});

test('a broad request runs from proposal to verified build without another approval, skipping rounds nobody needs',async t=>{
  const f=fixture(t);
  const {session,task}=f.add('Improve the app visually and workflow-wise');
  const calls=[];
  await f.run(call=>{calls.push(call);return smooth(call);});
  assert.deepEqual(calls.map(c=>c.stage),['Propose','Challenge','Decide','Build','Verify']);
  assert.deepEqual(calls.map(c=>c.access),['read','read','read','project','read']);
  const messages=f.db.messages(session);
  assert.deepEqual(messages.filter(m=>m.state==='skipped').map(m=>[m.stage,m.detail]),
    [['Revise','No open objections'],['Re-challenge','No open objections'],['Revise again','No open objections'],['Repair','Verification passed'],['Re-verify','Nothing was repaired']]);
  // Skipped stages are not billed as runs and do not count as attempts.
  assert.equal(f.db.analytics(1).reduce((n,r)=>n+r.runs,0),5);
  assert.equal(f.db.tasks(session).at(-1).state,'done');
  // The builder works from the recorded decision.
  assert.match(calls[3].prompt,/Implement the decision recorded/);
  assert.match(calls[3].prompt,/Edit public\/app\.js/);
  assert.equal(f.db.lineage(task).length,messages.length);
});

test('a concrete objection produces a visible revision, and agreement ends the discussion',async t=>{
  const f=fixture(t);
  const {session}=f.add('Add a progress strip');
  const calls=[];
  await f.run(call=>{
    calls.push(call);
    if(call.stage==='Challenge')return challenge(['Polling every 1.5s will flicker the strip','No reduced-motion handling']);
    if(call.stage==='Revise')return revision('diffing rendered keys');
    if(call.stage==='Re-challenge')return challenge([]);
    return smooth(call);
  });
  assert.deepEqual(calls.map(c=>c.stage),['Propose','Challenge','Revise','Re-challenge','Decide','Build','Verify']);
  // The reviser receives the actual objections, and the re-challenge receives the actual revision.
  assert.match(calls[2].prompt,/flicker the strip/);
  assert.match(calls[2].prompt,/Respond to each of Claude Code’s objections/);
  assert.match(calls[3].prompt,/diffing rendered keys/);
  assert.equal(f.db.messages(session).find(m=>m.stage==='Revise again').state,'skipped');
});

test('discussion is capped: unresolved objections go to the decision owner after two revision rounds',async t=>{
  const f=fixture(t);
  f.add('Rework the layout');
  const calls=[];
  let round=0;
  await f.run(call=>{
    calls.push(call);
    if(call.stage==='Challenge'||call.stage==='Re-challenge')return challenge(['Still disagree about the right panel']);
    if(call.stage.startsWith('Revise'))return ++round===1?revision('moving the panel into a drawer'):'## Resolutions\n1. Keep the drawer, but default it open on wide screens and record the tradeoff for the decision owner.\n## Plan\nWidth breakpoint at 1100px.';
    return smooth(call);
  });
  assert.deepEqual(calls.map(c=>c.stage),['Propose','Challenge','Revise','Re-challenge','Revise again','Decide','Build','Verify']);
  assert.match(calls[5].prompt,/You own the design decision/);
  assert.match(calls[5].prompt,/Still disagree about the right panel/);
});

test('a revision that paraphrases the proposal is sent back once, then stops with a recoverable error',async t=>{
  const f=fixture(t);
  const {session,task}=f.add('Paraphrase check');
  const calls=[];
  await f.run(call=>{
    calls.push(call.stage);
    if(call.stage==='Challenge')return challenge(['Needs a fallback']);
    if(call.stage==='Revise')return '## Resolutions\nAs proposed.\n'+proposal;
    return smooth(call);
  });
  assert.deepEqual(calls,['Propose','Challenge','Revise','Revise']);
  const last=f.db.messages(session).at(-1);
  assert.equal(last.state,'error');
  assert.match(last.detail,/restates the previous plan/);
  assert.equal(f.db.recoveryPoint(f.db.defaultProject.id,task).step,at('Revise'));
});

test('verification reviews recorded evidence; failed checks go to one repair round, then block with work preserved',async t=>{
  const f=fixture(t);
  const {session,task}=f.add('Fix the composer');
  const calls=[];
  await f.run(call=>{
    calls.push(call);
    if(call.stage==='Build'){call.onEvidence({files:['public/app.js'],checks:[{command:'npm test',ok:false,exit:1}]});return 'Built; tests pass.';}
    if(call.stage==='Verify'||call.stage==='Re-verify')return check('Changes needed');
    if(call.stage==='Repair'){call.onEvidence({files:['public/style.css'],checks:[{command:'npm test',ok:true,exit:0}]});return 'Repaired.';}
    return smooth(call);
  });
  assert.deepEqual(calls.slice(3).map(c=>c.stage),['Build','Verify','Repair','Re-verify']);
  // The verifier sees what actually happened, not just the builder's claim.
  assert.match(calls[4].prompt,/Files changed: public\/app\.js/);
  assert.match(calls[4].prompt,/✗ npm test \(exit 1\)/);
  assert.match(calls[6].prompt,/public\/style\.css/);
  assert.equal(calls[5].access,'project');
  assert.equal(f.db.tasks(session).at(-1).state,'blocked');
  // Recovery from a blocked task repeats the repair, then re-verifies.
  const point=f.db.recoveryPoint(f.db.defaultProject.id,task);
  assert.equal(point.step,at('Repair'));
  f.db.enqueueRecovery(f.db.defaultProject.id,task,'retry');
  const after=[];
  await f.run(call=>{after.push(call.stage);return call.stage==='Repair'?'Fixed properly.':check('Pass');});
  assert.deepEqual(after,['Repair','Re-verify']);
  assert.equal(f.db.tasks(session).at(-1).state,'done');
});

test('pause stops between stages; direction added while paused reaches the team; resume never replays stages',async t=>{
  const f=fixture(t);
  const {session,task}=f.add('Redesign the sidebar');
  const first=[];
  await f.run(call=>{first.push(call.stage);if(call.stage==='Propose')call.job.pauseRequested=true;return smooth(call);});
  assert.deepEqual(first,['Propose']);
  assert.equal(f.db.tasks(session).at(-1).state,'paused');
  const projectId=f.db.defaultProject.id;
  assert.throws(()=>f.db.addDirection(projectId,session,task,'  '),/Enter a message/);
  assert.throws(()=>f.db.addDirection('other',session,task,'x'),/not found/);
  // A person adds direction some time after the pause (a direction stamped in the same millisecond the
  // task stopped counts as arriving during the turn).
  await new Promise(resolve=>setTimeout(resolve,5));
  f.db.addDirection(projectId,session,task,'Keep the sidebar collapsible on small screens.');
  // Survives a restart: paused tasks stay paused, and resume picks up at the next stage.
  f.restart();
  assert.equal(f.db.recoveryPoint(projectId,task).step,at('Challenge'));
  assert.throws(()=>f.db.enqueueRecovery(projectId,task,'continue'),/./);
  f.db.enqueueRecovery(projectId,f.db.tasks(session).at(-1).id,'resume');
  const second=[];
  await f.run(call=>{second.push(call);return smooth(call);});
  assert.deepEqual(second.map(c=>c.stage),['Challenge','Decide','Build','Verify']);
  assert.match(second[0].prompt,/paused this task/);
  for(const call of second){
    assert.match(call.prompt,/Keep the sidebar collapsible on small screens/);
    assert.match(call.prompt,/Task goal \(the request that started this task\):\nRedesign the sidebar/);
  }
  assert.equal(f.db.messages(session).filter(m=>m.author==='user').length,2);
  assert.throws(()=>f.db.addDirection(projectId,session,f.db.tasks(session).at(-1).id,'late'),/finished/);
});

test('direction that arrives after the decision invalidates it before dependent work continues',async t=>{
  const f=fixture(t);
  const {session,task}=f.add('Add a deliverables panel');
  const calls=[];
  let sent=false;
  await f.run(call=>{
    calls.push(call);
    if(call.stage==='Build'&&!sent){sent=true;f.db.addDirection(f.db.defaultProject.id,session,task,'Put the panel on the left instead.');}
    return smooth(call);
  });
  assert.deepEqual(calls.map(c=>c.stage),['Propose','Challenge','Decide','Build','Decide','Build','Verify']);
  assert.match(calls[4].prompt,/added direction after the previous decision/);
  assert.match(calls[4].prompt,/Put the panel on the left instead/);
  assert.match(calls[5].prompt,/Earlier changes are in place/);
  const builds=f.db.messages(session).filter(m=>m.stage==='Build');
  assert.deepEqual(builds.map(m=>m.attempt),[1,2]);
});

test('direction sent during a turn that then pauses reruns that stage; direction sent while paused does not',async t=>{
  const f=fixture(t);
  const {session,task}=f.add('Tidy the toolbar');
  const projectId=f.db.defaultProject.id;
  await f.run(call=>{
    if(call.stage==='Propose'){f.db.addDirection(projectId,session,task,'Also keep the icons.');call.job.pauseRequested=true;}
    return smooth(call);
  });
  assert.equal(f.db.tasks(session).at(-1).state,'paused');
  // The follow-up arrived before the pause, so Propose has not seen it yet.
  assert.equal(f.db.recoveryPoint(projectId,task).step,at('Propose'));
});
