import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createAgentLauncher} from '../src/agents/agent-launcher.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
const guide=()=>({install:'official installer',signin:"& 'C:\\Agent With Space\\agent.exe' 'login'"});
const inventory=()=>[{id:'powershell',bin:{file:'C:\\Windows\\powershell.exe'}}];
function fixture(options={}){
  const children=[],calls=[];
  const launcher=createAgentLauncher({platform:'win32',guide,inventory,launch:(file,args,settings)=>{
    calls.push({file,args,settings});const child=new EventEmitter();child.pid=123;child.exitCode=null;children.push(child);queueMicrotask(()=>child.emit('spawn'));return child;
  },kill:async child=>{child.exitCode=1;child.emit('exit',1);},...options});
  return {launcher,children,calls};
}
test('setup preview is passive and execution requires confirmation of the current exact command',async()=>{
  const {launcher,calls}=fixture();const plan=launcher.preview('codex','signin');assert.equal(calls.length,0);
  await assert.rejects(launcher.start({agent:'codex',action:'signin'}),/Review/);
  await launcher.start(plan);assert.equal(calls.length,1);
  assert.equal(calls[0].settings.stdio,'ignore','no credentials captured');assert.equal(calls[0].settings.windowsHide,true);
  const outer=Buffer.from(calls[0].args.at(-1),'base64').toString('utf16le');
  assert.match(outer,/-WindowStyle Normal -PassThru -Wait/);
  assert.throws(()=>launcher.preview('codex','logout'),/Unknown/);
});
test('changed setup path invalidates review and parallel setup for one agent is rejected',async()=>{
  let command='first';const {launcher,children}=fixture({guide:()=>({signin:command})});
  const plan=launcher.preview('claude','signin');command='second';await assert.rejects(launcher.start(plan),/Review/);
  const next=launcher.preview('claude','signin');await launcher.start(next);await assert.rejects(launcher.start(next),/already/);
  children[0].exitCode=0;children[0].emit('exit',0);assert.equal(launcher.list()[0].status,'completed');await launcher.start(next);
});
test('setup cancellation stops owned launch, retains fixed status and permits retry',async()=>{
  const {launcher}=fixture();const job=await launcher.start(launcher.preview('codex','install'));
  assert.equal((await launcher.cancel(job.id)).status,'cancelled');assert.equal(launcher.list()[0].code,1);
  await launcher.start(launcher.preview('codex','install'));
  await assert.rejects(launcher.cancel('unknown'),/not found/);
});
test('launch failure and missing dependencies are actionable without exposing raw output',async()=>{
  const {launcher}=fixture({launch:()=>{throw Error('private raw error');}});
  await assert.rejects(launcher.start(launcher.preview('codex','install')),/could not start/);assert.equal(launcher.list()[0].status,'failed');
  assert.throws(()=>fixture({inventory:()=>[]}).launcher.preview('claude','signin'),/PowerShell/);
  assert.throws(()=>fixture({guide:()=>({})}).launcher.preview('claude','signin'),/available program/);
});

test('real setup wrapper waits for its hidden stand-in and cancellation stops the tree',{skip:process.platform!=='win32',timeout:30000},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'relay setup cancel ')),marker=path.join(dir,'pid.txt'),script=path.join(dir,'worker.mjs');
  const quote=value=>"'"+value.replaceAll("'","''")+"'";
  await fs.writeFile(script,"import fs from 'node:fs';fs.writeFileSync("+JSON.stringify(marker)+",String(process.pid));setInterval(()=>{},1000);");
  const shell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  let job,pid;
  const launcher=createAgentLauncher({guide:()=>({signin:'& '+quote(process.execPath)+' '+quote(script)}),inventory:()=>[{id:'powershell',bin:{file:shell}}],launch:(file,args,options)=>{
    // Only the test changes the terminal to hidden. No installer, provider or UI input.
    const text=Buffer.from(args.at(-1),'base64').toString('utf16le').replace('-WindowStyle Normal','-WindowStyle Hidden');
    return spawn(file,[...args.slice(0,-1),Buffer.from(text,'utf16le').toString('base64')],options);
  }});
  const alive=id=>{try{process.kill(id,0);return true;}catch{return false;}};
  async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,50));}throw Error('Setup fixture timed out');}
  t.after(async()=>{if(job)await launcher.cancel(job.id);if(pid&&alive(pid))process.kill(pid);await fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  job=await launcher.start(launcher.preview('codex','signin'));
  await until(async()=>{pid=Number(await fs.readFile(marker,'utf8').catch(()=>''));return pid;});
  assert.equal(launcher.list()[0].status,'running');assert.ok(alive(pid));
  await launcher.cancel(job.id);await until(()=>launcher.list()[0].status==='cancelled');await until(()=>!alive(pid));
});
