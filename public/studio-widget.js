import {projectSelection} from './studio-project.js';
import {startStudio,people,drawPerson} from './studio.js';
import {featured,agentLoad,stagesFor} from './studio-running.js';
import {restReason,quotaUncertain,otherModelLimited} from './studio-limits.js';
import {studioQuotaHTML} from './agent-quotas.js';
const connection=document.querySelector('#connection'), strip=document.querySelector('#widgetStatus');
const instance=document.querySelector('meta[name="studio-instance"]').content;
let timer, last=null, lastOk=0, failures=0, pick=null;
// The project: the URL's ?project= wins; otherwise the one last chosen in this viewer (kept across reloads, so a
// PhoneBox page opened at the bare address returns to it); otherwise Relay's default project.
const SAVED='relay.studio.project';
const remembered={get(){try{return localStorage.getItem(SAVED);}catch{return null;}},set(v){try{if(v)localStorage.setItem(SAVED,v);else localStorage.removeItem(SAVED);}catch{/* Storage blocked: this visit only. */}}};
const fromUrl=new URL(location.href).searchParams.get('project');
let projectId=fromUrl??remembered.get(), fromMemory=fromUrl===null&&projectId!==null;
const selections=projectSelection(),projectPicker=document.querySelector('#studioProject');
projectPicker.onchange=()=>{
  remembered.set(projectPicker.value);
  const url=new URL(location.href);url.searchParams.set('project',projectPicker.value);
  // Navigation cancels this document's polling and disposes its scene. Each tab owns its URL.
  location.assign(url.href);
};
function projects(s){
  projectId=s.project.id;fromMemory=false;
  const url=new URL(location.href);url.searchParams.set('project',projectId);history.replaceState(null,'',url);
  // Same list as Relay's project picker: every project, with "● running" on those that have a running task.
  const signature=JSON.stringify(s.projects);
  if(projectPicker.dataset.key!==signature){
    projectPicker.replaceChildren(...s.projects.map(p=>new Option(p.name+(p.running?' ● running':''),p.id)));
    projectPicker.dataset.key=signature;
  }
  projectPicker.value=projectId;projectPicker.disabled=false;
  document.title=s.project.name+' · Relay Studio';
}
// Relay's team strip under the room: each agent's portrait, role and what it is doing right now.
// The status follows Relay's own wording (app.js roster), from the viewer's safe fields only.
const rosterEl=document.querySelector('#roster');
function roster(s){
  if(!rosterEl||!s)return;
  const now=Date.now()+(s.skew||0),html=Object.keys(people).map(key=>{
    const p=people[key],lane=s.active?.lanes?.find(l=>l.agent===key&&l.state==='running');
    const on=s.active?.lanes?.some(l=>l.state==='running')?!!lane:s.active?.agent===key;
    const away=(s.running||[]).filter(r=>r.agent===key&&r.id!==s.active?.id).length;
    const available=s.agents?.[key],lim=s.limits?.[key],model=s.models?.[key];
    const status=on?((lane?lane.phase:s.active.phase)||'Working'):available===false?'Offline':away?(away>1?'Other tasks ×'+away:'Other task'):restReason(s,key,now)==='limit'?'Asleep':quotaUncertain(s,key,now)?'Limits stale \u00b7 availability unknown':available?(otherModelLimited(lim,now,model)?'Idle · '+lim.model+' limited':'Idle'):'Offline';
    return [key,on,status,on||away?'busy':available?'':'off',p,studioQuotaHTML(s.accountQuotas?.[key],now,failures>1)];
  });
  const key=JSON.stringify(html.map(r=>[...r.slice(0,4),r[5]]));
  if(rosterEl.dataset.key===key)return;
  rosterEl.dataset.key=key;
  rosterEl.replaceChildren(...html.map(([id,on,status,cls,p,quotaHTML])=>{
    const card=document.createElement('div');card.className='party'+(on?' on':'');card.dataset.agent=id;card.style.setProperty('--agent',p.color);
    const portrait=document.createElement('span');portrait.className='portrait';const c=document.createElement('canvas');portrait.append(c);drawPerson(c,id);
    const who=document.createElement('span');who.className='who';const name=document.createElement('strong');name.textContent=p.name;const role=document.createElement('small');role.textContent=p.role;who.append(name,role);
    const state=document.createElement('span');state.className='state '+cls;state.textContent=status;
    const quotas=document.createElement('span');quotas.className='studio-quotas';quotas.innerHTML=quotaHTML;
    card.append(portrait,who,quotas,state);return card;
  }));
}
// The working agent's portrait animates, like Relay's team strip (still under reduced motion).
{const reduced=matchMedia('(prefers-reduced-motion: reduce)');let at=0;const tick=t=>{if(t-at>240&&!document.hidden){at=t;for(const card of document.querySelectorAll('#roster .party.on'))drawPerson(card.querySelector('canvas'),card.dataset.agent,reduced.matches?0:t,false,true);}requestAnimationFrame(tick);};requestAnimationFrame(tick);}

function notice(text){const el=document.querySelector('#notice');el.textContent=text;el.hidden=false;clearTimeout(timer);timer=setTimeout(()=>{el.hidden=true;},4000);}
// Several running tasks: the room shows one (the most recent, or the one picked in the Running list).
const show=s=>{
  const running=s.running||[];pick=selections.get(s.project.id,running);
  const row=featured(running,{pick});
  if(pick!=null&&row?.id!==pick)pick=null;// the picked task finished
  // phase: the tool or fixed label the agent reports ("Using Bash"), else the workflow stage, as in Relay.
  return {...s,projectId:s.project.id,busy:agentLoad(running),featured:row?.id??null,active:row?{...row,phase:row.phase||row.stage}:null,stages:row?stagesFor(row):[]};
};
const update=startStudio({onFeature:taskId=>{selections.set(projectId,taskId);pick=taskId;if(last)update({...show(last),stale:failures>1,skew:last.now-Date.now()});status();},onPick:()=>notice('Open Relay to view the conversation.'),onQueue:()=>notice((last?.waiting?.length||0)+' queued messages. Manage the queue in Relay.'),onAttention:()=>notice('Open Relay to respond.'),onSettings:()=>notice('Open Relay on your PC for Settings.')});
const ago=ms=>{const s=Math.max(0,Math.round(ms/1000));return s<60?s+'s ago':s<3600?Math.floor(s/60)+' min ago':Math.floor(s/3600)+'h '+Math.floor(s%3600/60)+'m ago';};
const elapsed=ms=>{const s=Math.max(0,Math.floor(ms/1000));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');};
// A compact status line: current stage, elapsed time and counts. No commands, file names or message text.
function status(){
  if(!strip)return;
  const s=last&&show(last), parts=[];
  if(s?.running?.length>1)parts.push(s.running.length+' tasks running');
  if(s?.active){
    if(s.running?.length>1&&s.active.project)parts.push(s.active.project);
    const stage=s.active.phase||s.stages?.[s.active.step]?.stage||'Working';
    const since=s.active.stepStarted||s.active.started;
    // While disconnected the elapsed time stops at the last update instead of guessing.
    parts.push(stage+(since?' · '+elapsed((failures>1?lastOk:Date.now())+(s.now-s.received)-since):''));
    if(s.active.pending)parts.push(s.active.pending+' follow-up'+(s.active.pending>1?'s':'')+' waiting');
  } else if(s)parts.push('No task running');
  if(s?.waiting?.length)parts.push(s.waiting.length+' queued');
  if(s?.attention)parts.push(s.attention+' need'+(s.attention>1?'':'s')+' you');
  if(s?.asking)parts.push(s.asking+' waiting for your answers');
  strip.textContent=(failures>1&&parts.length?'Last known: ':'')+parts.join(' · ');strip.hidden=!parts.length;
}
async function poll(){
  try{
    const r=await fetch('state'+(projectId===null?'?scope=project':'?project='+encodeURIComponent(projectId)),{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(r.status===404&&fromMemory){remembered.set(null);projectId=null;fromMemory=false;setTimeout(poll,0);return;}// the remembered project was removed
    if(r.status===404){
      update({projectId:null,agents:last?.agents||{},limits:last?.limits||{},active:null,running:[],waiting:[],stale:true});
      last=null;rosterEl?.replaceChildren();if(rosterEl)delete rosterEl.dataset.key;connection.textContent='Project not found · check the project URL';
      document.body.classList.add('disconnected');strip.hidden=true;return;
    }
    if(!r.ok)throw Error();
    const next=await r.json();
    if(next.instance && next.instance!==instance){location.reload();return;}
    projects(next);
    last={...next,received:Date.now()};lastOk=Date.now();failures=0;
    update({...show(last),skew:last.now-Date.now()});roster({...show(last),skew:last.now-Date.now()});
    connection.textContent='Connected';document.body.classList.remove('disconnected');
  }catch{
    // Keep the last picture of the room: losing the connection says nothing about the agents themselves.
    // Countdowns keep running from the last reported reset time and only ever say "reset expected".
    failures++;
    document.body.classList.toggle('disconnected',failures>1||!last);
    if(last&&failures>1)update({...show(last),stale:true,skew:last.now-Date.now()});
    connection.textContent=last?(failures>1?'Connection lost · last updated '+ago(Date.now()-lastOk):'Reconnecting…'):'Waiting for Relay…';
  }
  status();
  setTimeout(poll,document.hidden?10000:2000);
}
setInterval(()=>{if(last&&failures>1)connection.textContent='Connection lost · last updated '+ago(Date.now()-lastOk);if(last)roster({...show(last),stale:failures>1,skew:last.now-last.received});status();},1000);
poll();
