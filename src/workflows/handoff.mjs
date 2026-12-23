import { createHash } from 'node:crypto';
import {trialEligible,trialPolicy,selectContext,openContextArchive} from '../agents/context-trial.mjs';
import { measuredCalls } from '../core/metrics.mjs';
import { briefProblems, buildPrompt, route, routes, runAgent, stageAccess, stageInstruction, stageProblems, objections, verdict, timeoutsFrom, childTracking, projectContext, teamLines, codexWindowsSandbox, defaultCodexModel } from '../agents/agents.mjs';
import { configKey, unseen, fileFingerprint, fileChanges, changeBriefing, usageDelta, threadContext, tooLarge, freshReasons, threadLogSize, compactedSince } from '../agents/agent-threads.mjs';
import { absoluteAttachment } from '../projects/project-files.mjs';
import { requestsCodex, assignments } from '../../public/routes.js';
import { readQuestions, questionsEnabled, questionsMarkdown, questionsVersion } from './questions.mjs';
import { runPairStage, pairInstruction } from './pair.mjs';
import { runCollaboration } from './collaboration.mjs';

const providers = {codex:runAgent, claude:runAgent};
const names = {codex:'Codex',claude:'Claude Code'};
// 'assign' is Build together's Decide: without a usable relay-assignments block nothing would be built.
const structuredRoles = ['understand','challenge','revise','decide','assign','verify'];
// Re-deciding after new user direction is bounded so direction cannot loop a task forever.
const maxRedecides = 2;

// Context for the first stage of a recovery attempt: what happened before, and what to check.
function recoveryNote(store, job, index, access) {
  if (job.kind === 'new' || !job.kind || index !== (job.start_step || 0)) return '';
  const stages = routes[job.mode].stages;
  if (job.kind === 'continue') {
    const skipped = stages[index - 1];
    return 'Recovery: the previous stage (' + skipped.stage + ' by ' + names[skipped.agent] + ') did not finish. The user chose to continue from here with the work that is available. Note anything that is missing because of it.';
  }
  if (job.kind === 'answer') {
    const asked = store.lastAttempt(job.id, index);
    const lines = ['You asked the user questions at this stage (' + stages[index].stage + ') and Relay paused it. Their reply is the latest message the user added to this task, below. Complete the stage now using it, and produce the stage’s full output. Earlier completed stages are in the conversation; do not redo them.'];
    if (access !== 'read') lines.push('Inspect the current state of the relevant files before changing anything.');
    if (asked?.text?.trim()) lines.push('What you wrote before asking:', asked.text.slice(-6000));
    return lines.join('\n');
  }
  if (job.kind === 'limit') {
    const waited = names[stages[index].agent] || stages[index].agent;
    const lines = ['Relay held this stage (' + stages[index].stage + ') before it started, because ' + waited + ' had reached a usage limit, and has now resumed it after the expected reset. Nothing from this stage ran before. Earlier stages are in the conversation; do not redo them. Check for any direction the user added while it waited.'];
    if (access !== 'read') lines.push('Inspect the current state of the relevant files before changing anything.');
    return lines.join('\n');
  }
  if (job.kind === 'resume') {
    const lines = ['The user paused this task after the previous stage and has now resumed it at ' + stages[index].stage + '. Earlier stages are in the conversation; do not redo them. Check for any direction the user added while it was paused.'];
    if (access !== 'read') lines.push('Inspect the current state of the relevant files before changing anything.');
    return lines.join('\n');
  }
  const previous = store.lastAttempt(job.id, index);
  // A Build together decision that assigned no usable work: say why it is being decided again.
  if (stages[index].role === 'assign' && previous?.state === 'done') {
    const a = assignments(previous.text);
    if (!a.value || a.problem) return 'Recovery: the previous decision at this stage could not be built because ' + (a.found ? 'its relay-assignments block ' + a.problem : 'it had no fenced relay-assignments block') + '. Earlier attempts of this task may already have changed files: inspect the current state of the relevant files, keep changes that are already in place, and account for them in the new assignments. Decide again from the investigations and any direction the user added. Assign each agent the files it will change (null for an agent that only reviews). If the request does not say what to change, ask the user instead of assigning work.';
  }
  const lines = ['Recovery: this stage (' + stages[index].stage + ') is being ' + (job.kind === 'switch' ? 'reassigned to you' : 'retried') + ' after the previous attempt ' + (previous?.state || 'failed') + (previous?.detail ? ' (' + previous.detail + ')' : '') + '. Earlier completed stages are in the conversation; do not redo them.'];
  if (access !== 'read') lines.push('Files may already have been changed by the previous attempt. Inspect the current state of the relevant files before continuing, and do not repeat changes that are already in place.');
  if (previous?.text?.trim()) lines.push('Partial output from the previous attempt:', previous.text.slice(-6000));
  return lines.join('\n');
}

const done = m => m.state === 'done';
// Activity lines show paths inside the project relative to it ("src/app.js" rather than "D:\…\src\app.js").
export function projectRelative(text, folder) {
  const root = String(folder || '').replace(/[\\/]+$/, '');
  if (!root) return text;
  const pattern = new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\|\//g, '[\\\\/]') + '[\\\\/]', 'gi');
  return String(text).replace(pattern, '');
}
const roleAt = (stages, m) => stages[m.step]?.role;

// Why a conditional stage does not need to run, or null when it should run.
// Conditions read the persisted stage outputs, so they give the same answer after a restart or recovery.
// Discussion round a conditional stage belongs to: Revise and the Re-challenge after it are round 1, and so on.
export function roundOf(stages, index) {
  return stages.slice(0, index + 1).filter(s => s.role === 'revise').length;
}
export function skipReason(stages, lineage, index, rounds = 2) {
  const stage = stages[index];
  const before = lineage.filter(m => m.step != null && done(m));
  if(stage.when==='consult-request'){
    const answer=before.filter(m=>m.step===0&&m.author==='claude').at(-1);
    return requestsCodex(answer?.text)?null:'Claude did not request a Codex consultation';
  }
  if(stage.when==='consult-answer')return before.some(m=>m.step===index-1&&m.author==='codex')?null:'No completed Codex consultation';
  if (stage.when === 'objections') {
    if (roundOf(stages, index) > rounds) return 'Discussion round limit reached';
    const challenge = before.filter(m => roleAt(stages, m) === 'challenge').at(-1);
    const open = challenge ? objections(challenge.text) : null;
    return open?.length ? null : 'No open objections';
  }
  if (stage.when === 'changes') {
    const check = before.filter(m => roleAt(stages, m) === 'verify').at(-1);
    const result = check ? verdict(check.text) : null;
    return result === 'changes' ? null : result === 'pass' ? 'Verification passed' : 'No changes requested';
  }
  if (stage.when === 'repaired') {
    const repair = lineage.filter(m => m.step === index - 1).at(-1);
    return repair && done(repair) ? null : 'Nothing was repaired';
  }
  return null;
}

// Files changed and commands run by the building stages of this task (all attempts).
function buildEvidence(stages, lineage) {
  const files = new Set(), checks = [];
  for (const m of lineage) {
    if (!['build','repair'].includes(roleAt(stages, m)) && stages[m.step]?.deliverable !== 'result') continue;
    for (const f of m.files || []) files.add(f);
    for (const c of m.checks || []) checks.push(c);
  }
  return {files:[...files], checks};
}

// Revision rounds allowed while objections remain (Settings → Discussion depth). Default 2, the route's maximum.
export function discussionRounds(settings) {
  const n = settings?.discussionRounds == null ? 2 : Number(settings.discussionRounds);
  return Number.isInteger(n) && n >= 0 && n <= 2 ? n : 2;
}

// Save a session's Team setup (POST /api/team). Roles reach the agents on their next turn. A changed model
// updates the session's running task and restarts that agent's running turn on it, keeping partial work.
export function applyTeamSetup(store, running, projectId, sessionId, input) {
  const {team, changed} = store.saveSessionTeam(projectId, sessionId, input);
  const job = running.find(j => !j.side && j.session === sessionId && !j.ctrl.signal.aborted);
  let applied = 'next-turn';
  if (job && changed.length) {
    const saved = store.task(job.id)?.settings;
    if (saved) job.settings = {...job.settings, ...JSON.parse(saved)};
    if (job.restart?.(changed)) applied = 'restarted';
  }
  return {team, applied, changed};
}

export async function runTask(store, job, adapters=providers) {
  if(job.mode==='collaborate'&&!job.collaborationTurn)return runCollaboration(store,job,adapters,runTask);
  const session=store.session(job.session);
  if(store.claudeSession?.(job.session) && (!['claude','continued','consult','direct'].includes(job.mode)||job.override))
    throw new Error('Choose Ask Claude or Consult Codex for this saved conversation.');
  const sequence=route(job.mode);
  const stages=routes[job.mode]?.stages||[];
  const decisions=store.decisions && session.project_id ? store.decisions(session.project_id) : [];
  const notes=store.notes && session.project_id ? store.notes(session.project_id).text : '';
  const profile=store.profile && session.project_id ? store.profile(session.project_id).data : {};
  const requested=job.access ?? (job.edits?'project':'read');
  const decideAt=stages.findIndex(s=>s.role==='decide'||s.role==='assign');
  // Tasks always have an id in the queue; direct calls without one see only this run's messages.
  const lineageOf=()=>job.id!=null&&store.lineage ? store.lineage(job.id) : store.messages(job.session).filter(m=>m.task!=null&&m.task===job.id);
  let index=job.start_step||0, redirected=false;
  const included=new Set();
  let followingUp=false,turns=0;
  while (index<sequence.length) {
    if (job.ctrl.signal.aborted) return 'stopped';
    // Pause takes effect between stages, so no stage is cut off halfway.
    if (job.pauseRequested) return 'paused';
    // Spending limits (Settings) are checked between stages; with "pause" the task waits for the user.
    const limit=job.checkLimits?.();
    if (limit?.pause) { store.noteTask?.(job.id,limit.note); return 'paused'; }
    let lineage=lineageOf();
    // New user direction after the decision invalidates it: decide again before dependent work continues.
    redirected=false;
    if (decideAt>=0 && index>decideAt) {
      const decided=lineage.filter(m=>m.step===decideAt&&done(m));
      const last=decided.at(-1);
      // Answers to an agent's own questions go back to that agent; they are not a change of direction.
      // Only a message sent through the answer form counts (`answers`: its submission names the one question
      // request it answers). Any other direction, including direction typed while a Build together lane waits
      // on its questions, may change the scope, so the decision is made again (with those questions shown).
      if (last && decided.length<=maxRedecides && lineage.some(m=>m.stage==='Direction'&&m.id>last.id&&!m.answers)) { index=decideAt; redirected=true; }
    }
    const stage=stages[index];
    const agent=job.override?.step===index ? job.override.agent : sequence[index];
    if (stage.when) {
      const reason=skipReason(stages,lineage,index,discussionRounds(job.settings));
      if (reason) { store.skipStage(job.session,agent,job.mode,stage.stage,job.id??null,index,reason); index++; continue; }
    }
    // Build together: both agents at once (one lane each), or the final Check run by Relay.
    if (!job.collaborationTurn&&(stage.parallel || stage.role==='integrate')) {
      job.step=index;job.stepStarted=Date.now();job.phase='Starting';job.agent=stage.parallel?stage.parallel[0]:'relay';
      const result=await runPairStage(store,job,{session,stages,index,lineage,decisions,notes,profile,adapters,requested});
      if(result==='steered')continue;
      if(result!=='next')return result;
      index++;
      continue;
    }
    job.agent=agent;
    job.step=index;
    job.stepStarted=Date.now();
    job.phase='Starting';
    const access=stageAccess(job.mode,index,requested);
    const edits=access!=='read';
    const rates=job.settings.rates[agent] || null;
    // A usage limit recorded for this agent and model (in any project) holds the turn: it would fail.
    // The first turn of a retry, resume or answer the user asked for always runs. Resuming after a
    // limit (kind 'limit', by you or automatically) is not that: its turn checks the limit like any other.
    const configured={codex:job.settings.codexModel,claude:job.settings.claudeModel}[agent];
    const held=job.turnBlocked?.(agent,configured,{explicit:turns===0&&!!job.kind&&!['new','limit'].includes(job.kind)});
    if(held){
      const text=typeof held==='string'?held:held.text;
      const blocked=store.startAgent(job.session,agent,job.mode,edits,rates,access,stage.stage,job.id??null,index);
      // 'held': the turn never started (not a failure). Shown as “Not started”, not counted as an attempt.
      store.finish(blocked,'held','',text);
      // Nothing of this turn ran, so the task waits for the reset with its stage and earlier work kept.
      if(typeof held==='object'&&job.id!=null&&store.holdTask){
        store.holdTask(job.id,{agent,model:configured||null,resetAt:held.resetAt??null,stage:stage.stage,step:index,since:Date.now()});
        return 'waiting_limit';
      }
      return 'error';
    }
    turns++;
    // Opt-in native sessions. Codex is conversation-scoped; Claude's collaboration trial is task-scoped.
    // Plan before reading the inbox because fingerprinting is asynchronous. Imported Claude sessions
    // keep their existing continuation path; side questions never reuse a working session.
    let thread=null;
    const nativeResume=agent==='codex'?store.settings?.()?.codexThreadResume===true
      :job.collaborationTurn&&access==='full'&&store.settings?.()?.claudeThreadResume===true;
    if(nativeResume&&!job.side&&!store.claudeSession?.(job.session)&&store.agentThread){
      const row=store.agentThread(job.session,agent);
      // Claude's trial stays within one task lineage, never an unrelated task or access boundary.
      const config=configKey({folder:session.folder,access,model:configured||(agent==='codex'?defaultCodexModel:'sonnet'),sandbox:access==='full'?'':codexWindowsSandbox()})
        +JSON.stringify(job.settings[agent+'Options']||{})+(agent==='claude'?JSON.stringify(['task',job.root??job.id]):'');
      const reason=row?.thread?(row.config!==config?'config':tooLarge(row)?'size':null):row?.last_reset||null;
      const resumed=!!row?.thread&&!reason;
      const team=store.sessionTeam?.(job.session)??null;
      const head=createHash('sha1').update(JSON.stringify([projectContext(decisions,notes,profile),teamLines(team,agent)])).digest('base64');
      thread={id:resumed?row.thread:null,resumed,reason,config,head,row,base:resumed?row.totals:null,totals:resumed?row.totals:null,
        turns:(resumed?row.turns:0)+1,lastReset:resumed?row.last_reset:reason,
        briefing:resumed?changeBriefing(fileChanges(row.files,await fileFingerprint(session.folder).catch(()=>null))):null,headChanged:resumed&&row.head!==head,
        // Where Codex's session file ended when this turn began: a compaction is looked for only after it.
        logStart:resumed&&agent==='codex'?await threadLogSize(row.thread).catch(()=>null):0};
      job.ctrl.signal.throwIfAborted();
    }
    // Read this turn's inbox and its attachments. Reading attachments is asynchronous, so a follow-up
    // can be edited, withdrawn or added meanwhile: re-read afterwards and rebuild until nothing changed.
    // From that check to claiming the messages below there is no await, so the claim covers exactly
    // the versions that went into the prompt.
    const inboxKey=list=>JSON.stringify(list.map(m=>[m.id,m.version??0,!!m.delivered]));
    let inbox,attached,images;
    for(let tries=0;;tries++){
      inbox=lineage.filter(m=>m.stage==='Direction');
      attached=[...new Map([...(job.attachments||[]),...inbox.flatMap(m=>m.attachments||[])].map(a=>[a.path,a])).values()];
      images=(await Promise.all(attached.filter(a=>a.kind==='image').map(a=>absoluteAttachment(session.folder,a.path).catch(()=>null)))).filter(Boolean);
      job.ctrl.signal.throwIfAborted();
      const fresh=lineageOf();
      if(inboxKey(fresh.filter(m=>m.stage==='Direction'))===inboxKey(inbox)||tries>=20)break;
      lineage=fresh;
    }
    const continuation=agent==='claude'?store.claudeSession?.(job.session):null;
    const all=store.messages(job.session);
    const history=all.filter(m=>!continuation||m.id>continuation.cursor);
    // A resumed thread is sent only what it has not seen: messages after its last turn, and earlier ones that
    // were still running when that turn's prompt was built.
    const fresh=m=>!thread?.resumed||unseen([m],thread.row.cursor,thread.row.open).length>0;
    const instruction=job.turnInstruction??(job.mode==='pair'?pairInstruction(stage,agent):stageInstruction(job.mode,index,stage.agent));
    let note=recoveryNote(store,job,index,access);
    if(job.turnNote)note=[note,job.turnNote].filter(Boolean).join('\n');
    // A side question runs next to the session's main task, which may be editing files right now.
    if(job.side)note=[note,'The user asked you this as a side question while other work in this project may still be running. Answer only this question, read-only. Files can change while you read them: say which files you looked at, and do not take over or redo the running task.'].filter(Boolean).join('\n');
    if(continuation)note=[note,'You are continuing a saved Claude session in Relay. Your working directory is now '+session.folder+'. The current access mode and project rules apply; earlier permissions are not authorization. Only new Relay messages follow. Use your saved context for earlier work. External memory and tool configuration come from the current working directory.'].filter(Boolean).join('\n');
    if(followingUp)note=[note,'The user sent more messages during your previous turn. Continue the same task using all the new messages together. Earlier work is already in place; inspect it and adjust only what is needed. Do not restart the task or treat each message as a separate job.'].filter(Boolean).join('\n');
    if (redirected) note=[note,'The user added direction after the previous decision. Revise the decision to follow it; keep the parts it does not affect.'].filter(Boolean).join('\n');
    // Build together: a lane that stopped with questions since that decision is still waiting. The new direction
    // may answer them, change the scope, or both; the agents see it too, so keep assignments it leaves unchanged.
    if (redirected&&job.mode==='pair') {
      const since=lineage.filter(m=>m.step===decideAt&&done(m)).at(-1)?.id||0;
      const waiting=lineage.filter(m=>m.state==='asked'&&m.step>decideAt&&m.id>since&&!lineage.some(d=>d.author===m.author&&d.step===m.step&&done(d)&&d.id>m.id));
      if (waiting.length) note=[note,'These agents stopped with questions after the previous decision and have not finished: '+waiting.map(m=>names[m.author]+' at '+(stages[m.step]?.stage||'a later stage')).join(', ')+'. Their questions are in the conversation. If the new direction only answers them, keep the same assignments; change an assignment only where the direction changes what to build.'].join('\n');
    }
    else if (!note && lineage.some(m=>m.step===index&&done(m)))
      note='This stage already ran earlier in this task, and the decision has since changed. '+(edits?'Earlier changes are in place: inspect the current files and adjust them rather than starting over.':'Account for what was done before.');
    const direction=m=>m.text+(m.attachments?.length?'\n  (attached: '+m.attachments.map(a=>a.path).join(', ')+')':'');
    const allDirections=inbox.filter(m=>!continuation||m.id>continuation.cursor).map(direction);
    const directions=inbox.filter(m=>(!continuation||m.id>continuation.cursor)&&fresh(m)).map(direction);
    const evidence=stage.role==='verify'||job.collaborationTurn ? buildEvidence(stages,lineage) : null;
    // One question round per run of a stage: rounds asked since this stage last completed count against it.
    const lastDone=lineage.filter(m=>m.step===index&&done(m)).at(-1)?.id||0;
    const asked=job.id!=null&&store.questionRounds ? store.questionRounds(job.id,index).filter(m=>m>lastDone).length : 0;
    // Settings → "Agents may ask questions". While off, nobody is invited to ask, but replies are still
    // read for a question block (a saved Claude session may remember the format) and any request pauses.
    const tracked=job.id!=null&&!!store.askQuestions;
    const questionsOn=tracked&&(job.collaborationTurn||questionsEnabled(store.settings?.()));
    const canAsk=questionsOn&&(job.collaborationTurn||asked<1);
    const remembers=!!continuation&&continuation.protocol===questionsVersion;
    // A saved Claude session keeps the format it was given, so later turns only carry a one-line reminder.
    const questions=!tracked?null:job.collaborationTurn?'collaborate':!questionsOn?(remembers?'off':null):!canAsk?'none':remembers?'brief':'full';
    // Team setup roles, read now so an edit made while the task runs reaches the next turn.
    const team=store.sessionTeam?.(job.session)??null;
    const began=lineage.find(m=>m.created)?.created;
    const teamChanged=!!(team&&began&&team.updated>began);
    const promptOptions={continuity:job.side||job.id==null?null:store.continuity?.(job.session,store.task?.(job.id)?.root??job.root??job.id),todos:store.sessionTodos?.(job.session)||[],decisions:store.decisions?.(session.project_id)??decisions,notes,profile,note,goal:job.text,directions:allDirections,evidence,attachments:attached,questions,work:!!continuation,team,teamChanged};
    const fullPrompt=buildPrompt(agent,history,sequence.length>1,edits,job.mode,instruction,promptOptions);
    // The task goal is repeated every resumed turn (core briefing): a compacted thread may have lost it.
    let prompt=thread?.resumed?buildPrompt(agent,history.filter(fresh),sequence.length>1,edits,job.mode,instruction,{...promptOptions,directions,work:true,
      goal:job.text,resumed:{headChanged:thread.headChanged,briefing:thread.briefing}}):fullPrompt;
    let contextArchive=null;
    const contextTrial={policy:trialPolicy,enabled:store.settings?.()?.compactContextTrial===true,applied:false,baselinePromptChars:prompt.length,reason:'ineligible'};
    if(trialEligible({enabled:contextTrial.enabled,mode:job.mode,access,thread,continuation,side:job.side})){
      const selected=selectContext(all,job.id,lineage);
      contextTrial.reason='no-older-reports';
      if(selected.omitted.length){
        try{
          contextArchive=openContextArchive(all);
          const compact=buildPrompt(agent,selected.working,sequence.length>1,edits,job.mode,instruction,{...promptOptions,protectHistory:true,work:true,
            note:[note,contextArchive.instruction].filter(Boolean).join('\n')});
          if(compact&&compact.length<prompt.length){
            prompt=compact;Object.assign(contextTrial,{applied:true,reason:'applied',omittedMessages:selected.omitted.length,protectedUserMessages:all.filter(m=>m.author==='user'&&m.state==='done').length});
          }else{contextTrial.reason=compact?'no-reduction':'protected-state-too-large';contextArchive.close();contextArchive=null;}
        }catch{contextArchive?.close();contextArchive=null;contextTrial.reason='archive-unavailable';}
      }
    }
    if(thread){
      // Messages still running now finish later with a lower id than this turn's: the thread has not seen them.
      thread.open=all.filter(m=>m.state==='running'||m.state==='asked').map(m=>m.id).slice(-200);
      store.relayNote?.(job.session,job.id??null,null,'Note',thread.resumed?names[agent]+' continued its earlier session.'
        :thread.reason?names[agent]+' started fresh: '+freshReasons[thread.reason]+'.':names[agent]+' started a saved session for '+(agent==='claude'?'this task.':'this conversation.'));
    }
    const id=store.startAgent(job.session,agent,job.mode,edits,rates,access,stage.stage,job.id??null,index);
    job.message=id;
    // Claim the pending follow-ups this prompt contains, with the versions it contains (receipt: this turn).
    const pendingNow=inbox.filter(m=>!m.delivered);
    const claimed=store.claimDirections ? store.claimDirections(pendingNow.map(m=>({id:m.id,version:m.version??0})),id)
      : (store.deliverDirections?.(pendingNow.map(m=>m.id)),pendingNow.map(m=>m.id));
    for(const m of inbox)if(m.delivered||claimed.includes(m.id))included.add(m.id);
    const model={codex:job.settings.codexModel,claude:job.settings.claudeModel}[agent];
    let partial='';
    job.activity=[];job.lastEvent=Date.now();
    // Run record: the configured model now, and the last output time (saved at most every 5 s), so
    // session health survives a restart.
    store.configureRun?.(id,model,childTracking[agent]??null);
    let touched=0;
    const touch=()=>{const now=Date.now();if(now-touched>=5000){touched=now;store.touch?.(id,now);}};
    // Child agents: a new child, a change of state, model or assignment is saved at once; a change that is
    // only newer output is saved at most every 5 s per child, like the run's own last output time.
    const childSaved=new Map();
    const onChildren=list=>{
      if(!store.saveChild)return;
      const now=Date.now();
      for(const c of list){
        const key=JSON.stringify([c.state,c.model,c.label,c.assignment,c.parent,c.task,c.depth,c.finished]),seen=childSaved.get(c.ref);
        if(seen&&seen.key===key&&now-seen.at<5000)continue;
        childSaved.set(c.ref,{key,at:now});
        store.saveChild(id,c);
      }
    };
    // Save where a successful native thread is, so the next turn can continue it.
    // The file fingerprint taken now is what the next turn's changed-files briefing compares against.
    // Native compaction preserves tool context; keep the session and its current file briefing.
    const commitThread=async()=>{
      if(!thread?.id)return;
      await compactThread(id);
      const files=await fileFingerprint(session.folder).catch(()=>null);
      const size=agent==='codex'?await threadContext(thread.id).catch(()=>null):null;
      store.saveAgentThread(job.session,agent,{thread:thread.id,config:thread.config,cursor:id,open:thread.open,head:thread.head,task:job.root??job.id??null,
        files,totals:thread.totals,turns:thread.turns,context_tokens:size?.tokens??null,context_window:size?.window??null,last_reset:thread.lastReset});
    };
    // After a failed or stopped run that reached a thread: save the thread ID and its running totals, so Retry
    // continues it (Reset stays available) and the next turn's usage is measured from what was already
    // recorded. The cursor, still-running list and file fingerprint stay at the last successful turn, so the
    // next turn re-sends what this one was given and lists every file changed since, including this turn's.
    // A thread first started by this run has none of those yet: the next turn re-sends the history it keeps
    // and asks Codex to re-read files. Never throws: the run's own error is what gets reported.
    const keepThread=async()=>{
      if(!thread?.id)return;
      try{
        await compactThread(null);
        const old=thread.row||null,same=old?.thread===thread.id;
        const size=agent==='codex'?await threadContext(thread.id).catch(()=>null):null;
        store.saveAgentThread(job.session,agent,{thread:thread.id,config:thread.config,cursor:same?old.cursor:0,open:same?old.open:[],
          head:same?old.head:thread.head,task:old?.task??null,files:same?old.files:null,totals:thread.totals,turns:thread.turns,
          context_tokens:size?.tokens??(same?old.context_tokens:null)??null,context_window:size?.window??(same?old.context_window:null)??null,last_reset:thread.lastReset});
      }catch{}
    };
    // Keep native compaction rather than replacing its tool history with Relay's chat transcript.
    const compactThread=async cursor=>{
      if(agent!=='codex')return false;
      if(!await compactedSince(thread.id,thread.logStart??0).catch(()=>false))return false;
      thread.compacted=true;
      store.recordCompaction?.(id);
      store.relayNote?.(job.session,job.id??null,null,'Note','Codex compacted its session. Relay kept that context and will continue with the task goal, current project rules and changed-file briefing. You can reset its context in Task details if needed.');
      return true;
    };
    const measured=measuredCalls(store,id,rates,{mode:job.mode,stage:stage.stage,step:index,repairRound:job.repairRound||0,reason:job.kind||'stage',contextTrial});
    // Interrupt only this invocation. The task retains its slot and restore point.
    const interrupt=!job.side&&!job.collaborationTurn?new AbortController():null;
    const signal=interrupt?AbortSignal.any([job.ctrl.signal,interrupt.signal]):job.ctrl.signal;
    if(interrupt)job.steer=()=>{
      if(signal.aborted||!lineageOf().some(m=>m.stage==='Direction'&&!m.delivered))return false;
      job.phase='Picking up your correction';
      interrupt.abort();
      return true;
    };
    const run=(text,reason)=>{
      const base=thread?.totals, baseId=thread?.id;
      return measured(adapters[agent],{agent,model,modelOptions:job.settings[agent+'Options']||{},folder:session.folder,prompt:text,edits,access,images,continuation,
      ...(thread?{thread:{id:thread.id},onThread:threadId=>{if(thread.id!==threadId){thread.id=threadId;thread.base=null;thread.logStart=0;}}}:{}),
      onSession:nativeId=>store.claudeStarted(job.session,nativeId),signal,timeouts:timeoutsFrom(job.settings),
      // Permission requests from this run go to the user (permissions.mjs; server sets job.permissions).
      permissions:job.permissions?{broker:job.permissions,meta:{message:id,task:job.id??null,session:job.session,project:job.projectId??null}}:null,
      onUpdate:(value,phase)=>{partial=value;job.phase=phase;store.progress(id,value,phase);job.onProgress?.();},
      // Codex totals need a delta; Claude's launcher already emits per-invocation observed usage.
      onUsage:usage=>{if(thread)thread.totals=usage;},
      onEvidence:evidence=>store.evidence?.(id,evidence),onChildren,
      // The live log keeps the last 50 entries in memory only; finished messages keep their files and commands.
      onActivity:entry=>{job.lastEvent=Date.now();touch();if(entry){job.activity.push({...entry,text:projectRelative(entry.text,session.folder),message:id});if(job.activity.length>50)job.activity.splice(0,job.activity.length-50);}job.onProgress?.();}},
      {reason,contextCounters:contextArchive?.counters,normalizeUsage:usage=>thread&&agent==='codex'?usageDelta(usage,thread.id===baseId?base:null):usage});
    };
    const call=async text=>{
      try{const out=await run(text);await commitThread();return out;}
      catch(e){
        // Retried automatically only when the resume failed before Codex reported a thread or any work (for
        // example its saved session is gone), and only once. The retry starts a fresh thread with the full prompt.
        if(agent!=='codex'||!thread?.resumed||!e.beforeWork||e.providerLimit||signal.aborted){await keepThread();throw e;}
        Object.assign(thread,{id:null,resumed:false,reason:'resume-failed',lastReset:'resume-failed',base:null,totals:null,turns:1,logStart:0});
        store.relayNote?.(job.session,job.id??null,null,'Note','Codex started fresh: '+freshReasons['resume-failed']+'. Relay is running this turn again from its saved conversation, shortened to fit the prompt if long; nothing from the failed attempt ran.');
        try{const out=await run(fullPrompt+text.slice(prompt.length),'resume-fallback');await commitThread();return out;}
        catch(retryError){await keepThread();throw retryError;}
      }
    };
    let text;
    try {
      text=await call(prompt);
      signal.throwIfAborted();
      // A reply that ends with a question request parks the task before any structure check: the
      // stage is not finished, it is waiting for the user.
      let ask=tracked?readQuestions(text):{found:false};
      if(ask.found&&ask.problem&&canAsk){
        job.phase='Fixing its questions';
        store.progress(id,text,job.phase);
        text=await call(prompt+'\n\nYour previous reply ended with a relay-questions block that Relay could not use because '+ask.problem+'.\nPrevious reply:\n'+text.slice(0,8000)+'\n\nReply again in full: either end with one valid relay-questions block, or leave it out and complete the stage with stated assumptions.');
        signal.throwIfAborted();
        ask=readQuestions(text);
      }
      if(ask.found){
        const body=ask.body.trim(),name=names[agent]||agent;
        if(ask.questions&&canAsk){
          store.askQuestions({session:job.session,task:job.id,step:index,agent,message:id,questions:ask.questions,continued:!!continuation,protocol:questionsVersion,
            text:(body?body+'\n\n':'')+questionsMarkdown(ask.questions)});
          store.setProviderLimit?.(agent,null);
          return 'asking';
        }
        if(ask.questions){
          // A second round at the same stage is not turned into another form: the task waits for direction.
          store.askQuestions({session:job.session,task:job.id,step:index,agent,message:id,questions:null,continued:!!continuation,protocol:questionsVersion,
            text:(body?body+'\n\n':'')+questionsMarkdown(ask.questions)});
          store.noteTask?.(job.id,questionsOn
            ?name+' asked for more clarification after its question round at '+stage.stage+'. Its questions are in the conversation: add direction, then resume.'
            :name+' asked questions at '+stage.stage+', but questions are turned off in Relay. Its questions are in the conversation: add direction, then resume.');
          return 'paused';
        }
        // Still unreadable after one correction: keep the reply as written and carry on without a form.
        text=(body?body+'\n\n':'')+'(Relay could not read the questions block at the end of this reply, so no form was shown. Unreadable block: '+String(ask.raw||'').replace(/\s+/g,' ').slice(0,600)+')';
      }
      // Structured stages must hand the next stage what it needs. Allow one bounded revision, then surface the problem.
      const structured=stage.role ? structuredRoles.includes(stage.role) : stage.brief && index<sequence.length-1;
      if (structured) {
        const previous=stage.role==='revise'
          ? lineage.filter(m=>done(m)&&['propose','revise'].includes(roleAt(stages,m))).at(-1)?.text
          : history.filter(m=>m.state==='done'&&m.author===agent&&m.stage===stage.stage).at(-1)?.text;
        const check=stage.role ? t=>stageProblems(stage,t,previous) : t=>briefProblems(t,previous);
        let problems=check(text);
        if (problems.length) {
          job.phase='Revising '+stage.stage.toLowerCase();
          store.progress(id,text,job.phase);
          const repair=prompt+'\n\nYour previous draft could not be handed off because '+problems.join('; ')+'.\nPrevious draft:\n'+text.slice(0,8000)+'\n\nRewrite the complete response now using the required headings'+(stage.role==='assign'?' and a fenced relay-assignments block that gives at least one agent files to change. If the request does not say what to change, do not invent work: leave the block out and say what is missing, and Relay will stop here for the user’s direction':'')+'.';
          text=await call(repair);
          signal.throwIfAborted();
          // A rewrite is not a second chance to ask: any question block becomes plain text.
          const again=tracked?readQuestions(text):{found:false};
          if(again.found)text=[again.body.trim(),again.questions?questionsMarkdown(again.questions):''].filter(Boolean).join('\n\n');
          problems=check(text);
          if (problems.length) {
            const what=stage.brief?'The handoff brief':'The '+stage.stage+' output';
            store.finish(id,'error',text,what+' was still incomplete after one revision: '+problems.join('; ')+'. Retry, switch agent, or continue from here.');
            return 'error';
          }
        }
      }
      if(continuation)store.finishClaude(job.session,id,text,questions&&questions!=='off'?questionsVersion:null);
      else store.finish(id,'done',text,null);
      store.setProviderLimit?.(agent,null);
    } catch(e) {
      const stopped=job.ctrl.signal.aborted;
      if(interrupt?.signal.aborted&&!stopped){
        store.finish(id,'interrupted',partial,'Interrupted for your correction. Changes already made are kept.');
        followingUp=true;
        continue;
      }
      if(job.collaborationTurn&&job.steered&&!job.parentSignal.aborted){
        store.finish(id,'interrupted',partial,job.steerReason||'Continuing with your new message. Changes already made are kept.');
        return 'steered';
      }
      // The limit records the model that hit it: another model may still be available (Retry with model).
      if (!stopped && e.providerLimit) store.setProviderLimit?.(agent,{...e.providerLimit,model:model||null});
      // A thread turn that failed after work began is never repeated automatically: it may have changed files.
      const threadHint=thread?.compacted?' Codex compacted its saved session; Retry continues that context. Inspect the files for work already done.'
        :thread?.id&&!e.beforeWork?' '+names[agent]+'’s saved session may already hold part of this turn: Retry continues it, or Reset agent context starts it fresh.':'';
      store.finish(id,stopped?'stopped':'error',partial,stopped?'Stopped by you.':e.message+threadHint);
      return stopped?'stopped':'error';
    } finally {
      if(interrupt)delete job.steer;
      contextArchive?.close();
    }
    if(job.collaborationTurn)return 'done';
    // Drain follow-ups together before handing off or marking the task complete.
    // Keep the same stage and permissions; this never starts a second concurrent writer.
    if(lineageOf().some(m=>m.stage==='Direction'&&!m.delivered&&!included.has(m.id))){followingUp=true;continue;}
    followingUp=false;
    // The last verification still asks for changes and the repair budget is spent: block with the work preserved.
    if (stage.role==='verify' && verdict(text)==='changes' && !stages.slice(index+1).some(s=>s.role==='repair')) return 'blocked';
    index++;
  }
  return 'done';
}
