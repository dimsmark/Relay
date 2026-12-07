import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {command,configureAgentPaths,validateAgentPath,checkAgent,authState,probe} from '../agent-setup.mjs';
import {runAgent} from '../agents.mjs';

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'relay setup ü '));
  t.after(async()=>{configureAgentPaths(()=>({}));await fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const make=async(name,code)=>{
    const file=path.join(dir,name+(process.platform==='win32'?'.cmd':''));
    if(process.platform==='win32'){
      await fs.writeFile(path.join(dir,name+'.mjs'),code);
      await fs.writeFile(file,'@node "%~dp0\\'+name+'.mjs" %*');
    }else{await fs.writeFile(file,'#!/usr/bin/env node\n'+code);await fs.chmod(file,0o755);}
    return file;
  };
  return {dir,make};
}
const result=(stdout='',code=0,stderr='')=>({stdout,stderr,code});

test('discovery uses PATH then known install folders and rejects a stale override',async t=>{
  const f=await fixture(t),file=await f.make('codex','');
  const env={PATH:f.dir,USERPROFILE:f.dir,HOME:f.dir};
  assert.equal(command('codex',{env,paths:{}}).path,file);
  assert.equal(command('codex',{env,paths:{codex:path.join(f.dir,'gone.exe')}}),null);
  await fs.mkdir(path.join(f.dir,'.local','bin'),{recursive:true});
  const destination=path.join(f.dir,'.local','bin',path.basename(file));
  await fs.copyFile(file,destination);
  if(process.platform==='win32')await fs.copyFile(path.join(f.dir,'codex.mjs'),path.join(f.dir,'.local','bin','codex.mjs'));
  assert.equal(command('codex',{env:{...env,PATH:''},paths:{}}).path,destination);
  assert.equal(command('codex',{env:{...env,PATH:'.'},paths:{}}).path,destination);
});

test('saved paths validate without execution and never accept arguments or relative paths',async t=>{
  const f=await fixture(t),file=await f.make('selected','throw Error("must not run");');
  assert.equal(validateAgentPath('claude',' '+file+' '),file);
  assert.equal(validateAgentPath('codex',''),'');
  for(const value of ['codex',file+' --flag','bad\npath',null])assert.throws(()=>validateAgentPath('codex',value));
  assert.throws(()=>validateAgentPath('other',file));
});

test('auth statuses distinguish credentials, network failure, timeout and unknown CLI output',()=>{
  assert.equal(authState('codex',result('',0,'Logged in using ChatGPT')),'ready');
  assert.equal(authState('codex',result('Not logged in',1)),'signin');
  assert.equal(authState('codex',result('Not logged in',0)),'signin');
  assert.equal(authState('codex',result('ENOTFOUND',1)),'offline');
  assert.equal(authState('codex',{...result(),timeout:true}),'timeout');
  assert.equal(authState('codex',result('unexpected help',0)),'unknown');
  assert.equal(authState('claude',result('{"loggedIn":false}',1)),'signin');
  assert.equal(authState('claude',result('{"loggedIn":true}',0)),'ready');
  assert.equal(authState('claude',result('Unknown command',1)),'error');
});

test('checks reuse one resolved command and do not return raw auth or version output',async()=>{
  for(const agent of ['codex','claude']){
    let resolutions=0;const calls=[],bin={path:'chosen',file:'chosen',args:[]};
    const checked=await checkAgent(agent,{resolve:()=>{resolutions++;return bin;},run:async(b,args)=>{
      assert.equal(b,bin);calls.push(args);
      return args[0]==='--version'?result('private-email@example.com 1.2.3'):result(agent==='codex'?'Logged in using API key secret-key':'{"loggedIn":true,"email":"private@example.com"}');
    }});
    assert.equal(resolutions,1);assert.equal(checked.status,'ready');assert.equal(checked.version,'1.2.3');
    assert.deepEqual(calls,[['--version'],agent==='codex'?['login','status']:['auth','status']]);
    assert.doesNotMatch(JSON.stringify(checked),/secret|@/);
  }
});

test('missing and failed version checks never attempt sign-in probes',async()=>{
  assert.equal((await checkAgent('codex',{resolve:()=>null,run:()=>assert.fail()})).status,'missing');
  let count=0;
  assert.equal((await checkAgent('codex',{resolve:()=>({}),run:async()=>{count++;return result('',1);}})).status,'error');
  assert.equal(count,1);
});

test('real probe and actual agent launcher use the saved executable with spaces',async t=>{
  const f=await fixture(t),marker=path.join(f.dir,'marker.txt');
  const file=await f.make('custom agent',`import fs from 'node:fs';
if(process.argv.includes('--version'))console.log('codex-cli 1.2.3');
else if(process.argv.includes('status'))console.error('Logged in using ChatGPT');
else {let prompt='';for await(const c of process.stdin)prompt+=c;fs.writeFileSync(${JSON.stringify(marker)},prompt);console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'selected executable ran'}}));}`);
  configureAgentPaths(()=>({codex:file}));
  const check=await checkAgent('codex');assert.equal(check.status,'ready');assert.equal(check.path,file);
  const output=await runAgent({agent:'codex',access:'read',folder:f.dir,prompt:'fixture only',signal:new AbortController().signal,onUpdate:()=>{},onUsage:()=>{}});
  assert.match(JSON.stringify(output),/selected executable ran/);
  assert.match(await fs.readFile(marker,'utf8'),/fixture only/);
});

test('probe terminates a stalled process and reports timeout separately',async()=>{
  const checked=await probe({file:process.execPath,args:[],path:process.execPath},['-e','setInterval(()=>{},1000)'],{timeout:150});
  assert.equal(checked.timeout,true);
});

test('desktop leaves model selection to CLI, while browser keeps its established default',()=>{
  const script="import {launchArgs,defaultCodexModel} from './agents.mjs';console.log(JSON.stringify({model:defaultCodexModel,args:launchArgs('codex','read','')}));";
  for(const desktop of ['0','1']){
    const r=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:process.cwd(),encoding:'utf8',windowsHide:true,env:{...process.env,RELAY_DESKTOP_HOST:desktop,RELAY_CODEX_MODEL:''}});
    assert.equal(r.status,0,r.stderr);const parsed=JSON.parse(r.stdout);
    assert.equal(parsed.args.includes('--model'),desktop==='0');assert.equal(parsed.model,desktop==='1'?'':'gpt-6-astra');
  }
});
