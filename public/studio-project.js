// Project identity is the stored ID, never the display name or folder.
import {widgetRows, featured, stagesFor} from './studio-running.js';
import {studioQuotas} from './agent-quotas.js';

export function projectRunning(snapshot) {
  const id=snapshot.project?.id;
  return id ? (snapshot.blockers||[]).filter(row=>row.project===id) : [];
}

// Only the full viewer uses this projection. The native PhoneBox feed keeps its aggregate shape.
export function projectWidgetState(s, instance) {
  const ids=['codex','claude'], rows=projectRunning(s);
  const running=widgetRows(rows,ids), active=featured(running);
  const busySessions=new Set(rows.map(r=>r.session));
  const sessions=(s.sessions||[]).filter(r=>r.project_id===s.project.id);
  const busyProjects=new Set((s.blockers||[]).filter(r=>ids.includes(r.agent)).map(r=>r.project));
  return {
    instance,now:s.now,project:{id:s.project.id,name:String(s.project.name||'').slice(0,80)},
    // Marked like Relay's own project picker: projects with a running task show "● running".
    projects:(s.projects||[]).map(p=>({id:p.id,name:String(p.name||'').slice(0,80),running:busyProjects.has(p.id)})),
    agents:Object.fromEntries(ids.map(id=>[id,!!s.agents?.[id]])),
    accountQuotas:studioQuotas(s.accountQuotas),
    limits:Object.fromEntries(ids.filter(id=>s.providerLimits?.[id]).map(id=>[id,{
      resetAt:s.providerLimits[id].resetAt||null,model:s.providerLimits[id].model||null,
      ...(Number.isFinite(s.providerLimits[id].manualWakeAt)?{manualWakeAt:s.providerLimits[id].manualWakeAt}:{}),reason:'Provider allowance reached.'}])),
    models:Object.fromEntries(ids.map(id=>[id,typeof s.settings?.[id+'Model']==='string'?s.settings[id+'Model'].slice(0,80):''])),
    running,active:active?{...active,phase:active.phase||active.stage}:null,
    attention:sessions.filter(r=>['error','stopped','interrupted','paused','blocked','asking','waiting_limit'].includes(r.task_state)&&!busySessions.has(r.id)).length,
    asking:sessions.filter(r=>r.task_state==='asking').length,
    stages:active?stagesFor(active).map(({agent,stage,status})=>({agent,stage,status})):[],
    waiting:Array.from({length:Math.min(s.waiting?.length||0,100)},()=>({})),
  };
}

// Independent entries and in-flight requests; failed/unknown projects never reuse another entry.
export function projectCache(load,{ttl=1500,max=64,now=Date.now}={}) {
  const entries=new Map();
  return key=>{
    const old=entries.get(key);
    if(old?.pending)return old.pending;
    if(old&&now()-old.checked<ttl)return Promise.resolve(old.value);
    const entry={};
    entries.delete(key);entries.set(key,entry);
    while(entries.size>max)entries.delete(entries.keys().next().value);
    entry.pending=Promise.resolve().then(()=>load(key)).then(value=>{
      entry.value=value;entry.checked=now();entry.pending=null;return value;
    },error=>{if(entries.get(key)===entry)entries.delete(key);throw error;});
    return entry.pending;
  };
}

// sessionStorage persists navigation/reloads, but changes in another tab cannot change this tab.
export function projectSelection(storage) {
  try{storage??=globalThis.sessionStorage;}catch{}
  const picks=new Map(); // Embedded browsers may disallow storage; selection still works this visit.
  const key=id=>'relay.studio.pick.'+id;
  return {
    get(id,rows){
      if(!picks.has(id)){
        let value=null;try{value=JSON.parse(storage?.getItem(key(id))||'null');}catch{}
        picks.set(id,value);
      }
      const value=picks.get(id);
      if(rows.some(r=>r.id===value))return value;
      this.set(id,null);return null;
    },
    set(id,value){picks.set(id,value);try{if(value==null)storage?.removeItem(key(id));else storage?.setItem(key(id),JSON.stringify(value));}catch{}},
  };
}
