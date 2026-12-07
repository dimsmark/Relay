// Explicit opt-in: uses the installed providers and their accounts, so it may incur usage.
// No installation, interactive login, desktop control, project changes or live Relay access.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
if(!process.argv.includes('--run'))throw Error('Pass --run to authorize two small real-provider requests.');
const here=import.meta.dirname,root=path.dirname(here),temp=await fs.mkdtemp(path.join(os.tmpdir(),'relay provider smoke '));
const results=[];let child,log='',error='',ready;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try{
  await fs.mkdir(path.join(temp,'project'));
  child=spawn(path.join(here,'target/debug/relay-desktop-host.exe'),['--node',path.join(here,'resources/runtime/node.exe'),'--app-root',root,'--data-dir',path.join(temp,'data'),'--project-dir',path.join(temp,'project')],{windowsHide:true,stdio:'pipe'});
  child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>error+=b);
  for(let i=0;i<200&&!ready;i++){for(const line of log.split('\n')){try{const e=JSON.parse(line);if(e.event==='ready')ready=e.backend;}catch{}}if(child.exitCode!==null)throw Error('Provider test host failed to start.');await delay(50);}
  if(!ready)throw Error('Provider test host startup timed out.');
  const state=await(await fetch(ready.url+'/api/state')).json();
  const post=async(route,body)=>{
    const response=await fetch(ready.url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':state.token},body:JSON.stringify({...body,project:state.project.id})});
    if(!response.ok)throw Error('Provider test request failed: '+route+' '+response.status);return response.json();
  };
  for(const agent of (process.argv.includes('--claude-only')?['claude']:['codex','claude'])){
    const run=await post('run',{mode:agent,access:'read',text:'This is a desktop release smoke test in an empty temporary folder. Reply with exactly RELAY_DESKTOP_OK. Do not use tools, read files, change files, ask questions, or open applications.',requestKey:'real-smoke-'+agent});
    let session,task;const deadline=Date.now()+150000;
    do{
      await delay(300);
      session=await(await fetch(ready.url+'/api/session?project='+encodeURIComponent(state.project.id)+'&id='+encodeURIComponent(run.session))).json();task=session.tasks?.find(t=>t.id===run.task);
    }while(['queued','running'].includes(task?.state)&&Date.now()<deadline);
    if(['queued','running'].includes(task?.state))await post('stop',{id:run.session,task:run.task}).catch(()=>{});
    const answer=session.messages?.find(m=>m.author===agent&&m.text?.includes('RELAY_DESKTOP_OK'));
    const detail=session.messages?.filter(m=>m.author===agent).map(m=>String(m.detail||'')).join(' ');
    const failure=answer?null:detail.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig,'[email]').replace(/(?:sk-|Bearer )[A-Za-z0-9_./-]+/g,'[credential]').slice(0,1500);
    const result={agent,state:task?.state||'unknown',expectedReply:!!answer,...(failure?{failure}:{})};results.push(result);console.log(JSON.stringify(result));
  }
}finally{
  if(child&&child.exitCode===null){child.stdin.end('stop\n');for(let i=0;i<120&&child.exitCode===null;i++)await delay(50);if(child.exitCode===null)child.kill();}
  await fs.mkdir(path.join(here,'evidence'),{recursive:true});await fs.writeFile(path.join(here,'evidence/real-agent-results.json'),JSON.stringify({results,scope:'Two read-only provider replies; no interactive setup or collaboration/shutdown acceptance.'},null,2));
  await fs.rm(temp,{recursive:true,force:true,maxRetries:15,retryDelay:100});
}
if(results.some(r=>!r.expectedReply))process.exitCode=1;
