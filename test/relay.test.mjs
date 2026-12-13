import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/storage.mjs';
import { meter, estimate } from '../src/core/metrics.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { buildPrompt, route } from '../src/agents/agents.mjs';

function fixture(t,mode='relay'){
  const dir=mkdtempSync(path.join(tmpdir(),'relay-unit-'));
  const store=openStore(dir,dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const session=store.begin(null,'Original requirements',mode,true,dir);
  return {store,job:{session,mode,edits:true,settings:store.settings(),ctrl:new AbortController()}};
}
test('Codex cached input is counted once, and estimates use the selected rate card',()=>{
  const usage=meter('codex',{type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:80,output_tokens:12}});
  assert.equal(usage.input,20);
  assert.equal(estimate(usage,{input:2,read:.2,write:3,output:10}),176/1e6);
  assert.equal(estimate(usage,null),null);
});
test('Claude multi-model results are summed once and preserve the reported price',()=>{
  const e={type:'result',usage:{input_tokens:999},total_cost_usd:.035,modelUsage:{a:{inputTokens:4,cacheReadInputTokens:8,cacheCreationInputTokens:2,outputTokens:3},b:{inputTokens:6,outputTokens:5}}};
  assert.deepEqual(meter('claude',e),{input:10,read:8,write:2,output:8,cost:.035,model:'a, b'});
  assert.equal(meter('claude',{type:'result',is_error:true}),null);
});
for(const mode of ['relay','design','review']){
  test(mode+' forwards the user request, permissions and handoff in order',async t=>{
    const {store,job}=fixture(t,mode),seen=[];
    const adapter=async x=>{
      const i=seen.length;seen.push(x.agent);
      assert.match(x.prompt,/Original requirements/);
      assert.equal(x.edits,x.agent==='claude');
      if(i>0)assert.ok(x.prompt.includes('response-from-'+seen[i-1]));
      if(i===2)assert.ok(!x.prompt.includes('response-from-'+seen[0]));
      x.onUsage({input:10,read:0,write:0,output:7,cost:null,model:x.agent});
      return 'response-from-'+x.agent;
    };
    await runTask(store,job,{codex:adapter,claude:adapter});
    assert.equal(seen.length,2);
    assert.deepEqual(seen,route(mode));
    const messages=store.messages(job.session);
    assert.ok(messages.every(m=>m.state==='done'),JSON.stringify(messages));
    assert.equal(store.analytics(7).reduce((n,r)=>n+r.metered,0),seen.length);
  });
}
test('cancelled and failed stages stop the handoff, retaining reported usage and partial text',async t=>{
  for(const canceled of [true,false]){
    const {store,job}=fixture(t);
    await runTask(store,job,{codex:async x=>{
      x.onUpdate('partial','Working');
      if(canceled)job.ctrl.abort();
      throw Error('quota reached');
    }});
    const records=store.messages(job.session);
    assert.equal(records.length,2);
    assert.equal(records[1].state,canceled?'stopped':'error');
    assert.equal(records[1].text,'partial');
    assert.equal(store.analytics(7)[0].metered,0);
  }
});
test('SQLite records survive restart, interrupted turns remain unpriced, estimates stay fixed',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'relay-recovery-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let store=openStore(dir,dir);
  const session=store.begin(null,'Test','codex',false,dir);
  const rates={input:5,read:0,write:0,output:12};
  const id=store.startAgent(session,'codex','codex',false,rates);
  store.recordUsage(id,{input:1000000,read:0,write:0,output:0,cost:null,model:null},rates);
  store.finish(id,'done','Done',null);
  store.startAgent(session,'codex','codex',false,null);
  store.close();store=openStore(dir,dir);
  try{
    assert.equal(store.messages(session).at(-1).state,'interrupted');
    const [day]=store.analytics(7);
    assert.equal(day.runs,2);assert.equal(day.priced,1);assert.equal(day.estimated,5);
  }finally{store.close();}
});
test('a large preceding answer cannot displace the user request',()=>{
  const text=buildPrompt('claude',[{author:'user',state:'done',text:'Keep this constraint.'},{author:'codex',state:'done',text:'x'.repeat(200000)}],true,false);
  assert.ok(text.includes('Keep this constraint.'));
  assert.ok(text.length<100000,String(text.length));
});

