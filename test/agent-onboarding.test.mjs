import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {agentGuide,toolInventory,checkTools} from '../src/agents/agent-onboarding.mjs';

test('guides contain official native installs and use only the selected executable',()=>{
  for(const agent of ['codex','claude']){
    const bin={file:'C:\\Private Node\\node.exe',args:['C:\\a $() & b\\entry.mjs']};let count=0;
    const guide=agentGuide(agent,{platform:'win32',resolve:()=>{count++;return bin;}});
    assert.equal(count,1);assert.equal(guide.shell,'PowerShell');
    assert.match(guide.signin,/^& 'C:\\Private Node\\node.exe' 'C:/);
    assert.ok(guide.signin.endsWith(agent==='codex'?"'login'":"'auth' 'login'"));
    assert.match(guide.install,agent==='codex'?/https:\/\/chatgpt.com\/codex\/install.ps1/:/https:\/\/claude.ai\/install.ps1/);
    assert.doesNotMatch(guide.install,/npm/);
    assert.equal(agentGuide(agent,{platform:'win32',resolve:()=>null}).signin,null);
  }
  assert.throws(()=>agentGuide('toString'));
  assert.equal(agentGuide('codex',{platform:'linux',resolve:()=>assert.fail()}).install,null);
  assert.equal(agentGuide('codex',{platform:'win32',resolve:()=>({file:'unsafe\nfile.exe',args:[]})}).signin,null);
});

test('PowerShell sign-in quoting preserves spaces, apostrophes and metacharacters',{skip:process.platform!=='win32'},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"relay onboarding ü ' ‘ ’ ‚ ‛ $() & "));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const script=path.join(dir,'args.mjs');
  await fs.writeFile(script,'console.log(JSON.stringify(process.argv.slice(2)))');
  for(const agent of ['codex','claude']){
    const guide=agentGuide(agent,{resolve:()=>({file:process.execPath,args:[script]})});
    const result=spawnSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',guide.signin],{windowsHide:true,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.trim()),agent==='codex'?['login']:['auth','login']);
  }
});

test('tool discovery skips WSL bash and honors an explicit unavailable Git Bash path',()=>{
  const looked=[],env={SystemRoot:'C:\\Windows',ProgramFiles:'C:\\Program Files',CLAUDE_CODE_GIT_BASH_PATH:'C:\\removed\\bash.exe'};
  const tools=toolInventory({platform:'win32',env,resolve:name=>{looked.push(name);return null;},file:()=>null});
  assert.equal(tools.find(t=>t.id==='git-bash').bin,null);assert.ok(!looked.includes('bash'));
  const common=path.join(env.ProgramFiles,'Git','bin','bash.exe');
  const found=toolInventory({platform:'win32',env:{...env,CLAUDE_CODE_GIT_BASH_PATH:''},resolve:()=>null,file:p=>p===common?{path:p}:null});
  assert.equal(found.find(t=>t.id==='git-bash').bin.path,common);
  const system=path.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const ps=toolInventory({platform:'win32',env,resolve:()=>null,file:p=>p===system?{path:p}:null});
  assert.equal(ps.find(t=>t.id==='powershell').bin.path,system);
});

test('tool checks distinguish missing, failure, timeout and unrecognized output without leaking raw output',async()=>{
  const inventory=()=>toolInventory({platform:'win32',env:{},resolve:name=>({path:name,file:name,args:[]}),file:()=>null});
  let calls=0;
  const result=await checkTools({platform:'win32',inventory,run:async(bin,args)=>{
    calls++;assert.ok(!args.includes('login'));assert.ok(!args.includes('install'));
    return {code:0,stdout:bin.path==='git'?'git version 2.50.1.windows.1\nsecret@example.com':'7.5.0\nsecret@example.com',stderr:''};
  }});
  assert.equal(calls,2);assert.deepEqual(result.tools.map(t=>t.status),['available','available','missing']);
  assert.doesNotMatch(JSON.stringify(result),/secret|@/);
  for(const [raw,status] of [[{timeout:true},'timeout'],[{error:true},'error'],[{code:1},'error'],[{code:0,stdout:'unexpected'},'unknown']]){
    const checked=await checkTools({platform:'win32',inventory,run:async()=>({code:0,stdout:'',stderr:'',...raw})});
    assert.equal(checked.tools[0].status,status);assert.equal(checked.tools[0].version,null);
  }
  assert.deepEqual(await checkTools({platform:'linux',inventory:()=>assert.fail()}),{supported:false,tools:[]});
});
