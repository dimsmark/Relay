// Manual, billable benchmark: node tools/codex-resume-benchmark.mjs <model> <output-dir>
// Runs eight real CLI turns in a temporary empty workspace, never a live Relay session.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { command } from '../src/agents/agent-setup.mjs';
import { buildPrompt } from '../src/agents/agents.mjs';
import { meter } from '../src/core/metrics.mjs';

// --relay <model> <output-dir> [--pause-ms=180000] [--prepare-only]
// Uses the actual Relay API and frozen backend; the original synthetic mode stays available.
if(process.argv[2]==='--relay'){
  const {runRelayBenchmark}=await import('./relay-resume-benchmark.mjs');
  await runRelayBenchmark(process.argv.slice(3));
}else{
const [model, destination] = process.argv.slice(2);
if (!model || !destination) throw Error('Usage: node tools/codex-resume-benchmark.mjs <model> <output-dir> (eight billable turns)');
const bin = command('codex');
if (!bin) throw Error('Codex CLI not found');
const output = path.resolve(destination);
mkdirSync(output, {recursive: true});
const workspace = mkdtempSync(path.join(tmpdir(), 'relay-resume-benchmark-'));
const sourceHash = createHash('sha256').update(readFileSync(new URL('../src/agents/agents.mjs', import.meta.url))).digest('hex');
const say = (author, text) => ({author, state: 'done', text});
const catalog = Array.from({length: 200}, (_, i) =>
  `Room ${String(i).padStart(3, '0')}: lamp code L${1000 + i}; capacity ${2 + i % 6}; preserve the doorway and furniture. A manual switch must remain independent of task execution and save its state after reload.`).join('\n');
const goal = 'Review the synthetic room plan. Read only; do not call tools, browse, inspect files, or delegate. Use only this supplied conversation.';
const history = [say('user', goal), say('claude', catalog)];
const stages = [0, 53, 127, 199].map((room, i) => ({
  request: `Turn ${i + 1}: What is the lamp code for Room ${String(room).padStart(3, '0')}? Reply exactly R${i + 1}:L${1000 + room}. No explanation or tool calls.`,
  expected: `R${i + 1}:L${1000 + room}`,
  addition: i ? say('claude', `Review handoff ${i}: all previous room codes stay unchanged. ` +
    Array.from({length: 15}, (_, j) => `Check ${i}-${j}: doorway geometry and saved light state were inspected; no new implementation is needed.`).join('\n')) : null,
}));
// Freeze every prompt before running, so concurrent source edits cannot change an arm.
const prompts = stages.map(stage => {
  if (stage.addition) history.push(stage.addition);
  const fresh = buildPrompt('codex', history, true, false, 'collaborate', stage.request, {goal});
  const delta = ['Continue the same synthetic review. Do not call tools or delegate.',
    stage.addition ? JSON.stringify(stage.addition) : '', stage.request].join('\n');
  history.push(say('codex', stage.expected));
  return {...stage, fresh, delta};
});
const report = {
  date: new Date().toISOString(), model, sourceHash, workspace,
  cli: execFileSync(bin.file, [...bin.args, '--version'], {encoding: 'utf8', windowsHide: true}).trim(),
  method: 'Four paired synthetic turns with prescribed short answers; fresh resends buildPrompt, resume sends only the new partner handoff and stage instruction. No tools. Same model and sandbox. Immediate turns; not a quality, billing or production workload guarantee. Resume usage is the difference between successive CLI session totals.',
  runs: [],
};
function save() { writeFileSync(path.join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n'); }
async function run(arm, index, prompt, thread) {
  const args = [...bin.args, 'exec', '-C', workspace, '--sandbox', 'read-only',
    ...(thread ? ['resume', thread] : []), '--model', model, '--json', '--skip-git-repo-check',
    '--ignore-user-config', '-c', 'approval_policy="never"', '-c', 'model_reasoning_effort="low"',
    '-c', 'web_search="disabled"', ...(arm === 'fresh' ? ['--ephemeral'] : []), '-'];
  const label = `${arm}-${index + 1}`;
  writeFileSync(path.join(output, label + '.prompt.txt'), prompt);
  const started = Date.now();
  const child = spawn(bin.file, args, {cwd: workspace, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']});
  let stdout = '', stderr = '', timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (process.platform === 'win32') {
      try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'}); } catch {}
    } else child.kill('SIGKILL');
  }, 180000);
  child.stdout.on('data', b => {stdout += b;});
  child.stderr.on('data', b => {stderr += b;});
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  }).finally(() => clearTimeout(timer));
  writeFileSync(path.join(output, label + '.jsonl'), stdout);
  writeFileSync(path.join(output, label + '.stderr.txt'), stderr);
  const events = stdout.split(/\r?\n/).filter(Boolean).flatMap(line => {try {return [JSON.parse(line)];} catch {return [];}});
  const completed = events.filter(e => e.type === 'turn.completed');
  const rawUsage = completed.at(-1)?.usage || null;
  // codex-cli 0.155.1 reports cumulative thread totals after resume, not this
  // invocation's usage. Retain those raw counters and bill only their delta.
  const previous = arm === 'resume' ? report.runs.findLast(r => r.arm === arm)?.rawUsage : null;
  const turnUsage = rawUsage && Object.fromEntries(Object.entries(rawUsage).map(([key, value]) => [key, value - (previous?.[key] || 0)]));
  if (turnUsage && Object.values(turnUsage).some(value => !Number.isFinite(value) || value < 0)) throw Error('CLI counters changed scope; benchmark invalid');
  const answer = events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message').map(e => e.item.text).join('\n').trim();
  const tools = events.filter(e => e.type === 'item.completed' && e.item?.type !== 'agent_message' && e.item?.type !== 'reasoning').map(e => e.item.type);
  const result = {arm, turn: index + 1, code, timedOut, elapsedMs: Date.now() - started, promptChars: prompt.length,
    thread: events.find(e => e.type === 'thread.started')?.thread_id || thread,
    rawUsage, turnUsage, usage: completed.length === 1 ? meter('codex', {...completed[0], usage: turnUsage}) : null,
    answer, correct: answer === prompts[index].expected, tools};
  report.runs.push(result); save();
  console.log(JSON.stringify(result));
  if (code || timedOut || !result.usage || !result.correct || tools.length) throw Error(`${label} failed validity checks; inspect saved evidence`);
  return result.thread;
}
let thread;
for (let index = 0; index < prompts.length; index++) {
  // Alternate order to avoid always giving the same arm the later time slot.
  for (const arm of index % 2 ? ['resume', 'fresh'] : ['fresh', 'resume']) {
    const prompt = arm === 'fresh' || index === 0 ? prompts[index].fresh : prompts[index].delta;
    const id = await run(arm, index, prompt, arm === 'resume' ? thread : null);
    if (arm === 'resume') thread = id;
  }
}
report.totals = Object.fromEntries(['fresh', 'resume'].map(arm => [arm,
  report.runs.filter(r => r.arm === arm).reduce((total, r) => {
    for (const key of ['input', 'read', 'write', 'output']) total[key] += r.usage[key];
    total.promptChars += r.promptChars;
    return total;
  }, {input: 0, read: 0, write: 0, output: 0, promptChars: 0})]));
save();
console.log(JSON.stringify(report.totals, null, 2));
}
