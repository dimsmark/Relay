// The aggregate Studio state built from Relay's own snapshot (/api/state). Shared by the standalone viewer
// (studio-widget.mjs, which fetches the snapshot from the browser Relay) and the desktop app's in-process
// PhoneBox feed (server.mjs), so both Relays describe themselves to PhoneBox in exactly the same shape.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {featured,stagesFor,widgetRows} from '../../public/studio-running.js';

export const AGENT_IDS=['codex','claude'];

// s needs: now, blockers, providerLimits, settings, agents, sessions, asking, waiting.
export function widgetState(s,instance,ids=AGENT_IDS){
  // Every running task in every project (Relay's snapshot lists them all as restart blockers). Built
  // field by field: the project's name (you allowed project names on 2026-12-03), agent, stage and
  // timing, helper count. Never the request, session title, folder path, prompts or messages.
  const running=widgetRows(s.blockers,ids);
  const busySessions=new Set((s.blockers||[]).map(r=>r.session));
  // The task the room shows unless the viewer picks another: the most recently started.
  const a=featured(running);
  const limits=Object.fromEntries(ids.filter(id=>s.providerLimits?.[id]).map(id=>[id,{resetAt:s.providerLimits[id].resetAt||null,model:s.providerLimits[id].model||null,reason:'Provider allowance reached.'}]));
  // Explicit field selection keeps tokens, settings, prompts, conversations and the activity log
  // (commands, file names) off this origin. Only project names, stage, timing and counts are shared.
  // Model names only (the model Relay launches next per agent), so a limit on another model does not put the agent to sleep.
  const models=Object.fromEntries(ids.map(id=>[id,typeof s.settings?.[id+'Model']==='string'?s.settings[id+'Model'].slice(0,80):'']));
  return {instance,now:s.now,agents:Object.fromEntries(ids.map(id=>[id,!!s.agents?.[id]])),limits,models,
    running,active:a?{...a,phase:a.stage}:null,
    attention:Number(s.sessions?.filter(x=>['error','stopped','interrupted','paused','blocked','asking','waiting_limit'].includes(x.task_state)&&!busySessions.has(x.id)).length)||0,
    // Tasks in any project whose agent asked questions and waits for the answer form.
    asking:Number(s.asking)||0,
    stages:a?stagesFor(a).map(({agent,stage,status})=>({agent,stage,status})):[],
    waiting:Array.from({length:Math.min(s.waiting?.length||0,100)},()=>({}))};
}

// ---- Two Relays on one PC -------------------------------------------------------------------------------------
// The browser Relay starts the Studio viewer; the desktop app has none. While its Settings switch "Send status to
// PhoneBox" is on, the desktop app writes its loopback port and boot id to this small file in the temp folder
// (nothing else), so the one viewer can read both Relays. The file is removed when the switch goes off or the app
// closes; a stale file is harmless because the viewer checks the boot id against the answering server.
export const DEFAULT_ADVERTISE_FILE=path.join(os.tmpdir(),'relay-desktop-studio.json');
// Desktop project ids carry this prefix on the viewer's origin, so they can never collide with the browser Relay's.
export const DESKTOP_PREFIX='desktop:';
const desktopName=name=>String(name||'').slice(0,68)+' · Desktop';

export function advertiseDesktop(file,{port,boot}){
  try{
    const temp=file+'.'+process.pid+'.tmp';
    fs.writeFileSync(temp,JSON.stringify({port,boot}));
    fs.renameSync(temp,file);
    return true;
  }catch{return false;}
}
// Removes the file only while it still names this boot, so a newer desktop app's entry is left alone.
export function withdrawDesktop(file,boot){
  try{if(JSON.parse(fs.readFileSync(file,'utf8'))?.boot===boot)fs.unlinkSync(file);}catch{/* Already gone. */}
}
// Returns {url, boot} or null. Only a port is stored, so the address is always this PC.
export function advertisedDesktop(file){
  try{
    const a=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!Number.isInteger(a?.port)||a.port<1024||a.port>65535||typeof a.boot!=='string'||!a.boot||a.boot.length>100)return null;
    return {url:'http://127.0.0.1:'+a.port,boot:a.boot};
  }catch{return null;}
}

// One snapshot for the aggregate state out of the browser Relay's (a) and the desktop app's (d); either may be null.
export function mergeSnapshots(a,d){
  if(!d)return a;
  const tagged={...d,
    blockers:(d.blockers||[]).map(r=>({...r,project:DESKTOP_PREFIX+r.project,session:DESKTOP_PREFIX+r.session,name:desktopName(r.name)})),
    sessions:(d.sessions||[]).map(x=>({...x,id:DESKTOP_PREFIX+x.id}))};
  if(!a)return tagged;
  const settings={...a.settings};
  for(const id of AGENT_IDS)if(!settings[id+'Model']&&d.settings?.[id+'Model'])settings[id+'Model']=d.settings[id+'Model'];
  return {now:a.now,blockers:[...(a.blockers||[]),...tagged.blockers],providerLimits:{...d.providerLimits,...a.providerLimits},settings,
    agents:Object.fromEntries(AGENT_IDS.map(id=>[id,!!a.agents?.[id]||!!d.agents?.[id]])),
    sessions:[...(a.sessions||[]),...tagged.sessions],asking:(Number(a.asking)||0)+(Number(d.asking)||0),
    waiting:[...(a.waiting||[]),...(d.waiting||[])]};
}

// The project a viewer opens when none was chosen: the browser Relay's default project, as before. Only when the
// browser Relay has nothing running (or is closed) and the desktop app does, the desktop project with the most
// recently started task; and the desktop app's default when the browser Relay is closed. Returns {desktop, id} or null.
export function pickProject(a,d,ids=AGENT_IDS){
  const running=s=>(s?.blockers||[]).filter(r=>ids.includes(r.agent));
  const best=running(d).reduce((b,r)=>!b||(r.started||0)>(b.started||0)?r:b,null);
  if(best&&!running(a).length)return {desktop:true,id:best.project};
  return a?.project?.id?{desktop:false,id:a.project.id}:d?.project?.id?{desktop:true,id:d.project.id}:null;
}

// The full viewer's state for one project (view: projectWidgetState of that project's own Relay), with the project
// picker listing both Relays' projects. a, d: the snapshots the lists come from (either may be null).
export function combinedView(view,{desktop,a,d},ids=AGENT_IDS){
  const list=(s,isDesktop)=>{
    const busy=new Set((s?.blockers||[]).filter(r=>ids.includes(r.agent)).map(r=>r.project));
    return (s?.projects||[]).map(p=>({id:(isDesktop?DESKTOP_PREFIX:'')+p.id,name:isDesktop?desktopName(p.name):String(p.name||'').slice(0,80),running:busy.has(p.id)}));
  };
  return {...view,project:desktop?{id:DESKTOP_PREFIX+view.project.id,name:desktopName(view.project.name)}:view.project,
    projects:[...list(a,false),...list(d,true)]};
}
