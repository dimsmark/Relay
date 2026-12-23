import './model-picker.js';
import {quotaHTML, quotaSummaryHTML} from './agent-quotas.js';
import {createBoard} from './quest-board.js';
import {diagnosticsHTML} from './usage-diagnostics.js';
let usageDiagnostics=null;
import './desktop-state.js';
import {createNameManager} from './manage-names.js';
import {createPhoneSettings} from './phone-access.js';
import {createPhoneboxSettings} from './phonebox-settings.js';
import {createAppUpdateSettings} from './app-update.js';
import {createDesktopProjects} from './desktop-projects.js';
import {createDesktopSetup} from './desktop-setup.js';
import {projectRunning, projectSelection} from './studio-project.js';
import { people, drawPerson, startStudio } from './studio.js';
import { routes, stageAccess, accessLabels, objections, verdict, section, authorNames, currentMode, attachedMode, sessionMode, stageAgents, assignments } from './routes.js';
import { esc, markdown as renderMarkdown, summary, parseOptions, fileURL } from './markdown.js';
import { createViewer, createPathLinks, createAttachments, sizeLabel, extLabel } from './files.js';
import { createChanges } from './changes.js';
import { createSearch } from './search.js';
import { createPrompts } from './prompts.js';
import { sleeping, effectiveLimit, quotaUncertain, otherModelLimited, limitLabel } from './studio-limits.js';
import { createGallery } from './gallery.js';
import { featured, agentLoad, stagesFor } from './studio-running.js';
import { handoffs, chooseLayout, placement, viewChoices, densityChoices, bubbleSide } from './conversation.js';
import { makeQuote, addQuote, readQuotes, quoteText } from './quotes.js';
import { runRecords, sessionHealth, duration, childTree, childStatus, runningChildren } from './health.js';
import {createMergeResolver} from './merge-ui.js';
import {createSideChats} from './side-chats-ui.js';
import {createWorkspaceTools} from './workspace-tools.js';
import {createGalleryReview} from './gallery-review.js';
import {isSharedWork, sharedRecovery, sharedFolderHTML} from './shared-folder.js';
import {agentContextHTML} from './agent-context.js';

const $=s=>document.querySelector(s);
const all=s=>Array.from(document.querySelectorAll(s));
const icons={
  studio:'<path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  sessions:'<path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4H3V6a2 2 0 0 1 2-2Z"/><path d="M7 9h10M7 12h7"/>',
  chart:'<path d="M3 20h18M5 16v-5h3v5zm6 0V5h3v11zm6 0V8h3v8z"/>',
  settings:'<path d="m9 3-.6 2.4-2.4 1-2.1-.7-1.5 2.7L4 10v3l-1.6 1.6 1.5 2.7 2.1-.6 2.4 1L9 20h4l.7-2.3 2.4-1 2.1.6 1.5-2.7L18 13v-3l1.7-1.6-1.5-2.7-2.1.7-2.4-1L13 3Z"/><circle cx="11" cy="11.5" r="3"/>',
  panels:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  columns:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M6 8h3M6 11h3M15 8h3M15 11h3"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',navcollapse:'<path d="m11 17-5-5 5-5M18 17l-5-5 5-5"/>',expand:'<path d="M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5"/>',
  terminal:'<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>',
  folder:'<path d="M3 7V5h6l3 3h9v11H3z"/>',map:'<path d="m3 6 6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14m6-12v14"/>',play:'<path d="m7 4 13 8-13 8z"/>',
  search:'<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',download:'<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>',bookmark:'<path d="M6 4h12v17l-6-4-6 4z"/>',
  clip:'<path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/>'
};
const icon=name=>'<svg aria-hidden="true" class="ico" viewBox="0 0 24 24">'+icons[name]+'</svg>';
for(const el of all('[data-icon]'))el.innerHTML=icon(el.dataset.icon);
const fmt=n=>new Intl.NumberFormat().format(n||0);
const compact=n=>new Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:1}).format(n||0);
const usd=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:5}).format(n);
const dateKey=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const ids=Object.keys(people), rateKeys=['input','read','write','output'];
const tokenSum=r=>rateKeys.reduce((s,k)=>s+(r[k]||0),0);
// Authors outside the current team (Qwen, in older conversations) get a neutral colour.
const agentColor=id=>people[id]?.color||'#9a93ad';
const dot=id=>'<i class="dot" style="--agent:'+agentColor(id)+'"></i>';
// Who runs a stage: both agents for a Build together stage that runs them at once.
const stageWho=s=>s?.parallel?'Claude Code + Codex':agentName(s?.agent);
const agentName=a=>people[a]?.name||authorNames[a]||'You';
const clock=ms=>{
  const s=Math.max(0,Math.floor(ms/1000)),h=Math.floor(s/3600),m=Math.floor(s%3600/60),r=s%60;
  return h?h+'h '+String(m).padStart(2,'0')+'m':m?m+'m '+String(r).padStart(2,'0')+'s':r+'s';
};
const time=ms=>ms?new Date(ms).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'';
const store={get:k=>{try{return localStorage.getItem(k);}catch{return null;}},set:(k,v)=>{try{v==null?localStorage.removeItem(k):localStorage.setItem(k,v);}catch{}}};
const onPhone=document.documentElement.dataset.profile==='phone';
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const failedStates=['error','stopped','interrupted'];
const stateLabels={queued:'Queued',running:'Running',done:'Done',error:'Failed',stopped:'Stopped',interrupted:'Interrupted',cancelled:'Removed',paused:'Paused',blocked:'Blocked',skipped:'Skipped',asking:'Needs your answers',waiting_limit:'Waiting for reset',held:'Not started'};
// Tasks that wait for the user: recoverable failures, plus paused and blocked work.
// waiting_limit: a turn was held before it started by a usage limit; the task waits for the reset.
const recoverableStates=[...failedStates,'paused','blocked','waiting_limit'];
const resetTime=ms=>new Date(ms).toLocaleString([],{weekday:'short',hour:'2-digit',minute:'2-digit'});
// What a task held by a usage limit waits for, in one sentence (task bar and Details).
function waitText(t,point){
  const w=t.wait||{},ws=t.waitStatus||{},who=agentName(w.agent||point?.stage.agent),when=ws.resetAt||w.resetAt,auto=state?.settings?.autoResume===true&&!w.manualHold;
  if(ws.manual)return who+': allowance marked available by you, not yet confirmed. Resume when you’re ready.';
  if(ws.ready)return (ws.confirmed?who+' is available again: a run succeeded.':who+'’s usage limit was expected to reset '+resetTime(when)+'. That is the provider’s estimate, not confirmed.')+(auto?' Relay resumes this task on its own.':' Resume when you’re ready.');
  if(ws.unknown||!when)return who+' reported no reset time, so Relay won’t resume this task by itself. Resume or retry when your allowance is back.';
  return 'Waits for '+who+'’s reset, expected '+resetTime(when)+'. '+(auto?'Relay resumes it then.':'Relay shows Resume here then. To resume held tasks by themselves, turn it on in Settings.');
}
const waitShort=t=>{const w=t.wait||{},ws=t.waitStatus||{},when=ws.resetAt||w.resetAt;return ws.manual?'Marked available':ws.ready?'Reset reached':'Waits for '+agentName(w.agent)+'’s reset'+(when?' (~'+time(when)+')':'');};
const resetSeen=new Set();
const headings={studio:'Workspace',sessions:'All sessions',search:'Search',analytics:'Usage & costs'};
// "@codex …" or "@claude …" sends just that message to one agent.
const mentionRe=/^\s*@(codex|claude)\b[:,]?\s*/i;
const mentionOf=text=>mentionRe.exec(text)?.[1].toLowerCase()||null;
const stripMention=text=>text.replace(mentionRe,'').trim();
const currentSession=()=>state?.sessions.find(s=>s.id===id)||selectedSession;
const continuedSession=()=>currentSession()?.claude;
const composerMode=mode=>continuedSession()?attachedMode(mode)||'continued':mode;

let page='studio', state=null, id='', records=[], tasks=[], latestRows=[], days=30, chart='tokens', pending=false, syncing=false, again=false, lastStats=0;
let legacy=false, skew=0, followNext=true, sideTab='deliverables';
let selectedSession=null,showArchived=false,archivedSessions=[],archivesLoaded=false,archivesLoading=false,archivesError='',sessionAction=null,sessionActionBusy=false,sessionMenuTarget=null;
// Incremental transcript sync: the session last loaded and the server time to ask for changes from.
let syncedId='', syncedSince=0, boot=null, restarting=false;
let controlRecords=[],historyBefore=null,historyMore=false,historyLoading=false,historyError=false,historyOwner='';
const messageSection=(m,name)=>m.control?m.control.sections[name]:section(m.text,name);
const messageVerdict=m=>m?.control?m.control.verdict:verdict(m?.text);
const mergeMessages=(old,rows)=>[...new Map([...old,...rows].map(m=>[m.id,m])).values()].sort((a,b)=>a.id-b.id);
// Restore points of this session's tasks, and a message to scroll to once it is loaded (from search).
let snaps=[], revealAfter=null, childRecords=[], pairRecords=[], permissionRecords=[];
const permissionBusy=new Set(),permissionErrors=new Map(),permissionSent=new Set();
let recoveryBusy=false;
let agentThreads=null,contextOwner='',contextResetting='';
function agentContext(agent=agentThreads?.codex?'codex':'claude'){
  if(!id||contextOwner!==id||!agentThreads?.[agent])return null;
  return {agent,thread:agentThreads[agent],session:id,title:currentSession()?.title,
    busy:tasks.some(t=>t.state==='running')||state?.active?.session===id||(state?.sides||[]).some(s=>s.session===id),
    resetting:contextResetting===id,enabled:state?.settings?.[agent+'ThreadResume']===true};
}
const agentContextsHTML=()=>['codex','claude'].map(agent=>agentContextHTML(agentContext(agent))).join('');
document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-reset-context]');if(!button||button.disabled)return;
  const context=agentContext(button.dataset.contextAgent||'codex');if(!context||context.session!==button.dataset.resetContext||context.busy||contextResetting)return;
  const session=id,project=projectId;contextResetting=session;alertMsg();render();
  try{
    const result=await api('agent-context/reset',{session,agent:context.agent});
    if(id===session&&projectId===project){agentThreads=result.agentThreads;toast((context.agent==='claude'?'Claude Code':'Codex')+' will start fresh next turn. Your conversation is kept.');}
    await refresh();
  }catch(error){if(id===session&&projectId===project)alertMsg(error.message);}
  finally{contextResetting='';render();}
});
const opened=new Map(), rendered=new Map();
// Clicking a character or workstation: jump to that agent's running message, or address them next.
function pickAgent(agent){
  if(board.pick(agent))return;
  const message=mergeMessages(controlRecords,records).findLast(m=>m.author===agent&&m.state!=='skipped');
  if(message){reveal(message.id);return;}
  setMode(agent);$('#prompt').focus();
}
// The running task chosen in the Studio's Running list; the room shows it until it finishes.
let studioPick=null;
const studioSelection=projectSelection();
const setScene=startStudio({loadRooftop:()=>import('./studio-rooftop.js'),onPick:pickAgent,onStage:reveal,onSettings:()=>settings(),
  onFeature:task=>{studioSelection.set(projectId,task);if(state)sceneState();},
  onOpenTask:row=>switchProject(row.projectId,row.session),
  onQueue:()=>{$('#waiting').scrollIntoView({block:'nearest'});$('#waiting').setAttribute('tabindex','-1');$('#waiting').focus();},
  onAttention:()=>{if(openRequest()){openSheet('questions');return;}$('#taskcard').scrollIntoView({block:'nearest'});($('#taskcard .button.primary')||$('#taskcard button'))?.focus();},
  onLimitAction:(agent,action)=>limitAction(agent,action)});
// Options next to an agent that reached its provider limit: hand the step to another agent, or alert at the reset.
function wakeTask(agent){
  const t=mainTasks().at(-1),c=chains().at(-1),last=c?.messages.findLast(m=>m.task===t?.id&&m.step!=null);
  return t&&['waiting_limit','error'].includes(t.state)&&(t.wait?.agent||last?.author)===agent?t.id:null;
}
function wakeButtons(agent){
  const lim=state?.providerLimits?.[agent];
  if(!lim||lim.manualWakeAt)return '';
  return '<button type="button" class="button" title="'+esc(agentName(agent)+(lim.model?' ('+lim.model+')':' (CLI default / unknown model)'))+'" data-wake="'+agent+'">Wake up '+esc(agentName(agent))+'</button>'+(wakeTask(agent)?'<button type="button" class="button" data-wake="'+agent+'" data-retry>Wake and retry</button>':'');
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-wake]');if(b)limitAction(b.dataset.wake,b.hasAttribute('data-retry')?'wake-retry':'wake');});
async function limitAction(agent,action){
  if(action==='wake'||action==='wake-retry'){
    if(recoveryBusy)return;
    recoveryBusy=true;
    try{const lim=state?.providerLimits?.[agent];if(!lim)return;
      const task=action==='wake-retry'?wakeTask(agent):null;
      if(action==='wake-retry'&&!task)throw Error('There is no blocked task for this agent in this conversation.');
      await api('agent/wake',{agent,detectedAt:lim.detectedAt,...(task?{task}:{})});
      toast(agentName(agent)+(lim.model?' ('+lim.model+')':'')+': allowance marked available by you. Other waiting sessions stay waiting.');await refresh();
    }catch(error){alertMsg(error.message);}finally{recoveryBusy=false;}return;
  }
  if(action==='switch'){
    const select=$('#switchAgent');
    if(!select){toast('There is no failed step to hand over right now. Start the work with another agent instead, or wait for the reset.');return;}
    openSheet('details',{focus:false});select.focus();return;
  }
  try{
    await api('limit-alert',{agent,on:action!=='alert-off'});
    toast(action==='alert-off'?'Reset alert cancelled.':'Relay will send a phone alert once, when '+agentName(agent)+'’s reset is expected. It can’t confirm the reset until a run succeeds.');
    await refresh();
  }catch(e){alertMsg(e.message);if(/Settings/.test(e.message))settings();}
}
let submission=null, sessionVersion=0;
let projectId=new URL(location.href).searchParams.get('project')||'';
// Remote images the reader chose to load this visit.
const loadedImages=new Set();
const markdown=text=>renderMarkdown(text,projectId,{loaded:loadedImages});
const sessionKey=()=>'relay.session.'+projectId;
const draftKey=(session=id)=>'relay.draft.'+projectId+'.'+(session||'new');
const attachKey=(session=id)=>'relay.attach.'+projectId+'.'+(session||'new');
const modeKey=(session=id)=>'relay.mode.'+projectId+'.'+(session||'new');
const quoteKey=(session=id)=>'relay.quotes.'+projectId+'.'+(session||'new');
const replyKey=message=>'relay.reply.'+projectId+'.'+message;

// New sessions have no server record yet. Keep their team alongside the composer draft.
const teamDraftKey=()=>'relay.teamDraft.'+projectId;
const emptyTeam=()=>({codex:{model:'',roles:''},claude:{model:'',roles:''},both:{roles:''}});
const teamValue=team=>({codex:{model:team?.codex?.model||state?.settings?.codexModel||'gpt-6-astra',options:team?.codex?.options||state?.settings?.codexOptions||{},roles:team?.codex?.roles||''},claude:{model:team?.claude?.model||state?.settings?.claudeModel||'sonnet',options:team?.claude?.options||state?.settings?.claudeOptions||{},roles:team?.claude?.roles||''},both:{roles:team?.both?.roles||''}});
let continuityRows=[],sessionTodos=[],sessionTeam=null,teamContext=null,teamSaving=false,teamOpening=0;
const teamEdits=new Map();
function newSessionTeam(){
  try{const saved=store.get(teamDraftKey());if(saved!==null)return teamValue(JSON.parse(saved));}catch{}
  return teamValue(state?.lastTeam);
}
function teamFields(){return {codex:{model:$('#teamCodexModel').value.trim(),options:$('#teamCodexModel').options,roles:$('#teamCodexRoles').value},claude:{model:$('#teamClaudeModel').value.trim(),options:$('#teamClaudeModel').options,roles:$('#teamClaudeRoles').value},both:{roles:$('#teamBothRoles').value}};}
function fillTeam(team){
  const value=teamValue(team);
  for(const agent of ['codex','claude']){
    const prefix=agent==='codex'?'#teamCodex':'#teamClaude';
    $(prefix+'Model').value=value[agent].model;$(prefix+'Model').options=value[agent].options;$(prefix+'Roles').value=value[agent].roles;
    $(prefix+'Model').placeholder='Settings default: '+(state?.settings?.[agent+'Model']||'agent default');
  }
  $('#teamBothRoles').value=value.both.roles;
}
function rememberTeamEdit(){
  if(!teamContext||teamSaving)return;
  const value=teamFields();
  if(teamContext.session)teamEdits.set(teamContext.session,value);
  else store.set(teamDraftKey(),JSON.stringify(value));
}
let composerTeamSaving=false;
function syncComposerModels(){
  if(!state)return;
  const team=id?teamValue(sessionTeam):newSessionTeam();
  for(const agent of ['codex','claude']){
    const el=$('#composer'+(agent==='codex'?'Codex':'Claude')+'Model');
    el.disabled=pending||composerTeamSaving;
    if(!el.popup?.matches(':popover-open')){el.value=team[agent].model;el.options=team[agent].options;}
  }
}
for(const agent of ['codex','claude']){
  const el=$('#composer'+(agent==='codex'?'Codex':'Claude')+'Model');
  el.addEventListener('change',async()=>{
    if(composerTeamSaving)return;
    const session=id,version=sessionVersion,choice={model:el.value,options:el.options};
    if(!session){const team=newSessionTeam();team[agent]={...team[agent],...choice};store.set(teamDraftKey(),JSON.stringify(team));return;}
    composerTeamSaving=true;syncComposerModels();
    try{
      const fresh=await api('session?id='+encodeURIComponent(session)),team=fresh.team||emptyTeam();
      team[agent]={...team[agent],...choice};
      const result=await api('team',{session,...team});
      if(version===sessionVersion){sessionTeam=result.team;teamEdits.delete(session);}
      toast(result.applied==='restarted'?'Model settings saved. The affected agent is restarting.':'Model settings saved for the next agent turn.');
    }catch(error){toast(error.message);}
    finally{composerTeamSaving=false;syncComposerModels();}
  });
}
function teamControls(disabled){
  for(const el of all('#teamSetupForm input,#teamSetupForm model-picker,#teamSetupForm textarea,#teamSetupSave,#teamSetupSkip'))el.disabled=disabled;
}
async function openTeamSetup(){
  if(!state||pending||$('#teamSetup').open)return;
  const opening=++teamOpening,session=id;
  teamContext={session,version:sessionVersion};
  $('#teamSetupScope').textContent=session?'This session':'New session';
  $('#teamSetupError').textContent='';$('#teamSetupSkip').textContent=session?'Cancel':'Skip';
  $('#teamSetupTiming').textContent=session?'Role changes apply on the next turn. In Work together, a model change restarts that agent’s active turn with partial progress preserved.':'Saved with your first message. Skip uses the Settings models with no extra roles.';
  fillTeam(session?(teamEdits.get(session)||sessionTeam):newSessionTeam());
  teamControls(!!session);$('#teamSetup').showModal();
  if(!session){$('#teamCodexModel').focus();return;}
  try{
    const data=await api('session?id='+encodeURIComponent(session));
    if(opening!==teamOpening||!$('#teamSetup').open)return;
    sessionTeam=data.team||null;fillTeam(teamEdits.get(session)||sessionTeam);teamControls(false);$('#teamCodexModel').focus();
  }catch(e){if(opening===teamOpening&&$('#teamSetup').open){$('#teamSetupError').textContent='Could not load team setup. '+e.message;$('#teamSetupSkip').disabled=false;}}
}
$('#teamSetupOpen').onclick=openTeamSetup;
$('#teamSetupForm').addEventListener('input',rememberTeamEdit);
$('#teamSetupClose').onclick=()=>{if(!teamSaving)$('#teamSetup').close();};
$('#teamSetup').addEventListener('cancel',e=>{if(teamSaving)e.preventDefault();});
$('#teamSetup').addEventListener('keydown',e=>{
  if(e.key!=='Tab')return;
  const controls=all('#teamSetup button,#teamSetup input,#teamSetup textarea').filter(el=>!el.disabled&&el.getClientRects().length);
  const first=controls[0],last=controls.at(-1);
  if((e.shiftKey&&document.activeElement===first)||(!e.shiftKey&&document.activeElement===last)){e.preventDefault();(e.shiftKey?last:first)?.focus();}
});
$('#teamSetup').addEventListener('close',()=>{if(!$('#teamSetup').open){teamOpening++;teamContext=null;}});
$('#teamSetupSkip').onclick=()=>{
  if(teamSaving)return;
  if(!teamContext?.session){store.set(teamDraftKey(),JSON.stringify(emptyTeam()));toast('Using Settings models with no extra roles. You can edit Team setup anytime.');}
  else teamEdits.delete(teamContext.session);
  $('#teamSetup').close();
};
$('#teamSetupForm').onsubmit=async e=>{
  e.preventDefault();if(teamSaving||!teamContext)return;
  const context=teamContext,value=teamFields();
  if(context.version!==sessionVersion){$('#teamSetupError').textContent='The session changed. Close and reopen Team setup.';return;}
  if(!context.session){store.set(teamDraftKey(),JSON.stringify(value));$('#teamSetup').close();toast('Team setup will be saved with your first message.');return;}
  teamSaving=true;teamControls(true);$('#teamSetupClose').disabled=true;$('#teamSetupError').textContent='';
  try{
    const result=await api('team',{session:context.session,...value});
    teamEdits.delete(context.session);if(id===context.session)sessionTeam=result.team;
    $('#teamSetup').close();toast(result.applied==='restarted'?'Team saved. The affected agent’s turn is restarting on the new model.':'Team saved. Changes apply on the next agent turn.');await refresh();
  }catch(error){$('#teamSetupError').textContent=error.message;}
  finally{teamSaving=false;teamControls(false);$('#teamSetupClose').disabled=false;}
};

function alertMsg(msg=''){$('#alert').hidden=!msg;$('#alert').textContent=msg;}
async function api(url,data,scope=projectId){
  if(url==='restart')await window.relayDraftBackup?.flush();
  const endpoint=new URL('/api/'+url,location.origin);
  if(scope)endpoint.searchParams.set('project',scope);
  const res=await fetch(endpoint,data===undefined?{signal:AbortSignal.timeout(15000)}:{method:'POST',...(onPhone?{signal:AbortSignal.timeout(20000)}:{}),headers:{'Content-Type':'application/json','X-Relay-Token':state?.token||''},body:JSON.stringify({...data,project:scope})});
  const json=await res.json();if(!res.ok)throw Object.assign(Error(json.error||'Request failed.'),{status:res.status,data:json});return json;
}
const checkPaths=createPathLinks(api);
const viewer=createViewer({project:()=>projectId,api,loaded:loadedImages,onRender:checkPaths,gameScale:()=>state?.profile?.data?.pixelScale,onAnnotate:async({file,notes,source})=>{
  // The marked-up copy is a new attachment; the original file is untouched. Notes go into the message text.
  attach.add([file]);
  const written=notes.filter(n=>n.text);
  const lines=['Marked-up copy of `'+source+'` attached ('+file.name+').'];
  if(written.length)lines.push(...written.map(n=>n.n+'. '+n.text));
  const p=$('#prompt');p.value=(p.value.trim()?p.value.replace(/\s+$/,'')+'\n\n':'')+lines.join('\n');saveDraft();
  navigate('studio');setTimeout(()=>{p.focus();p.setSelectionRange(p.value.length,p.value.length);},50);
  toast('Annotated copy attached. The original image is unchanged.');
}});
const changes=createChanges({viewer,api,project:()=>projectId,onChange:msg=>{toast(msg);refresh();},onError:alertMsg});
function toast(msg){const t=$('#toast');t.textContent=msg;t.hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>{t.hidden=true;},7000);}
const attach=createAttachments({box:$('#attachList'),project:()=>projectId,token:()=>state?.token||'',storageKey:()=>attachKey(),api,onChange:()=>updateComposer(),onError:alertMsg});
const attachmentsHTML=list=>list?.length?'<div class="msgfiles">'+list.map(a=>a.kind==='image'
  ?'<button type="button" class="thumb" data-file="'+esc(a.path)+'" title="'+esc(a.name)+' · '+sizeLabel(a.size||0)+'"><img src="'+esc(fileURL(projectId,a.path))+'" alt="'+esc(a.name)+'" loading="lazy"></button>'
  :'<button type="button" class="filechip" data-file="'+esc(a.path)+'" title="Open '+esc(a.name)+'"><b>'+esc(extLabel(a.name))+'</b><span>'+esc(a.name)+'<small>'+sizeLabel(a.size||0)+'</small></span></button>').join('')+'</div>':'';
// A failure detail may carry a friendly first part and the provider's raw message after "Details:".
const splitDetail=detail=>{const at=String(detail||'').indexOf('\n\nDetails: ');return at<0?[String(detail||''),'']:[detail.slice(0,at),detail.slice(at+11)];};
function failureHTML(detail){
  const [head,more]=splitDetail(detail);
  return '<div class="err"><p>'+esc(head)+'</p>'+(/Settings → (Codex|Claude Code) model/.test(head)?'<button type="button" class="linkbtn" data-open-settings>Open Settings</button>':'')+
    (more?'<details><summary>Details</summary><pre>'+esc(more)+'</pre></details>':'')+'</div>';
}
const fileButton=f=>'<button type="button" class="filelink" data-file="'+esc(f)+'" title="Open '+esc(relative(f))+'"><code>'+esc(relative(f))+'</code></button>';

/* ---------- Sessions, drafts and projects ---------- */
function setId(value){
  sideChats.reset();mergeResolver.reset();workspaceTools.reset();galleryReview.reset();
  sessionVersion++;id=value;sessionTeam=null;selectedSession=state?.sessions.find(s=>s.id===value)||archivedSessions.find(s=>s.id===value)||null;sessionStorage.setItem(sessionKey(),value);
  records=[];tasks=[];continuityRows=[];sessionTodos=[];snaps=[];questionReqs=[];permissionRecords=[];syncedId='';clearTranscript();opened.clear();followNext=true;$('#newTask').checked=false;
  $('#prompt').value=store.get(draftKey())||'';
  restoreMode();
  attach.load();loadQuotes();
}
function saveDraft(){const v=$('#prompt').value;store.set(draftKey(),v.trim()?v:null);}
$('#prompt').addEventListener('input',saveDraft);
// Quoted passages travel with the composer draft of this session, and survive reloads.
let quotes=[];
function loadQuotes(){quotes=readQuotes(store.get(quoteKey()));renderQuotes();}
function setQuotes(list){quotes=list;store.set(quoteKey(),list.length?JSON.stringify(list):null);renderQuotes();}
function renderQuotes(){
  const box=$('#quoteList');if(!box)return;
  box.hidden=!quotes.length;
  box.innerHTML=quotes.map((q,i)=>'<div class="quotecard" style="--agent:'+(people[q.author]?.color||'#cfc6e6')+'"><div class="quotehead"><span>Quoting '+esc([q.author?agentName(q.author):'',q.stage].filter(Boolean).join(' · ')||'a message')+'</span>'+
    (q.message!=null?'<button type="button" class="linkbtn" data-goto-msg="'+q.message+'">Source</button>':'')+
    '<button type="button" class="iconbtn quoterm" data-quote-remove="'+i+'" aria-label="Remove this quote">✕</button></div><blockquote>'+esc(q.text.length>400?q.text.slice(0,400)+'…':q.text)+'</blockquote></div>').join('');
}
$('#quoteList').addEventListener('click',e=>{
  const rm=e.target.closest('[data-quote-remove]');if(rm){setQuotes(quotes.filter((_,i)=>i!==Number(rm.dataset.quoteRemove)));$('#prompt').focus();return;}
  const go=e.target.closest('[data-goto-msg]');if(go)reveal(Number(go.dataset.gotoMsg));
});
{let lastMention=null;$('#prompt').addEventListener('input',()=>{const m=mentionOf($('#prompt').value);if(m!==lastMention){lastMention=m;updateComposer();}});}
function switchProject(next,session){
  saveDraft();
  const url=new URL(location.href);url.searchParams.set('project',next);url.hash=session?'studio':page;
  if(session)url.searchParams.set('session',session);else url.searchParams.delete('session');
  location.assign(url.href);
}
function projectMenu(){
  // Projects with a running task are marked "● running", so parallel work is visible from any project.
  const busy=new Set([...(state.running||[]).map(r=>r.project),...(state.active?[projectId]:[])]);
  const picker=$('#projectPicker'),key=JSON.stringify([state.projects,[...busy]]);
  if(picker.dataset.key!==key){
    picker.replaceChildren(...state.projects.map(p=>{const option=new Option(p.name+(busy.has(p.id)?' ● running':''),p.id);option.title=p.folder;return option;}),...onPhone?[]:[new Option('+ Add project…','add')]);
    picker.dataset.key=key;
  }
  picker.disabled=pending;picker.value=projectId;picker.title=state.project.folder;
  $('#projectMore').disabled=pending;
  $('#crumbProject').textContent=state.project.name;$('#crumbProject').title=state.project.folder;
}
$('#projectPicker').onchange=e=>{
  const next=e.target.value;
  if(next!=='add'){switchProject(next);return;}
  e.target.value=projectId;$('#projectForm').reset();$('#projectError').textContent='';$('#newProject').showModal();
};
$('#closeProject').onclick=()=>$('#newProject').close();
const nameManager=createNameManager({api,project:()=>state?.project,refresh,toast,
  onProjectRenamed:project=>{state.project=project;state.projects=state.projects.map(p=>p.id===project.id?project:p);projectMenu();},
  onSessionRenamed:(session,title)=>{
    for(const rows of [state.sessions,archivedSessions])for(const row of rows)if(row.id===session)row.title=title;
    if(selectedSession?.id===session)selectedSession={...selectedSession,title};
    history();crumb();
  },
  onProjectDeleted:next=>switchProject(next)
});
const desktopProjects=createDesktopProjects({api,project:()=>projectId,onImported:async()=>{
  const loaded=await refresh();if(loaded){archivesLoaded=false;if(showArchived)await loadArchives();navigate('sessions');}return loaded;
}});
$('#projectForm').onsubmit=async e=>{
  e.preventDefault();const submit=e.submitter||$('#projectForm .send');submit.disabled=true;
  try{const p=await api('projects',{name:$('#projectName').value,folder:$('#projectFolder').value,createFolder:$('#createFolder').checked});switchProject(p.id);}
  catch(error){$('#projectError').textContent=error.message;}finally{submit.disabled=false;}
};
function navigate(p){
  closeSessionMenu();
  page=p;for(const name of Object.keys(headings))$('#'+name).hidden=name!==p;
  document.body.dataset.page=p;
  all('.nav[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p));
  if(p==='analytics'){lastStats=0;refresh();}
  if(p==='search')setTimeout(()=>search.focus());
  if(p==='sessions'&&showArchived)loadArchives();
  crumb();
}
for(const b of all('[data-page]'))b.onclick=()=>navigate(b.dataset.page);
function openSession(value){saveDraft();setId(value);navigate('studio');refresh();}
let claudeSearchVersion=0,claudeAttaching=false,claudeAttachRequest=null;
async function findClaudeSessions(){
  const version=++claudeSearchVersion;
  $('#claudePickerError').textContent='';$('#claudePickerStatus').textContent='Looking across saved Claude project folders…';$('#claudeSessionList').replaceChildren();
  try{
    const result=await api('claude-sessions?query='+encodeURIComponent($('#claudeQuery').value.trim()));
    if(version!==claudeSearchVersion)return;
    $('#claudePickerStatus').textContent=result.sessions.length?'Showing '+result.sessions.length+' of '+result.total+' saved sessions.':'No saved sessions match.';
    for(const s of result.sessions){
      const button=document.createElement('button');button.type='button';button.className='claudesession';
      const title=document.createElement('strong');title.textContent=s.title;
      const folder=document.createElement('small');folder.textContent=s.folder||s.location;
      const detail=document.createElement('small');detail.textContent=s.id+' · '+sizeLabel(s.size)+' · '+new Date(s.modified).toLocaleString();
      button.append(title,folder,detail);
      button.onclick=async()=>{
        if(claudeAttaching)return;
        claudeAttaching=true;$('#closeClaudePicker').disabled=true;
        for(const b of $('#claudePicker').querySelectorAll('button,input'))b.disabled=true;
        $('#claudePickerError').textContent='';$('#claudePickerStatus').textContent='Copying '+sizeLabel(s.size)+' into Relay…';
        if(claudeAttachRequest?.key!==s.key)claudeAttachRequest={key:s.key,requestKey:newKey()};
        try{
          const result=await api('claude-sessions',claudeAttachRequest);
          $('#claudePicker').close();openSession(result.session);setMode('claude',{keepAccess:true});
          toast('Session attached to '+state.project.name+'. Send a message to start Relay’s fork.');claudeAttachRequest=null;
        }catch(error){$('#claudePickerError').textContent=error.message;$('#claudePickerStatus').textContent='Attachment not confirmed. Retry this session to check the same request.';}
        finally{claudeAttaching=false;for(const b of $('#claudePicker').querySelectorAll('button,input'))b.disabled=false;}
      };
      $('#claudeSessionList').append(button);
    }
  }catch(error){if(version===claudeSearchVersion){$('#claudePickerError').textContent=error.message;$('#claudePickerStatus').textContent='';}}
}
$('#continueClaude').onclick=()=>{
  if(!state)return;
  $('#claudeDestination').textContent=state.project.name;$('#claudeDestinationFolder').textContent=state.project.folder;
  $('#claudePicker').showModal();findClaudeSessions();
};
$('#closeClaudePicker').onclick=()=>$('#claudePicker').close();
$('#claudePicker').addEventListener('cancel',e=>{if(claudeAttaching)e.preventDefault();});
$('#claudeSearch').onsubmit=e=>{e.preventDefault();if(!claudeAttaching)findClaudeSessions();};
$('#new').onclick=()=>{if(pending)return;saveDraft();setId('');navigate('studio');alertMsg();render();openTeamSetup();};
function crumb(){
  $('#teamSetupOpen').disabled=!state||pending;
  $('#exportWrap').hidden=!id||page!=='studio';
  const s=currentSession();
  $('#archivedSession').hidden=!id||!s?.archived;
  $('#restoreSession').disabled=sessionActionBusy||pending;
  $('#crumb').textContent=page==='studio'?(s?.title||'New session'):headings[page];
  $('#crumb').title=$('#crumb').textContent;
}

/* ---------- Workflow selection ---------- */
const modeSelect=$('#mode'),accessSelect=$('#access');
function setMode(mode,{keepAccess=false}={}){
  const previous=modeSelect.value;modeSelect.value=mode;
  // Asking a single agent defaults to read-only. Changing mode never raises access on its own.
  if(!keepAccess&&routes[mode].group==='ask'&&routes[previous]?.group!=='ask')accessSelect.value='read';
  modeSelect.dataset.last=mode;store.set('relay.mode',mode);store.set('relay.access',accessSelect.value);
  store.set(modeKey(),JSON.stringify({mode,last:currentSession()?.last_task??null}));
  updateComposer();
}
// Each session opens on the agent or workflow it last used. Permissions stay as they are.
function restoreMode(){
  let saved=null;try{saved=JSON.parse(store.get(modeKey())||'null');}catch{}
  modeSelect.value=modeSelect.dataset.last=sessionMode(id?currentSession():null,saved,store.get('relay.mode'));
  updateComposer();
}
modeSelect.onchange=()=>{const next=modeSelect.value;modeSelect.value=modeSelect.dataset.last||next;setMode(next);};
accessSelect.onchange=()=>{store.set('relay.access',accessSelect.value);updateComposer();};
$('#newTask').onchange=()=>updateComposer();
{
  const m=store.get('relay.mode'),a=store.get('relay.access');
  const migrated=store.get('relay.collaborationDefault')==='1';
  modeSelect.value=migrated&&m?currentMode(m):(!m||['team','pair'].includes(m)?'collaborate':currentMode(m));accessSelect.value=accessLabels[a]?a:'full';
  if(!migrated){store.set('relay.collaborationDefault','1');store.set('relay.mode',modeSelect.value);}
  modeSelect.dataset.last=modeSelect.value;
}
function planHTML(mode,access){
  const stages=routes[mode].stages.map((s,i)=>({...s,i})).filter(s=>!s.when);
  return stages.map(s=>{const i=s.i;
    const a=stageAccess(mode,i,access),off=state&&stageAgents(s).some(x=>!state.agents[x]);
    return '<span class="pstep'+(off?' off':'')+'" style="--agent:'+agentColor(s.agent)+'" title="'+esc(agentName(s.agent)+' · '+s.stage+' · '+accessLabels[a]+(off?' · offline':''))+'">'+dot(s.agent)+'<b>'+esc(agentName(s.agent))+'</b><span>'+esc(s.stage)+'</span><em class="acc '+a+'">'+(a==='read'?'read':a==='project'?'edits':'full')+'</em></span>';
  }).join('<i class="arrow" aria-hidden="true">→</i>')+(mode==='continued'?'<span class="plannote">Can consult Codex once, then continue</span>':routes[mode].stages.some(s=>s.when)?'<span class="plannote">'+(()=>{const n=state?.settings?.discussionRounds??2;return n?'+ up to '+n+' revision round'+(n>1?'s':'')+' while objections remain':'Decides right after the first challenge';})()+' · 1 repair round if verification fails</span>':'');
}
// Questions asked on the side ("Ask Codex now") run next to the session's task but are never it.
const mainTasks=()=>tasks.filter(t=>!t.side);
const sideTask=taskId=>taskId!=null&&!!tasks.find(t=>t.id===taskId)?.side;
// The session's task that is still in progress (or waiting on the user), which can take direction.
function openChain(){
  const list=chains(),chain=list.find(c=>state?.active&&c.ids.has(state.active.id))||list.at(-1);
  return chain&&['running','queued',...recoverableStates].includes(chain.latest.state)&&(chain.latest.state==='running'||mainTasks().at(-1)?.id===chain.latest.id)?chain:null;
}
function messageTarget(text=$('#prompt').value){
  const target=id&&!$('#newTask').checked?openChain():null;
  const mention=mentionOf(text);
  return target&&(!mention||composerMode(target.mode)===composerMode(mention))?target:null;
}
let overlapChoice='';
function projectPeers(){
  const jobs=projectRunning(state||{}).filter(j=>!j.side);
  return jobs.some(j=>j.session===id)?[]:jobs;
}
const peerKey=jobs=>JSON.stringify([id,...jobs.map(j=>j.task)]);
$('#cancelOverlap').onclick=()=>{overlapChoice='';updateComposer();$('#prompt').focus();};
function peerList(jobs){
  return jobs.map(j=>{
    const description=state.quests?.cards.find(c=>c.id===j.task)?.summary||j.title||'Task #'+j.task;
    return esc(agentName(j.agent))+' · '+esc(description)+(j.started?' · started '+ago(Date.now()+skew-j.started):'');
  }).join('<br>');
}
const overlapWarning='These sessions share files. Edits can conflict. Undo is unavailable for overlapping writers.';
function showOverlap(jobs,read){
  const box=$('#overlap'),actions=$('#overlapActions');
  if(read||!jobs.length||overlapChoice!==peerKey(jobs))overlapChoice='';
  box.hidden=!jobs.length;
  actions.hidden=!overlapChoice;
  box.classList.toggle('confirm',!!overlapChoice);
  if(box.hidden)return;
  const list=peerList(jobs);
  const hint=read?'Read only · Can run alongside other sessions.':overlapChoice?
    overlapWarning:'Send to choose whether to run together or queue.';
  const html='<strong>Running in this project</strong><br>'+list+'<br>'+hint;
  if($('#overlapInfo').innerHTML!==html)$('#overlapInfo').innerHTML=html;
}
function updateComposer(){
  $('#teamSetupOpen').disabled=pending||!state;
  const continued=continuedSession();
  for(const option of modeSelect.options){
    option.disabled=!!continued&&!['claude','codex'].includes(option.value);
    if(option.value==='codex')option.textContent=continued?'Consult Codex':'Ask Codex';
  }
  if(continued&&!attachedMode(modeSelect.value))modeSelect.value='claude';
  const target=messageTarget(),mention=mentionOf($('#prompt').value);
  const active=state?.active,mode=composerMode(target?.mode||mention||modeSelect.value),access=target?.access||accessSelect.value,r=routes[mode];
  if(target){if(!continued)modeSelect.value=mode;accessSelect.value=access;}
  modeSelect.disabled=!!target;accessSelect.disabled=!!target;
  $('#stop').hidden=!active||active.session===id;
  $('#stop').textContent='View running task';
  const direct=$('#newTask'),canDirect=!!(id&&openChain());
  $('#directionToggle').hidden=!canDirect;
  const live=!!target&&target.latest.state==='running'&&active?.id===target.latest.id&&!active.stopping&&active.agent!=='relay';
  $('#intervene').hidden=!live;
  $('#intervene').disabled=!live||pending||attach.uploading;
  if(!canDirect)direct.checked=false;
  const asDirection=!!target;
  document.body.classList.toggle('directing',asDirection);
  // A new task here starts now unless this project is running, every task slot is in use, new starts
  // are paused for a restart, or a running task uses this folder (the server works that out: startsNow).
  const peers=asDirection||pending?[]:projectPeers();
  showOverlap(peers,access==='read');
  const queues=!asDirection&&(peers.length?state.hold||state.slots.used>=state.slots.limit:active||state?.startsNow===false);
  $('#sendLabel').textContent=peers.length&&access!=='read'?'Choose…':queues?'Queue task':'Send';
  $('#send').title=asDirection?'Add to this task; pending messages are included together in its next agent turn.':'Start a separate task.';
  const conversationalAnswer=asDirection&&mode==='collaborate'&&['asking','error','interrupted','blocked'].includes(target.latest.state);
  $('#prompt').placeholder=live?'Send a follow-up, or choose Intervene to change direction now…':conversationalAnswer?'Reply here to continue the work…':asDirection?(recoverableStates.includes(target.latest.state)?'Add context for when you resume or retry this task…':'Add to the current task. Messages are picked up together after the current turn…'):'Describe what you want done…';
  $('#send').disabled=pending||sessionActionBusy||!state||attach.uploading;
  // Ask now: while this session's task runs, a read-only question to one agent starts next to it
  // instead of waiting for the task's next turn. Not in attached Claude sessions (one saved session).
  const askable=!!(id&&!continued&&state?.active?.session===id&&!mention);
  $('.askgroup').hidden=!askable;
  for(const b of all('[data-ask]')){
    b.disabled=pending||!state||attach.uploading||!state.agents[b.dataset.ask];
    b.title=state&&!state.agents[b.dataset.ask]?agentName(b.dataset.ask)+' is offline.':'Ask '+agentName(b.dataset.ask)+' this now, read-only. It starts next to the running task instead of waiting for its next turn; the task doesn’t receive it.';
  }
  sideNote();
  $('#attach').disabled=attach.count>=10;
  $('#plan').innerHTML=(mention?'<span class="mentionnote">'+(continued&&mention==='codex'?'Consult Codex, then return to Claude':'Just this message → '+esc(agentName(mention)))+'</span>':'')+'<span class="plansummary">'+esc(r.summary)+'</span><span class="steps">'+planHTML(mode,access)+'</span>';
  const hints=[];
  if(continued)hints.push('Saved Claude session '+continued.sourceId.slice(0,8)+' · '+(continued.ready?'continuing Relay’s copy':'forks on your first message')+'. Use @codex or Consult Codex for design, review or implementation with your selected permissions, then Claude continues. Codex receives Claude’s brief and the Relay thread, not its private history.');
  const offline=[...new Set(r.stages.flatMap(stageAgents))].filter(a=>state&&!state.agents[a]);
  if(offline.length)hints.push(offline.map(agentName).join(' and ')+(offline.length>1?' are':' is')+' offline. '+' Install or sign in to the CLI, or choose another workflow.');
  const builds=r.stages.some((s,i)=>stageAccess(mode,i,'full')!=='read');
  if(builds&&access==='read')hints.push('Read only: no agent in this workflow can change files. Choose Project edits or Full access to build.');
  else if(access==='full'&&builds)hints.push('Full access can reach files outside this project using your Windows permissions.');
  for(const agent of [...new Set(r.stages.flatMap(stageAgents))]){const support=state?.permissions?.support?.[agent]?.[access];if(support?.text)hints.push(agentName(agent)+': '+support.text);}
  $('#accesshint').innerHTML=hints.map(esc).join('<br>');
  const others=state?.running||[],slots=state?.slots,extra=[];
  if(state?.hold)extra.push('New starts are paused for a restart: a new task waits until you restart Relay or resume new starts.');
  if(others.length){
    const where=[...new Set(others.map(o=>o.name))].map(n=>'<b>'+esc(n)+'</b>').join(', ');
    const fate=active||state.hold?'':state.startsNow?' Yours can start alongside '+(others.length===1?'it':'them')+' ('+slots.used+' of '+slots.limit+' at once).':
      slots&&slots.used>=slots.limit?' Yours will queue: '+slots.limit+' task'+(slots.limit===1?'':'s')+' at a time'+(slots.dailyLimit?' while a daily spending limit is set':'')+'.':' Yours will queue: a running task is using this project’s folder.';
    extra.push('Running in '+where+'.'+fate+' <button type="button" class="linkbtn" id="openElsewhere">Open running task</button>');
  }
  if(extra.length)$('#accesshint').innerHTML+=(hints.length?'<br>':'')+extra.join('<br>');
  $('#accesshint').hidden=!$('#accesshint').innerHTML;
  $('#accesshint').classList.toggle('warn',offline.length>0||(builds&&access==='read'));
  $('#workflowNotice').textContent=asDirection?'· continuing '+r.label+' · '+accessLabels[access]:offline.length?'· agent offline':builds&&access==='read'?'· read only':'';
  // With the controls folded away, this button still says where the message goes and with what access.
  // The fold hides the reason a task would queue, so the button itself says so (the reason is inside).

  $('#composerMoreLabel').textContent=(asDirection?'Continuing '+r.label:r.label)+' · '+accessLabels[access]+(offline.length?' · agent offline':'')+(queues?' · will queue':'');
  $('#composerMore').classList.toggle('warn',offline.length>0||(builds&&access==='read'));
}
// Side questions running in this session, each with Stop.
function sideNote(){
  const el=$('#sidenote');if(!el)return;
  const list=(state?.sides||[]).filter(r=>r.session===id);
  el.hidden=!list.length;
  el.innerHTML=list.map(r=>'<span>'+esc(agentName(r.agent))+' is answering your side question · started <span data-ago="'+esc(String(r.started||''))+'">'+esc(r.started?ago(Date.now()+skew-r.started):'')+'</span></span> <button type="button" class="linkbtn" data-stop-side="'+r.task+'">Stop</button>').join('<br>');
}
$('#sidenote').addEventListener('click',async e=>{
  const b=e.target.closest('[data-stop-side]');if(!b)return;
  b.disabled=true;
  try{await api('stop',{id,task:Number(b.dataset.stopSide)});toast('Side question stopped.');}catch(err){alertMsg(err.message);}
  await refresh();
});
function composerControls(open){
  $('#composer').classList.toggle('showcontrols',open);
  $('#composerMore').setAttribute('aria-expanded',String(open));
  $('#composerMore').title=open?'Hide attachments, saved prompts, workflow and permissions':'Show attachments, saved prompts, workflow and permissions';
}
$('#composerMore').onclick=()=>{
  const anchor=readingAnchor(),open=!$('#composer').classList.contains('showcontrols');
  store.set('relay.composerControls',open?'open':null);composerControls(open);restoreAnchor(anchor);
  if(open)$('#mode').disabled?$('#attach').focus():$('#mode').focus();
};
composerControls(store.get('relay.composerControls')==='open');
$('#accesshint').addEventListener('click',e=>{if(e.target.id==='openElsewhere'&&state?.elsewhere)switchProject(state.elsewhere.project,state.elsewhere.session);});
$('#stop').onclick=()=>{if(state?.active)openSession(state.active.session);};

/* ---------- Team strip and studio ---------- */
function roster(){
  const html=ids.map(key=>{
    // Build together: an agent with a running lane is working, with its own phase.
    const lane=state?.active?.lanes?.find(l=>l.agent===key&&l.state==='running');
    const p=people[key],on=state?.active?.lanes?.length?!!lane:state?.active?.agent===key,available=state?.agents[key];
    const model=state?.settings?.[key+'Model'];
    const availability={limits:state?.providerLimits,accountQuotas:state?.accountQuotas,models:{[key]:model}};
    const lim=effectiveLimit(availability,key,Date.now()+skew)||state?.providerLimits?.[key];
    // The team strip describes this project, like the room above it.
    const side=(state?.sides||[]).filter(r=>r.agent===key).length;
    const away=projectRunning(state).filter(r=>r.agent===key&&r.task!==state?.active?.id&&!r.side).length;
    const status=on?((lane?lane.phase:state.active.phase)||'Working')+(side?' · +side question':''):available===false?'Offline':side?'Answering a side question':away?(away>1?'Other tasks ×'+away:'Other task'):sleeping(lim,Date.now()+skew,model)?'Asleep':quotaUncertain(availability,key,Date.now()+skew)?'Limits stale \u00b7 availability unknown':available?(lim?.manualWakeAt?'Available · unconfirmed':otherModelLimited(lim,Date.now()+skew,model)?'Idle · '+lim.model+' limited':'Idle'):'Offline';
    const used=totals(latestRows.filter(r=>r.agent===key&&r.day===dateKey(new Date())));
    const allowance=sleeping(lim,Date.now()+skew,model)?limitLabel(lim,Date.now()+skew):'';
    const usage=(used.runs&&!used.metered?'Usage unreported':compact(tokenSum(used))+' tokens today')+(allowance?' · '+allowance:'');
    return '<button class="party'+(on?' on':'')+'" data-select="'+key+'" title="Ask '+p.name+'" style="--agent:'+p.color+'"><span class="portrait"><canvas></canvas></span><span class="who"><strong>'+p.name+'</strong><small>'+esc(p.role)+'</small></span><span class="state '+(on||side||away?'busy':available?'':'off')+'" title="'+esc(status)+'">'+esc(status)+'</span>'+quotaSummaryHTML(state?.accountQuotas?.[key],Date.now()+skew)+'<span class="agent-metrics"><small class="agent-usage" title="This project&#39;s recorded tokens today. Account quotas are shown separately.">'+esc(usage)+'</small>'+quotaHTML(state?.accountQuotas?.[key],Date.now()+skew)+'</span></button>';
  }).join('')+((buttons)=>buttons?'<div class="wake-controls">'+buttons+'</div>':'')(ids.map(a=>wakeButtons(a)).join(''));
  if($('#roster').dataset.html===html)return;
  $('#roster').dataset.html=html;$('#roster').innerHTML=html;
  for(const b of all('[data-select]')){drawPerson(b.querySelector('canvas'),b.dataset.select);b.onclick=()=>{setMode(b.dataset.select);$('#prompt').focus();};}
}
// The working agent's portrait animates in the team strip (static under reduced motion).
(function animatePortraits(){
  let last=0;
  const tick=t=>{
    if(t-last>240){
      last=t;
      for(const b of all('.party.on'))drawPerson(b.querySelector('canvas'),b.dataset.select,reduced.matches?0:t,false,true);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();
function studioMode(){
  const pref=store.get('relay.studio');
  if(pref==='expanded'||pref==='compact')return pref;
  return onPhone?'compact':'expanded';
}
function applyStudio(){
  const focus=store.get('relay.studio.focus')==='true';
  const mode=focus?'expanded':studioMode();
  document.body.classList.toggle('studio-focus',focus);
  $('#panelToggle').setAttribute('aria-expanded',String(!focus&&document.body.classList.contains('sideopen')));
  $('#studioFocus').setAttribute('aria-pressed',String(focus));
  $('#chatFocus').setAttribute('aria-pressed',String(!focus));
  $('#stage').dataset.view=mode;
  $('#studioToggle').setAttribute('aria-pressed',String(mode==='expanded'));
  $('#studioToggle').title=mode==='expanded'?'Collapse the studio to a team strip':'Show the studio';
}
$('#studioToggle').onclick=()=>{const anchor=readingAnchor();if(store.get('relay.studio.focus')==='true')store.set('relay.studio.focus','false');store.set('relay.studio',studioMode()==='expanded'?'compact':'expanded');applyStudio();restoreStudioHeight();restoreAnchor(anchor);};
function setStudioFocus(enabled){
  const anchor=readingAnchor();store.set('relay.studio.focus',String(enabled));
  applyStudio();restoreStudioHeight();restoreAnchor(anchor);
}
$('#studioFocus').onclick=()=>setStudioFocus(true);
$('#chatFocus').onclick=()=>setStudioFocus(false);
const resizeStudio=$('#studioResize');
function studioHeight(value){
  const focus=store.get('relay.studio.focus')==='true';
  const available=$('#studio .center').clientHeight||innerHeight;
  const min=80,max=Math.max(min,Math.min(600,Math.floor(available*(focus?.55:$('#quests').hidden?.30:.44))));
  const height=Math.max(min,Math.min(max,Number.isFinite(value)?value:180));
  $('#stage').style.setProperty('--studio-height',height+'px');
  resizeStudio.setAttribute('aria-valuemin',String(min));resizeStudio.setAttribute('aria-valuemax',String(max));resizeStudio.setAttribute('aria-valuenow',String(Math.round(height)));
  return height;
}
function restoreStudioHeight(){
  const focus=store.get('relay.studio.focus')==='true';
  const boardVisible=!$('#quests').hidden;
  studioHeight(focus?innerHeight*.5:boardVisible?Number(store.get('relay.boardHeight'))||innerHeight*.32:Number(store.get('relay.studio.chatHeight'))||Math.min(160,innerHeight*.105));
}
function saveStudioHeight(value){
  // Resizing is a chat layout preference; immersive Studio keeps its own proportions.
  if(store.get('relay.studio.focus')==='true')setStudioFocus(false);
  store.set($('#quests').hidden?'relay.studio.chatHeight':'relay.boardHeight',studioHeight(value));
}
restoreStudioHeight();
let studioDrag=null;
resizeStudio.onpointerdown=e=>{if(e.button!==0)return;studioDrag={y:e.clientY,height:$('#scene').clientHeight};resizeStudio.setPointerCapture(e.pointerId);e.preventDefault();};
document.addEventListener('pointermove',e=>{if(studioDrag)studioHeight(studioDrag.height+e.clientY-studioDrag.y);});
function finishStudioDrag(){if(studioDrag){saveStudioHeight(Number(resizeStudio.getAttribute('aria-valuenow')));studioDrag=null;}}
resizeStudio.onlostpointercapture=finishStudioDrag;
document.addEventListener('pointerup',finishStudioDrag);
document.addEventListener('pointercancel',finishStudioDrag);
resizeStudio.onkeydown=e=>{if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;e.preventDefault();const n=e.key==='Home'?80:e.key==='End'?600:Number(resizeStudio.getAttribute('aria-valuenow'))+(e.key==='ArrowUp'?-24:24);saveStudioHeight(n);};
addEventListener('resize',restoreStudioHeight);
new ResizeObserver(restoreStudioHeight).observe($('#studio .center'));
function applyAgentDetails(){
  const expanded=store.get('relay.agentDetails')==='true';
  $('#stage').classList.toggle('agent-details',expanded);
  $('#agentDetails').setAttribute('aria-expanded',String(expanded));
  $('#agentDetails').textContent=expanded?'Less detail':'Agent details';
}
$('#agentDetails').onclick=()=>{store.set('relay.agentDetails',String(store.get('relay.agentDetails')!=='true'));applyAgentDetails();};
applyAgentDetails();
for(const button of all('.studio-rooms button'))button.addEventListener('click',()=>{store.set('relay.studio','expanded');applyStudio();});
$('#expand').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await $('#scene').requestFullscreen();}catch(e){alertMsg(e.message);}};

/* ---------- Task records ---------- */
// Tasks that share a root are one durable task: the original request plus any recovery attempts.
function chains(){
  const map=new Map();
  for(const t of mainTasks()){
    const root=t.root??t.id;
    if(!map.has(root))map.set(root,{root,tasks:[],mode:t.mode,text:t.text,access:t.access});
    map.get(root).tasks.push(t);
  }
  const messages=historyOwner===id?mergeMessages(controlRecords,records):records;
  for(const c of map.values()){
    c.latest=c.tasks.at(-1);c.ids=new Set(c.tasks.map(t=>t.id));
    c.messages=messages.filter(m=>m.task!=null&&c.ids.has(m.task));
    c.started=c.tasks.find(t=>t.started)?.started??null;
    c.finished=c.latest.finished;
  }
  return [...map.values()];
}
function stageStatus(chain){
  const stages=routes[chain.mode]?.stages||[];
  const running=state?.active&&chain.ids.has(state.active.id);
  const lastStepWithOutput=Math.max(-1,...chain.messages.filter(m=>m.state==='done').map(m=>m.step));
  return stages.map((s,i)=>{
    const tries=chain.messages.filter(m=>m.step===i),last=tries.at(-1);
    let status=last?last.state:'waiting';
    // Both agents at once: the stage is done when each agent's latest try is done (or skipped).
    if(s.parallel&&last){const latest=[...new Map(tries.map(m=>[m.author,m])).values()];const bad=latest.find(m=>!['done','skipped'].includes(m.state));status=bad?bad.state:last.state;}
    if(running&&state.active.step===i)status='running';
    if(last&&status!=='done'&&status!=='running'&&lastStepWithOutput>i)status='skipped';
    return {...s,index:i,status,attempts:s.parallel?Math.max(0,...tries.map(m=>m.attempt||1)):tries.length,agent:s.parallel?s.agent:last?.author||s.agent,message:last};
  });
}
function recoveryStep(chain){
  const t=chain.latest,stages=routes[chain.mode].stages;
  const own=chain.messages.filter(m=>(t.id==null||m.task===t.id)&&m.step!=null),last=own.at(-1);
  let step=last?(!['done','skipped'].includes(last.state)?last.step:last.step+1):t.start_step||0;
  if(t.mode==='collaborate'&&t.collaboration)step=t.collaboration.phase;
  if(last?.state==='done'&&chain.messages.some(m=>m.stage==='Direction'&&!m.delivered&&(t.finished==null||m.created<=t.finished)))step=last.step;
  if(last?.state==='done'&&stages[last.step]?.parallel&&own.some(m=>m.step===last.step&&!['done','skipped'].includes(m.state)))step=last.step;
  if(t.mode==='collaborate'&&t.collaboration)step=t.collaboration.phase;
  return {step,message:last};
}
function pairDecisionRecovery(chain,resumeStep=recoveryStep(chain).step){
  if(chain.mode!=='pair'||!['blocked','error','interrupted','stopped','paused','waiting_limit'].includes(chain.latest.state))return null;
  const step=routes.pair.stages.findIndex(s=>s.role==='assign');
  if(resumeStep<=step)return null;
  const decided=chain.messages.findLast(m=>m.state==='done'&&m.step===step);
  const parsed=decided?.control?.assignments||assignments(decided?.text);
  if(parsed.found&&parsed.value&&!parsed.problem)return null;
  return {step,kind:'decision',title:'Decide needs assignments',action:'Retry Decide',
    detail:'Decide '+(parsed.problem?parsed.problem:'did not save a valid relay-assignments block')+'. Add direction describing the work, then retry Decide. Saved files are kept.'};
}
function recoveryPoint(chain){
  const t=chain.latest;
  if(!recoverableStates.includes(t.state)||t.started==null)return null;
  if(mainTasks().at(-1)?.id!==t.id)return null;
  const point=recoveryStep(chain),last=point.message;
  let step=point.step;
  const stages=routes[chain.mode].stages;
  if(t.state==='blocked'){const repair=stages.findLastIndex(s=>s.role==='repair');if(repair>=0)step=repair;}
  if(t.state==='blocked'&&chain.mode==='pair'){
    const review=stages.findIndex(s=>s.role==='cross-review');
    if(review>=0&&step>review)step=review;
  }
  const decision=pairDecisionRecovery(chain,step);
  if(decision)step=decision.step;
  if(step>=stages.length)return null;
  return {step,stage:stages[step],next:stages[step+1],message:last};
}
function evidence(messages){
  const files=new Set(),checks=[];
  for(const m of messages){for(const f of m.files||[])files.add(f);for(const c of m.checks||[])checks.push(c);}
  return {files:[...files],checks};
}
// The task-level pair badge describes this attempt's final Relay Check. Earlier attempts and
// agent-reported commands remain on their own messages, not as verification of the current work.
function verificationEvidence(chain){
  if(chain.mode!=='pair')return evidence(chain.messages);
  const own=chain.messages.filter(m=>m.task===chain.latest.id),ev=evidence(own);
  const check=own.findLast(m=>m.author==='relay'&&routes.pair.stages[m.step]?.role==='integrate');
  const changed=own.findLast(m=>m.state!=='skipped'&&(['assign','pair-build','pair-fix'].includes(routes.pair.stages[m.step]?.role)||
    (m.author!=='relay'&&routes.pair.stages[m.step]?.role==='integrate')));
  ev.checks=check&&(!changed||own.indexOf(check)>own.indexOf(changed))?check.checks||[]:[];
  return ev;
}
function relative(file){
  const root=(state?.sessions.find(s=>s.id===id)?.folder||state?.project.folder||'').replace(/\\/g,'/').toLowerCase();
  const f=String(file).replace(/\\/g,'/');
  return root&&f.toLowerCase().startsWith(root+'/')?f.slice(root.length+1):f;
}
function verificationHTML(ev,label){
  const failed=ev.checks.filter(c=>!c.ok).length;
  const parts=[];
  parts.push(ev.files.length?'<span class="ev">'+ev.files.length+' file'+(ev.files.length>1?'s':'')+' changed</span>':'');
  if(ev.checks.length)parts.push('<span class="ev '+(failed?'bad':'good')+'">'+ev.checks.length+' command'+(ev.checks.length>1?'s':'')+' run'+(failed?', '+failed+' failed':', all passed')+'</span>');
  else parts.push('<span class="ev dim">No checks recorded. '+esc(label)+'</span>');
  return parts.filter(Boolean).join('');
}
const rolePhase={investigate:'Investigating together',assign:'Splitting the work','pair-build':'Building together','cross-review':'Reviewing each other','pair-fix':'Fixing review findings',integrate:'Merging',understand:'Discussing approach',propose:'Discussing approach',challenge:'Discussing approach',revise:'Discussing approach',decide:'Deciding',build:'Building',repair:'Building',verify:'Verifying'};
const roleVerb={investigate:'investigating',assign:'splitting the work','pair-build':'building','cross-review':'reviewing',integrate:'merging the work','pair-fix':'fixing',understand:'framing the goal',propose:'proposing',challenge:'challenging the proposal',revise:'revising',decide:'recording the decision',build:'building',repair:'repairing',verify:'verifying the changes'};
const verdictLabels={pass:'Verification passed',changes:'Verification asked for changes',unverified:'Could not verify'};
// One line describing where the team is: "Discussing approach · Claude Code raised 2 concerns · Codex revising".
function teamSummary(chain,running){
  if(chain.mode==='collaborate'){
    if(running)return state.active.phase;
    if(chain.latest.note)return chain.latest.note;
    if(chain.latest.state!=='done')return '';
    const reviews=chain.messages.filter(m=>m.step===3&&m.state==='done');
    return reviews.length?['claude','codex'].map(a=>agentName(a)+': '+(verdictLabels[messageVerdict(reviews.findLast(m=>m.author===a))]||'Review not verified')).join(' · '):'Request handled directly';
  }
  const stages=routes[chain.mode]?.stages||[];
  if(!stages.some(s=>s.role))return '';
  const role=m=>stages[m.step]?.role,done=chain.messages.filter(m=>m.state==='done'&&m.step!=null);
  const current=running?stages[state.active.step]:null,parts=[];
  if(current)parts.push(state.active.pausing?'Pausing after this stage':rolePhase[current.role]);
  const challenge=done.filter(m=>role(m)==='challenge').at(-1),check=done.filter(m=>role(m)==='verify').at(-1);
  const lastDecide=done.filter(m=>role(m)==='decide').at(-1);
  if(check&&(!lastDecide||check.id>lastDecide.id))parts.push(verdictLabels[messageVerdict(check)]||'Verified');
  else if(lastDecide)parts.push(chain.messages.some(m=>m.stage==='Direction'&&m.id>lastDecide.id)?'New direction: decision will be revisited':'Decision recorded');
  else if(challenge){const n=(challenge.control?challenge.control.objections:objections(challenge.text))?.length||0;parts.push(n?agentName(challenge.author)+' raised '+n+' concern'+(n>1?'s':''):'No open objections');}
  if(current)parts.push((state.active.lanes?.length>1?'Both agents':state.active.lanes?.length?agentName(state.active.lanes[0].agent):agentName(state.active.agent))+' '+roleVerb[current.role]);
  return parts.join(' · ');
}
// The current decision record, condensed. The full text stays in the conversation.
function decisionHTML(chain){
  const stages=routes[chain.mode]?.stages||[];
  const m=chain.messages.filter(x=>x.state==='done'&&stages[x.step]?.role==='decide').at(-1);
  if(!m)return '';
  const part=(name,label)=>{const body=messageSection(m,name);return body?'<div class="dpart"><span class="evlabel">'+label+'</span><div class="md">'+markdown(body.slice(0,1400))+'</div></div>':'';};
  const chosen=messageSection(m,'chosen approach')||(m.control?.summary||summary(m.text,160));
  return '<details class="decisionrec" data-decision-rec><summary><span class="evlabel">Decision</span><span class="dchosen">'+esc(summary(chosen,150))+'</span></summary>'+
    part('remaining uncertainty','Remaining uncertainty')+part('next action','Next action')+part('acceptance checks?','Acceptance checks')+
    '<button type="button" class="linkbtn" data-goto="'+m.id+'">Open full decision</button></details>';
}
// The team's shared brief (a brief stage, or the Understand stage in older tasks): goal, constraints, assumptions and checks.
function briefHTML(chain){
  const stages=routes[chain.mode]?.stages||[];
  const m=chain.messages.filter(x=>x.state==='done'&&(stages[x.step]?.role==='understand'||stages[x.step]?.brief)&&x.step<stages.length-1).at(-1);
  if(!m)return '';
  const part=(name,label)=>{const body=messageSection(m,name);return body&&!/^none\b/i.test(body)?'<div class="dpart"><span class="evlabel">'+label+'</span><div class="md">'+markdown(body.slice(0,1200))+'</div></div>':'';};
  const goal=messageSection(m,'goal');
  const parts=part('constraints','Constraints')+part('assumptions','Assumptions')+part('acceptance checks?','Acceptance checks')+part('blockers','Blockers');
  if(!goal&&!parts)return '';
  return '<details class="decisionrec briefrec" data-brief-rec><summary><span class="evlabel">Brief</span><span class="dchosen">'+esc(summary(goal||m.control?.summary||m.text,150))+'</span></summary>'+parts+
    '<button type="button" class="linkbtn" data-goto="'+m.id+'">Open full brief</button></details>';
}
// Next tasks the builder or reviewer suggested under "## Follow-ups", offered once a task is done.
function followUps(chain){
  const stages=routes[chain.mode]?.stages||[];
  const items=[];
  for(const m of chain.messages.filter(x=>x.state==='done'&&['result','review'].includes(stages[x.step]?.deliverable)).reverse()){
    if(m.control){if(m.control.followUps.length){items.push(...m.control.followUps);break;}continue;}
    const body=section(m.text,'follow-?ups?|suggested next (steps|tasks)');
    if(!body)continue;
    for(const l of body.split('\n')){
      const t=l.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)/)?.[1]?.replace(/\*\*/g,'').trim();
      if(t&&!/^(none|n\/a)\b/i.test(t)&&!items.includes(t))items.push(t);
    }
    if(items.length)break;
  }
  return items.slice(0,3);
}
function verdictHTML(chain){
  const stages=routes[chain.mode]?.stages||[];
  if(!stages.some(s=>s.role==='verify'))return '';
  const check=chain.messages.filter(m=>m.state==='done'&&stages[m.step]?.role==='verify').at(-1);
  if(!check)return '<span class="ev dim">Review not performed</span>';
  const v=messageVerdict(check);
  return '<span class="ev '+(v==='pass'?'good':v==='changes'?'bad':'dim')+'">'+esc(agentName(check.author)+' review: '+({pass:'Pass',changes:'Changes needed',unverified:'Could not verify'}[v]||'No verdict'))+'</span>';
}
// Restore points (undo and the change view) for one durable task.
function snapFor(chain){return snaps.filter(s=>chain.ids.has(s.task));}
function changesRow(chain,running){
  const list=snapFor(chain);
  if(!list.length)return '';
  const row=inner=>'<div class="changesrow"><span class="evlabel">Changes</span>'+inner+'</div>';
  // Restore points off for this project (by setting, or automatically for a very large project).
  const off=list.at(-1)?.state==='off'?list.at(-1).coverage:null;
  if(off&&!list.some(s=>s.state==='ready'&&s.count))return row('<span class="muted small" title="'+esc('Change this in Notebook → Project profile → Restore points.')+'">'+esc((off.reason||'Restore points are off for this project.')+(off.git?' Use git to undo changes.':' Relay’s undo isn’t available for this task.'))+'</span>');
  // While the task runs: what the restore point covers, as soon as it is taken.
  if(running){
    const cov=list.at(-1)?.coverage;
    if(list.at(-1)?.state!=='taking')return '';
    if(!cov)return row('<span class="muted small">Saving a restore point…</span>');
    if(!cov.skipped)return row('<span class="muted small">Restore point saved · undo covers '+fmt(cov.files)+(cov.only?' assigned':' project')+' files</span>');
    const names=cov.examples.join('\n')+(cov.skipped>cov.examples.length?'\n…and '+(cov.skipped-cov.examples.length)+' more':'');
    return row('<span class="ev bad" title="'+esc('Snapshot limits or unsupported file types; Relay keeps no content:\n'+names)+'">Restore point saved · '+cov.skipped+' file'+(cov.skipped>1?'s':'')+' not covered by undo</span>');
  }
  if(list.some(s=>s.state==='taking'))return row('<span class="muted small">Recording changes…</span>');
  const ready=list.filter(s=>s.state==='ready'&&s.count);
  if(!ready.length)return row('<span class="muted small">'+(list.some(s=>s.state==='failed')?'No restore point: Relay couldn’t record this task’s files.':'No project files changed.')+'</span>');
  const undone=ready.every(s=>s.undone),partial=!undone&&ready.some(s=>s.partial),count=ready.reduce((n,s)=>n+s.count,0);
  const label=ready.length===1?count+' file'+(count>1?'s':'')+' changed':'Files changed';
  return row('<span class="ev'+(undone?' dim':'')+'">'+label+(undone?' · undone':partial?' · partially restored':'')+'</span><button type="button" class="button" data-changes="'+chain.latest.id+'">View changes</button>'+
    (list.some(s=>s.shared_changes)?'<span class="muted small">Shared changes · Undo unavailable</span>':undone?'<button type="button" class="button" data-redo-task="'+chain.latest.id+'">Redo</button>':'<button type="button" class="button" data-undo-task="'+chain.latest.id+'" title="Put the files back the way they were before this task">'+(partial?'Undo the rest':'Undo')+'</button>'+(partial?'<button type="button" class="button" data-redo-task="'+chain.latest.id+'">Redo all</button>':'')));
}
function dchanges(c){
  const ready=snapFor(c).filter(s=>s.state==='ready'&&s.count);
  if(!ready.length||(state?.active&&c.ids.has(state.active.id)))return '';
  if(snapFor(c).some(s=>s.shared_changes))return '<button type="button" class="linkbtn" data-changes="'+c.latest.id+'">View shared changes</button>';
  const undone=ready.every(s=>s.undone);
  return '<div class="dactions"><button type="button" class="linkbtn" data-changes="'+c.latest.id+'">View changes</button><button type="button" class="linkbtn" '+(undone?'data-redo-task':'data-undo-task')+'="'+c.latest.id+'">'+(undone?'Redo':'Undo changes')+'</button></div>';
}
// The models a task runs with: its settings copy from submission, or from "Retry with model".
// These are the configured models; '' means the CLI default.
function taskModelsHTML(chain){
  const t=chain.latest,agents=[...new Set(routes[chain.mode]?.stages.flatMap(stageAgents)||[])].filter(a=>modelKeyOf(a));
  if(!agents.length)return '';
  const text=agents.map(a=>agentName(a)+' · '+modelName(a,t[modelKeyOf(a)])).join(' / ');
  return '<span class="muted tmodels" title="Models this task runs with (as configured when it was submitted or last retried). Settings only change new tasks; use Retry with model to change this one.">'+esc(text)+'</span>';
}
// "Retry with model": run the next attempt of this step on another model. Prefilled with the Settings
// model when it differs from the task's, but only applied when this button is used.
function modelRetryHTML(t,point,kind){
  const agent=point.stage.agent,key=modelKeyOf(agent);
  if(!key)return '';
  const current=t[key]||'',setting=state?.settings?.[key]||'';
  const prefill=setting&&setting!==current?setting:'';
  return '<span class="switch"><model-picker id="retryModel" required-model default-label="Choose model" agent="'+agent+'" aria-label="Model for '+esc(agentName(agent))+'" placeholder="Model" value="'+esc(prefill)+'" title="'+esc('This task runs '+agentName(agent)+' on '+modelName(agent,current)+(prefill?'; Settings now say '+prefill:'')+'.')+'"></model-picker><button type="button" class="button" data-recover="'+kind+'" data-with-model>'+(kind==='resume'?'Resume with model':'Retry with model')+'</button></span>';
}
function lastAuthor(chain){return chain.messages.findLast(m=>ids.includes(m.author))?.author||'';}
// Session health: one line saying whether the task is fine, waiting, quiet or stuck, and (expandable)
// the saved record of every agent run in it, across retries. See public/health.js.
const sourceLabels={reported:'reported by the provider',configured:'as configured; not confirmed by the provider',recorded:'recorded by an older Relay; source unknown',unknown:'not recorded'};
function chainHealth(chain,running){
  const taskOf=tid=>chain.tasks.find(x=>x.id===tid);
  const runs=runRecords(chain.messages,taskOf);
  const a=running?state.active:null;
  const lastMessage=chain.messages.findLast(m=>m.step!=null&&m.state!=='skipped');
  const h=sessionHealth({task:chain.latest,runs,lastMessage,active:a,limits:state?.providerLimits||{},now:Date.now()+skew,idleMs:(state?.settings?.idleMinutes??20)*60000});
  const work=pairRecords.find(w=>w.root===chain.root);
  const recovery=!running&&(h.title!=='Usage limit'||work&&!isSharedWork(work))&&pairRecovery(chain,work);
  if(recovery){h.title=recovery.title;h.detail=recovery.detail;h.hint=recovery.kind==='decision'?'Add direction if needed, then use Retry Decide below.':isSharedWork(work)?'Check the files in Working in your folder and the saved stage output.':recovery.action?'Use '+recovery.action+' below after checking Separate copies.':'Inspect Separate copies and the recovery explanation below.';}
  const permission=permissionSummary(chain);
  if(permission){h.title=permission;h.detail='See the exact request and supported responses below.';h.hint=document.documentElement.dataset.profile==='desktop'?'Review the request before allowing it.':'Permission requests do not replace review or Dots sharing approval.';}
  const runIds=new Set(runs.map(r=>r.id)),children=childRecords.filter(c=>runIds.has(c.message));
  return {h,runs,children};
}
// Child agents a run started (Claude's Agent tool), nested by who started whom. Only what the provider
// reported is shown; a Codex run says its stream doesn't report children instead of showing nothing.
const childStateLabels={running:'Running',done:'Finished',error:'Failed',stopped:'Stopped',interrupted:'Interrupted'};
function childrenHTML(run,children){
  const status=childStatus(run,children);
  if(status.kind==='unavailable')return '<p class="kidnote">Child agents: telemetry unavailable. '+esc(agentName(run.agent))+'’s event stream doesn’t report them.</p>';
  if(status.kind!=='tracked')return '';
  const item=c=>{
    const end=c.finished||(c.state==='running'?null:c.lastOutput);
    const model=c.model?'<span title="'+esc(sourceLabels[c.model_source]||sourceLabels.recorded)+'">'+esc(c.model)+(c.model_source==='reported'?'':' <i>('+esc(c.model_source||'recorded')+')</i>')+'</span>':'<span title="'+esc(sourceLabels.unknown)+'">model unknown</span>';
    return '<li class="kid '+esc(c.state)+'"><span class="kidline"><b>'+esc(c.label||'Child agent')+'</b>'+(c.assignment?' · '+esc(c.assignment):'')+'</span>'+
      '<small>'+model+' · '+esc(childStateLabels[c.state]||c.state)+(c.started?' · '+esc(time(c.started))+(end?' · '+esc(duration(end-c.started)):''):'')+(c.state==='running'&&c.lastOutput?' · last output '+esc(time(c.lastOutput)):'')+'</small>'+
      (c.detail&&c.state!=='done'?'<small class="rundetail">'+esc(c.detail)+'</small>':'')+
      (c.kids.length?'<ul class="kids">'+c.kids.map(item).join('')+'</ul>':'')+'</li>';
  };
  return '<ul class="kids" aria-label="Child agents started by this run">'+childTree(children,run.id).map(item).join('')+'</ul>';
}
function healthHTML({h,runs,children=[]},open){
  const rows=runs.map((r,i)=>{
    const end=r.finished||(r.state==='running'?null:r.activity);
    return '<li class="run '+esc(r.state)+'"><span class="runn">'+(i+1)+'</span><span><b>'+esc(r.stage||'Turn')+'</b>'+(r.attempt>1?' <small>try '+r.attempt+'</small>':'')+'<br><small>'+esc(agentName(r.agent))+' · <span title="'+esc(sourceLabels[r.model.source]||'')+'">'+esc(r.model.name)+(r.model.source==='reported'?'':' <i>('+r.model.source+')</i>')+'</span></small></span>'+
      '<span><small>'+esc(time(r.started))+(end?' · '+esc(duration(end-r.started)):r.state==='running'?' · running':'')+'</small><br><small class="runstate">'+esc(stateLabels[r.state]||r.state)+(r.activity&&r.state!=='done'?' · last output '+esc(time(r.activity)):'')+'</small></span>'+
      (r.detail&&r.state!=='done'&&r.state!=='running'?'<span class="rundetail" title="'+esc(r.detail)+'">'+esc(r.detail.split('\n')[0].slice(0,140))+'</span>':'')+childrenHTML(r,children)+'</li>';
  }).join('');
  const kids=children.length;
  return '<details class="health" data-health data-tone="'+h.tone+'"'+(open?' open':'')+'><summary><span class="hdot" aria-hidden="true"></span><span class="hlabel">Health</span> <b>'+esc(h.title)+'</b>'+(h.detail?'<span class="hdetail"> · '+esc(h.detail)+'</span>':'')+'<span class="hmore">'+(runs.length?runs.length+' run'+(runs.length===1?'':'s'):'')+(kids?' · '+kids+' child agent'+(kids===1?'':'s'):'')+'</span></summary>'+
    (h.hint?'<p class="hhint">'+esc(h.hint)+'</p>':'')+
    (rows?'<ol class="runs">'+rows+'</ol><p class="muted small">Each agent run is saved, so this history survives a Relay restart. Model labels say where the name came from; hover for details. Child agents are listed under the run that started them when the provider reports them (Claude Code does; Codex doesn’t).</p>':'<p class="muted small">No agent runs yet.</p>')+'</details>';
}
// Build together: each agent's part of the running stage, with its own Stop.
const laneStates={queued:'Waiting its turn',running:'',done:'Finished',error:'Failed',stopped:'Stopped',held:'Waiting for a usage limit'};
function lanesHTML(a){
  return '<span class="lanes">'+a.lanes.map(l=>'<span class="phase lane">'+dot(l.agent)+esc(agentName(l.agent))+(l.author?' <small>reviewing '+esc(agentName(l.author))+'</small>':'')+' · '+esc(sessionPermissions().some(p=>p.task===a.id&&p.agent===l.agent&&permissionState(p)==='pending')?'Awaiting permission':l.state==='running'?(l.phase||'Working')+'…':laneStates[l.state]||l.state)+
    (l.state==='running'&&!a.stopping?'<button type="button" class="linkbtn" data-lane-stop="'+l.agent+'" title="Stop only '+esc(agentName(l.agent))+'’s part. The other agent keeps going; Retry runs the stopped part again.">Stop '+esc(agentName(l.agent))+'</button>':'')+'</span>').join('')+
    (a.lanesNote?'<small class="muted">'+esc(a.lanesNote)+'</small>':'')+'</span>';
}
// Structured permission records only. Agent prose must never create an approval button.
function permissionKey(p){return JSON.stringify([projectId,id,p.id]);}
function permissionState(p,now=Date.now()+skew){
  if(p.kind==='policy'||p.state==='policy_blocked')return 'policy_blocked';
  if(p.state==='pending'&&Number.isFinite(p.expires)&&p.expires<=now)return 'expired';
  return p.state;
}
function permissionChoices(p){
  if(permissionState(p)!=='pending'||p.resumable===false||!p.id||!p.task||p.agent!=='claude'||p.access!=='project')return [];
  if(!Array.isArray(p.choices))return [];
  const labels={allow:'Allow once',deny:'Deny'};
  const scope=typeof p.scope==='string'?p.scope.trim().length:Array.isArray(p.scope)?p.scope.length:0;
  const full=!!(typeof p.tool==='string'&&p.tool.trim()&&p.action&&scope&&p.previewComplete===true&&p.inputPreview!=null);
  return [...new Set(p.choices)].filter(c=>Object.hasOwn(labels,c)).filter(c=>c!=='allow'||full).map(c=>({id:c,label:labels[c]}));
}
function permissionText(value){return typeof value==='string'?value:value==null?'Not supplied':JSON.stringify(value,null,2);}
function permissionHTML(p){
  const status=permissionState(p),key=permissionKey(p),busy=permissionBusy.has(key),sent=permissionSent.has(key);
  const labels={pending:'Awaiting permission',policy_blocked:'Blocked by policy',allowed:'Permission allowed',denied:'Permission denied',cancelled:'Permission cancelled',expired:'Permission expired',interrupted:'Permission interrupted'};
  const choices=permissionChoices(p),error=permissionErrors.get(key);
  const note=status==='policy_blocked'?'Relay cannot override this restriction. No approval is available for this record.':status==='pending'?sent?'Response sent. Waiting for the provider’s status.':choices.length?'Choose a response for this request only. Other agents keep their own controls.':'This request cannot be answered here. No resumable approval was supplied.':'This request is closed. It will not be replayed automatically.';
  const field=(label,value)=>'<dt>'+label+'</dt><dd><pre>'+esc(permissionText(value))+'</pre></dd>';
  return '<article class="permissioncard" data-permission-id="'+esc(String(p.id))+'" data-permission-state="'+esc(status||'unknown')+'" aria-label="'+esc(labels[status]||'Permission status')+'">'+
    '<header><strong>'+esc(labels[status]||'Permission status')+'</strong><span>'+esc(agentName(p.agent))+' · task '+esc(String(p.task))+'</span></header>'+
    '<dl>'+(p.tool?field('Tool',p.tool):'')+field('Action summary',p.action)+field('Scope / destination',p.scope)+(p.inputPreview!=null?field('Full action details',p.inputPreview):'')+(p.reason?field('Reason',p.reason):'')+'</dl>'+
    (status==='pending'&&choices.some(c=>c.id==='deny')&&p.choices?.includes('allow')&&!choices.some(c=>c.id==='allow')?'<p class="permissionerror">Full action details, tool or scope are unavailable. Allow is disabled; you can deny this request.</p>':'')+
    '<p class="muted small">'+esc(note)+'</p>'+(p.expires?'<p class="muted small">Expires: '+esc(new Date(p.expires).toLocaleString())+'</p>':'')+
    (p.guidance?'<p>'+esc(permissionText(p.guidance))+'</p>':'')+
    (error?'<p class="permissionerror" role="alert">'+esc(error)+'</p>':'')+
    (choices.length?'<div class="permissionactions">'+choices.map(c=>'<button type="button" class="button" data-permission-choice="'+esc(c.id)+'" data-permission-request="'+esc(String(p.id))+'"'+(busy||sent?' disabled':'')+'>'+esc(c.label)+'</button>').join('')+'</div>':'')+
    (busy?'<p class="muted small" role="status">Sending response…</p>':'')+'</article>';
}
function sessionPermissions(){
  // Session endpoint owns scoping; duplicate records cannot produce duplicate cards in a surface.
  return [...new Map(permissionRecords.filter(p=>p&&p.id!=null&&(!p.session||p.session===id)).map(p=>[String(p.id),p])).values()];
}
function permissionsHTML(){return sessionPermissions().map(permissionHTML).join('');}
function permissionSummary(chain){
  if(['done','cancelled'].includes(chain.latest?.state))return null;
  const list=sessionPermissions().filter(p=>chain.ids.has(p.task)&&(!chain.latest||p.task===chain.latest.id));
  return list.some(p=>permissionState(p)==='pending')?'Awaiting permission':list.some(p=>permissionState(p)==='policy_blocked')?'Blocked by policy':null;
}
function permissionCards(){
  const box=$('#permissionRequests'),html=id?permissionsHTML():'';
  box.hidden=!html;
  if(box.dataset.content!==html){box.innerHTML=html;box.dataset.content=html;}
}
async function permissionAction(e){
  const button=e.target.closest('[data-permission-choice]');if(!button)return;
  const p=sessionPermissions().find(p=>String(p.id)===button.dataset.permissionRequest);
  if(!p||!permissionChoices(p).some(c=>c.id===button.dataset.permissionChoice))return;
  const key=permissionKey(p);if(permissionBusy.has(key)||permissionSent.has(key))return;
  const version=sessionVersion;
  permissionBusy.add(key);permissionErrors.delete(key);permissionCards();taskCard();
  try{
    await api('permissions/answer',{id:p.id,decision:button.dataset.permissionChoice});
    permissionSent.add(key);
    if(version===sessionVersion)toast('Permission response sent.');
  }catch(error){permissionErrors.set(key,error.message);}
  finally{
    permissionBusy.delete(key);
    if(version===sessionVersion){permissionCards();taskCard();await refresh();}
  }
}
$('#permissionRequests').addEventListener('click',permissionAction);
$('#taskdetails').addEventListener('click',permissionAction);

// Details → Separate copies: each agent's Git worktree, its review, and the merge.
const reviewLabels={pass:'passed',changes:'asked for changes',unverified:'could not verify'};
// Recovery uses the existing /api/recover route. Saved workspace records, not prose verdicts,
// decide which work remains. Older records deliberately show unknown coverage.
function pairRecovery(chain,w){
  if(chain.mode!=='pair')return null;
  const decision=pairDecisionRecovery(chain);
  if(decision&&['blocked','error','interrupted','stopped'].includes(chain.latest.state)&&(!w||isSharedWork(w)))return decision;
  if(!w)return null;
  const recoverable=['blocked','error','interrupted','stopped',...(!isSharedWork(w)?['paused','waiting_limit']:[])];
  if(!recoverable.includes(chain.latest.state))return null;
  if(isSharedWork(w)){
    const last=chain.messages?.filter(m=>m.step!=null).at(-1);
    const role=routes.pair.stages[last?.step]?.role;
    const scopeStop=w.outside?.length||['claude','codex'].some(a=>w[a]?.outside?.length);
    if(!scopeStop&&!['cross-review','pair-fix','integrate','check'].includes(role))return null;
    return sharedRecovery(w);
  }
  if(w.discarded)return {kind:'unavailable',title:'Copies deleted',detail:'The saved copies were deleted. Start a new task to work in your folder.',action:null};
  const m=w.merge;
  if(m?.state==='applied')return {kind:'applied',title:'Already copied',detail:'This older result was already copied into your project folder. Read the saved Merge message; use Undo to reverse the captured changes.',action:null};
  if(m?.state==='partial')return {kind:'partial',title:'Legacy copy interrupted',detail:'Some files may already have been copied. Inspect the saved Merge output and the project folder before starting a new task.',action:null};
  return {kind:'legacy',title:'Start a new Build together task',detail:'This task used separate copies and cannot continue. Inspect or explicitly delete its saved copies in Details. Starting the shared-folder workflow does not apply these copies.',action:null};
}

function pairRecoveryHTML(recovery,w){
  if(!recovery)return '';
  if(isSharedWork(w)||recovery.kind==='decision'){
    const details=recovery.blockers?.length?'<ul>'+recovery.blockers.map(b=>'<li><strong>'+esc(b.title)+'</strong><p>'+esc(b.detail)+'</p></li>').join('')+'</ul><p>'+esc(recovery.guidance)+'</p>':'<p>'+esc(recovery.detail)+'</p>';
    return '<section class="reviewrecovery" aria-label="'+(recovery.kind==='decision'?'Decision recovery':'Shared-folder status')+'" data-recovery-kind="'+esc(recovery.kind)+'"><strong>'+esc(recovery.title)+'</strong>'+details+'</section>';
  }
  const kept=w.discarded||recovery.kind==='applied'?'':'Saved copies are retained. See the saved Merge message for copy and check results.';
  return '<section class="reviewrecovery" aria-label="Recovery status" data-recovery-kind="'+recovery.kind+'"><strong>'+esc(recovery.title)+'</strong><p>'+esc(recovery.detail)+'</p>'+
    (kept?'<p class="muted small">'+esc(kept)+'</p>':'')+
    '</section>';
}
function reviewCoverageHTML(r,status){
  const c=status;
  let text=r?'Coverage: not recorded by this version of Relay.':'Coverage: no review recorded.';
  if(r&&c&&Number.isSafeInteger(c.total)&&Number.isSafeInteger(c.reviewed)&&c.total>0&&c.reviewed>=0&&c.reviewed<=c.total)
    text='Coverage: '+c.reviewed+' of '+c.total+' parts reviewed.';
  const missing=Array.isArray(c?.missing)?c.missing.slice(0,50):[];
  const missingCount=Number.isSafeInteger(c?.missingCount)&&c.missingCount>=0?c.missingCount:missing.length;
  return '<div class="reviewcoverage"><p>'+esc(text)+(r&&!r.current?' Earlier coverage is out of date.':'')+'</p>'+
    (r&&c?.total>0?'<p>Parts reviewed counts any recorded verdict, including Changes needed and Could not verify; reviewed does not mean passed. Receiving every part does not establish that its contents were verified.</p>':'')+
    (status?.text?'<p>'+esc(status.text)+'</p>':'')+
    (missing.length?'<details><summary>Still unverified ('+missingCount+(missingCount>missing.length?'; '+missing.length+' shown':'')+')</summary><p>These files lack a passing verdict: they may need repairs, review evidence, or an initial review. See the findings and status above.</p><ul>'+missing.map(item=>'<li>'+esc(String(item))+'</li>').join('')+'</ul></details>':'')+'</div>';
}
function pairHTML(chain,running){
  if(chain.mode!=='pair')return '';
  const w=pairRecords.find(r=>r.root===chain.root);
  if(!w)return '';
  if(isSharedWork(w))return sharedFolderHTML(w,{name:agentName,review:reviewCoverageHTML});
  const lane=a=>{const x=w[a];if(!x)return '';
    const r=x.review;
    return '<li><b>'+esc(agentName(a))+'</b> · '+(x.files?x.files+' file'+(x.files===1?'':'s')+' changed':'no changes saved yet')+
      (r?' · '+esc(agentName(r.by))+' '+esc(reviewLabels[r.outcome]||'reviewed')+(r.current?'':' (before later changes)'):' · not reviewed yet')+
      (x.outside?.length?'<br><small class="bad">Outside its files: '+esc(x.outside.slice(0,6).join(', '))+'</small>':'')+
      (x.folder&&!w.discarded?'<br><small class="muted mono" title="'+esc(x.branch||'')+'">'+esc(x.folder)+'</small>':'')+reviewCoverageHTML(r,x.status)+'</li>';};
  const m=w.merge;
  const merge=!m?'':m.state==='applied'?'<p class="muted small">Merged and copied into your folder: '+m.applied.length+' file'+(m.applied.length===1?'':'s')+'. Undo the task to reverse it.</p>':
    m.state==='partial'?'<p class="failnote small">Copying was interrupted. Some destination files may have changed. Inspect recovery records before continuing.</p>':
    m.state==='conflict'&&m.conflicts?.length?'<p class="failnote small">The agents’ branches conflict in '+esc(m.conflicts.join(', '))+'.</p>':
    m.destination?.length?'<p class="failnote small">Changed in your folder meanwhile: '+esc(m.destination.join(', '))+'. See the saved Merge message for copy results.</p>':'';
  const keep=!w.discarded&&!running&&m?.state!=='applied'&&m?.state!=='partial';
  return '<details class="paircopies" open><summary>Separate copies'+(w.discarded?' <span class="muted">· deleted</span>':'')+'</summary>'+
    '<p class="muted small">This older task used separate Git copies outside your folder'+(w.base?' (starting point '+esc(w.base)+')':'')+'. The saved copies remain available for inspection or explicit deletion. Start a new Build together task to work in your folder.</p>'+
    '<ul class="pairlist">'+lane('claude')+lane('codex')+'</ul>'+merge+
    (!running&&!w.discarded?'<p class="muted small">This is a legacy task. Start a new Build together task to work in your folder; these copies are not applied automatically.</p>':'')+
    (keep?'<details class="discardcopies"><summary>Discard saved work…</summary><p class="muted small">Deleting these copies removes their saved implementations. Your project folder is not changed.</p><button type="button" class="linkbtn" data-pair-discard="'+w.root+'">Delete the separate copies</button></details>':'')+'</details>';
}
function todoViewKey(part='list'){return 'relay.todos.'+JSON.stringify([projectId,id,part]);}
function todosHTML(running,chain){
  const sorted=sessionTodos.slice().reverse().sort((a,b)=>b.updated-a.updated);
  const visible=sorted.filter(item=>!item.archived),archived=sorted.filter(item=>item.archived);
  const active=visible.filter(item=>item.status==='in_progress'&&chain?.ids.has(item.task));
  const current=active.map(item=>{const working=running&&(state.active.lanes?.length?state.active.lanes.some(l=>l.agent===item.agent&&l.state==='running'):state.active.agent===item.agent);return '<p class="todo-current">'+dot(item.agent)+'<b>'+esc(agentName(item.agent))+(working?' · Working on':' · Last reported')+'</b><br>'+esc(item.text)+'</p>';}).join('');
  const rows=items=>'<ul>'+items.map(item=>{
    const attrs=' data-todo-agent="'+esc(item.agent)+'" data-todo-id="'+esc(item.id)+'"';
    const copy='<button type="button" class="todo-insert" data-todo-insert'+attrs+' title="Add to prompt"><span>'+esc(item.text)+'</span><small>'+esc(agentName(item.agent))+' · '+esc({pending:'To do',in_progress:'In progress',done:'Done',blocked:'Blocked'}[item.status])+'</small></button>';
    return '<li class="todo-'+item.status+'">'+(item.archived?'<div class="todo-copy">'+copy+'</div>':'<div class="todo-copy"><input type="checkbox"'+attrs+' aria-label="'+esc('Mark '+item.text+(item.status==='done'?' as to do':' as done'))+'" '+(item.status==='done'?'checked ':'')+'>'+copy+'</div>')+
      (item.archived||item.status==='done'?'<button type="button" class="linkbtn" data-todo-action="'+(item.archived?'restore':'archive')+'"'+attrs+' aria-label="'+esc((item.archived?'Restore ':'Archive ')+item.text)+'">'+(item.archived?'Restore':'Archive')+'</button>':'')+'</li>';
  }).join('')+'</ul>';
  const done=visible.filter(item=>item.status==='done').length;
  return '<details class="session-todos" data-todo-view="list" data-todo-view-key="'+esc(todoViewKey())+'"'+(store.get(todoViewKey())==='closed'?'':' open')+'><summary>Session to-do list <span class="muted small">'+(visible.length-done)+' open · '+done+' done'+(archived.length?' · '+archived.length+' archived':'')+'</span></summary>'+current+
    '<div class="todo-toolbar"><span class="muted small">Newest first · Click text to add to prompt</span>'+(done?'<button type="button" class="linkbtn" data-todo-action="archive_done">Archive done ('+done+')</button>':'')+'</div>'+
    (visible.length?rows(visible):'<p class="muted small">'+(archived.length?'All items are archived.':'Agents will add items here during multi-step work.')+'</p>')+
    (archived.length?'<details class="todo-archive" data-todo-view="archive" data-todo-view-key="'+esc(todoViewKey('archive'))+'"'+(store.get(todoViewKey('archive'))==='open'?' open':'')+'><summary>Archived ('+archived.length+')</summary>'+rows(archived)+'</details>':'')+'</details>';
}

function taskCard(){
  // The running task takes priority over tasks queued behind it in the same session.
  // The page shows a one-line task bar (#taskcard); everything else about the task is in #taskdetails,
  // which opens over the conversation (see openSheet), so it never takes height from the messages.
  const card=$('#taskcard'),details=$('#taskdetails'),list=chains(),chain=list.find(c=>state?.active&&c.ids.has(state.active.id))||list.at(-1);
  if(id&&!chain&&(state?.sides||[]).some(s=>s.session===id)){card.hidden=false;card.innerHTML='<span class="pill running">Side question running</span><button class="button" data-open-details>Details</button>';rememberSideLogs();details.innerHTML='<h3>Side-question activity</h3>'+todosHTML(false,null);sideActivity();return;}
  if(!id||!chain){card.hidden=!agentContext();card.innerHTML=agentContext()?'<span>Agent context saved</span><button type="button" class="button" data-open-details>Details</button>':'';card.dataset.key='';details.innerHTML=agentContextsHTML()||'<p class="muted small">Task activity and session to-dos will appear here.</p>';if(!agentContext()&&sheetView()==='details')closeSheet({restore:false});return;}
  const stages=stageStatus(chain),t=chain.latest;
  const running=state?.active&&chain.ids.has(state.active.id);
  const queued=t.state==='queued';
  const health=chainHealth(chain,running);
  const pairWork=pairRecords.find(w=>w.root===chain.root),recovery=running||health.h.title==='Usage limit'?null:pairRecovery(chain,pairWork);
  const position=queued?state?.waiting?.find(w=>w.id===t.id)?.position:null;
  const permission=permissionSummary(chain);
  const label=permission||(running?(state.active.stopping?'Stopping':'Running'):recovery?.title||stateLabels[t.state]||t.state);
  const options=chain.mode==='explore'&&t.state==='done'?((m)=>m?.control?.options||parseOptions(m?.text))(chain.messages.find(m=>m.stage==='Options'&&m.state==='done')):[];
  const point=!running&&!queued?recoveryPoint(chain):null;
  const ev=verificationEvidence(chain);
  const tone=running?'running':queued?'queued':t.state==='asking'?'asking':['paused','waiting_limit'].includes(t.state)?'paused':t.state==='blocked'?'blocked':failedStates.includes(t.state)?'failed':t.state==='done'?(chain.mode==='explore'?'choose':'done'):'idle';
  const line=teamSummary(chain,running);
  const next=t.state==='done'&&!running?followUps(chain):[];
  const key=JSON.stringify([sessionTodos,chain.root,list.length,list.map(c=>c.latest.state),label,stages.map(s=>[s.status,s.attempts,s.agent]),position,options,point&&[point.step,point.message?.detail],ev.files.length,ev.checks,next,JSON.stringify(snapFor(chain)),t.note,state?.active?.phase,state?.active?.stepStarted,state?.active?.pausing,line,chain.messages.length,Object.values(state?.agents||{}),JSON.stringify(state?.providerLimits||{}),t.claudeModel,t.codexModel,state?.settings?.claudeModel,state?.settings?.codexModel,state?.settings?.autoResume,JSON.stringify([t.wait,t.waitStatus]),JSON.stringify(state?.active?.lanes||null),JSON.stringify(pairRecords),permissionsHTML(),health.h,health.runs.map(r=>[r.state,r.model.name,r.model.source,r.finished]),health.children.map(c=>[c.id,c.state,c.model,c.label]),Math.floor((Date.now()+skew)/30000),openRequest()?.request]);
  card.hidden=false;
  const contextKey=JSON.stringify(['codex','claude'].map(agent=>agentContext(agent)));
  if(card.dataset.key===key&&card.dataset.contextKey===contextKey)return;card.dataset.key=key;card.dataset.contextKey=contextKey;
  const wasOpen=details.querySelector('[data-decision-rec]')?.open,briefOpen=details.querySelector('[data-brief-rec]')?.open,healthOpen=details.querySelector('[data-health]')?.open;
  // A model typed into Retry with model survives the card's periodic redraw.
  const typedModel=details.querySelector('#retryModel'),keptModel=typedModel?.dataset.typed?typedModel.value:null,modelFocused=document.activeElement===typedModel;
  const detailScroll=$('#sheetBody').scrollTop;
  card.dataset.tone=tone;details.dataset.tone=tone;
  const since=running?(state.active.stepStarted||state.active.started):null;
  const behind=list.filter(c=>c!==chain&&c.latest.state==='queued').length;
  let meta='';
  if(running)meta=(behind?behind+' queued after this · ':'')+'<span data-since="'+(since||'')+'">'+(since?clock(Date.now()+skew-since):'')+'</span>';
  else if(queued)meta=position?'#'+position+' in queue':'Waiting';
  else if(chain.started&&chain.finished)meta='Took '+clock(chain.finished-chain.started);
  if(meta)meta='<span class="tmeta">'+meta+'</span>';
  // Conditional rounds appear in the strip only once they run.
  const shown=stages.filter(s=>!(s.when&&['waiting','skipped'].includes(s.status)));
  const strip=shown.map(s=>{
    const mark={done:'✓',running:'',error:'!',stopped:'■',interrupted:'!',skipped:'↷',waiting:''}[s.status]??'';
    return '<li class="st '+s.status+'" style="--agent:'+agentColor(s.agent)+'" title="'+esc(stageWho(s)+' · '+s.stage+' · '+(s.status==='waiting'?'Waiting':s.status==='skipped'?'Skipped':stateLabels[s.status]||s.status)+(s.attempts>1?' · attempt '+s.attempts:''))+'">'+
      '<span class="stmark">'+mark+'</span><span class="stname"><b>'+esc(s.stage)+'</b><small>'+esc(stageWho(s))+(s.attempts>1?' · try '+s.attempts:'')+'</small></span>'+
      (s.message?'<button type="button" class="stlink" data-goto="'+s.message.id+'" aria-label="Show '+esc(s.stage)+' message"></button>':'')+'</li>';
  }).join('');
  let actions='';
  const multi=stages.length>1;
  if(running)actions=(state.active.lanes?.length?lanesHTML(state.active):'<span class="phase">'+dot(state.active.agent)+esc(agentName(state.active.agent))+' · '+esc(state.active.phase||'Working')+'…</span>')+
    (multi&&!state.active.stopping?'<button type="button" class="button" data-pause="'+(state.active.pausing?'cancel':'pause')+'" title="'+(state.active.pausing?'Keep going after this stage':'Pause after the current stage finishes')+'">'+(state.active.pausing?'Keep going':'Pause')+'</button>':'')+
    (multi?'<button type="button" class="button" data-direct>Add direction</button>':'')+
    '<button type="button" class="button danger" data-stop'+(state.active.stopping?' disabled':'')+'>'+(state.active.stopping?'Stopping…':'Stop')+'</button>';
  else if(queued)actions='<button type="button" class="button primary" data-send-now="'+t.id+'">Send now</button>';
  else if(t.state==='asking')actions='<p class="pausenote">'+esc(agentName(point?.stage.agent||lastAuthor(chain))+' asked questions and is waiting. The stage continues once you send your answers.')+'</p>'+(openRequest()?'<button type="button" class="button primary" data-open-questions>Answer questions</button>':'');
  else if(point&&t.state==='waiting_limit'&&!(pairWork&&!isSharedWork(pairWork)))actions='<p class="pausenote">'+esc(waitText(t,point))+' Nothing of '+esc(point.stage.stage)+' ran yet; earlier stages are kept.</p>'+
    '<div class="recover">'+wakeButtons(t.wait?.agent)+'<button type="button" class="button'+(t.waitStatus?.ready?' primary':'')+'" data-recover="limit" title="Run '+esc(point.stage.stage)+' if the limit has reset. If it hasn’t, the task keeps waiting.">Resume at '+esc(point.stage.stage)+'</button>'+
    '<button type="button" class="button" data-recover="retry" title="Run it now even though the limit is recorded. Use this if you know your allowance is back.">Retry now</button>'+modelRetryHTML(t,point,'retry')+
    '<button type="button" class="button" data-direct>Add direction</button><button type="button" class="button danger" data-stop-wait>Stop waiting</button></div>';
  else if(point&&t.state==='paused'&&!(pairWork&&!isSharedWork(pairWork)))actions=(t.note?'<p class="limitnote">'+esc(t.note)+'</p>':'')+'<p class="pausenote">Paused before '+esc(point.stage.stage)+'. Add direction if you want to change course, then resume.</p><div class="recover"><button type="button" class="button primary" data-recover="resume">Resume at '+esc(point.stage.stage)+'</button>'+modelRetryHTML(t,point,'resume')+'<button type="button" class="button" data-direct>Add direction</button></div>';
  else if(point&&recovery){
    actions=pairRecoveryHTML(recovery,pairWork)+'<div class="recover">'+
      (recovery.action?'<button type="button" class="button primary" data-recover="retry">'+esc(recovery.action)+'</button>':'')+
      '<button type="button" class="button" data-direct>Add direction</button></div>';
  }
  else if(point){
    const others=ids.filter(a=>a!==point.stage.agent);
    const limited=point.message?.author||point.stage.agent,lim=state?.providerLimits?.[limited];
    const limitHTML=lim?'<div class="limitbox"><p class="limitnote"><b>'+esc(agentName(limited)+(lim.model?' ('+lim.model+')':'')+' reached a usage limit.')+'</b> '+esc(limitLabel(lim,Date.now()+skew))+(lim.resetAt?' · reset expected '+esc(new Date(lim.resetAt).toLocaleString([],{weekday:'short',hour:'2-digit',minute:'2-digit'})):'')+'. A reset is only confirmed when the next run succeeds.</p>'+
      '<div class="limitopts">'+wakeButtons(limited)+'<span class="muted small">You can wait and retry after the reset, retry on another model below (Settings only change new tasks)'+(continuedSession()?'':', hand this step to another agent below (it keeps the goal, the work so far and your follow-ups)')+', or</span>'+
      (lim.resetAt?(lim.alert?'<span class="ev good">'+(lim.alerted?'Reset alert sent':'Phone alert set for the reset')+'</span>'+(lim.alerted?'':'<button type="button" class="linkbtn" data-limit-alert="'+limited+'" data-off>Cancel alert</button>'):'<button type="button" class="button" data-limit-alert="'+limited+'">Alert me at reset</button>'):'<span class="muted small">(no reset time was reported, so Relay can’t alert you at the reset)</span>')+'</div></div>':'';
    const lanesStage=!!point.stage.parallel||point.stage.agent==='relay';
    const why=t.state==='blocked'&&chain.mode==='pair'?(point.message?.detail?splitDetail(point.message.detail)[0]:'Build together stopped.')+' Read the saved stage output. Files have been left as they are.':t.state==='blocked'?(t.note||'Verification still asks for changes after a repair round. All work is kept; retry the repair, hand it to another agent, or add direction.'):point.stage.stage+' '+(stateLabels[t.state]||t.state).toLowerCase()+(point.message?.detail?': '+splitDetail(point.message.detail)[0]:'.');
    actions=limitHTML+'<p class="failnote">'+esc(why)+'</p>'+
      '<div class="recover"><button type="button" class="button" data-recover="retry">Retry '+esc(point.stage.stage)+'</button>'+(lanesStage?'':modelRetryHTML(t,point,'retry'))+
      (continuedSession()||lanesStage?'':'<span class="switch"><select id="switchAgent" aria-label="Agent to take over this step">'+others.map(a=>'<option value="'+a+'"'+(state?.agents[a]?'':' disabled')+'>'+esc(agentName(a))+'</option>').join('')+'</select><button type="button" class="button" data-recover="switch">Switch agent</button></span>')+
      (point.next&&chain.mode!=='pair'?'<button type="button" class="button" data-recover="continue" title="Skip this step and continue with what is available">Continue to '+esc(point.next.stage)+'</button>':'')+
      (multi?'<button type="button" class="button" data-direct>Add direction</button>':'')+'</div>';
  } else if(recovery)actions=pairRecoveryHTML(recovery,pairWork)+'<p class="muted small">Recovery is available on the latest task only.</p>';
  else if(failedStates.includes(t.state))actions='<p class="failnote">'+esc(stateLabels[t.state])+'. '+(t.started==null?'This task predates recovery support; send the request again.':'Recovery is available on the latest task only.')+'</p>';
  if(next.length)actions+='<div class="followups"><span class="muted small">Suggested next</span>'+next.map(f=>'<button type="button" class="followup" data-followup="'+esc(f)+'">'+esc(f)+'</button>').join('')+'</div>';
  if(options.length)actions+='<div class="options"><span class="muted small">Pick a direction to build. Permissions stay as selected below.</span>'+options.map(o=>'<button type="button" class="option" data-option="'+esc(o.key)+'" data-title="'+esc(o.title)+'"><b>Option '+esc(o.key)+'</b><span>'+esc(o.title)+'</span></button>').join('')+'<button type="button" class="button" data-combine>Combine…</button></div>';
  const verify=['done','blocked'].includes(t.state)&&chain.mode!=='explore'&&routes[chain.mode].stages.some(s=>s.deliverable==='result')?'<div class="verify"><span class="evlabel">'+(chain.mode==='pair'?'Relay Check · this attempt':'Verification')+'</span>'+verdictHTML(chain)+verificationHTML(ev,chain.mode==='pair'?'Earlier evidence remains in saved stage outputs.':'The result is agent-reported.')+'</div>':'';
  rememberSideLogs();
  details.innerHTML='<div class="tchead"><span class="pill '+tone+'">'+esc(tone==='choose'?'Choose a direction':label)+'</span><strong>'+esc(routes[chain.mode]?.label||chain.mode)+'</strong><span class="muted">'+esc(accessLabels[chain.access]||'')+'</span>'+taskModelsHTML(chain)+meta+'</div>'+
    '<p class="goal full">'+esc(chain.text)+'</p>'+permissionsHTML()+healthHTML(health,healthOpen)+(line?'<p class="tsummary">'+esc(line)+'</p>':'')+(t.note&&t.state!=='paused'?'<p class="limitnote">'+esc(t.note)+'</p>':'')+'<ol class="strip">'+strip+'</ol>'+(running?'<div class="activityslot" data-activity="task"></div>':'')+'<section id="sideActivity"></section>'+todosHTML(running,chain)+briefHTML(chain)+decisionHTML(chain)+(actions?'<div class="tcactions">'+actions+'</div>':'')+verify+pairHTML(chain,running)+changesRow(chain,running);
  details.insertAdjacentHTML('beforeend',agentContextsHTML());
  if(wasOpen)details.querySelector('[data-decision-rec]')?.setAttribute('open','');
  if(briefOpen)details.querySelector('[data-brief-rec]')?.setAttribute('open','');
  const retryModel=details.querySelector('#retryModel');
  if(retryModel&&keptModel!=null){retryModel.value=keptModel;retryModel.dataset.typed='1';}
  if(retryModel&&modelFocused)retryModel.focus();
  $('#sheetBody').scrollTop=detailScroll;
  // The bar: status, the request on one line, health, progress, then whatever needs you right now.
  const current=shown.find(s=>s.status==='running')||shown.findLast(s=>s.status!=='waiting')||shown[0];
  const stageText=chain.mode==='collaborate'&&running?state.active.phase:t.state==='waiting_limit'&&!running?waitShort(t):current?current.stage+' · '+stageWho(current)+(current.attempts>1?' · try '+current.attempts:''):'';
  // The reset arrived while you were here: say so once (the Resume button on the bar does the rest).
  if(t.state==='waiting_limit'&&t.waitStatus?.ready&&!resetSeen.has(t.id)){resetSeen.add(t.id);if(state?.settings?.autoResume!==true)toast(waitText(t,point));}
  const dotsHTML='<ol class="tbdots" aria-hidden="true">'+shown.map(s=>'<li class="'+s.status+'" style="--agent:'+agentColor(s.agent)+'" title="'+esc(s.stage+' · '+stageWho(s)+' · '+(s.status==='waiting'?'Waiting':s.status==='skipped'?'Skipped':stateLabels[s.status]||s.status)+(s.attempts>1?' · try '+s.attempts:''))+'"></li>').join('')+'</ol>';
  let now='';
  if(running)now=(multi&&!state.active.stopping?'<button type="button" class="button" data-pause="'+(state.active.pausing?'cancel':'pause')+'" title="'+(state.active.pausing?'Keep going after this stage':'Pause after the current stage finishes')+'">'+(state.active.pausing?'Keep going':'Pause')+'</button>':'')+
    '<button type="button" class="button danger" data-stop'+(state.active.stopping?' disabled':'')+'>'+(state.active.stopping?'Stopping…':'Stop')+'</button>';
  else if(queued)now=actions;
  else if(t.state==='asking'&&openRequest())now='<button type="button" class="button primary" data-open-questions>Answer questions</button>';
  else if(point&&t.state==='waiting_limit'&&!(pairWork&&!isSharedWork(pairWork)))now=t.waitStatus?.ready?'<button type="button" class="button primary" data-recover="limit">Resume at '+esc(point.stage.stage)+'</button>':'';
  else if(point&&t.state==='paused'&&!(pairWork&&!isSharedWork(pairWork)))now='<button type="button" class="button primary" data-recover="resume">Resume at '+esc(point.stage.stage)+'</button>';
  else if(point&&recovery)now=recovery.kind==='conflict'&&pairWork?.merge?.resolvable&&!pairWork.merge.resolution?.current&&!pairWork.merge.destination?.length?'<button type="button" class="button primary" data-resolve-merge="'+chain.root+'">Resolve conflicts</button>':recovery.action?'<button type="button" class="button primary" data-recover="retry">'+esc(recovery.action)+'</button>':'';
  else if(point)now='<button type="button" class="button primary" data-recover="retry">Retry '+esc(point.stage.stage)+'</button>';
  else if(options.length)now='<button type="button" class="button primary" data-open-details>Choose option</button>';
  const more=permission==='Awaiting permission'?'Review permission':point&&!running?'More options':'Details';
  // Child agents still running in this task: one short label, the tree itself is in Details.
  const kidsRunning=running?runningChildren(health.children,health.runs.map(r=>r.id)):0;
  card.innerHTML='<span class="pill '+tone+'">'+esc(tone==='choose'?'Choose':label)+'</span>'+
    '<span class="tbgoal" title="'+esc(chain.text)+'">'+esc(chain.text.replace(/\s+/g,' '))+'</span>'+
    '<button type="button" class="tbhealth" data-open-details="health" data-tone="'+health.h.tone+'" title="'+esc('Health: '+health.h.title+(health.h.detail?' · '+health.h.detail:'')+'. Open the run history.')+'"><span class="hdot" aria-hidden="true"></span><span class="tbhtext">'+esc(health.h.title)+'</span></button>'+
    (kidsRunning?'<button type="button" class="tbkids" data-open-details="health" title="'+esc(kidsRunning+' child agent'+(kidsRunning===1?' is':'s are')+' running. Open the run history.')+'">+'+kidsRunning+' agent'+(kidsRunning===1?'':'s')+'</button>':'')+
    '<span class="tbstage" title="'+esc(stageText)+'">'+dotsHTML+'<span class="tbstagetext">'+esc(stageText)+'</span></span>'+
    (meta?meta.replace('class="tmeta"','class="tmeta tbmeta"'):'')+
    '<span class="tbactions">'+now+'<button type="button" class="button tbdetails" data-open-details aria-controls="sheet" aria-expanded="false">'+more+'</button></span>';
  syncSheetButtons();
  if(recoveryBusy)for(const b of all('[data-recover]'))b.disabled=true;
}
$('#taskdetails').addEventListener('input',e=>{if(e.target.id==='retryModel')e.target.dataset.typed='1';});
async function taskAction(e){
  const start=e.target.closest('[data-send-now]');
  if(start)return sendQueued(start,Number(start.dataset.sendNow));
  const resolve=e.target.closest('[data-resolve-merge]');if(resolve){mergeResolver.open(Number(resolve.dataset.resolveMerge));return;}
  const openDetails=e.target.closest('[data-open-details]');
  if(openDetails){if(sheetView()==='details'&&!openDetails.dataset.openDetails)closeSheet();else openSheet('details',{opener:openDetails,health:openDetails.dataset.openDetails==='health'});return;}
  const ask=e.target.closest('[data-open-questions]');if(ask){openSheet('questions',{opener:ask});return;}
  const goto=e.target.closest('[data-goto]');if(goto){closeSheet({restore:false});reveal(Number(goto.dataset.goto));return;}
  const laneStop=e.target.closest('[data-lane-stop]');
  if(laneStop){
    laneStop.disabled=true;
    try{await api('lane/stop',{id,task:state.active.id,agent:laneStop.dataset.laneStop});await refresh();}catch(err){alertMsg(err.message);laneStop.disabled=false;}
    return;
  }
  const discard=e.target.closest('[data-pair-discard]');
  if(discard){
    if(!confirm('Delete the separate copies of this task (both agents’ folders and Relay’s branches)? Your project folder is not touched.'))return;
    discard.disabled=true;
    try{await api('pair/discard',{root:Number(discard.dataset.pairDiscard)});await refresh();toast('Separate copies deleted.');}catch(err){alertMsg(err.message);discard.disabled=false;}
    return;
  }
  if(e.target.closest('[data-stop]')){
    const b=e.target.closest('[data-stop]');b.disabled=true;
    try{await api('stop',{id,task:state.active.id});await refresh();}catch(err){alertMsg(err.message);b.disabled=false;}
    return;
  }
  const stopWait=e.target.closest('[data-stop-wait]');
  if(stopWait){
    stopWait.disabled=true;
    try{await api('stop',{id,task:chains().at(-1)?.latest.id});await refresh();}catch(err){alertMsg(err.message);stopWait.disabled=false;}
    return;
  }
  const pause=e.target.closest('[data-pause]');
  if(pause){
    pause.disabled=true;
    try{await api('pause',{id,task:state.active.id,pause:pause.dataset.pause==='pause'});await refresh();}catch(err){alertMsg(err.message);pause.disabled=false;}
    return;
  }
  if(e.target.closest('[data-direct]')){closeSheet({restore:false});$('#newTask').checked=false;updateComposer();$('#prompt').focus();return;}
  const alertBtn=e.target.closest('[data-limit-alert]');
  if(alertBtn){alertBtn.disabled=true;await limitAction(alertBtn.dataset.limitAlert,alertBtn.hasAttribute('data-off')?'alert-off':'alert');alertBtn.disabled=false;return;}
  const rec=e.target.closest('[data-recover]');
  if(rec){
    if(recoveryBusy||rec.disabled)return;
    const chain=chains().at(-1);
    if(!chain||!recoveryPoint(chain))return;
    if(['resume','limit'].includes(rec.dataset.recover))$('#newTask').checked=false;
    let model;
    if(rec.hasAttribute('data-with-model')){
      model=($('#retryModel')?.value||'').trim();
      if(!model){alertMsg('Enter the model to run this step on.');$('#retryModel')?.focus();return;}
    }
    recoveryBusy=true;
    for(const b of all('[data-recover]'))b.disabled=true;
    try{await api('recover',{task:chain.latest.id,kind:rec.dataset.recover,agent:$('#switchAgent')?.value,...(model?{model}:{})});await refresh();}
    catch(err){alertMsg(err.message);for(const b of all('[data-recover]'))b.disabled=false;}
    finally{recoveryBusy=false;for(const b of all('[data-recover]'))b.disabled=false;}
    return;
  }
  const follow=e.target.closest('[data-followup]');
  if(follow){
    closeSheet({restore:false});
    $('#newTask').checked=true;$('#prompt').value=follow.dataset.followup;saveDraft();
    setMode('collaborate',{keepAccess:true});const p=$('#prompt');p.focus();p.setSelectionRange(p.value.length,p.value.length);return;
  }
  const opt=e.target.closest('[data-option]');
  if(opt){
    closeSheet({restore:false});
    $('#prompt').value='Build Option '+opt.dataset.option+' ('+opt.dataset.title+') from the explored directions above. Leave the other options out of scope.';
    saveDraft();setMode('claude',{keepAccess:true});$('#prompt').focus();return;
  }
  if(e.target.closest('[data-combine]')){closeSheet({restore:false});$('#prompt').value='Combine Option A and Option B: ';saveDraft();setMode('design',{keepAccess:true});$('#prompt').focus();}
}
$('#taskcard').addEventListener('click',taskAction);
$('#taskdetails').addEventListener('click',taskAction);

/* ---------- Sheet: task details and questions, over the conversation ---------- */
// One overlay at a time. It covers part of the conversation (and the side panel, if open) without
// resizing anything, so the transcripts keep their size and scroll position. Closing it returns focus.
const sheet=$('#sheet');
let sheetOpener=null;
let detailsPinned=store.get('relay.details.pinned')==='1';
function sheetView(){return sheet.hidden?null:sheet.dataset.view;}
function syncSheetButtons(){
  const docked=detailsPinned&&!sheet.hidden;
  if(docked&&!$('#studio').classList.contains('details-pinned'))openSide(false);
  $('#studio').classList.toggle('details-pinned',docked);
  const collapsed=docked&&sheetView()==='details'&&store.get('relay.details.collapsed')==='1';
  $('#studio').classList.toggle('details-collapsed',collapsed);
  $('#sheetCollapse').hidden=!docked||sheetView()!=='details';
  $('#sheetCollapse').textContent=collapsed?'‹':'›';
  $('#sheetCollapse').setAttribute('aria-expanded',String(!collapsed));
  $('#sheetCollapse').setAttribute('aria-label',collapsed?'Expand pinned details':'Collapse pinned details');
  sheet.setAttribute('role',docked&&sheetView()==='details'?'region':'dialog');
  $('#sheetPin').hidden=sheetView()==='questions';
  $('#sheetPin').setAttribute('aria-pressed',String(detailsPinned));
  $('#sheetPin').textContent=detailsPinned?'Unpin':'Pin';
  $('#sheetPin').title=detailsPinned?'Unpin task details':'Keep task details open';
  for(const b of all('#taskcard .tbdetails'))b.setAttribute('aria-expanded',String(sheetView()==='details'));
}
$('#sheetCollapse').onclick=()=>{store.set('relay.details.collapsed',store.get('relay.details.collapsed')==='1'?null:'1');syncSheetButtons();};
function openSheet(view,{opener=document.activeElement,focus=true,health=false,activity=false}={}){
  if(view==='questions'&&!openRequest())return;
  if(view==='details'&&focus)store.set('relay.details.collapsed',null);
  if(sheetView()==='questions'&&view!=='questions')flushQuestionDraft();
  if(sheet.hidden)sheetOpener=opener&&opener!==document.body?opener:null;
  sheet.dataset.view=view;sheet.hidden=false;
  $('#sheetTitle').textContent=view==='questions'?'Questions from '+agentName(openRequest().agent):'Task details';
  if(view==='questions')questionCard(true);
  else{$('#sheetBody').scrollTop=0;if(health){const h=$('#taskdetails [data-health]');if(h){h.open=true;h.scrollIntoView({block:'nearest'});}}
    if(activity){const a=$('#taskdetails .activitylog');if(a){a.open=true;activityOpen=true;a.scrollIntoView({block:'nearest'});}}}
  syncSheetButtons();
  if(focus){
    const field=view==='questions'?$('#questioncard').querySelector('[data-qopt],#qtext,#qother,[data-q=send]'):null;
    (field||$('#sheetClose')).focus({preventScroll:true});
  }
}
function closeSheet({restore=true,force=false}={}){
  if(sheet.hidden)return;
  if(detailsPinned&&!force){
    if(sheetView()==='questions')openSheet('details',{focus:false});
    return;
  }
  if(force){detailsPinned=false;store.set('relay.details.pinned',null);}
  if(sheet.dataset.view==='questions')flushQuestionDraft();
  sheet.hidden=true;syncSheetButtons();
  if(restore){
    const back=sheetOpener?.isConnected&&sheetOpener.offsetParent?sheetOpener:$('#taskcard [data-open-questions]')||$('#taskcard .tbdetails');
    back?.focus({preventScroll:true});
  }
  sheetOpener=null;
}
$('#sheetPin').onclick=()=>{
  detailsPinned=!detailsPinned;store.set('relay.details.pinned',detailsPinned?'1':null);syncSheetButtons();
};
$('#sheetClose').onclick=()=>closeSheet({force:sheetView()!=='questions'});
sheet.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();closeSheet();}});

/* ---------- Questions from agents (the question wizard) ---------- */
// An agent that needs a decision only you can make ends its turn with questions. The task waits in
// "asking" (the worker is free) until all answers are sent as one message, which continues the same
// stage. Drafts are saved on the server, so they survive a refresh, a restart and a change of device.
// Skip always works, even for required questions: the agent then proceeds on stated assumptions.
let questionReqs=[];
const wiz={request:null,step:0,answers:{},error:'',busy:false,timer:0,useModel:false,model:''};
const modelKeyOf=agent=>({claude:'claudeModel',codex:'codexModel'})[agent];
const modelName=(agent,value)=>value||(agent==='codex'?'Codex default':'Claude Code default');
function openRequest(){return id?questionReqs.find(q=>q.open)||null:null;}
function answerSummary(q,a){
  const parts=[...(a?.values||[])];
  if(a?.text?.trim())parts.push(q.type==='text'?a.text.trim():'Other: '+a.text.trim());
  return parts.length?parts.join('; '):'(no answer; the agent uses its judgment)';
}
function readCurrent(req){
  const card=$('#questioncard'),q=req.questions[wiz.step];
  if(!q)return;
  const values=[...card.querySelectorAll('[data-qopt]:checked')].map(i=>i.value);
  const text=(card.querySelector('#qother')||card.querySelector('#qtext'))?.value??'';
  wiz.answers[q.id]={values:q.type==='choice'?values.slice(0,1):values,text};
}
function saveQuestionDraftSoon(req){
  clearTimeout(wiz.timer);
  const request=req.request,draft={answers:wiz.answers,step:wiz.step};
  if(onPhone){store.set('relay.question.'+projectId+'.'+request,JSON.stringify(draft));return;}
  wiz.timer=setTimeout(()=>api('questions',{request,action:'draft',draft}).catch(()=>{}),600);
}
function questionCard(force=false){
  const card=$('#questioncard'),req=openRequest();
  if(!req){card.hidden=true;card.innerHTML='';card.dataset.key='';if(sheetView()==='questions')closeSheet({restore:sheet.contains(document.activeElement)});return;}
  let arrived=false;
  if(wiz.request!==req.request){
    arrived=true;
    clearTimeout(wiz.timer);
    let draft=req.draft;
    if(onPhone){try{draft=JSON.parse(store.get('relay.question.'+projectId+'.'+req.request)||'{}');}catch{draft={};}}
    Object.assign(wiz,{request:req.request,answers:structuredClone(draft?.answers||{}),step:Math.min(draft?.step||0,req.questions.length),error:'',busy:false,useModel:false,model:''});
    const owner=tasks.find(t=>t.id===req.task),setting=state?.settings?.[modelKeyOf(req.agent)]||'';
    if(setting&&setting!==(owner?.[modelKeyOf(req.agent)]||''))wiz.model=setting;
  }
  const key=JSON.stringify([req.request,wiz.step,wiz.error,wiz.busy]);
  if(!force&&card.dataset.key===key)return;
  card.dataset.key=key;card.hidden=false;
  const n=req.questions.length,who=agentName(req.agent),review=wiz.step>=n;
  const head='<div class="tchead"><span class="pill asking">Needs your answers</span><strong>'+esc(who)+' has '+(n===1?'a question':n+' questions')+'</strong><span class="tmeta">'+(review?'Review':'Question '+(wiz.step+1)+' of '+n)+'</span></div>';
  const buttons=(main,label)=>'<div class="recover">'+(wiz.step>0?'<button type="button" class="button" data-q="back"'+(wiz.busy?' disabled':'')+'>Back</button>':'')+
    '<button type="button" class="button primary" data-q="'+main+'"'+(wiz.busy?' disabled':'')+'>'+label+'</button>'+
    '<button type="button" class="linkbtn" data-q="skip"'+(wiz.busy?' disabled':'')+' title="Send no answers; the agent continues on its own stated assumptions">Skip questions</button></div>';
  const error=wiz.error?'<p class="err" role="alert">'+esc(wiz.error)+'</p>':'';
  if(review){
    const owner=tasks.find(t=>t.id===req.task),current=owner?.[modelKeyOf(req.agent)]||'';
    const list='<ol class="qreview">'+req.questions.map((q,i)=>'<li><span>'+esc(q.text)+'</span><b>'+esc(answerSummary(q,wiz.answers[q.id]))+'</b><button type="button" class="linkbtn" data-q-edit="'+i+'">Edit</button></li>').join('')+'</ol>';
    const model=modelKeyOf(req.agent)?'<div class="qmodel"><label class="check"><input type="checkbox" id="answerUseModel"'+(wiz.useModel?' checked':'')+'>Continue on a different model</label>'+
      '<model-picker id="answerModel" required-model default-label="Choose model" agent="'+req.agent+'" aria-label="Model to continue on" value="'+esc(wiz.model)+'" placeholder="Model name or alias"></model-picker>'+
      '<small class="muted">This task runs on '+esc(modelName(req.agent,current))+'. Leave unticked to keep it.</small></div>':'';
    card.innerHTML=head+'<p class="muted small">All answers go to '+esc(who)+' as one message, and it finishes the stage it paused. Answers never change permissions.</p>'+list+model+error+buttons('send','Send answers');
  }else{
    const q=req.questions[wiz.step],a=wiz.answers[q.id]||{values:[],text:''};
    const type=q.type==='multi'?'checkbox':'radio';
    const opts=q.options.map(o=>'<label class="qopt"><input type="'+type+'" name="qopt" data-qopt value="'+esc(o.label)+'"'+(a.values.includes(o.label)?' checked':'')+'><span><b>'+esc(o.label)+'</b>'+(o.description?'<small>'+esc(o.description)+'</small>':'')+'</span></label>').join('');
    const free=q.type==='text'?'<textarea id="qtext" rows="3" maxlength="4000" aria-label="Your answer">'+esc(a.text)+'</textarea>':
      q.allowOther?'<label class="qother">Other<input id="qother" maxlength="4000" autocomplete="off" value="'+esc(a.text)+'"></label>':'';
    card.innerHTML=head+'<p class="qtext">'+esc(q.text)+(q.required?'':' <span class="muted small">(optional)</span>')+(q.type==='multi'?' <span class="muted small">Choose any.</span>':'')+'</p>'+
      (opts?'<div class="qopts">'+opts+'</div>':'')+free+error+buttons('next',wiz.step===n-1?'Review':'Next');
  }
  if(sheetView()==='questions'&&(document.activeElement===document.body||card.contains(document.activeElement)))card.querySelector('[data-qopt],#qtext,#qother,[data-q=send]')?.focus({preventScroll:true});
  // New questions open by themselves, unless that would take the cursor from something you're doing
  // (typing, a menu or dialog, or the task details). Then the task bar's Answer questions waits for you.
  if(arrived&&!sheetView()){
    if(busyElsewhere())toast(who+' has '+(n===1?'a question':n+' questions')+'. Use Answer questions on the task bar when you’re ready.');
    else openSheet('questions',{opener:null});
  }
}
function busyElsewhere(){
  const a=document.activeElement;
  if(a&&a!==document.body&&!sheet.contains(a)&&a.matches('textarea,input,select,[contenteditable="true"]'))return true;
  return !!document.querySelector('dialog[open]')||all('.menu').some(m=>!m.hidden);
}
// Answers typed so far are saved before the sheet closes (the server keeps them across reloads).
function flushQuestionDraft(){
  const req=openRequest();
  if(!req||wiz.request!==req.request)return;
  readCurrent(req);clearTimeout(wiz.timer);
  if(onPhone){saveQuestionDraftSoon(req);return;}
  api('questions',{request:req.request,action:'draft',draft:{answers:wiz.answers,step:wiz.step}}).catch(()=>{});
}
$('#questioncard').addEventListener('input',e=>{
  const req=openRequest();if(!req)return;
  if(e.target.id==='answerModel'){wiz.model=e.target.value;if(e.target.value.trim()&&!wiz.useModel){wiz.useModel=true;$('#answerUseModel').checked=true;}return;}
  if(e.target.id==='answerUseModel'){wiz.useModel=e.target.checked;return;}
  // Typing in "Other" on a single-choice question replaces the chosen option.
  if(e.target.id==='qother'&&e.target.value&&req.questions[wiz.step]?.type==='choice')for(const r of $('#questioncard').querySelectorAll('[data-qopt]'))r.checked=false;
  if(e.target.matches('[data-qopt]')&&req.questions[wiz.step]?.type==='choice'&&$('#qother'))$('#qother').value='';
  readCurrent(req);wiz.error='';saveQuestionDraftSoon(req);
});
$('#questioncard').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&e.target.matches('#qother,[data-qopt]')){e.preventDefault();$('#questioncard [data-q=next]')?.click();}
});
$('#questioncard').addEventListener('click',async e=>{
  const req=openRequest();if(!req)return;
  const edit=e.target.closest('[data-q-edit]');
  if(edit){wiz.step=Number(edit.dataset.qEdit);wiz.error='';saveQuestionDraftSoon(req);questionCard(true);return;}
  const action=e.target.closest('[data-q]')?.dataset.q;if(!action||wiz.busy)return;
  if(action==='back'){readCurrent(req);wiz.step=Math.max(0,wiz.step-1);wiz.error='';saveQuestionDraftSoon(req);questionCard(true);return;}
  if(action==='next'){
    readCurrent(req);
    const q=req.questions[wiz.step],a=wiz.answers[q.id];
    if(q.required&&!a?.values.length&&!a?.text.trim()){wiz.error='Answer this question, or use Skip questions to let '+agentName(req.agent)+' proceed on its own assumptions.';questionCard(true);return;}
    wiz.step++;wiz.error='';saveQuestionDraftSoon(req);questionCard(true);return;
  }
  if(action==='skip'&&!confirm('Skip all of '+agentName(req.agent)+'’s questions? It continues the stage on its own stated assumptions.'))return;
  let model;
  if(action==='send'&&wiz.useModel){
    model=($('#answerModel')?.value||'').trim();
    if(!model){wiz.error='Enter the model to continue on, or untick “Continue on a different model”.';questionCard(true);return;}
  }
  clearTimeout(wiz.timer);wiz.busy=true;wiz.error='';questionCard(true);
  try{
    await api('questions',{request:req.request,action:action==='skip'?'skip':'answer',...(action==='skip'?{}:{answers:wiz.answers}),...(model?{model}:{})});
    toast(action==='skip'?'Questions skipped. '+agentName(req.agent)+' continues on its own assumptions.':'Answers sent. '+agentName(req.agent)+' continues the stage.');
    await refresh();
  }catch(err){wiz.busy=false;wiz.error=err.message;questionCard(true);}
});

/* ---------- Conversation ---------- */
const feed=$('#feed');
const center=$('#studio .center');
const board=createBoard({api,store,sendQueued,center,onPhone,openSession,switchProject,
  answer:()=>openSheet('questions'),feature:task=>{studioSelection.set(projectId,task);sceneState();},
  focus:setStudioFocus,notify:toast,layout:active=>{if(active)openSide(false,false);restoreStudioHeight();}});
const columns=$('#agentColumns');
const timeline={list:$('#timeline'),scroll:feed,jump:$('#jump')};
const panes={};
for(const agent of ids){
  const pane=document.createElement('section');
  pane.className='agent-pane';pane.dataset.agent=agent;pane.style.setProperty('--agent',agentColor(agent));
  pane.innerHTML='<h2>'+dot(agent)+esc(agentName(agent))+'</h2><div class="agent-scroll" tabindex="0" role="region" aria-label="'+esc(agentName(agent))+' conversation"><div class="agent-list" aria-live="polite" aria-relevant="additions"></div><p class="pane-empty">No messages yet.</p></div><button type="button" class="jump" hidden>Jump to latest ↓</button>';
  columns.append(pane);
  panes[agent]={list:pane.querySelector('.agent-list'),scroll:pane.querySelector('.agent-scroll'),jump:pane.querySelector('.jump')};
}
const chatPanes=[timeline,...Object.values(panes)];
const nearLatest=scroll=>scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<70;
function bottom(pane){
  pane.scroll.scrollTop=pane.scroll.scrollHeight;
  pane.tailWidth=pane.scroll.clientWidth;
  pane.follow=true;
  pane.jump.hidden=true;
}
for(const pane of chatPanes){
  const {scroll,jump,list}=pane;
  pane.follow=true;
  jump.onclick=()=>bottom(pane);
  const button=document.createElement('button');
  button.type='button';button.className='button history-older';button.hidden=true;
  list.before(button);pane.older=button;button.onclick=()=>loadOlder();
  scroll.addEventListener('scroll',()=>{
    if(!list.getClientRects().length)return;
    // Reflow can dispatch scroll before ResizeObserver restores the tail.
    if(pane.follow&&pane.tailWidth!==scroll.clientWidth){bottom(pane);return;}
    pane.follow=nearLatest(scroll);
    jump.hidden=pane.follow;
    if(!pane.follow&&scroll.scrollTop<90)loadOlder();
  },{passive:true});
  // Keep the tail visible as images load or a docked panel changes the viewport.
  const resize=new ResizeObserver(()=>{
    if(pane.follow&&list.getClientRects().length)bottom(pane);
  });
  resize.observe(scroll);resize.observe(list);
}
function updateHistoryButtons(){
  for(const {older,list} of chatPanes){
    older.hidden=list.hidden||!historyMore||historyOwner!==id;
    older.disabled=historyLoading;
    older.textContent=historyLoading?'Loading older messages…':'Load older messages';
  }
}
async function loadOlder(){
  if(historyLoading||!historyMore||historyOwner!==id)return;
  const wanted=id,version=sessionVersion,before=historyBefore;
  historyLoading=true;if(historyError){alertMsg();historyError=false;}updateHistoryButtons();
  try{const data=await api('session?id='+encodeURIComponent(wanted)+'&before='+before);
    if(id!==wanted||version!==sessionVersion)return;
    const anchor=readingAnchor();records=mergeMessages(data.messages,records);historyBefore=data.before;historyMore=data.hasOlder;
    thread();restoreAnchor(anchor);
  }catch(error){if(id===wanted&&version===sessionVersion){historyError=true;alertMsg('Could not load older messages. '+error.message);}}
  finally{historyLoading=false;updateHistoryButtons();}
}
async function loadMessage(mid,show=true){
  const wanted=id,version=sessionVersion;
  if(!wanted)return;
  try{const data=await api('session?id='+encodeURIComponent(wanted)+'&paged=1&through='+mid);
    if(id!==wanted||version!==sessionVersion)return;
    records=mergeMessages(data.messages,records);thread();if(show&&rendered.has(mid))reveal(mid);return records.find(m=>m.id===mid);
  }catch(error){alertMsg(error.message);}
}
function clearTranscript(){
  agentThreads=null;contextOwner='';
  controlRecords=[];historyBefore=null;historyMore=false;historyOwner='';updateHistoryButtons();
  for(const pane of [timeline,...Object.values(panes)])pane.list.replaceChildren();
  rendered.clear();
}
// View menu: layout (automatic / one timeline / side by side) and density, remembered in this browser.
const viewPref=()=>{const v=store.get('relay.chatView');return viewChoices.includes(v)?v:'auto';};
const densityPref=()=>{const v=store.get('relay.density');return densityChoices.includes(v)?v:'comfortable';};
const feedwrap=$('#studio .feedwrap');
// Below 360px of message height Automatic shows one timeline; going back to columns needs 400px, so a
// composer that rewraps at the new width can't make the layout flip back and forth.
function messageHeight(){
  const h=feedwrap.clientHeight;
  if(!h)return Infinity;
  return center.classList.contains('split-chat')||h>=400?h:Math.min(h,359);
}
const layout=()=>chooseLayout(viewPref(),center.clientWidth,innerWidth,messageHeight());
const wideChat=()=>layout().split;
// Keep the message being read in place when the layout changes. Null means "at the latest".
function readingAnchor(){
  const anchors=new Map();
  for(const pane of center.classList.contains('split-chat')?Object.values(panes):[timeline]){
    if(pane.follow)continue;
    const box=pane.scroll.getBoundingClientRect();
    for(const el of pane.list.children){
      const r=el.getBoundingClientRect();
      if(r.bottom>box.top+4){anchors.set(pane,{id:Number(el.dataset.id),offset:r.top-box.top});break;}
    }
  }
  return anchors.size?anchors:null;
}
function restoreAnchor(anchors){
  const split=center.classList.contains('split-chat');
  for(const p of split?Object.values(panes):[timeline]){
    // Only share a reading position when moving between single and split layouts.
    const anchor=anchors?.get(p)??(split?anchors?.get(timeline):anchors?.values().next().value);
    const el=anchor&&[...p.list.children].find(x=>Number(x.dataset.id)>=anchor.id);
    if(!el){bottom(p);continue;}
    const box=p.scroll.getBoundingClientRect(),r=el.getBoundingClientRect();
    p.scroll.scrollTop+=r.top-box.top-(Number(el.dataset.id)===anchor.id?anchor.offset:0);
    p.follow=nearLatest(p.scroll);
    p.jump.hidden=p.follow;
  }
}
function relayout(){const anchor=readingAnchor();thread();activityLog();restoreAnchor(anchor);viewMenu();}
const layoutWatch=new ResizeObserver(()=>{
  if(center.clientWidth && center.classList.contains('split-chat')!==wideChat())relayout();
  else viewMenu();
});
layoutWatch.observe(center);layoutWatch.observe(feedwrap);
function applyDensity(){document.body.classList.toggle('dense',densityPref()==='compact');}
applyDensity();
const viewLabels={auto:'Automatic',timeline:'One timeline',split:'Side by side',bubbles:'Chat bubbles'};
function viewMenu(){
  const menu=$('#viewMenu');if(!menu)return;
  for(const b of menu.querySelectorAll('[data-view]'))b.setAttribute('aria-checked',String(b.dataset.view===viewPref()));
  for(const b of menu.querySelectorAll('[data-density]'))b.setAttribute('aria-checked',String(b.dataset.density===densityPref()));
  const {fallback}=layout();
  $('#viewNote').hidden=!fallback;
  $('#viewBtn').title='Conversation view: '+viewLabels[viewPref()]+(fallback?' (one timeline: window too narrow)':'')+' · '+(densityPref()==='compact'?'Compact':'Comfortable');
}
{
  const menu=$('#viewMenu'),button=$('#viewBtn');
  const show=open=>{menu.hidden=!open;button.setAttribute('aria-expanded',String(open));if(open){viewMenu();menu.querySelector('[aria-checked="true"]')?.focus();}};
  button.onclick=()=>show(menu.hidden);
  document.addEventListener('mousedown',e=>{if(!menu.hidden&&!$('#viewWrap').contains(e.target))show(false);});
  menu.addEventListener('keydown',e=>{
    if(e.key==='Escape'){show(false);button.focus();return;}
    if(!['ArrowDown','ArrowUp'].includes(e.key))return;
    e.preventDefault();const items=[...menu.querySelectorAll('[role=menuitemradio]')],i=items.indexOf(document.activeElement);
    items[(i+(e.key==='ArrowDown'?1:items.length-1))%items.length].focus();
  });
  menu.onclick=e=>{
    const v=e.target.closest('[data-view]'),d=e.target.closest('[data-density]');
    if(v){store.set('relay.chatView',v.dataset.view==='auto'?null:v.dataset.view);relayout();}
    if(d){const anchor=readingAnchor();store.set('relay.density',d.dataset.density==='comfortable'?null:d.dataset.density);applyDensity();restoreAnchor(anchor);viewMenu();}
  };
}
function isIntermediate(m,index,list){
  if(m.state!=='done'||m.step==null||!routes[m.mode])return false;
  const stage=routes[m.mode].stages[m.step];
  if(m.step>=routes[m.mode].stages.length-1||stage?.deliverable==='result')return false;
  return index<list.length-1;
}
// A turn held by a usage limit before it started: never “Failed”.
const heldLabel=m=>tasks.find(t=>t.id===m.task)?.state==='waiting_limit'?'Not started — waiting for reset':'Not started — usage limit';
function messageHTML(m,collapsible,from,shared){
  const p=people[m.author],cost=m.reported??m.estimated;
  const chain=m.mode==='pair'&&failedStates.includes(m.state)?chains().find(c=>c.ids.has(m.task)&&c.messages.at(-1)?.id===m.id):null;
  const work=chain?pairRecords.find(w=>w.root===chain.root):null,recovery=chain&&chainHealth(chain,false).h.title!=='Usage limit'?pairRecovery(chain,work):null;
  const progress=recovery?.title||(m.state==='done'?'':m.state==='running'?(m.detail||'Starting')+'…':m.state==='held'?heldLabel(m):stateLabels[m.state]||m.state);
  const receipt=m.receipt?records.find(r=>r.id===m.receipt):null;
  const delivery=m.stage==='Direction'?(m.delivered?(receipt&&people[receipt.author]?'Included in '+agentName(receipt.author)+'’s turn':'Included in agent turn'):m.mode==='collaborate'&&state?.active?.session===id?'Picking up your message':'Waiting for next turn'):'';
  const tags=[sideTask(m.task)?'Side question':'',m.stage==='Direction'?'Follow-up':m.stage,m.attempt>1?'turn '+m.attempt:'',progress,delivery,m.version?'edited':''].filter(Boolean);
  // Ask a waiting follow-up now instead, to the agent that isn't busy with this task.
  const askAgent=state?.active?.session===id&&state.active.agent==='codex'?'claude':'codex';
  const askNow=m.stage==='Direction'&&!m.delivered&&m.state==='done'&&!continuedSession()&&state?.agents?.[askAgent];
  // A follow-up can be edited or withdrawn until an agent turn takes it.
  const editable=m.stage==='Direction'&&!m.delivered&&m.state==='done';
  const head='<div class="msghead">'+(p?'<span class="avatar"><canvas data-agent="'+m.author+'"></canvas></span>':'<span class="avatar you">'+(m.author==='user'?'You':esc(agentName(m.author).slice(0,1)))+'</span>')+
    '<strong>'+esc(agentName(m.author))+'</strong>'+(shared?'<span class="tag">Shared</span>':'')+tags.map(t=>'<span class="tag">'+esc(t)+'</span>').join('')+
    (from?'<button type="button" class="turn-link" data-goto-msg="'+from.id+'">← From '+esc(agentName(from.author))+'</button>':'')+
    (m.access&&m.author!=='user'&&m.author!=='qwen'?'<span class="tag acc '+m.access+'">'+esc(accessLabels[m.access]||m.access)+'</span>':'')+
    (editable?'<button type="button" class="linkbtn dirbtn" data-edit-dir="'+m.id+'">Edit</button><button type="button" class="linkbtn dirbtn" data-withdraw-dir="'+m.id+'">Withdraw</button>':'')+
    (editable&&state?.active?.id===m.task&&state.active.agent!=='relay'?'<button type="button" class="linkbtn dirbtn" data-intervene="'+m.id+'" data-task="'+m.task+'" title="Interrupt the current turn to apply this follow-up now">Intervene</button>':'')+
    (editable&&askNow?'<button type="button" class="linkbtn dirbtn" data-ask-dir="'+m.id+'" data-agent="'+askAgent+'" title="Take this out of the task and ask '+esc(agentName(askAgent))+' now, read-only, next to the running work">Ask '+esc(agentName(askAgent))+' now</button>':'')+
    (receipt?'<button type="button" class="linkbtn dirbtn" data-goto-msg="'+receipt.id+'" title="Show the agent turn that received this message">View turn</button>':'')+
    '<time>'+esc(time(m.created))+'</time>'+(people[m.author]&&m.state==='done'&&m.text?'<button type="button" class="copy" data-reply="'+m.id+'" title="Reply to this message">Reply</button>':'')+'<button type="button" class="copy" data-copy-msg="'+m.id+'" title="Copy message">Copy</button></div>';
  const visibleText=m.mode==='collaborate'?m.text?.replace(/(?:^|\n)\[\[relay:(?:done|parallel)\]\]\s*$/,''):m.text;
  const body=visibleText?'<div class="msgtext md">'+markdown(visibleText)+'</div>':m.state==='running'?'<div class="msgtext typing" aria-label="Working"><i></i><i></i><i></i></div>':'';
  const failure=failedStates.includes(m.state)&&m.detail?failureHTML(m.detail):'';
  const files=attachmentsHTML(m.attachments);
  const ev=(m.files?.length||m.checks?.length)?'<div class="evidence"><span class="evlabel">Recorded</span>'+(m.files?.length?'<details><summary>'+m.files.length+' file'+(m.files.length>1?'s':'')+' changed</summary><ul>'+m.files.map(f=>'<li>'+fileButton(f)+'</li>').join('')+'</ul></details>':'')+
    (m.checks?.length?'<details><summary>'+m.checks.length+' command'+(m.checks.length>1?'s':'')+' · '+(m.checks.every(c=>c.ok)?'all passed':m.checks.filter(c=>!c.ok).length+' failed')+'</summary><ul>'+m.checks.map(c=>'<li class="'+(c.ok?'good':'bad')+'"><span>'+(c.ok?'✓':'✗')+'</span><code>'+esc(c.command)+'</code></li>').join('')+'</ul></details>':'')+'</div>':'';
  const foot=m.input!=null||cost!=null?'<small class="msgfoot">'+[m.model,m.input!=null?fmt(tokenSum(m))+' tokens':null,cost!=null?(m.estimated!=null&&m.reported==null?'Estimated ':'')+usd(cost):null].filter(Boolean).map(esc).join(' · ')+'</small>':'';
  if(collapsible){
    const open=opened.get(m.id)??false;
    return '<details class="brief"'+(open?' open':'')+' data-brief="'+m.id+'"><summary>'+head+'<span class="briefline">'+esc(summary(m.text))+'</span></summary>'+body+files+ev+foot+'</details>';
  }
  // The live step log lives in Task details; the running message keeps a one-line link to it.
  const live=m.state==='running'&&m.task!=null&&(state?.active?.session===id&&m.task===state.active.id||(state?.sides||[]).some(s=>s.session===id&&s.task===m.task))?'<button type="button" class="linkbtn actlink" data-open-activity="'+m.task+'">View activity in Details</button>':'';
  return head+body+(recovery?pairRecoveryHTML(recovery,work):'')+live+files+failure+ev+foot;
}
function pointerHTML(m,primary){
  return '<div class="msghead"><span class="avatar you">'+(m.author==='user'?'You':esc(agentName(m.author).slice(0,1)))+'</span><strong>'+esc(agentName(m.author))+'</strong><span class="tag">Shared</span>'+
    '<span class="pointerline">'+esc(summary(m.text))+'</span><button type="button" class="linkbtn" data-goto-msg="'+m.id+'" title="This message went to both agents. It is shown in full in the '+esc(agentName(primary))+' column.">Show in '+esc(agentName(primary))+'</button><time>'+esc(time(m.created))+'</time></div>';
}
function selectionInside(el){
  const s=getSelection();
  return s&&!s.isCollapsed&&s.rangeCount&&el.contains(s.getRangeAt(0).commonAncestorContainer);
}
function thread(){
  const split=wideChat();
  center.classList.toggle('split-chat',split);
  center.classList.toggle('bubble-chat',!split&&viewPref()==='bubbles');
  const visible=records.filter(m=>m.state!=='skipped');
  timeline.list.hidden=split;columns.hidden=!split||!visible.length;
  const byId=new Map(visible.map(m=>[m.id,m]));
  const links=split?handoffs(visible):new Map();
  const previous=new Map(),changed=new Set(),wanted=new Set();
  const activePanes=split?Object.values(panes):[timeline];
  const following=new Set(activePanes.filter(p=>followNext||p.follow));
  if(split)timeline.jump.hidden=true;
  for(let index=0;index<visible.length;index++){
    const m=visible[index];
    // A message shared by both agents appears in full once; the other column gets a one-line pointer.
    const place=split?placement(m,byId):null;
    const targets=split?[place.primary,...place.pointers].map(agent=>panes[agent]):[timeline];
    const collapsible=isIntermediate(m,index,visible),from=links.get(m.id),shared=targets.length>1;
    const key=JSON.stringify([m.text,m.state,m.detail,m.stage,m.attempt,m.input,m.reported,m.estimated,m.files,m.checks,m.attachments,m.delivered,m.receipt,m.version,byId.get(m.receipt)?.author,collapsible,from?.id,shared,loadedImages.size,place?.primary,m.state==='held'?heldLabel(m):'',m.mode==='pair'&&failedStates.includes(m.state)?[pairRecords,tasks.map(t=>[t.id,t.state]),records.at(-1)?.id]:null]);
    targets.forEach((pane,copy)=>{
      const entryId=copy?'ptr:'+place.pointers[copy-1]+':'+m.id:m.id;
      wanted.add(entryId);
      let entry=rendered.get(entryId);
      if(!entry){
        const el=document.createElement('article');el.dataset.id=m.id;
        if(copy)el.dataset.copy='true';
        entry={el,key:null};rendered.set(entryId,entry);
      }
      if(copy){
        const before=previous.get(pane);
        if(entry.el.parentNode!==pane.list || entry.el.previousElementSibling!==(before||null)){
          if(before)before.after(entry.el);else pane.list.prepend(entry.el);
          changed.add(pane);
        }
        const pkey=JSON.stringify([m.text,m.author,m.state,place.primary]);
        if(entry.key!==pkey){entry.key=pkey;changed.add(pane);entry.el.className='msg pointer';entry.el.style.setProperty('--agent',people[m.author]?.color||'#cfc6e6');entry.el.innerHTML=pointerHTML(m,place.primary);}
        previous.set(pane,entry.el);
        return;
      }
      const before=previous.get(pane);
      if(entry.el.parentNode!==pane.list || entry.el.previousElementSibling!==(before||null)){
        if(before)before.after(entry.el);else pane.list.prepend(entry.el);
        changed.add(pane);
      }
      // Leave a message alone while the reader has text selected in it.
      if(entry.key!==key&&!selectionInside(entry.el)&&!entry.el.querySelector('.editdir,.inlinereply')){
        entry.key=key;changed.add(pane);
        entry.el.className='msg '+(m.author==='user'?'mine':'agent')+' side-'+bubbleSide(m.author)+(m.stage==='Direction'?' direction':'')+(failedStates.includes(m.state)?' failed':'')+(m.state==='running'?' live':'');
        entry.el.style.setProperty('--agent',people[m.author]?.color||'#cfc6e6');
        entry.el.innerHTML=messageHTML(m,collapsible,from,shared);
        for(const c of entry.el.querySelectorAll('canvas[data-agent]'))drawPerson(c,c.dataset.agent);
        if(people[m.author]&&store.get(replyKey(m.id)))openReply(entry,m,{focus:false});
      }
      previous.set(pane,entry.el);
    });
  }
  for(const [key,entry] of rendered)if(!wanted.has(key)){entry.el.remove();rendered.delete(key);}
  $('#welcome').hidden=!!visible.length;
  for(const pane of activePanes){
    if(following.has(pane)){if(changed.has(pane)||followNext)bottom(pane);}
    else if(changed.has(pane))pane.jump.hidden=false;
  }
  followNext=false;updateHistoryButtons();
}
$('#messages').addEventListener('toggle',e=>{const d=e.target.closest?.('[data-brief]');if(d)opened.set(Number(d.dataset.brief),d.open);},true);
$('#messages').addEventListener('click',async e=>{
  const code=e.target.closest('[data-copy-code]'),msg=e.target.closest('[data-copy-msg]');
  const text=code?code.parentElement.querySelector('pre').innerText:msg?records.find(m=>m.id===Number(msg.dataset.copyMsg))?.text:null;
  if(text==null)return;
  e.preventDefault();
  const b=code||msg;
  try{await navigator.clipboard.writeText(text);b.textContent='Copied';}catch{b.textContent='Copy failed';}
  setTimeout(()=>{b.textContent='Copy';},1400);
});
$('#messages').addEventListener('click',async e=>{
  const go=e.target.closest('[data-goto-msg]');if(go){reveal(Number(go.dataset.gotoMsg));return;}
  const act=e.target.closest('[data-open-activity]');if(act){openSheet('details',{opener:act,activity:true});const log=$('#taskdetails [data-side-task="'+Number(act.dataset.openActivity)+'"]');if(log){log.open=true;log.scrollIntoView({block:'nearest'});}return;}
  const intervene=e.target.closest('[data-intervene]');
  if(intervene){
    intervene.disabled=true;
    try{
      const result=await api('direction',{action:'intervene',id,task:Number(intervene.dataset.task),message:Number(intervene.dataset.intervene)});
      toast(result.steering?'Interrupting the current turn. Changes already made are kept.':'Follow-up still pending. No active turn could be interrupted.');
    }catch(err){alertMsg(err.message);}
    finally{intervene.disabled=false;await refresh();}
    return;
  }
  const askDir=e.target.closest('[data-ask-dir]');
  if(askDir){
    askDir.disabled=true;
    try{await api('direction',{action:'ask',id,message:Number(askDir.dataset.askDir),agent:askDir.dataset.agent});toast(agentName(askDir.dataset.agent)+' is answering it now, read-only.');}
    catch(err){alertMsg(err.message);askDir.disabled=false;}
    followNext=true;await refresh();return;
  }
  const withdraw=e.target.closest('[data-withdraw-dir]');
  if(withdraw){
    if(!confirm('Withdraw this follow-up? No agent turn has taken it yet, so no agent will see it.'))return;
    withdraw.disabled=true;
    try{await api('direction',{action:'withdraw',id,message:Number(withdraw.dataset.withdrawDir)});toast('Follow-up withdrawn.');}
    catch(err){alertMsg(err.message);withdraw.disabled=false;}
    await refresh();return;
  }
  const edit=e.target.closest('[data-edit-dir]');if(!edit)return;
  const mid=Number(edit.dataset.editDir),m=records.find(r=>r.id===mid);
  const existing=$('#messages').querySelector('article[data-id="'+mid+'"] .editdir textarea');
  if(existing){existing.focus();return;}
  const entry=rendered.get(mid);
  if(!m||!entry||entry.el.querySelector('.editdir'))return;
  const form=document.createElement('div');form.className='editdir';
  form.innerHTML='<label class="sr" for="editdir'+mid+'">Edit follow-up</label><textarea id="editdir'+mid+'" maxlength="24000" rows="3"></textarea><div class="editbar"><small class="muted">Your edit reaches the agent only if no turn has taken this message yet.</small><button type="button" class="button" data-cancel>Cancel</button><button type="button" class="button primary" data-save>Save</button></div>';
  const area=form.querySelector('textarea');area.value=m.text;
  const text=entry.el.querySelector('.msgtext');if(text)text.replaceWith(form);else entry.el.querySelector('.msghead').after(form);
  area.focus();area.setSelectionRange(area.value.length,area.value.length);
  const close=()=>{form.remove();entry.key=null;thread();};
  form.querySelector('[data-cancel]').onclick=close;
  area.onkeydown=ev=>{if(ev.key==='Escape')close();if(ev.key==='Enter'&&(ev.ctrlKey||ev.metaKey)){ev.preventDefault();form.querySelector('[data-save]').click();}};
  form.querySelector('[data-save]').onclick=async ev=>{
    const value=area.value.trim();if(!value){alertMsg('A follow-up can’t be empty. Withdraw it instead.');return;}
    ev.target.disabled=true;
    try{await api('direction',{action:'edit',id,message:mid,text:value});toast('Follow-up updated.');close();}
    catch(err){alertMsg(err.message);if(err.status===409)close();else ev.target.disabled=false;}
    await refresh();
  };
});
// Live activity under the running message: commands, file edits and reads as they happen (last 50, kept in memory).
let activityOpen=store.get('relay.activity')!=='closed';
const ago=ms=>{const s=Math.max(0,Math.round(ms/1000));return s<5?'just now':s<60?s+'s ago':s<3600?Math.floor(s/60)+' min ago':Math.floor(s/3600)+'h '+Math.floor(s%3600/60)+'m ago';};
function tickAgo(){for(const el of all('[data-ago]')){if(!el.dataset.ago)continue;const quiet=Date.now()+skew-Number(el.dataset.ago);el.textContent=ago(quiet);el.classList.toggle('quiet',quiet>120000);el.title=quiet>120000?'No progress reported for a while. Long builds and tests can be silent; Relay stops a run only after the limits in Settings → Long-running tasks.':'';}}
function activityLog(){
  const a=state?.active&&state.active.session===id?state.active:null;
  for(const slot of all('[data-activity]')){
    const whole=slot.dataset.activity==='task',mid=Number(slot.dataset.activity);
    const list=a?(a.activity||[]).filter(x=>whole||x.message===mid):[];
    const key=JSON.stringify([!!a,list.length,list.at(-1)?.at,a?.lastEvent&&Math.floor(a.lastEvent/1000)]);
    if(slot.dataset.key===key)continue;slot.dataset.key=key;
    if(!a||!a.activity){slot.innerHTML='';continue;}
    const items=list.slice().reverse().map(x=>'<li class="act '+esc(x.kind)+'"><time>'+esc(new Date(x.at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}))+'</time><span>'+(x.agent&&a.lanes?.length?'<b class="actwho" style="--agent:'+agentColor(x.agent)+'">'+esc(agentName(x.agent))+'</b> ':'')+esc(x.text)+'</span></li>').join('');
    const who=whole?'<span class="tag">'+esc(a.lanes?.length>1?'Claude Code + Codex':agentName(a.agent))+(routes[a.mode]?.stages?.[a.step]?' · '+esc(routes[a.mode].stages[a.step].stage):'')+'</span> ':'';
    const scroll=slot.querySelector('.activitylog ol')?.scrollTop??activityScroll;
    slot.innerHTML='<details class="activitylog"'+(activityOpen?' open':'')+'><summary>Activity '+who+'<span class="muted">· '+(list.length?list.length+(list.length>=50?'+':'')+' step'+(list.length===1?'':'s'):'no steps yet')+' · last update <span data-ago="'+esc(String(a.lastEvent||''))+'"></span></span></summary>'+(items?'<ol>'+items+'</ol>':'<p class="muted small">Commands, file edits and reads appear here as the agent works.</p>')+'</details>';
    const ol=slot.querySelector('.activitylog ol');if(ol&&whole)ol.scrollTop=scroll;
  }
  tickAgo();
  sideActivity();
}
const sideLogState=new Map();
const sideLogKey=task=>JSON.stringify([projectId,id,String(task)]);
function rememberSideLogs(){
  for(const log of all('#sideActivity [data-side-task]')){const key=sideLogKey(log.dataset.sideTask),saved=sideLogState.get(key);sideLogState.set(key,{open:log.open,scroll:log.open?(log.querySelector('ol')?.scrollTop||0):(saved?.scroll||0)});}
}
function sideActivity(){
  let box=$('#sideActivity');
  if(!box){box=document.createElement('section');box.id='sideActivity';const todos=$('#taskdetails .session-todos');if(todos)todos.before(box);else $('#taskdetails').append(box);}
  const sides=(state?.sides||[]).filter(s=>s.session===id);
  const key=JSON.stringify(sides);if(box.dataset.key===key)return;box.dataset.key=key;
  rememberSideLogs();
  box.innerHTML=sides.map(s=>'<details class="sideactivitylog"'+(sideLogState.get(sideLogKey(s.task))?.open===false?'':' open')+' data-side-task="'+Number(s.task)+'"><summary>Side question · '+esc(agentName(s.agent))+' <span class="muted">#'+Number(s.task)+'</span></summary><p>'+esc(s.text||s.title||'Read-only side question')+'</p>'+((s.activity||[]).length?'<ol>'+(s.activity||[]).slice().reverse().map(x=>'<li class="act '+esc(x.kind)+'"><time>'+esc(time(x.at))+'</time><span>'+esc(x.text)+'</span></li>').join('')+'</ol>':'<p class="muted small">No activity reported yet.</p>')+'</details>').join('');
  for(const log of box.querySelectorAll('[data-side-task]')){const ol=log.querySelector('ol');if(ol)ol.scrollTop=sideLogState.get(sideLogKey(log.dataset.sideTask))?.scroll||0;}
}
$('#taskdetails').addEventListener('toggle',e=>{if(e.target.matches?.('[data-side-task]')){const key=sideLogKey(e.target.dataset.sideTask);sideLogState.set(key,{...sideLogState.get(key),open:e.target.open});}},true);
$('#taskdetails').addEventListener('scroll',e=>{const log=e.target.closest?.('[data-side-task]');if(log?.open&&e.target.matches('ol')){const key=sideLogKey(log.dataset.sideTask);sideLogState.set(key,{...sideLogState.get(key),scroll:e.target.scrollTop});}},true);
$('#messages').addEventListener('toggle',e=>{if(e.target.classList?.contains('activitylog')){activityOpen=e.target.open;store.set('relay.activity',activityOpen?null:'closed');}},true);
$('#taskdetails').addEventListener('toggle',e=>{if(e.target.classList?.contains('activitylog')){activityOpen=e.target.open;store.set('relay.activity',activityOpen?null:'closed');}},true);
// Details is redrawn on every refresh: keep the reader's place in the Activity list.
let activityScroll=0;
$('#taskdetails').addEventListener('scroll',e=>{if(e.target.matches?.('.activitylog ol'))activityScroll=e.target.scrollTop;},true);
function reveal(messageId){
  const entry=rendered.get(messageId);if(!entry){loadMessage(messageId);return;}
  const d=entry.el.querySelector('details.brief');if(d){d.open=true;opened.set(messageId,true);}
  entry.el.scrollIntoView({block:'start',behavior:reduced.matches?'auto':'smooth'});
  entry.el.classList.remove('flash');void entry.el.offsetWidth;entry.el.classList.add('flash');
}
$('#taskdetails').addEventListener('toggle',event=>{
  const el=event.target;if(el.matches?.('[data-todo-view]'))store.set(el.dataset.todoViewKey,el.open?'open':'closed');
},true);
$('#taskdetails').addEventListener('click',async event=>{
  const insert=event.target.closest('[data-todo-insert]');
  if(insert){
    const item=sessionTodos.find(t=>t.agent===insert.dataset.todoAgent&&t.id===insert.dataset.todoId);if(!item)return;
    const prompt=$('#prompt'),text=(prompt.value.trim()?prompt.value.replace(/\s+$/,'')+'\n\n':'')+item.text;
    if(text.length>prompt.maxLength){alertMsg('The prompt is full. Shorten it before adding this to-do.');return;}
    prompt.value=text;prompt.dispatchEvent(new Event('input',{bubbles:true}));
    closeSheet({restore:false});prompt.focus();prompt.setSelectionRange(text.length,text.length);return;
  }
  const button=event.target.closest('[data-todo-action]');if(!button)return;
  button.disabled=true;
  try{await api('todos',{session:id,action:button.dataset.todoAction,agent:button.dataset.todoAgent,id:button.dataset.todoId});await refresh();}
  catch(error){alertMsg(error.message);}
  finally{button.disabled=false;}
});
$('#taskdetails').addEventListener('change',async event=>{
  const input=event.target.closest('input[data-todo-id]');if(!input)return;
  input.disabled=true;
  try{await api('todos',{session:id,agent:input.dataset.todoAgent,id:input.dataset.todoId,status:input.checked?'done':'pending'});await refresh();}
  catch(error){input.checked=!input.checked;alertMsg(error.message);}
  finally{input.disabled=false;}
});
// Select text in a message to quote it in your reply or save it as a project decision.
// Selecting never sends anything: Quote only adds the passage to the composer.
const selTools=$('#selectionTools'),selBtn=$('#selectionDecision'),quoteBtn=$('#selectionQuote');
let selected=null,selectionAction=false;
document.body.append(selTools);
function updateSelection(){
  if(selectionAction)return;
  const s=getSelection(),raw=s?.toString()||'',text=raw.trim();
  const range=s?.rangeCount?s.getRangeAt(0):null;
  const start=range&&(range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement);
  const article=start?.closest?.('#messages article[data-id]:not(.pointer)');
  if(!text||!range||!$('#messages').contains(range.commonAncestorContainer)||start?.closest('.editdir,.inlinereply')){selTools.hidden=true;selected=null;return;}
  const m=records.find(r=>r.id===Number(article?.dataset.id));
  const prefix=range.cloneRange(),body=article?.querySelector('.msgtext');
  let offset=-1;
  if(body&&body.contains(range.endContainer)){
    prefix.selectNodeContents(body);prefix.setEnd(range.startContainer,range.startOffset);
    const occurrence=prefix.toString().split(raw).length-1;let from=0;
    for(let i=0;i<=occurrence;i++){offset=(m?.text||'').indexOf(raw,from);if(offset<0)break;from=offset+raw.length;}
  }
  selected={raw,text,start:offset,message:m?.id??null,author:m?.author||'',stage:m?.stage==='Direction'?'Follow-up':m?.stage||''};
  selBtn.hidden=!state?.decisions||text.length>400;
  const rect=range.getBoundingClientRect();
  selTools.hidden=false;
  selTools.style.left=Math.max(8,Math.min(innerWidth-selTools.offsetWidth-8,rect.left))+'px';
  selTools.style.top=Math.max(8,Math.min(innerHeight-selTools.offsetHeight-8,rect.top-selTools.offsetHeight-8))+'px';
}
document.addEventListener('selectionchange',updateSelection);
selTools.addEventListener('pointerdown',e=>{selectionAction=true;e.preventDefault();});
selTools.addEventListener('mousedown',e=>e.preventDefault());
document.addEventListener('pointerup',()=>setTimeout(()=>{selectionAction=false;},0));
document.addEventListener('pointercancel',()=>{selectionAction=false;});
$('#feed').addEventListener('scroll',updateSelection,{passive:true});
window.addEventListener('resize',updateSelection);
quoteBtn.onclick=()=>{
  if(!selected)return;
  setQuotes(addQuote(quotes,makeQuote({...selected,text:selected.raw})));
  selTools.hidden=true;getSelection().removeAllRanges();
  const p=$('#prompt');p.focus();p.setSelectionRange(p.value.length,p.value.length);
  toast('Quote added to your message. Nothing is sent until you press '+$('#sendLabel').textContent+'.');
};
$('#selectionSideChat').onclick=()=>{if(!selected)return;const q=makeQuote({...selected,text:selected.raw});q.start=selected.start<0?-1:selected.start+selected.raw.indexOf(q.text);selTools.hidden=true;getSelection().removeAllRanges();sideChats.open(q);};
selBtn.onclick=async()=>{
  if(!selected)return;
  try{await api('decisions',{action:'add',text:selected.text.replace(/\s+/g,' '),status:'accepted'});selTools.hidden=true;getSelection().removeAllRanges();showTab('decisions');openSide(true);await refresh();}
  catch(e){alertMsg(e.message);}
};
// Reply under an agent message. The draft is kept per message until it is sent or cancelled;
// "Continue in composer" moves it (with the message as a quote) into the main composer.
function destinationLabel(text){
  const target=messageTarget(text),mention=mentionOf(text);
  if(target)return 'Adds to the current task ('+(routes[composerMode(target.mode)]?.label||target.mode)+')';
  if(mention)return 'New task → '+agentName(mention)+' only';
  return 'New task · '+routes[modeSelect.value].label+' · '+(accessLabels[accessSelect.value]||accessSelect.value);
}
function replyQuote(m){return makeQuote({text:summary(m.text,300)||'(no text)',message:m.id,author:m.author,stage:m.stage});}
function openReply(entry,m,{focus=true}={}){
  if(entry.el.querySelector('.inlinereply'))return entry.el.querySelector('.inlinereply textarea').focus();
  const box=document.createElement('div');box.className='inlinereply';
  box.innerHTML='<label class="sr" for="reply'+m.id+'">Reply to this message</label><textarea id="reply'+m.id+'" maxlength="24000" rows="3" placeholder="Reply to '+esc(agentName(m.author))+'…"></textarea>'+
    '<div class="editbar"><small class="muted replydest"></small><button type="button" class="button" data-reply-cancel>Cancel</button><button type="button" class="button" data-reply-move>Continue in composer</button><button type="button" class="button primary" data-reply-send>Send</button></div><p class="err replyerr" hidden role="alert"></p>';
  const area=box.querySelector('textarea'),dest=box.querySelector('.replydest'),error=box.querySelector('.replyerr');
  area.value=store.get(replyKey(m.id))||'';
  const label=()=>{dest.textContent=destinationLabel(area.value);};label();
  area.oninput=()=>{store.set(replyKey(m.id),area.value.trim()?area.value:null);label();};
  const close=()=>{store.set(replyKey(m.id),null);box.remove();entry.key=null;thread();};
  box.querySelector('[data-reply-cancel]').onclick=()=>{if(area.value.trim()&&!confirm('Discard this reply?'))return;close();};
  box.querySelector('[data-reply-move]').onclick=()=>{
    const p=$('#prompt');
    setQuotes(addQuote(quotes,replyQuote(m)));
    if(area.value.trim()){p.value=(p.value.trim()?p.value.replace(/\s+$/,'')+'\n\n':'')+area.value.trim();saveDraft();updateComposer();}
    close();p.focus();p.setSelectionRange(p.value.length,p.value.length);
  };
  const send=box.querySelector('[data-reply-send]');
  const warning=document.createElement('div');
  warning.className='reply-overlap';warning.hidden=true;box.append(warning);
  let shown='';
  send.onclick=()=>submitReply();
  async function submitReply(choice){
    const peers=messageTarget(area.value.trim())?[]:projectPeers();
    if(peers.length&&accessSelect.value!=='read'&&(!choice||shown!==peerKey(peers))){
      shown=peerKey(peers);
      warning.innerHTML='<strong>Running in this project</strong><br>'+peerList(peers)+'<br>'+overlapWarning+'<br>'+
        '<button type="button" class="button primary">Run anyway</button> <button type="button" class="button">Add to queue</button> <button type="button" class="button">Cancel</button>';
      const [run,wait,cancel]=warning.querySelectorAll('button');
      run.onclick=()=>submitReply('run');wait.onclick=()=>submitReply('wait');
      cancel.onclick=()=>{warning.hidden=true;area.focus();};
      warning.hidden=false;cancel.focus();return;
    }
    warning.hidden=true;
    const text=area.value.trim();if(!text){area.focus();return;}
    if(pending)return;
    send.disabled=true;error.hidden=true;pending=true;updateComposer();
    try{await deliver({text,attachments:[],quoted:[replyQuote(m)],alongside:choice==='run'?peers.map(j=>j.task):null});close();followNext=true;await refresh();toast('Reply sent.');}
    catch(err){error.textContent=err.message;error.hidden=false;send.disabled=false;if(err.status===409)await refresh();}
    finally{pending=false;updateComposer();}
  };
  area.onkeydown=ev=>{if(ev.key==='Escape')box.querySelector('[data-reply-cancel]').click();if(ev.key==='Enter'&&(ev.ctrlKey||ev.metaKey)){ev.preventDefault();send.click();}};
  (entry.el.querySelector('.msgfoot')||entry.el.lastElementChild).after(box);
  if(focus){area.focus();area.setSelectionRange(area.value.length,area.value.length);}
}
$('#messages').addEventListener('click',e=>{
  const b=e.target.closest('[data-reply]');if(!b)return;
  const mid=Number(b.dataset.reply),m=records.find(r=>r.id===mid),entry=rendered.get(mid);
  if(m&&entry)openReply(entry,m);
});

/* ---------- Deliverables and decisions ---------- */
const kindLabels={plan:'Plan',result:'Result',review:'Review',options:'Options',decision:'Decision'};
function deliverables(){
  const box=$('#deliverables');
  if(!id){box.innerHTML='<p class="empty">Plans, results, reviews and changed files from this session collect here.</p>';box.dataset.key='';return;}
  const list=chains().reverse();
  const key=JSON.stringify([snaps,state?.active?.id,list.map(c=>[c.root,c.latest.state,c.messages.map(m=>[m.id,m.state,m.files?.length,m.checks?.length])])]);
  if(box.dataset.key===key)return;box.dataset.key=key;
  const html=list.map(c=>{
    const stages=routes[c.mode]?.stages||[];
    const items=c.messages.filter(m=>m.state==='done'&&stages[m.step]?.deliverable);
    const ev=evidence(c.messages);
    if(!items.length&&!ev.files.length&&!dchanges(c))return '';
    return '<section class="dgroup"><h3><span class="pill sm '+(failedStates.includes(c.latest.state)?'failed':c.latest.state)+'">'+esc(stateLabels[c.latest.state]||c.latest.state)+'</span>'+esc(summary(c.text,70))+'</h3>'+
      items.map(m=>{
        const kind=stages[m.step].deliverable;
        const reviewer=m.author==='claude'?'codex':'claude';
        return '<div class="ditem" style="--agent:'+agentColor(m.author)+'"><div class="dhead">'+dot(m.author)+'<b>'+esc(kindLabels[kind])+'</b><span>'+esc(agentName(m.author)+' · '+m.stage)+'</span></div><p>'+esc(summary(m.control?.summary||m.text,120))+'</p>'+
          '<div class="dactions"><button type="button" class="linkbtn" data-goto="'+m.id+'">Open</button>'+(kind!=='review'?'<button type="button" class="linkbtn" data-review="'+m.id+'" data-reviewer="'+reviewer+'" title="Ask '+esc(agentName(reviewer))+' for a read-only review">Review with '+esc(agentName(reviewer))+'</button>':'')+'</div></div>';
      }).join('')+
      (ev.files.length?'<details class="dfiles"><summary>'+ev.files.length+' changed file'+(ev.files.length>1?'s':'')+' <em>recorded</em></summary><ul>'+ev.files.map(f=>'<li>'+fileButton(f)+'</li>').join('')+'</ul></details>':'')+
      dchanges(c)+(ev.checks.length?'<p class="dchecks '+(ev.checks.every(x=>x.ok)?'good':'bad')+'">'+ev.checks.length+' command'+(ev.checks.length>1?'s':'')+' recorded · '+(ev.checks.every(x=>x.ok)?'all passed':ev.checks.filter(x=>!x.ok).length+' failed')+'</p>':'')+'</section>';
  }).join('');
  box.innerHTML=html||'<p class="empty">Nothing yet. Plans, results and reviews appear here as agents finish their stages.</p>';
}
$('#deliverables').addEventListener('click',async e=>{
  const goto=e.target.closest('[data-goto]');if(goto){reveal(Number(goto.dataset.goto));if(matchMedia('(max-width:1100px)').matches)openSide(false);return;}
  const rev=e.target.closest('[data-review]');if(!rev)return;
  const wanted=id,version=sessionVersion;rev.disabled=true;
  const m=records.find(r=>r.id===Number(rev.dataset.review))||await loadMessage(Number(rev.dataset.review),false);
  if(!m||id!==wanted||version!==sessionVersion){rev.disabled=false;return;}
  const stages=routes[m.mode].stages,kind=kindLabels[stages[m.step].deliverable];
  const text='Review the '+kind.toLowerCase()+' from '+agentName(m.author)+' ('+m.stage+', message #'+m.id+'). Report problems, risks and concrete changes, ordered by importance. Keep disagreements explicit and say what you verified in the project files.\n\n--- '+kind+' under review ---\n'+m.text.slice(0,16000);
  rev.disabled=true;
  try{await api('run',{id,text,mode:rev.dataset.reviewer,access:'read',requestKey:'review:'+m.id+':'+rev.dataset.reviewer});followNext=true;await refresh();}
  catch(err){alertMsg(err.message);}finally{rev.disabled=false;}
});
function renderContinuity(){
  const list=$('#continuityList');
  if(!list)return;
  const key=JSON.stringify(continuityRows);
  if(list.dataset.key===key)return;
  list.dataset.key=key;
  const issues=continuityRows.filter(r=>r.result==='violated').length;
  $('#continuityCount').textContent=continuityRows.length?'('+continuityRows.length+(issues?', '+issues+' flagged':'')+')':'';
  list.innerHTML=continuityRows.map((r,i)=>'<li class="decision"><div class="dtext"><small class="muted">Task #'+r.root+' ? '+esc(r.agent)+' #'+r.message+' ? '+esc(r.key)+(r.previous?' ? updates #'+r.previous:'')+'</small><br><strong>'+esc(r.kind)+' ? '+esc(r.result)+'</strong><br>'+esc(r.text)+
    (r.source?'<br><small>User #'+r.source+' ?'+esc(r.quote)+'?</small>':'')+
    (r.related.length?'<br><small>Related to '+esc(r.related.join(', '))+'</small>':'')+
    (r.evidence?'<br>'+esc(r.evidence):'')+(r.recheck?'<br><strong>'+esc(r.recheck)+'</strong>':'')+
    '</div><button type="button" class="linkbtn" data-copy-rule="'+i+'">Use as draft</button></li>').join('')||'<li class="empty">No task records yet.</li>';
  list.onclick=e=>{
    const button=e.target.closest('[data-copy-rule]');
    if(!button)return;
    const input=$('#decisionText');
    if(input.value.trim()&&!confirm('Replace your unsaved decision draft?'))return;
    input.value=continuityRows[Number(button.dataset.copyRule)].text;
    input.focus();
  };
}
function decisions(){
  renderContinuity();
  const list=state?.decisions;
  $('#decisionCount').textContent=list?.length?String(list.filter(d=>d.status==='accepted').length):'';
  const box=$('#decisionList');
  if(!list){box.innerHTML='<li class="empty">Restart Relay to enable project decisions.</li>';$('#decisionForm').hidden=true;return;}
  $('#decisionForm').hidden=false;
  const key=JSON.stringify(list);
  if(box.dataset.key===key||box.querySelector('input.editing'))return;box.dataset.key=key;
  box.innerHTML=list.length?list.map(d=>'<li class="decision '+d.status+'" data-decision="'+d.id+'"><span class="dtext">'+esc(d.text)+'</span><div class="dbtns">'+
    '<button type="button" class="status" data-toggle title="'+(d.status==='accepted'?'Sent with every handoff. Click to mark as a proposal.':'Not sent to agents. Click to accept.')+'">'+(d.status==='accepted'?'Accepted':'Proposed')+'</button>'+
    '<button type="button" class="linkbtn" data-edit>Edit</button><button type="button" class="linkbtn" data-remove aria-label="Remove decision">Remove</button></div></li>').join('')
    :'<li class="empty">No decisions yet. Add one, or select text in a message and save it.</li>';
}
$('#decisionForm').onsubmit=async e=>{
  e.preventDefault();const input=$('#decisionText');if(!input.value.trim())return;
  try{await api('decisions',{action:'add',text:input.value,status:'accepted'});input.value='';await refresh();if($('#notebookPreview').open)loadPreview();}catch(err){alertMsg(err.message);}
};
$('#decisionList').addEventListener('click',async e=>{
  const li=e.target.closest('[data-decision]');if(!li)return;
  const did=Number(li.dataset.decision),d=state.decisions.find(x=>x.id===did);
  try{
    if(e.target.closest('[data-toggle]'))await api('decisions',{action:'update',id:did,status:d.status==='accepted'?'proposed':'accepted'});
    else if(e.target.closest('[data-remove]'))await api('decisions',{action:'remove',id:did});
    else if(e.target.closest('[data-edit]')){
      const input=document.createElement('input');input.className='editing';input.value=d.text;input.maxLength=400;input.setAttribute('aria-label','Edit decision');
      li.querySelector('.dtext').replaceWith(input);input.focus();
      const done=async save=>{
        input.onblur=null;
        if(save&&input.value.trim()&&input.value.trim()!==d.text){try{await api('decisions',{action:'update',id:did,text:input.value});}catch(err){alertMsg(err.message);}}
        $('#decisionList').dataset.key='';input.classList.remove('editing');await refresh();
      };
      input.onkeydown=ev=>{if(ev.key==='Enter'){ev.preventDefault();done(true);}if(ev.key==='Escape')done(false);};
      input.onblur=()=>done(true);
      return;
    }
    await refresh();
  }catch(err){alertMsg(err.message);}
});
function showTab(tab){
  sideTab=tab;
  for(const b of all('.tab'))b.classList.toggle('active',b.dataset.tab===tab),b.setAttribute('aria-selected',String(b.dataset.tab===tab));
  $('#deliverables').hidden=tab!=='deliverables';$('#decisions').hidden=tab!=='decisions';$('#gallery').hidden=tab!=='gallery';$('#roadmap').hidden=tab!=='roadmap';
  if(tab==='roadmap')loadRoadmap();
  if(tab==='gallery')gallery.load(true);
  if(tab==='gallery')galleryReview.load();
  if(tab==='decisions')workspaceTools.load();
  if(tab==='decisions'&&$('#notebookPreview').open)loadPreview();
}
const gallery=createGallery({box:$('#galleryBody'),compareButton:$('#galleryCompare'),hint:$('#galleryHint'),api,project:()=>projectId,session:()=>id,viewer,
  onReference:file=>{attach.add([file]);},onToast:toast,onError:alertMsg});
const mergeResolver=createMergeResolver({api,project:()=>projectId,onSaved:refresh});
const sideChats=createSideChats({api,project:()=>projectId,session:()=>id,onError:alertMsg,onSent:refresh,onSource:reveal});
const workspaceTools=createWorkspaceTools({box:$('#workspaceTools'),api,project:()=>projectId,session:()=>id,onError:alertMsg,onToast:toast,onReference:file=>attach.add([file])});
const galleryReview=createGalleryReview({box:$('#galleryReview'),api,project:()=>projectId,session:()=>id,onToast:toast,onOpen:path=>viewer.openFile(path)});
$('#sideChatsOpen').onclick=()=>{if(!id){toast('Start or open a session first.');return;}sideChats.open();};
$('#dotsLiveScope').addEventListener('toggle',async()=>{
  if(!$('#dotsLiveScope').open)return;const box=$('#dotsLiveScopeBody');box.textContent='Loading proposed scope…';
  try{const s=await api('dots-scope');box.innerHTML='<p><b>Live transmission disabled.</b> '+esc(s.recipient?.value?'Proposed recipient: '+s.recipient.value:'Recipient and account are not confirmed.')+'</p><dl>'+[
    ['Project scope',s.data?.scope],['Fields',(s.data?.fields||[]).join(', ')],['Excluded',(s.data?.excluded||[]).join(', ')],['Frequency',s.frequency?.proposed],['Transport',[s.transport?.state,s.transport?.proposed].filter(Boolean).join(' · ')],['Access',s.access],['Retention',s.retention?.note],['Revocation',(s.revocation||[]).join('; ')]
    ].map(([k,v])=>'<dt><b>'+esc(k)+'</b></dt><dd>'+esc(v||'Not specified')+'</dd>').join('')+'</dl><p class="muted small">Account verification, a reviewed manual sample, verified restricted transport and approval of the exact recipient and scope are required before live transmission.</p>';}
  catch(e){box.textContent=e.message;}
});
// Reload the gallery when the session's tasks or restore points change, while the tab is showing.
let galleryKey='';
function galleryPanel(){
  if(sideTab!=='gallery'||!document.body.classList.contains('sideopen'))return;
  const key=JSON.stringify([id,tasks.map(t=>[t.id,t.state]),snaps.map(s=>[s.task,s.state,s.count,s.undone,s.partial]),records.filter(m=>m.state==='done'&&m.author!=='user').length]);
  if(key===galleryKey&&gallery.session===id)return;galleryKey=key;gallery.load();
}
/* ---------- Project profile and restore-point setting ---------- */
const profileKeys=['engine','projectFile','setup','platforms','look','pixelScale','plugins','rules'];
let profileDirty=false,profileFor='';
function profilePanel(){
  const p=state?.profile;
  if(!p){$('#profileBox').hidden=true;return;}
  $('#profileBox').hidden=false;
  const editing=$('#profileBox').contains(document.activeElement);
  if(projectId!==profileFor){profileDirty=false;profileFor=projectId;$('#profileSaved').textContent='';}
  if(!profileDirty&&!editing)for(const k of profileKeys){const el=$('#pf-'+k),v=p.data[k]??'';if(el.value!==String(v))el.value=v;}
  $('#profileSummary').textContent=p.data.engine?'· '+p.data.engine:'· not set';
  if(document.activeElement!==$('#restoreSetting'))$('#restoreSetting').value=p.restore;
  $('#restoreStatus').textContent=restoreText(p);
}
function restoreText(p){
  const m=p.measured,git=m?.git?' Use git to undo changes.':'';
  const big=m&&!m.fits?(m.over==='size'?'over 1 GB of project files':'over 25,000 project files'):'';
  if(p.restore==='off')return 'Off for every task. Build together takes no restore point.'+git;
  if(p.restore==='on')return 'On for every task'+(big?'. This project has '+big+', so each task scans it twice and only part of it can be restored.':'.');
  if(!m)return 'Automatic: on for projects small enough to cover, off for very large ones. Build together captures only assigned files.';
  return m.fits?'Automatic: on. This project fits ('+fmt(m.files)+' files'+(m.large?', '+m.large+' over 15 MB not covered':'')+').':'Automatic: off for ordinary tasks. This project has '+big+'. Build together still captures assigned files.'+git;
}
for(const k of profileKeys)$('#pf-'+k).addEventListener('input',()=>{profileDirty=true;$('#profileSaved').textContent='Not saved';});
$('#profileSave').onclick=async()=>{
  const profile={};for(const k of profileKeys)profile[k]=$('#pf-'+k).value;
  $('#profileSave').disabled=true;
  try{await api('profile',{profile});profileDirty=false;$('#profileSaved').textContent='Saved';await refresh();if($('#notebookPreview').open)loadPreview();}
  catch(e){alertMsg(e.message);}finally{$('#profileSave').disabled=false;}
};
$('#profileDetect').onclick=async()=>{
  const b=$('#profileDetect');b.disabled=true;$('#profileSaved').textContent='Reading the project…';
  try{
    const r=await api('profile',{action:'detect'});
    if(!r.found){$('#profileSaved').textContent='No .uproject, project.godot or Unity project found near the top of this folder.';return;}
    let filled=0;
    for(const [k,v] of Object.entries(r.fields)){const el=$('#pf-'+k);if(el&&(!el.value.trim()||confirm('Replace '+el.closest('label').firstChild.textContent.trim()+' with “'+v+'”?'))){el.value=v;filled++;}}
    profileDirty=profileDirty||filled>0;$('#profileSaved').textContent=filled?'Filled '+filled+' field'+(filled>1?'s':'')+' from the project · not saved yet':'Nothing changed.';
  }catch(e){$('#profileSaved').textContent=e.message;}finally{b.disabled=false;}
};
$('#restoreSetting').onchange=async e=>{
  $('#restoreStatus').textContent='Checking the project size…';
  try{await api('profile',{action:'restore',value:e.target.value});await refresh();}catch(err){alertMsg(err.message);}
};
// Measure the project once when the profile is opened, so automatic mode can say what it will do.
$('#profileBox').addEventListener('toggle',async()=>{
  if(!$('#profileBox').open||state?.profile?.measured)return;
  $('#restoreStatus').textContent='Checking the project size…';
  try{await api('profile',{action:'measure'});await refresh();}catch{}
});
/* ---------- Project notebook: notes and the exact text agents receive ---------- */
let notesDirty=false;
function notebook(){
  const n=state?.notes,area=$('#notesText');
  if(!n){$('#decisions .notes').hidden=true;return;}
  $('#decisions .notes').hidden=false;
  if(!notesDirty&&document.activeElement!==area&&area.value!==n.text)area.value=n.text;
  $('#notesCount').textContent=area.value.length.toLocaleString()+' / 4,000';
}
$('#notesText').addEventListener('input',()=>{notesDirty=true;$('#notesSaved').textContent='Not saved';$('#notesCount').textContent=$('#notesText').value.length.toLocaleString()+' / 4,000';});
$('#notesSave').onclick=async()=>{
  $('#notesSave').disabled=true;
  try{await api('notes',{text:$('#notesText').value});notesDirty=false;$('#notesSaved').textContent='Saved';await refresh();if($('#notebookPreview').open)loadPreview();}
  catch(e){alertMsg(e.message);}finally{$('#notesSave').disabled=false;}
};
async function loadPreview(){
  try{const {text}=await api('notebook-preview');$('#notebookText').textContent=text||'Nothing yet. Agents receive no project notes or decisions for this project.';}
  catch(e){$('#notebookText').textContent=e.message;}
}
$('#notebookPreview').addEventListener('toggle',()=>{if($('#notebookPreview').open)loadPreview();});
for(const b of all('.tab'))b.onclick=()=>showTab(b.dataset.tab);
function openSide(open,persist=true){
  if(open)closeSheet({restore:false});
  document.body.classList.toggle('sideopen',open);document.body.classList.toggle('sideclosed',!open);
  $('#panelToggle').setAttribute('aria-expanded',String(open));
  if(persist&&!matchMedia('(max-width:1100px)').matches)store.set('relay.side',open?'open':'closed');
}
$('#scene').addEventListener('studio-open-panel',e=>{
  if(!['gallery','decisions'].includes(e.detail))return;
  if(store.get('relay.studio.focus')==='true'){store.set('relay.studio.focus','false');applyStudio();}
  openSide(true);showTab(e.detail);$('[data-tab="'+e.detail+'"]').focus();
});
$('#panelToggle').onclick=()=>{if(store.get('relay.studio.focus')==='true'){store.set('relay.studio.focus','false');restoreStudioHeight();applyStudio();openSide(true);}else openSide(!document.body.classList.contains('sideopen'));};
$('#sideClose').onclick=()=>openSide(false);
// Left navigation: collapse to the icon strip (desktop only; at <=900px the strip/phone bar is the default and the button is hidden).
function applyNav(){
  const collapsed=store.get('relay.nav')==='collapsed',label=collapsed?'Expand navigation':'Collapse navigation',b=$('#navToggle');
  document.body.classList.toggle('navcollapsed',collapsed);
  b.setAttribute('aria-expanded',String(!collapsed));b.setAttribute('aria-label',label);b.title=label;
}
$('#navToggle').onclick=()=>{const anchor=readingAnchor();store.set('relay.nav',document.body.classList.contains('navcollapsed')?null:'collapsed');applyNav();restoreAnchor(anchor);};
applyNav();
/* ---------- Roadmap: Relay's ROADMAP.md, read-only ---------- */
let roadmapAt=0;
// ROADMAP.md is a plain to-do list: "- [ ]" items get an empty box, "- [x]" a ticked one, and the Done
// section starts folded so the list stays short.
function todoList(body){
  for(const li of body.querySelectorAll('li')){
    const first=li.firstChild;
    if(first?.nodeType!==3)continue;
    const m=/^\s*\[( |x|X)\]\s*/.exec(first.textContent);if(!m)continue;
    first.textContent=first.textContent.slice(m[0].length);
    const done=m[1]!==' ',box=document.createElement('span');
    box.className='todobox';box.textContent=done?'✓':'';box.setAttribute('aria-label',done?'Done':'To do');
    // One text span, so inline code stays inside the sentence instead of becoming its own flex item.
    const label=document.createElement('span');label.className='todotext';label.append(...li.childNodes);
    li.classList.add('todo');li.classList.toggle('done',done);li.append(box,label);
  }
  for(const h of body.querySelectorAll('h4')){
    if(!/^done\b/i.test(h.textContent.trim()))continue;
    const fold=document.createElement('details');fold.className='tododone';
    const sum=document.createElement('summary');sum.textContent=h.textContent;
    const items=[];for(let n=h.nextElementSibling;n&&n.tagName!=='H4'&&n.tagName!=='H3';n=n.nextElementSibling)items.push(n);
    const count=items.reduce((k,n)=>k+n.querySelectorAll('li').length,0);
    if(count)sum.textContent+=' ('+count+')';
    fold.append(sum,...items);h.replaceWith(fold);
  }
}
async function loadRoadmap(force=false){
  if(!force&&roadmapAt&&Date.now()-roadmapAt<60000)return;
  const body=$('#roadmapBody'),meta=$('#roadmapMeta');
  meta.textContent='Loading the roadmap…';
  try{
    const {text,updated}=await api('roadmap');
    body.innerHTML=renderMarkdown(text,null);
    todoList(body);
    // The side panel is narrow: each table row becomes a card whose cells carry their column name.
    for(const table of body.querySelectorAll('table')){
      const heads=[...table.querySelectorAll('thead th')].map(th=>th.textContent.trim());
      for(const row of table.querySelectorAll('tbody tr'))[...row.cells].forEach((td,i)=>{if(i)td.dataset.label=heads[i]||'';});
    }
    meta.textContent='Relay’s ROADMAP.md · updated '+new Date(updated).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
    roadmapAt=Date.now();
  }catch(e){
    roadmapAt=0;meta.textContent='Not loaded';
    body.innerHTML='<p class="err" role="alert">'+esc('The roadmap could not be loaded: '+e.message)+'</p>';
  }
}
$('#roadmapReload').onclick=()=>loadRoadmap(true);
function openRoadmap(){
  if(page!=='studio')navigate('studio');
  if(store.get('relay.studio.focus')==='true'){store.set('relay.studio.focus','false');applyStudio();}
  openSide(true);showTab('roadmap');$('[data-tab=roadmap]').focus();
}
$('#roadmapNav').onclick=openRoadmap;
openSide(!matchMedia('(max-width:1100px)').matches&&store.get('relay.side')!=='closed');

/* ---------- Queue, sidebar and history ---------- */
async function sendQueued(button,task,scope=projectId){
  button.disabled=true;
  try{
    let approval={};
    for(;;){
      const result=await api('send-now',{task,...approval},scope);
      if(result.started){toast('Queued task started.');return;}
      if(!result.confirm)throw Error('Could not start this task.');
      const notes=[];
      if(result.peers.length){
        notes.push('Running in this project\n'+result.peers.map(j=>agentName(j.agent)+' · '+j.text).join('\n'),overlapWarning);
      }
      if(result.extra)notes.push('All slots are busy. Start one extra task this time? Your settings will stay the same.');
      if(!confirm(['Send this queued task now?',...notes].join('\n\n')))return;
      approval={alongside:result.peers.map(j=>j.id),extra:result.extra};
    }
  }catch(error){toast(error.message);}
  finally{button.disabled=false;await refresh();}
}
function renderQueue(){
  const items=state.waiting||[],list=$('#waitingList');
  $('#waiting').hidden=!items.length;
  const key=JSON.stringify(items);
  if(list.dataset.key===key)return;list.dataset.key=key;
  $('#waitingCount').textContent=String(items.length);
  list.innerHTML=items.map(item=>'<li><span class="qpos">'+(item.position?'#'+item.position:'')+'</span><div><span class="queueText">'+esc(item.kind&&item.kind!=='new'?'Recovery: '+item.kind+' · '+item.text:item.text)+'</span><small>'+esc((routes[item.mode]?.label||item.mode)+' · '+item.title)+'</small></div><button type="button" class="linkbtn" data-send-now="'+item.id+'">Send now</button><button type="button" class="linkbtn" data-cancel="'+item.id+'">Remove</button></li>').join('');
}
$('#waitingList').onclick=async e=>{
  const start=e.target.closest('[data-send-now]');
  if(start)return sendQueued(start,Number(start.dataset.sendNow));
  const button=e.target.closest('[data-cancel]');if(!button)return;
  button.disabled=true;
  try{await api('unqueue',{task:Number(button.dataset.cancel)});}catch(error){alertMsg(error.message);}
  finally{button.disabled=false;await refresh();}
};
function sessionStatus(s){
  if(state?.active?.session===s.id)return 'running';
  if(s.queued>0)return 'queued';
  if(recoverableStates.includes(s.task_state)||s.task_state==='asking')return 'attention';
  return s.task_state?'done':'';
}
function history(){
  const sessions=(state?.sessions||[]).filter(s=>!s.side_parent&&!s.archived);
  const statusText={running:'Running',queued:'Queued',attention:'Needs attention',done:'Done'};
  const more=s=>'<button type="button" class="iconbtn session-more" data-session-more="'+esc(s.id)+'" aria-label="Actions for '+esc(s.title)+'" aria-haspopup="menu" aria-controls="sessionActions" aria-expanded="false"'+(sessionActionBusy||pending?' disabled':'')+'>⋯</button>';
  const draw=(box,rows,recent)=>{
    if(sessionMenuTarget?.container===box.id)return;
    const key=JSON.stringify([id,state?.active?.session,rows,recent?null:[showArchived,archivesLoaded,archivesError],sessionActionBusy,pending]);
    if(box.dataset.key===key)return;box.dataset.key=key;
    const focused=box.contains(document.activeElement)?{key:document.activeElement.dataset.session?'session':'sessionMore',value:document.activeElement.dataset.session||document.activeElement.dataset.sessionMore}:null;
    box.innerHTML=rows.map(s=>{const st=s.archived?'':sessionStatus(s);return '<div class="session-row"><button type="button" class="'+(recent?'recent'+(s.id===id?' current':''):'histrow')+'" data-session="'+esc(s.id)+'" title="'+esc(s.title)+'"><i class="sdot '+st+'"></i><span>'+esc(s.title)+(recent?'':'<small>'+esc(s.folder)+'</small>')+'</span>'+(recent?'':'<small>'+(s.archived?'Archived · ':st?esc(statusText[st])+' · ':'')+esc(new Date(s.updated).toLocaleDateString())+'</small>')+'</button>'+more(s)+'</div>';}).join('')||'<p class="'+(recent?'quiet':'empty')+'">'+(recent?'No recent sessions':showArchived?archivesError?'Could not load archived sessions.':archivesLoaded?'No archived sessions.':'Loading archived sessions…':'Your first task will start a session.')+'</p>';
    if(focused)[...box.querySelectorAll('button')].find(b=>b.dataset[focused.key]===focused.value)?.focus();
  };
  draw($('#recent'),sessions.slice(0,12),true);
  draw($('#history'),showArchived?archivedSessions.filter(s=>!s.side_parent):sessions,false);
  $('#showRecentSessions').setAttribute('aria-pressed',String(!showArchived));$('#showArchivedSessions').setAttribute('aria-pressed',String(showArchived));
  $('#sessionListError').textContent=archivesError;$('#sessionListError').hidden=!showArchived||!archivesError;
}
async function loadArchives(){
  if(archivesLoading)return;archivesLoading=true;
  try{const result=await api('sessions?archived=1');archivedSessions=Array.isArray(result)?result:result.sessions;archivesLoaded=true;archivesError='';}
  catch(error){archivesError=error.message;}
  finally{archivesLoading=false;history();}
}
$('#showRecentSessions').onclick=()=>{closeSessionMenu();showArchived=false;history();};
$('#showArchivedSessions').onclick=()=>{closeSessionMenu();showArchived=true;history();loadArchives();};
function closeSessionMenu(focus=false){
  const target=sessionMenuTarget;sessionMenuTarget=null;$('#sessionActions').hidden=true;
  if(target){const button=[...$('#'+target.container).querySelectorAll('[data-session-more]')].find(b=>b.dataset.sessionMore===target.session);button?.setAttribute('aria-expanded','false');if(focus)button?.focus();}
}
function showSessionMenu(button,container){
  if(pending||sessionActionBusy)return;
  const same=sessionMenuTarget?.session===button.dataset.sessionMore&&sessionMenuTarget.container===container;
  closeSessionMenu();if(same)return;
  const session=[...(state?.sessions||[]),...archivedSessions].find(s=>s.id===button.dataset.sessionMore);if(!session)return;
  sessionMenuTarget={session:session.id,container};const menu=$('#sessionActions');
  const archive=menu.querySelector('[data-session-action]:first-child');archive.dataset.sessionAction=session.archived?'restore':'archive';archive.textContent=session.archived?'Restore':'Archive';
  button.setAttribute('aria-expanded','true');menu.hidden=false;
  const r=button.getBoundingClientRect(),m=menu.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(r.right-m.width,innerWidth-m.width-8))+'px';menu.style.top=Math.max(8,Math.min(r.bottom+4,innerHeight-m.height-8))+'px';archive.focus();
}
for(const container of ['recent','history'])$('#'+container).onclick=e=>{
  const more=e.target.closest('[data-session-more]');if(more){showSessionMenu(more,container);return;}
  const open=e.target.closest('[data-session]');if(open)openSession(open.dataset.session);
};
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#sessionActions,[data-session-more]'))closeSessionMenu();});
window.addEventListener('resize',()=>closeSessionMenu());
document.addEventListener('scroll',e=>{if(sessionMenuTarget&&!$('#sessionActions').contains(e.target))closeSessionMenu();},true);
$('#sessionActions').onkeydown=e=>{
  if(e.key==='Escape'||e.key==='Tab'){if(e.key==='Escape')e.preventDefault();closeSessionMenu(true);return;}
  if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();
  const items=[...$('#sessionActions').querySelectorAll('button')].filter(b=>!b.hidden),i=items.indexOf(document.activeElement);
  items[e.key==='Home'?0:e.key==='End'?items.length-1:(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
};
function sessionHasWork(s){
  const family=[s,...(state?.sessions||[]).filter(row=>row.side_parent===s.id)],ids=new Set(family.map(row=>row.id));
  return family.some(row=>row.queued>0||['running','asking','waiting_limit','paused','blocked','held','queued'].includes(row.task_state))||ids.has(state?.active?.session)||[...(state?.running||[]),...(state?.sides||[])].some(t=>ids.has(t.session));
}
function requestSessionAction(session,action){
  if(pending||sessionActionBusy||!session)return;
  if(action==='rename'){nameManager.renameSession(session);return;}
  if(session.id===id&&attach.uploading){toast('Wait for attachments to finish uploading before clearing this session.');return;}
  sessionAction={session,action};
  if(action==='restore'||(action==='archive'&&!sessionHasWork(session))){performSessionAction();return;}
  const deleting=action==='delete',work=sessionHasWork(session);
  $('#sessionConfirmTitle').textContent=deleting?'Delete session?':'Archive and stop work?';$('#sessionConfirmName').textContent=session.title;
  $('#sessionConfirmText').textContent=(deleting?'Permanently delete this conversation and its side chats? This cannot be undone. Project files are not touched.':'Hide this session from Recent sessions. You can restore it later.')+(work?' Its running work will be stopped and queued or waiting tasks cancelled.':'');
  $('#sessionConfirmSubmit').textContent=deleting?'Delete session':'Archive and stop';$('#sessionConfirmError').hidden=true;$('#sessionConfirm').showModal();$('#sessionConfirmCancel').focus();
}
$('#sessionActions').onclick=e=>{
  const b=e.target.closest('[data-session-action]');if(!b||!sessionMenuTarget)return;
  const session=[...(state?.sessions||[]),...archivedSessions].find(s=>s.id===sessionMenuTarget.session);closeSessionMenu(true);requestSessionAction(session,b.dataset.sessionAction);
};
$('#restoreSession').onclick=()=>requestSessionAction(currentSession(),'restore');
$('#sessionConfirmCancel').onclick=()=>{sessionAction=null;$('#sessionConfirm').close();};
$('#sessionConfirm').addEventListener('cancel',e=>{if(sessionActionBusy)e.preventDefault();else sessionAction=null;});
$('#sessionConfirm').addEventListener('keydown',e=>{
  if(e.key!=='Tab')return;
  const controls=all('#sessionConfirm button').filter(b=>!b.disabled),first=controls[0],last=controls.at(-1);
  if(!controls.length||(e.shiftKey&&document.activeElement===first)||(!e.shiftKey&&document.activeElement===last)){e.preventDefault();(e.shiftKey?last:first)?.focus();}
});
$('#sessionConfirmForm').onsubmit=e=>{e.preventDefault();performSessionAction();};
// Move the current composer into the new session, retaining any draft already there too.
function leaveRemovedSession(old=id){
  const current=old===id,mode=modeSelect.value;if(current||!id)saveDraft();const text=store.get(draftKey(old))||'',existing=store.get(draftKey(''))||'';
  store.set(draftKey(''),[existing,text].filter((v,i,a)=>v&&a.indexOf(v)===i).join('\n\n')||null);
  for(const key of [attachKey,quoteKey]){
    let a=[],b=[];try{a=JSON.parse(store.get(key(''))||'[]');b=JSON.parse(store.get(key(old))||'[]');}catch{}
    if(!Array.isArray(a))a=[];if(!Array.isArray(b))b=[];
    const merged=[...new Map([...a,...b].map(v=>[JSON.stringify(v),v])).values()];store.set(key(''),merged.length?JSON.stringify(merged):null);store.set(key(old),null);
  }
  store.set(draftKey(old),null);teamEdits.delete(old);store.set(modeKey(old),null);if(current){setId('');if(text)setMode(mode,{keepAccess:true});submission=null;}else if(!id){$('#prompt').value=store.get(draftKey(''))||'';attach.load();loadQuotes();}
}
async function performSessionAction(){
  if(!sessionAction||sessionActionBusy||pending)return;
  const {session,action}=sessionAction;sessionActionBusy=true;
  $('#sessionConfirmSubmit').disabled=true;$('#sessionConfirmCancel').disabled=true;history();updateComposer();
  try{
    const result=await api(action==='delete'?'session/delete':'session/archive',{session:session.id,...(action==='delete'?{}:{archived:action==='archive'})});
    const wasCurrent=id===session.id;
    if(action!=='restore'){
      state.sessions=state.sessions.filter(s=>s.id!==session.id);
      if(id===session.id){leaveRemovedSession();navigate('studio');}
    }else if(selectedSession?.id===session.id)selectedSession={...selectedSession,archived:false};
    if(action==='delete'&&!wasCurrent)leaveRemovedSession(session.id);
    archivedSessions=archivedSessions.filter(s=>s.id!==session.id);archivesLoaded=false;
    sessionAction=null;$('#sessionConfirm').close();lastStats=0;
    toast('Session '+(action==='delete'?'deleted':action==='archive'?'archived':'restored')+'.'+(result.stopped?' Running or waiting work was stopped.':''));
    await refresh();if(showArchived)await loadArchives();
  }catch(error){
    if($('#sessionConfirm').open){$('#sessionConfirmError').hidden=false;$('#sessionConfirmError').textContent=error.message;}
    else toast('Could not '+action+' session. '+error.message);
  }finally{sessionActionBusy=false;$('#sessionConfirmSubmit').disabled=false;$('#sessionConfirmCancel').disabled=false;history();crumb();updateComposer();}
}
const starters=[
  {mode:'collaborate',title:'Work together',text:'',hint:'Plan when needed, build in the same project, and check each other’s work.'},
  {mode:'explore',title:'Explore options',text:'Explore two or three directions for ',hint:'Compare approaches before anything is built.'},
  {mode:'collaborate',title:'Show the result',text:'Send me a screenshot of the current result.',hint:'A quick action without a full planning cycle.'},

  {mode:'codex',title:'Ask a question',text:'',hint:'One agent answers, read-only.'}
];
$('#starters').innerHTML=starters.map((s,i)=>'<button type="button" class="starter" data-starter="'+i+'"><b>'+esc(s.title)+'</b><span>'+esc(s.hint)+'</span></button>').join('');
$('#starters').onclick=e=>{
  const b=e.target.closest('[data-starter]');if(!b)return;const s=starters[Number(b.dataset.starter)];
  setMode(s.mode);if(s.text&&!$('#prompt').value.trim())$('#prompt').value=s.text;saveDraft();
  const p=$('#prompt');p.focus();p.setSelectionRange(p.value.length,p.value.length);
};

/* ---------- Attention ---------- */
// The tab title shows running work and tasks waiting on you. Desktop notifications are opt-in (Settings).
const seenStates=new Map();
const attentionText={done:'finished',blocked:'is blocked and needs you',paused:'is paused',error:'failed',interrupted:'was interrupted',asking:'has questions for you',waiting_limit:'is waiting for a usage limit to reset'};
// A short sound (and a buzz on phones that support it) when a task ends. Browsers allow sound only after a tap or click.
let audio=null;
function unlockAudio(){try{audio=audio||new AudioContext();if(audio.state==='suspended')audio.resume();}catch{}}
document.addEventListener('pointerdown',()=>{if(store.get('relay.chime')==='1')unlockAudio();});
function chime(kind){
  if(store.get('relay.chime')!=='1')return;
  unlockAudio();
  if(audio)(kind==='done'?[660,880]:[520,390]).forEach((f,i)=>{
    const o=audio.createOscillator(),g=audio.createGain(),t=audio.currentTime+i*0.18;
    o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0.0001,t);g.gain.exponentialRampToValueAtTime(0.25,t+0.02);g.gain.exponentialRampToValueAtTime(0.0001,t+0.35);
    o.connect(g).connect(audio.destination);o.start(t);o.stop(t+0.4);
  });
  try{navigator.vibrate?.(kind==='done'?120:[100,80,100]);}catch{}
}
const notifyOn=()=>store.get('relay.notify')==='1'&&'Notification' in window&&Notification.permission==='granted';
function attention(){
  const sessions=(state?.sessions||[]).filter(s=>!s.side_parent);
  const waiting=sessions.filter(s=>sessionStatus(s)==='attention').length;
  const running=!!state?.active;
  document.title=(waiting?'('+waiting+') ':'')+(running?'● ':'')+(state?.project?.name&&state.projects?.length>1?state.project.name+' · ':'')+'Relay Studio';
  const first=!seenStates.size;
  for(const s of sessions){
    const before=seenStates.get(s.id),now=sessionStatus(s)==='running'?'running':s.task_state||'';
    seenStates.set(s.id,now);
    if(first||before===now||!['running','queued'].includes(before)||!attentionText[now])continue;
    chime(now);
    if(notifyOn()&&(document.hidden||!document.hasFocus())){
      try{
        const n=new Notification('Relay · '+s.title,{body:state.project.name+' \u00b7 '+attentionText[now]+'. '+({asking:'Open to answer the questions.',error:'Open Task details to retry.',blocked:'Open to review the requested changes.',done:'Open to review the result.'}[now]||'Open Task details for the next step.'),icon:'/icon.svg',tag:'relay-'+s.id});
        const notificationProject=state.project.id;
        n.onclick=()=>{window.focus();switchProject(notificationProject,s.id);n.close();};
      }catch{}
    }
  }
}

/* ---------- Render loop ---------- */
// The studio reflects recorded state only: the running stage, or how this session's latest task ended.
// Only this project's tasks enter the room. Other projects remain visible in the project selector.
// Agents busy with the other tasks work at their desks (busy), with ×2 when one agent runs two.
function sceneState(){
  const running=projectRunning(state).map(r=>({...r,id:r.task,project:r.name,projectId:r.project}));
  studioPick=studioSelection.get(state.project.id,running);
  const own=state.active?.session===id?state.active:null;
  let active=own;
  const pickRow=featured(running,{pick:studioPick});
  if(studioPick!=null&&pickRow?.id!==studioPick)studioPick=null;// the picked task finished
  const shared={projectId:state.project.id,completed:state.quests?.completed||0,agents:state.agents,accountQuotas:state.accountQuotas,limits:state.providerLimits||{},models:{codex:state.settings?.codexModel||'',claude:state.settings?.claudeModel||''},waiting:state.waiting||[],skew,
    running,busy:agentLoad(running),wakeRetry:ids.filter(a=>wakeTask(a)),agentContext:agentContext('codex')};
  const other=studioPick!=null&&studioPick!==own?.id?pickRow:null;
  const fallback=!own&&!other?running.find(r=>r.id===state.active?.id)||null:null;
  const chain=chains().find(c=>active&&c.ids.has(active.id))||chains().at(-1),latest=chain?.latest;
  const stages=chain?stageStatus(chain):[],messages=chain?.messages||[];
  const lastAgent=messages.findLast(m=>ids.includes(m.author)&&m.state!=='skipped')?.author||stages[latest?.start_step||0]?.agent;
  const needs=!active&&latest&&(['paused','blocked','error','interrupted','stopped','asking','waiting_limit'].includes(latest.state)||(latest.mode==='explore'&&latest.state==='done'));
  // Another task is shown: its stages come from its workflow and step (its messages aren't loaded here).
  const show=other||fallback||(!own&&!needs?featured(running):null);
  if(show){
    const stagesShown=stagesFor(show);
    setScene({...shared,agentContext:show.session===id?shared.agentContext:null,featured:show.id,active:{...show,phase:show.phase||stagesShown[show.step]?.stage},stages:stagesShown,latest:null,lastAgent:show.agent,activity:{},attention:null});
    return;
  }
  const activity=Object.fromEntries(ids.map(agent=>{
    const m=messages.findLast(m=>m.author===agent&&m.state!=='skipped');
    const file=messages.findLast(m=>m.author===agent&&m.files?.length)?.files.at(-1);
    return [agent,{stage:active?.agent===agent?(stages[active.step]?.stage||active.phase):m?.stage,file}];
  }));
  setScene({...shared,featured:active?.id??null,active,latest,lastAgent,stages,activity,
    attention:needs?{agent:lastAgent,label:latest.state==='done'?'Choose a direction':latest.state==='paused'?'Paused · needs you':latest.state==='asking'?'Needs your answers':latest.state==='waiting_limit'?'Waiting for a usage limit':'Needs your attention'}:null});
}
function render(){
  syncComposerModels();
  if(!state)return;
  projectMenu();sceneState();roster();updateComposer();renderQueue();history();thread();permissionCards();taskCard();activityLog();questionCard();deliverables();decisions();notebook();profilePanel();galleryPanel();if(sideTab==='gallery')galleryReview.load(false);if(sideTab==='decisions')workspaceTools.load(false);applyStudio();crumb();attention();updateBar();appUpdateSettings.sync(state.appUpdate);
  board.update(state,id,openRequest(),skew);
  checkPaths();
  const n=Object.values(state.agents).filter(Boolean).length;
  $('#online').innerHTML='<b class="signal'+(n<ids.length?' partial':'')+'"></b>'+n+' of '+ids.length+' agents';
  $('#online').title=ids.map(a=>agentName(a)+': '+(state.agents[a]?'available':'offline')).join('\n');
}
setInterval(()=>{for(const el of all('[data-since]'))if(el.dataset.since)el.textContent=clock(Date.now()+skew-Number(el.dataset.since));tickAgo();},1000);
function totals(rows){
  const t={runs:0,metered:0,partial:0,priced:0,input:0,read:0,write:0,output:0,reported:0,estimated:0};
  for(const r of rows)for(const k of Object.keys(t))t[k]+=r[k]||0;return t;
}
function showStats(){
  const today=latestRows.filter(r=>r.day===dateKey(new Date()));
  const tt=totals(today);
  $('#today').textContent=tt.runs&&!tt.metered?'—':compact(tokenSum(tt))+' tokens';
  $('#usageChip').title='Today: '+ids.map(a=>{const v=totals(today.filter(r=>r.agent===a));return agentName(a)+' '+fmt(tokenSum(v));}).join(' · ')+'\nOpen usage & costs';
  {
    const lim=state?.settings?.limits,sp=state?.spend?.today,chip=$('#usageChip');
    let ratio=0;
    if(sp&&lim&&(lim.dayCost||lim.dayTokens)){
      const parts=[];
      if(lim.dayCost)parts.push(usd(sp.cost)+' of the '+usd(lim.dayCost)+' daily limit');
      if(lim.dayTokens)parts.push(compact(sp.tokens)+' of '+compact(lim.dayTokens)+' daily tokens');
      chip.title+='\nAll projects today: '+parts.join(' · ');
      ratio=Math.max(lim.dayCost?sp.cost/lim.dayCost:0,lim.dayTokens?sp.tokens/lim.dayTokens:0);
    }
    chip.classList.toggle('near',ratio>=0.8&&ratio<1);chip.classList.toggle('over',ratio>=1);
  }
  if(page!=='analytics')return;
  const t=totals(latestRows),cost=t.reported+t.estimated;
  const tile=(name,val,sub)=>'<div class="panel"><span class="muted">'+name+'</span><div class="bigmetric">'+val+'</div><p>'+sub+'</p></div>';
  const dates=Array.from({length:days},(_,i)=>{const d=new Date();d.setDate(d.getDate()-days+i+1);return dateKey(d);});
  const value=r=>chart==='tokens'?tokenSum(r):(r.reported||0)+(r.estimated||0);
  const series=dates.map(d=>ids.map(id=>value(totals(latestRows.filter(r=>r.day===d&&r.agent===id)))));
  const max=Math.max(...series.map(a=>a.reduce((s,v)=>s+v,0)),0.000001);
  const bars=series.map((vals,i)=>'<div class="bar" title="'+dates[i]+' · '+vals.map((n,j)=>people[ids[j]].name+' '+(chart==='tokens'?fmt(n):usd(n))).join(' · ')+'">'+vals.map((n,j)=>'<i style="--agent:'+people[ids[j]].color+';height:'+(118*n/max)+'px"></i>').join('')+'</div>').join('');
  $('#insights').innerHTML='<div class="tiles">'+tile('Known tokens',t.runs&&!t.metered?'—':fmt(tokenSum(t)),t.metered+' of '+t.runs+' runs metered · '+t.partial+' partial')+tile('Known cost',t.priced?usd(cost):'—',t.priced+' of '+t.runs+' runs priced')+tile('Agent runs',fmt(t.runs),'In the selected period')+'</div>'+
   '<div class="panel chartpanel"><div class="sectionhead"><h2>Daily usage</h2><div class="legend">'+ids.map(k=>'<span>'+dot(k)+people[k].name+'</span>').join('')+'</div><select id="chartmode" aria-label="Chart metric"><option value="tokens">Tokens</option><option value="cost">Known cost</option></select></div><div class="plot" aria-label="Daily totals">'+bars+'</div><div class="axis"><span>'+dates[0]+'</span><span>'+dates.at(-1)+'</span></div></div>'+
   '<div class="panel tablepanel"><h2>Agent breakdown</h2><div class="tablewrap"><table><thead><tr><th>Agent</th><th>Runs</th><th>Input</th><th>Cache reads</th><th>Cache writes</th><th>Output</th><th>Reported USD</th><th>Estimated USD</th></tr></thead><tbody>'+
   ids.map(k=>{const rows=latestRows.filter(r=>r.agent===k),v=totals(rows);return '<tr><td>'+dot(k)+' '+people[k].name+'</td><td>'+v.runs+'</td>'+rateKeys.map(key=>'<td>'+(v.metered?fmt(v[key]):'—')+'</td>').join('')+'<td>'+(rows.some(r=>r.reported!=null)?usd(v.reported):'—')+'</td><td>'+(rows.some(r=>r.estimated!=null)?usd(v.estimated):'—')+'</td></tr>';}).join('')+
   '</tbody></table></div><p class="muted">Input excludes cached tokens. Known cost combines reported usage value and estimates for runs with configured rates. Subscription charges and local electricity are outside these totals.</p></div>'+diagnosticsHTML(usageDiagnostics);
  const exportUsage=$('#exportUsageDiagnostics');
  if(exportUsage)exportUsage.onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(usageDiagnostics,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='relay-usage-diagnostics.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  $('#chartmode').value=chart;$('#chartmode').onchange=e=>{chart=e.target.value;showStats();};
}
$('#days').onchange=e=>{days=Number(e.target.value);lastStats=0;refresh();};
async function loadSession(wanted){
  if(!legacy){
    const since=wanted===syncedId?syncedSince:0;
    try{return await api('session?id='+encodeURIComponent(wanted)+'&paged=1'+(since?'&since='+since+'&from='+(records[0]?.id||0):''));}
    catch(e){if(e.status!==404||!/Page not found/.test(e.message))throw e;legacy=true;}
  }
  return {messages:await api('messages?id='+encodeURIComponent(wanted)),tasks:[]};
}
// A call made while a refresh is in flight waits for the follow-up refresh, which starts after the call,
// so `await refresh()` after a save always sees the saved state. Resolves true once the state loaded,
// false when it couldn't be (callers that must show fresh state check this).
let refreshWaiters=[];
// A finished result counts as seen once its session is open in a focused window: its card then leaves the
// Quest Board's Done column. One that finishes while you are away stays there until you come back.
let seenSent='';
function markSeen(){
  if(!id||page!=='studio'||document.hidden||!document.hasFocus())return;
  const done=tasks.findLast(t=>!t.side&&t.state==='done');
  if(!done||done.id<=(currentSession()?.seen??Infinity))return;
  if(state.quests)state.quests.cards=state.quests.cards.filter(c=>c.id!==done.id||c.state!=='done');
  const key=id+':'+done.id;if(seenSent===key)return;
  seenSent=key;api('session/seen',{session:id,task:done.id}).catch(()=>{if(seenSent===key)seenSent='';});
}
async function refresh(){
  if(syncing){again=true;return new Promise(done=>refreshWaiters.push(done));}syncing=true;
  try{
    const version=sessionVersion,first=!state,wasActive=!!state?.active;
    const focus=first?(new URL(location.href).searchParams.get('session')||sessionStorage.getItem(sessionKey())||(!projectId&&sessionStorage.getItem('relay.session'))):id;
    const next=await api(focus?'state?session='+encodeURIComponent(focus):'state');
    // A new Relay instance (after a restart) serves a new interface: reload to use it.
    // While a message is being sent, the new boot is left unhandled, so the first poll after the send
    // settles (success or failure) reloads. Drafts, quote cards and inline replies are already in storage.
    if(boot&&next.boot&&next.boot!==boot){if(!pending){saveDraft();location.reload();return false;}}
    else if(next.boot)boot=next.boot;
    if(next.now)skew=next.now-Date.now();
    state=next;
    if(first){
      const defaultView=!projectId;
      projectId=state.project.id;
      const linked=new URL(location.href).searchParams.get('session');
      revealAfter=Number(sessionStorage.getItem('relay.reveal'))||null;sessionStorage.removeItem('relay.reveal');
      id=linked||sessionStorage.getItem(sessionKey())||(defaultView?sessionStorage.getItem('relay.session'):'')||'';
      if(linked)sessionStorage.setItem(sessionKey(),linked);
      // Carry over a draft saved by the previous version of Relay.
      const old=sessionStorage.getItem('relay.draft.'+projectId);
      if(old&&!store.get(draftKey()))store.set(draftKey(),old);
      sessionStorage.removeItem('relay.draft.'+projectId);
      $('#prompt').value=store.get(draftKey())||'';
      restoreMode();
      attach.load();loadQuotes();
      const url=new URL(location.href);url.searchParams.set('project',projectId);url.searchParams.delete('session');window.history.replaceState(null,'',url.href);
    }
    const wanted=id;
    if(wanted){
      let data;
      try{data=await loadSession(wanted);}catch(error){
        if(error.status!==404)throw error;
        if(version===sessionVersion&&wanted===id&&!pending){leaveRemovedSession();toast('This session is no longer available. Your draft is in a new session.');}
      }
      if(data&&wanted===id&&version===sessionVersion){
        agentThreads=data.agentThreads||data.session?.agentThreads||null;contextOwner=wanted;
        const lateArchive=data.archived&&!selectedSession&&!archivesLoaded;
        if(lateArchive)await loadArchives();
        if(wanted!==id)return true;
        selectedSession={...(state.sessions.find(s=>s.id===wanted)||archivedSessions.find(s=>s.id===wanted)||selectedSession||{id:wanted}),...(data.session||{}),...(Object.hasOwn(data,'archived')?{archived:data.archived}:{}),...(Object.hasOwn(data,'claude')?{claude:data.claude}:{})};
        if(lateArchive)restoreMode();
        if(data.partial&&syncedId===wanted){
          // Merge changed messages into the transcript by id.
          const byId=new Map(records.map(m=>[m.id,m]));
          for(const m of data.messages)if(byId.has(m.id)||!historyBefore||m.id>=historyBefore)byId.set(m.id,m);
          records=[...byId.values()].sort((a,b)=>a.id-b.id);
        }else records=data.messages;
        if(!data.partial){controlRecords=data.controls||[];historyBefore=data.history?.before;historyMore=!!data.history?.hasOlder;historyOwner=wanted;}
        else controlRecords=mergeMessages(controlRecords,data.controls||[]);
        if(Object.hasOwn(data,'team'))sessionTeam=data.team;
        sessionTodos=data.todos||[];continuityRows=data.continuity||[];
        tasks=data.tasks;snaps=data.snapshots||[];questionReqs=data.questions||[];childRecords=data.children||[];pairRecords=data.pairWork||[];permissionRecords=data.permissions||[];
        syncedId=data.now?wanted:'';syncedSince=data.now?Math.max(1,data.now-3000):0;
      }
    }
    const anchor=followNext?null:readingAnchor();
    markSeen();
    render();
    if(first)desktopProjects.check();
    if(anchor)restoreAnchor(anchor);
    if(page==='sessions'&&showArchived)loadArchives();
    if(first&&!id&&store.get(teamDraftKey())===null)openTeamSetup();
    if(revealAfter){const target=revealAfter;revealAfter=null;requestAnimationFrame(()=>reveal(target));}
    // Usage reloads every 10 seconds while a task runs, when one finishes, and every 30 seconds otherwise.
    if(!lastStats||(wasActive&&!state.active)||Date.now()-lastStats>(state.active?10000:30000)){
      const period=days;const rows=await api('analytics?days='+period);
      if(page==='analytics')usageDiagnostics=await api('usage-diagnostics?days='+period);
      if(period===days){latestRows=rows;showStats();lastStats=Date.now();}
    }
    if($('#alert').dataset.offline){alertMsg();delete $('#alert').dataset.offline;}
    return true;
  }catch(e){
    if(!state&&projectId&&e.status===404){alertMsg('Project not found. Choose a valid project URL.');return false;}
    if(restarting&&Date.now()-restarting<30000){$('#online').textContent='Restarting…';return false;}
    $('#online').textContent=e.status===401?'Pairing needed':'Reconnecting…';alertMsg(e.status===401?e.message:onPhone?'Reconnecting to your PC… Your unsent text is saved in this browser. Keep the PC awake and on the same Wi-Fi.': 'Could not reach Relay. '+e.message);$('#alert').dataset.offline='1';
    return false;
  }
  finally{
    syncing=false;
    if(again){again=false;const waiting=refreshWaiters.splice(0);queueMicrotask(()=>refresh().then(ok=>waiting.forEach(done=>done(ok))));}
  }
}
// Send one message from the composer or an inline reply, to the same place the composer would:
// the open task as a follow-up, or a new task. Quotes go first, as Markdown block quotes with their source.
// The same message retried after a network error keeps its submission key, so it is accepted once.
const newKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
async function deliver({text,attachments,quoted,ask=null,alongside,immediate=false}){
  const target=ask?null:messageTarget(text),mention=mentionOf(text),body=mention?stripMention(text):text;
  if(mention&&!body&&!attachments.length)throw new Error(target?'Write your message after the agent name.':'Write your message after @'+mention+'.');
  const sendText=quoteText(quoted,agentName)+body;
  const payload=ask?{id,text:sendText,mode:ask,access:'read',side:true,attachments}:target?{id,task:target.latest.id,text:sendText,attachments}:{id,text:sendText,mode:mention||modeSelect.value,access:accessSelect.value,attachments};
  if(!target&&!ask)payload.alongside=alongside;
  if(immediate&&(!target||target.latest.id!==state.active?.id))throw Error('The running task changed. Check the session before sending.');
  if(target)payload.immediate=immediate;
  if(!id&&!ask&&!target)payload.team=newSessionTeam();
  const signature=JSON.stringify([projectId,id,text,attachments,quoted,ask,payload.immediate]);
  const attemptKey='relay.submission.'+projectId+'.'+(id||'new');
  if(submission?.signature!==signature){try{submission=JSON.parse(store.get(attemptKey)||'null');}catch{}}
  if(submission?.signature!==signature)submission={signature,key:newKey(),endpoint:target?'direction':'run',payload};
  store.set(attemptKey,JSON.stringify(submission));
  const attempt=submission;
  let data;
  try{data=await api(attempt.endpoint,{...attempt.payload,requestKey:attempt.key});}
  catch(error){
    // An acknowledged rejection can be edited/retried against the current task.
    // An uncertain network outcome must retain both the target and submission ID.
    if([400,404,409,413,415].includes(error.status)){submission=null;store.set(attemptKey,null);}
    throw error;
  }
  if(attempt.payload.team)store.set(teamDraftKey(),null);
  store.set(attemptKey,null);
  submission=null;
  if(data.steering)toast('Interrupting the current turn. Changes already made are kept.');
  else if(attempt.payload.immediate)toast('Correction sent. No active turn could be interrupted.');
  return {direction:attempt.endpoint==='direction'||!!ask,session:data.session};
}
$('#composer').onsubmit=async e=>{
  e.preventDefault();if(pending||sessionActionBusy||!state)return;const input=$('#prompt'),draft=input.value,text=draft.trim();
  const ask=e.submitter?.dataset.ask||null,immediate=e.submitter?.id==='intervene';
  if(attach.uploading){alertMsg('Wait for the attachments to finish uploading.');return;}
  const attachments=attach.ready(),quoted=quotes.slice();
  if(!text&&!attachments.length){input.focus();if(immediate)alertMsg('Type your correction, then choose Intervene.');else if(quoted.length)alertMsg('Write your reply to the quoted text.');return;}
  const peers=ask||messageTarget(text)?[]:projectPeers();
  const choice=e.submitter?.dataset.overlap;
  if(peers.length&&accessSelect.value!=='read'&&(!choice||overlapChoice!==peerKey(peers))){
    overlapChoice=peerKey(peers);updateComposer();$('#cancelOverlap').focus();return;
  }
  const alongside=choice==='run'?peers.map(j=>j.task):null;
  const version=sessionVersion,from=draftKey(),attachedFrom=attachKey(),quotedFrom=quoteKey(),modeFrom=modeKey();
  pending=true;alertMsg();updateComposer();
  try{
    const sent=await deliver({text,attachments,quoted,ask,alongside,immediate});
    if(ask)toast(agentName(ask)+' is answering it now, read-only.');
    store.set(from,null);store.set(quotedFrom,null);if(!ask)store.set(modeFrom,null);
    if(version===sessionVersion){
      // Clear only what was sent. Text typed or quoted while the request was pending stays in the composer.
      const typedSince=input.value!==draft;
      attach.clear(attachedFrom);
      if(!sent.direction&&id!==sent.session){sessionVersion++;id=sent.session;sessionStorage.setItem(sessionKey(),id);records=[];tasks=[];syncedId='';clearTranscript();}
      setQuotes(quotes.filter(q=>!quoted.includes(q)));
      if(typedSince)saveDraft();else input.value='';
      if(!sent.direction)$('#newTask').checked=false;
    }else store.set(attachedFrom,null);
    followNext=true;await refresh();
  }catch(err){alertMsg(err.message);if(err.status===409)await refresh();}finally{pending=false;updateComposer();}
};
$('#prompt').onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();$('#composer').requestSubmit();}};

/* ---------- Files: attachments, viewer and restart ---------- */
$('#attach').onclick=()=>$('#attachInput').click();
$('#attachInput').onchange=e=>{attach.add([...e.target.files]);e.target.value='';};
$('#prompt').addEventListener('paste',e=>{
  const files=[...(e.clipboardData?.files||[])];
  if(files.length){e.preventDefault();attach.add(files);}
});
{
  // Drop files anywhere in the workspace to attach them.
  const zone=$('#studio .center');let depth=0;
  const hasFiles=e=>[...(e.dataTransfer?.types||[])].includes('Files');
  zone.addEventListener('dragenter',e=>{if(!hasFiles(e))return;e.preventDefault();depth++;document.body.classList.add('dropping');});
  zone.addEventListener('dragover',e=>{if(hasFiles(e)){e.preventDefault();e.dataTransfer.dropEffect='copy';}});
  zone.addEventListener('dragleave',()=>{if(--depth<=0){depth=0;document.body.classList.remove('dropping');}});
  zone.addEventListener('drop',e=>{if(!hasFiles(e))return;e.preventDefault();depth=0;document.body.classList.remove('dropping');attach.add([...e.dataTransfer.files]);$('#prompt').focus();});
}
// File paths, images and attachments anywhere in the app open in the viewer.
document.addEventListener('click',e=>{
  const showChanges=e.target.closest('[data-changes]');
  if(showChanges){const task=Number(showChanges.dataset.changes);changes.open(task,summary(chains().find(c=>c.ids.has(task))?.text||'',60));return;}
  const undo=e.target.closest('[data-undo-task],[data-redo-task]');
  if(undo){
    const redo=undo.hasAttribute('data-redo-task'),task=Number(undo.dataset.undoTask||undo.dataset.redoTask);
    const chain=chains().find(c=>c.ids.has(task)),count=chain?snapFor(chain).filter(s=>s.state==='ready').reduce((n,s)=>n+s.count,0):0;
    undo.disabled=true;
    changes.restore(task,redo,count).finally(()=>{undo.disabled=false;refresh();});
    return;
  }
  const remote=e.target.closest('.remote-image');
  if(remote){
    loadedImages.add(remote.dataset.remote);
    const img=document.createElement('img');
    Object.assign(img,{className:'reply-image',src:remote.dataset.remote,alt:remote.dataset.alt||'',referrerPolicy:'no-referrer'});
    remote.replaceWith(img);return;
  }
  const img=e.target.closest('img.reply-image');
  if(img){e.preventDefault();if(img.dataset.file)viewer.openFile(img.dataset.file);else viewer.openImage(img.src,img.alt);return;}
  const file=e.target.closest('[data-file],code.path.exists');
  if(file&&!e.target.closest('.aremove')){e.preventDefault();viewer.openFile(file.dataset.file||file.dataset.path);return;}
  if(e.target.closest('[data-open-settings]'))settings();
});
document.addEventListener('keydown',e=>{
  if(e.key!=='Enter'&&e.key!==' ')return;
  const el=e.target.closest?.('code.path.exists,.attach[data-file]');
  if(el){e.preventDefault();viewer.openFile(el.dataset.file||el.dataset.path);}
});
// "What's new": shown once per release until dismissed. Says plainly what is built and what is not.
// Kept short: on a phone the note sits above the conversation (it scrolls past 30% of the screen).
const news={key:'2026-12-04-shared-folder',items:[
  ['Build together','both agents work in your folder on separate files; Relay runs checks after they finish'],
  ['Notebook','inspect connections and access, pin reference versions and attach their saved bytes'],
  ['Gallery','keep briefs, reference roles, review decisions and preferred artwork'],
  ['Side chats','keep separate conversations and drafts, or select a passage and choose Ask in side chat. Live side-question activity appears in Details']],
  pending:document.documentElement.dataset.profile==='desktop'?'Desktop preview: agent setup and clean-machine installation checks remain in progress.':'PhoneBox import and physical-phone checks remain pending. Dots live transmission stays disabled until its account, transport and exact scope are verified and approved.'};
function newsBar(){
  const bar=$('#newsbar');
  if(onPhone||store.get('relay.news')===news.key){bar.hidden=true;return;}
  $('#newsText').innerHTML='<b>New in Relay</b><ul>'+news.items.map(([k,v])=>'<li><b>'+esc(k)+'</b> '+esc(v)+'</li>').join('')+'</ul><p class="muted small">'+esc(news.pending)+' <button type="button" class="linkbtn" data-roadmap>Open the roadmap</button></p>';
  bar.hidden=false;
}
$('#newsClose').onclick=()=>{store.set('relay.news',news.key);newsBar();};
$('#newsbar').addEventListener('click',e=>{if(e.target.closest('[data-roadmap]'))openRoadmap();});
newsBar();
// Relay's own files changed on disk (an agent edited Relay): offer a restart once no task is running.
// Names the task that holds the restart back.
// Every running task holds it back (tasks in several projects can run at once); each is named.
function restartBlocker(){
  const list=state?.blockers||[];
  const one=b=>'“'+(b.title||'task').replace(/\s+/g,' ').trim().slice(0,60)+'”'+(b.project!==projectId?' in '+b.name:'')+' ('+agentName(b.agent)+(b.phase?' · '+b.phase:'')+')';
  if(!list.length)return 'the running task';
  return (list.length===1?'the running task ':'the '+list.length+' running tasks ')+list.map(one).join(', ');
}
function updateBar(){
  const update=state?.update,bar=$('#updatebar');
  const key=update?JSON.stringify(update.files):'';
  if(!update||sessionStorage.getItem('relay.updateLater')===key){bar.hidden=true;return;}
  bar.hidden=false;
  const n=(state.blockers||[]).length,busy=n>0||!!state.active,blocker=restartBlocker();
  $('#updateText').textContent=restarting?'Restarting Relay…':'Relay was updated ('+update.count+' file'+(update.count>1?'s':'')+' changed). '+(busy?'Restart is available when '+blocker+(n>1?' finish or are stopped':' finishes or is stopped')+'; restarting now would cut '+(n>1?'those agents':'that agent')+' off.'+(state.hold?' New starts are paused, so nothing new starts meanwhile.':''):'Restart to load the changes.'+(state.hold?' New starts are paused until then.':''));
  // Pause new starts: running tasks finish, queued ones wait, so Relay gets to a moment with nothing running.
  const hold=$('#holdBtn');hold.hidden=restarting||!(busy||state.hold);
  hold.textContent=state.hold?'Resume new starts':'Pause new starts';
  hold.title=state.hold?'Let queued tasks start again.':'Let running tasks finish but start nothing new, so Relay can restart. Restarting (or Resume new starts) ends the pause.';
  $('#updateText').title=update.files.join('\n');
  $('#restartBtn').disabled=busy||restarting;
  $('#restartBtn').title=busy?'Waiting for '+blocker+'.':'Restart the Relay server and reload this page. Queued messages are kept.';
}
$('#holdBtn').onclick=async()=>{
  const b=$('#holdBtn');b.disabled=true;
  try{await api('hold',{hold:!state?.hold});await refresh();}catch(e){alertMsg(e.message);}finally{b.disabled=false;}
};
$('#updateLater').onclick=()=>{if(state?.update)sessionStorage.setItem('relay.updateLater',JSON.stringify(state.update.files));updateBar();};
$('#restartBtn').onclick=async()=>{
  saveDraft();
  try{await api('restart',{});restarting=Date.now();updateBar();}
  catch(e){alertMsg(e.message);}
};
const limitFields=['TaskCost','DayCost','TaskTokens','DayTokens'],alertKinds=['Done','Error','Blocked','Limit'];
function alertForm(){
  return {topic:$('#alertTopic').value.trim(),server:$('#alertServer').value.trim()||'https://ntfy.sh',details:$('#alertDetails').checked,
    on:Object.fromEntries(alertKinds.map(k=>[k.toLowerCase(),$('#alert'+k).checked]))};
}
$('#alertGenerate').onclick=()=>{$('#alertTopic').value='relay-'+Array.from(crypto.getRandomValues(new Uint8Array(9)),b=>b.toString(16).padStart(2,'0')).join('');};
$('#alertTest').onclick=async()=>{
  const out=$('#alertResult');out.textContent='Sending…';$('#alertTest').disabled=true;
  try{await api('alert-test',{alerts:alertForm()});out.textContent='Sent. Check your phone.';}
  catch(e){out.textContent=e.message;}finally{$('#alertTest').disabled=false;}
};
const desktopSetup=createDesktopSetup({api,project:()=>projectId,rediscover:loadAgentSetup});
const phoneSettings=createPhoneSettings({api});
const phoneboxSettings=createPhoneboxSettings({api});
const appUpdateSettings=createAppUpdateSettings({api,openSettings:()=>{if(!$('#settings').open)settings();}});
let agentSetupGeneration=0;
function renderAgentGuide(el,guide){
  let details=el.querySelector('.agent-guide');
  if(!details){details=document.createElement('details');details.className='agent-guide';el.append(details);}
  details.replaceChildren();
  const summary=document.createElement('summary');summary.textContent='Install or sign in';details.append(summary);
  const note=document.createElement('p');note.className='muted small';
  note.textContent=guide?.shell?'Open PowerShell and run the command you need. Copying does not run it. Installation downloads the provider’s software; sign-in may open your browser. Close the terminal or press Ctrl+C to cancel.':'Follow the provider’s setup guide for your operating system.';
  details.append(note);
  for(const [key,label] of [['install','Install'],['signin','Sign in with the selected program']]){
    const command=guide?.[key];if(!command)continue;
    const title=document.createElement('p');title.className='small';title.textContent=label;details.append(title);
    const text=document.createElement('textarea');text.className='agent-command';text.readOnly=true;text.rows=3;text.value=command;text.setAttribute('aria-label',label+' command');text.spellcheck=false;details.append(text);
    const button=document.createElement('button');button.type='button';button.className='button';button.textContent='Copy '+(key==='install'?'install':'sign-in')+' command';
    button.onclick=async()=>{try{await navigator.clipboard.writeText(command);button.textContent='Copied';}catch{button.textContent='Select and copy the command above';text.focus();text.select();}};details.append(button);
  }
  const next=document.createElement('p');next.className='small muted';next.textContent='After installing, reopen Settings to discover the program. A saved path still takes priority: clear it or save the new path if needed. After signing in, click Check sign-in. Restart Relay if a PATH change is not detected.';details.append(next);
  if(guide?.source){const link=document.createElement('a');link.href=guide.source;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Official setup guide';details.append(link);}
  desktopSetup.guide(el);
}
$('#agentToolsCheck').onclick=async()=>{
  const button=$('#agentToolsCheck'),out=$('#agentToolsResult');button.disabled=true;out.textContent='Checking local tools…';
  try{
    const result=await api('agents/tools',{});out.replaceChildren();
    if(!result.supported){out.textContent='These checks are for native Windows. Use the official setup guides for your operating system.';return;}
    for(const tool of result.tools){const item=document.createElement('p');item.className='agent-tool';item.textContent=tool.label+': '+({available:'Available',missing:'Not found',timeout:'Timed out',error:'Check failed',unknown:'Unrecognized version'}[tool.status]||'Unknown')+(tool.version?' · '+tool.version:'')+'. '+tool.help+(tool.path?' Using: '+tool.path:'');out.append(item);}
  }catch(e){out.textContent=e.message;}finally{button.disabled=false;}
};
async function loadAgentSetup(){
  desktopSetup.refresh();
  const generation=++agentSetupGeneration;
  $('#agentSetupRows').textContent='Finding programs…';$('#agentSetupError').textContent='';
  try{
    const result=await api('agents/setup');if(generation!==agentSetupGeneration)return;
    $('#agentSetupRows').innerHTML=result.agents.map(row=>'<div class="agent-setup-row" data-agent="'+row.agent+'"><label class="field">'+people[row.agent].name+' program path<input class="agent-program" maxlength="4096" autocomplete="off" placeholder="Automatic discovery" value="'+esc(row.savedPath)+'"></label><p class="muted small agent-resolved"></p><div class="actions"><button type="button" class="button agent-save">Save path</button><button type="button" class="button agent-check">Check sign-in</button></div><p class="small agent-status" role="status"></p></div>').join('');
    for(const row of result.agents){
      const el=$('#agentSetupRows [data-agent="'+row.agent+'"]'),input=el.querySelector('input'),out=el.querySelector('.agent-status');
      const location=el.querySelector('.agent-resolved');location.textContent=row.path?'Using: '+row.path:row.savedPath?'Saved program unavailable. Choose another path or clear it.':'No supported CLI found.';
      renderAgentGuide(el,row.guide);
      const busy=value=>{for(const b of el.querySelectorAll('button'))b.disabled=value;input.disabled=value;};
      input.addEventListener('input',()=>{el.querySelector('.agent-guide').hidden=input.value.trim()!==row.savedPath;});
      el.querySelector('.agent-save').onclick=async()=>{
        busy(true);out.textContent='Saving…';
        try{const saved=await api('agents/setup',{agent:row.agent,path:input.value});const next=saved.agents.find(a=>a.agent===row.agent);row.savedPath=next.savedPath;input.value=next.savedPath;location.textContent=next.path?'Using: '+next.path:'No supported CLI found.';renderAgentGuide(el,next.guide);el.querySelector('.agent-guide').hidden=false;out.textContent='Path saved. Check sign-in to verify this installation.';}
        catch(e){out.textContent=e.message;}finally{busy(false);}
      };
      el.querySelector('.agent-check').onclick=async()=>{
        if(input.value.trim()!==row.savedPath){out.textContent='Save this path before checking it.';return;}
        busy(true);out.textContent='Checking version and sign-in…';
        try{const status=await api('agents/check',{agent:row.agent});out.textContent=({ready:'Signed in',signin:'Sign-in needed',missing:'Program missing',offline:'Network unavailable',timeout:'Check timed out',unknown:'Status unknown',error:'Check failed'}[status.status]||'Status unknown')+(status.version?' · '+status.version:'')+'. '+status.fix;}
        catch(e){out.textContent=e.message;}finally{busy(false);}
      };
    }
  }catch(e){if(generation===agentSetupGeneration){$('#agentSetupRows').textContent='';$('#agentSetupError').textContent=e.message;}}
}
function settings(){
  if(!state)return;
  $('#preferror').textContent='';
  $('#codexModel').value=state.settings.codexModel??'';$('#codexModel').options=state.settings.codexOptions||{};
  $('#codexThreadResume').checked=state.settings.codexThreadResume===true;
  $('#compactContextTrial').checked=state.settings.compactContextTrial===true;
  $('#claudeThreadResume').checked=state.settings.claudeThreadResume===true;
  $('#claudeModel').value=state.settings.claudeModel??'';$('#claudeModel').options=state.settings.claudeOptions||{};
  $('#askQuestions').checked=state.settings.askQuestions===true;
  $('#discussionRounds').value=String(state.settings.discussionRounds??2);
  $('#collaborationRepairs').value=String(state.settings.collaborationRepairs??2);
  $('#concurrency').value=String(state.settings.concurrency??2);
  $('#autoResume').checked=state.settings.autoResume===true;
  $('#idleMinutes').value=state.settings.idleMinutes??20;$('#commandMinutes').value=state.settings.commandMinutes??60;
  $('#notify').checked=notifyOn();$('#notify').disabled=!('Notification' in window)||Notification.permission==='denied';
  {
    const lim=state.settings.limits||{},al=state.settings.alerts||{},on=al.on||{};
    for(const k of limitFields)$('#lim'+k).value=lim[k[0].toLowerCase()+k.slice(1)]??'';
    $('#limAction').value=lim.action||'warn';
    $('#alertTopic').value=al.topic||'';$('#alertServer').value=al.server&&al.server!=='https://ntfy.sh'?al.server:'';
    for(const k of alertKinds)$('#alert'+k).checked=on[k.toLowerCase()]!==false;
    $('#alertDetails').checked=al.details===true;$('#alertResult').textContent='';
    $('#chime').checked=store.get('relay.chime')==='1';
  }
  $('#notify').parentElement.title=$('#notify').disabled?'Notifications are blocked or unsupported in this browser.':'';
  $('#rates').innerHTML=['codex','claude'].map(k=>'<h3>'+people[k].name+'</h3><div class="rategrid">'+rateKeys.map((key,i)=>'<label>'+['Input','Cache read','Cache write','Output'][i]+'<input type="number" min="0" max="100000" step="any" id="rate-'+k+'-'+key+'" placeholder="Unset" value="'+esc(state.settings.rates[k]?.[key]??'')+'"></label>').join('')+'</div>').join('');
  $('#settings').showModal();
  if(!onPhone){loadAgentSetup();phoneSettings.refresh(true);phoneboxSettings.refresh();appUpdateSettings.refresh();}
}
for(const b of all('.settingsBtn'))b.onclick=settings;
$('#close').onclick=()=>$('#settings').close();
// Local manual Dots pilot. Copy the frozen preview, never re-fetch or use the full state object.
let dotsSample='',dotsRequest=0;
async function refreshDotsPreview(){
  const request=++dotsRequest;
  dotsSample='';$('#dotsText').value='';$('#dotsReviewed').checked=false;
  $('#dotsReviewed').disabled=true;$('#dotsCopy').disabled=true;$('#dotsRefresh').disabled=true;
  $('#dotsStatus').textContent='Preparing a local sample…';
  try{
    const result=await api('dots-preview');
    if(request!==dotsRequest||!$('#dotsPreview').open)return;
    if(typeof result.text!=='string')throw Error('Invalid preview');
    dotsSample=result.text;$('#dotsText').value=dotsSample;$('#dotsReviewed').disabled=false;
    $('#dotsStatus').textContent='Ready to review. Nothing has been copied or sent.';
  }catch{
    if(request===dotsRequest)$('#dotsStatus').textContent='Could not prepare the sample. Try Refresh sample. Nothing was copied or sent.';
  }finally{if(request===dotsRequest)$('#dotsRefresh').disabled=false;}
}
$('#dotsOpen').onclick=()=>{
  $('#dotsProject').textContent=state?.project?.name||'the selected project';
  $('#dotsPreview').showModal();refreshDotsPreview();
};
$('#dotsClose').onclick=()=>$('#dotsPreview').close();
$('#dotsPreview').addEventListener('close',()=>{
  if($('#dotsPreview').open)return; // A delayed close event must not clear a newly opened sample.
  ++dotsRequest;dotsSample='';$('#dotsText').value='';$('#dotsReviewed').checked=false;
  $('#dotsReviewed').disabled=true;$('#dotsCopy').disabled=true;
});
$('#dotsRefresh').onclick=refreshDotsPreview;
$('#dotsReviewed').onchange=()=>{$('#dotsCopy').disabled=!dotsSample||!$('#dotsReviewed').checked;};
$('#dotsCopy').onclick=async()=>{
  if(!dotsSample||!$('#dotsReviewed').checked)return;
  const request=dotsRequest,sample=dotsSample;
  $('#dotsCopy').disabled=true;
  try{
    await navigator.clipboard.writeText(sample);
    if(request===dotsRequest)$('#dotsStatus').textContent='Copied exactly as shown. Nothing was sent to Dots. Paste and send only if you choose to share.';
  }catch{
    if(request===dotsRequest){
      $('#dotsText').focus();$('#dotsText').select();
      $('#dotsStatus').textContent='Clipboard unavailable. The exact sample is selected; use your browser’s Copy command. Nothing was sent.';
    }
  }finally{if(request===dotsRequest)$('#dotsCopy').disabled=!$('#dotsReviewed').checked;}
};
$('#prefs').onsubmit=async e=>{
  e.preventDefault();const rates={};
  for(const k of ['codex','claude']){
    const vals=rateKeys.map(key=>$('#rate-'+k+'-'+key).value);
    if(vals.some(Boolean)&&!vals.every(Boolean)){$('#preferror').textContent='Enter all four rates for '+people[k].name+' or leave them all blank.';return;}
    rates[k]=vals.every(Boolean)?Object.fromEntries(rateKeys.map((key,i)=>[key,Number(vals[i])])):null;
  }
  if($('#notify').checked&&'Notification' in window&&Notification.permission==='default')await Notification.requestPermission();
  store.set('relay.notify',$('#notify').checked&&'Notification' in window&&Notification.permission==='granted'?'1':null);
  const limits={action:$('#limAction').value};
  for(const k of limitFields){const v=$('#lim'+k).value;limits[k[0].toLowerCase()+k.slice(1)]=v===''?null:Number(v);}
  store.set('relay.chime',$('#chime').checked?'1':null);if($('#chime').checked)unlockAudio();
  try{await api('settings',{rates,codexOptions:$('#codexModel').options,claudeOptions:$('#claudeModel').options,codexModel:$('#codexModel').value,codexThreadResume:$('#codexThreadResume').checked,claudeThreadResume:$('#claudeThreadResume').checked,compactContextTrial:$('#compactContextTrial').checked,claudeModel:$('#claudeModel').value,askQuestions:$('#askQuestions').checked,discussionRounds:Number($('#discussionRounds').value),collaborationRepairs:Number($('#collaborationRepairs').value),concurrency:Number($('#concurrency').value),autoResume:$('#autoResume').checked,limits,alerts:alertForm(),idleMinutes:$('#idleMinutes').value===''?null:Number($('#idleMinutes').value),commandMinutes:$('#commandMinutes').value===''?null:Number($('#commandMinutes').value)});
    // Close only once the saved settings have loaded: closing with stale ones means reopening shows old values,
    // and saving again would undo this change. The form still holds the chosen values, so saving again is safe.
    if(!await refresh()){$('#preferror').textContent='Settings saved, but Relay couldn’t reload them. Save again or close once Relay is reachable.';return;}
    $('#settings').close();}catch(e){$('#preferror').textContent=e.message;}
};
/* ---------- Search, saved prompts and export ---------- */
const search=createSearch({input:$('#searchInput'),box:$('#searchResults'),api,currentProject:()=>projectId,onOpen:r=>{
  if(r.project===projectId){revealAfter=r.id;openSession(r.session);return;}
  if(r.id)sessionStorage.setItem('relay.reveal',String(r.id));
  page='studio';switchProject(r.project,r.session);
}});
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='k'){e.preventDefault();navigate('search');}});
createPrompts({button:$('#promptsBtn'),menu:$('#promptsMenu'),api,list:()=>state?.prompts||[],currentText:()=>$('#prompt').value,currentMode:()=>modeSelect.value,
  onUse:p=>{
    $('#newTask').checked=true;$('#prompt').value=p.text;saveDraft();
    if(p.mode)setMode(p.mode);else updateComposer();
    const el=$('#prompt');el.focus();el.setSelectionRange(el.value.length,el.value.length);
  },onError:alertMsg,refresh});
{
  const menu=$('#exportMenu'),button=$('#exportBtn');
  const show=open=>{menu.hidden=!open;button.setAttribute('aria-expanded',String(open));};
  button.onclick=()=>show(menu.hidden);
  document.addEventListener('mousedown',e=>{if(!menu.hidden&&!$('#exportWrap').contains(e.target))show(false);});
  menu.addEventListener('keydown',e=>{if(e.key==='Escape'){show(false);button.focus();}});
  menu.onclick=e=>{
    const b=e.target.closest('[data-export]');if(!b||!id)return;show(false);
    if(b.dataset.export==='pdf'){window.open('/print.html?project='+encodeURIComponent(projectId)+'&session='+encodeURIComponent(id),'_blank');return;}
    const u=new URL('/api/export',location.origin);u.searchParams.set('project',projectId);u.searchParams.set('id',id);u.searchParams.set('format',b.dataset.export);
    const a=document.createElement('a');a.href=u.href;a.download='';document.body.append(a);a.click();a.remove();
  };
}
updateComposer();
await refresh();
if(detailsPinned)openSheet('details',{focus:false});
navigate(['analytics','sessions','search'].includes(location.hash.slice(1))?location.hash.slice(1):'studio');
let hiddenTicks=0;
setInterval(()=>{if(!document.hidden){refresh();return;}if((notifyOn()||store.get('relay.chime')==='1')&&++hiddenTicks%4===0)refresh();},1500);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
window.addEventListener('focus',()=>refresh());
window.addEventListener('online',()=>refresh());
