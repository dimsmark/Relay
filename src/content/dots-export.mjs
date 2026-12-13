// This is a local, manually copied status sample, not a Dots connector.
// Never spread stored objects into this payload or fall back to arbitrary phase text.
import { routes, stageAgents } from '../../public/routes.js';

export const dotsTaskLimit = 20;
const agents = ['codex', 'claude'];
const states = new Set(['queued', 'running', 'done', 'error', 'stopped', 'paused',
  'blocked', 'asking', 'waiting_limit', 'held', 'interrupted', 'skipped']);
const phases = new Map([
  ['Answer', 'answering'], ['Consult', 'answering'], ['Continue', 'answering'],
  ['Brief Codex', 'planning'], ['Investigate', 'investigating'],
  ['Propose', 'planning'], ['Proposal', 'planning'], ['Plan', 'planning'], ['Design', 'planning'],
  ['Revise', 'planning'], ['Revise again', 'planning'], ['Revised plan', 'planning'], ['Options', 'planning'],
  ['Challenge', 'reviewing'], ['Re-challenge', 'reviewing'], ['Critique', 'reviewing'],
  ['Decide', 'deciding'], ['Build', 'coding'], ['Implementation', 'coding'],
  ['Fix', 'fixing'], ['Repair', 'fixing'], ['Review', 'reviewing'], ['Verify', 'reviewing'],
  ['Cross-review', 'reviewing'], ['Re-review', 'reviewing'], ['Re-verify', 'reviewing'], ['Merge', 'integrating'],
]);
const stateOf = value => states.has(value) ? value : 'unknown';
const countOf = value => Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 999) : 0;
const stampOf = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8640000000000000
  ? new Date(value).toISOString() : null;

// Pure allowlist boundary. Aliases are positional within this one sample; no raw IDs or hashes.
export function dotsPayload({ tasks = [], updatedAt = null } = {}) {
  return {
    schema: 'relay.dots-status.v1',
    updatedAt: stampOf(updatedAt),
    tasks: (Array.isArray(tasks) ? tasks : []).filter(t => t && typeof t === 'object').slice(0, dotsTaskLimit).map((task, index) => ({
      id: 'task-' + (index + 1),
      state: stateOf(task.state),
      executions: agents.flatMap(agent => {
        const run = (Array.isArray(task.executions) ? task.executions : []).find(r => r?.agent === agent);
        return run ? [{agent, state: stateOf(run.state), phase: phases.get(run.stage) || 'unknown',
          helpers: run.state === 'running' ? countOf(run.helpers) : 0}] : [];
      }),
    })),
  };
}

export const serializeDotsStatus = input => JSON.stringify(dotsPayload(input), null, 2);

// Read only the selected project's newest tasks. Runs are the latest recorded turn per agent,
// including side questions and both Build together lanes. Unknown telemetry is not invented.
export function projectDotsPreview(store, projectId, now = Date.now(), running = []) {
  const tasks = store.sessions(projectId).flatMap(s => store.tasks(s.id))
    .sort((a, b) => b.id - a.id).slice(0, dotsTaskLimit);
  const sessions = new Map();
  const rows = tasks.map(task => {
    if (!sessions.has(task.session)) sessions.set(task.session, {
      messages: store.messages(task.session), children: store.childRuns(task.session),
    });
    const {messages, children} = sessions.get(task.session);
    const live = running.find(job => job.id === task.id && job.projectId === projectId);
    const executions = agents.flatMap(agent => {
      const lane = live?.lanes?.[agent];
      if (lane) {
        const stage = Object.hasOwn(routes, task.mode) ? routes[task.mode]?.stages[live.step] : null;
        return [{agent, state: lane.state, stage: stage?.stage,
          helpers: children.filter(c => c.message === lane.message && c.state === 'running').length}];
      }
      const run = messages.findLast(m => m.task === task.id && m.author === agent && m.step != null);
      if (!run) return [];
      return [{agent, state: run.state, stage: run.stage,
        helpers: children.filter(c => c.message === run.id && c.state === 'running').length}];
    });
    // Queued tasks have no agent message yet. Use only the built-in route definition.
    if (!executions.length && task.state === 'queued') {
      const stage = Object.hasOwn(routes, task.mode) ? routes[task.mode]?.stages[task.start_step ?? 0] : null;
      for (const agent of stageAgents(stage)) executions.push({agent, state: 'queued', stage: stage.stage, helpers: 0});
    }
    return {state: task.state, executions};
  });
  return serializeDotsStatus({tasks: rows, updatedAt: now});
}
