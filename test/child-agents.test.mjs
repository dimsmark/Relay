// Child agents: parsed from real provider recordings in test/fixtures/ (see the header of each test),
// saved in child_runs, and shown as a tree under the run that started them.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createParser,childTracking} from '../src/agents/agents.mjs';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {runRecords,childTree,childStatus,runningChildren} from '../public/health.js';

const here=path.dirname(fileURLToPath(import.meta.url));
const events=name=>readFileSync(path.join(here,'fixtures',name),'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
const parse=(agent,list)=>{const p=createParser(agent);const changed=[];for(const e of list){const out=p.feed(e);if(out.children)changed.push(...[...out.children].map(c=>({...c})));}return {p,changed};};

// Recorded 2026-12-03 with Claude Code 2.1.333 (claude -p --verbose --output-format stream-json, Haiku):
// the parent started one general-purpose subagent in the background, which read a.txt ("alpha").
test('Claude: a subagent’s text stays out of the parent’s answer, and the subagent is recorded',()=>{
  const {p,changed}=parse('claude',events('claude-subagent.jsonl'));
  // Before child tracking, "alpha" (the subagent's own reply) was appended to the parent's answer.
  assert.equal(p.state.answer.split('\n\n').length,2,p.state.answer);
  assert.match(p.state.answer,/^The subagent is running in the background/);
  assert.ok(!p.state.answer.split('\n\n').includes('alpha'),p.state.answer);
  assert.match(p.state.answer,/Subagent said: alpha$/);
  const kids=p.children();
  assert.equal(kids.length,1);
  const [c]=kids;
  assert.equal(c.ref,'toolu_01FfdDx4dEYmST9znqSHPUSL');
  assert.equal(c.task,'a6c2a3b099e10e051');
  assert.deepEqual([c.label,c.assignment,c.depth,c.parent],['general-purpose','Read a.txt contents',1,null]);
  assert.deepEqual([c.model,c.modelSource],['claude-haiku-5-5','reported']);
  assert.equal(c.state,'done');
  assert.ok(c.finished>=c.started,'finished on Relay’s clock');
  // The recording's rate_limit_event says "allowed": not a usage limit.
  assert.equal(p.state.limit,null);
  assert.equal(p.state.providerError,'');
  assert.ok(c.lastOutput>0);
  // Changes were reported as they happened, ending with the finished state.
  assert.ok(changed.length>=3);
  assert.equal(changed[0].state,'running');
  assert.equal(changed.at(-1).state,'done');
  // The subagent's Read is shown in the live log, labelled as the child's.
  assert.deepEqual(p.evidence(),{files:[],checks:[]});
  assert.equal(p.state.open.size,0,'no open tool call is left behind');
});

test('Claude: the subagent’s tool calls appear in the activity log under its name',()=>{
  const p=createParser('claude'),log=[];
  for(const e of events('claude-subagent.jsonl'))for(const a of p.feed(e).activity||[])log.push(a.text);
  assert.ok(log.some(t=>t.startsWith('Started child agent: Read a.txt contents')),log.join('\n'));
  assert.ok(log.some(t=>/^↳ general-purpose: Read .*a\.txt$/.test(t)),log.join('\n'));
});

// Recorded 2026-12-03 with codex-cli 0.155.1 (codex exec --json, gpt-6-astra): Codex said it would start
// a child agent, then that the child failed to start. Its JSON stream has no event for the attempt.
test('Codex: the stream reports no child agents, so runs are marked as telemetry unavailable',()=>{
  const {p}=parse('codex',events('codex-subagent.jsonl'));
  assert.deepEqual(p.children(),[]);
  assert.match(p.state.answer,/Child said:/);
  assert.equal(childTracking.codex,0);
  assert.equal(childTracking.claude,1);
  assert.deepEqual(childStatus({id:1,tracking:0},[]),{kind:'unavailable',count:0,running:0});
  assert.deepEqual(childStatus({id:1,tracking:1},[]),{kind:'none',count:0,running:0});
  assert.deepEqual(childStatus({id:1,tracking:null},[]),{kind:'unrecorded',count:0,running:0});
});

// Nested delegation was not in the recording (the subagent started nothing). These events copy the
// recorded shapes: a child's own Agent tool_use carries its parent_tool_use_id.
test('nested children link to the child that started them; a finished child stays finished',()=>{
  const p=createParser('claude');
  const at=(o)=>p.feed(o);
  at({type:'assistant',message:{model:'m-parent',content:[{type:'tool_use',id:'A',name:'Agent',input:{subagent_type:'planner',description:'Plan it'}}]}});
  at({type:'system',subtype:'task_started',task_id:'ta',tool_use_id:'A',description:'Plan it',subagent_type:'planner',spawn_depth:1});
  at({type:'assistant',parent_tool_use_id:'A',message:{model:'m-child',content:[{type:'text',text:'child thinking'},{type:'tool_use',id:'B',name:'Agent',input:{subagent_type:'reader',description:'Read files'}}]}});
  at({type:'system',subtype:'task_started',task_id:'tb',tool_use_id:'B',description:'Read files',subagent_type:'reader',spawn_depth:2});
  at({type:'assistant',parent_tool_use_id:'B',message:{model:'m-grandchild',content:[{type:'text',text:'grandchild text'}]}});
  at({type:'system',subtype:'task_notification',task_id:'tb',tool_use_id:'B',status:'failed'});
  at({type:'system',subtype:'task_progress',task_id:'tb',tool_use_id:'B'});
  at({type:'system',subtype:'task_updated',task_id:'ta',patch:{status:'completed',end_time:5}});
  at({type:'assistant',message:{content:[{type:'text',text:'Parent done.'}]}});
  assert.equal(p.state.answer,'Parent done.');
  const byRef=Object.fromEntries(p.children().map(c=>[c.ref,c]));
  assert.deepEqual([byRef.A.parent,byRef.B.parent],[null,'A']);
  assert.deepEqual([byRef.A.model,byRef.B.model],['m-child','m-grandchild']);
  assert.deepEqual([byRef.A.state,byRef.B.state],['done','error']);
  assert.ok(byRef.A.finished>=byRef.A.started);
  assert.equal(byRef.B.depth,2);
  const tree=childTree(p.children().map((c,i)=>({...c,id:i,message:9})),9);
  assert.deepEqual(tree.map(c=>[c.ref,c.kids.map(k=>k.ref)]),[['A',['B']]]);
});

test('child tree: missing parents and cycles fall back to the top level; counts and running children',()=>{
  const kids=[{id:1,message:5,ref:'a',parent:null,state:'done'},{id:2,message:5,ref:'b',parent:'gone',state:'running'},
    {id:3,message:5,ref:'c',parent:'d',state:'running'},{id:4,message:5,ref:'d',parent:'c',state:'done'},{id:5,message:6,ref:'x',parent:null,state:'running'}];
  const tree=childTree(kids,5);
  assert.deepEqual(tree.map(c=>c.ref).sort(),['a','b','c','d']);
  assert.deepEqual(childStatus({id:5},kids),{kind:'tracked',count:4,running:2});
  assert.equal(runningChildren(kids,[5]),2);
  assert.equal(runningChildren(kids,[5,6]),3);
});

test('child records: saved with their turn, closed with it, interrupted by a restart, never transcript messages',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'relay-children-'));
  let store=openStore(dir,dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const session=store.begin(null,'Delegate','claude',true,dir);
  const job={session,mode:'claude',edits:true,settings:{...store.settings(),claudeModel:'opus-x'},ctrl:new AbortController()};
  const saves=[];
  const real=store.saveChild;store.saveChild=(m,c)=>{saves.push(c.state+':'+c.ref);return real(m,c);};
  const adapter=async x=>{
    const base={ref:'k1',parent:null,task:'t1',label:'general-purpose',assignment:'Look around',model:null,modelSource:null,state:'running',detail:null,depth:1,started:1000,finished:null,lastOutput:null};
    x.onChildren([base]);
    // Only newer output: throttled to one save per 5 s.
    x.onChildren([{...base,lastOutput:1100}]);x.onChildren([{...base,lastOutput:1200}]);
    // A model arriving is saved at once, as is the end.
    x.onChildren([{...base,model:'haiku-x',modelSource:'reported',lastOutput:1300}]);
    x.onChildren([{...base,model:'haiku-x',modelSource:'reported',state:'done',finished:1400}]);
    x.onChildren([{...base,ref:'k2',assignment:'Still going'}]);
    return 'Parent reply';
  };
  await runTask(store,job,{claude:adapter,codex:adapter});
  assert.deepEqual(saves,['running:k1','running:k1','done:k1','running:k2']);
  const msgs=store.messages(session);
  assert.deepEqual(msgs.map(m=>m.author),['user','claude'],'children never become messages');
  const turn=msgs[1];
  assert.equal(turn.child_tracking,1);
  let kids=store.childRuns(session);
  assert.deepEqual(kids.map(k=>[k.ref,k.state,k.model,k.model_source]),[['k1','done','haiku-x','reported'],['k2','interrupted',null,null]]);
  assert.match(kids[1].detail,/parent turn ended/);
  // A late update can't reopen a finished child.
  store.saveChild(turn.id,{ref:'k1',state:'running'});
  assert.equal(store.childRuns(session)[0].state,'done');
  // A child still running when Relay closes is interrupted on the next start.
  const live=store.startAgent(session,'claude','claude',true,null,'project','Build');
  store.configureRun(live,'opus',1);
  store.saveChild(live,{ref:'k3',state:'running',started:2000,label:'worker'});
  store.close();store=openStore(dir,dir);
  kids=store.childRuns(session);
  const k3=kids.find(k=>k.ref==='k3');
  assert.equal(k3.state,'interrupted');assert.match(k3.detail,/Relay closed/);
  assert.equal(k3.message,live);
  // Health records carry the tracking flag so the app can tell "none" from "not reported".
  assert.deepEqual(runRecords(store.messages(session)).map(r=>[r.id,r.tracking]),[[turn.id,1],[live,1]]);
});
