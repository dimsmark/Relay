// Focused checks only; no Inferno files or real session are opened.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID, createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {command, launchArgs} from '../src/agents/agents.mjs';
import {listClaudeSessions, copyClaudeSession, claudeProjects} from '../src/agents/claude-sessions.mjs';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'relay-continuation-'));
const sourceFolder=path.join(root,'source'),target=path.join(root,'target'),data=path.join(root,'data'),projects=path.join(root,'projects');
await fs.mkdir(sourceFolder);await fs.mkdir(target);await fs.mkdir(path.join(projects,'old-folder'),{recursive:true});
let store=openStore(data,target);
const sourceId=randomUUID(),key='old-folder/'+sourceId+'.jsonl';
const sample=JSON.stringify({type:'user',cwd:sourceFolder,message:{content:'Remember the source context'}})+'\n';
await fs.writeFile(path.join(projects,key),sample+JSON.stringify({type:'assistant',message:{content:[{type:'image',data:'x'.repeat(2000000)}]}})+'\n');
const listing=await listClaudeSessions({root:projects,query:sourceId});
assert.equal(listing.sessions.length,1);assert.equal(listing.sessions[0].folder,sourceFolder);assert.equal(listing.sessions[0].title,'Remember the source context');
await assert.rejects(copyClaudeSession({key:'../outside.jsonl',directory:data,root:projects}),/Choose/);
const source=await copyClaudeSession({key,directory:path.join(data,'imports'),root:projects});
assert.equal((await fs.stat(source.archive)).size,source.size);
const session=store.attachClaude(store.defaultProject.id,source,'attach-once');
assert.equal(store.attachClaude(store.defaultProject.id,source,'attach-once'),session);
assert.equal(store.claudeSession(session).ready,0);
const forkArgs=launchArgs('claude','read',null,[],store.claudeSession(session));
assert(forkArgs.includes('--fork-session'));assert(!forkArgs.includes('--no-session-persistence'));assert(forkArgs.includes('--strict-mcp-config'));
assert(launchArgs('claude','read').includes('--no-session-persistence'));
let calls=[];
const adapter=async call=>{calls.push(call);call.onSession(call.continuation.native_id);return 'Remembered reply '+calls.length;};
async function turn(text,adapters={claude:adapter}){
  store.enqueue({requestKey:randomUUID(),projectId:store.defaultProject.id,sessionId:session,text,mode:'claude',access:'read',settings:store.settings()});
  const job={...store.claimNext(),settings:store.settings(),ctrl:new AbortController()};
  const result=await runTask(store,job,adapters);store.finishTask(job.id,result);return result;
}
assert.throws(()=>store.enqueue({sessionId:session,mode:'team'}),/Ask Claude or Consult Codex/);
assert.equal(await turn('First new message'),'done');
store.close();store=openStore(data,target);
assert.equal(await turn('Second new message'),'done');
assert(calls[0].prompt.includes('First new message'));assert(calls[1].prompt.includes('Second new message'));
assert(!calls[1].prompt.includes('First new message'));assert(!calls[1].prompt.includes('Remembered reply 1'));
assert.equal(calls[1].continuation.ready,1);
assert(!launchArgs('claude','read',null,[],calls[1].continuation).includes('--fork-session'));
const cursor=store.claudeSession(session).cursor;
assert.equal(await turn('Fail this turn',{claude:async()=>{throw new Error('Simulated interrupted provider');}}),'error');
assert.equal(store.claudeSession(session).cursor,cursor);
assert.equal(store.claudeSession(session).native_id,calls[1].continuation.native_id);
store.close();
console.log('PASS: bounded discovery, snapshot copy, validation, attachment ownership, persistence flags, restart, new-message delivery and failed-turn cursor.');

if(process.argv.includes('--live')){
  // Real CLI, isolated work directories, tools disabled. Three tiny calls.
  const bin=command('claude'), seed=randomUUID(), fork=randomUUID(), word='MARIGOLD-'+randomUUID().slice(0,8);
  const invoke=(folder,args,prompt)=>new Promise((resolve,reject)=>{
    const child=spawn(bin.file,[...bin.args,...args],{cwd:folder,windowsHide:true,stdio:'pipe'});
    let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
    const timer=setTimeout(()=>child.kill(),120000);
    child.on('error',reject);child.on('close',code=>{clearTimeout(timer);if(code)reject(new Error(stderr||stdout));else resolve(stdout.trim().split('\n').flatMap(l=>{try{return [JSON.parse(l)];}catch{return [];}}));});
    child.stdin.end(prompt);
  });
  const base=launchArgs('claude','read','haiku').filter(a=>a!=='--no-session-persistence');
  const events=await invoke(sourceFolder,[...base,'--session-id',seed],'No tools. Remember the token '+word+'. Reply only OK.');
  assert(events.some(e=>e.type==='result'&&e.subtype==='success'));
  const found=await listClaudeSessions({query:seed});assert.equal(found.sessions.length,1);
  const original=path.join(claudeProjects(),found.sessions[0].key);
  const hash=async f=>createHash('sha256').update(await fs.readFile(f)).digest('hex');
  const before=await hash(original);
  const copied=await copyClaudeSession({key:found.sessions[0].key,directory:path.join(data,'live-import')});
  const binding={ready:0,native_id:fork,archive:copied.archive};
  const first=await invoke(target,launchArgs('claude','read','haiku',[],binding),'No tools. What token did I ask you to remember? Reply only with it.');
  assert(first.some(e=>e.type==='system'&&e.subtype==='init'&&e.session_id===fork));
  assert(first.some(e=>e.type==='result'&&e.subtype==='success'&&e.result.includes(word)));
  const second=await invoke(target,launchArgs('claude','read','haiku',[],{...binding,ready:1}),'No tools. Repeat that token once more.');
  assert(second.some(e=>e.type==='system'&&e.subtype==='init'&&e.session_id===fork));
  assert(second.some(e=>e.type==='result'&&e.subtype==='success'&&e.result.includes(word)));
  assert.equal(await hash(original),before);
  console.log('PASS: real Claude CLI forks an archived transcript across folders, honors the assigned ID, remembers context on the next resume, and leaves the original unchanged.');
  // Only the two exact test transcript IDs created above, never an existing session.
  for(const id of [seed,fork])for(const item of (await listClaudeSessions({query:id})).sessions)
    if(item.id===id)await fs.unlink(path.join(claudeProjects(),item.key));
}
// root is an OS-created test directory, asserted before recursive cleanup.
assert(path.basename(root).startsWith('relay-continuation-')&&path.dirname(root)===os.tmpdir());
await fs.rm(root,{recursive:true,force:true});
