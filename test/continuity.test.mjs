import {markdown} from '../public/markdown.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {capture,briefing} from '../src/core/continuity.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {runTask} from '../src/workflows/handoff.mjs';

const block=(extra={})=>'~~~relay-continuity\n'+JSON.stringify({items:[{key:'timing',kind:'check',text:'Preserve timing',quote:'Keep timing',result:'passed',evidence:'Observed same tick',...extra}]})+'\n~~~';
test('a contradictory continuity report cannot pass peer review',async t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'relay-contradiction-'));
  const db=openStore(folder,folder);
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
  const {task}=db.enqueue({text:'Keep timing',projectId:db.defaultProject.id,mode:'collaborate',access:'full',settings:db.settings(),requestKey:'check'});
  await createQueue(db,job=>{
    const adapter=async ({agent})=>{
      const phase=db.messages(job.session).findLast(m=>m.author===agent&&m.state==='running').step;
      return ['Plan','Separate files\n[[relay:parallel]]','Implemented',block({result:'violated'})+'\n## Verdict\nPass'][phase];
    };
    return runTask(db,job,{codex:adapter,claude:adapter});
  }).drain();
  assert.equal(db.task(task).state,'blocked');
});
test('continuity reports are collapsed and escaped in chat',()=>{
  const html=markdown(block({text:'<img src=x>'}),'project');
  assert.match(html,/Task continuity report/);
  assert.doesNotMatch(html,/<img/);
});
test('records require complete blocks, evidence and non-authoritative kinds',()=>{
  for(const text of [block({kind:'accepted'}),block().slice(0,-3),'~~~example\n'+block()+'\n~~~',block({key:'bad key'}),'~~~relay-continuity\ninvalid\n~~~'])assert.equal(capture(text),null);
  assert.equal(JSON.parse(capture(block({evidence:''})))[0].result,'unverified');
  const lines=briefing([...Array(50).fill({text:'a'.repeat(400)}),{result:'violated',text:'priority'}]).join('\n');
  assert.match(lines,/priority/);assert.ok(lines.length<4300);
});
test('both providers receive scoped reports, with restart recovery and conservative invalidation',async t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'relay-continuity-'));
  let db=openStore(folder,folder);
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
  const options={text:'Keep timing intact',projectId:db.defaultProject.id,mode:'collaborate',access:'full',settings:db.settings()};
  const {session,task}=db.enqueue({...options,requestKey:'first'});
  const calls=[];
  await createQueue(db,job=>{
    const adapter=async ({agent,prompt})=>{
      calls.push({agent,prompt});
      const phase=db.messages(session).findLast(m=>m.author===agent&&m.state==='running').step;
      return ['Plan\n'+block(),'Separate files\n'+block({quote:'invented',kind:'open',result:'unverified'})+'\n[[relay:parallel]]','Implemented','Inspected\n## Verdict\nPass'][phase];
    };
    return runTask(db,job,{codex:adapter,claude:adapter});
  }).drain();
  for(const agent of ['codex','claude'])assert.ok(calls.some(c=>c.agent===agent&&c.prompt.includes('Task records are agent claims')),agent);
  db.close();db=openStore(folder,folder);
  const rows=db.continuity(session,task);
  assert.equal(rows.length,2);
  assert.ok(rows.find(r=>r.agent==='codex').source);
  assert.equal(rows.find(r=>r.agent==='claude').quote,undefined);
  assert.deepEqual(db.decisions(options.projectId),[]);
  const other=db.enqueue({...options,sessionId:session,requestKey:'second'});
  assert.deepEqual(db.continuity(session,other.task),[]);
  assert.deepEqual(db.continuity('other',task),[]);
  const save=(text,state,evidence)=>{
    const id=db.startAgent(session,'claude','claude',true,{},'full','Build',task);
    db.evidence(id,evidence);db.finish(id,state,text,null);
  };
  save(block(),'error',{});
  assert.equal(db.continuity(session,task)[0].kind,'open');
  save(block(),'done',{files:['demo.js'],checks:[{ok:false}]});
  const updated=db.continuity(session,task);
  assert.ok(updated[0].previous);
  assert.ok(updated.every(r=>r.result==='unverified'));
});
