import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {runRecords,runModel,sessionHealth,quietAfter,duration} from '../public/health.js';

const now=1_800_000_000_000;
const run=(over={})=>({id:1,author:'claude',stage:'Build',attempt:1,state:'done',created:now-600000,finished:now-60000,model:'claude-opus-x',model_source:'reported',...over});

test('model labels say where the name came from',()=>{
  assert.deepEqual(runModel(run()),{name:'claude-opus-x',source:'reported'});
  assert.deepEqual(runModel(run({author:'codex',model:'gpt-x',model_source:'configured'})),{name:'gpt-x',source:'configured'});
  assert.deepEqual(runModel(run({model:null,configured:'opus'})),{name:'opus',source:'configured'});
  assert.deepEqual(runModel(run({model:null,configured:''})),{name:'CLI default',source:'configured'});
  // Older rows: model stored without a source, or nothing at all except the task's settings copy.
  assert.deepEqual(runModel(run({model_source:null})),{name:'claude-opus-x',source:'recorded'});
  assert.deepEqual(runModel(run({model:null,task:7}),id=>id===7?{claudeModel:'sonnet'}:null),{name:'sonnet',source:'configured'});
  assert.deepEqual(runModel(run({model:null})),{name:'unknown',source:'unknown'});
});

test('run records cover every attempt and leave out user messages, directions and skipped stages',()=>{
  const list=runRecords([
    {id:1,author:'user',state:'done',created:now},
    run({id:2,author:'codex',stage:'Plan',model:'gpt-x'}),
    run({id:3,state:'error',detail:'Claude usage limit reached\nmore',activity:now-500000}),
    run({id:4,attempt:2}),
    {id:5,author:'claude',state:'skipped',stage:'Repair',created:now},
    {id:6,author:'user',stage:'Direction',state:'done',created:now},
  ]);
  assert.deepEqual(list.map(r=>[r.id,r.agent,r.attempt,r.state]),[[2,'codex',1,'done'],[3,'claude',1,'error'],[4,'claude',2,'done']]);
  assert.equal(list[1].activity,now-500000);
});

test('a running task is healthy while output arrives, and only reported as quiet after a silence',()=>{
  const runs=runRecords([run({state:'running',finished:null,activity:null,created:now-30000})]);
  const active={agent:'claude',phase:'Editing',stepStarted:now-30000,lastEvent:now-10000};
  const ok=sessionHealth({task:{state:'running'},runs,active,now});
  assert.equal(ok.tone,'good');assert.equal(ok.title,'Working');
  assert.match(ok.detail,/Claude · Build · claude-opus-x · last output under a minute ago/);
  const old=now-quietAfter-60000;
  const quiet=sessionHealth({task:{state:'running'},runs:runRecords([run({state:'running',finished:null,activity:null,created:old-1000})]),active:{...active,stepStarted:old-1000,lastEvent:old},now,idleMs:20*60000});
  assert.equal(quiet.tone,'warn');
  assert.equal(quiet.title,'No output for 4 min');
  assert.match(quiet.detail,/Silence alone is not a failure/);
  assert.match(quiet.hint,/Relay stops the turn after 20 min without output/);
  // The saved last-output time counts too (after a reload the live value can be older).
  const saved=sessionHealth({task:{state:'running'},runs:runRecords([run({state:'running',finished:null,activity:now-5000})]),active:{agent:'claude',lastEvent:now-quietAfter*2},now});
  assert.equal(saved.title,'Working');
  assert.equal(sessionHealth({task:{state:'running'},runs,active:{...active,stopping:true},now}).title,'Stopping');
});

test('finished states map to plain health lines',()=>{
  const runs=runRecords([run({author:'codex',stage:'Plan',model:'gpt-x'}),run({state:'error',detail:'Claude usage limit reached\nretry later'})]);
  const h=state=>sessionHealth({task:{state,note:'Spending limit reached: $5.00 for this task.'},runs,now});
  assert.deepEqual([h('queued').tone,h('queued').title],['wait','Queued']);
  assert.equal(h('asking').title,'Waiting for your answers');
  assert.deepEqual([h('paused').title,h('paused').detail],['Paused','Spending limit reached: $5.00 for this task.']);
  assert.deepEqual([h('error').tone,h('error').title],['bad','Usage limit']);
  assert.match(h('error').detail,/Claude \(claude-opus-x\) hit a usage limit during Build/);
  assert.equal(h('blocked').title,'Blocked');
  assert.equal(h('stopped').title,'Stopped by you');
  assert.equal(h('cancelled').title,'Removed from the queue');
  const failed=sessionHealth({task:{state:'error'},runs:runRecords([run({state:'error',detail:'Claude CLI exited with code 1\nstack'})]),now});
  assert.deepEqual([failed.title,failed.detail],['Failed at Build','Claude CLI exited with code 1']);
  // A current limit on the agent marks the failure as a limit even when the message doesn't say so.
  const limited=sessionHealth({task:{state:'error'},runs:runRecords([run({state:'error',detail:'exited'})]),limits:{claude:{model:'opus',resetAt:now+3600000}},now});
  assert.equal(limited.title,'Usage limit');assert.match(limited.detail,/\(opus\)/);
  const done=sessionHealth({task:{state:'done'},runs:runRecords([run({created:now-600000}),run({finished:now})]),now});
  assert.deepEqual([done.tone,done.title,done.detail],['good','Completed','no failed runs']);
  const recovered=sessionHealth({task:{state:'done'},runs:runRecords([run({state:'interrupted'}),run()]),now});
  assert.equal(recovered.detail,'after 1 failed or interrupted run');
  assert.equal(duration(3*3600000+120000),'3h 2m');
});

test('blocked health uses the Relay Check cause without counting it as an agent run',()=>{
  const messages=[run({author:'codex',stage:'Decide'}),
    run({id:2,author:'relay',stage:'Check',state:'error',detail:'\nDecide assigned no work. Retry Decide.\nMore context.'})];
  const runs=runRecords(messages);
  assert.equal(runs.length,1);
  const health=sessionHealth({task:{state:'blocked'},runs,lastMessage:messages.at(-1)});
  assert.equal(health.detail,'Decide assigned no work. Retry Decide.');
  assert.doesNotMatch(health.hint,/repair/);
});

test('blocked health preserves verify context and uses a neutral fallback for other stages',()=>{
  for(const stage of ['Verify','Re-verify']){
    const runs=runRecords([run({stage})]);
    assert.match(sessionHealth({task:{state:'blocked'},runs}).detail,/after a repair round/);
    runs[0].detail='Specific verification failure.\nMore context.';
    assert.equal(sessionHealth({task:{state:'blocked'},runs}).detail,'Specific verification failure.');
  }
  for(const stage of ['Check','Build','']){
    const health=sessionHealth({task:{state:'blocked'},runs:[],lastMessage:{stage}});
    assert.doesNotMatch(health.detail+health.hint,/verification|repair/i);
    assert.match(health.detail,/saved stage output/);
  }
});

test('run records persist through a Relay restart: configured model, model source, last output',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'relay-health-'));
  let store=openStore(dir,dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const session=store.begin(null,'Check health records','relay',true,dir);
  const job={session,mode:'relay',edits:true,settings:{...store.settings(),claudeModel:'opus-x',codexModel:''},ctrl:new AbortController()};
  const seen={};
  const adapter=async x=>{
    seen[x.agent]=x.model;
    x.onActivity(null);
    // Codex's usage data often omits the model; agents.mjs then fills in the configured one, marked assumed.
    x.onUsage(x.agent==='codex'?{input:1,read:0,write:0,output:1,cost:null,model:'gpt-default',assumed:true}:{input:1,read:0,write:0,output:1,cost:.01,model:'claude-opus-x-2026'});
    return 'reply from '+x.agent;
  };
  const before=Date.now();
  await runTask(store,job,{codex:adapter,claude:adapter});
  store.close();store=openStore(dir,dir);
  const agents=store.messages(session).filter(m=>m.author!=='user');
  const codex=agents.find(m=>m.author==='codex'),claude=agents.find(m=>m.author==='claude');
  assert.equal(seen.claude,'opus-x');
  assert.deepEqual([claude.configured,claude.model,claude.model_source],['opus-x','claude-opus-x-2026','reported']);
  assert.deepEqual([codex.configured,codex.model,codex.model_source],['','gpt-default','configured']);
  for(const m of agents)assert.ok(m.activity>=before&&m.activity<=m.finished,JSON.stringify(m));
  assert.deepEqual(runRecords(agents).map(r=>r.model),[{name:'gpt-default',source:'configured'},{name:'claude-opus-x-2026',source:'reported'}]);
});

test('a turn cut off by a restart reads as Interrupted, never as working',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'relay-health-'));
  let store=openStore(dir,dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const session=store.begin(null,'Long job','claude',true,dir);
  const id=store.startAgent(session,'claude','claude',true,null,'project','Build');
  store.configureRun(id,'opus');store.touch(id,1234);
  store.close();store=openStore(dir,dir);
  const m=store.messages(session).find(x=>x.id===id);
  assert.deepEqual([m.state,m.activity,m.configured],['interrupted',1234,'opus']);
  const h=sessionHealth({task:{state:'interrupted'},runs:runRecords([m]),now:Date.now()});
  assert.deepEqual([h.tone,h.title],['bad','Interrupted']);
  assert.match(h.detail,/Build: Relay closed before this turn finished/);
  // touch() only applies to running turns, so a late write can't change a finished record.
  store.touch(id,99);
  assert.equal(store.messages(session).find(x=>x.id===id).activity,1234);
});
