import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../src/core/storage.mjs';
import {measuredCalls,invocationMeter,diagnosticsStore} from '../src/core/metrics.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {diagnosticsHTML} from '../public/usage-diagnostics.js';

const usage=n=>({input:n,read:2,write:0,output:3,cost:null,model:'fixture'});
function fixture(t){const dir=mkdtempSync(path.join(tmpdir(),'relay-usage-'));const store=openStore(dir,dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const session=store.begin(null,'Secret requirement','codex',true,dir);
  const id=store.startAgent(session,'codex','codex',true,null,'project','Answer',null,0);
  return {dir,store,session,id,read:()=>store.usageDiagnostics(store.defaultProject.id)};
}
test('invocation snapshots replace themselves and response repairs add rather than overwrite',async t=>{
  const f=fixture(t),call=measuredCalls(f.store,f.id,null,{stage:'Answer'});
  const options={prompt:'Secret prompt',signal:new AbortController().signal};
  await call(async o=>{o.onUsage(usage(80));o.onUsage(usage(100));return 'First reply';},options);
  await call(async o=>{o.onUsage(usage(40));return 'Fixed reply';},options);
  assert.equal(f.store.messages(f.session).at(-1).input,140);
  const data=f.read();assert.equal(data.summary.calls,2);assert.equal(data.summary.retries,1);
  assert.deepEqual(data.calls.map(c=>c.usage.input),[40,100]);
  assert.doesNotMatch(JSON.stringify(data),/Secret prompt|Secret requirement|First reply|Fixed reply/);
});
test('interrupted usage remains recorded and unreported calls stay unknown across reopen',async t=>{
  const f=fixture(t),call=measuredCalls(f.store,f.id,null),ctrl=new AbortController();
  await assert.rejects(call(async o=>{o.onUsage(usage(20));o.onUpdate('Partial work','Working');ctrl.abort();throw Error('stop');},{prompt:'private',signal:ctrl.signal}));
  await assert.rejects(call(async()=>{throw Error('provider failed');},{prompt:'private',signal:new AbortController().signal}));
  const data=f.read();assert.equal(data.summary.unknown,1);assert.equal(data.summary.interruptions,1);
  assert.equal(f.store.messages(f.session).at(-1).input,20);
  assert.equal(data.calls[1].visibleChars,12);
});
test('Claude step IDs deduplicate and resumed cumulative totals are never charged again',()=>{
  const step={type:'assistant',message:{id:'a',model:'claude',usage:{input_tokens:10,output_tokens:3,cache_read_input_tokens:8}}};
  const read=invocationMeter('claude',{resumed:true});
  assert.equal(read(step).input,10);assert.equal(read(step).input,10);
  read({...step,message:{...step.message,id:'b'}});
  const total=read({type:'result',total_cost_usd:900,usage:{input_tokens:999999,output_tokens:9999}});
  assert.equal(total.input,20);assert.equal(total.cost,null);assert.equal(total.partial,true);
  assert.equal(invocationMeter('claude',{resumed:true})({type:'result',usage:{input_tokens:999}}),null);
  const fresh=invocationMeter('claude');fresh(step);
  assert.equal(fresh({type:'result',usage:{input_tokens:80,output_tokens:12}}).input,80);
});
test('actual malformed handoff repair totals all invocations without making provider calls',async t=>{
  const f=fixture(t);let calls=0;
  const queued=f.store.enqueue({text:'Check work',requestKey:'repair',projectId:f.store.defaultProject.id,mode:'team',access:'read',settings:f.store.settings()});
  await createQueue(f.store,job=>runTask(f.store,job,{codex:async()=> '## Goal\nCheck work.',claude:async o=>{
    o.onUsage(usage(++calls===1?100:40));if(calls===1)return 'bad';job.pauseRequested=true;return '## Objections\nNone';
  }})).drain();
  const claude=f.store.messages(queued.session).find(m=>m.author==='claude');
  assert.equal(calls,2);assert.equal(claude.input,140);
});
test('retention is bounded and restart marks unfinished diagnostics interrupted',t=>{
  const f=fixture(t),raw=new DatabaseSync(path.join(f.dir,'relay.sqlite'));
  const id=f.store.startInvocation(f.id,{promptChars:10});
  raw.prepare('UPDATE usage_invocations SET created=? WHERE id=?').run(Date.now()-31*86400000,id);
  const restarted=diagnosticsStore(raw);
  assert.equal(restarted.usageDiagnostics(f.store.defaultProject.id).summary.calls,0);
  f.store.startInvocation(f.id,{promptChars:10});
  const rows=diagnosticsStore(raw).usageDiagnostics(f.store.defaultProject.id).calls;
  assert.equal(rows[0].outcome,'interrupted');assert.equal(rows[0].usage,undefined);
  assert.equal(f.store.usageDiagnostics('unrelated-project').summary.calls,0);
  raw.close();
});
test('diagnostic view labels missing usage, partial totals and escapes provider fields',()=>{
  const html=diagnosticsHTML({summary:{calls:2,unknown:1,partial:1},calls:[{agent:'<script>',stage:'Answer',reason:'stage',outcome:'done',usage:null},{agent:'claude',stage:'Answer',usage:{input:4,partial:true}}]});
  assert.match(html,/Unknown/);assert.match(html,/partial/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);
});
