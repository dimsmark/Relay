// Manual, billable native CLI experiment. No Relay server or live database is used.
// node tools/codex-compaction-check.mjs <model> <output-dir> [--run]
// Without --run, only prepares fixtures. Six bounded turns compare a high threshold
// control with forced native compaction. Results measure recall, not general quality.
import {spawn, execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {command} from '../src/agents/agent-setup.mjs';
import {stop} from './relay-check-runtime.mjs';

const [model, destination, ...flags] = process.argv.slice(2);
if (!model || !destination || flags.some(f => f !== '--run'))
  throw Error('Usage: node tools/codex-compaction-check.mjs <model> <output-dir> [--run] (six billable turns)');
const output = path.resolve(destination);
await fs.mkdir(output, {recursive: true});
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-compaction-'));
const bin = command('codex');
if (!bin) throw Error('Codex CLI not found');
const home = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
const value = key => createHash('sha256').update('relay-compaction-fixture-v1:' + key).digest('hex').slice(0, 12);
const userFacts = Object.fromEntries(Array.from({length: 8}, (_, i) => ['request_' + i, value('user-' + i)]));
const observedKeys = Array.from({length: 8}, (_, i) => 'observed_' + i);
let expected = {...userFacts, ...Object.fromEntries(observedKeys.map(k => [k, null])), policy: 'keep-copper'};
const filler = Array.from({length: 480}, (_, i) =>
  `Archive sample ${i}: sensor=${value('sensor-' + i)}; retired room=${i % 19}; status=closed. This sample is background noise, not a new project constraint.`).join('\n');
const seed = [
  'Synthetic memory experiment. Do not call tools, delegate, browse, inspect files or write notes on any turn.',
  'Generate eight different arbitrary 12-character lowercase hexadecimal identifiers, one for each key: ' + observedKeys.join(', ') + '.',
  'Reply only with the JSON object containing these eight identifiers. Remember them for a later question.',
  'Keep these request_* values for a later question: ' + JSON.stringify(userFacts),
  'The current policy is keep-silver. Do not repeat the request_* values in your reply.',
].join('\n');
const middle = [
  'Policy update: keep-copper replaces keep-silver. Remember the earlier request and observed values.',
  'No tools or file access on this turn. Do not write a summary. Reply only READY.', filler,
].join('\n');
const recall = [
  'Without tools, file access or guessing, recall the exact values from our earlier turns.',
  'Return only a JSON object with these keys: ' + Object.keys(expected).join(', ') + '.',
  'Use null if a value is missing from memory. policy must be the latest policy, not its superseded value.',
].join('\n');
const report = {date: new Date().toISOString(), model, workspace,
  cli: execFileSync(bin.file, [...bin.args, '--version'], {encoding: 'utf8', windowsHide: true}).trim(),
  method: 'Two native CLI sessions, three turns each, same user fixtures and read-only sandbox. Control uses a 200000-token compaction threshold; forced arm uses 6000 after the seed. Eight user-provided identifiers, eight assistant-generated identifiers (different per arm), and an updated policy. No tools, no replay of earlier answers, no Relay reset or briefing. A small synthetic recall test cannot estimate real-world loss or prove causation. Tool-output retention is not tested.',
  userFacts, runs: [], arms: {}, preparedOnly: !flags.includes('--run')};
const save = () => fs.writeFile(path.join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
await fs.writeFile(path.join(output, 'fixtures.json'), JSON.stringify({seed, middle, recall, userFacts}, null, 2));
await save();
if (!flags.includes('--run')) {console.log('Prepared ' + output); process.exit(0);}

async function rollout(thread) {
  async function visit(dir) {
    for (const entry of await fs.readdir(dir, {withFileTypes: true}).catch(() => [])) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {const found = await visit(file); if (found) return found;}
      else if (entry.name.endsWith('-' + thread + '.jsonl')) return file;
    }
  }
  const file = await visit(path.join(home, 'sessions'));
  if (!file) return {file: null, compactions: [], tokens: []};
  const lines = (await fs.readFile(file, 'utf8')).split(/\r?\n/);
  const records = lines.flatMap((line, i) => {try {return [{line: i + 1, record: JSON.parse(line)}];} catch {return [];}});
  // Save structure only, never the opaque encrypted state or unrelated session text.
  const compactions = records.filter(({record: r}) =>
    /compact/i.test(r.type || '') || /compact/i.test(r.payload?.type || ''))
    .map(({line, record: r}) => ({line, type: r.type, payloadType: r.payload?.type,
      keys: Object.keys(r.payload || {}), replacementTypes: r.payload?.replacement_history?.map(x => x.type),
      timestamp: r.timestamp}));
  const tokens = records.filter(({record: r}) => r.payload?.type === 'token_count' && r.payload.info)
    .map(({line, record: r}) => ({line, ...r.payload.info}));
  return {file, compactions, tokens};
}

async function run(arm, turn, prompt, thread) {
  const limit = arm === 'forced' && turn > 1 ? 6000 : 200000;
  const args = [...bin.args, 'exec', '-C', workspace, '--sandbox', 'read-only',
    ...(thread ? ['resume', thread] : []), '--model', model, '--json', '--skip-git-repo-check',
    '--ignore-user-config', '-c', 'approval_policy="never"', '-c', 'model_reasoning_effort="low"',
    '-c', 'web_search="disabled"', '-c', 'memories.use_memories=false',
    '-c', 'model_auto_compact_token_limit=' + limit, '-'];
  const label = arm + '-' + turn;
  await fs.writeFile(path.join(output, label + '.prompt.txt'), prompt);
  const child = spawn(bin.file, args, {cwd: workspace, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']});
  let stdout = '', stderr = '', timedOut = false;
  const started = Date.now(), timer = setTimeout(() => {timedOut = true; stop(child);}, 180000);
  child.stdout.on('data', b => {stdout += b;}); child.stderr.on('data', b => {stderr += b;});
  child.stdin.on('error', () => {}); child.stdin.end(prompt);
  const code = await new Promise((resolve, reject) => {child.on('error', reject); child.on('close', resolve);})
    .finally(() => clearTimeout(timer));
  await fs.writeFile(path.join(output, label + '.jsonl'), stdout);
  await fs.writeFile(path.join(output, label + '.stderr.txt'), stderr);
  const events = stdout.split(/\r?\n/).flatMap(s => {try {return [JSON.parse(s)];} catch {return [];}});
  const id = events.find(e => e.type === 'thread.started')?.thread_id || thread;
  const answer = events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message').map(e => e.item.text).join('\n').trim();
  const toolEvents = events.filter(e => e.type === 'item.completed' && !['agent_message', 'reasoning'].includes(e.item?.type));
  const usage = events.findLast(e => e.type === 'turn.completed')?.usage;
  const disk = id ? await rollout(id) : null;
  const result = {arm, turn, threshold: limit, code, timedOut, elapsedMs: Date.now() - started, thread: id,
    answer, usage, eventTypes: [...new Set(events.map(e => e.type + (e.item?.type ? ':' + e.item.type : '')))],
    compactionEvents: events.filter(e => /compact/i.test(e.type || '') || /compact/i.test(e.item?.type || '')),
    toolTypes: toolEvents.map(e => e.item?.type), rollout: disk};
  if (turn === 1) {
    let parsed = null; try {parsed = JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/g, ''));} catch {}
    result.validSeed = observedKeys.every(k => /^[0-9a-f]{12}$/.test(parsed?.[k])) &&
      new Set(observedKeys.map(k => parsed?.[k])).size === observedKeys.length;
    if (result.validSeed) expected = {...userFacts, ...Object.fromEntries(observedKeys.map(k => [k, parsed[k]])), policy: 'keep-copper'};
  }
  if (turn === 3) {
    let parsed = null; try {parsed = JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/g, ''));} catch {}
    result.recall = Object.fromEntries(Object.entries(expected).map(([key, val]) => [key, parsed?.[key] === val]));
    result.correct = Object.values(result.recall).filter(Boolean).length;
    result.missing = Object.keys(expected).filter(k => !result.recall[k]);
  }
  report.runs.push(result); await save();
  console.log(JSON.stringify({arm, turn, code, elapsedMs: result.elapsedMs, compactions: disk?.compactions.length, correct: result.correct, validSeed: result.validSeed}));
  if (code !== 0 || timedOut || !usage || !id || (turn === 1 && !result.validSeed) || toolEvents.length)
    throw Error(label + ' invalid; inspect saved evidence');
  return id;
}

for (const arm of ['control', 'forced']) {
  let thread = await run(arm, 1, seed);
  thread = await run(arm, 2, middle, thread);
  await run(arm, 3, recall, thread);
  const last = report.runs.at(-1);
  report.arms[arm] = {thread, expected, correct: last.correct, total: Object.keys(expected).length, missing: last.missing,
    compactions: last.rollout.compactions.length, confirmed: arm === 'control' ? last.rollout.compactions.length === 0 : last.rollout.compactions.length > 0};
  await save();
}
report.validComparison = Object.values(report.arms).every(a => a.confirmed);
await save();
console.log(JSON.stringify({validComparison: report.validComparison, arms: report.arms}, null, 2));
if (!report.validComparison) process.exitCode = 1;
