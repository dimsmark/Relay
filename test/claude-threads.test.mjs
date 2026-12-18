import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,chmodSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {launchArgs,runAgent} from '../src/agents/agents.mjs';
import {configureAgentPaths} from '../src/agents/agent-setup.mjs';
import {agentContextHTML} from '../public/agent-context.js';

test('Claude launch arguments separate fresh, persisted, resumed and imported sessions',()=>{
  const id=randomUUID();
  assert(launchArgs('claude','full','sonnet').includes('--no-session-persistence'));
  const first=launchArgs('claude','full','sonnet',[],null,{persist:true});
  assert(!first.includes('--no-session-persistence'));assert(!first.includes('--resume'));
  const next=launchArgs('claude','full','sonnet',[],null,{persist:true,thread:id});
  assert.equal(next[next.indexOf('--resume')+1],id);assert(!next.includes('--fork-session'));
  assert.throws(()=>launchArgs('claude','full','sonnet',[],null,{thread:'bad id'}),/Invalid Claude/);
  const imported=launchArgs('claude','full','sonnet',[],{ready:false,archive:'old.jsonl',native_id:id});
  assert(imported.includes('--fork-session'));assert.equal(imported[imported.indexOf('--session-id')+1],id);
});

test('Claude context control identifies its own reset target',()=>{
  const html=agentContextHTML({agent:'claude',thread:{active:true,turns:3},session:'s',enabled:true});
  assert.match(html,/Claude Code context/);assert.match(html,/data-context-agent="claude"/);assert.doesNotMatch(html,/Codex/);
});

test('real launcher validates Claude session identity and never recounts resumed result totals',async t=>{
  const folder=mkdtempSync(path.join(os.tmpdir(),'relay-fakeclaude-')),log=path.join(folder,'calls.jsonl'),script=path.join(folder,'fake-claude.mjs');
  t.after(()=>{configureAgentPaths(()=>({}));rmSync(folder,{recursive:true,force:true});});
  writeFileSync(script,`#!/usr/bin/env node
import {appendFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const args=process.argv.slice(2);appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
let prompt='';process.stdin.on('data',d=>prompt+=d);process.stdin.on('end',()=>{
  const at=args.indexOf('--resume'),id=prompt==='mismatch'?randomUUID():at<0?randomUUID():args[at+1];
  const events=[...(prompt==='missing-init'?[]:[{type:'system',subtype:'init',session_id:id}]),
    {type:'assistant',message:{id:'step',model:'sonnet',content:[{type:'text',text:'done'}],usage:{input_tokens:10,cache_read_input_tokens:20,cache_creation_input_tokens:0,output_tokens:3}}},
    {type:'result',subtype:'success',result:'done',usage:{input_tokens:at<0?10:9999,cache_read_input_tokens:20,cache_creation_input_tokens:0,output_tokens:3},total_cost_usd:9}];
  for(const e of events)console.log(JSON.stringify(e));
});`);
  let program=script;
  if(process.platform==='win32'){program=path.join(folder,'claude.cmd');writeFileSync(program,'@node "%~dp0\\fake-claude.mjs" %*\r\n');}
  else chmodSync(script,0o755);
  configureAgentPaths(()=>({claude:program}));
  const call=async(thread,prompt='hello')=>{
    const observed={usage:[],id:null};
    observed.text=await runAgent({agent:'claude',model:'sonnet',access:'full',folder,prompt,thread,signal:new AbortController().signal,
      onThread:id=>observed.id=id,onUsage:u=>observed.usage.push(u),onUpdate(){}});
    return observed;
  };
  const first=await call({id:null}),next=await call({id:first.id});
  assert.equal(next.id,first.id);assert.equal(next.text,'done');assert.equal(next.usage.at(-1).input,10);assert.equal(next.usage.at(-1).partial,true);
  const args=readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
  assert(!args[0].includes('--no-session-persistence'));assert.equal(args[1][args[1].indexOf('--resume')+1],first.id);
  await assert.rejects(call({id:first.id},'mismatch'),/unexpected session ID/);
  await assert.rejects(call({id:null},'missing-init'),/did not confirm/);
});
