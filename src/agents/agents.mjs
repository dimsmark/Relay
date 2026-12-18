import {briefing} from '../core/continuity.mjs';
import {cleanModelOptions} from '../../public/model-options.js';
import {todoInstruction} from '../workflows/session-todos.mjs';
import { spawn, execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { invocationMeter } from '../core/metrics.mjs';
import { providerLimit } from './provider-limits.mjs';
import { routes, route, stageAccess, modes, objections, verdict, section, assignments } from '../../public/routes.js';
import { questionInstruction } from '../workflows/questions.mjs';

import {command} from './agent-setup.mjs';
export {command} from './agent-setup.mjs';

export { routes, route, stageAccess, modes, objections, verdict };
export const defaultCodexModel=process.env.RELAY_CODEX_MODEL?.trim() || 'gpt-6-astra';

const briefFormat=['Keep the handoff concise. Use these three headings:',
  '## Goal — one or two sentences: what the user wants accomplished now.',
  '## Decisions — accepted decisions, explicit user constraints and any necessary assumptions. Preserve permissions and prohibitions verbatim where needed.',
  '## Next action — concrete steps, relevant file references, acceptance checks and any real blockers. Omit empty categories.',
  'Do not ask the user to restate the goal. Do not repeat an earlier brief; add what is new.'].join('\n');

export const discussion=[
  {agent:'codex',stage:'Proposal',instruction:'Gather the user’s goal, constraints and any suggestions already made in this session, then propose a concrete plan. Explain tradeoffs and flag questions for Claude Code’s critique.'},
  {agent:'claude',stage:'Critique',instruction:'Review Codex’s proposal for feasibility, conflicts, and gaps. Inspect relevant project files if needed. Give Codex specific revisions and acceptance checks.'},
  {agent:'codex',stage:'Revised plan',instruction:'Respond directly to Claude Code’s critique. Resolve disagreements using the user’s stated goal. Identify accepted changes, deferred suggestions, and checks for the implementer.'},
  {agent:'claude',stage:'Implementation',instruction:'Use the revised plan to fulfill the user request and run appropriate checks within your permissions. If the necessary goal or referenced suggestions are missing, ask for them. Report actual changes and verification.'}
];

// Autonomous team: Propose → Challenge → (Revise ↔ Re-challenge) → Decide → Build → Verify (→ Repair → Re-verify).
const objectionFormat='End with a section headed exactly "## Objections". List each blocking objection as a numbered item: what is wrong, why it matters, and the concrete change that would resolve it. Only list issues that should change the plan; put minor suggestions in a separate "## Suggestions" section. If nothing blocks the plan, write "None" under the heading.';
const team=[
  'Propose a concrete approach for the user’s goal. Start with a short "## Goal" restating what the user wants and their constraints, then the plan. Consider at least one alternative and say why you prefer your approach. Give the steps, the files likely involved, risks, and acceptance checks. Claude Code will challenge this proposal before anything is built, so be specific enough to critique.',
  'Challenge Codex’s proposal before anything is built. Inspect the relevant project files to check feasibility, dependencies, conflicts with the existing code, and risks. Do not edit files. Be concrete: cite files or behavior. Agreement with a vague plan is not useful; objections without a proposed fix are not useful either.\n'+objectionFormat,
  'Respond to each of Claude Code’s objections. For every objection either change the plan, answer it with evidence, or explain the tradeoff you are accepting. Do not restate the original proposal. Start with a section headed "## Resolutions" listing each objection and how it is resolved, then give the revised plan.',
  'Check whether Codex’s revision actually resolves each of your earlier objections. An objection is resolved only if the plan changed, evidence answers it, or the tradeoff is reasoned. Do not repeat objections that were resolved. Raise new ones only if the revision introduced them.\n'+objectionFormat,
  'Respond to the remaining objections. This is the last discussion round: change the plan, answer with evidence, or record the tradeoff. Start with a section headed "## Resolutions", then give the revised plan.',
  ['You own the design decision. Record what the team will build, based on the discussion above. Prefer a reversible approach where disagreement remains. Use exactly these headings:',
    '## Chosen approach — what will be built and why.','## Alternatives considered — what was rejected and why.',
    '## Objections and resolutions — each objection raised and how it was resolved, or the tradeoff accepted.',
    '## Remaining uncertainty — open risks, or "None".','## Next action — the concrete implementation steps for Claude Code.',
    '## Acceptance checks — how the result will be verified (commands to run, behavior to confirm).',
    'Follow the user’s constraints and accepted project decisions over anything agents proposed. Do not ask the user to approve; the team proceeds unless something essential is missing.'].join('\n'),
  'Implement the decision recorded in Codex’s Decide stage. Follow its next action and acceptance checks; the user’s request and constraints take priority. Run the checks you can (tests, builds) and report what you changed, which checks you ran and their actual results, and anything left undone. Do not claim checks you did not run. Finish with an optional "## Follow-ups" section: up to three short, self-contained next tasks worth doing after this one (one line each, written as a request the team could run), or omit it.',
  ['Verify Claude Code’s implementation against the recorded decision and acceptance checks. Inspect the changed files yourself; treat the implementer’s report as a claim, and use the recorded evidence below to see which files changed and which commands actually ran. Do not edit files.',
    'Use these headings:','## Findings — numbered problems that must be fixed, each with the file and the required change; or "None".',
    '## Checks — which acceptance checks are confirmed, which failed, and which were not performed.',
    '## Verdict — exactly one of: Pass, Changes needed, Could not verify.'].join('\n'),
  'Codex’s verification found problems. Fix each item under its Findings, inspect the current files first (your earlier changes are in place), re-run the relevant checks, and report what you changed and the actual check results. Finish with an optional "## Follow-ups" section: up to three short, self-contained next tasks worth doing after this one (one line each, written as a request the team could run), or omit it.',
  ['Re-verify the repaired implementation. Check each earlier finding against the current files and the recorded evidence. Do not edit files.',
    'Use these headings:','## Findings — problems that remain, or "None".','## Checks — confirmed, failed, and not performed.',
    '## Verdict — exactly one of: Pass, Changes needed, Could not verify.'].join('\n')
];

const forward={codex:'Produce a concrete design brief for the implementation partner.',claude:'Use the handoff above to fulfill the latest user request. The user request takes priority. Report what you actually did.'};
const instructions={
  discuss:Object.fromEntries(discussion.map((step,i)=>[i,step.instruction])),
  team:Object.fromEntries(team.map((text,i)=>[i,text])),
  review:{
    claude:'Handle the user request and report changes, checks, and unresolved questions for design review.',
    codex:'Review Claude Code’s work against the user request. Inspect relevant project files when needed and report findings.'},
  design:{
    codex:'Turn the user request into a design brief and an actionable implementation plan for Claude Code. Preserve the user’s constraints; turn missing preferences into stated assumptions instead of open questions. Include decisions and acceptance checks.\n'+briefFormat,
    claude:'Use the user request and Codex’s plan to carry out the task. Report changes, checks and remaining questions.'},
  explore:{
    codex:'Propose two or three genuinely different directions for the latest user request. Give each a heading of the form "### Option A: <short title>" (then B, C). Under each, describe the approach, the main benefit, the effort (small, medium or large), and the tradeoffs. Finish with a one-paragraph recommendation. Do not change files; the user will pick a direction to build.'}
};

// Instruction for one stage of a route.
export function stageInstruction(mode,index,agent){
  if(mode==='direct')return 'The user is asking you directly, inside a conversation that Claude Code owns through a saved session. You cannot see Claude’s private saved history; use this Relay thread and the project files. Answer the latest user request with the selected permissions: give advice when asked, and when implementation is requested and permissions allow it, edit files, run commands and verify the result. Claude does not take a turn after you. It receives your reply, and Relay’s record of the files you changed and the commands you ran, the next time the user asks it to continue, so say plainly what you changed, what you checked and what you left undone.';
  if(mode==='continued'||mode==='consult'){
    if(index===0)return mode==='consult'
      ? 'The user invited Codex into this saved Claude conversation. Write a focused brief for Codex using your saved context: the current task, accepted decisions, constraints, relevant files and image references, and the specific advice or implementation needed. Codex cannot see your private saved history. Do not implement the task in this stage. Relay will run Codex with the task’s selected permissions and return its result to this same session.'
      : 'Answer the latest user request using your saved context. If Codex would help with design, review or implementation, write a self-contained brief including the task, decisions, constraints and relevant file/image paths, then end your reply with the exact standalone line [[relay:consult-codex]]. Relay will run Codex once with the task’s selected permissions and return the result to you. Only emit that line to request an actual consultation, never merely quote it. Otherwise answer normally.';
    if(index===1)return 'Carry out Claude’s latest brief and the user’s request with the selected permissions. You cannot see Claude’s private imported history; use the brief, this Relay thread and relevant project files. Provide advice when requested; when implementation is requested and permissions allow it, edit files, run commands, use available tools and verify the result. Report actual changes, checks and missing context. Relay returns your result to Claude in the same saved session.';
    return 'Continue the user’s task in your existing saved session using Codex’s result above. Account for changes and checks Codex already completed; inspect the current files before further edits and do not repeat completed work. Address useful findings and explicit disagreements. The user’s request and current permissions still govern any implementation. Do not request another consultation in this task; report the result to the user.';
  }
  const set=instructions[mode];
  if(mode==='discuss'||mode==='team')return set[index];
  if(set?.[agent])return set[agent];
  return route(mode).length>1?forward[agent]:null;
}

// A handoff brief must carry the goal, at least one decision or assumption, and a next action,
// and must not merely repeat the previous brief. Returns a list of problems (empty when usable).
const heading=name=>new RegExp('^\\s*(#{1,4}\\s*|\\*\\*)\\s*'+name,'im');
const words=text=>new Set(String(text).toLowerCase().match(/[a-z0-9']{3,}/g)||[]);
export function similarity(a,b){
  const x=words(a),y=words(b);
  if(!x.size||!y.size)return 0;
  let shared=0;for(const w of x)if(y.has(w))shared++;
  return shared/(x.size+y.size-shared);
}
export function briefProblems(text,previous){
  const problems=[];
  if(!section(text,'goal')?.trim()||!(section(text,'decisions')||section(text,'assumptions'))?.trim()||!section(text,'next action')?.trim())problems.push('the goal, decisions or assumptions, and next action must contain useful text');
  if(!heading('goal').test(text))problems.push('it has no Goal section');
  if(!heading('(decisions|assumptions)').test(text))problems.push('it records no Decisions or Assumptions');
  if(!heading('next action').test(text))problems.push('it has no Next action');
  if(previous&&similarity(text,previous)>0.8)problems.push('it repeats the previous brief without adding anything new');
  return problems;
}

// Structural checks for each stage's output. Each returns a list of problems (empty when usable).
// Passing proves the output has the shape the next stage needs, not that its reasoning is good.
export function stageProblems(stage,text,previous){
  const problems=[];
  switch(stage.role){
    case 'understand':return briefProblems(text,previous);
    case 'challenge':
      if(objections(text)===null)problems.push('it has no "## Objections" section (write "None" under it if nothing blocks the plan)');
      break;
    case 'revise':
      if(section(text,'resolutions?')==null)problems.push('it has no "## Resolutions" section answering each objection');
      if(previous&&similarity(text,previous)>0.85)problems.push('it restates the previous plan without changing it or answering the objections');
      break;
    case 'decide':
      for(const [name,label] of [['chosen approach','Chosen approach'],['objections','Objections and resolutions'],['next action','Next action'],['acceptance checks?','Acceptance checks']])
        if(section(text,name)==null)problems.push('it has no "## '+label+'" section');
      break;
    case 'assign':{
      for(const [name,label] of [['chosen approach','Chosen approach'],['next action','Next action'],['acceptance checks?','Acceptance checks']])
        if(section(text,name)==null)problems.push('it has no "## '+label+'" section');
      const a=assignments(text);
      if(!a.found)problems.push('it has no fenced relay-assignments block');
      else if(a.problem)problems.push('its relay-assignments block '+a.problem);
      break;
    }
    case 'verify':
      if(verdict(text)===null)problems.push('it has no "## Verdict" of Pass, Changes needed, or Could not verify');
      break;
    default:
      if(stage.brief)return briefProblems(text,previous);
  }
  return problems;
}

// Resolve from the inherited PATH before entering the user's project directory.
// On Windows an npm-installed CLI is a .cmd shim; Relay runs the script it points to with Node,
// because .cmd files cannot be started safely without a shell.
export function executable(name) {
  return command(name)?.path ?? null;
}
// Provider errors that mean the chosen model cannot be used, rewritten as something the user can act on.
const modelProblem = /model[^\n]{0,120}(not supported|not available|does not exist|not found|unknown|invalid|no access|not have access)|(unknown|invalid|unsupported) model|model_not_found/i;
export function explainError(agent, message) {
  const text = String(message || '');
  if (agent === 'codex' && modelProblem.test(text))
    return 'This model isn’t available to your Codex login. Use Retry with model to run this step on another model; Settings → Codex model applies to new tasks only.\n\nDetails: ' + text;
  if (agent === 'claude' && modelProblem.test(text))
    return 'This model isn’t available to your Claude Code login. Use Retry with model to run this step on another model; Settings → Claude Code model applies to new tasks only (leave it blank for the default).\n\nDetails: ' + text;
  return text;
}

const kb = n => n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const attachmentLine = a => '- ' + a.path + ' (' + (a.kind === 'other' ? 'file' : a.kind) + ', ' + kb(a.size || 0) + ')';
// Keep the start (headings like "## Goal") and the end of a long earlier message.
export function shorten(text, limit) {
  if (text.length <= limit) return text;
  const marker = '\n…[middle of this message omitted]…\n';
  if (limit <= marker.length + 40) return text.slice(0, Math.max(0, limit));
  const head = Math.floor((limit - marker.length) * 0.4);
  return text.slice(0, head) + marker + text.slice(text.length - (limit - marker.length - head));
}

// The project notebook as agents receive it: accepted decisions and the user's notes. The app's
// "What agents receive" preview uses this same function, so the preview matches the prompt exactly.
export const notesLimit = 4000;
const profileLabels = {engine:'Engine', projectFile:'Project file', setup:'Setup', platforms:'Platforms', look:'Look and perspective', plugins:'Key plugins', pixelScale:'In-game pixel scale', rules:'Working rules'};
// The project profile as agents receive it: short labelled lines, empty fields left out.
export function profileLines(profile={}) {
  const lines = [];
  for (const [k, label] of Object.entries(profileLabels)) {
    const v = profile[k];
    if (v == null || v === '') continue;
    const text = k === 'pixelScale' ? v + '× (one sprite pixel is drawn ' + v + ' screen pixels wide)' : String(v);
    lines.push(text.includes('\n') ? '- ' + label + ':\n' + text.split('\n').map(l => '  ' + l).join('\n') : '- ' + label + ': ' + text);
  }
  return lines.length ? ['Project profile (set by the user):', ...lines] : [];
}
export function projectContext(decisions=[], notes='', profile={}) {
  const lines = [...profileLines(profile)];
  const accepted = decisions.filter(d => d.status === 'accepted');
  if (accepted.length) lines.push('Project decisions the user has accepted (follow them unless the latest request overrides them):', ...accepted.map(d => '- ' + d.text));
  const text = String(notes || '').trim().slice(0, notesLimit);
  if (text) lines.push('Project notes from the user (goals, rules, reference files and open questions; the latest request takes priority):', text);
  return lines;
}

// The roles the user gave each agent in this session's Team setup (read fresh each turn). Both agents see
// every role so each knows what its partner is responsible for. Empty when no roles are set.
export function teamLines(team, agent, changed=false) {
  if (!team) return [];
  const roles = [['codex','Codex'],['claude','Claude Code'],['both','Both agents']]
    .map(([key,label]) => [label, String(team[key]?.roles || '').trim()]).filter(([,text]) => text);
  // Clearing every role mid-task must still be announced: earlier assignments live on in the conversation
  // and in resumed agent sessions.
  if (!roles.length) return changed ? ['Team roles: the user changed Team setup during this task and no roles are set now. Any earlier role assignments no longer apply; divide the work as the task needs. The user’s latest messages take priority.'] : [];
  const self = {codex:'Codex', claude:'Claude Code'}[agent];
  return ['Team roles the user set for this session'+(changed ? ' (the user changed them during this task; these replace the earlier roles)' : '')+'. '+
    (self ? 'You are '+self+'. ' : '')+'Take on your roles and the shared ones, and rely on your partner for theirs: hand work in their area to them and review it rather than redoing it. The user’s latest messages take priority over these roles.',
    ...roles.map(([label,text]) => label+':\n'+text.slice(0,3000))];
}

// Prompt layout: the parts that rarely change come first and the parts that change every turn come last,
// so consecutive turns share a long identical start. A cached-rate saving is not guaranteed: the prompt goes
// out as one message that changes every turn, and newer OpenAI models only reuse a cache at message
// boundaries. Check real usage before counting on it.
// Each earlier message is rendered the same way every turn (its own fixed cap, never cut against a
// shrinking budget), and when the history is too long the oldest messages are dropped in large fixed
// steps, so the cut point stays put for many turns instead of moving with every new message.
export const promptLimit = 90000;
export const historyBudget = 70000;
export const messageLimit = 24000;
const historyStep = Math.floor(historyBudget / 4);
// The index of the first message to keep: the smallest whole step that brings the total under budget.
export function historyStart(sizes, budget=historyBudget, step=historyStep) {
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total <= budget) return 0;
  const cut = Math.ceil((total - budget) / step) * step;
  let before = 0, i = 0;
  while (i < sizes.length && before < cut) before += sizes[i++];
  return i;
}
const handoffFloor = 4000;
const directionsHeader = 'Messages the user added to this task, in chronological order. Handle them together as updates to the ongoing task. They take priority over earlier plans and decisions; revise anything they affect:';
// The user's added messages within `space` characters. The newest is never shortened; older ones share an
// even cap and are marked, and when even a short excerpt of each does not fit, the oldest are dropped with a count.
export function fitDirections(list, space) {
  const line = (d, cap) => cap == null || d.length <= cap ? '- ' + d : '- (shortened) ' + shorten(d, cap);
  const size = (older, cap) => older.reduce((a, d) => a + line(d, cap).length + 1, 0);
  const whole = [directionsHeader, ...list.map(d => line(d))];
  if (whole.join('\n').length <= space) return whole;
  const newest = list.at(-1);
  const avail = space - directionsHeader.length - line(newest).length - 60;
  let older = list.slice(0, -1), dropped = 0;
  const minCap = 300;
  while (older.length && size(older, minCap) > avail) { older = older.slice(1); dropped++; }
  // The largest cap that fits.
  let lo = Math.min(minCap, ...older.map(d => d.length)), hi = Math.max(0, ...older.map(d => d.length));
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (size(older, mid) <= avail) lo = mid; else hi = mid - 1; }
  return [directionsHeader, ...(dropped ? ['- [' + dropped + ' earlier added message' + (dropped === 1 ? '' : 's') + ' omitted]'] : []),
    ...older.map(d => line(d, lo)), line(newest)];
}
export function buildPrompt(agent, messages, handoff, edits, mode, stageInstruction, extras={}) {
  const role = mode==='collaborate'||agent==='codex'&&(mode==='continued'||mode==='consult'||mode==='direct')
    ? 'You are a collaborating agent for design, review and implementation.'
    : {codex:'You are the design and ideas partner.',claude:'You are the implementation partner.'}[agent];
  // A resumed Codex thread (extras.resumed: {headChanged, briefing}) already holds the fixed rules, the project
  // context and every earlier message, so only what is new is sent: context only when it changed.
  const resumed = extras.resumed;
  const context = [...projectContext(extras.decisions||[], extras.notes, extras.profile), ...teamLines(extras.team, agent, extras.teamChanged)];
  // The core briefing (essential rules, project context and, in the handoff, the task goal) is repeated every
  // resumed turn: Codex may have compacted its memory of the first turn into a summary that dropped them.
  const head = resumed
    ? ['Relay: you are continuing your earlier session in this conversation between the user and two AI agents, Codex and Claude Code. Only the messages added since your last turn follow; Relay’s saved conversation is the record, so if you do not clearly remember an earlier point, say so rather than guess. Your instructions for this turn follow the messages.',
      'Core Relay rules, repeated each turn: refer to project files by project-relative path in backticks; share images with Markdown image syntax and descriptive alt text, wrapping paths with spaces in angle brackets; the user’s latest messages take priority over earlier plans.',
      ...(resumed.headChanged ? (context.length ? ['The project context or team roles changed since your last turn. They are now:', ...context] : ['The project profile, decisions, notes and team roles were cleared since your last turn; earlier versions no longer apply.'])
        : context.length ? ['Current project context and team roles (unchanged):', ...context] : [])]
    : ['This is a conversation in Relay between the user and two AI agents, Codex and Claude Code.',
      'When sharing an image in your reply, use Markdown image syntax with descriptive alt text and its project-relative file path or HTTPS URL. Wrap paths containing spaces in angle brackets.',
      'When you refer to a project file, write its project-relative path in backticks (for example `src/app.js`); the user can click it to open the file.',
      'Your instructions for this turn follow the conversation below.', ...context];
  const done = messages.filter(m => extras.protectHistory ? m.stage!=='Withdrawn'&&!['skipped','held'].includes(m.state)&&!!m.text : m.state === 'done');
  const user = done.findLast(m => m.author === 'user');
  const tail = ['Your instructions for this turn. ' + role,
    'Be concise by default. Progress updates should be one or two sentences with a new finding, blocker or meaningful milestone. Final replies should lead with the outcome, then essential changes, verification and unresolved issues. Skip repeated plans, chronological recaps, embellishment and empty sections. Handoffs carry new decisions, constraints, evidence and next action; a passing review can be short. Expand when the user asks or correctness needs detail. Do not shorten code, omit requirements or weaken verification to meet a length target.',
    edits ? 'Make project changes only when requested by the user.' : 'This turn is read-only. Give your answer in chat.',
    stageInstruction || (handoff ? stageInstructionFor(agent, mode) : 'Answer the latest user request in light of this conversation.'),
    ...(extras.continuity ? briefing(extras.continuity) : []),
    ...(extras.todos ? [todoInstruction(extras.todos)] : []),
    ...(extras.work ? ['Entries from another agent may carry "filesChanged" and "commandsRun": Relay recorded these from that agent’s tool calls. Inspect those files before relying on or repeating the work.'] : []),
    ...(extras.questions ? [questionInstruction(extras.questions)] : []),
    ...(resumed?.briefing || [])];
  if(extras.goal&&extras.goal!==user?.text)
    tail.push('Task goal (the request that started this task):',extras.goal.slice(0,6000));
  const directionsAt = tail.length; // filled in once the rest of the prompt is measured
  if(extras.evidence){
    const {files=[],checks=[]}=extras.evidence;
    tail.push('Recorded evidence from the implementation (captured from the agent’s tool calls, independent of its report):',
      files.length?'Files changed: '+files.slice(0,80).join(', '):'Files changed: none recorded.',
      checks.length?'Commands run:\n'+checks.slice(-30).map(c=>(c.ok?'  ✓ ':'  ✗ ')+c.command+(c.exit!=null?' (exit '+c.exit+')':'')).join('\n'):'Commands run: none recorded.');
  }
  if(extras.note)tail.push(extras.note);
  const attached=extras.attachments||[];
  if(attached.length){
    tail.push('The user attached these files to the request. They are saved in the project folder; open them with your tools (images and PDFs can be read directly):',...attached.map(attachmentLine));
    if(agent==='codex'&&attached.some(a=>a.kind==='image'))tail.push('The attached images are also included with this prompt.');
  }
  if (extras.directions?.length) {
    // Added messages share what is left after the essentials: the latest request (in the history or restated)
    // and a minimum of the latest handoff are reserved first.
    const essentials = head.join('\n').length + tail.join('\n').length + 200
      + (user ? JSON.stringify(user.text).length + 80 : 0) + handoffFloor;
    tail.splice(directionsAt, 0, ...fitDirections(extras.directions, promptLimit - essentials));
  }
  const pieces = done.map(entry => {
    const files = entry.attachments?.length ? {attachments: entry.attachments.map(a => a.path)} : {};
    // Relay's own record of another agent's work (not its report), for a session owner catching up.
    if (extras.work && entry.author !== 'user' && entry.author !== agent) {
      if (entry.files?.length) files.filesChanged = entry.files.slice(0, 40);
      if (entry.checks?.length) files.commandsRun = entry.checks.slice(-15).map(c => (c.ok ? 'ok: ' : 'failed: ') + c.command);
    }
    // The latest user request is never shortened; everything else has its own fixed cap.
    return JSON.stringify({ ...(extras.protectHistory?{id:entry.id,state:entry.state,previousMessage:entry.contextPrevious??null}:{}), author: entry.author, text: extras.protectHistory||entry === user ? entry.text : shorten(entry.text, messageLimit), ...files });
  });
  const fixed = head.join('\n').length + tail.join('\n').length + 200;
  const room = promptLimit - fixed;
  const sizes = pieces.map(p => p.length + 1);
  // The trial may omit older agent reports, never silently cut protected user wording or working history.
  // A caller receiving null must use the ordinary prompt, with the trial recorded as bypassed.
  if(extras.protectHistory){
    if(sizes.reduce((a,b)=>a+b,0)>historyBudget||fixed+sizes.reduce((a,b)=>a+b,0)>promptLimit)return null;
    return [...head,'Conversation in chronological order (JSON lines):',...pieces,'',...tail].join('\n');
  }
  const userIndex = done.indexOf(user);
  const restated = 'The user’s latest request (earlier in this task):';
  // A fixed history budget keeps the cut point stable; it only shrinks when the head and tail are unusually large.
  // The latest request is always included: when the cut drops it, it is repeated at the end, so its space is
  // reserved before the history is chosen. Cutting more can only drop it, so this settles in two passes.
  let start = 0, reserve = 0;
  for (;;) {
    start = historyStart(sizes, Math.max(0, Math.min(historyBudget, room - reserve - handoffFloor)));
    const need = user && userIndex < start ? user.text.length + restated.length + 2 : 0;
    if (need <= reserve) break;
    reserve = need;
  }
  const omitted = n => '[' + n + ' earlier message' + (n === 1 ? '' : 's') + ' omitted]';
  const history = pieces.slice(start);
  // The latest agent reply is the handoff this turn builds on: when the cut drops it, keep it anyway,
  // shortened to the space that is left.
  const reply = done.findLastIndex(m => m.author !== 'user');
  let kept = null;
  if (reply >= 0 && reply < start) {
    const entry = done[reply];
    const space = room - reserve - sizes.slice(start).reduce((a, b) => a + b, 0)
      - JSON.stringify({ author: entry.author, text: '' }).length - 200;
    // JSON escaping can lengthen the text by up to six times, so search for the longest excerpt whose
    // rendered line fits rather than subtracting the overflow, which can overshoot to nothing.
    const empty = JSON.stringify({ author: entry.author, text: '' }).length;
    const render = limit => JSON.stringify({ author: entry.author, text: shorten(entry.text, limit) });
    let lo = 0, hi = Math.min(space, messageLimit, entry.text.length);
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (render(mid).length - empty <= space) lo = mid; else hi = mid - 1; }
    if (lo >= Math.min(200, entry.text.length)) kept = render(lo);
  }
  if (kept) {
    if (start > reply + 1) history.unshift(omitted(start - reply - 1));
    history.unshift(kept);
    if (reply) history.unshift(omitted(reply));
  } else if (start) history.unshift(omitted(start));
  if (user && userIndex < start) tail.push(restated, user.text);
  if (resumed && !history.length) history.push('(none)');
  return [...head, resumed ? 'Messages added since your last turn, in chronological order (JSON lines):' : 'Conversation in chronological order (JSON lines):', ...history, '', ...tail].join('\n');
}
function stageInstructionFor(agent,mode){
  const index=route(mode).indexOf(agent);
  return stageInstruction(mode,index,agent)||forward[agent];
}

// The user's Codex Windows sandbox mode ("[windows] sandbox = ..." in Codex's config.toml), or null.
// Limited modes start Codex with --ignore-user-config, which also drops this setting; without a Windows
// sandbox Codex refuses every shell command, so a read-only reviewer could not even read a file.
// Only the mode the user set up is passed on: Relay never turns on a sandbox mode they have not installed.
export function windowsSandboxFrom(toml){
  let section='';
  for(const raw of String(toml??'').split(/\r?\n/)){
    const line=raw.replace(/\s+#.*$/,'').trim();
    const header=line.match(/^\[\s*([^\]]+?)\s*\]$/);
    if(header){section=header[1];continue;}
    const m=line.match(/^sandbox\s*=\s*["']([A-Za-z0-9_-]+)["']$/);
    if(m&&section==='windows')return m[1];
    const dotted=line.match(/^windows\.sandbox\s*=\s*["']([A-Za-z0-9_-]+)["']$/);
    if(dotted&&section==='')return dotted[1];
  }
  return null;
}
export function codexWindowsSandbox(){
  if(process.platform!=='win32')return null;
  const home=process.env.CODEX_HOME?.trim()||path.join(process.env.USERPROFILE||process.env.HOME||'','.codex');
  try{return windowsSandboxFrom(readFileSync(path.join(home,'config.toml'),'utf8'));}catch{return null;}
}

// Tools Claude Code may use for commands in a Project-edits turn with a permission grant. On Windows Claude
// Code may run commands through PowerShell as well as Bash, so both are enabled (each still asked in Relay).
export const commandTools=process.platform==='win32'?'Bash,PowerShell':'Bash';
// `permission`: a grant from permissions.mjs (Claude Code, Project edits only). With it, Claude may run
// commands, and each one Claude Code would ask about is asked in Relay through the permission-prompt tool;
// without it, commands stay unavailable as before. Reads and edits outside the folder stay refused by --restricted.
// Codex thread resume (agent-threads.mjs): `persist` saves the thread instead of --ephemeral; `thread` continues
// that saved thread with `exec … resume <id>`. Sandbox and config options belong to `exec`, so they come first.
export function launchArgs(agent, access, model, images=[], continuation=null, {windowsSandbox=codexWindowsSandbox(), permission=null, thread=null, persist=false, modelOptions={}}={}) {
  const {effort,speed}=cleanModelOptions(modelOptions);
  if(!['full','project','read'].includes(access))throw new Error('Unknown agent access mode.');
  if(agent==='codex'){
    if(thread!=null&&!/^[0-9a-f-]{8,64}$/i.test(thread))throw new Error('Invalid Codex thread ID.');
    const sandbox={full:'danger-full-access',project:'workspace-write',read:'read-only'}[access];
    // "--image=<file>" keeps each value to one file; Codex splits image lists on commas.
    const attach=images.filter(file=>!file.includes(',')).slice(0,5).map(file=>'--image='+file);
    const limited=access!=='full';
    // Full access keeps the user's config (and so its Windows sandbox) and needs no sandbox anyway.
    const keepSandbox=limited&&windowsSandbox&&/^[A-Za-z0-9_-]+$/.test(windowsSandbox)?['-c','windows.sandbox="'+windowsSandbox+'"']:[];
    const modelArgs=model||defaultCodexModel?['--model',model||defaultCodexModel]:[];
    const common=[...(effort?['-c','model_reasoning_effort='+JSON.stringify(effort)]:[]),...(speed?['-c','service_tier='+JSON.stringify(speed==='fast'?'fast':'default')]:[]),'--json',...(persist||thread?[]:['--ephemeral']),...(limited?['--ignore-user-config']:[]),
      '--skip-git-repo-check','-c','approval_policy="never"',...keepSandbox,'--sandbox',sandbox];
    if(thread)return ['exec',...common,'resume',thread,...attach,...modelArgs,'-'];
    return ['exec',...attach,...modelArgs,...common,'-'];
  }
  const base=['-p','--verbose','--output-format','stream-json',...(effort?['--effort',effort]:[]),...(speed?['--settings',JSON.stringify({fastMode:speed==='fast'})]:[])];
  if(continuation){
    base.push('--resume',continuation.ready?continuation.native_id:continuation.archive);
    if(!continuation.ready)base.push('--fork-session','--session-id',continuation.native_id);
  }else if(thread){
    if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(thread))throw new Error('Invalid Claude session ID.');
    base.push('--resume',thread);
  }else if(!persist)base.push('--no-session-persistence');
  if(model)base.push('--model',model);
  if(access==='full')return [...base,'--permission-mode','bypassPermissions'];
  const ask=!!permission&&access==='project';
  return [...base,'--restricted','--strict-mcp-config',...(ask?permission.args():[]),'--tools',access==='project'?(ask?'Read,Glob,Grep,Edit,Write,'+commandTools:'Read,Glob,Grep,Edit,Write'):'Read,Glob,Grep',
    '--permission-mode',access==='project'?'acceptEdits':'dontAsk'];
}

// Turns CLI JSON events into answer text, phases, and recorded evidence (changed files, commands run).
const editTools=new Set(['Edit','Write','MultiEdit','NotebookEdit']);
// Command tools: an open one uses the longer command limit, and each finished one is saved as evidence.
const shellTools=new Set(['Bash','PowerShell']);
// Activity lines are shown in the live log. Strip likely secrets and keep them short; command output is never included.
export function redact(text, limit=160){
  let value=String(text??'').replace(/\s+/g,' ').trim()
    .replace(/(authorization:\s*(?:bearer\s+|basic\s+|token\s+)?|bearer\s+)[^\s"']+/gi,'$1•••')
    .replace(/((?:api[_-]?key|token|secret|password|passwd|pwd|auth)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi,'$1•••')
    .replace(/(--?(?:api[_-]?key|token|secret|password|auth)[= ])("[^"]*"|'[^']*'|\S+)/gi,'$1•••')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{12,})\b/g,'•••')
    .replace(/:\/\/[^\s/:@]+:[^\s/@]+@/g,'://•••@');
  return value.length>limit?value.slice(0,limit-1)+'…':value;
}
const toolLabel=(name,input={})=>{
  const target=input.file_path||input.notebook_path||input.path||input.pattern||input.url||input.query||'';
  if(name==='Bash'||name==='PowerShell')return {kind:'command',text:redact(input.command)};
  if(editTools.has(name))return {kind:'edit',text:'Edited '+redact(target,140)};
  if(name==='Read')return {kind:'read',text:'Read '+redact(target,140)};
  if(name==='Glob'||name==='Grep')return {kind:'search',text:'Searched '+redact(target,140)};
  return {kind:'tool',text:redact(name+(target?' '+target:''),140)};
};
// Child agents (Claude Code's Agent/Task tool), as recorded in test/fixtures/claude-subagent.jsonl:
// - the parent's assistant event has a tool_use named Agent (or Task) whose id becomes the child's ref;
// - system task_started carries that tool_use_id, the task id, description, subagent_type and spawn_depth;
// - every event the child itself produces has parent_tool_use_id = that ref, and its assistant events
//   name the model; its text is the child's, never part of the parent's answer;
// - system task_progress / task_updated / task_notification report activity and the final status.
// Codex's `exec --json` stream reports no child agents (test/fixtures/codex-subagent.jsonl), so Codex
// runs have no child records and say so instead of showing an empty tree.
export const childTracking={claude:1,codex:0};
const agentTools=new Set(['Agent','Task']);
const childStates={completed:'done',done:'done',success:'done',failed:'error',error:'error',killed:'stopped',stopped:'stopped',cancelled:'stopped'};
// `prompting`: whether Relay could ask the user during this run (permissions.mjs). It decides how a
// denial is described: asked and declined (or unanswered), or blocked by policy with nobody asked.
export function createParser(agent,{prompting=false}={}){
  const state={answer:'',providerError:'',limit:null,files:[],checks:[],pending:new Map(),open:new Set(),children:new Map(),tasks:new Map()};
  const addFile=file=>{if(file&&!state.files.includes(file)&&state.files.length<200)state.files.push(String(file));};
  const addCheck=check=>{if(state.checks.length<60)state.checks.push(check);};
  function feed(e){
    const out={};
    const act=entry=>{(out.activity||=[]).push(entry);};
    // A child record changed: report it once per event (out.children), at most 50 children per turn.
    const child=(ref,patch,at=Date.now())=>{
      if(!ref)return null;
      let c=state.children.get(ref);
      if(!c){
        if(state.children.size>=50)return null;
        c={ref,parent:null,task:null,label:'',assignment:'',model:null,modelSource:null,state:'running',detail:null,depth:null,started:at,finished:null,lastOutput:null};
        state.children.set(ref,c);
      }
      // A final state is kept: a late progress event doesn't make a finished child look running again.
      const final=c.state!=='running';
      for(const [k,v] of Object.entries(patch))if(v!=null&&!(final&&['state','finished','detail'].includes(k)))c[k]=v;
      (out.children||=new Set()).add(c);
      return c;
    };
    const sub=agent==='claude'?e.parent_tool_use_id||null:null;
    if (['error','turn.failed','rate_limit_event'].includes(e.type) || e.type === 'result' && e.is_error) {
      const limit = providerLimit(e);
      // Keep a reset time an earlier event reported (e.g. rate_limit_event, then an error result without one).
      if (limit) state.limit = !limit.resetAt && state.limit?.resetAt ? {...limit, resetAt: state.limit.resetAt} : limit;
    }
    if(agent==='codex'){
      const item=e.item||{};
      if(e.type==='item.started'){
        out.phase=item.type==='command_execution'?'Running a command':item.type==='file_change'?'Editing files':'Working';
        if(item.type==='command_execution'){state.open.add(item.id??'command');if(item.command)act({kind:'command',text:redact(item.command)});}
      }
      if(e.type==='item.completed'){
        if(item.type==='agent_message'){state.answer+=(state.answer?'\n\n':'')+item.text;out.phase='Writing response';}
        if(item.type==='file_change')for(const change of item.changes||[]){addFile(change.path);act({kind:'edit',text:(change.kind==='add'?'Created ':change.kind==='delete'?'Deleted ':'Edited ')+redact(change.path,140)});}
        if(item.type==='command_execution'){
          state.open.delete(item.id??'command');
          if(item.command){addCheck({command:String(item.command).slice(0,300),ok:item.exit_code===0,exit:item.exit_code??null});act({kind:item.exit_code===0?'done':'failed',text:(item.exit_code===0?'Finished: ':'Failed (exit '+(item.exit_code??'?')+'): ')+redact(item.command,120)});}
        }
      }
      if(e.type==='error'||e.type==='turn.failed')state.providerError=e.error?.message||e.message||'Codex could not complete this turn.';
    } else if(e.type==='assistant'){
      // A child's own output: its model is reported here, and its text stays out of the parent's answer.
      const owner=sub?child(sub,{lastOutput:Date.now(),...(e.message?.model?{model:e.message.model,modelSource:'reported'}:{})}):null;
      const prefix=owner?'↳ '+(owner.label||'Child agent')+': ':'';
      for(const part of e.message?.content||[]){
        if(part.type==='text'&&!sub){state.answer+=(state.answer?'\n\n':'')+part.text;out.phase='Writing response';}
        if(part.type==='tool_use'){
          if(!sub)out.phase='Using '+part.name;
          // Files and commands from a child are still this turn's work, so they stay in the evidence.
          if(editTools.has(part.name))addFile(part.input?.file_path||part.input?.notebook_path);
          if(shellTools.has(part.name)&&part.input?.command){state.pending.set(part.id,String(part.input.command).slice(0,300));state.open.add(part.id);}
          if(agentTools.has(part.name)){
            child(part.id,{parent:sub,label:redact(part.input?.subagent_type||'',60)||'Child agent',assignment:redact(part.input?.description||part.input?.prompt||'',160)});
            state.open.add(part.id);
            act({kind:'tool',text:prefix+'Started child agent: '+redact(part.input?.description||part.input?.subagent_type||'',120)});
          }else{const label=toolLabel(part.name,part.input||{});act({...label,text:prefix+label.text});}
        }
      }
    } else if(e.type==='user'){
      if(sub)child(sub,{lastOutput:Date.now()});
      for(const part of e.message?.content||[]){
        if(part.type!=='tool_result')continue;
        state.open.delete(part.tool_use_id);
        // The Agent tool's own result: the resolved model, and for a child that ran in the foreground,
        // its end. A background child only reports "launched" here; it ends with task_notification.
        const c=state.children.get(part.tool_use_id);
        if(c&&!sub){
          const r=e.tool_use_result&&typeof e.tool_use_result==='object'?e.tool_use_result:{};
          const background=r.isAsync||r.status==='async_launched';
          child(c.ref,{...(r.resolvedModel&&!c.model?{model:String(r.resolvedModel),modelSource:'reported'}:{}),...(r.agentId?{task:String(r.agentId)}:{}),
            ...(part.is_error?{state:'error',finished:Date.now(),detail:'The Agent tool reported an error.'}:!background?{state:'done',finished:Date.now()}:{})});
        }
        if(!state.pending.has(part.tool_use_id))continue;
        const command=state.pending.get(part.tool_use_id);
        addCheck({command,ok:!part.is_error,exit:null});
        act({kind:part.is_error?'failed':'done',text:(part.is_error?'Failed: ':'Finished: ')+redact(command,120)});
        state.pending.delete(part.tool_use_id);
      }
    } else if(e.type==='system'&&/^task_/.test(e.subtype||'')){
      const ref=e.tool_use_id||state.tasks.get(e.task_id);
      if(e.task_id&&e.tool_use_id)state.tasks.set(e.task_id,e.tool_use_id);
      if(e.subtype==='task_started'&&ref)child(ref,{task:e.task_id?String(e.task_id):null,label:redact(e.subagent_type||'',60)||null,assignment:redact(e.description||'',160)||null,depth:Number.isInteger(e.spawn_depth)?e.spawn_depth:null,state:'running'});
      if(e.subtype==='task_progress'&&ref)child(ref,{lastOutput:Date.now()});
      const status=e.subtype==='task_notification'?e.status:e.subtype==='task_updated'?e.patch?.status:null;
      if(ref&&status&&childStates[status]){
        // Relay's clock, like the start time: durations never mix two clocks.
        child(ref,{state:childStates[status],finished:Date.now(),detail:childStates[status]==='done'?null:'Reported '+redact(status,40)+'.'});
        state.open.delete(ref);
      }
    } else if(e.type==='result'){
      if(e.is_error||e.subtype!=='success')state.providerError=e.result||e.errors?.join('\n')||'Claude could not complete this turn.';
      else if(!state.answer)state.answer=e.result||'';
      if(e.permission_denials?.length){
        const tools=[...new Set(e.permission_denials.map(d=>d.tool_name))].join(', ');
        state.denials=e.permission_denials.map(d=>({tool:String(d.tool_name||''),id:d.tool_use_id||null}));
        state.answer+='\n\n'+(prompting?'Not allowed: '+tools+' (declined or unanswered in Relay, or outside what this turn may do).':'Blocked by policy (Relay could not ask you): '+tools+'.');
      }
    }
    return out;
  }
  return {feed,state,evidence:()=>({files:[...state.files],checks:[...state.checks]}),children:()=>[...state.children.values()].map(c=>({...c}))};
}

// Inactivity limits (Settings). A run is stopped only after this long with no events; while a command
// is open (started but not finished) the longer limit applies, because builds and tests can be silent.
export const defaultTimeouts={idleMinutes:20,commandMinutes:60};
export function timeoutsFrom(settings){
  const pick=(value,fallback)=>{const n=Number(value);return Number.isFinite(n)&&n>=1&&n<=1440?n:fallback;};
  return {idle:pick(settings?.idleMinutes,defaultTimeouts.idleMinutes)*60000,command:pick(settings?.commandMinutes,defaultTimeouts.commandMinutes)*60000};
}
const minutes=ms=>{const m=Math.round(ms/60000);return m>=1?m+' minute'+(m===1?'':'s'):Math.round(ms/1000)+' seconds';};

// `permissions`: {broker, meta} (permissions.mjs; handoff.mjs and pair.mjs pass it). For a Claude Code turn
// with Project edits, a grant is opened for this run only; while a request waits for the user the inactivity
// limit is paused, and the grant is closed (pending requests cancelled, i.e. denied) when the run ends.
export async function runAgent(options) {
  const {agent, access=options.edits?'project':'read', permissions, signal} = options;
  const grant = permissions?.broker && agent === 'claude' && access === 'project' && !signal?.aborted
    ? await permissions.broker.open({...permissions.meta, agent, access, folder: options.folder}) : null;
  try { return await runProcess({...options, access, grant}); }
  finally { await grant?.close('cancelled'); }
}
// Git commands launched by either CLI inherit this runtime setting; no Git config file is changed.
export function agentEnvironment(source=process.env, platform=process.platform) {
  const env={...source};
  if(platform!=='win32')return env;
  const names=new Map();
  const invalid=detail=>new Error('Cannot enable Git long paths for the agent: '+detail+'. Correct the inherited GIT_CONFIG_* environment and restart Relay.');
  // Windows environment names are case-insensitive, including when supplied as a plain object.
  for(const name of Object.keys(env)) {
    const key=name.toUpperCase();
    if(!/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)||env[name]===undefined)continue;
    if(names.has(key))throw invalid('duplicate '+key);
    names.set(key,name);
  }
  const get=key=>env[names.get(key)];
  const raw=get('GIT_CONFIG_COUNT')??'';
  const count=raw===''?0:Number(raw);
  if((raw!==''&&!/^\d+$/.test(raw))||!Number.isSafeInteger(count)||count>=2147483647)
    throw invalid('GIT_CONFIG_COUNT must be a non-negative integer');
  // Bound validation by the actual environment size, even for a corrupt enormous count.
  if(count>names.size/2)throw invalid('GIT_CONFIG_COUNT refers to missing key/value pairs');
  for(let i=0;i<count;i++) {
    if(typeof get('GIT_CONFIG_KEY_'+i)!=='string'||!get('GIT_CONFIG_KEY_'+i))throw invalid('missing or empty GIT_CONFIG_KEY_'+i);
    if(typeof get('GIT_CONFIG_VALUE_'+i)!=='string')throw invalid('missing GIT_CONFIG_VALUE_'+i);
  }
  // Do not silently overwrite even inactive entries beyond the declared count.
  if(names.has('GIT_CONFIG_KEY_'+count)||names.has('GIT_CONFIG_VALUE_'+count))
    throw invalid('GIT_CONFIG_COUNT conflicts with an existing entry at index '+count);
  env[names.get('GIT_CONFIG_COUNT')||'GIT_CONFIG_COUNT']=String(count+1);
  env['GIT_CONFIG_KEY_'+count]='core.longpaths';
  env['GIT_CONFIG_VALUE_'+count]='true';
  return env;
}

// `thread`: {id} continues a saved native session, {id:null} starts a saved one.
// onThread receives its confirmed ID. A rejection carries `beforeWork` when the Codex CLI exited
// before reporting a thread or any item, i.e. nothing of the turn can have run (a resume of a missing thread).
function runProcess({agent, model, modelOptions={}, folder, prompt, access, images=[], continuation=null, thread=null, onThread, onSession, timeouts=timeoutsFrom(), onUpdate, onUsage, onEvidence, onActivity, onChildren, signal, grant=null}) {
  return new Promise((resolve, reject) => {
    const bin = command(agent);
    if (!bin) return reject(Object.assign(new Error(agent + ' CLI was not found. Check Settings → Agent setup.'), {beforeWork: true}));
    const threadArgs = thread ? {thread: thread.id||null, persist: true} : {};
    // Only the grant is passed, so the Codex Windows sandbox default (codexWindowsSandbox) still applies.
    const args = [...bin.args, ...launchArgs(agent,access,model,agent==='codex'?images:[],continuation,{permission:grant,modelOptions,...threadArgs})];
    const child = spawn(bin.file, args, {cwd: folder, env: agentEnvironment(), shell: false, windowsHide: true, stdio: 'pipe'});
    const parser = createParser(agent,{prompting:!!grant});
    const readUsage=invocationMeter(agent,{resumed:!!continuation||!!thread?.id});
    let asking = false, worked = false;
    let diagnostic = '', timedOut = null, evidenceKey = '', lastEvent = Date.now(), sessionError=null, confirmedSession=false;
    const kill = () => {
      if (!child.pid || child.exitCode !== null) return;
      if (process.platform === 'win32') {
        execFile(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true}, error => { if (error) child.kill(); });
      } else child.kill('SIGKILL');
    };
    signal.addEventListener('abort', kill, {once:true});
    if (signal.aborted) kill();
    // Checked often; the limit in force depends on whether a command is open right now.
    const limit = () => parser.state.open.size ? timeouts.command : timeouts.idle;
    const timer = setInterval(() => {
      // Waiting for the user's answer is not inactivity: the clock restarts when the answer arrives.
      const waiting = !!grant?.waiting();
      if (waiting !== asking) { asking = waiting; onUpdate?.(parser.state.answer, waiting ? 'Waiting for your permission' : 'Working'); }
      if (waiting) { lastEvent = Date.now(); return; }
      const quiet = Date.now() - lastEvent;
      if (timedOut || quiet < limit()) return;
      timedOut = {quiet, command: parser.state.open.size > 0}; kill();
    }, Math.max(50, Math.min(5000, timeouts.idle / 20)));
    child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2400); });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    const lines = createInterface({input: child.stdout, crlfDelay: Infinity});
    lines.on('line', line => {
      let e;
      try { e = JSON.parse(line); } catch { return; }
      lastEvent = Date.now();
      if(agent==='codex'){
        if(e.type==='thread.started'&&e.thread_id){worked=true;onThread?.(String(e.thread_id));}
        if(/^(turn|item)\./.test(e.type||''))worked=true;
      }
      if(continuation && e.type==='system' && e.subtype==='init'){
        try {
          if(e.session_id!==continuation.native_id)throw new Error('Claude returned an unexpected session ID.');
          onSession?.(e.session_id);confirmedSession=true;
        }catch(error){sessionError=error;kill();return;}
      }
      if(agent==='claude'&&thread&&e.type==='system'&&e.subtype==='init'){
        try{
          if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(e.session_id||'')||(thread.id&&thread.id!==e.session_id))throw new Error('Claude returned an unexpected session ID.');
          worked=true;onThread?.(e.session_id);confirmedSession=true;
        }catch(error){sessionError=error;kill();return;}
      }
      const usage = readUsage(e);
      if (usage) onUsage(agent==='codex' && !usage.model ? {...usage,model:model||defaultCodexModel,assumed:true} : usage);
      const {phase, activity, children} = parser.feed(e);
      if (children && onChildren) onChildren([...children].map(c => ({...c})));
      if (activity && onActivity) for (const entry of activity) onActivity({...entry, at: lastEvent});
      else if (onActivity) onActivity(null);
      if (phase) onUpdate(parser.state.answer, phase);
      const evidence = parser.evidence(), key = evidence.files.length + ':' + evidence.checks.length;
      if (onEvidence && key !== evidenceKey) { evidenceKey = key; onEvidence(evidence); }
    });
    const cleanup = () => { clearInterval(timer); signal.removeEventListener('abort', kill); };
    child.on('error', error => { cleanup(); reject(Object.assign(error, {beforeWork: !worked})); });
    child.on('close', code => {
      cleanup();
      const {answer, providerError} = parser.state;
      if(sessionError)return reject(sessionError);
      if (signal.aborted) return reject(new Error('Stopped by you.'));
      if (code !== 0 && !worked && agent === 'codex' && thread?.id) {
        const raw = String(diagnostic.trim() || 'Codex exited without starting.').slice(-1800);
        return reject(Object.assign(new Error(explainError(agent, raw)), {beforeWork: true, providerLimit: parser.state.limit || providerLimit({message: raw})}));
      }
      if (timedOut) return reject(new Error(timedOut.command
        ? 'A command the agent started produced no progress events for ' + minutes(timedOut.quiet) + ', so Relay stopped it. Raise “Silent command limit” in Settings if your builds or tests run longer.'
        : 'The agent sent no progress events for ' + minutes(timedOut.quiet) + ', so Relay stopped it. You can change this in Settings → Long-running tasks.'));
      if (code !== 0 || !answer.trim() || (agent === 'claude' && providerError) || parser.state.limit) {
        const raw = String(providerError || diagnostic.trim() || parser.state.limit?.reason || agent + ' exited without a response.').slice(-1800);
        return reject(Object.assign(new Error(explainError(agent, raw)), {providerLimit: parser.state.limit || providerLimit({message: raw})}));
      }
      if((continuation||agent==='claude'&&thread)&&!confirmedSession)return reject(new Error('Claude did not confirm its saved session. Relay will not start a replacement conversation.'));
      resolve(answer);
    });
  });
}
