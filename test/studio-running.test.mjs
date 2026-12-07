// Several running tasks in one Studio room, and what the embedded widget may share about them.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {featured,agentLoad,stagesFor,widgetRows,safePhase} from '../public/studio-running.js';
import {interpret} from '../public/studio-life.js';

const row=(id,agent,started,extra={})=>({id,agent,started,mode:agent==='claude'?'claude':'codex',step:0,...extra});

test('the featured task: your pick, else the preferred one, else the most recently started',()=>{
  const list=[row(1,'claude',100),row(2,'codex',300),row(3,'claude',200)];
  assert.equal(featured(list).id,2);
  assert.equal(featured(list,{prefer:3}).id,3);
  assert.equal(featured(list,{pick:1,prefer:3}).id,1);
  // A picked task that finished no longer counts: back to the preferred, then the latest.
  assert.equal(featured(list,{pick:9,prefer:3}).id,3);
  assert.equal(featured(list,{pick:9}).id,2);
  assert.equal(featured([]),null);
});

test('two Claude tasks: Claude works at its desk with ×2; Codex stays free',()=>{
  const list=[row(1,'claude',100),row(2,'claude',200)];
  assert.deepEqual(agentLoad(list),{claude:2});
  const show=featured(list);
  const out=interpret({active:{...show,mode:'claude',step:0},busy:agentLoad(list),agents:{codex:true,claude:true}});
  assert.equal(out.agents.claude.working,true);
  assert.equal(out.agents.codex.working,false,'Codex has no task');
  assert.equal(out.agents.codex.elsewhere,undefined);
});

test('one Codex and one Claude task: both work, even while the featured task is a discussion',()=>{
  // Featured: a team task at Codex's proposal (a discussion stage: normally Claude sits and listens).
  const list=[row(1,'codex',200,{mode:'team',step:1}),row(2,'claude',100)];
  const busy=agentLoad(list);
  assert.deepEqual(busy,{codex:1,claude:1});
  const out=interpret({active:{id:1,agent:'codex',mode:'team',step:1},busy,agents:{codex:true,claude:true}});
  assert.equal(out.agents.claude.working,true,'Claude is busy with the other project, not listening in');
  assert.equal(out.agents.claude.place,'desk');
  // Without the other task Claude would be seated, listening.
  const alone=interpret({active:{id:1,agent:'codex',mode:'team',step:1},busy:{codex:1},agents:{codex:true,claude:true}});
  assert.equal(alone.agents.claude.working,false);
});

test('an offline agent is not shown working, and attention still brings its agent forward',()=>{
  const busy={claude:1};
  const offline=interpret({busy,agents:{codex:true,claude:false}});
  assert.equal(offline.agents.claude.working,false);
  const asking=interpret({busy:{codex:1},agents:{codex:true,claude:true},latest:{id:5,state:'asking'},lastAgent:'codex',attention:{agent:'codex'}});
  assert.equal(asking.agents.codex.attention,true);
});

test('the stage board of another project’s task comes from its workflow and step',()=>{
  const stages=stagesFor({mode:'design',step:1});
  assert.deepEqual(stages.map(s=>[s.agent,s.stage,s.status]),[['codex','Plan','done'],['claude','Build','running']]);
});

test('the widget shares project names but never requests, titles, sessions or folders',()=>{
  const long='P'.repeat(120);
  const relayRows=[{task:7,root:5,project:'p-id',name:long,session:'s-uuid',title:'Secret request text',folder:'D:\\Private\\Game',
    agent:'claude',phase:'Running npm test in D:\\Private',stopping:false,pausing:true,mode:'design',step:1,started:1000,stepStarted:2000,helpers:2,pending:1,
    activity:[{text:'cat secrets.txt'}],assignment:'Write the private thing'},
    {task:8,name:'Other',agent:'qwen',mode:'x',step:0}];
  const rows=widgetRows(relayRows,['codex','claude']);
  assert.equal(rows.length,1,'only known agents');
  const [r]=rows;
  assert.deepEqual(Object.keys(r).sort(),['agent','helpers','id','lanes','mode','pausing','pending','phase','project','root','stage','started','step','stepStarted','stopping'].sort());
  assert.equal(r.phase,null,'free-form phase text is dropped');
  assert.equal(r.project.length,80);
  assert.equal(r.stage,'Build','the workflow stage, not the live phase text');
  assert.equal(r.helpers,2);
  const text=JSON.stringify(rows);
  for(const secret of ['Secret request','s-uuid','Private','npm test','secrets.txt','p-id'])assert.ok(!text.includes(secret),secret+' must not leave Relay');
});

test('activity labels: fixed labels and bare tool names only',()=>{
  assert.equal(safePhase('Using Bash'),'Using Bash');
  assert.equal(safePhase('Writing response'),'Writing response');
  assert.equal(safePhase('Using mcp__unreal__spawn_actor'),'Using spawn_actor');
  for(const bad of ['Using Bash: rm -rf D:\\Games','Claude Code: Read D:\\Games\\Inferno\\a.cpp · Codex: Working','Running npm test in D:\\Private','Using ../x','',null,42])
    assert.equal(safePhase(bad),null,String(bad));
});

test('Work together lanes reach the viewer with safe labels only',()=>{
  const [r]=widgetRows([{task:9,agent:'codex',mode:'together',step:1,phase:'Codex: cat D:\\Private\\x · Claude Code: Working',
    lanes:[{agent:'codex',phase:'Using Bash',state:'running',started:5,activity:[{text:'cat secret'}]},{agent:'claude',phase:'Reading D:\\Private',state:'running',started:6},{agent:'qwen',phase:'Working',state:'running'}]}],['codex','claude']);
  assert.equal(r.phase,null);
  assert.deepEqual(r.lanes,[{agent:'codex',state:'running',phase:'Using Bash',started:5},{agent:'claude',state:'running',phase:null,started:6}]);
  assert.ok(!JSON.stringify(r).includes('Private')&&!JSON.stringify(r).includes('secret'));
});
