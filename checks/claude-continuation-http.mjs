import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {openStore} from '../src/core/storage.mjs';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'relay-session-http-'));
const destination=path.join(root,'game'),data=path.join(root,'data'),config=path.join(root,'claude');
await fs.mkdir(destination);await fs.mkdir(path.join(config,'projects','D--Unreal-install'),{recursive:true});
const nativeId=randomUUID(),key='D--Unreal-install/'+nativeId+'.jsonl';
const original=JSON.stringify({type:'user',cwd:'D:\\Unreal install',message:{content:'Chapter 1 environment design — test session'}})+'\n';
await fs.writeFile(path.join(config,'projects',key),original);
// Fake providers exercise the real HTTP queue, CLI launch and stream parser without model calls.
const bin=path.join(root,'bin');await fs.mkdir(bin);
for(const agent of ['claude','codex']){
  const script=`#!/usr/bin/env node
let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
const args=process.argv.slice(2),emit=e=>console.log(JSON.stringify(e));
if(${JSON.stringify(agent)}==='claude'){
  const id=args.includes('--session-id')?args[args.indexOf('--session-id')+1]:args[args.indexOf('--resume')+1];
  emit({type:'system',subtype:'init',session_id:id});
  const text=prompt.includes('Write a focused brief')?'BRIEF: retain the staff and review the silhouette.':prompt.includes('CODEX ADVICE')?'CONTINUED: retained staff and used Codex advice.':'Claude answered.';
  emit({type:'result',subtype:'success',result:text});
}else{
  if(!prompt.includes('BRIEF: retain'))process.exit(2);
  emit({type:'item.completed',item:{type:'agent_message',text:'CODEX ADVICE: simplify the silhouette.'}});
}
`;
  await fs.writeFile(path.join(bin,agent+'.mjs'),script);
  if(process.platform==='win32')await fs.writeFile(path.join(bin,agent+'.cmd'),'@node "%~dp0\\'+agent+'.mjs" %*');
  else{await fs.writeFile(path.join(bin,agent),script);await fs.chmod(path.join(bin,agent),0o755);}
}
const store=openStore(data,process.cwd()),project=store.createProject('Game destination (test)',await fs.realpath(destination));store.close();
const port=Number(process.env.RELAY_CHECK_PORT||4399),base='http://127.0.0.1:'+port;
const env={...process.env,RELAY_PORT:String(port),RELAY_DATA_DIR:data,CLAUDE_CONFIG_DIR:config};
for(const key of Object.keys(env))if(key.toUpperCase()==='PATH')delete env[key];
env.PATH=bin+path.delimiter+process.env.PATH;
const child=spawn(process.execPath,['server.mjs'],{cwd:process.cwd(),windowsHide:true,env,stdio:'pipe'});
let log='';child.stderr.on('data',b=>log+=b);child.stdout.on('data',b=>log+=b);
let state;
try{
  for(let i=0;i<80;i++){
    if(child.exitCode!=null)throw new Error(log);
    try{state=await(await fetch(base+'/api/state?project='+project.id)).json();if(state.project?.id===project.id)break;}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  assert.equal(state?.project?.id,project.id,log);
  const post=async(route,data)=>{
    const res=await fetch(base+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':state.token},body:JSON.stringify({project:project.id,...data})});
    return {status:res.status,body:await res.json()};
  };
  const listing=await(await fetch(base+'/api/claude-sessions?project='+project.id)).json();
  assert.equal(listing.sessions[0].id,nativeId);assert.equal(listing.sessions[0].folder,'D:\\Unreal install');
  const request={key,requestKey:randomUUID()};
  const result=await post('claude-sessions',request);assert.equal(result.status,201,JSON.stringify(result));
  assert.equal((await post('claude-sessions',request)).body.session,result.body.session);
  assert.equal((await post('claude-sessions',{...request,project:state.projects.find(p=>p.id!==project.id).id})).status,409);
  assert.equal((await post('claude-sessions',{key:'../outside.jsonl',requestKey:randomUUID()})).status,400);
  assert.equal((await post('run',{id:result.body.session,mode:'team',access:'read',text:'Should not run',requestKey:randomUUID()})).status,409);
  const invitation={id:result.body.session,mode:'codex',access:'read',text:'Review the silhouette',requestKey:randomUUID()};
  const started=await post('run',invitation);assert.equal(started.status,202,JSON.stringify(started));
  assert.equal((await post('run',invitation)).body.task,started.body.task);
  let transcript;
  for(let i=0;i<100;i++){
    transcript=await(await fetch(base+'/api/session?id='+result.body.session+'&project='+project.id)).json();
    if(transcript.tasks?.at(-1)?.state==='done')break;
    await new Promise(r=>setTimeout(r,100));
  }
  assert.equal(transcript.tasks.at(-1).state,'done',JSON.stringify(transcript));
  assert.deepEqual(transcript.messages.filter(m=>m.author!=='user').map(m=>[m.author,m.stage]),[['claude','Brief Codex'],['codex','Consult'],['claude','Continue']]);
  assert.match(transcript.messages.at(-1).text,/CONTINUED: retained staff/);
  state=await(await fetch(base+'/api/state?project='+project.id)).json();
  assert.equal(state.sessions.length,1);assert.equal(state.sessions[0].claude.sourceId,nativeId);assert.equal(state.sessions[0].folder,project.folder);
  assert.equal(await fs.readFile(path.join(config,'projects',key),'utf8'),original);
  assert.deepEqual(await fs.readdir(destination),[]);
  console.log('PASS: HTTP attachment, ownership, idempotency, workflow guard, real CLI queue with fake providers, Claude -> Codex -> same Claude, and untouched destination/source.');
  if(process.argv.includes('--preview')){
    console.log('PREVIEW '+base+'/?project='+project.id+'&session='+result.body.session);
    console.log('PID '+child.pid+' ROOT '+root);
    await new Promise(resolve=>process.on('SIGINT',resolve));
  }
}finally{
  child.kill();await new Promise(resolve=>child.exitCode!=null?resolve():child.once('close',resolve));
  assert(path.basename(root).startsWith('relay-session-http-')&&path.dirname(root)===os.tmpdir());
  await fs.rm(root,{recursive:true,force:true});
}
