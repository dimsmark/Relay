// Build together: a Build or Fix lane whose reply ends with a relay-questions block has not finished. Its
// work is checked and saved, the task waits for the user (a form, or a pause), and answering runs only that
// lane again at the same stage, never the reviews or Check with unfinished work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { createQueue } from '../src/workflows/queue.mjs';
import { routes } from '../public/routes.js';
import { parkedLanes, pairInstruction } from '../src/workflows/pair.mjs';
import { questionInstruction } from '../src/workflows/questions.mjs';

const stages = routes.pair.stages;
const decideAt = stages.findIndex(s => s.role === 'assign');
const buildAt = stages.findIndex(s => s.role === 'pair-build');
const reviewAt = stages.findIndex(s => s.role === 'cross-review');
const fixAt = stages.findIndex(s => s.role === 'pair-fix');
const checkAt = stages.length - 1;

function fixture(t, {questions = true} = {}) {
  const data = mkdtempSync(path.join(os.tmpdir(), 'relay-pairq-data-'));
  const folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-pairq-proj-')));
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'relay-pairq-home-')));
  process.env.RELAY_WORKTREES = path.join(home, 'worktrees');
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
  writeFileSync(path.join(folder, 'ui.js'), 'ui v1\n');
  writeFileSync(path.join(folder, 'server.js'), 'server v1\n');
  const first = openStore(data, folder);
  first.saveSettings({...first.settings(), askQuestions: questions});
  const runs = [];
  const project = first.defaultProject.id;
  const f = {
    db: first, folder, runs, project,
    add(text) { return f.db.enqueue({text, requestKey: text, projectId: project, mode: 'pair', access: 'project', settings: f.db.settings()}); },
    run(answer) {
      const db = f.db;
      const queue = createQueue(db, job => runTask(db, job, new Proxy({}, {get: () => async call => {
        const stage = stages[job.step].stage;
        runs.push({agent: call.agent, stage, prompt: call.prompt, kind: job.kind});
        return answer({...call, stage, job});
      }})));
      return queue.drain();
    },
    // A Relay restart: the database is closed and opened again from disk (nothing is kept in memory).
    reopen() { f.db.close(); f.db = openStore(data, folder); return f.db; },
    latest(session) { return f.db.tasks(session).at(-1); },
    open(session) { return f.db.questionsFor(session).find(q => q.open) || null; },
    count(stage, agent) { return runs.filter(r => r.stage === stage && (!agent || r.agent === agent)).length; }
  };
  t.after(() => { f.db.close(); for (const d of [data, folder, home]) rmSync(d, {force: true, recursive: true}); });
  return f;
}

const findings = who => '## Findings\n' + who + ' looked at ui.js and server.js.\n## Suggested approach\nSplit by file.\n## Risks\nNone.\n## Checks\nRead the files.';
const decision = ['## Chosen approach', 'Split by file.', '## Alternatives considered', 'None.', '## Objections and resolutions', 'None.',
  '## Remaining uncertainty', 'None.', '## Next action', 'Claude Code: ui.js; Codex: server.js.', '## Acceptance checks', 'Both files updated.',
  '```relay-assignments', JSON.stringify({claude: {task: 'Update the UI', paths: ['ui.js']}, codex: {task: 'Update the server', paths: ['server.js']}}), '```'].join('\n');
const pass = '## Findings\nNone\n## Coverage\nFull\n## Verdict\nPass';
const changes = '## Findings\n1. server.js — finish the generated asset hookup.\n## Coverage\nFull\n## Verdict\nChanges needed';
const block = (id = 'gen') => '```relay-questions\n' + JSON.stringify({questions: [{id, text: 'This needs author_assets.build(), which Relay forbids here. Will you run it yourself?', type: 'text'}]}) + '\n```';
const ask = (before, id) => before + '\n\n' + block(id);
const answers = (text, id = 'gen') => ({[id]: {values: [], text}});

function edit(call, file, data) {
  const full = path.join(call.folder, file);
  writeFileSync(full, data);
  call.edited = [...(call.edited || []), full];
  call.onEvidence?.({files: call.edited, checks: []});
}
const mine = agent => agent === 'claude' ? 'ui.js' : 'server.js';
// The default team: investigates, decides, builds or fixes its own file and passes every review. `build`,
// `fix` and `review` override those stages (return undefined to fall back to the default).
function team({build, fix, review} = {}) {
  return async call => {
    if (call.stage === 'Investigate') return findings(call.agent);
    if (call.stage === 'Decide') return decision;
    for (const [stage, custom, word] of [['Build', build, 'v2'], ['Fix', fix, 'fixed']]) {
      if (call.stage !== stage) continue;
      const out = await custom?.(call);
      if (out !== undefined) return out;
      edit(call, mine(call.agent), mine(call.agent) + ' ' + word + '\n');
      return stage + ': changed ' + mine(call.agent) + '.';
    }
    return (await review?.(call)) ?? pass;
  };
}

test('Build and Fix prompts ask for a relay-questions block, not prose, and keep the rules', () => {
  const on = pairInstruction({role: 'pair-build'}, 'codex', {folder: 'F', paths: ['server.js'], ask: true});
  assert.match(on, /end your reply with a relay-questions block/);
  assert.match(on, /Do not ask in prose/);
  assert.match(on, /never permits a command these rules forbid/);
  assert.match(on, /Do not run builds, tests, installs, formatters or code generators/, 'the generator rule stays');
  assert.match(pairInstruction({role: 'pair-fix'}, 'codex', {folder: 'F', paths: ['server.js'], ask: true}), /end your reply with a relay-questions block/);
  assert.match(pairInstruction({role: 'pair-fix'}, 'codex', {folder: 'F', paths: ['server.js'], ask: false}), /do not ask in prose: finish everything else and report that part as not done/);
  assert.doesNotMatch(pairInstruction({role: 'cross-review'}, 'claude', {folder: 'F', author: 'codex', paths: ['server.js']}), /relay-questions/);
  assert.match(questionInstruction('pause'), /```relay-questions/);
  assert.match(questionInstruction('pause'), /pauses the task/);
  // A spent round still offers a structured pause for a remaining blocker, never "just report it as not done".
  const spent = questionInstruction('blocker');
  assert.match(spent, /```relay-questions/);
  assert.match(spent, /will not open another question form/);
  assert.match(spent, /do not report the assignment as finished/);
  assert.match(spent, /Answers never change your permissions/);
  assert.doesNotMatch(spent, /Do not ask again/);
});

test('a Build question parks that lane: its work is saved, the task waits, and answering runs only that lane', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Build with a question');
  let codexBuilds = 0;
  const handler = team({build: call => {
    if (call.agent !== 'codex') return undefined;
    if (codexBuilds++ === 0) {
      assert.match(call.prompt, /```relay-questions/, 'the lane is invited to ask');
      assert.match(call.prompt, /Do not ask in prose/);
      edit(call, 'server.js', 'server half done\n');
      return ask('I updated server.js but the rest needs the generator.');
    }
    assert.equal(call.job.kind, 'answer');
    assert.match(call.prompt, /You asked the user questions at this stage \(Build\)/);
    assert.match(call.prompt, /Answers to Codex’s questions/);
    assert.match(call.prompt, /I ran it myself/);
    assert.match(call.prompt, /Your earlier changes are in place/);
    assert.match(call.prompt, /What you wrote before asking:[\s\S]*I updated server\.js/);
    assert.match(call.prompt, /Only you run at this stage now/);
    assert.match(call.prompt, /You have already asked the user questions at this stage/, 'one round per lane');
    // The spent round still keeps the structured pause for a blocker, and the generator rule.
    assert.match(call.prompt, /```relay-questions/);
    assert.match(call.prompt, /do not report unfinished work as finished/);
    assert.doesNotMatch(call.prompt, /report that part as not done/);
    assert.match(call.prompt, /Do not run builds, tests, installs, formatters or code generators/);
    edit(call, 'server.js', 'server v2\n');
    return 'Finished server.js.';
  }});
  await f.run(handler);

  assert.equal(f.db.task(task).state, 'asking');
  assert.equal(f.count('Cross-review'), 0, 'no review of unfinished work');
  assert.ok(!f.db.messages(session).some(m => m.step === checkAt), 'Check did not run');
  const asked = f.db.messages(session).filter(m => m.step === buildAt && m.author === 'codex').at(-1);
  assert.equal(asked.state, 'asked');
  assert.match(asked.text, /\*\*Questions for you\*\*/);
  assert.doesNotMatch(asked.text, /```relay-questions/);
  assert.equal(f.db.messages(session).filter(m => m.step === buildAt && m.author === 'claude').at(-1).state, 'done', 'the other lane finished its turn');
  assert.deepEqual(f.db.pairWork(task).codex.files.map(x => x.path), ['server.js'], 'edits made before asking are checked and saved');
  const request = f.open(session);
  assert.equal(request.agent, 'codex');
  assert.equal(request.step, buildAt);
  assert.equal(f.db.recoveryPoint(f.project, task).step, buildAt);

  const answered = f.db.answerQuestions(f.project, request.request, {answers: answers('I ran it myself.')});
  assert.ok(answered.task !== task && !answered.waiting);
  await f.run(handler);
  assert.equal(f.db.task(answered.task).state, 'done');
  assert.equal(f.count('Build', 'claude'), 1, 'Claude Code’s finished Build is not run again');
  assert.equal(f.count('Build', 'codex'), 2);
  assert.equal(f.count('Decide'), 1, 'answers are not a change of direction');
  assert.equal(f.runs.filter(r => r.stage === 'Cross-review').length, 2, 'each agent reviews the other once, after both finished');
  const reviewOfCodex = f.runs.find(r => r.stage === 'Cross-review' && r.agent === 'claude');
  assert.match(reviewOfCodex.prompt, /server v2/, 'the review sees the finished work');
});

test('a Fix question stops before Re-review and Check; the answer resumes only the asking lane at Fix', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Fix with a question');
  let codexFixes = 0, reviews = 0;
  const handler = team({
    review: call => call.agent === 'claude' && reviews++ === 0 ? changes : pass,
    fix: call => {
      if (codexFixes++ === 0) {
        edit(call, 'server.js', 'server partly fixed\n');
        return ask('May I run author_assets.build()?');
      }
      assert.match(call.prompt, /You asked the user questions at this stage \(Fix\)/);
      assert.match(call.prompt, /finish the generated asset hookup/, 'the review findings are still given');
      return undefined;
    }});
  await f.run(handler);
  assert.equal(f.db.task(task).state, 'asking');
  assert.equal(f.count('Re-review'), 0);
  assert.ok(!f.db.messages(session).some(m => m.step === checkAt), 'Check did not run on an unfinished repair');
  assert.equal(f.db.messages(session).filter(m => m.step === fixAt).at(-1).state, 'asked');

  f.db.answerQuestions(f.project, f.open(session).request, {answers: answers('Yes, I ran it; continue.')});
  await f.run(handler);
  assert.equal(f.latest(session).state, 'done');
  assert.equal(f.count('Fix', 'codex'), 2);
  assert.equal(f.count('Fix', 'claude'), 0, 'Claude Code had nothing to fix');
});

test('both lanes asking at once: the task resumes after the last request is answered, and both lanes continue', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Both ask');
  const builds = {claude: 0, codex: 0};
  const handler = team({build: call => {
    if (builds[call.agent]++ === 0) return ask(call.agent + ' needs a decision.', call.agent + 'q');
    // One request was answered, the other skipped: each lane gets the reply to its own questions.
    assert.match(call.prompt, new RegExp('(Answers to|not answering) ' + (call.agent === 'claude' ? 'Claude Code' : 'Codex') + '’s questions'));
    return undefined;
  }});
  await f.run(handler);
  assert.equal(f.db.task(task).state, 'asking');
  const first = f.open(session);
  const one = f.db.answerQuestions(f.project, first.request, {answers: answers('First answer.', first.agent + 'q')});
  assert.equal(one.waiting, 1, 'still waiting for the other agent');
  assert.equal(one.task, task);
  assert.equal(f.db.task(task).state, 'asking', 'no new attempt yet');
  const second = f.open(session);
  assert.ok(second && second.request !== first.request && second.agent !== first.agent, 'the other request is open next');
  // A repeated click on the first answer is a duplicate, not a second resume.
  assert.equal(f.db.answerQuestions(f.project, first.request, {answers: answers('First answer.', first.agent + 'q')}).duplicate, true);
  const two = f.db.answerQuestions(f.project, second.request, {skip: true});
  assert.ok(two.task !== task && !two.waiting);
  await f.run(handler);
  assert.equal(f.latest(session).state, 'done');
  assert.deepEqual(builds, {claude: 2, codex: 2});
});

test('with questions turned off a question block pauses the task; Resume continues only the paused lane, without a new Decide', async t => {
  const f = fixture(t, {questions: false});
  const {task, session} = f.add('Questions off');
  let codexBuilds = 0;
  const handler = team({build: call => {
    if (call.agent !== 'codex') return undefined;
    if (codexBuilds++ === 0) {
      assert.match(call.prompt, /question form is turned off/);
      return ask('Blocked on the generator.');
    }
    assert.match(call.prompt, /You stopped at this stage \(Build\) with questions/);
    assert.match(call.prompt, /state your assumptions/);
    return undefined;
  }});
  await f.run(handler);
  assert.equal(f.db.task(task).state, 'paused');
  assert.match(f.db.task(task).note, /questions are turned off in Relay/);
  assert.match(f.db.task(task).note, /Decide checks the assignments against your direction first/);
  assert.equal(f.db.questionsFor(session).length, 0, 'no form');
  assert.equal(f.count('Cross-review'), 0);
  f.db.enqueueRecovery(f.project, task, 'resume');
  await f.run(handler);
  assert.equal(f.latest(session).state, 'done');
  assert.equal(f.count('Decide'), 1, 'nothing changed the direction');
  assert.equal(f.count('Build', 'claude'), 1, 'Claude Code’s finished Build is not run again');
  assert.equal(f.count('Build', 'codex'), 2);
});

// Only the answer form ties a message to one question request. Direction typed in the composer is not proven
// to answer anything and may change the scope, so it reopens Decide (which is told who is waiting on questions).
test('direction typed while a lane waits on its questions reopens Decide; the form answer alone does not', async t => {
  for (const questions of [true, false]) {
    const f = fixture(t, {questions});
    const {task, session} = f.add('Scope change while asking ' + questions);
    let codexBuilds = 0;
    const decides = [];
    const base = team({build: call => {
      if (call.agent !== 'codex' || codexBuilds++ > 0) return undefined;
      edit(call, 'server.js', 'server half done\n');
      return ask('I need to know about the generator.');
    }});
    const handler = call => {
      if (call.stage === 'Decide') decides.push(call.prompt);
      return base(call);
    };
    await f.run(handler);
    assert.equal(f.db.task(task).state, questions ? 'asking' : 'paused');
    f.db.addDirection(f.project, session, task, 'Change of plan: leave ui.js alone and update server.js only.');
    if (questions) f.db.answerQuestions(f.project, f.open(session).request, {answers: answers('I ran the generator.')});
    else f.db.enqueueRecovery(f.project, task, 'resume');
    await f.run(handler);
    assert.equal(f.latest(session).state, 'done');
    assert.equal(decides.length, 2, 'the typed direction reopened the decision (' + (questions ? 'form' : 'pause') + ')');
    assert.match(decides[1], /Change of plan: leave ui\.js alone/);
    assert.match(decides[1], /The user added direction after the previous decision/);
    assert.match(decides[1], /These agents stopped with questions after the previous decision and have not finished: Codex at Build/);
    assert.match(decides[1], /If the new direction only answers them, keep the same assignments/);
    assert.ok(f.count('Cross-review') >= 1, 'the reviews ran only after the new decision was built');
  }
  // The counterpart (form answer only, no typed direction: Decide runs once) is the first Build test above.
});

test('an out-of-scope edit before an unreadable question block still stops the task after a correction that edits nothing', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Foreign edit then malformed');
  let codexBuilds = 0;
  await f.run(team({build: call => {
    if (call.agent !== 'codex') return 'Nothing to change.';
    if (codexBuilds++ === 0) {
      // First invocation: edits Claude Code's file (and its own), then ends with a block Relay can't read.
      edit(call, 'server.js', 'server v2\n');
      edit(call, 'ui.js', 'ui changed by codex\n');
      return 'Need input.\n\n```relay-questions\n{not json\n```';
    }
    // The correction edits nothing: the adapter reports this invocation's (empty) records.
    call.onEvidence?.({files: [], checks: []});
    return 'Finished server.js.';
  }}));
  assert.equal(f.count('Build', 'codex'), 2, 'the correction ran');
  assert.equal(f.db.task(task).state, 'blocked', 'the edit made before the correction still counts');
  const stop = f.db.messages(session).filter(m => m.author === 'relay' && m.state === 'error').at(-1);
  assert.match(stop.text, /Codex edited files assigned to Claude Code: `ui\.js`/);
  assert.equal(f.count('Cross-review'), 0);
  assert.equal(readFileSync(path.join(f.folder, 'ui.js'), 'utf8'), 'ui changed by codex\n', 'nothing is reverted');
});

test('restart during a Build question: saved edits, the open form and finished sibling work survive; nothing advances until the lane finishes', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Restart while asking at Build');
  let codexBuilds = 0;
  const handler = team({build: call => {
    if (call.agent !== 'codex') return undefined;
    if (codexBuilds++ === 0) {
      edit(call, 'server.js', 'server half done\n');
      return ask('Half done; need the generator answer.');
    }
    assert.match(call.prompt, /You asked the user questions at this stage \(Build\)/);
    assert.match(call.prompt, /Answered after the restart/);
    assert.match(call.prompt, /What you wrote before asking:[\s\S]*Half done/);
    edit(call, 'server.js', 'server v2\n');
    return 'Finished server.js.';
  }});
  await f.run(handler);
  assert.equal(f.db.task(task).state, 'asking');
  const before = f.open(session);
  f.db.saveQuestionDraft(f.project, before.request, {answers: answers('draft'), step: 0});

  f.reopen();
  assert.equal(f.db.task(task).state, 'asking', 'still waiting after the restart');
  const request = f.open(session);
  assert.equal(request.request, before.request);
  assert.equal(request.agent, 'codex');
  assert.equal(request.draft.answers.gen.text, 'draft', 'the draft answer survived');
  assert.deepEqual(f.db.pairWork(task).codex.files.map(x => x.path), ['server.js'], 'edits saved before asking survived');
  assert.equal(readFileSync(path.join(f.folder, 'server.js'), 'utf8'), 'server half done\n');
  assert.ok(f.db.pairWork(task).claude.commit, 'Claude Code’s finished work survived');
  assert.equal(f.db.recoveryPoint(f.project, task).step, buildAt);
  assert.throws(() => f.db.enqueueRecovery(f.project, task, 'retry'), /waiting for your answers/, 'Retry cannot skip the questions');
  assert.equal(f.count('Cross-review'), 0);
  assert.ok(!f.db.messages(session).some(m => m.step === checkAt), 'Check did not run');

  f.db.answerQuestions(f.project, request.request, {answers: answers('Answered after the restart.')});
  await f.run(handler);
  assert.equal(f.latest(session).state, 'done');
  assert.equal(f.count('Build', 'claude'), 1, 'Claude Code’s Build is not replayed after the restart');
  assert.equal(f.count('Build', 'codex'), 2);
  assert.equal(f.count('Decide'), 1);
  const reviewOfCodex = f.runs.find(r => r.stage === 'Cross-review' && r.agent === 'claude');
  assert.match(reviewOfCodex.prompt, /server v2/, 'the review sees the finished work');
});

test('restart after answering one of two simultaneous requests: the answer is kept and the task waits for the other', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Restart between two answers');
  const builds = {claude: 0, codex: 0};
  const handler = team({build: call => {
    if (builds[call.agent]++ === 0) {
      edit(call, mine(call.agent), mine(call.agent) + ' half\n');
      return ask(call.agent + ' needs a decision.', call.agent + 'q');
    }
    const name = call.agent === 'claude' ? 'Claude Code' : 'Codex';
    assert.match(call.prompt, new RegExp('Answers to ' + name + '’s questions'));
    assert.match(call.prompt, new RegExp('Reply for ' + call.agent));
    return undefined;
  }});
  await f.run(handler);
  const first = f.open(session);
  assert.equal(f.db.answerQuestions(f.project, first.request, {answers: answers('Reply for ' + first.agent + '.', first.agent + 'q')}).waiting, 1);

  f.reopen();
  assert.equal(f.db.task(task).state, 'asking', 'still waiting for the other request');
  const kept = f.db.questionsFor(session).find(q => q.request === first.request);
  assert.equal(kept.state, 'answered', 'the first answer survived the restart');
  const second = f.open(session);
  assert.ok(second && second.agent !== first.agent, 'the other request is the open one');
  for (const agent of ['claude', 'codex']) assert.deepEqual(f.db.pairWork(task)[agent].files.map(x => x.path), [mine(agent)], agent + '’s saved edits survived');
  assert.throws(() => f.db.enqueueRecovery(f.project, task, 'retry'), /waiting for your answers/);
  assert.equal(f.count('Cross-review'), 0, 'no review before both lanes finish');
  assert.ok(!f.db.messages(session).some(m => m.step === checkAt));

  f.db.answerQuestions(f.project, second.request, {answers: answers('Reply for ' + second.agent + '.', second.agent + 'q')});
  await f.run(handler);
  assert.equal(f.latest(session).state, 'done');
  assert.deepEqual(builds, {claude: 2, codex: 2}, 'each asking lane ran once more, nothing else was replayed');
  assert.equal(f.count('Decide'), 1);
});

test('restart during a Fix question: Re-review and Check wait, and only the asking lane runs Fix after the answer', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Restart while asking at Fix');
  let codexFixes = 0, reviews = 0;
  const handler = team({
    review: call => call.agent === 'claude' && reviews++ === 0 ? changes : pass,
    fix: call => {
      if (codexFixes++ === 0) {
        edit(call, 'server.js', 'server partly fixed\n');
        return ask('May I run author_assets.build()?');
      }
      assert.match(call.prompt, /You asked the user questions at this stage \(Fix\)/);
      assert.match(call.prompt, /finish the generated asset hookup/, 'the saved review findings are still given');
      return undefined;
    }});
  await f.run(handler);
  assert.equal(f.db.task(task).state, 'asking');
  const builtBefore = f.count('Build');

  f.reopen();
  assert.equal(f.db.task(task).state, 'asking');
  assert.equal(f.db.recoveryPoint(f.project, task).step, fixAt);
  assert.equal(readFileSync(path.join(f.folder, 'server.js'), 'utf8'), 'server partly fixed\n', 'the partial fix is in place');
  assert.deepEqual(f.db.pairWork(task).codex.files.map(x => x.path), ['server.js']);
  assert.equal(f.count('Re-review'), 0);
  assert.ok(!f.db.messages(session).some(m => m.step === checkAt), 'Check did not run on an unfinished repair');

  f.db.answerQuestions(f.project, f.open(session).request, {answers: answers('Yes; continue.')});
  await f.run(handler);
  assert.equal(f.latest(session).state, 'done');
  assert.equal(f.count('Build'), builtBefore, 'no Build replayed');
  assert.equal(f.count('Fix', 'codex'), 2);
  assert.equal(f.count('Fix', 'claude'), 0);
  assert.equal(f.count('Decide'), 1);
});

test('an unreadable question block gets one correction, then pauses instead of finishing the lane', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Malformed');
  const bad = 'Need input.\n\n```relay-questions\n{not json\n```';
  await f.run(team({build: call => call.agent === 'codex' ? bad : undefined}));
  assert.equal(f.count('Build', 'codex'), 2, 'one correction');
  assert.match(f.runs.filter(r => r.stage === 'Build' && r.agent === 'codex')[1].prompt, /could not use because its content is not valid JSON/);
  assert.match(f.runs.filter(r => r.stage === 'Build' && r.agent === 'codex')[1].prompt, /do not redo them/);
  assert.equal(f.db.task(task).state, 'paused');
  assert.match(f.db.task(task).note, /could not read/);
  const msg = f.db.messages(session).filter(m => m.step === buildAt && m.author === 'codex').at(-1);
  assert.equal(msg.state, 'asked');
  assert.match(msg.text, /Relay could not read the questions block/);
  assert.equal(f.count('Cross-review'), 0);
});

test('a second question round for the same lane pauses instead of opening another form', async t => {
  const f = fixture(t);
  const {task, session} = f.add('Two rounds');
  await f.run(team({build: call => call.agent === 'codex' ? ask('Still need help.') : undefined}));
  f.db.answerQuestions(f.project, f.open(session).request, {answers: answers('Here you go.')});
  let resumed = 0;
  await f.run(team({build: call => {
    if (call.agent !== 'codex') return undefined;
    resumed++;
    // After the answer the round is spent, but a remaining blocker (work that needs a forbidden generator)
    // is still to be reported with a questions block, not as a finished lane.
    assert.match(call.prompt, /will not open another question form/);
    assert.match(call.prompt, /```relay-questions/);
    assert.match(call.prompt, /do not report unfinished work as finished/);
    assert.doesNotMatch(call.prompt, /report that part as not done/);
    edit(call, 'server.js', 'server partly done\n');
    return ask('The rest still needs the asset generator, which my rules forbid.');
  }}));
  assert.equal(resumed, 1);
  const latest = f.latest(session);
  assert.equal(latest.state, 'paused');
  assert.match(latest.note, /asked for more clarification after its question round at Build/);
  assert.equal(f.db.questionsFor(session).length, 1, 'no second form');
  assert.equal(f.count('Cross-review'), 0, 'the unfinished lane does not go on to the reviews');
  assert.notEqual(f.db.task(latest.id).state, 'done', 'the paused lane is not recorded as a finished task');
  assert.ok((f.db.pairWork(task).codex?.files || []).some(x => x.path === 'server.js'), 'the edit made before pausing is saved');
  assert.notEqual(latest.id, task);
});

test('a lane that does not ask is unaffected: the stage finishes and the reviews run', async t => {
  const f = fixture(t);
  const {task} = f.add('No questions');
  await f.run(team());
  assert.equal(f.db.task(task).state, 'done');
  assert.equal(f.db.questionsFor(f.db.task(task).session).length, 0);
});

test('parkedLanes: a lane is parked only until it finishes the stage or the task moves past it', () => {
  const build = stages[buildAt];
  const m = (id, author, step, state) => ({id, author, step, state});
  const decide = m(1, 'codex', decideAt, 'done');
  // Codex asked, Claude finished: Codex is parked, Claude is not run again.
  let p = parkedLanes([decide, m(2, 'claude', buildAt, 'done'), m(3, 'codex', buildAt, 'asked')], build, buildAt, 1);
  assert.deepEqual([...p.lanes.keys()], ['codex']);
  assert.deepEqual(p.finished, ['claude']);
  // Codex finished after answering: nothing parked, normal rules apply.
  p = parkedLanes([decide, m(2, 'claude', buildAt, 'done'), m(3, 'codex', buildAt, 'asked'), m(4, 'codex', buildAt, 'done')], build, buildAt, 1);
  assert.equal(p.lanes.size, 0);
  assert.deepEqual(p.finished, []);
  // A rerun after the answer failed: Codex is still parked (its saved work is not finished).
  p = parkedLanes([decide, m(2, 'claude', buildAt, 'done'), m(3, 'codex', buildAt, 'asked'), m(4, 'codex', buildAt, 'error')], build, buildAt, 1);
  assert.deepEqual([...p.lanes.keys()], ['codex']);
  // The task went past the stage since (a later run reached the reviews): not parked.
  p = parkedLanes([decide, m(3, 'codex', buildAt, 'asked'), m(5, 'claude', reviewAt, 'done')], build, buildAt, 1);
  assert.equal(p.lanes.size, 0);
  // Asked before the latest decision: not parked.
  p = parkedLanes([m(3, 'codex', buildAt, 'asked'), m(4, 'codex', decideAt, 'done')], build, buildAt, 4);
  assert.equal(p.lanes.size, 0);
  // Other stages never park.
  assert.equal(parkedLanes([decide, m(3, 'codex', reviewAt, 'asked')], stages[reviewAt], reviewAt, 1).lanes.size, 0);
});
