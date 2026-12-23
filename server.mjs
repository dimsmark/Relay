import {modelCatalog} from './src/agents/model-catalog.mjs';
import {cleanModelOptions} from './public/model-options.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import {configureAgentPaths, agentInventory, validateAgentPath, checkAgent} from './src/agents/agent-setup.mjs';
import {agentGuide,checkTools} from './src/agents/agent-onboarding.mjs';
import {openDesktopState} from './src/platform/desktop-state.mjs';
import {startDesktopStudio} from './src/platform/desktop-studio.mjs';
import {createAgentLauncher} from './src/agents/agent-launcher.mjs';
import { openStore } from './src/core/storage.mjs';
import { loadAssets } from './src/core/assets.mjs';
import { serveProjectImage } from './src/projects/project-images.mjs';
import { serveProjectFile, fileInfo, existing, saveAttachment, checkAttachments, removeAttachment, cleanPath } from './src/projects/project-files.mjs';
import { defaultCodexModel, executable, route, modes, stageAccess, projectContext, notesLimit, defaultTimeouts } from './src/agents/agents.mjs';
import { agentIds, legacyModes, routes, stageAgents } from './public/routes.js';
import { gallery, keepPreferred, dropPreferred, reviewInbox, referenceRoles, decisions as reviewDecisions } from './src/content/gallery.mjs';
import * as mergeResolution from './src/projects/merge-resolution.mjs';
import { projectConnections, checkConnection, checkPhonebox, checkSensorSource } from './src/projects/project-connections.mjs';
import { phoneboxFeed, loopbackUrl, DEFAULT_URL as PHONEBOX_URL } from './integrations/phonebox/push.mjs';
import { widgetState, advertiseDesktop, withdrawDesktop, DEFAULT_ADVERTISE_FILE } from './src/platform/studio-state.mjs';
import { pin as pinReference, listReferences, removeReference } from './src/content/references.mjs';
import { createSnapshots, measure, limits as snapshotLimits } from './src/projects/snapshots.mjs';
import { detectProfile } from './src/projects/project-profile.mjs';
import { listClaudeSessions, copyClaudeSession } from './src/agents/claude-sessions.mjs';
import { sendAlert, alertFor, alertSettings, checkAlertSettings } from './src/platform/alerts.mjs';
import {createPhoneAccess,isPhoneRequest,phoneRouteAllowed} from './src/platform/phone.mjs';
import { conversationMarkdown, conversationZip, fileName } from './src/content/export.mjs';

import { runTask, applyTeamSetup } from './src/workflows/handoff.mjs';
import { maxFixes, restorePointFor } from './src/workflows/pair.mjs';
import { discard as discardCopies, findRepo } from './src/projects/workspaces.mjs';
import { reviewState } from './src/projects/review-material.mjs';
import { questionsEnabled } from './src/workflows/questions.mjs';
import { createPermissions, publicRecord, supportTable, toolResult, defaultWaitMinutes } from './src/platform/permissions.mjs';
import { createQueue } from './src/workflows/queue.mjs';
import { waitStatus, resumeAfterResets } from './src/agents/provider-limits.mjs';
import {createQuotaMonitor} from './src/agents/provider-quotas.mjs';
import {createAppUpdate,settleUpdate} from './src/platform/app-update.mjs';
const accountQuotas=createQuotaMonitor({enabled:process.env.RELAY_QUOTAS!=='0'});

const root = path.dirname(fileURLToPath(import.meta.url));
const desktopHost = process.env.RELAY_DESKTOP_HOST === '1';
let choosingFolder=false;
// Optional browser-only dependencies are absent from the desktop package.
const browserModules={dots:'./src/content/dots-export.mjs',scope:'./integrations/dots/live-scope.mjs'};
const agentLauncher=desktopHost?createAgentLauncher():null;
const desktopState = desktopHost ? openDesktopState(process.env.RELAY_DATA_DIR) : null;
let port = Number(process.env.RELAY_PORT || 4317);
let base = 'http://127.0.0.1:' + port;
const hosts = new Set(['127.0.0.1:' + port,'localhost:' + port]);
const token = randomBytes(32).toString('hex');
const assets = loadAssets(path.join(root, 'public'));
// Set the profile before the first paint; the browser build keeps its existing controls.
if(desktopHost){
  const index=assets.get('/');
  index.data=Buffer.from(index.data.toString().replace('<html lang="en">','<html lang="en" data-profile="desktop">'));
}
const boot = randomBytes(8).toString('hex');
const supervised = process.env.RELAY_SUPERVISED === '1';

// Relay's own source as loaded at startup. When an agent edits Relay, the app offers a restart.
const sourceTypes = new Set(['.mjs', '.js', '.html', '.css', '.png', '.svg', '.json']);
const sourceFiles = () => [
  ...fs.readdirSync(root).filter(f => f.endsWith('.mjs') || f === 'package.json').map(f => path.join(root, f)),
  ...fs.readdirSync(path.join(root, 'src'), {recursive: true}).filter(f => f.endsWith('.mjs')).map(f => path.join(root, 'src', f)),
  ...fs.readdirSync(path.join(root, 'public')).filter(f => sourceTypes.has(path.extname(f))).map(f => path.join(root, 'public', f)),
];
const hashes = new Map();
function fingerprint(file) {
  const stat = fs.statSync(file, {throwIfNoEntry: false});
  if (!stat?.isFile()) return null;
  const known = hashes.get(file);
  if (known && known.mtime === stat.mtimeMs && known.size === stat.size) return known.hash;
  const hash = createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  hashes.set(file, {mtime: stat.mtimeMs, size: stat.size, hash});
  return hash;
}
const baseline = new Map(sourceFiles().map(file => [file, fingerprint(file)]));
let updateCheck = {at: 0, files: []};
function changedSource() {
  if (Date.now() - updateCheck.at < 4000) return updateCheck.files;
  let files = [];
  try {
    files = [...new Set([...baseline.keys(), ...sourceFiles()])]
      .filter(file => fingerprint(file) !== (baseline.get(file) ?? null))
      .map(file => path.relative(root, file).split(path.sep).join('/'));
  } catch {}
  updateCheck = {at: Date.now(), files};
  return files;
}
let store, queue, snapshots, preferredDir, referencesDir, permissions;
// Application updates (Settings → Updates): only in the installed desktop app, whose host passes its version
// and answers update requests. Elsewhere this stays null and the page shows no update controls.
let appUpdate=null;
const autoUpdateOn=()=>store.settings().autoUpdate!==false&&process.env.RELAY_UPDATE_AUTO!=='0';
// The last PhoneBox check (Details → Connections → Check), in memory only.
let phoneboxCheck=null;
// PhoneBox status feed. The browser Relay's Studio viewer (studio-widget.mjs) sends it. The desktop app has no
// viewer, so it sends its own from this process, and only while Settings → "Send status to PhoneBox" is on (off by
// default: an idle desktop app makes no PhoneBox requests). RELAY_PHONEBOX_PUSH=0 always wins.
// While the switch is on the desktop app also tells the browser Relay's viewer where it is (studio-state.mjs,
// advertiseDesktop), so the Studio room and the status include this app's tasks. One sender: while that viewer
// reports it is sending and reading this app, the feed here stays silent.
// A test address (RELAY_PHONEBOX_URL) uses neither the real file nor the real viewer unless these name them.
const phoneboxUrl=process.env.RELAY_PHONEBOX_URL||PHONEBOX_URL;
const advertiseFile=process.env.RELAY_STUDIO_ADVERTISE||(process.env.RELAY_PHONEBOX_URL?null:DEFAULT_ADVERTISE_FILE);
const studioViewerUrl=loopbackUrl(process.env.RELAY_STUDIO_VIEWER_URL||(process.env.RELAY_PHONEBOX_URL?'':'http://127.0.0.1:4318'));
let phonebox=null, viewerFeed=null, viewerCover=null, advertised=false;
async function viewerCovers(){
  viewerCover=null;
  if(!studioViewerUrl)return false;
  try{
    const r=await fetch(studioViewerUrl+'/health',{signal:AbortSignal.timeout(1500)});
    const h=r.ok?await r.json():null;
    if(h?.app!=='Relay studio widget'||h.sender!==true||h.desktop!==boot)return false;
    const p=h.phonebox||{};
    viewerCover={result:typeof p.result==='string'?p.result:null,sentAt:Number.isFinite(p.sentAt)?p.sentAt:null,
      value:typeof p.value==='string'?p.value:null,sub:typeof p.sub==='string'?p.sub:null};
    return true;
  }catch{return false;}
}
function syncAdvertise(on){
  if(!advertiseFile||!desktopHost)return;
  if(on)advertised=advertiseDesktop(advertiseFile,{port,boot});
  else if(advertised){withdrawDesktop(advertiseFile,boot);advertised=false;}
}
process.on('exit',()=>syncAdvertise(false));
const phoneboxOn=()=>desktopHost&&process.env.RELAY_PHONEBOX_PUSH!=='0'&&store.settings().phoneboxFeed===true;
function syncPhoneboxFeed(){
  syncAdvertise(phoneboxOn());
  if(!phoneboxOn()){if(phonebox){phonebox.stopped=true;clearTimeout(phonebox.timer);phonebox=null;}viewerCover=null;return;}
  if(phonebox)return;
  const read=async()=>{
    const project=store.defaultProject;
    return widgetState({now:Date.now(),blockers:runningList(),providerLimits:store.providerLimits(),settings:currentSettings(),
      agents:{codex:!!executable('codex'),claude:!!executable('claude')},sessions:store.sessions(project.id),asking:store.openQuestions(),waiting:store.waiting(project.id)},boot);
  };
  let feed;
  try{feed=phoneboxFeed({url:phoneboxUrl,read,yieldTo:viewerCovers});}
  catch(error){console.error('PhoneBox feed: '+error.message);return;}
  const run={feed,stopped:false,timer:null};
  const loop=async()=>{if(run.stopped)return;try{await feed.tick();}catch{}if(!run.stopped)run.timer=setTimeout(loop,3000).unref();};
  phonebox=run;loop();
}
// Settings → PhoneBox. Reading this never contacts PhoneBox; only "Check now" and the feed itself do.
// feed.sentAt is always this app's own last delivery (the viewer reads it); while the viewer sends for this app,
// feed.viewer holds what the viewer last reported.
const ownFeed=()=>{const last=phonebox?.feed.last||null;return last?.result==='yielded'&&viewerCover?{...last,viewer:viewerCover}:last;};
const phoneboxView=()=>({desktop:desktopHost,sender:desktopHost?'app':'viewer',enabled:desktopHost?phoneboxOn():null,
  blocked:process.env.RELAY_PHONEBOX_PUSH==='0',check:phoneboxCheck,feed:desktopHost?ownFeed():viewerFeed});
async function phoneboxCheckNow(){
  const [check,sensor]=await Promise.all([checkPhonebox(phoneboxUrl),checkSensorSource()]);
  phoneboxCheck={...check,sensor};
  if(!desktopHost){
    // The browser Relay's feed lives in the Studio viewer: ask it what it last sent.
    try{
      const r=await fetch('http://127.0.0.1:'+(Number(process.env.STUDIO_WIDGET_PORT)||4318)+'/health',{signal:AbortSignal.timeout(2000)});
      const health=r.ok?await r.json():null;
      viewerFeed=health?.app==='Relay studio widget'?{viewer:true,...(health.phonebox||{result:'not-reported'})}:{viewer:false,result:'no-viewer'};
    }catch{viewerFeed={viewer:false,result:'no-viewer'};}
  }
  return phoneboxView();
}
const agentChecks=new Map();
// How long a permission request waits for your answer before it is denied (15 minutes). Tests may shorten it
// with RELAY_PERMISSION_WAIT_MS (1 second at least); it can never be made longer than the default.
const permissionWaitMs=(()=>{const n=Number(process.env.RELAY_PERMISSION_WAIT_MS);return Number.isFinite(n)&&n>=1000?Math.min(n,defaultWaitMinutes*60000):defaultWaitMinutes*60000;})();
// "Pause new starts for restart": while on, queued tasks wait and running ones finish, so Relay can
// reach a moment with nothing running. In memory only: a restart (or Resume new starts) clears it.
let holdStarts=false;
// Installation owns a separate pause; ordinary Resume must never release it.
let updateHold=false;
let restoring=false;
const startsHeld=()=>holdStarts||updateHold;
// Tasks at the same time (Settings, 1–4, default 2). With a daily spending limit set, Relay runs one
// task at a time: two tasks could otherwise both pass the check and overshoot the limit together.
const concurrencySetting=settings=>{const n=Number(settings?.concurrency);return Number.isInteger(n)&&n>=1&&n<=4?n:2;};
const dailyLimitSet=settings=>!!(settings?.limits&&(settings.limits.dayCost||settings.limits.dayTokens));
const taskSlots=()=>{const s=currentSettings();return dailyLimitSet(s)?1:concurrencySetting(s);};
// Side questions ("Ask Codex now", read-only, one agent) run next to the tasks: up to 2 at once, on top
// of the task slots. With a daily spending limit set they share the one slot (0), like everything else.
const sideSlots=()=>dailyLimitSet(currentSettings())?0:2;
// Everything running now, for the restart bar and other projects' state.
// mode/step/started/stepStarted/helpers/pending feed the Studio's running list (see studio-running.js).
const runningList=()=>queue.running.map(j=>({task:j.id,root:j.root??j.id,project:j.projectId,name:store.project(j.projectId)?.name||'',session:j.session,
  title:(store.session(j.session)?.title||'').slice(0,80),agent:j.agent,phase:j.phase,stopping:j.ctrl.signal.aborted,pausing:!!j.pauseRequested,
  mode:j.mode,step:j.step??0,started:j.started??null,stepStarted:j.stepStarted??null,helpers:store.runningChildren(j.id),pending:store.pendingDirections(j.id),side:!!j.side,
  // Work together: both agents' own turns, so a Studio showing this task (not the open session) seats both.
  lanes:j.lanes?Object.values(j.lanes).map(l=>({agent:l.agent,phase:l.phase,state:l.state,started:l.started??null})):null}));
// A running task whose folder is this project's folder, or inside or around it (then this project's
// files may be changing: undo waits).
const folderBusy=project=>queue.running.find(j=>j.projectId===project.id||store.foldersOverlap(j.folder,project.folder))??null;
// Before each agent turn: a usage limit recorded for this agent and model holds new turns in every
// project, so a task doesn't start a run that is known to fail. The first turn of a task the user
// explicitly retried or resumed always runs (that's how a limit is cleared when the reset is unknown).
// A limit without a reset time stops applying 5 hours after it was seen.
// Returns {text, resetAt}: the task then waits for the reset (state waiting_limit), see limitResets().
function turnBlocked(job,agent,model,{explicit}){
  if(explicit)return null;
  const lim=store.providerLimits()[agent];
  if(!lim||lim.manualWakeAt||(lim.model??null)!==(model||null))return null;
  const now=Date.now();
  const current=lim.resetAt?lim.resetAt>now:now-(lim.detectedAt||0)<5*3600000;
  if(!current)return null;
  const who={codex:'Codex',claude:'Claude Code'}[agent]||agent;
  const auto=currentSettings().autoResume===true;
  const text='Not started: '+who+(lim.model?' ('+lim.model+')':'')+' is at a usage limit'+(lim.resetAt?' until about '+new Date(lim.resetAt).toLocaleString([],{weekday:'short',hour:'2-digit',minute:'2-digit'}):' (no reset time was reported)')+
    '. Relay holds new turns for it in every project, so this task waits. '+(lim.resetAt?(auto?'Relay resumes it after the reset.':'Resume it after the reset.'):'Resume or retry it when your allowance is back.')+' Retry with model runs it now on another model.';
  return {text,resetAt:lim.resetAt||null};
}
// Every 30 s (and when settings or Pause new starts change): resume tasks waiting for a usage limit
// whose reset has arrived, only with Settings → "Restart held tasks when a limit resets" (off by
// default). See resumeAfterResets in provider-limits.mjs.
function limitResets(){
  if(resumeAfterResets(store,{auto:currentSettings().autoResume===true,held:startsHeld()}))dispatch();
}
let phone;
const issue = (status, message) => Object.assign(new Error(message),{status});
function folderPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || !fs.statSync(value,{throwIfNoEntry:false})?.isDirectory()) throw issue(400,'Enter the full path to an existing project folder.');
  return fs.realpathSync.native(value);
}
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw issue(415,'JSON required.');
  let size=0, chunks=[];
  for await (const chunk of req) {
    size+=chunk.length; if(size>140000) throw issue(413,'Message too large.');
    chunks.push(chunk);
  }
  try { const parsed=JSON.parse(Buffer.concat(chunks)); if (!parsed || typeof parsed !== 'object') throw Error(); return parsed; }
  catch {throw issue(400,'Invalid JSON.');}
}
function selectedProject(id) {
  const project=typeof id==='string' && store.project(id);
  if(!project)throw issue(404,'Choose an existing project.');
  return project;
}
function projectTask(project,value) {
  const task=store.task(Number(value));
  if(!Number.isSafeInteger(Number(value))||!task||task.projectId!==project.id)throw issue(404,'Task not found in this project.');
  return task;
}
// Archive or delete: stop everything a session (and its side chats) has going. Queued work is cancelled
// first so nothing new starts, running tasks are stopped and awaited (their final writes land before a
// delete), then anything queued meanwhile is cancelled too. Returns how many tasks this affected.
async function stopSessionWork(ids){
  const owned=()=>queue.running.filter(j=>ids.includes(j.session));
  let stopped=store.quietSessions(ids);
  const jobs=owned();
  for(const job of jobs)job.ctrl.abort();
  stopped+=jobs.length;
  for(const until=Date.now()+20000;owned().length&&Date.now()<until;)await new Promise(r=>setTimeout(r,50));
  if(owned().length)throw issue(409,'This session’s task is still stopping. Try again in a moment.');
  return stopped+store.quietSessions(ids);
}
function projectSession(id,project) {
  const session=store.session(id);
  if(!session || session.project_id!==project.id)throw issue(404,'Session not found in this project.');
  return session;
}
// A Build together task's saved work in this project (by its root task id).
function pairWorkOf(project,root){
  const task=Number.isSafeInteger(root)&&store.task(root);
  if(!task||task.projectId!==project.id)throw issue(404,'Task not found in this project.');
  const work=store.pairWork(root);
  if(!work.base)throw issue(409,'This task has no separate copies.');
  if(work.base.shared)throw issue(409,'This task worked directly in your folder: it has no separate copies or merge.');
  return work;
}
// A Build together task from before shared-folder work: its work is in separate Git copies, which Relay no
// longer merges, so it can't continue (its copies can still be discarded).
function usesCopies(task){
  if(!task||task.mode!=='pair')return false;
  const base=store.pairWork(task.root??task.id).base;
  return !!(base&&!base.shared&&(base.commit||base.top));
}
const copiesMessage='This Build together task was started when the agents worked in separate Git copies. Relay no longer uses copies (both agents now work directly in your folder), so it can’t continue. Start a new task with the same request. You can still remove its copies in Details → Separate copies → Discard.';
function currentSettings(){
  const saved=store.settings();
  return {codexThreadResume:false,...defaultTimeouts,...saved,codexModel:saved.codexModel?.trim()||defaultCodexModel,claudeModel:saved.claudeModel?.trim()||'sonnet'};
}
// Settings → Long-running tasks: minutes without progress events before Relay stops a run.
function minutesSetting(value,fallback,label){
  if(value==null||value==='')return fallback;
  const n=Number(value);
  if(!Number.isInteger(n)||n<1||n>1440)throw issue(400,label+' must be a whole number of minutes from 1 to 1440.');
  return n;
}
// "Alert me at reset": checked every 30 seconds; the flag is stored with the limit, so a restart keeps it.
function resetAlerts(){
  const settings=alertSettings(currentSettings().alerts);
  const names={codex:'Codex',claude:'Claude Code'};
  for(const [agent,limit] of Object.entries(store.providerLimits())){
    if(!names[agent]||!limit.alert||limit.alerted||!limit.resetAt||limit.resetAt>Date.now())continue;
    store.markLimitAlerted(agent);
    if(!settings.topic)continue;
    sendAlert({...settings,on:{...settings.on,reset:true}},{event:'reset',title:'Relay: '+names[agent]+' reset expected',
      body:names[agent]+'’s usage limit was expected to reset now. Reset expected, not confirmed: Relay finds out when the next run succeeds. Open Relay to retry or resume.',tags:['alarm_clock']})
      .catch(error=>console.error('Reset alert:',error.message));
  }
}
function modelChoice(value){
  if(typeof value!=='string'||value.length>180||!/^([a-zA-Z0-9][a-zA-Z0-9_./:\[\]-]*)?$/.test(value.trim()))throw issue(400,'Enter a valid model name or alias.');
  return value.trim();
}
// A model override for one recovery: absent keeps the task's model; empty is not a choice.
function recoveryModel(value){
  if(value==null)return null;
  const model=modelChoice(value);
  if(!model)throw issue(400,'Enter a model name or alias to retry with.');
  return model;
}
// Spending limits from Settings. Empty values mean no limit.
const limitKeys=['taskCost','dayCost','taskTokens','dayTokens'];
function checkLimits(input){
  const v=input&&typeof input==='object'?input:{};
  const out={action:v.action==='pause'?'pause':'warn'};
  for(const key of limitKeys){
    const n=v[key]==null||v[key]===''?null:Number(v[key]);
    if(n!=null&&(!Number.isFinite(n)||n<=0||n>1e12))throw issue(400,'Spending limits must be positive numbers, or left empty.');
    out[key]=n;
  }
  return out;
}
const usd=n=>'$'+(n<1?n.toFixed(3):n.toFixed(2));
const tokens=n=>new Intl.NumberFormat('en-US').format(Math.round(n));
let warnedDay='';
function phoneLink(job){
  if(!phone?.listening)return undefined;
  return phone.url+'/?project='+encodeURIComponent(job.projectId)+'&session='+encodeURIComponent(job.session);
}
function alertJob(job,event,detail){
  const settings=alertSettings(currentSettings().alerts);
  if(!settings.topic)return;
  const project=store.project(job.projectId),session=store.session(job.session);
  sendAlert(settings,{...alertFor(event,{project:project?.name,session:session?.title,detail,details:settings.details,
    agent:job.agent==='codex'?'Codex':job.agent==='claude'?'Claude Code':undefined,stage:routes[job.mode]?.stages[job.step]?.stage}),click:phoneLink(job)})
    .catch(error=>console.error('Phone alert:',error.message));
}
// Called between stages. Returns {pause, note} when the task should stop for the user.
function limitCheck(job){
  if(job.limitsOff)return null;
  const limits=currentSettings().limits;
  if(!limits||!limitKeys.some(k=>limits[k]))return null;
  const today=store.spendToday(),task=store.spendTask(job.id);
  const over=[],daily=[];
  if(limits.taskCost&&task.cost>=limits.taskCost)over.push('this task has used '+usd(task.cost)+' (limit '+usd(limits.taskCost)+')');
  if(limits.taskTokens&&task.tokens>=limits.taskTokens)over.push('this task has used '+tokens(task.tokens)+' tokens (limit '+tokens(limits.taskTokens)+')');
  if(limits.dayCost&&today.cost>=limits.dayCost)daily.push('today’s usage is '+usd(today.cost)+' (limit '+usd(limits.dayCost)+')');
  if(limits.dayTokens&&today.tokens>=limits.dayTokens)daily.push('today’s usage is '+tokens(today.tokens)+' tokens (limit '+tokens(limits.dayTokens)+')');
  if(!over.length&&!daily.length)return null;
  const note='Spending limit: '+[...over,...daily].join('; ')+'.';
  if(limits.action==='pause'){
    alertJob(job,'limit',note+' The task is paused.');
    return {pause:true,note:note+' Resume to continue this task without the limit.'};
  }
  if(!job.warned){
    job.warned=true;store.noteTask(job.id,note);
    const day=new Date().toDateString();
    if(over.length||warnedDay!==day){warnedDay=day;alertJob(job,'limit',note);}
  }
  return null;
}
// Whether any remaining stage of the task can change files (then it gets a restore point).
function mayEdit(job){
  if(job.access==='read')return false;
  const agents=route(job.mode);
  return agents.some((agent,i)=>i>=(job.start_step||0)&&stageAccess(job.mode,i,job.access)!=='read');
}
// Review status of one lane for Details (review-material.mjs reviewState), bounded and sanitized: no review
// text, prompts or part records. state none|waiting|stale|pass|changes|blocked; reason (reviewer, not-reviewed,
// too-large, truncated, changes) or null; by claude|codex|null; reviewed/total: part verdicts recorded (any
// verdict, not passes) of all parts, or null when unknown (legacy or malformed records); missing: files without
// a Pass verdict (at most 50 listed, missingCount says how many there are); action 'retry'|'split'|null; text.
const reviewNames={claude:'Claude Code',codex:'Codex'};
const reviewStates=new Set(['none','waiting','stale','pass','changes','blocked']);
function reviewStatus(lane){
  let s;
  try{s=reviewState(lane,reviewNames)||{};}
  catch{s={state:'blocked',action:'retry',text:'Relay could not read this review record. Retry reviews the work again.'};}
  const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
  let reviewed=count(s.reviewed),total=count(s.total);
  if(reviewed===null||total===null||reviewed>total)reviewed=total=null;
  const missing=Array.isArray(s.missing)?s.missing.filter(f=>typeof f==='string'&&f):[];
  return {state:reviewStates.has(s.state)?s.state:'blocked',reason:typeof s.reason==='string'?s.reason.slice(0,40):null,
    by:['claude','codex'].includes(s.by)?s.by:null,reviewed,total,missing:missing.slice(0,50).map(f=>f.slice(0,400)),missingCount:missing.length,
    action:['retry','split'].includes(s.action)?s.action:null,text:typeof s.text==='string'?s.text.slice(0,1000):''};
}
// Details → Separate copies: what the browser needs, without internal fields.
function pairView(w){
  const lane=a=>w[a]?{folder:w[a].folder||null,branch:w[a].branch||null,files:(w[a].files||[]).length,outside:w[a].outside||[],
    review:w[a].review?{by:w[a].review.by,outcome:w[a].review.outcome,current:w[a].review.commit===w[a].commit}:null,
    status:reviewStatus(w[a])}:null;
  // shared: the agents worked in your folder (no copies, no merge); check: the final Check's fix attempts
  // (at most `of`) and its last runs; skipped: assigned files too large for Undo and the reviews.
  const check=w.check?{state:typeof w.check.state==='string'?w.check.state:null,attempts:Number.isSafeInteger(w.check.attempts)?w.check.attempts:0,of:maxFixes,
    fixer:['claude','codex'].includes(w.check.fixer)?w.check.fixer:null,command:typeof w.check.command==='string'?w.check.command.slice(0,300):null,output:typeof w.check.output==='string'?w.check.output.slice(-8000):null,runs:(Array.isArray(w.check.runs)?w.check.runs:[]).slice(-5).map(r=>({at:r.at??null,command:String(r.command||''),ok:!!r.ok,exit:r.exit??null}))}:null;
  return {root:w.root,shared:!!w.base?.shared,check,skipped:w.base?.shared?(w.base.skipped||[]).slice(0,50).map(s=>({path:String(s.path),size:s.size??null})):[],
    stopped:w.base?.shared?Object.keys(w.base.accepted||{}).slice(0,50):[],
    // outside: the files the stop that ended the latest run showed; coverage: what Undo and the reviews can't cover.
    outside:w.base?.shared&&Array.isArray(w.base.lastStop?.files)?w.base.lastStop.files.slice(0,50).map(String):[],
    // unrecorded: assigned files that changed in an agent's turn without its edit records naming them (pair.mjs scopeCheck).
    unrecorded:w.base?.shared&&Array.isArray(w.base.unrecorded)?w.base.unrecorded.slice(-50).map(u=>({file:String(u.file),owner:u.owner,turn:u.turn})):[],
    coverage:w.base?.shared?{skipped:[...(w.base.skipped||[]).map(s=>String(s.path)),...(w.base.links||[]).map(String)].slice(0,50)}:null,
    base:w.base?.commit?.slice(0,10)||null,repo:w.base?.top||null,discarded:!!w.base?.discarded,claude:lane('claude'),codex:lane('codex'),
    // resolution: the conflict answer you saved in Details (current=false once the agents' work changed after it).
    merge:w.merge?{state:w.merge.state,conflicts:w.merge.conflicts||[],destination:(w.merge.destination||[]).map(d=>d.path),applied:w.merge.applied||[],
      failed:['claude','codex'].find(a=>w[a]?.branch&&w[a].branch===w.merge.failed)||null,resolvable:w.merge.state==='conflict'&&!!w.merge.dir&&!w.base?.discarded,resolution:mergeResolution.summary(w)}:null};
}
function afterTask(job,status){
  const event={done:'done',error:'error',blocked:'blocked',asking:'asking'}[status];
  if(event)alertJob(job,event);
}
// A session row plus its attached-Claude details (null if it wasn't continued from a Claude session).
// Every session list and the session view use this, so an archived session reopens with the right workflows.
function claudeInfo(id){
  const c=store.claudeSession(id);
  return c?{sourceId:c.source_id,sourceFolder:c.source_folder,nativeId:c.native_id,ready:!!c.ready,size:c.size}:null;
}
function withClaude(s){return {...s,claude:claudeInfo(s.id)};}
async function snapshot(project,remote=false,session=null) {
  void accountQuotas.refresh();
  // The open session owns Stop, Pause and the activity log.
  const active=queue.running.find(j=>!j.side&&j.projectId===project.id&&j.session===session)??queue.forProject(project.id);
  const own=!!active;
  const others=runningList().filter(r=>r.project!==project.id);
  // Questions asked on the side in this project, running next to its task.
  // Each carries its own live activity log (last 50 entries, each naming its message), apart from the main task's.
  const sides=runningList().filter(r=>r.project===project.id&&r.side).map(r=>{const j=queue.find(r.task);return {...r,activity:(j?.activity||[]).slice(-50),lastEvent:j?.lastEvent??null};});
  const elsewhere=others[0]||null;
  const changed=changedSource();
  return {app:'Relay', appProfile:remote?'phone':desktopHost?'desktop':'browser', capabilities:{phone:remote,native:desktopHost&&!remote,managePhone:!remote}, token, boot, update:changed.length?{files:changed.slice(0,12),count:changed.length}:null, project,projects:store.projects(),settings:currentSettings(), sessions:store.sessions(project.id).map(withClaude),busyElsewhere:others.length>0,
    elsewhere:elsewhere?{project:elsewhere.project,name:elsewhere.name,session:elsewhere.session}:null,
    // Every running task in other projects, how many may run at once, and the restart hold.
    quests:remote?null:{...store.questBoard(project.id),approvals:permissions.pending().map(r=>r.task)},
    running:others,slots:{limit:taskSlots(),used:queue.running.length,concurrency:concurrencySetting(currentSettings()),dailyLimit:dailyLimitSet(currentSettings())},
    hold:startsHeld(),appUpdate:remote?null:appUpdate?.summary()??null,blockers:runningList(),sides,sideSlots:sideSlots(),accountQuotas:accountQuotas.view(),
    // Whether a new task in this project would start right away (the claim has the final say).
    startsNow:!own&&!startsHeld()&&queue.running.filter(j=>!j.side).length<taskSlots()&&!queue.running.some(j=>!j.side&&store.foldersOverlap(j.folder,project.folder)),
    agents:{codex:!!executable('codex'),claude:!!executable('claude')},providerLimits:store.providerLimits(),
    // Permission requests waiting for you in this project (Allow / Deny), and what each agent can ask for at
    // each access level: mode 'prompt' (Relay asks you), 'policy' (blocked without asking), 'none' (full access).
    permissions:{pending:permissions.pending(r=>r.project===project.id).map(publicRecord),support:supportTable(),waitMinutes:permissionWaitMs/60000},
    // Team setup: the last one used in this project fills in the setup for a new session.
    lastTeam:store.lastTeam(project.id),
    asking:store.openQuestions(),waiting:store.waiting(project.id),decisions:store.decisions(project.id),notes:store.notes(project.id),profile:{...store.profile(project.id),measured:measuredFor(project)},prompts:store.prompts(project.id),spend:{today:store.spendToday()},now:Date.now(),
    active:own ? {id:active.id,root:active.root??active.id,session:active.session, agent:active.agent, mode:active.mode, phase:active.phase, step:active.step??0,
      started:active.started??null, stepStarted:active.stepStarted??null, stopping:active.ctrl.signal.aborted, pausing:!!active.pauseRequested,
      // The model this turn was launched with (chosen when the task was submitted); null means the CLI's default.
      model:{codex:active.settings?.codexModel||defaultCodexModel,claude:active.settings?.claudeModel||null}[active.agent]??null,
      // The live activity log (last 50 entries, in memory only) and when the agent last reported anything.
      activity:active.activity||[], lastEvent:active.lastEvent??null, pending:store.pendingDirections(active.id),
      // Build together: each agent's part of the running stage.
      lanes:active.lanes?Object.values(active.lanes).map(l=>({agent:l.agent,phase:l.phase,state:l.state,started:l.started,author:l.author,message:l.message??null})):null,
      lanesNote:active.lanes?active.sequentialNote||null:null}:null};
}
// Whether this task gets a restore point. "auto" measures the project (cached for 30 minutes) and turns
// restore points off when the project is too big for them to cover, so a large game folder isn't
// scanned twice and partly copied on every task.
const measured=new Map();
async function measureProject(folder,fresh=false){
  const known=measured.get(folder);
  if(!fresh&&known&&Date.now()-known.at<1800000)return known;
  const result=await measure(folder);
  measured.set(folder,result);
  return result;
}
function tooBigReason(m){
  return m.over==='size'?'over '+Math.round(snapshotLimits.total/1073741824)+' GB of project files':'over '+snapshotLimits.files.toLocaleString('en-US')+' project files';
}
function measuredFor(project){try{return measured.get(folderPath(project.folder))||null;}catch{return null;}}
async function restorePlan(projectId,folder){
  const setting=store.profile(projectId).restore;
  if(setting==='on')return {on:true};
  if(setting==='off'){const m=await measureProject(folder).catch(()=>null);return {on:false,setting,reason:'Restore points are turned off for this project.',git:!!m?.git};}
  const m=await measureProject(folder).catch(()=>null);
  if(!m||m.fits)return {on:true};
  return {on:false,setting,auto:true,git:m.git,reason:'Restore points switched off automatically: this project has '+tooBigReason(m)+'.'};
}
async function executeJob(job){
  const folder=folderPath(job.folder);
  if(path.relative(folder,job.folder)!=='')throw issue(409,'The project folder now points to another location.');
  const agents=[...new Set([...(routes[job.mode]?.stages||[]).slice(job.start_step||0).flatMap(stageAgents),...(job.override?[job.override.agent]:[])])];
  for(const agent of agents)if(job.mode!=='collaborate'&&!executable(agent))throw issue(400,agent+' CLI is missing. Check Settings → Agent setup.');
  job.ctrl.signal.throwIfAborted();
  job.checkLimits=()=>limitCheck(job);
  job.turnBlocked=(agent,model,options)=>turnBlocked(job,agent,model,options);
  // Agents that can ask (permissions.mjs) send their permission requests to you through this broker.
  job.permissions=permissions;
  // Build together runs both agents at once, except with a daily spending limit (then they take turns).
  job.sequential=dailyLimitSet(currentSettings());
  // Resuming a task that a spending limit paused continues without the limit.
  if(job.kind==='resume'&&store.task(job.parent)?.note?.startsWith('Spending limit'))job.limitsOff=true;
  // Build together: a restore point of the assigned files only, taken just before the agents first edit;
  // other routes: the whole project (pair.mjs restorePointFor). None when restore points are turned off.
  let restore=null;
  if(mayEdit(job)){
    job.phase='Saving a restore point';
    const plan=await restorePlan(job.projectId,folder).catch(()=>({on:true}));
    restore=await restorePointFor(job,{plan,folder,snapshots,store});
    job.ctrl.signal.throwIfAborted();
  }
  try{return await runTask(store,job);}
  finally{
    job.acceptingMessages=false;
    if(restore?.taken()){
      job.phase='Recording changes';
      await snapshots.finish(job.id).catch(error=>{console.error('Restore point:',error.message);store.saveSnapshot(job.id,{state:'failed',changes:[]});});
    }
  }
}
function dispatch(){queue.drain().catch(error=>console.error('Queue failed:',error.message));}
const server=http.createServer(async(req,res)=>{
  const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  try {
    const remote=isPhoneRequest(req);
    if(!remote&&!hosts.has(req.headers.host)) throw issue(403,'Local access only.');
    if(req.headers.origin && req.headers.origin!=='http://'+req.headers.host) throw issue(403,'Origin rejected.');
    const url=new URL(req.url,base);
    const name=url.pathname;
    if(remote&&!phoneRouteAllowed(req.method,name))throw issue(403,'This action is available only on the PC.');
    if(desktopHost && (name==='/api/dots-preview' || name==='/api/dots-scope' || name.startsWith('/studio-widget')))
      throw issue(404,'This feature is not included in Relay Desktop.');
    if(req.method==='GET' && name==='/phone' && req.socket.localAddress==='127.0.0.1'){
      if(!phone?.listening)throw issue(404,'Phone access is not enabled.');
      res.setHeader('Referrer-Policy','no-referrer');
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
      const invitation=phone.invitation();
      res.end('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pair your phone</title><main><h1>Pair your phone</h1><p>Open this link on your phone within 30 minutes. Pairing replaces the previously remembered browser.</p><a href="'+invitation+'">'+invitation+'</a><p>Or paste this code on the phone’s Relay pairing screen:</p><code>'+new URL(invitation).hash.slice(1)+'</code></main></html>');
      return;
    }
    if(req.method==='GET' && assets.has(name)) {
      const {type, data} = assets.get(name);
      res.writeHead(200, {'Content-Type':type}); res.end(remote&&name==='/'?data.toString().replace(/<html lang="en"[^>]*>/,'<html lang="en" data-profile="phone">'):data); return;
    }
    if(req.method==='GET'&&name==='/api/phone-access')return send(200,phone.status());
    if(req.method==='GET' && name==='/api/agents/actions'){
      if(!desktopHost)throw issue(404,'Desktop only.');
      return send(200,{actions:agentLauncher.list()});
    }
    if(req.method==='GET' && name==='/api/desktop/state'){
      if(!desktopHost)throw issue(404,'Desktop only.');
      return send(200,{token,entries:desktopState.read()});
    }
    const relayImport=/^\/api\/projects\/([^/]+)\/relay-import$/.exec(name);
    if(req.method==='GET' && relayImport)return send(200,store.relayImportInfo(selectedProject(decodeURIComponent(relayImport[1]))));
    if(req.method==='GET' && name==='/api/agents/setup')return send(200,{agents:agentInventory().map(row=>({...row,guide:agentGuide(row.agent)}))});
    if(req.method==='GET' && name==='/api/studio-instance') return send(200,{boot});
    if(req.method==='GET' && name==='/api/phonebox') return send(200,phoneboxView());
    if(req.method==='GET' && name==='/api/app-update') return send(200,appUpdate?appUpdate.view():{supported:false});
    if(req.method==='GET' && name==='/api/phonebox-page'){
      // The page PhoneBox imports (Settings → Pages → Import). A fixed file shipped with Relay.
      const data=await fs.promises.readFile(path.join(root,'integrations/phonebox/relay-studio-page.json'));
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':data.length,'Content-Disposition':'attachment; filename="relay-studio-page.json"'});
      res.end(data);return;
    }
    if(req.method==='GET' && name==='/api/models')return send(200,await modelCatalog(url.searchParams.get('agent')));
    if(!remote&&req.method==='GET'&&name==='/api/quest-history'){
      const project=selectedProject(url.searchParams.get('project'));
      return send(200,store.questHistory(project.id,Number(url.searchParams.get('before'))||Number.MAX_SAFE_INTEGER));
    }
    if(req.method==='GET' && name==='/api/state') return send(200,await snapshot(url.searchParams.has('project')?selectedProject(url.searchParams.get('project')):store.defaultProject,remote,url.searchParams.get('session')));
    // A local preview only: no external recipient, credentials, subscription or background push.
    // With no project given it uses the default project, like /api/state; an unknown project is a 404.
    if(req.method==='GET' && name==='/api/dots-preview'){
      const project=url.searchParams.has('project')?selectedProject(url.searchParams.get('project')):store.defaultProject;
      // Loaded on first use, so the server still starts in a copy without dots-export.mjs (Build together lanes).
      const {projectDotsPreview}=await import(browserModules.dots).catch(()=>{throw issue(404,'The Dots preview is not installed.');});
      return send(200,{text:projectDotsPreview(store,project.id,Date.now(),queue.running)});
    }
    if(req.method==='GET' && name==='/api/claude-sessions'){
      selectedProject(url.searchParams.get('project'));
      return send(200,await listClaudeSessions({query:(url.searchParams.get('query')||'').slice(0,160)}));
    }
    if(req.method==='GET' && name==='/api/messages'){
      const project=selectedProject(url.searchParams.get('project'));
      return send(200,store.messages(projectSession(url.searchParams.get('id')||'',project).id));
    }
    if(req.method==='GET' && name==='/api/image'){
      const project=selectedProject(url.searchParams.get('project'));
      await serveProjectImage(project.folder,url.searchParams.get('path'),res);
      return;
    }
    if(req.method==='GET' && name==='/api/sessions'){
      // The project's sessions; ?archived=1 lists the archived ones instead.
      const project=selectedProject(url.searchParams.get('project'));
      return send(200,{sessions:store.sessions(project.id,{archived:url.searchParams.get('archived')==='1'}).map(withClaude)});
    }
    if(req.method==='GET' && name==='/api/session'){
      const project=selectedProject(url.searchParams.get('project'));
      const id=projectSession(url.searchParams.get('id')||'',project).id;
      // With since, only messages added or changed from then on; the app merges them by id.
      const since=Number(url.searchParams.get('since')||0);
      if(!Number.isSafeInteger(since)||since<0)throw issue(400,'Invalid timestamp.');
      const paged=url.searchParams.get('paged')==='1';
      const before=Number(url.searchParams.get('before')||0),through=Number(url.searchParams.get('through')||0),from=Number(url.searchParams.get('from')||0);
      if(![before,through,from].every(n=>Number.isSafeInteger(n)&&n>=0)||before&&through)throw issue(400,'Invalid message cursor.');
      if(before||through)return send(200,store.messagePage(id,{before,through}));
      const history=paged&&!since?store.messagePage(id,{through}):null;
      const now=Date.now();
      const limits=store.providerLimits();
      // A task waiting for a usage limit carries whether that reset has arrived (the notice on the task bar).
      const tasks=store.tasks(id).map(t=>t.state==='waiting_limit'?{...t,waitStatus:waitStatus(t.wait,limits,now)}:t);
      return send(200,{archived:!!store.session(id).archived,claude:claudeInfo(id),team:store.sessionTeam(id),todos:store.sessionTodos(id),continuity:store.continuity(id).slice(0,30),agentThreads:store.agentThreads(id),messages:history?.messages||store.messages(id,since,paged?from:0),...(history?{history:{hasOlder:history.hasOlder,before:history.before}}:{}),...(paged?{controls:store.messageControls(id,since)}:{}),tasks,snapshots:store.snapshotSummary(id),questions:store.questionsFor(id),children:store.childRuns(id),pairWork:store.pairWorkFor(id).map(pairView),
        // This conversation's permission requests (pending and answered), oldest first; each names its message.
        permissions:store.permissionsFor(id).map(r=>publicRecord(permissions.pending(p=>p.id===r.id)[0]||r)),now,partial:since>0});
    }
    if(req.method==='GET' && name==='/api/pair/conflicts'){
      // Build together: the conflicting files' three sides, for resolving the conflict in Details. Changes nothing.
      const project=selectedProject(url.searchParams.get('project'));
      const work=pairWorkOf(project,Number(url.searchParams.get('root')));
      return send(200,{...await mergeResolution.inspect(work),resolution:mergeResolution.summary(work)});
    }
    if(req.method==='GET' && name==='/api/connections'){
      const project=selectedProject(url.searchParams.get('project'));
      let folderOk=false,repo=null;
      try{const folder=folderPath(project.folder);folderOk=true;repo=await findRepo(folder).catch(()=>null);}catch{}
      return send(200,projectConnections({store,project,executable,phone,alertTopic:alertSettings(currentSettings().alerts).topic,repo,folderOk,permissionSupport:supportTable(),phoneboxCheck,desktop:desktopHost}));
    }
    if(req.method==='GET' && name==='/api/references'){
      const project=selectedProject(url.searchParams.get('project'));
      return send(200,{references:await listReferences({folder:project.folder,store,projectId:project.id}),roles:referenceRoles});
    }
    if(req.method==='GET' && name==='/api/reference-file'){
      // A pinned version exactly as it was pinned (not the current project file).
      const project=selectedProject(url.searchParams.get('project'));
      const row=store.referenceOne(project.id,Number(url.searchParams.get('id')));
      if(!row)throw issue(404,'Pinned reference not found.');
      await serveProjectFile(referencesDir,row.file,res,{download:url.searchParams.get('download')==='1'});
      return;
    }
    if(req.method==='GET' && name==='/api/side-chats'){
      const project=selectedProject(url.searchParams.get('project'));
      const parent=projectSession(url.searchParams.get('session')||'',project);
      return send(200,{chats:store.sideChats(project.id,parent.id,{archived:url.searchParams.get('archived')==='1'})});
    }
    if(req.method==='GET' && name==='/api/dots-scope'){
      // The exact live-connection scope prepared for your approval. Live sending is off; nothing is contacted.
      const {liveScope}=await import(browserModules.scope).catch(()=>{throw issue(404,'The Dots scope is not installed.');});
      return send(200,liveScope());
    }
    if(req.method==='GET' && name==='/api/file'){
      const project=selectedProject(url.searchParams.get('project'));
      await serveProjectFile(project.folder,url.searchParams.get('path'),res,{download:url.searchParams.get('download')==='1'});
      return;
    }
    if(req.method==='GET' && name==='/api/file-info'){
      const project=selectedProject(url.searchParams.get('project'));
      return send(200,await fileInfo(project.folder,url.searchParams.get('path')));
    }
    if(req.method==='GET' && name==='/api/changes'){
      const project=selectedProject(url.searchParams.get('project'));
      const info=snapshots.combined(projectTask(project,url.searchParams.get('task')).id);
      const states=await snapshots.fileStates(info.tasks.at(-1)??projectTask(project,url.searchParams.get('task')).id);
      return send(200,{sharedChanges:store.sharedChanges(Number(url.searchParams.get('task'))),tasks:info.tasks,changes:info.changes.map(c=>({...c,current:states[c.path]??null})),undone:info.undone,partial:info.partial,taking:info.taking,skipped:info.skipped,coverage:info.coverage,busy:!!folderBusy(project)});
    }
    if(req.method==='GET' && name==='/api/change-content'){
      const project=selectedProject(url.searchParams.get('project'));
      await snapshots.content(projectTask(project,url.searchParams.get('task')).id,String(url.searchParams.get('path')||''),url.searchParams.get('side'),res);
      return;
    }
    if(req.method==='GET' && name==='/api/roadmap'){
      // Relay's own ROADMAP.md, read-only, from a fixed path (no part of the request picks the file).
      const file=path.join(root,'ROADMAP.md');
      let text,stat;
      try{[text,stat]=await Promise.all([fs.promises.readFile(file,'utf8'),fs.promises.stat(file)]);}
      catch{throw issue(404,'ROADMAP.md was not found in the Relay folder.');}
      return send(200,{text,updated:stat.mtimeMs});
    }
    if(req.method==='GET' && name==='/api/notebook-preview'){
      // Exactly the project context every agent prompt starts with (the same function builds both).
      const project=selectedProject(url.searchParams.get('project'));
      return send(200,{text:projectContext(store.decisions(project.id),store.notes(project.id).text,store.profile(project.id).data).join('\n')});
    }
    if(req.method==='GET' && name==='/api/gallery'){
      const project=selectedProject(url.searchParams.get('project'));
      const session=projectSession(url.searchParams.get('id')||'',project);
      const folder=folderPath(project.folder);
      const groups=await gallery({folder,store,snapshots,session});
      // Each item carries its content fingerprint (hash) and the decision for that exact content (review);
      // inbox lists outputs with no decision yet. Briefs and decisions are project-wide.
      // `reviews` is the recent-decisions list (capped); item.review and the inbox use the decisions for exactly
      // the displayed outputs, so an older decision never makes an approved output look unreviewed.
      const reviews=store.outputReviews(project.id);
      const inbox=await reviewInbox({folder,groups,lookup:pairs=>store.reviewsFor(project.id,pairs)});
      return send(200,{groups,preferred:store.preferredList(project.id,session.id),briefs:store.briefs(project.id),reviews,inbox,roles:referenceRoles,decisions:reviewDecisions});
    }
    if(req.method==='GET' && name==='/api/preferred-file'){
      const project=selectedProject(url.searchParams.get('project'));
      const row=store.preferredOne(project.id,Number(url.searchParams.get('id')));
      if(!row)throw issue(404,'Preferred copy not found.');
      await serveProjectFile(preferredDir,row.file,res,{download:url.searchParams.get('download')==='1'});
      return;
    }
    if(req.method==='GET' && name==='/api/search'){
      const q=String(url.searchParams.get('q')||'');
      if(q.length>200)throw issue(400,'Search for up to 200 characters.');
      return send(200,{results:store.search(q)});
    }
    if(req.method==='GET' && name==='/api/export'){
      const project=selectedProject(url.searchParams.get('project'));
      const session=projectSession(url.searchParams.get('id')||'',project);
      const messages=store.messages(session.id);
      const base=fileName(session.title);
      if(url.searchParams.get('format')==='zip'){
        const data=await conversationZip({project,session,messages});
        res.writeHead(200,{'Content-Type':'application/zip','Content-Length':data.length,'Content-Disposition':"attachment; filename=\"relay-export.zip\"; filename*=UTF-8''"+encodeURIComponent(base+'.zip')});
        res.end(data);return;
      }
      const data=Buffer.from(conversationMarkdown({project,session,messages}),'utf8');
      res.writeHead(200,{'Content-Type':'text/markdown; charset=utf-8','Content-Length':data.length,'Content-Disposition':"attachment; filename=\"relay-export.md\"; filename*=UTF-8''"+encodeURIComponent(base+'.md')});
      res.end(data);return;
    }
    if(req.method==='GET' && name==='/api/usage-diagnostics') {
      const days=Number(url.searchParams.get('days')||30);
      if(![7,30,90].includes(days))throw issue(400,'Invalid date range.');
      return send(200,store.usageDiagnostics(selectedProject(url.searchParams.get('project')).id,days));
    }
    if(req.method==='GET' && name==='/api/analytics') {
      const days=Number(url.searchParams.get('days')||30);
      if(![7,30,90].includes(days)) throw issue(400,'Invalid date range.');
      return send(200,store.analytics(days,selectedProject(url.searchParams.get('project')).id));
    }
    if(req.method==='POST' && name==='/api/agent-permission'){
      // Only Relay's own permission helper (permissions.mjs --mcp, started by Claude Code for one run):
      // loopback, no browser origin, and that run's token. Long-polls up to 25 s; the helper asks again
      // with the same tool_use_id, which returns the same request (never a second one).
      if(req.headers.origin||!/^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress||''))throw issue(403,'Local helper only.');
      const data=await body(req);
      const record=permissions.request(req.headers['x-relay-permission'],data);
      if(!record)throw issue(403,'This run can no longer ask for permission.');
      const settled=await permissions.wait(record.id,Math.min(25000,Math.max(0,Number(data.wait)||20000)));
      if(!settled||settled.state==='pending')return send(200,{id:record.id,state:'pending'});
      return send(200,{id:record.id,state:settled.state,result:toolResult(settled)});
    }
    if(req.method!=='POST') throw issue(404,'Page not found.');
    if(req.headers['x-relay-token']!==token) throw issue(403,'Refresh the app to reconnect.');
    if(name==='/api/permissions/answer'){
      // Your answer to one pending request: "allow" or "deny". Only the first answer counts (409 after).
      const data=await body(req);
      const project=selectedProject(data.project);
      const result=permissions.respond(String(data.id||''),data.decision,{project:project.id});
      if(!result.ok)throw issue(result.status,result.error);
      return send(200,{ok:true,permission:publicRecord(result.record)});
    }
    if(name==='/api/attachments'){
      // The file itself is the request body; the 140 KB JSON limit does not apply here.
      const project=selectedProject(url.searchParams.get('project'));
      res.setHeader('Connection','close');
      return send(201,await saveAttachment(folderPath(project.folder),url.searchParams.get('name')||'file',req,req.headers['content-length']));
    }
    const data=await body(req);
    if(name==='/api/phone-access')return send(200,await phone.change(data));
    if(name==='/api/phonebox'){
      if(data.action==='check')return send(200,await phoneboxCheckNow());
      if(typeof data.enabled!=='boolean')throw issue(400,'Choose on or off.');
      if(!desktopHost)throw issue(400,'In the browser version the Studio viewer sends the PhoneBox status; there is nothing to switch here.');
      store.saveSettings({...store.settings(),phoneboxFeed:data.enabled});
      syncPhoneboxFeed();
      return send(200,phoneboxView());
    }
    if(name==='/api/app-update'){
      if(!appUpdate)throw issue(404,'Updates are available in the installed Relay Desktop app.');
      if(data.action==='auto'){
        if(typeof data.enabled!=='boolean')throw issue(400,'Choose on or off.');
        store.saveSettings({...store.settings(),autoUpdate:data.enabled});
        return send(200,appUpdate.view());
      }
      if(data.action==='check'){
        await appUpdate.check();
        // Fetch what was found in the background; the panel shows its progress.
        if(appUpdate.view().phase==='available'&&!appUpdate.view().error)appUpdate.download().catch(()=>{});
        return send(200,appUpdate.view());
      }
      if(data.action==='download'){appUpdate.download().catch(()=>{});return send(200,appUpdate.view());}
      if(data.action==='install'){try{return send(200,appUpdate.install(data.when));}catch(error){throw issue(409,error.message);}}
      if(data.action==='cancel')return send(200,appUpdate.cancel());
      if(data.action==='flushed')return send(200,await appUpdate.flushed(data.ok===true,data.message));
      throw issue(400,'Unknown update action.');
    }
    if(name==='/api/agents/action'){
      if(!desktopHost)throw issue(404,'Desktop only.');
      if(data.cancel)return send(200,await agentLauncher.cancel(data.cancel));
      if(data.preview)return send(200,agentLauncher.preview(data.agent,data.action));
      return send(202,await agentLauncher.start(data));
    }
    if(name==='/api/desktop/application'){
      if(!desktopHost||!process.relayOpenApplication)throw issue(404,'Desktop only.');
      const project=selectedProject(data.project);
      if(typeof data.file!=='string'||!path.isAbsolute(data.file)||!data.file.toLowerCase().endsWith('.exe')||!fs.existsSync(data.file))throw issue(400,'Choose an existing absolute .exe path.');
      const file=fs.realpathSync(data.file),cwd=folderPath(project.folder),args=[cwd];
      const confirmation=createHash('sha256').update(JSON.stringify({file,cwd,args})).digest('hex');
      if(data.preview)return send(200,{file,cwd,args,confirmation});
      if(data.confirmation!==confirmation)throw issue(409,'Application changed. Review it again.');
      return send(202,await process.relayOpenApplication({file,cwd,args}));
    }
    if(relayImport){
      const project=selectedProject(decodeURIComponent(relayImport[1]));
      return send(200,data.preview===true?store.relayImportInfo(project,data.sourceFolder):store.importRelay(project,data.sourceFolder));
    }
    if(name==='/api/desktop/choose-folder'){
      // The native dialog is opened by the Rust host; the page never gets native access.
      if(!desktopHost||!process.relayChooseFolder)throw issue(404,'Desktop only.');
      if(choosingFolder)throw issue(409,'A folder dialog is already open.');
      choosingFolder=true;
      try{return send(200,{folder:await process.relayChooseFolder()});}
      catch(error){throw issue(500,error.message||'Relay could not open the folder dialog.');}
      finally{choosingFolder=false;}
    }
    if(name==='/api/desktop/close'){
      if(!desktopHost)throw issue(404,'Desktop only.');
      console.log('RELAY_DESKTOP_CLOSE_READY');return send(200,{ok:true});
    }
    if(name==='/api/desktop/state'){
      if(!desktopHost)throw issue(404,'Desktop only.');
      try{desktopState.save(data.changes);}catch(error){throw issue(400,error.message);}
      return send(200,{ok:true});
    }
    if(name==='/api/agents/setup'){
      let value;try{value=validateAgentPath(data.agent,data.path);}catch(error){throw issue(400,error.message);}
      store.saveSettings({...store.settings(),agentPaths:{...store.settings().agentPaths,[data.agent]:value}});
      return send(200,{agents:agentInventory().map(row=>({...row,guide:agentGuide(row.agent)}))});
    }
    if(name==='/api/agents/tools'){
      if(agentChecks.has('tools'))throw issue(409,'Tools are already being checked.');
      agentChecks.set('tools',true);
      try{return send(200,await checkTools());}finally{agentChecks.delete('tools');}
    }
    if(name==='/api/agents/check'){
      if(!['codex','claude'].includes(data.agent))throw issue(400,'Unknown agent.');
      if(agentChecks.has(data.agent))throw issue(409,'This agent is already being checked.');
      agentChecks.set(data.agent,true);
      try{return send(200,await checkAgent(data.agent));}finally{agentChecks.delete(data.agent);}
    }
    if(name==='/api/files-exist'){
      const project=selectedProject(data.project);
      const paths=Array.isArray(data.paths)?data.paths.filter(p=>typeof p==='string'&&p.length<=1000):[];
      return send(200,{found:await existing(project.folder,paths)});
    }
    if(name==='/api/attachments/remove'){
      const project=selectedProject(data.project);
      if(store.attachmentInUse(data.path))throw issue(409,'This file was already sent with a message, so it stays in the project.');
      await removeAttachment(folderPath(project.folder),data.path);
      return send(200,{ok:true});
    }
    if(name==='/api/undo'){
      const project=selectedProject(data.project);
      const task=projectTask(project,data.task);
      if(store.sharedChanges(task.id))throw issue(409,'Concurrent tasks shared these files. Review changes manually to avoid reverting another session.');
      const busyWith=folderBusy(project);
      if(busyWith)throw issue(409,busyWith.projectId===project.id?'A task is running in this project. Undo when it finishes, or stop it first.':'A task in project “'+(store.project(busyWith.projectId)?.name||'another project')+'” is running in this folder. Undo when it finishes, or stop it first.');
      if(data.path!=null&&(typeof data.path!=='string'||data.path.length>1000))throw issue(400,'Choose a file.');
      if(restoring)throw issue(409,'Another restore is in progress.');
      restoring=true;
      try{return send(200,await snapshots.restore(task.id,{redo:data.redo===true,force:data.force===true,file:data.path??null}));}
      finally{restoring=false;dispatch();}
    }
    if(name==='/api/profile'){
      const project=selectedProject(data.project);
      if(data.action==='detect')return send(200,await detectProfile(folderPath(project.folder)));
      if(data.action==='restore'){
        store.setRestore(project.id,data.value);
        // Measure now, so the Notebook can say whether automatic mode would cover this project.
        const m=await measureProject(folderPath(project.folder),true).catch(()=>null);
        return send(200,{ok:true,measured:m});
      }
      if(data.action==='measure')return send(200,{measured:await measureProject(folderPath(project.folder),true)});
      if(!data.profile||typeof data.profile!=='object')throw issue(400,'Profile missing.');
      store.saveProfile(project.id,data.profile);
      return send(200,{ok:true});
    }
    if(name==='/api/session/archive'){
      // Archive hides a session from the lists (its conversation stays); restore brings it back. Archiving
      // stops the session's running task and cancels its queued and waiting work.
      const project=selectedProject(data.project);
      const sessionId=projectSession(typeof data.session==='string'?data.session:'',project).id;
      if(typeof data.archived!=='boolean')throw issue(400,'Say whether to archive or restore the session.');
      const ids=store.sessionFamily(project.id,sessionId);
      const stopped=data.archived?await stopSessionWork(ids):0;
      const result=store.archiveSession(project.id,sessionId,data.archived);
      return send(200,{ok:true,archived:data.archived,stopped:stopped+result.stopped});
    }
    if(name==='/api/session/seen'){
      // The result of this finished task was on screen: its card leaves the Quest Board's Done column.
      const project=selectedProject(data.project);
      const sessionId=projectSession(typeof data.session==='string'?data.session:'',project).id;
      if(!Number.isSafeInteger(data.task))throw issue(400,'Choose a finished task.');
      store.markSeen(project.id,sessionId,data.task);
      return send(200,{ok:true});
    }
    if(name==='/api/session/rename'){
      // Archived sessions can be renamed too. The new title is kept: nothing renames a session afterwards.
      const project=selectedProject(data.project);
      const sessionId=projectSession(typeof data.session==='string'?data.session:'',project).id;
      return send(200,{ok:true,title:store.renameSession(project.id,sessionId,data.title)});
    }
    if(name==='/api/session/delete'){
      // Delete a session, its side chats and everything recorded for them. Project files are never touched;
      // today's spend keeps the session's usage. Its running task is stopped first.
      const project=selectedProject(data.project);
      const sessionId=projectSession(typeof data.session==='string'?data.session:'',project).id;
      const stopped=await stopSessionWork(store.sessionFamily(project.id,sessionId));
      const result=store.deleteSession(project.id,sessionId);
      // Relay's own saved copies of attached Claude sessions (never the original in Claude's folder).
      for(const file of result.archives)await fs.promises.unlink(file).catch(()=>{});
      return send(200,{ok:true,stopped:stopped+result.stopped});
    }
    if(name==='/api/todos'){
      const project=selectedProject(data.project);
      const sessionId=projectSession(typeof data.session==='string'?data.session:'',project).id;
      return send(200,{todos:store.updateTodo(sessionId,data)});
    }
    if(name==='/api/team'){
      // Team setup for an existing session: roles reach the agents on their next turn; a changed model
      // restarts that agent's running turn on the new model (partial work kept), like steering does.
      const project=selectedProject(data.project);
      const sessionId=projectSession(typeof data.session==='string'?data.session:'',project).id;
      return send(200,applyTeamSetup(store,queue.running,project.id,sessionId,data));
    }
    if(name==='/api/notes'){
      const project=selectedProject(data.project);
      store.saveNotes(project.id,data.text,notesLimit);
      return send(200,{ok:true});
    }
    if(name==='/api/preferred'){
      const project=selectedProject(data.project);
      if(data.action==='add'){
        const session=projectSession(data.id||'',project);
        if(typeof data.path!=='string'||data.path.length>1000)throw issue(400,'Choose a file.');
        const task=data.task==null?null:projectTask(project,data.task).id;
        return send(201,{id:await keepPreferred({folder:folderPath(project.folder),directory:preferredDir,store,projectId:project.id,session:session.id,task,source:cleanPath(data.path)})});
      }
      if(data.action==='remove'){
        if(!Number.isSafeInteger(data.preferred))throw issue(400,'Choose a preferred copy.');
        await dropPreferred({directory:preferredDir,store,projectId:project.id,id:data.preferred});return send(200,{ok:true});
      }
      throw issue(400,'Unknown action.');
    }
    if(name==='/api/pair/resolve'){
      // Build together: preview or save your resolution of a merge conflict. Saving writes nothing to your folder;
      // with continue, the task's Merge runs again (reviews are re-checked, then combined checks, then the copy).
      const project=selectedProject(data.project);
      if(!Number.isSafeInteger(data.root))throw issue(400,'Choose a task.');
      if(queue.running.some(j=>(j.root??j.id)===data.root))throw issue(409,'This task is still running. Stop it first.');
      const work=pairWorkOf(project,data.root);
      const detail=await mergeResolution.inspect(work);
      if(data.action==='preview')return send(200,{revision:detail.revision,files:mergeResolution.check(detail,data)});
      if(data.action!=='save')throw issue(400,'Unknown action.');
      const record=await mergeResolution.save(work,detail,data);
      store.savePairWork(data.root,'merge',{resolution:record});
      let recovery=null;
      if(data.continue===true){
        const last=store.tasks(store.task(data.root).session).filter(t=>(t.root??t.id)===data.root&&!t.side).at(-1);
        recovery=store.enqueueRecovery(project.id,last.id,'retry');dispatch();
      }
      return send(200,{ok:true,resolution:mergeResolution.summary(store.pairWork(data.root)),recovery});
    }
    if(name==='/api/connections'){
      const project=selectedProject(data.project);
      if(data.action==='add')return send(201,{id:store.addConnection(project.id,data)});
      if(data.action==='check'&&data.id==='phonebox'){
        if(desktopHost)throw issue(404,'In Relay Desktop, use Settings → PhoneBox status widget.');
        // PhoneBox's address: phoneboxUrl above.
        phoneboxCheck=await checkPhonebox(phoneboxUrl);return send(200,phoneboxCheck);
      }
      if(!Number.isSafeInteger(data.id))throw issue(400,'Choose a connection.');
      if(data.action==='update'){store.updateConnection(project.id,data.id,data);return send(200,{ok:true});}
      if(data.action==='remove'){if(!store.removeConnection(project.id,data.id))throw issue(404,'Connection not found.');return send(200,{ok:true});}
      if(data.action==='check'){
        const row=store.connection(project.id,data.id);
        if(!row)throw issue(404,'Connection not found.');
        const result=await checkConnection(row);
        if(row.kind==='folder')store.saveConnectionCheck(project.id,row.id,result.state,result.detail);
        return send(200,result);
      }
      throw issue(400,'Unknown action.');
    }
    if(name==='/api/references'){
      const project=selectedProject(data.project);
      if(data.action==='pin'){
        if(typeof data.path!=='string'||data.path.length>1000)throw issue(400,'Choose a file.');
        return send(201,await pinReference({folder:folderPath(project.folder),directory:referencesDir,store,projectId:project.id,source:cleanPath(data.path),title:data.title,note:data.note}));
      }
      if(typeof data.ref!=='string'||!data.ref)throw issue(400,'Choose a reference.');
      if(data.action==='describe'){
        const title=data.title==null?'':String(data.title),note=data.note==null?'':String(data.note);
        if(title.length>120||note.length>1000)throw issue(400,'Keep the title to 120 and the note to 1,000 characters.');
        if(!store.describeReference(project.id,data.ref,title.trim(),note.trim()))throw issue(404,'Reference not found.');return send(200,{ok:true});
      }
      if(data.action==='remove'){
        if(data.id!=null&&!Number.isSafeInteger(data.id))throw issue(400,'Choose a version.');
        await removeReference({directory:referencesDir,store,projectId:project.id,ref:data.ref,id:data.id??null});return send(200,{ok:true});
      }
      throw issue(400,'Unknown action.');
    }
    if(name==='/api/gallery/briefs'){
      const project=selectedProject(data.project);
      if(data.action==='add')return send(201,{id:store.addBrief(project.id,data)});
      if(!Number.isSafeInteger(data.id))throw issue(400,'Choose a brief.');
      if(data.action==='update'){store.updateBrief(project.id,data.id,data);return send(200,{ok:true});}
      if(data.action==='remove'){store.removeBrief(project.id,data.id);return send(200,{ok:true});}
      if(data.action==='reference')return send(200,{ok:true,...store.setBriefReference(project.id,data.id,data.ref??null,data.role??null,data.note,data.reference??null)});
      throw issue(400,'Unknown action.');
    }
    if(name==='/api/gallery/review'){
      // A decision on one output's exact content (its hash, from GET /api/gallery).
      const project=selectedProject(data.project);
      const task=data.task==null?null:projectTask(project,data.task).id;
      return send(201,{id:store.reviewOutput(project.id,{path:typeof data.path==='string'?cleanPath(data.path):data.path,hash:data.hash,decision:data.decision,text:data.note,brief:data.brief??null,task})});
    }
    if(name==='/api/side-chats'){
      const project=selectedProject(data.project);
      if(data.action==='create'){
        const parent=projectSession(data.session||'',project);
        const id=store.createSideChat({projectId:project.id,parent:parent.id,quote:data.quote??null,title:data.title});
        return send(201,{chat:store.sideChat(project.id,id)});
      }
      if(typeof data.chat!=='string'||!store.sideChat(project.id,data.chat))throw issue(404,'Side chat not found.');
      if(data.action==='draft'){store.saveSideChatDraft(project.id,data.chat,data.draft);return send(200,{ok:true});}
      if(data.action==='archive'||data.action==='restore'){store.archiveSideChat(project.id,data.chat,data.action==='archive');return send(200,{ok:true});}
      if(data.action==='ask'){
        // One agent, read-only, in the side chat's own session: nothing is added to the main conversation.
        if(!['codex','claude'].includes(data.agent))throw issue(400,'Choose Claude Code or Codex.');
        if(typeof data.text!=='string'||!data.text.trim()||data.text.length>24000)throw issue(400,'Enter a question of up to 24,000 characters.');
        const requestKey=data.requestKey??randomUUID();
        if(typeof requestKey!=='string'||!requestKey.length||requestKey.length>100)throw issue(400,'Invalid submission ID.');
        const text=store.sideChatPrompt(project.id,data.chat,data.text.trim(),requestKey);
        const result=store.enqueue({requestKey,sessionId:data.chat,projectId:project.id,text,mode:data.agent,access:'read',settings:currentSettings(),attachments:[],side:true});
        store.clearSideChatDraft(project.id,data.chat);
        dispatch();return send(202,result);
      }
      throw issue(400,'Unknown action.');
    }
    if(name==='/api/agent/wake'){
      const project=selectedProject(data.project);
      if(!agentIds.includes(data.agent)||!Number.isSafeInteger(data.detectedAt)||(data.task!=null&&!Number.isSafeInteger(data.task)))throw issue(400,'Choose an agent and its current limit.');
      if(data.task!=null){const t=projectTask(project,data.task);if(usesCopies(t))throw issue(409,copiesMessage);}
      const result=store.wakeAgent(project.id,data.agent,data.detectedAt,data.task);
      if(result.task)dispatch();
      return send(200,result);
    }
    if(name==='/api/agent-context/reset'){
      // Reset agent context: the agent's next turn in this session starts a fresh thread with the full conversation.
      const project=selectedProject(data.project);
      if(!['codex','claude'].includes(data.agent))throw issue(400,'Choose Codex or Claude context to reset.');
      const id=projectSession(typeof data.session==='string'?data.session:'',project).id;
      return send(200,{agentThreads:store.resetAgentThread(id,data.agent,'reset')});
    }
    if(name==='/api/limit-alert'){
      selectedProject(data.project);
      if(!agentIds.includes(data.agent))throw issue(400,'Choose an agent.');
      if(data.on!==false&&!alertSettings(currentSettings().alerts).topic)throw issue(400,'Set up phone alerts in Settings → Phone alerts first.');
      store.limitAlert(data.agent,data.on!==false);
      return send(200,{ok:true});
    }
    if(name==='/api/prompts'){
      const project=selectedProject(data.project);
      const fields={title:data.title,text:data.text,mode:data.mode||null};
      if(data.action==='add')return send(201,{id:store.addPrompt(project.id,fields,data.everywhere===true)});
      if(!Number.isSafeInteger(data.id))throw issue(400,'Choose a saved prompt.');
      if(data.action==='update'){store.updatePrompt(project.id,data.id,fields,data.everywhere===true);return send(200,{ok:true});}
      if(data.action==='remove'){if(!store.removePrompt(project.id,data.id))throw issue(404,'Saved prompt not found.');return send(200,{ok:true});}
      throw issue(400,'Unknown prompt action.');
    }
    if(name==='/api/alert-test'){
      const settings=checkAlertSettings(data.alerts);
      if(!settings.topic)throw issue(400,'Enter an alert topic first.');
      try{await sendAlert(settings,{title:'Relay: test alert',body:'Phone alerts from Relay are working.',tags:['bell']});}
      catch(error){throw issue(502,'The alert could not be sent: '+error.message);}
      return send(200,{ok:true});
    }
    if(name==='/api/hold'){
      // Pause or resume new starts (for a restart). Running tasks are never interrupted.
      holdStarts=data.hold===true;
      if(!startsHeld()){try{limitResets();}catch(error){console.error('Limit resets:',error.message);}dispatch();}
      return send(200,{ok:true,hold:startsHeld(),running:runningList().length});
    }
    if(name==='/api/restart'){
      const blocking=runningList();
      if(blocking.length)throw issue(409,(blocking.length===1?'A task is running':blocking.length+' tasks are running')+': '+blocking.map(b=>'“'+(b.title||'task')+'” in '+b.name).join('; ')+'. Restart when '+(blocking.length===1?'it finishes':'they finish')+', or stop '+(blocking.length===1?'it':'them')+' first.');
      send(202,{ok:true});
      restart();
      return;
    }
    if(name==='/api/projects/rename'){
      // Changes only the name shown in Relay; the folder stays the same.
      const project=selectedProject(data.project);
      return send(200,{project:store.renameProject(project.id,data.name)});
    }
    if(name==='/api/projects/delete'){
      // Removes the project and its conversations from Relay. Files in the project folder are never touched.
      // Refused while one of its tasks runs; queued and waiting work is cancelled by the delete.
      const project=selectedProject(data.project);
      if(queue.running.some(j=>j.projectId===project.id))throw issue(409,'A task in this project is running. Stop it first, or delete the project when it finishes.');
      const result=store.deleteProject(project.id);
      // Relay's own copies kept in its data folder (never anything in the project folder).
      for(const file of result.archives)await fs.promises.unlink(file).catch(()=>{});
      for(const file of result.files.preferred)await fs.promises.rm(path.join(preferredDir,file),{force:true}).catch(()=>{});
      for(const file of result.files.references)await fs.promises.rm(path.join(referencesDir,file),{force:true}).catch(()=>{});
      // The folder may be gone already; deleting the project must still work.
      try{measured.delete(folderPath(project.folder));}catch{}
      return send(200,{ok:true,sessions:result.sessions,project:result.project});
    }
    if(name==='/api/projects'){
      const name=typeof data.name==='string'?data.name.trim():'';
      const folder=typeof data.folder==='string'?data.folder.trim():'';
      if(!name || name.length>80)throw issue(400,'Enter a project name of up to 80 characters.');
      if(!path.isAbsolute(folder))throw issue(400,'Enter a full folder path.');
      if(data.createFolder===true && !fs.existsSync(folder)){
        try{fs.mkdirSync(folder,{recursive:true});}catch{throw issue(400,'Relay could not create that folder. Check the path and its permissions.');}
      }
      return send(201,store.createProject(name,folderPath(folder)));
    }
    if(name==='/api/claude-sessions'){
      const project=selectedProject(data.project);
      if(typeof data.requestKey!=='string'||!data.requestKey.length||data.requestKey.length>100)throw issue(400,'Invalid attachment request.');
      const previous=store.claudeAttachment(data.requestKey);
      if(previous){
        if(previous.project_id!==project.id)throw issue(409,'This attachment belongs to another project.');
        return send(200,{session:previous.session});
      }
      const source=await copyClaudeSession({key:data.key,directory:path.join(process.env.RELAY_DATA_DIR||path.join(root,'.relay'),'claude-imports')});
      try {
        const session=store.attachClaude(project.id,source,data.requestKey);
        if(store.claudeSession(session).archive!==source.archive)await fs.promises.unlink(source.archive);
        return send(201,{session});
      }catch(error){await fs.promises.unlink(source.archive).catch(()=>{});throw error;}
    }
    if(name==='/api/settings') {
      const rates={};
      for(const agent of ['codex','claude']){
        const rate=data.rates?.[agent];
        if(rate==null) rates[agent]=null;
        else {
          rates[agent]={};
          for(const key of ['input','read','write','output']) {
            if(!Number.isFinite(rate[key])||rate[key]<0||rate[key]>100000) throw issue(400,'Rates must be nonnegative numbers.');
            rates[agent][key]=rate[key];
          }
        }
      }
      const prior=currentSettings();
      const codexModel=modelChoice(data.codexModel??prior.codexModel)||defaultCodexModel;
      const claudeModel=modelChoice(data.claudeModel??prior.claudeModel);
      const discussionRounds=data.discussionRounds==null?(prior.discussionRounds??2):Number(data.discussionRounds);
      const collaborationRepairs=data.collaborationRepairs==null?(prior.collaborationRepairs??2):Number(data.collaborationRepairs);
      if(!Number.isInteger(collaborationRepairs)||collaborationRepairs<0||collaborationRepairs>5)throw issue(400,'Automatic repairs must be between 0 and 5.');
      if(![0,1,2].includes(discussionRounds))throw issue(400,'Discussion depth must be 0, 1 or 2 revision rounds.');
      const limits=data.limits===undefined?prior.limits:checkLimits(data.limits);
      const alerts=data.alerts===undefined?prior.alerts:checkAlertSettings(data.alerts);
      const idleMinutes=minutesSetting(data.idleMinutes,prior.idleMinutes,'The quiet-agent limit');
      const commandMinutes=minutesSetting(data.commandMinutes,prior.commandMinutes,'The silent command limit');
      if(commandMinutes<idleMinutes)throw issue(400,'The silent command limit should be at least as long as the quiet-agent limit.');
      const askQuestions=data.askQuestions===undefined?questionsEnabled(prior):data.askQuestions===true;
      const concurrency=data.concurrency==null?concurrencySetting(prior):Number(data.concurrency);
      if(![1,2,3,4].includes(concurrency))throw issue(400,'Tasks at the same time must be 1, 2, 3 or 4.');
      // Restart held tasks when a limit resets: off unless the user turns it on (it can spend while they're away).
      const autoResume=data.autoResume===undefined?prior.autoResume===true:data.autoResume===true;
      // Codex thread resume (docs/AGENT-THREADS.md): experimental, off unless the user turns it on.
      const codexThreadResume=data.codexThreadResume===undefined?prior.codexThreadResume===true:data.codexThreadResume===true;
      const claudeThreadResume=data.claudeThreadResume===undefined?prior.claudeThreadResume===true:data.claudeThreadResume===true;
      const compactContextTrial=data.compactContextTrial===undefined?prior.compactContextTrial===true:data.compactContextTrial===true;
      store.saveSettings({...prior,codexModel,claudeModel,codexOptions:cleanModelOptions(data.codexOptions??prior.codexOptions),claudeOptions:cleanModelOptions(data.claudeOptions??prior.claudeOptions),rates,discussionRounds,collaborationRepairs,limits,alerts,idleMinutes,commandMinutes,askQuestions,concurrency,autoResume,codexThreadResume,claudeThreadResume,compactContextTrial});
      try{limitResets();}catch(error){console.error('Limit resets:',error.message);}
      // A higher limit (or a removed daily limit) may let queued tasks start now.
      dispatch();return send(200,{ok:true});
    }
    if(name==='/api/run'){
      // A message written before Qwen was removed (still queued in the browser) runs on the matching current workflow.
      if(!modes.includes(data.mode)&&legacyModes[data.mode])data.mode=legacyModes[data.mode].mode;
      if(!modes.includes(data.mode)||typeof data.text!=='string'||data.text.length>24000) throw issue(400,'Choose an agent and enter a message of up to 24,000 characters.');
      if(!['full','project','read'].includes(data.access))throw issue(400,'Choose an access mode.');
      if(data.mode==='pair'&&data.access==='read'&&data.side!==true)throw issue(400,'Build together changes files: choose Project edits or Full access.');
      const project=selectedProject(data.project);
      if(data.id)projectSession(data.id,project);
      const folder=folderPath(project.folder);
      if(path.relative(folder,project.folder)!=='')throw issue(409,'The project folder now points to another location.');
      const attachments=await checkAttachments(folder,data.attachments);
      const text=data.text.trim()||(attachments.length?'See the attached file'+(attachments.length>1?'s':'')+'.':'');
      if(!text)throw issue(400,'Choose an agent and enter a message of up to 24,000 characters.');
      const requestKey=data.requestKey??randomUUID();
      if(typeof requestKey!=='string'||!requestKey.length||requestKey.length>100)throw issue(400,'Invalid submission ID.');
      // side: "Ask … now", a read-only question that runs next to the session's running task.
      // team: the Team setup chosen for a new session, saved with it by its first message.
      const result=store.enqueue({requestKey,sessionId:data.id,projectId:project.id,text,mode:data.mode,access:data.access,settings:currentSettings(),attachments,side:data.side===true,team:data.team??null,alongside:Array.isArray(data.alongside)?
        queue.running.filter(j=>!j.side&&j.projectId===project.id&&data.alongside.includes(j.id)).map(j=>j.id):null});
      dispatch();return send(202,result);
    }
    if(name==='/api/send-now'){
      const project=selectedProject(data.project),task=projectTask(project,data.task);
      const result=queue.sendNow(task,{extra:data.extra===true,dailyLimit:dailyLimitSet(currentSettings()),
        alongside:Array.isArray(data.alongside)?data.alongside.filter(Number.isSafeInteger):[]});
      if(result.blocked)throw issue(409,result.blocked);
      return send(result.started?202:200,result);
    }
    if(name==='/api/unqueue'){
      const project=selectedProject(data.project);
      if(!Number.isSafeInteger(data.task)||!store.cancelQueued(project.id,data.task))throw issue(409,'This message is no longer waiting.');
      return send(200,{ok:true});
    }
    if(name==='/api/recover'){
      const project=selectedProject(data.project);
      if(!Number.isSafeInteger(data.task)||!['retry','switch','continue','resume','limit'].includes(data.kind))throw issue(400,'Choose a task and a recovery action.');
      const recovering=store.task(data.task);
      if(recovering&&recovering.projectId===project.id&&usesCopies(recovering))throw issue(409,copiesMessage);
      // "Retry with model": an explicit model for this task's next attempt. Settings only affect new tasks.
      const result=store.enqueueRecovery(project.id,data.task,data.kind,data.agent,recoveryModel(data.model));
      dispatch();return send(202,result);
    }
    if(name==='/api/decisions'){
      const project=selectedProject(data.project);
      if(data.action==='add')return send(201,{id:store.addDecision(project.id,data.text,data.status??'accepted',data.source)});
      if(!Number.isSafeInteger(data.id))throw issue(400,'Choose a decision.');
      if(data.action==='update'){store.updateDecision(project.id,data.id,{text:data.text,status:data.status});return send(200,{ok:true});}
      if(data.action==='remove'){if(!store.removeDecision(project.id,data.id))throw issue(404,'Decision not found.');return send(200,{ok:true});}
      throw issue(400,'Unknown decision action.');
    }
    if(name==='/api/questions'){
      // The question wizard: save draft answers, or send all answers (or skip) and continue the asking stage.
      const project=selectedProject(data.project);
      if(typeof data.request!=='string'||data.request.length>100)throw issue(400,'Choose a question request.');
      if(data.action==='draft'){store.saveQuestionDraft(project.id,data.request,data.draft);return send(200,{ok:true});}
      if(!['answer','skip'].includes(data.action))throw issue(400,'Unknown question action.');
      const result=store.answerQuestions(project.id,data.request,{answers:data.answers,skip:data.action==='skip',model:recoveryModel(data.model)});
      dispatch();return send(result.duplicate?200:202,result);
    }
    if(name==='/api/pause'){
      projectSession(data.id,selectedProject(data.project));
      const active=queue.find(data.task);
      if(!active||active.session!==data.id||active.ctrl.signal.aborted)throw issue(409,'This task has already ended.');
      // Toggle: the task pauses after its current stage; asking again before then cancels the pause.
      active.pauseRequested=data.pause!==false;return send(200,{ok:true,pausing:active.pauseRequested});
    }
    if(name==='/api/direction'&&data.action==='intervene'){
      const project=selectedProject(data.project);
      projectSession(data.id,project);
      const active=queue.find(data.task);
      if(!active||active.session!==data.id||active.side||active.ctrl.signal.aborted||
        !store.lineage(active.id).some(m=>m.id===data.message&&m.stage==='Direction'&&!m.delivered))
        throw issue(409,'This follow-up is no longer waiting on the running task.');
      return send(200,{steering:active.steer?.()===true});
    }
    if(name==='/api/direction'&&data.action==='ask'){
      // Ask a waiting follow-up now, as a side question to one agent, instead of at the task's next turn.
      const project=selectedProject(data.project);
      projectSession(data.id,project);
      if(!Number.isSafeInteger(data.message)||!['codex','claude'].includes(data.agent))throw issue(400,'Choose a message and an agent.');
      const result=store.askDirection(project.id,data.id,data.message,data.agent,currentSettings());
      dispatch();return send(202,result);
    }
    if(name==='/api/direction'&&['edit','withdraw'].includes(data.action)){
      // Edit or withdraw a follow-up until an agent turn takes it.
      const project=selectedProject(data.project);
      projectSession(data.id,project);
      if(!Number.isSafeInteger(data.message))throw issue(400,'Choose a message.');
      if(data.action==='edit')store.editDirection(data.id,data.message,data.text);
      else store.withdrawDirection(data.id,data.message);
      return send(200,{ok:true});
    }
    if(name==='/api/direction'){
      const project=selectedProject(data.project);
      projectSession(data.id,project);
      if(!Number.isSafeInteger(data.task))throw issue(400,'Choose a task.');
      const attachments=await checkAttachments(folderPath(project.folder),data.attachments);
      const text=typeof data.text==='string'&&data.text.trim()?data.text:attachments.length?'See the attached file'+(attachments.length>1?'s':'')+'.':'';
      const requestKey=data.requestKey??randomUUID();
      if(typeof requestKey!=='string'||!requestKey.length||requestKey.length>100)throw issue(400,'Invalid submission ID.');
      if(queue.find(data.task)?.acceptingMessages===false)throw issue(409,'This task is finishing. Your message is still in the composer; send it again once the task finishes.');
      const message=store.addDirection(project.id,data.id,data.task,text,attachments,requestKey);
      const active=queue.find(data.task);
      const urgent=data.immediate===true || active?.mode==='collaborate' && /^\s*(?:stop\b|wait\b|cancel\b|no[,!\s]|actually\b|correction\b|don't\b|do not\b)/i.test(text);
      // Retrying an acknowledged direction must not interrupt a later turn.
      const steering=urgent && !!active && !active.ctrl.signal.aborted &&
        store.lineage(active.id).some(m=>m.id===message&&!m.delivered) && active.steer?.()===true;
      const resumed=!active?store.continueCollaboration(project.id,data.task,message):null;
      if(resumed)dispatch();
      return send(201,{ok:true,message,steering,resumed});
    }
    if(name==='/api/lane/stop'){
      // Build together: stop one agent's part of the running stage; the other agent keeps going.
      projectSession(data.id,selectedProject(data.project));
      const active=queue.find(data.task);
      const lane=active?.lanes?.[data.agent];
      if(!active||active.session!==data.id||!lane||lane.state!=='running')throw issue(409,'That agent is not running in this task.');
      lane.ctrl.abort();return send(200,{ok:true});
    }
    if(name==='/api/pair/discard'){
      // Remove a Build together task's separate copies (worktrees, branches, baseline ref).
      const project=selectedProject(data.project);
      if(!Number.isSafeInteger(data.root))throw issue(400,'Choose a task.');
      const root=store.task(data.root);
      if(!root||root.projectId!==project.id)throw issue(404,'Task not found in this project.');
      if(queue.running.some(j=>(j.root??j.id)===data.root))throw issue(409,'This task is still running. Stop it first.');
      const work=store.pairWork(data.root);
      if(work.base?.shared)throw issue(409,'This task worked directly in your folder: it has no separate copies to discard.');
      if(!work.base?.top)throw issue(409,'This task has no separate copies.');
      const removed=await discardCopies(work.base.top,data.root);
      store.savePairWork(data.root,'base',{discarded:Date.now()});
      return send(200,{ok:true,removed});
    }
    if(name==='/api/stop') {
      projectSession(data.id,selectedProject(data.project));
      const active=queue.find(data.task);
      // A task waiting for a usage limit isn't running: stopping it means it won't resume by itself.
      if(!active&&Number.isSafeInteger(data.task)&&store.stopWaiting(selectedProject(data.project).id,data.task))return send(200,{ok:true,waiting:true});
      if(!active||active.session!==data.id) throw issue(409,'This task has already ended.');
      active.ctrl.abort();return send(200,{ok:true});
    }
    throw issue(404,'Page not found.');
  } catch(e){if(!e.status)console.error(e.message);send(e.status||500,{error:e.status?e.message:'Relay could not complete the request. Check the server window.',...(e.status&&Array.isArray(e.conflicts)?{conflicts:e.conflicts}:{})});}
});
const openBrowser=()=>spawn('explorer.exe',[base],{windowsHide:true,stdio:'ignore'}).unref();
let attempts=0;
server.on('error',async e=>{
  // After an in-app restart the previous process may still be releasing the port.
  if(e.code==='EADDRINUSE'&&process.env.RELAY_RESTARTING==='1'&&attempts++<40){setTimeout(()=>server.listen(port,'127.0.0.1'),250);return;}
  if(e.code==='EADDRINUSE'&&process.argv.includes('--open')){
    try{const s=await (await fetch(base+'/api/state')).json();if(s.app==='Relay'){openBrowser();return;}}catch{}
  }
  console.error(e.message);process.exitCode=1;
  // The desktop bootstrap owns an open stdin pipe; a failed bind must not wait on it.
  if(desktopHost)process.exit(1);
});
server.listen(port,'127.0.0.1',()=>{
  // Port zero is assigned atomically by the OS. Initialize host/origin checks before serving.
  port=server.address().port;base='http://127.0.0.1:'+port;
  hosts.clear();hosts.add('127.0.0.1:'+port);hosts.add('localhost:'+port);
  store=openStore(process.env.RELAY_DATA_DIR||path.join(root,'.relay'),desktopHost?folderPath(process.env.RELAY_INITIAL_PROJECT):root);
  configureAgentPaths(()=>store.settings().agentPaths||{});
  const dataDir=process.env.RELAY_DATA_DIR||path.join(root,'.relay');
  snapshots=createSnapshots(dataDir,store);
  permissions=createPermissions(store,{url:base+'/api/agent-permission',waitMs:permissionWaitMs});
  preferredDir=path.join(dataDir,'preferred');
  referencesDir=path.join(dataDir,'references');
  setInterval(()=>{try{resetAlerts();}catch(error){console.error('Reset alerts:',error.message);}try{limitResets();}catch(error){console.error('Limit resets:',error.message);}},30000).unref();resetAlerts();
  snapshots.recover().then(()=>snapshots.clean()).catch(error=>console.error('Restore points:',error.message));
  queue=createQueue(store,executeJob,afterTask,{limit:taskSlots,held:()=>restoring||startsHeld(),sideLimit:sideSlots});dispatch();
  // A reset that arrived while Relay was closed (only with automatic restart turned on).
  try{limitResets();}catch(error){console.error('Limit resets:',error.message);}
  console.log('Relay studio is running at '+base);
  syncPhoneboxFeed();
  if(desktopHost&&process.relayUpdater&&process.env.RELAY_APP_VERSION){
    const version=process.env.RELAY_APP_VERSION;
    try{settleUpdate(dataDir,version);}catch(error){console.error('Update record:',error.message);}
    appUpdate=createAppUpdate({host:process.relayUpdater,version,dataDir,auto:autoUpdateOn,
      busy:()=>({running:queue.running.length,queued:store.queuedCount()}),
      hold:{set:value=>{updateHold=value;if(!startsHeld()){try{limitResets();}catch{}dispatch();}}}});
    appUpdate.start();
  }
  if(desktopHost){
    const stopStudio=startDesktopStudio({root,dataDir:process.env.RELAY_DATA_DIR,projects:store.projects().map(p=>p.folder),port,boot});
    process.once('exit',stopStudio);
  }
  if(!desktopHost && (port===4317 || process.env.STUDIO_WIDGET_PORT)){
    const widget=spawn(process.execPath,[path.join(root,'studio-widget.mjs')],{
      cwd:root,detached:true,windowsHide:true,stdio:'ignore',env:{...process.env,RELAY_WIDGET_BOOT:boot}
    });
    widget.on('error',error=>console.error('Studio viewer:',error.message));
    widget.unref();
  }
  const phoneAddress=process.argv.find(arg=>arg.startsWith('--phone='))?.slice(8)??store.phonePairing()?.address;
  phone=createPhoneAccess(store,(req,res)=>server.emit('request',req,res),desktopHost?{}:{legacyAddress:phoneAddress,legacyPort:port});
  phone.restore();
  if(desktopHost)process.emit('relay:ready',{port,url:base,boot});
  else if(process.argv.includes('--open'))openBrowser();
});
function shutdown(){appUpdate?.stop();syncAdvertise(false);queue?.close();phone?.close();server.close();server.closeIdleConnections();if(!queue?.running.length)process.exit(0);setTimeout(()=>process.exit(0),2500).unref();}
// Restart in place: Start Relay.cmd relaunches when Relay exits with code 75. Started any other way,
// Relay opens a replacement in a new window. The page notices the new instance and reloads.
function restart(){
  queue.close();
  setTimeout(()=>{
    phone?.close();server.close();server.closeAllConnections();
    try{store.close();}catch{}
    if(supervised)process.exit(75);
    const args=process.argv.slice(2).filter(arg=>arg!=='--open');
    const env={...process.env,RELAY_RESTARTING:'1'};
    if(process.platform==='win32'){
      const q=value=>'"'+String(value).replace(/"/g,'')+'"';
      spawn(process.env.ComSpec||'cmd.exe',['/d','/c','start',q('Relay'),'/d',q(root),q(process.execPath),q(path.join(root,'server.mjs')),...args.map(q)],
        {detached:true,stdio:'ignore',windowsHide:true,windowsVerbatimArguments:true,env}).unref();
    }else spawn(process.execPath,[path.join(root,'server.mjs'),...args],{detached:true,stdio:'ignore',env}).unref();
    setTimeout(()=>process.exit(0),300);
  },300);
}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
