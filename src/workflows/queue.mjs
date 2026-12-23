import { route, routes } from '../../public/routes.js';

// Runs queued tasks. A whole handoff owns its slot until its last agent finishes.
// Main tasks share limit(). The store checks session order and overlap approvals.
// held(): while true, nothing new starts ("Pause new starts for restart"); running tasks finish.
// Side questions ("Ask Codex now": one agent, read-only) don't hold a project or folder and have their
// own slots, sideLimit() at once. sideLimit() 0 means they share the task slots (Relay does that while
// a daily spending limit is set, so everything runs one at a time).
export function createQueue(store, execute, onFinish, {limit=()=>1, held=()=>false, sideLimit=()=>0}={}) {
  const running=new Map();
  let closing=false;
  const main=()=>[...running.values()].filter(j=>!j.side);
  const busy=()=>main().map(j=>({id:j.id,projectId:j.projectId,folder:j.folder,session:j.session,access:j.access}));
  function free(){
    const slots=Math.max(1,limit()),sides=Math.max(0,sideLimit()|0);
    if(!sides){const open=running.size<slots;return {main:open,side:open};}
    return {main:main().length<slots,side:running.size-main().length<sides};
  }
  async function run(next){
    const step=next.start_step||0;
    const agent=next.override?.step===step?next.override.agent:route(next.mode)[step];
    const job={...next,ctrl:new AbortController(),agent,step,stepStarted:Date.now(),phase:'Starting'};
    running.set(job.id,job);
    let status='error';
    try{
      status=await execute(job) || 'done';
    }catch(error){
      // Record the failure on the stage that was about to run so it can be retried.
      status=job.ctrl.signal.aborted?'stopped':'error';
      const access=job.access;
      const message=store.startAgent(job.session,job.agent,job.mode,access!=='read',null,access,routes[job.mode]?.stages[job.step]?.stage??null,job.id,job.step);
      store.finish(message,status,'',status==='stopped'?'Stopped by you.':error.message);
    }finally{
      running.delete(job.id);
      store.finishTask(job.id,status);
      try{onFinish?.(job,status);}catch(error){console.error('After task:',error.message);}
    }
  }
  // A one-off start uses the normal claim and execution path. No persisted priority
  // or approval is left behind if the user cancels or the running set changes.
  function sendNow(task,{alongside=[],extra=false,dailyLimit=false}={}){
    if(task.state!=='queued')return {blocked:'This task is no longer queued.'};
    if(closing||held())return {blocked:'New starts are paused. Try again when Relay resumes.'};
    const jobs=main(),peers=jobs.filter(j=>j.projectId===task.projectId);
    if(!task.side&&peers.some(j=>j.session===task.session))
      return {blocked:'This session is already running. Wait for it to finish or stop its current task first.'};
    const full=!free()[task.side?'side':'main'];
    if(full&&dailyLimit)return {blocked:'A daily spending limit is set. Relay runs one task at a time.'};
    const conflicts=task.side||task.access==='read'?[]:peers;
    if((full&&!extra)||conflicts.some(j=>!alongside.includes(j.id))){
      return {confirm:true,extra:full,peers:conflicts.map(j=>({id:j.id,agent:j.agent,text:j.text.slice(0,110)}))};
    }
    const next=store.claimNext(busy(),{only:task.id,alongside});
    if(!next)return {blocked:'An earlier message in this conversation or a task in another project sharing this folder must finish first.'};
    run(next).then(drain).catch(error=>console.error('Queue failed:',error.message));
    return {started:true};
  }
  // Starts every task that may start now. The returned promise settles once those tasks, and any
  // they make room for, have finished; with nothing to start it settles at once.
  function drain(){
    const started=[];
    // Claims are synchronous (one SQLite transaction each), so two drains can't claim the same task.
    while(!closing&&!held()){
      const kinds=free();
      if(!kinds.main&&!kinds.side)break;
      const next=store.claimNext(busy(),kinds);
      if(!next)break;
      started.push(run(next).then(()=>drain()));
    }
    return Promise.all(started).then(()=>{});
  }
  return {
    // The first running task (kept for callers that only need "is anything running").
    get active(){return main()[0]??running.values().next().value??null;},
    get running(){return [...running.values()];},
    find:id=>running.get(id)??null,
    // First main task for callers without a selected session.
    forProject:projectId=>main().find(j=>j.projectId===projectId)??null,
    sides:projectId=>[...running.values()].filter(j=>j.side&&j.projectId===projectId),
    drain,sendNow,
    close(){closing=true;for(const job of running.values())job.ctrl.abort();}
  };
}
