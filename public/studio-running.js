// Several running tasks in one Studio room (Relay and the embedded widget share this).
// The room shows one featured task: its stages fill the board and its agent takes the lead. Every
// other running task still shows: its agent works at its desk, with ×2 when it runs two tasks.
import {routes} from './routes.js';

// running: [{id, agent, mode, step, started, ...}]. pick: the task the user chose in the Running list
// (kept until it finishes or another is chosen). prefer: the task to feature when nothing was picked
// (Relay: the open session's or this project's task). Otherwise the most recently started task.
export function featured(running, {pick=null, prefer=null}={}) {
  const list = running || [];
  return list.find(r => pick != null && r.id === pick)
    || list.find(r => prefer != null && r.id === prefer)
    || list.reduce((best, r) => !best || (r.started || 0) > (best.started || 0) ? r : best, null);
}

// How many running tasks each agent is working on right now.
export function agentLoad(running) {
  const load = {};
  for (const r of running || []) if (r.agent) load[r.agent] = (load[r.agent] || 0) + 1;
  return load;
}

// Stage board for a task known only by its workflow and step (another project's task).
export function stagesFor(row) {
  return (routes[row?.mode]?.stages || []).map((s, i) => ({agent: s.agent, stage: s.stage, when: s.when,
    status: i < row.step ? 'done' : i === row.step ? 'running' : 'waiting'}));
}

export const stageName = row => routes[row?.mode]?.stages?.[row?.step]?.stage || row?.phase || 'Working';

// What an agent is doing, reduced to a fixed label or a bare tool name ("Using Bash"), as the user allowed
// on 2026-12-05. Anything else (Work together's combined line, commands, file names, paths) gives null.
const SAFE_PHASES = new Set(['Starting', 'Working', 'Writing response', 'Running a command', 'Editing files',
  'Waiting for your permission', 'Picking up your message', 'Saving a restore point', 'Recording changes', 'Checking the folder',
  'Recording the starting point', 'Reviewing', 'Revising its review', 'Fixing its questions']);
export function safePhase(phase) {
  const text = typeof phase === 'string' ? phase.trim() : '';
  if (SAFE_PHASES.has(text)) return text;
  const tool = /^Using ([A-Za-z][A-Za-z0-9_.-]{0,59})$/.exec(text)?.[1];
  // MCP tools are named mcp__server__tool; show the tool part only.
  return tool ? 'Using ' + (tool.startsWith('mcp__') ? tool.split('__').pop() || 'a tool' : tool) : null;
}

// The embedded widget's view of running tasks (studio-widget.mjs), built field by field from Relay's
// running list. Shared: the project's name (allowed by the user on 2026-12-03, up to 80 characters),
// agent, workflow stage and timing, counts, and a safe activity label per agent (safePhase). Never the request,
// session title or id, folder path, prompts, messages, commands, file names or helper agents' assignments.
export function widgetRows(list, agents) {
  return (list || []).filter(r => agents.includes(r.agent)).map(r => ({
    id: Number(r.task) || 0, root: Number(r.root) || null, project: String(r.name || '').slice(0, 80), agent: r.agent,
    mode: typeof r.mode === 'string' ? r.mode.slice(0, 40) : '', step: Number(r.step) || 0, stage: stageName({mode: r.mode, step: r.step}).slice(0, 80),
    phase: safePhase(r.phase),
    lanes: Array.isArray(r.lanes) ? r.lanes.filter(l => agents.includes(l?.agent)).map(l => ({agent: l.agent,
      state: l.state === 'running' ? 'running' : 'finished',
      phase: safePhase(l.phase), started: Number(l.started) || null})) : null,
    started: Number(r.started) || null, stepStarted: Number(r.stepStarted) || null,
    helpers: Number(r.helpers) || 0, pending: Number(r.pending) || 0, stopping: !!r.stopping, pausing: !!r.pausing}));
}
