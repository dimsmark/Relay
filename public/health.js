// Session health: one plain line on the task card saying whether the work is fine, waiting, quiet or
// stuck, plus the record of every agent run behind it. Pure helpers shared by the browser and the tests.
// Silence is reported, never acted on: only the agent's own idle timeout (in agents.mjs) stops a turn.

export const quietAfter = 3 * 60000;
const names = {claude: 'Claude', codex: 'Codex', qwen: 'Qwen'};
const agentName = a => names[a] || a || 'Agent';

export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  return h + 'h ' + (m % 60) + 'm';
}

// Which model a run used, and how Relay knows:
// reported   the provider named it in its usage data;
// configured the turn was launched with it (the provider did not confirm it);
// recorded   stored by an older Relay that did not record the source;
// unknown    nothing was recorded.
export function runModel(m, taskOf = () => null) {
  const key = {claude: 'claudeModel', codex: 'codexModel'}[m.author];
  const fallback = m.author === 'codex' ? 'Codex default' : 'CLI default';
  if (m.model) return {name: m.model, source: m.model_source || 'recorded'};
  if (m.configured != null) return {name: m.configured || fallback, source: 'configured'};
  const t = key && taskOf(m.task);
  if (t && key in t) return {name: t[key] || fallback, source: 'configured'};
  return {name: 'unknown', source: 'unknown'};
}

// The agent runs of one durable task (all attempts, oldest first). Skipped stages and user messages
// are not runs.
export function runRecords(messages, taskOf) {
  return (messages || []).filter(m => m.author in names && m.state !== 'skipped' && m.stage !== 'Direction')
    .map(m => ({id: m.id, agent: m.author, stage: m.stage || '', attempt: m.attempt || 1, state: m.state,
      started: m.created, finished: m.finished ?? null, activity: m.activity ?? null, detail: m.detail || '',
      model: runModel(m, taskOf), tracking: m.child_tracking ?? null}));
}

// Child agents of one run, as a tree: [{...child, kids: [...]}]. A child whose parent is not among the
// run's children (or is missing) is shown at the top level rather than dropped. Cycles are ignored.
export function childTree(children = [], message) {
  const own = children.filter(c => c.message === message);
  const byRef = new Map(own.map(c => [c.ref, {...c, kids: []}]));
  const roots = [];
  for (const c of byRef.values()) {
    let p = c.parent != null ? byRef.get(c.parent) : null;
    for (let up = p, n = 0; up && n < 60; up = up.parent != null ? byRef.get(up.parent) : null, n++) if (up === c) { p = null; break; }
    (p ? p.kids : roots).push(c);
  }
  return roots;
}
// What Relay can say about a run's child agents:
// tracked (with a count), none (tracked, none started), unavailable (the provider's stream doesn't
// report them) or unrecorded (the run predates child tracking).
export function childStatus(run, children = []) {
  const n = children.filter(c => c.message === run.id).length;
  if (n) return {kind: 'tracked', count: n, running: children.filter(c => c.message === run.id && c.state === 'running').length};
  if (run.tracking === 1) return {kind: 'none', count: 0, running: 0};
  if (run.tracking === 0) return {kind: 'unavailable', count: 0, running: 0};
  return {kind: 'unrecorded', count: 0, running: 0};
}
// Child agents still running in a set of runs (for the task bar's "+N agents").
export function runningChildren(children = [], runIds) {
  const ids = new Set(runIds);
  return children.filter(c => ids.has(c.message) && c.state === 'running').length;
}

const isLimit = (run, limits, now) => {
  if (/usage limit|rate limit|limit (reached|hit)|quota/i.test(run?.detail || '')) return true;
  const lim = run && limits?.[run.agent];
  return !!lim && (!lim.resetAt || lim.resetAt > now);
};
const firstLine = text => String(text || '').split('\n').find(l => l.trim())?.trim() || '';

// task: the latest task of the chain ({state, note}); runs: runRecords(); lastMessage: latest non-skipped
// stage output, including Relay's own Check; active: the live run, if this
// task is running ({agent, phase, lastEvent, stepStarted, stopping}); limits: provider limits.
// Returns {tone: good|wait|warn|bad|dim, title, detail, hint}.
export function sessionHealth({task, runs = [], lastMessage = null, active = null, limits = {}, now = Date.now(), idleMs = 0}) {
  const last = runs.at(-1);
  if (active) {
    const who = agentName(active.agent), current = runs.findLast(r => r.state === 'running') || last;
    if (active.stopping) return {tone: 'warn', title: 'Stopping', detail: 'Waiting for ' + who + ' to exit.', hint: ''};
    const lastOut = Math.max(active.lastEvent || 0, current?.activity || 0, active.stepStarted || 0, current?.started || 0);
    const quiet = Math.max(0, now - lastOut);
    const where = who + (current?.stage ? ' · ' + current.stage : '') + (current ? ' · ' + current.model.name : '');
    if (lastOut && quiet >= quietAfter) return {tone: 'warn', title: 'No output for ' + duration(quiet),
      detail: where + '. Silence alone is not a failure: long commands and thinking can be quiet.',
      hint: (idleMs ? 'Relay stops the turn after ' + duration(idleMs) + ' without output. ' : '') + 'You can wait, add direction or stop it.'};
    return {tone: 'good', title: 'Working', detail: where + ' · last output ' + (!lastOut ? 'not yet' : quiet < 60000 ? 'under a minute ago' : duration(quiet) + ' ago'), hint: ''};
  }
  const n = runs.length, count = n + ' run' + (n === 1 ? '' : 's');
  switch (task?.state) {
    case 'queued': return {tone: 'wait', title: 'Queued', detail: 'Starts when the work ahead of it finishes.', hint: ''};
    case 'asking': return {tone: 'wait', title: 'Waiting for your answers', detail: agentName(last?.agent) + ' asked questions. The stage continues when you send the answers.', hint: ''};
    case 'paused': return {tone: 'wait', title: 'Paused', detail: firstLine(task.note) || 'Paused between stages.', hint: 'Resume below when ready.'};
    case 'done': {
      const retried = runs.filter(r => ['error', 'interrupted', 'stopped'].includes(r.state)).length;
      return {tone: 'good', title: 'Completed', detail: retried ? 'after ' + retried + ' failed or interrupted run' + (retried === 1 ? '' : 's') : 'no failed runs', hint: ''};
    }
    case 'waiting_limit': return {tone: 'wait', title: 'Waiting for a usage-limit reset', detail: firstLine(last?.detail) || 'A stage was held before it started.', hint: 'Resume below after the reset.'};
    case 'cancelled': return {tone: 'dim', title: 'Removed from the queue', detail: '', hint: ''};
    case 'stopped': return {tone: 'dim', title: 'Stopped by you', detail: last?.stage ? 'During ' + last.stage + '.' : '', hint: 'Retry or continue below.'};
    case 'interrupted': return {tone: 'bad', title: 'Interrupted', detail: (last?.stage ? last.stage + ': ' : '') + (firstLine(last?.detail) || 'Relay closed before this turn finished.'), hint: 'Resume or retry below. Work already saved is kept.'};
    case 'blocked': {
      // Relay's Check is not an agent run. Use its saved cause without inflating the run count.
      const blocked = lastMessage || last, verification = /^(Re-)?verify$/i.test(blocked?.stage || '');
      return {tone: 'warn', title: 'Blocked',
        detail: firstLine(blocked?.detail) || (verification ? 'Verification still asks for changes after a repair round.' : 'The task stopped before it could finish. Read the saved stage output.'),
        hint: verification ? 'Retry the repair, switch agent or add direction below.' : 'Read the blocking reason, then retry or add direction below.'};
    }
    case 'error':
      if (isLimit(last, limits, now)) return {tone: 'bad', title: 'Usage limit',
        detail: agentName(last.agent) + ' (' + (limits?.[last.agent]?.model || last.model.name) + ') hit a usage limit' + (last.stage ? ' during ' + last.stage : '') + '.',
        hint: 'Wait for the reset, or use Retry with model below.'};
      return {tone: 'bad', title: 'Failed' + (last?.stage ? ' at ' + last.stage : ''), detail: firstLine(last?.detail) || 'The agent run ended with an error.', hint: 'Retry below.'};
    default: return {tone: 'dim', title: 'No runs yet', detail: '', hint: ''};
  }
}
