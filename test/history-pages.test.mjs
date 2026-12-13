import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {sleeping,limitLabel} from '../public/studio-limits.js';

function fixture(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-history-')),db=openStore(path.join(dir,'data'),dir);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const job=db.enqueue({text:'Long conversation',requestKey:'history',projectId:db.defaultProject.id,mode:'design',access:'read',settings:db.settings()});
  return {db,job};
}
test('history pages have stable exclusive cursors during concurrent arrivals; full context remains intact',t=>{
  const {db,job}=fixture(t),ids=[];
  for(let i=0;i<123;i++){const id=db.startAgent(job.session,'claude','design',false,{},'read','Build',job.task,1);db.finish(id,'done','Message '+i,null);ids.push(id);}
  const page=db.messagePage(job.session);assert.equal(page.messages.length,50);assert.equal(page.hasOlder,true);
  const newId=db.startAgent(job.session,'claude','design',false,{},'read','Build',job.task,1);db.finish(newId,'done','New arrival',null);
  const older=db.messagePage(job.session,{before:page.before}),oldest=db.messagePage(job.session,{before:older.before});
  const all=[...oldest.messages,...older.messages,...page.messages];
  assert.deepEqual(all.map(m=>m.id),ids);assert.equal(oldest.hasOlder,false);
  assert.equal(db.messages(job.session,1,page.before).length,51,'delta text stays inside the loaded range');
  assert.equal(db.messages(job.session).length,124,'agent context and exports are not paginated');
  const target=db.messagePage(job.session,{through:ids[20]});assert.equal(target.messages.at(-1).id,ids[20]);assert.ok(target.messages.length<=50);
  assert.throws(()=>db.messagePage('other-session',{through:ids[20]}),/not found/);
});
test('task controls retain parsed review and assignment data outside the visible page without transcript prose',t=>{
  const {db,job}=fixture(t),id=db.startAgent(job.session,'claude','design',false,{},'read','Build',job.task,1);
  const text='Large prose '.repeat(10000)+'\n## Goal\nKeep the work\n## Verdict\nPass\n## Follow-ups\n- Next task\n### Option A: First option\n```relay-assignments\n{"claude":null,"codex":{"task":"Build the feature","paths":["public/app.js"]}}\n```\n## Constraints\n'+'Large constraint '.repeat(10000);
  db.finish(id,'done',text,null);
  const m=db.messageControls(job.session)[0];
  assert.equal(m.text,'');assert.equal(m.control.verdict,'pass');assert.equal(m.control.sections.goal,'Keep the work');
  assert.equal(m.control.options[0].key,'A');assert.equal(m.control.assignments.value.codex.task,'Build the feature');
  assert.deepEqual(m.control.followUps,['Next task']);assert.equal(m.control.sections.constraints.length,1400);assert.ok(JSON.stringify(m).length<4000);
  assert.equal(db.messages(job.session)[0].text,text);
});
test('manual availability is not a confirmed reset and a new limit puts the agent back to sleep',()=>{
  const lim={model:'example',detectedAt:Date.now(),resetAt:Date.now()+3600000};
  assert.equal(sleeping(lim),true);assert.equal(sleeping({...lim,manualWakeAt:Date.now()}),false);
  assert.match(limitLabel({...lim,manualWakeAt:Date.now()}),/not yet confirmed/);
  assert.equal(sleeping({...lim,detectedAt:Date.now()+1}),true);
});
