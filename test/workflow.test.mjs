import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { briefProblems, buildPrompt, createParser, routes, route, stageAccess, modes } from '../src/agents/agents.mjs';
import { brief } from './fixtures.mjs';

function fixture(t){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-flow-'));
  let db=openStore(dir,dir);
  t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
  return {
    dir,
    get db(){return db;},
    restart(){db.close();db=openStore(dir,dir);},
    add(text,options={}){
      return db.enqueue({text,requestKey:text,projectId:db.defaultProject.id,mode:'codex',access:'full',settings:db.settings(),...options});
    },
    run(adapter){return createQueue(db,job=>runTask(db,job,{codex:adapter,claude:adapter})).drain();}
  };
}

test('every mode has stages, and no stage ever exceeds the requested access',()=>{
  for(const mode of modes){
    assert.ok(route(mode).length>0,mode);
    for(const requested of ['full','project','read']){
      route(mode).forEach((agent,i)=>{
        const access=stageAccess(mode,i,requested);
        const rank={read:0,project:1,full:2};
        assert.ok(rank[access]<=rank[requested],mode+' step '+i);
      });
    }
  }
  assert.deepEqual(route('explore'),['codex']);
  assert.equal(stageAccess('explore',0,'full'),'read');
  assert.deepEqual(route('discuss').map((_,i)=>stageAccess('discuss',i,'full')),['read','read','read','full']);
});

test('the handoff brief check rejects briefs that repeat themselves or lack structure',()=>{
  assert.deepEqual(briefProblems(brief('x')),[]);
  assert.ok(briefProblems('The user wants the app improved. Open questions remain about style.').length>=3);
  assert.match(briefProblems(brief('x'),brief('x')).join(),/repeats/);
  // The run-time "revised once, then a recoverable failure" path is covered for structured stages in team.test.mjs.
});

test('retry resumes at the failed stage, keeps settings, never replays completed stages, and cannot be duplicated',async t=>{
  const f=fixture(t);
  const config={...f.db.settings(),codexModel:'pinned-codex'};
  const first=f.add('Build the feature',{mode:'design',access:'project',settings:config});
  await f.run(async call=>{
    if(call.agent==='claude'){call.onUpdate('half written','Working');throw Error('quota reached');}
    return 'plan from codex';
  });
  const projectId=f.db.defaultProject.id;
  const point=f.db.recoveryPoint(projectId,first.task);
  assert.equal(point.step,1);
  assert.throws(()=>f.db.enqueueRecovery(projectId,first.task,'continue'),/no later step/);
  assert.throws(()=>f.db.enqueueRecovery('other',first.task,'retry'),/not found/);
  const retry=f.db.enqueueRecovery(projectId,first.task,'retry');
  assert.throws(()=>f.db.enqueueRecovery(projectId,first.task,'retry'),/already started/);
  assert.equal(retry.step,1);
  const calls=[];
  await f.run(async call=>{calls.push(call);return 'built';});
  assert.deepEqual(calls.map(c=>c.agent),['claude']);
  assert.equal(calls[0].access,'project');
  assert.equal(calls[0].model,config.claudeModel);
  assert.match(calls[0].prompt,/being retried/);
  assert.match(calls[0].prompt,/Inspect the current state of the relevant files/);
  assert.match(calls[0].prompt,/half written/);
  assert.match(calls[0].prompt,/plan from codex/);
  const messages=f.db.messages(first.session);
  // One user message: recovery does not repeat the request.
  assert.equal(messages.filter(m=>m.author==='user').length,1);
  const build=messages.filter(m=>m.step===1);
  assert.deepEqual(build.map(m=>[m.state,m.attempt]),[['error',1],['done',2]]);
  const tasks=f.db.tasks(first.session);
  assert.deepEqual(tasks.map(x=>[x.kind,x.root,x.state]),[['new',first.task,'error'],['retry',first.task,'done']]);
  assert.throws(()=>f.db.recoveryPoint(projectId,first.task),/Only failed|newer task/);
});

test('switch agent reassigns the failed stage without raising access; continue skips it',async t=>{
  const f=fixture(t);
  const first=f.add('Plan and build',{mode:'design',access:'project'});
  await f.run(async call=>{throw Error('Codex is not available');});
  const projectId=f.db.defaultProject.id;
  assert.throws(()=>f.db.enqueueRecovery(projectId,first.task,'switch','codex'),/different agent/);
  f.db.enqueueRecovery(projectId,first.task,'switch','claude');
  const calls=[];
  await f.run(async call=>{calls.push([call.agent,call.access]);return 'ok';});
  // Claude takes over the planning step with that step's access (read-only here), then the route continues.
  assert.deepEqual(calls,[['claude','read'],['claude','project']]);

  const second=f.add('Second request',{mode:'design',access:'full',sessionId:first.session});
  await f.run(async call=>{if(call.agent==='codex')throw Error('codex offline');return 'b';});
  f.db.enqueueRecovery(projectId,second.task,'continue');
  const after=[];
  await f.run(async call=>{after.push(call);return 'built anyway';});
  assert.deepEqual(after.map(c=>c.agent),['claude']);
  assert.match(after[0].prompt,/did not finish/);
});

test('accepted project decisions travel with every stage; proposals and other projects do not',async t=>{
  const f=fixture(t);
  const projectId=f.db.defaultProject.id;
  const keep=f.db.addDecision(projectId,'Keep the pixel-art style');
  f.db.addDecision(projectId,'Maybe switch to a light theme','proposed','agent');
  assert.throws(()=>f.db.addDecision(projectId,'  '),/Enter a decision/);
  f.add('Restyle the header',{mode:'relay'});
  const prompts=[];
  await f.run(async call=>{prompts.push(call.prompt);return 'ok';});
  assert.equal(prompts.length,2);
  for(const prompt of prompts){
    assert.match(prompt,/Keep the pixel-art style/);
    assert.ok(!prompt.includes('light theme'));
  }
  f.db.updateDecision(projectId,keep,{text:'Keep the pixel-art style and lilac accents'});
  assert.throws(()=>f.db.updateDecision('other',keep,{status:'proposed'}),/not found/);
  assert.equal(f.db.removeDecision('other',keep),false);
  const text=buildPrompt('codex',[{author:'user',state:'done',text:'Hi'}],false,false,'codex',null,{decisions:f.db.decisions(projectId)});
  assert.match(text,/lilac accents/);
  f.restart();
  assert.equal(f.db.decisions(projectId).length,2);
});

test('stage records, evidence and queue positions are persisted',async t=>{
  const f=fixture(t);
  const first=f.add('Explore directions',{mode:'explore'});
  f.add('Queued behind',{sessionId:first.session});
  assert.deepEqual(f.db.waiting(f.db.defaultProject.id).map(w=>w.position),[1,2]);
  const queue=createQueue(f.db,job=>runTask(f.db,job,{codex:async call=>{
    if(call.prompt.includes('Queued behind'))return 'answered';
    assert.equal(call.access,'read');
    assert.match(call.prompt,/Option A/);
    call.onEvidence({files:['src/a.js'],checks:[{command:'npm test',ok:true,exit:0}]});
    return '### Option A: Small\nx\n### Option B: Big\ny';
  }}));
  await queue.drain();
  const messages=f.db.messages(first.session);
  const options=messages.find(m=>m.stage==='Options');
  assert.equal(options.task,first.task);
  assert.equal(options.step,0);
  assert.equal(options.attempt,1);
  assert.deepEqual(options.files,['src/a.js']);
  assert.deepEqual(options.checks,[{command:'npm test',ok:true,exit:0}]);
  const [task]=f.db.tasks(first.session);
  assert.ok(task.created&&task.started&&task.finished);
  assert.equal(f.db.sessions()[0].task_state,'done');
});

test('the CLI parser records changed files and command results separately from the answer',()=>{
  const claude=createParser('claude');
  claude.feed({type:'assistant',message:{content:[{type:'text',text:'Editing now.'},{type:'tool_use',id:'1',name:'Edit',input:{file_path:'D:/p/app.js'}},{type:'tool_use',id:'2',name:'Bash',input:{command:'npm test'}}]}});
  claude.feed({type:'user',message:{content:[{type:'tool_result',tool_use_id:'2',is_error:true}]}});
  claude.feed({type:'result',subtype:'success',result:'All done'});
  assert.equal(claude.state.answer,'Editing now.');
  assert.deepEqual(claude.evidence(),{files:['D:/p/app.js'],checks:[{command:'npm test',ok:false,exit:null}]});
  const codex=createParser('codex');
  codex.feed({type:'item.completed',item:{type:'file_change',changes:[{path:'a.css'},{path:'a.css'},{path:'b.js'}]}});
  codex.feed({type:'item.completed',item:{type:'command_execution',command:'node --test',exit_code:0}});
  codex.feed({type:'item.completed',item:{type:'agent_message',text:'Reported.'}});
  assert.deepEqual(codex.evidence(),{files:['a.css','b.js'],checks:[{command:'node --test',ok:true,exit:0}]});
  assert.equal(codex.state.answer,'Reported.');
});

test('upgrading a database from before stage tracking keeps tasks, marks running ones interrupted, and blocks unsafe recovery',t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-upgrade-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let store=openStore(dir,dir);
  const projectId=store.defaultProject.id;
  const {task,session}=store.enqueue({requestKey:'k',projectId,text:'old',mode:'codex',access:'read',settings:store.settings()});
  store.close();
  // Simulate the previous schema: drop the new task columns' data.
  const raw=new DatabaseSync(path.join(dir,'relay.sqlite'));
  raw.exec("UPDATE tasks SET state='running',started=NULL,created=NULL,root=NULL");
  raw.close();
  store=openStore(dir,dir);
  try{
    const [row]=store.tasks(session);
    assert.equal(row.state,'interrupted');
    assert.equal(row.root,task);
    assert.throws(()=>store.enqueueRecovery(projectId,task,'retry'),/predates recovery/);
  }finally{store.close();}
});
