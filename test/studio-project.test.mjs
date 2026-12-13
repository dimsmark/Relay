import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectRunning,projectWidgetState,projectCache,projectSelection} from '../public/studio-project.js';
import {agentLoad} from '../public/studio-running.js';
import {interpret} from '../public/studio-life.js';

const projects=[{id:'a',name:'Same name',folder:'private-a'},{id:'b',name:'Same name',folder:'private-b'},{id:'idle',name:'Idle'}];
const blockers=[{project:'a',name:'Same name',task:1,agent:'codex',helpers:2,mode:'codex',session:'secret-a'},
  {project:'b',name:'Same name',task:2,agent:'claude',helpers:6,mode:'claude',session:'secret-b',started:1000}];
const snapshot=id=>({project:projects.find(p=>p.id===id),projects,blockers,now:1000,agents:{codex:true,claude:true},
  settings:{codexModel:'shared-model',claudeModel:''},providerLimits:{claude:{resetAt:9999}},
  sessions:[{id:'secret-a',project_id:'a',task_state:'running'},{id:'secret-b',project_id:'b',task_state:'asking'}],
  waiting:[],asking:9,token:'SECRET',activity:'SECRET'});

test('embedded quotas preserve windows while excluding account metadata and raw errors',()=>{
  const s=snapshot('a');
  s.accountQuotas={codex:{updatedAt:1000,account:'SECRET',error:'SECRET',limits:[{label:'Weekly',usedPercent:79,resetAt:9000,token:'SECRET'},{label:'Invalid',usedPercent:null}]}};
  const view=projectWidgetState(s,'boot');
  assert.deepEqual(view.accountQuotas.codex,{updatedAt:1000,error:'Account limits unavailable',limits:[{label:'Weekly',usedPercent:79,resetAt:9000}]});
  assert.ok(!JSON.stringify(view).includes('SECRET'));
  assert.equal(view.accountQuotas.claude.limits.length,0);
});

test('same project names never combine task loads, children, attention or questions',()=>{
  const a=projectWidgetState(snapshot('a'),'boot'), b=projectWidgetState(snapshot('b'),'boot');
  assert.deepEqual(projectRunning(snapshot('a')).map(r=>r.task),[1]);
  assert.deepEqual(a.running.map(r=>[r.id,r.agent,r.helpers]),[[1,'codex',2]]);
  assert.deepEqual(b.running.map(r=>[r.id,r.agent,r.helpers]),[[2,'claude',6]]);
  assert.equal(a.asking,0);assert.equal(b.asking,1);
  assert.deepEqual(a.projects,projects.map(({id,name})=>({id,name,running:id!=='idle'})),'marked like Relay’s picker');
  assert.deepEqual(a.limits,b.limits);assert.deepEqual(a.models,b.models);
  for(const word of ['private','secret','SECRET'])assert.ok(!JSON.stringify(a).includes(word));
});

test('idle project has no active task, helpers or attention while other projects work',()=>{
  const state=projectWidgetState(snapshot('idle'),'boot');
  assert.deepEqual(state.running,[]);assert.equal(state.active,null);assert.equal(state.attention,0);assert.equal(state.asking,0);
  const intent=interpret({...state,busy:agentLoad(state.running)});
  assert.ok(Object.values(intent.agents).every(a=>!a.working));
  assert.deepEqual(projectRunning({blockers}),[],'missing identity never means aggregate');
});

test('cache separates concurrent projects, retries failures, expires entries and stays bounded',async()=>{
  let time=0;const calls=[],resolvers=new Map();
  const read=projectCache(id=>{calls.push(id);return new Promise((resolve,reject)=>resolvers.set(id,{resolve,reject}));},{now:()=>time,ttl:10,max:2});
  const a=read('a'),again=read('a'),b=read('b');assert.equal(a,again);
  await Promise.resolve();assert.deepEqual(calls,['a','b']);
  resolvers.get('b').resolve({id:'b'});resolvers.get('a').resolve({id:'a'});
  assert.deepEqual(await Promise.all([a,b]),[{id:'a'},{id:'b'}]);
  assert.deepEqual(await read('a'),{id:'a'});
  const invalid=read('invalid');await Promise.resolve();resolvers.get('invalid').reject(Object.assign(Error('missing'),{status:404}));
  await assert.rejects(invalid,{status:404});
  const retry=read('invalid');await Promise.resolve();resolvers.get('invalid').resolve({id:'invalid'});await retry;
  const evicted=read('a');await Promise.resolve();resolvers.get('a').resolve({id:'a-new'});assert.deepEqual(await evicted,{id:'a-new'});
  time=11;const expired=read('a');await Promise.resolve();resolvers.get('a').resolve({id:'a-expired'});assert.deepEqual(await expired,{id:'a-expired'});
  assert.equal(calls.filter(x=>x==='a').length,3);
});

const memoryStorage=()=>{const data=new Map();return {getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};};
test('featured picks survive project navigation but remain independent between tabs and expire with tasks',()=>{
  const storage=memoryStorage(),tab1=projectSelection(storage),tab2=projectSelection(memoryStorage());
  tab1.set('a',1);tab1.set('b',2);tab2.set('a',3);
  assert.equal(tab1.get('a',[{id:1}]),1);assert.equal(tab1.get('b',[{id:2}]),2);
  assert.equal(tab2.get('a',[{id:1},{id:3}]),3);
  assert.equal(projectSelection(storage).get('a',[{id:1}]),1);
  assert.equal(tab1.get('a',[{id:2}]),null);assert.equal(tab1.get('a',[{id:1}]),null);
  const broken=projectSelection({getItem(){throw Error();},setItem(){throw Error();},removeItem(){throw Error();}});
  broken.set('a',1);assert.equal(broken.get('a',[{id:1}]),1,'storage-disabled browsers retain choices in memory');
  assert.equal(broken.get('a',[]),null);
});
