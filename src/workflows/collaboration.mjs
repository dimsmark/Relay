import { routes, verdict } from '../../public/routes.js';

const names = {codex:'Codex', claude:'Claude Code'};
const peer = agent => agent === 'codex' ? 'claude' : 'codex';
const marker = (text, name) => new RegExp('(?:^|\\n)\\[\\[relay:' + name + '\\]\\]\\s*$').test(text || '');

const common = `You and your partner are collaborating in the same project folder. Follow the user's goal and latest direction. Keep plans short and proportional to the work. No approval ceremony, fixed file permissions, separate copies, commits or merging are required by Relay.
Coordinate ownership in ordinary language. Inspect current files before editing and preserve your partner's work. You may use the project's tools, editors, builds and tests with the user's selected access. Avoid concurrent edits to the same file or simultaneous control of the same editor; hand dependent work to the next turn. File lists in the plan are coordination notes, not access restrictions.
Give a short progress update before tools and regularly while working, explaining findings and what comes next. The user can steer at any time. If interrupted, inspect partial work and continue from it. Ask directly for missing access or essential decisions, and finish independent work while waiting. Do not ask for routine approvals.
Use evidence appropriate to the result: inspect actual screenshots or renders for visuals, examine and test code, and exercise gameplay in the running game when authorized. A compile or saved asset alone does not verify appearance or gameplay. Report exactly what you checked and any missing access. Share images with project-relative Markdown links.`;

export function collaborationInstruction(phase, agent, state) {
  let action;
  if (phase === 0) action = `Handle the request directly when it is small (for example answering a question, showing a screenshot, or a small edit). Do the requested action now and end with [[relay:done]] only if it is fully handled and does not need collaboration. Do not use that marker for a proposal or unfinished work.
For larger work, inspect the project and propose a short practical plan with tasks for both Codex and Claude Code and how each result will be checked. Do not start implementing the large task yet; Claude will refine the plan next. No required headings or JSON assignments.`;
  else if (phase === 1) action = `Review Codex's proposed plan against the project, refine it briefly, and divide concrete tasks between both agents. Both agents receive your plan and work next. Resolve routine disagreements yourself. No repeated debate or approval is needed.
End with [[relay:parallel]] only when the two tasks can safely proceed independently in the same folder, without editing the same files or controlling the same app. Otherwise leave the marker out; Claude works first and Codex follows, accounting for completed work. A tiny task can belong to one agent while the other checks it. Do not implement yet.`;
  else if (phase === 2) action = `Carry out ${agent}'s part of the shared plan${state.round ? ' and fix the latest peer-review findings' : ''}. ${state.parallel ? names[peer(agent)] + ' may be working concurrently on its part.' : 'The agents are taking turns because their work may overlap; inspect what is already done.'}
Complete real work and run the relevant checks now. If you have no independent implementation task, check the existing result and help with remaining work without repeating your partner's edits. Report changed files, outputs, checks, and unfinished work so your partner can review it.`;
  else action = `Review ${names[peer(agent)]}'s actual work against the user's goal and the shared plan. Inspect project files and outputs yourself, including relevant work performed in the Start turn. The recorded files and commands are leads, not proof of success. Check visuals visually, code with code inspection and appropriate tests, gameplay in the running game when authorized. Read relevant files even when no edit record exists.
This is a review turn: leave implementation fixes for the next work turn so both reviewers see a stable result. Explain specific findings and how to fix them. If access is missing, ask the user clearly. End with a concise "## Verdict" containing Pass, Changes needed, or Could not verify. Changes needed sends the implementation owner back to affected work within Relay's repair budget. Never mark unseen visuals or untested gameplay as verified.`;
  return common + '\n\n' + action;
}

// A small durable cursor, not a task/assignment permission system. Each completed lane is saved
// immediately, so answering questions, retrying and restarting do not replay a finished partner.
export async function runCollaboration(store, job, adapters, runTurn) {
  const root = job.root ?? job.id;
  let state = store.collaborationWork(root) || {phase:0, round:0, completed:[], results:{}, parallel:false, direction:0};
  const repairLimit=Number.isInteger(job.settings?.collaborationRepairs)?Math.max(0,Math.min(5,job.settings.collaborationRepairs)):2;
  // An explicit recovery authorizes another bounded attempt; automatic retries cannot reset this.
  const recoveringRepairs=state.repairBlocked && job.kind && job.kind!=='new';
  if(recoveringRepairs)state={...state,repairBlocked:false,round:0,findings:null,phase:2,completed:[],results:{}};
  const save = () => store.saveCollaborationWork(root, state);
  const lineage = () => store.lineage(job.id);
  const latestDirection = () => lineage().filter(m => m.stage === 'Direction').at(-1)?.id || 0;
  const controllers = new Set();
  let revision = 0;
  const advance = phase => { state = {...state, phase, completed:[], results:{}}; save(); };
  const steer = () => {
    const direction = latestDirection();
    if (direction <= state.direction) return false;
    state = {...state, direction, completed:[], results:{},repairAgents:null,findings:null};
    revision++;
    for (const lane of controllers) { lane.steered = true; lane.ctrl.abort(); }
    job.phase = 'Picking up your message';
    save();
    return true;
  };
  job.steer = steer;
  // Ordinary additions are consumed by the next lane/phase without aborting completed work.
  const acceptQueued=()=>{state.direction=latestDirection();save();};
  // Team setup changed these agents' models: restart their running turns on the new model. Unlike new
  // direction, the other agent keeps working and finished turns stay finished. job.settings is already updated.
  const restart = agents => {
    let hit = false;
    for (const lane of controllers) if (agents.includes(lane.agent)) {
      lane.steered = true; lane.restarted = true; lane.steerReason = 'Restarting on the model chosen in Team setup. Changes already made are kept.';
      lane.ctrl.abort(); hit = true;
    }
    if (hit) job.phase = 'Restarting on the new model';
    return hit;
  };
  job.restart = restart;
  // A question answer only resumes the unfinished lane. Ordinary new direction can change both.
  if (job.kind !== 'answer' && latestDirection() > state.direction) acceptQueued();
  else { state.direction = latestDirection(); save(); }
  if (job.kind === 'continue'&&!recoveringRepairs) advance(Math.min(job.start_step, 3));

  const progress = () => {
    const lanes = Object.values(job.lanes || {});
    job.lastEvent = Math.max(0, ...lanes.map(l => l.lastEvent || l.started));
    job.activity = lanes.flatMap(l => (l.activity || []).map(a => ({...a, text:names[l.agent] + ': ' + a.text})))
      .sort((a,b) => (a.at || 0) - (b.at || 0)).slice(-50);
    const active = lanes.filter(l => l.state === 'running');
    if(active.length)job.phase = active.map(l => names[l.agent] + ': ' + (l.activity?.at(-1)?.text || l.phase || 'Working')).join(' · ');
  };

  async function turn(agent) {
    if (state.completed.includes(agent)) return 'done';
    const beganAt = revision;
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    job.ctrl.signal.addEventListener('abort', abort, {once:true});
    if (job.ctrl.signal.aborted) abort();
    const provider = job.override?.step === state.phase ? job.override.agent : agent;
    const interrupted = lineage().findLast(m => m.author === provider && m.state === 'interrupted');
    const lane = {...job, agent:provider, ctrl, parentSignal:job.ctrl.signal, collaborationTurn:true,
      repairRound:state.round,
      start_step:state.phase, override:{step:state.phase, agent:provider}, turnInstruction:collaborationInstruction(state.phase, provider, state),
      turnNote:'Continue from the current files and latest peer findings. Check relevant existing work quietly; do not announce a routine interruption audit or repeat a generic catch-up opener. Report concrete findings and the next useful action.'+
        (interrupted?'\nLast interrupted output (may describe incomplete work):\n'+interrupted.text.slice(-6000)+'\nRecorded files: '+(interrupted.files||[]).join(', '):''),
      state:'running', started:Date.now(), activity:[], onProgress:progress};
    job.lanes[provider] = lane;
    controllers.add(lane);
    let status;
    try {
      status = await runTurn(store, lane, adapters);
    } catch (error) {
      if(lane.steered && !job.ctrl.signal.aborted) status = 'steered';
      else throw error;
    } finally {
      controllers.delete(lane);
      job.ctrl.signal.removeEventListener('abort', abort);
      lane.state = status || 'error';
      progress();
    }
    // A Team setup model change restarts just this lane right away (job.settings already holds the new
    // model), so it never waits for a partner still working in parallel. New direction, stop and pause win.
    if (lane.restarted && beganAt === revision && !job.ctrl.signal.aborted && !job.pauseRequested
      && latestDirection() <= state.direction) return turn(agent);
    if (beganAt !== revision || (lane.steered && !job.ctrl.signal.aborted)) return 'steered';
    if (status === 'done') {
      const result = lineage().findLast(m => m.id === lane.message);
      state.completed.push(agent);
      state.results[agent] = {text:result?.text || '', message:lane.message};
      save();
    }
    return status;
  }

  try {
    while (true) {
      if (job.ctrl.signal.aborted) return 'stopped';
      if (job.pauseRequested) return 'paused';
      if (latestDirection() > state.direction) acceptQueued();
      const phase = state.phase, beganAt = revision;
      job.step = phase; job.stepStarted = Date.now(); job.agent = routes.collaborate.stages[phase].agent;
      job.lanes = {};
      const agents = phase === 0 ? ['codex'] : phase === 1 ? ['claude'] : phase===2&&state.repairAgents?.length?state.repairAgents:['claude','codex'];
      const statuses = [];
      if (phase >= 2 && state.parallel && !job.sequential) {
        // All lanes settle before reacting to steering or a failure; no orphan writer can survive
        // into a restarted turn. The partner may complete useful independent work while one asks.
        const settled = await Promise.allSettled(agents.map(turn));
        for (const result of settled) {
          if(result.status === 'rejected') throw result.reason;
          statuses.push(result.value);
        }
      } else {
        for (const agent of agents) {
          const status = await turn(agent);
          statuses.push(status);
          if (['stopped','steered','paused'].includes(status)) break;
        }
      }
      if(job.ctrl.signal.aborted) return 'stopped';
      if (beganAt !== revision || statuses.includes('steered')) continue;
      const incomplete = ['asking','waiting_limit','error','paused','stopped'].find(s => statuses.includes(s));
      if (incomplete) return incomplete;
      // A message can arrive after the adapter resolves but before its caller advances.
      if (latestDirection() > state.direction) {
        acceptQueued();
        // At the final phase there is no next stage to receive the addition. Continue work once,
        // using current files, rather than discarding completed results or losing the new request.
        if(phase===3 || phase===0&&marker(state.results.codex?.text,'done')){state.repairAgents=null;advance(2);continue;}
      }
      if (phase === 0 && marker(state.results.codex?.text, 'done')) return 'done';
      if (phase === 1) state.parallel = marker(state.results.claude?.text, 'parallel');
      if (phase < 3) { advance(phase + 1); continue; }
      const reviews = agents.map(agent => verdict(state.results[agent]?.text));
      if (reviews.includes('changes')) {
        const findings=agents.filter((a,i)=>reviews[i]==='changes').map(a=>a+':'+state.results[a].text.trim()).join('\n');
        state.repairAgents=agents.filter((a,i)=>reviews[i]==='changes').map(peer);
        if(state.round>=repairLimit || state.findings===findings){
          state.repairBlocked=true;save();
          store.noteTask(job.id,state.findings===findings?'Automatic repairs paused: reviewers repeated the same findings. Work is preserved; inspect the findings and retry when ready.':'Automatic repair limit reached ('+repairLimit+'). Work is preserved; inspect unresolved findings and retry when ready.');
          return 'blocked';
        }
        state.findings=findings;state.round++;advance(2);continue;
      }
      if (reviews.some(v => v !== 'pass')) store.noteTask(job.id, 'Peer review finished with verification gaps. See each reviewer’s findings for what was checked and what could not be verified.');
      return 'done';
    }
  } finally {
    delete job.steer;
    delete job.restart;
    delete job.lanes;
  }
}
