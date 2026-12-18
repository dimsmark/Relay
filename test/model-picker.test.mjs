import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {normalizeModels,probeModels} from '../src/agents/model-catalog.mjs';
import {cleanModelOptions,compatibleOptions} from '../public/model-options.js';
import {launchArgs} from '../src/agents/agents.mjs';
import {openStore} from '../src/core/storage.mjs';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

test('catalogs retain provider names, older models, and model-specific capabilities',()=>{
  const rows=normalizeModels('claude',[{value:'opus',displayName:'Opus custom',supportedEffortLevels:['low','max','invalid'],supportsFastMode:true},{value:'old',overflow:true},{value:'default'},{value:'bad value'}]);
  assert.equal(rows.length,2);assert.equal(rows[0].name,'Opus custom');assert.deepEqual(rows[0].efforts,['low','max']);assert.equal(rows[1].more,true);
  assert.equal(normalizeModels('claude',[{value:'claude-opus-4-8',supportsFastMode:true}])[0].fast,false);
  assert.equal(normalizeModels('codex',[{model:'codex-auto-review',hidden:true},{slug:'gpt-5.6-sol',visibility:'hide',supported_reasoning_levels:[{effort:'ultra'}]}]).length,1);
});
test('discovery sends initialization only, follows Codex catalog pagination and terminates',async()=>{
  const writes=[];let killed=false;
  const launch=()=>{
    const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.kill=()=>{killed=true;};
    c.stdin.on('data',b=>{const e=JSON.parse(b);writes.push(e);queueMicrotask(()=>{
      if(e.id===1)c.stdout.write(JSON.stringify({id:1,result:{}})+'\n');
      if(e.id===2)c.stdout.write(JSON.stringify({id:2,result:{data:[{model:e.params.cursor?'second':'first'}],nextCursor:e.params.cursor?null:'next'}})+'\n');
    });});return c;
  };
  const rows=await probeModels('codex',{bin:{file:'mock',args:[]},launch});
  assert.equal(rows.length,2);assert.ok(killed);assert.ok(writes.every(e=>['initialize','initialized','model/list'].includes(e.method)));
});
test('unsupported option values are rejected and model switches clear incompatible options',()=>{
  assert.throws(()=>cleanModelOptions({effort:'anything'}));assert.throws(()=>cleanModelOptions({speed:true}));
  assert.deepEqual(compatibleOptions({effort:'ultra',speed:'fast'},{efforts:['low'],fast:false}),{effort:'',speed:'standard'});
});
test('effort and speed reach fresh and resumed CLI launches without changing access',()=>{
  for(const access of ['read','project','full']){
    const codex=launchArgs('codex',access,'gpt-test',[],null,{modelOptions:{effort:'max',speed:'fast'}});
    assert.ok(codex.includes('model_reasoning_effort="max"'));assert.ok(codex.includes('service_tier="fast"'));assert.ok(codex.includes('approval_policy="never"'));
    const claude=launchArgs('claude',access,'opus',[],null,{thread:'12345678-1234-1234-1234-123456789012',modelOptions:{effort:'xhigh',speed:'standard'}});
    assert.equal(claude[claude.indexOf('--effort')+1],'xhigh');assert.equal(claude[claude.indexOf('--settings')+1],'{"fastMode":false}');assert.ok(claude.includes('--resume'));
  }
  const resumed=launchArgs('codex','full','gpt-test',[],null,{thread:'12345678-abcd',modelOptions:{effort:'high'}});
  assert.ok(resumed.indexOf('model_reasoning_effort="high"')<resumed.indexOf('resume'));
});
test('session options persist, update queued tasks, and report effort-only changes',t=>{
  const folder=mkdtempSync(path.join(os.tmpdir(),'relay-model-test-')),db=openStore(folder,folder);t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
  const team={codex:{model:'gpt-test',options:{effort:'high',speed:'standard'}},claude:{model:'opus'}};
  const added=db.enqueue({text:'test',requestKey:'models',projectId:db.defaultProject.id,mode:'collaborate',access:'full',settings:{...db.settings(),codexOptions:{effort:'low',speed:''}},team});
  assert.equal(JSON.parse(db.task(added.task).settings).codexOptions.effort,'high');
  team.codex.options.effort='max';const result=db.saveSessionTeam(db.defaultProject.id,added.session,team);
  assert.deepEqual(result.changed,['codex']);assert.equal(JSON.parse(db.task(added.task).settings).codexOptions.effort,'max');
});
