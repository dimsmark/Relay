import { route, routes } from '../../public/routes.js';

// Runs queued tasks. A whole handoff owns its slot until its last agent finishes.
// Tasks in different projects may run at the same time, up to limit() at once (Settings → "Tasks at the
// same time", default 2; 1 runs one task at a time). The claim itself (store.claimNext) skips a task
// whose project or folder is already in use, so one project never runs two tasks, and two projects
// that share a folder (the same folder, or one inside the other) don't either.
// held(): while true, nothing new starts ("Pause new starts for restart"); running tasks finish.
// Side questions ("Ask Codex now": one agent, read-only) don't hold a project or folder and have their
// own slots, sideLimit() at once. sideLimit() 0 means they share the task slots (Relay does that while
// a daily spending limit is set, so everything runs one at a time).
export function createQueue(store, execute, onFinish, {limit=()=>1, held=()=>false, sideLimit=()=>0}={}) {
  const running=new Map();
  let closing=false;
  const main=()=>[...running.values()].filter(j=>!j.side);
  const busy=()=>main().map(j=>({id:j.id,projectId:j.projectId,folder:j.folder}));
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
    // The project's main task (side questions running next to it are not it).
    forProject:projectId=>main().find(j=>j.projectId===projectId)??null,
    sides:projectId=>[...running.values()].filter(j=>j.side&&j.projectId===projectId),
    drain,
    close(){closing=true;for(const job of running.values())job.ctrl.abort();}
  };
}
