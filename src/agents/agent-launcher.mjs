// User-initiated setup only. Never capture a login terminal's output or credentials.
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import os from 'node:os';
import {agentGuide,toolInventory} from './agent-onboarding.mjs';
const fail=(status,message)=>Object.assign(Error(message),{status});
const encoded=text=>Buffer.from(text,'utf16le').toString('base64');
const quoted=text=>"'"+text.replace(/['\u2018\u2019\u201a\u201b]/g,"$&$&")+"'";

export function createAgentLauncher({guide=agentGuide,inventory=toolInventory,launch=spawn,platform=process.platform,kill=stopTree}={}){
  const jobs=new Map(),active=new Map();
  function preview(agent,action){
    if(platform!=='win32')throw fail(400,'Interactive setup is available on Windows.');
    if(!['codex','claude'].includes(agent)||!['install','signin'].includes(action))throw fail(400,'Unknown setup action.');
    const command=guide(agent)[action];
    if(!command)throw fail(400,'Save an available program path before signing in.');
    const shell=inventory().find(t=>t.id==='powershell')?.bin?.file;
    if(!shell)throw fail(400,'PowerShell was not found. Use the manual setup guide.');
    return {agent,action,command,shell,confirmation:createHash('sha256').update(JSON.stringify({agent,action,command,shell})).digest('hex')};
  }
  const view=job=>({id:job.id,agent:job.agent,action:job.action,status:job.status,code:job.code});
  return {
    preview,
    list:()=>[...jobs.values()].map(view),
    async start({agent,action,confirmation}){
      const plan=preview(agent,action);
      if(confirmation!==plan.confirmation)throw fail(409,'Setup changed. Review the command again.');
      if(active.has(agent))throw fail(409,'Setup is already running for this agent.');
      const job={id:randomUUID(),agent,action,status:'running',code:null,child:null};
      // A hidden supervisor waits for a separate visible PowerShell window. Start-Process
      // retains the Windows Job Object: cancellation and host crashes also stop setup.
      const inner="$ErrorActionPreference='Stop'; try { "+plan.command+"; if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 0 } catch { Write-Error $_; Start-Sleep -Seconds 4; exit 1 }";
      const outer="$ErrorActionPreference='Stop'; $p=Start-Process -FilePath "+quoted(plan.shell)+" -ArgumentList @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand',"+quoted(encoded(inner))+") -WorkingDirectory "+quoted(os.homedir())+" -WindowStyle Normal -PassThru -Wait; exit $p.ExitCode";
      active.set(agent,job);jobs.set(job.id,job);
      while(jobs.size>40){const old=[...jobs.values()].find(j=>j.status!=='running'&&j.status!=='cancelling');if(!old)break;jobs.delete(old.id);}
      try {
        const child=launch(plan.shell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded(outer)],{cwd:os.homedir(),windowsHide:true,stdio:'ignore',env:Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='psmodulepath'))});
        job.child=child;
        child.once('exit',code=>{job.code=code;job.status=job.status==='cancelling'?'cancelled':code===0?'completed':'failed';active.delete(agent);});
        await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
      }catch{job.status='failed';active.delete(agent);throw fail(500,'The setup terminal could not start. Use the manual command.');}
      return view(job);
    },
    async cancel(id){
      const job=jobs.get(id);if(!job)throw fail(404,'Setup action not found.');
      if(job.status==='running'){
        job.status='cancelling';
        try{await kill(job.child);}catch{job.status='running';throw fail(500,'Could not stop setup. Close its terminal window.');}
      }
      return view(job);
    },
  };
}
async function stopTree(child){
  if(!child?.pid||child.exitCode!==null)return;
  await new Promise((resolve,reject)=>{
    const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
    killer.once('error',reject);killer.once('exit',code=>code===0||child.exitCode!==null?resolve():reject(Error('Stop failed')));
  });
}
