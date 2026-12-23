// Shared by the server (handoff execution) and the browser (labels, permission preview).
// Each route is an ordered list of stages. A stage is "planning" when it must run read-only.

export const agentsMeta={
  codex:{name:'Codex',role:'Design & ideas'},
  claude:{name:'Claude Code',role:'Implementation'}
};
export const agentIds=Object.keys(agentsMeta);
// Names for authors that may appear in older conversations (Qwen was removed from Relay).
export const authorNames={user:'You',codex:'Codex',claude:'Claude Code',qwen:'Qwen',relay:'Relay'};

const s=(agent,stage,extra={})=>({agent,stage,...extra});

// Stage roles drive the autonomous team: conditional stages ("when") run only if the previous
// discussion or verification calls for them, so the team debates and repairs within fixed limits.
export const routes={
  collaborate:{label:'Work together',group:'team',summary:'A quick request gets a direct answer. For larger work, Codex and Claude plan, share the project, and review each other’s results. Send direction at any time.',
    stages:[s('codex','Start',{role:'collaborate-start',deliverable:'plan'}),
      s('claude','Plan together',{role:'collaborate-plan',deliverable:'plan'}),
      s('claude','Build',{parallel:['claude','codex'],role:'collaborate-build',deliverable:'result'}),
      s('claude','Peer review',{parallel:['claude','codex'],role:'collaborate-review',deliverable:'review'})]},
  continued:{label:'Claude Code',group:'ask',attachedOnly:true,summary:'Claude continues its saved session and can consult Codex once if useful.',
    stages:[s('claude','Answer'),s('codex','Consult',{when:'consult-request'}),s('claude','Continue',{when:'consult-answer'})]},
  consult:{label:'Consult Codex',group:'ask',attachedOnly:true,summary:'Claude briefs Codex from its saved context, Codex works with your selected permissions, then Claude continues the same session.',
    stages:[s('claude','Brief Codex',{planning:true}),s('codex','Consult'),s('claude','Continue')]},
  direct:{label:'Ask Codex directly',group:'ask',attachedOnly:true,summary:'Codex answers on its own with your selected permissions. Claude receives Codex’s reply, changed files and commands the next time it continues.',
    stages:[s('codex','Answer')]},
  team:{label:'Autonomous team',group:'team',summary:'Codex proposes, Claude Code challenges. They revise until objections are resolved (two extra rounds at most), Codex records the decision, Claude Code builds, Codex verifies the actual changes.',
    stages:[s('codex','Propose',{deliverable:'plan',planning:true,role:'propose'}),
      s('claude','Challenge',{deliverable:'review',planning:true,role:'challenge'}),s('codex','Revise',{planning:true,role:'revise',when:'objections'}),
      s('claude','Re-challenge',{planning:true,role:'challenge',when:'objections'}),s('codex','Revise again',{planning:true,role:'revise',when:'objections'}),
      s('codex','Decide',{deliverable:'decision',planning:true,role:'decide'}),s('claude','Build',{deliverable:'result',role:'build'}),
      s('codex','Verify',{deliverable:'review',planning:true,role:'verify'}),s('claude','Repair',{deliverable:'result',role:'repair',when:'changes'}),
      s('codex','Re-verify',{deliverable:'review',planning:true,role:'verify',when:'repaired'})]},
  // Build together: both agents work at the same time. Stages with `parallel` run one lane per agent;
  // the final Check stage is run by Relay itself (agent 'relay'). See pair.mjs.
  pair:{label:'Build together',group:'team',summary:'Both agents work in your project folder at the same time on separate assigned files, review each other’s changes, then Relay runs the checks. Changes stay in your folder, uncommitted.',
    stages:[s('claude','Investigate',{parallel:['claude','codex'],planning:true,role:'investigate',deliverable:'review'}),
      s('codex','Decide',{deliverable:'decision',planning:true,role:'assign'}),
      s('claude','Build',{parallel:['claude','codex'],role:'pair-build',deliverable:'result'}),
      s('claude','Cross-review',{parallel:['claude','codex'],planning:true,role:'cross-review',deliverable:'review'}),
      s('claude','Fix',{parallel:['claude','codex'],role:'pair-fix',deliverable:'result'}),
      s('claude','Re-review',{parallel:['claude','codex'],planning:true,role:'cross-review',deliverable:'review'}),
      s('relay','Check',{role:'integrate',deliverable:'result'})]},
  codex:{label:'Codex',group:'ask',summary:'Codex answers directly.',stages:[s('codex','Answer')]},
  claude:{label:'Claude Code',group:'ask',summary:'Claude Code answers directly.',stages:[s('claude','Answer')]},
  design:{label:'Design & build',group:'team',summary:'Codex writes the design brief and plan, Claude Code implements it.',
    stages:[s('codex','Plan',{deliverable:'plan'}),s('claude','Build',{deliverable:'result'})]},
  discuss:{label:'Discuss & build',group:'team',summary:'Codex proposes, Claude Code critiques, Codex revises, Claude Code implements.',
    stages:[s('codex','Proposal',{deliverable:'plan'}),s('claude','Critique',{deliverable:'review'}),s('codex','Revised plan',{deliverable:'plan'}),s('claude','Implementation',{deliverable:'result'})]},
  review:{label:'Implement & review',group:'team',summary:'Claude Code implements, Codex reviews the changes.',
    stages:[s('claude','Build',{deliverable:'result'}),s('codex','Review',{deliverable:'review'})]},
  explore:{label:'Explore options',group:'team',summary:'Codex proposes two or three distinct directions. Pick one to build.',
    stages:[s('codex','Options',{deliverable:'options',planning:true})]},
  relay:{label:'Codex → Claude Code',group:'advanced',summary:'Codex writes a design brief. Claude Code carries it out.',stages:[s('codex','Design',{deliverable:'plan'}),s('claude','Build',{deliverable:'result'})]}
};

export const modes=Object.keys(routes);

// Attached conversations keep Claude as their owner, including across consultations.
export function attachedMode(mode){
  return {claude:'continued',codex:'consult',continued:'continued',consult:'consult',direct:'direct'}[mode]||null;
}
// The workflow to preselect when a session opens: a choice made there since its last message, else
// whoever that message went to, else the fallback (the last choice made anywhere) for a session without one.
// saved: {mode,last}, where last is the session's newest task when the choice was made.
export function sessionMode(session,saved,fallback){
  const last=session?.last_task??null;
  const mode=saved&&routes[saved.mode]&&(saved.last??null)===last?saved.mode:last!=null?session.last_mode:null;
  if(session?.claude)return ['codex','consult','direct'].includes(mode)?'codex':'claude';
  return currentMode(mode||fallback);
}
export const requestsCodex=text=>/\n\[\[relay:consult-codex\]\]\s*$/.test(String(text));

// Workflows that included Qwen, and where each of their old stages lives now (null: the stage was
// Qwen's and no longer exists). Used once to migrate stored tasks, and by the browser for old drafts.
export const legacyModes={
  team:{mode:'team',steps:[null,0,1,2,3,4,5,6,7,8,9]},
  discuss:{mode:'discuss',steps:[null,0,1,2,3]},
  review:{mode:'review',steps:[0,null,1]},
  qwen:{mode:'codex',steps:[null]},
  'qwen-codex-claude':{mode:'design',steps:[null,0,1]},
  mediated:{mode:'relay',steps:[0,null,1]},
  'qwen-codex':{mode:'codex',steps:[null,0]},
  'codex-qwen':{mode:'codex',steps:[0,null]}
};
// A saved workflow choice from before Qwen was removed, as a current workflow.
export const currentMode=mode=>routes[mode]?mode:legacyModes[mode]?.mode||'collaborate';

// Agents a stage runs: both for a parallel stage, none for a stage Relay runs itself.
export const stageAgents=stage=>!stage?[]:stage.parallel?stage.parallel:stage.agent==='relay'?[]:[stage.agent];
// Every agent a workflow uses.
export const modeAgents=mode=>[...new Set((routes[mode]?.stages||[]).flatMap(stageAgents))];

export function route(mode){
  return (routes[mode]?.stages||[]).map(stage=>stage.agent);
}

// Effective permission of one stage. Never exceeds the requested access.
export function stageAccess(mode,index,requested){
  const stages=routes[mode]?.stages||[];
  const stage=stages[index];
  if(!stage)return 'read';
  if(mode==='collaborate')return requested;
  if(stage.planning)return 'read';
  // Attached-session participation can include implementation, using the submitted access.
  if(mode==='continued'||mode==='consult'||mode==='direct')return requested;
  if(mode==='discuss'&&index<stages.length-1)return 'read';
  // When Claude Code builds in a project-edit handoff, Codex designs or reviews read-only.
  if(requested==='project'&&stage.agent==='codex'&&stages.some(x=>x.agent==='claude'))return 'read';
  return requested;
}

export const accessLabels={full:'Full access',project:'Project edits',read:'Read only'};


// ---- Structured sections shared by the server (stage gating) and the browser (task summary). ----
// Body of the first section whose heading starts with one of the names, or null when absent.
// Accepts "## Name", "## Name: inline value" and "**Name:** inline value".
export function section(text,names){
  const lines=String(text??'').split(/\r?\n/);
  const named=new RegExp(String.raw`^\s*(#{1,4}\s+|\*\*)\s*(`+names+String.raw`)\b`,'i');
  const start=lines.findIndex(l=>named.test(l));
  if(start<0)return null;
  const rest=[];
  const inline=lines[start].replace(named,'').replace(/^[^:]*?:\**\s*|^\**\s*/,'').trim();
  if(inline)rest.push(inline);
  for(const l of lines.slice(start+1)){if(/^\s*#{1,4}\s+/.test(l)||/^\s*\*\*[^*]+:?\*\*:?\s*$/.test(l))break;rest.push(l);}
  return rest.join('\n').trim();
}
// Blocking objections listed under "## Objections". [] means none; null means the section is missing.
export function objections(text){
  const body=section(text,'(blocking |open |remaining |unresolved )?objections');
  if(body==null)return null;
  return body.split('\n').map(l=>l.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)/)?.[1]?.trim()).filter(Boolean)
    .filter(item=>!/^(none|no (blocking |open |remaining )?objections|n\/a)\b/i.test(item.replace(/[*_]/g,'')));
}
// Verification outcome: 'pass', 'changes' or 'unverified'; null when there is no verdict.
export function verdict(text){
  const body=section(text,'verdict');
  if(body==null)return null;
  const v=body.slice(0,160).toLowerCase();
  if(/changes? (needed|required)|needs? changes|\bfail/.test(v))return 'changes';
  if(/could not|couldn.t|unverified|not verified|unable/.test(v))return 'unverified';
  if(/\bpass|\bapproved?\b|\bship\b|looks good/.test(v))return 'pass';
  return null;
}
export const roleOf=(mode,step)=>routes[mode]?.stages[step]?.role||null;

// Build together: the Decide stage ends with a fenced relay-assignments block:
// {"claude":{"task":"…","paths":["a.js","docs/"]},"codex":{"task":"…","paths":["b.js"]}} (null: reviews only).
// Returns {found, value, problem}.
// Treat case aliases as overlapping on every host, so a saved plan is portable to Windows.
// Reject traversal rather than resolving it, plus Windows aliases/streams and glob syntax.
export function normalizeAssignedPath(value){
  if(typeof value!=='string')throw new Error('Paths must be strings');
  let p=value.trim().replace(/\\/g,'/');
  if(p.startsWith('/')||/^[a-z]:/i.test(p)||/[\x00-\x1f<>:"|?*]/.test(p))throw new Error('Path must be inside the project');
  p=p.replace(/^(\.\/)+/,'').replace(/\/+$/,'');
  const parts=p.split('/');
  if(!p||parts.some(s=>!s||s==='.'||s==='..'||/[. ]$/.test(s)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)))throw new Error('Path must name a project file or folder');
  if(parts.some(s=>['.git','.hg','.svn'].includes(s.toLowerCase())))throw new Error('Repository metadata cannot be assigned');
  return p;
}
export function pathInAssignment(file,paths){
  const f=normalizeAssignedPath(file).toLowerCase();
  return paths.some(p=>{const n=normalizeAssignedPath(p).toLowerCase();return f===n||f.startsWith(n+'/');});
}
export function normalizeAssignedPaths(paths){
  if(!Array.isArray(paths)||!paths.length)throw new Error('An assignment needs at least one path');
  const out=[];
  for(const raw of paths){const p=normalizeAssignedPath(raw);if(!pathInAssignment(p,out)){
    for(let i=out.length-1;i>=0;i--)if(pathInAssignment(out[i],[p]))out.splice(i,1);
    out.push(p);
  }}
  return out;
}
export function assignments(text){
  const m=String(text??'').match(/```\s*relay-assignments\s*\n([\s\S]*?)```/);
  if(!m)return {found:false};
  let value;
  try{value=JSON.parse(m[1]);}catch{return {found:true,problem:'is not valid JSON'};}
  if(!value||typeof value!=='object')return {found:true,problem:'is not a JSON object'};
  const out={};
  for(const a of ['claude','codex']){
    const v=value[a];
    if(v==null){out[a]=null;continue;}
    if(typeof v!=='object'||!Array.isArray(v.paths))return {found:true,problem:'gives '+a+' no "paths" list'};
    let paths;
    try{paths=normalizeAssignedPaths(v.paths);}catch(e){return {found:true,problem:'gives '+a+' an invalid path list: '+e.message};}
    if(!paths.length)return {found:true,problem:'gives '+a+' an empty "paths" list (use null for an agent that only reviews)'};
    if(paths.some(p=>p.startsWith('/')||/^[a-z]:/i.test(p)||p.split('/').includes('..')))return {found:true,problem:'has a path that is not inside the project'};
    out[a]={task:String(v.task||'').slice(0,600),paths};
  }
  if(!out.claude&&!out.codex)return {found:true,problem:'assigns no work to either agent'};
  const shared=[];
  for(const x of out.claude?.paths||[])for(const y of out.codex?.paths||[])if(pathInAssignment(x,[y])||pathInAssignment(y,[x]))shared.push(x===y?x:x+' / '+y);
  if(shared.length)return {found:true,value:out,problem:'gives both agents the same files ('+shared.slice(0,5).join(', ')+'); a file must belong to one agent'};
  return {found:true,value:out};
}
