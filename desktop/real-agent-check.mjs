// Explicit opt-in: uses the installed providers and their accounts, so it may incur usage.
// --lifecycle adds a read-only handoff and active-provider stop/retry checks for both providers.
// No installation, interactive login, desktop control, project changes or live Relay access.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
if(!process.argv.includes('--run'))throw Error('Pass --run to authorize provider smoke checks; --lifecycle adds handoff and interruption checks.');
const here=import.meta.dirname,temp=await fs.mkdtemp(path.join(os.tmpdir(),'relay provider smoke '));
const results=[];let child,log='',error='',ready;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try{
  await fs.mkdir(path.join(temp,'project'));
  child=spawn(path.join(here,'target/debug/relay-desktop-host.exe'),['--node',path.join(here,'resources/runtime/node.exe'),'--app-root',path.join(here,'resources/app'),'--data-dir',path.join(temp,'data'),'--project-dir',path.join(temp,'project')],{windowsHide:true,stdio:'pipe'});
  child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>error+=b);
  for(let i=0;i<200&&!ready;i++){for(const line of log.split('\n')){try{const e=JSON.parse(line);if(e.event==='ready')ready=e.backend;}catch{}}if(child.exitCode!==null)throw Error('Provider test host failed to start.');await delay(50);}
  if(!ready)throw Error('Provider test host startup timed out.');
  const state=await(await fetch(ready.url+'/api/state')).json();
  const post=async(route,body)=>{
    const response=await fetch(ready.url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':state.token},body:JSON.stringify({...body,project:state.project.id})});
    if(!response.ok)throw Error('Provider test request failed: '+route+' '+response.status);return response.json();
  };
  for(const agent of (process.argv.includes('--lifecycle-only')?[]:process.argv.includes('--claude-only')?['claude']:['codex','claude'])){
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
  if(process.argv.includes('--lifecycle')&&results.every(r=>r.expectedReply)){
    const snapshot=async run=>fetch(ready.url+'/api/session?project='+encodeURIComponent(state.project.id)+'&id='+encodeURIComponent(run.session)).then(r=>r.json());
    async function finished(run){
      const deadline=Date.now()+180000;
      while(Date.now()<deadline){
        const session=await snapshot(run),task=session.tasks?.find(t=>t.id===run.task);
        if(task&&!['queued','running'].includes(task.state))return {session,task};
        await delay(200);
      }
      await post('stop',{id:run.session,task:run.task}).catch(()=>{});
      throw Error('Lifecycle task timed out');
    }
    const handoff=await post('run',{mode:'review',access:'read',text:'This is a read-only desktop handoff test, no tools or file changes. Claude: invent a random six-digit number and reply HANDOFF_CODE=<number>. Codex: read the number in Claude\'s reply and reply HANDOFF_ACK=<same number>. Do not invent your own number. No questions.',requestKey:'real-handoff'});
    const shared=await finished(handoff);
    const sent=shared.session.messages.find(m=>m.task===handoff.task&&m.author==='claude'&&m.state==='done')?.text.match(/HANDOFF_CODE=(\d{6})/)?.[1];
    const received=shared.session.messages.find(m=>m.task===handoff.task&&m.author==='codex'&&m.state==='done')?.text.match(/HANDOFF_ACK=(\d{6})/)?.[1];
    assert.equal(shared.task.state,'done');assert.ok(sent);assert.equal(received,sent);
    results.push({check:'real two-agent handoff',passed:true});console.log('PASS real two-agent handoff');
    for(const agent of ['codex','claude']){
      const run=await post('run',{mode:agent,access:'read',text:'This is an interruption test. Do not use tools, read or change files, or ask questions. Write a very long numbered explanation of the integers from 1 through 1000, starting with 1. The harness will stop this response.',requestKey:'real-stop-'+agent});
      const deadline=Date.now()+90000;let providerEvent=false;
      while(Date.now()<deadline){
        const current=await snapshot(run),task=current.tasks?.find(t=>t.id===run.task);
        // activity is stored only after a parsed provider event, never at task creation.
        providerEvent=current.messages?.some(m=>m.task===run.task&&m.author===agent&&m.state==='running'&&m.activity!=null);
        if(providerEvent)break;
        if(task&&!['queued','running'].includes(task.state))throw Error(agent+' ended before interruption');
        await delay(100);
      }
      assert.ok(providerEvent,agent+' emitted a provider event before stop');
      await post('stop',{id:run.session,task:run.task});
      const stopped=await finished(run);assert.equal(stopped.task.state,'stopped');
      assert.ok(stopped.session.messages.some(m=>m.task===run.task&&m.author===agent&&m.state==='stopped'));
      await post('direction',{id:run.session,task:run.task,text:'The interruption test is complete. Do not continue the list. Reply with exactly RECOVERED_'+agent.toUpperCase()+'. No tools or questions.',requestKey:'real-recovery-direction-'+agent});
      const retry=await post('recover',{task:run.task,kind:'retry'});
      const recovered=await finished(retry);assert.equal(recovered.task.state,'done');
      assert.ok(recovered.session.messages.some(m=>m.task===retry.task&&m.author===agent&&m.state==='done'&&m.text?.trim()==='RECOVERED_'+agent.toUpperCase()));
      results.push({check:agent+' active-provider stop and retry with new direction',passed:true,partialOutputPreserved:stopped.session.messages.some(m=>m.task===run.task&&m.author===agent&&m.text?.length>0)});console.log('PASS '+agent+' active-provider stop and retry with new direction');
    }
  }
}catch(error){
  results.push({check:'run completed',passed:false,failure:String(error.message).slice(0,1500)});
  throw error;
}finally{
  if(child&&child.exitCode===null){child.stdin.end('stop\n');for(let i=0;i<120&&child.exitCode===null;i++)await delay(50);if(child.exitCode===null)child.kill();}
  await fs.mkdir(path.join(here,'evidence'),{recursive:true});await fs.writeFile(path.join(here,'evidence/real-agent-results.json'),JSON.stringify({results,scope:process.argv.includes('--lifecycle')?'Bundled app: read-only replies, two-agent handoff, active-provider stop and retry with new direction. No file-editing, native UI, interactive setup or shutdown-during-provider acceptance.':'Bundled app: two read-only provider replies only.'},null,2));
  await fs.rm(temp,{recursive:true,force:true,maxRetries:15,retryDelay:100});
}
if(results.some(r=>r.expectedReply===false||r.passed===false))process.exitCode=1;
