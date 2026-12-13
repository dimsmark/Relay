import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { dotsPayload, serializeDotsStatus, projectDotsPreview } from '../src/content/dots-export.mjs';
import { openStore } from '../src/core/storage.mjs';

const now = Date.UTC(2026, 11, 3, 12);
const secret = 'SECRET-sk-token-D:/Private/Project-message.txt';

test('Dots exports an exact allowlisted shape without reading unrelated fields', () => {
  const hidden = {get text() {throw Error('must not read text');}, get path() {throw Error('must not read path');}};
  const run = Object.assign(Object.create(hidden), {agent:'codex', state:'running', stage:'Build', helpers:2,
    prompt:secret, model:secret, activity:secret, credentials:secret, toJSON:()=>secret});
  const task = Object.assign(Object.create(hidden), {id:secret, state:'running', executions:[run], name:secret});
  assert.deepEqual(dotsPayload({tasks:[task], updatedAt:now, token:secret}), {
    schema:'relay.dots-status.v1', updatedAt:'2026-12-03T12:00:00.000Z', tasks:[{
      id:'task-1', state:'running', executions:[{agent:'codex',state:'running',phase:'coding',helpers:2}],
    }],
  });
  assert.ok(!serializeDotsStatus({tasks:[task],updatedAt:now}).includes(secret));
});

test('Dots maps unknown text to constants and rejects unsupported agents and coercions', () => {
  const payload=dotsPayload({updatedAt:secret,tasks:[{state:secret,executions:[
    {agent:secret,state:'running',stage:'Build'},
    {agent:'codex',state:secret,stage:secret,helpers:secret},
    {agent:'claude',state:'running',stage:'__proto__',helpers:{toString:()=>secret}},
  ]}]});
  assert.equal(payload.updatedAt,null);
  assert.equal(payload.tasks[0].state,'unknown');
  assert.deepEqual(payload.tasks[0].executions,[
    {agent:'codex',state:'unknown',phase:'unknown',helpers:0},
    {agent:'claude',state:'running',phase:'unknown',helpers:0},
  ]);
  assert.ok(!JSON.stringify(payload).includes(secret));
});

test('Dots bounds counts and tasks, hides helpers on finished turns, and handles empty input', () => {
  for(const helpers of [-1,1.5,NaN,Infinity,'3',null])
    assert.equal(dotsPayload({tasks:[{executions:[{agent:'codex',state:'running',helpers}]}]}).tasks[0].executions[0].helpers,0);
  const input={state:'done',executions:[{agent:'codex',state:'done',stage:'Cross-review',helpers:4},
    {agent:'claude',state:'running',stage:'Investigate',helpers:1000}]};
  const result=dotsPayload({tasks:Array(30).fill(input),updatedAt:Infinity});
  assert.equal(result.tasks.length,20);assert.equal(result.tasks.at(-1).id,'task-20');
  assert.deepEqual(result.tasks[0].executions.map(r=>[r.phase,r.helpers]),[['reviewing',0],['investigating',999]]);
  assert.deepEqual(dotsPayload(),{schema:'relay.dots-status.v1',updatedAt:null,tasks:[]});
  assert.equal(dotsPayload({tasks:null}).tasks.length,0);
});

test('task aliases do not encode stored identifiers and serialization is deterministic', () => {
  const a={tasks:[{id:secret,state:'done',executions:[]}],updatedAt:now};
  assert.equal(serializeDotsStatus(a),serializeDotsStatus({...a,tasks:[{...a.tasks[0],id:999999}]}));
  assert.equal(serializeDotsStatus(a),serializeDotsStatus(a));
});

test('project preview includes both lanes and side questions, latest turns and confirmed helpers only', () => {
  const store={
    sessions:project=>{assert.equal(project,'selected');return [{id:'s1'},{id:'s2'}];},
    tasks:session=>session==='s1'?[{id:80,session,state:'running',mode:'pair'}]:[{id:81,session,state:'done',side:true}],
    messages:session=>session==='s1'?[
      {id:1,task:80,author:'codex',step:0,stage:'Investigate',state:'done',text:secret},
      {id:2,task:80,author:'codex',step:2,stage:'Build',state:'running',text:secret},
      {id:3,task:80,author:'claude',step:2,stage:'Build',state:'held',detail:secret},
      {id:4,task:80,author:'user',step:2,stage:secret,state:'done'},
    ]:[{id:5,task:81,author:'codex',step:0,stage:'Answer',state:'done',text:secret}],
    childRuns:()=>[{message:2,state:'running',assignment:secret},{message:2,state:'done'},
      {message:1,state:'running'},{message:3,state:'running'}],
  };
  const result=JSON.parse(projectDotsPreview(store,'selected',now));
  assert.deepEqual(result.tasks,[
    {id:'task-1',state:'done',executions:[{agent:'codex',state:'done',phase:'answering',helpers:0}]},
    {id:'task-2',state:'running',executions:[{agent:'codex',state:'running',phase:'coding',helpers:1},
      {agent:'claude',state:'held',phase:'coding',helpers:0}]},
  ]);
});

test('queued lanes come from built-in routes and unknown routes disclose no text', () => {
  const store={sessions:()=>[{id:1}],tasks:()=>[
    {id:1,session:1,state:'queued',mode:'pair',start_step:0},
    {id:2,session:1,state:'queued',mode:secret,start_step:0},
  ],messages:()=>[],childRuns:()=>[]};
  const result=JSON.parse(projectDotsPreview(store,1,now));
  assert.deepEqual(result.tasks[0].executions,[]);
  assert.deepEqual(result.tasks[1].executions.map(r=>[r.agent,r.state,r.phase]),
    [['codex','queued','investigating'],['claude','queued','investigating']]);
});

test('live pair lanes report queued and stopped states without leaking live phase text', () => {
  const store={sessions:()=>[{id:1}],tasks:()=>[{id:50,session:1,state:'running',mode:'pair'}],
    messages:()=>[{id:2,task:50,author:'codex',step:0,state:'done',stage:'Investigate'}],childRuns:()=>[]};
  const running=[{id:50,projectId:'p',step:2,phase:secret,lanes:{
    codex:{state:'queued',phase:secret},claude:{state:'stopped',phase:secret},
  }}];
  const text=projectDotsPreview(store,'p',now,running);
  assert.ok(!text.includes(secret));
  assert.deepEqual(JSON.parse(text).tasks[0].executions,[
    {agent:'codex',state:'queued',phase:'coding',helpers:0},
    {agent:'claude',state:'stopped',phase:'coding',helpers:0},
  ]);
});

test('local HTTP preview is project-scoped, read-only, no-store and rejects foreign origins', {timeout:20000}, async t => {
  const dir=mkdtempSync(path.join(tmpdir(),'relay-dots-test-'));
  const root=fileURLToPath(new URL('..',import.meta.url));
  const store=openStore(dir,root), project=store.defaultProject;
  // Completed fixture only: the server must never launch a real agent for this test.
  const queued=store.enqueue({requestKey:'dots-fixture',projectId:project.id,text:secret,mode:'codex',access:'read',settings:{}});
  store.claimNext();
  const message=store.startAgent(queued.session,'codex','codex',false,null,'read','Answer',queued.task,0);
  store.finish(message,'done',secret,secret);store.finishTask(queued.task,'done');store.close();
  const env={...process.env,RELAY_PORT:'4431',RELAY_DATA_DIR:dir};delete env.STUDIO_WIDGET_PORT;
  const child=spawn(process.execPath,['server.mjs'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let log='';child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);
  t.after(async()=>{
    if(child.exitCode===null){const ended=new Promise(resolve=>child.once('exit',resolve));child.kill();await ended;}
    const resolved=path.resolve(dir);
    assert.ok(resolved.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(resolved).startsWith('relay-dots-test-'));
    rmSync(resolved,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:4431';
  for(let attempt=0;;attempt++){
    if(child.exitCode!==null)throw Error(log);
    try{const r=await fetch(base+'/api/studio-instance');if(r.ok)break;}catch{}
    if(attempt===80)throw Error('Server startup timed out: '+log);
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  const url=base+'/api/dots-preview?project='+project.id;
  const response=await fetch(url), body=await response.json();
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'),null);
  assert.deepEqual(Object.keys(body),['text']);assert.ok(!body.text.includes(secret));
  const sample=JSON.parse(body.text);assert.equal(sample.tasks.length,1);
  assert.equal(sample.tasks[0].executions[0].phase,'answering');
  assert.equal((await fetch(url,{headers:{Origin:'https://untrusted.example'}})).status,403);
  assert.equal((await fetch(base+'/api/dots-preview?project=missing')).status,404);
  assert.equal((await fetch(base+'/api/dots-preview?project=')).status,404);
  // No project selected yet (the browser sends no ?project= before its first state load): the default project's sample.
  const fallback=await fetch(base+'/api/dots-preview');
  assert.equal(fallback.status,200);assert.equal(fallback.headers.get('cache-control'),'no-store');
  const fallbackSample=JSON.parse((await fallback.json()).text);
  assert.equal(fallbackSample.tasks.length,1);assert.equal(fallbackSample.tasks[0].executions[0].phase,'answering');
  assert.equal((await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
});

test('server.mjs loads the Dots serializer only inside its route', () => {
  const source=readFileSync(fileURLToPath(new URL('../server.mjs',import.meta.url)),'utf8');
  assert.doesNotMatch(source,/^import[^\n]*dots-export/m);
  assert.match(source,/dots:'\.\/src\/content\/dots-export\.mjs'/);
  assert.match(source,/await import\(browserModules\.dots\)\.catch\(/);
});
