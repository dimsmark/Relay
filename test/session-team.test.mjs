// Team setup: per-session roles and models (storage, prompts, and live changes while a task runs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {runTask, applyTeamSetup} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {buildPrompt} from '../src/agents/agents.mjs';

const team = {
  codex:{model:'gpt-art', roles:'1. You make Materials\n2. Niagara Effects'},
  claude:{model:'opus-code', roles:'1. You are the programmer for the game'},
  both:{roles:'Review each other’s work'}
};

function fixture(t, options={}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'relay-session-team-'));
  let db = openStore(folder, folder), active;
  t.after(() => {db.close(); rmSync(folder, {recursive:true, force:true});});
  const settings = {...db.settings(), codexModel:'gpt-default', claudeModel:''};
  const add = (extra={}) => db.enqueue({text:'Make a level', requestKey:'goal'+Math.random(), projectId:db.defaultProject.id, mode:'collaborate', access:'full', settings, ...extra});
  const added = add(options);
  return {folder, settings, add, ...added, get db(){return db;}, get job(){return active;},
    restart(){db.close(); db = openStore(folder, folder);},
    run(answer){return createQueue(db, job => {
      active = job;
      const adapter = async call => {
        const message = db.messages(job.session).findLast(m => m.author === call.agent && m.state === 'running');
        return answer({...call, phase:message.step, job, message});
      };
      return runTask(db, job, {claude:adapter, codex:adapter});
    }).drain();}
  };
}
const settingsOf = (db, id) => JSON.parse(db.task(id).settings);
const normal = call => call.phase===0 ? 'Plan: Codex makes materials, Claude codes.' : call.phase===1 ? 'Split the work.\n[[relay:parallel]]' : call.phase===2 ? 'Done my part.' : 'Checked.\n## Verdict\nPass';

test('the first message saves the team with its new session, and survives a restart', t => {
  const f = fixture(t, {team});
  const saved = f.db.sessionTeam(f.session);
  assert.equal(saved.codex.roles, team.codex.roles);
  assert.equal(saved.claude.model, 'opus-code');
  assert.equal(saved.both.roles, team.both.roles);
  assert.ok(saved.updated > 0);
  f.restart();
  assert.deepEqual(f.db.sessionTeam(f.session).codex, team.codex);
});

test('teams are kept per session; a new session is filled in from the last one used in the project', t => {
  const f = fixture(t, {team});
  const other = f.add();
  assert.equal(f.db.sessionTeam(other.session), null);
  f.db.saveSessionTeam(f.db.defaultProject.id, other.session, {codex:{roles:'Only textures'}});
  assert.equal(f.db.sessionTeam(f.session).codex.roles, team.codex.roles);
  assert.equal(f.db.sessionTeam(other.session).codex.roles, 'Only textures');
  assert.equal(f.db.lastTeam(f.db.defaultProject.id).codex.roles, 'Only textures');
  // Skip sends an empty setup with the first message: nothing is saved, the last real team stays.
  const skipped = f.add({team:{codex:{model:'',roles:''},claude:{model:'',roles:''},both:{roles:''}}});
  assert.equal(f.db.sessionTeam(skipped.session), null);
  assert.equal(f.db.lastTeam(f.db.defaultProject.id).codex.roles, 'Only textures');
});

test('invalid team input is rejected with a clear message', t => {
  const f = fixture(t);
  const p = f.db.defaultProject.id;
  assert.throws(() => f.db.saveSessionTeam(p, f.session, {codex:{model:'rm -rf /'}}), /valid model name for Codex/);
  assert.throws(() => f.db.saveSessionTeam(p, f.session, {both:{roles:'x'.repeat(3001)}}), /up to 3,000 characters/);
  assert.throws(() => f.db.saveSessionTeam(p, f.session, {claude:{roles:42}}), /must be text/);
  assert.throws(() => f.db.saveSessionTeam(p, 'missing', {}), /Session not found/);
  assert.throws(() => f.add({team:{codex:{model:'bad model'}}}), /valid model name/);
});

test('session models take priority over Settings; an empty model, or clearing it, uses the Settings default', t => {
  const f = fixture(t, {team:{codex:{model:'gpt-art'}, claude:{model:''}}});
  assert.equal(settingsOf(f.db, f.task).codexModel, 'gpt-art');
  assert.equal(settingsOf(f.db, f.task).claudeModel, '');
  const queued = f.add({sessionId:f.session});
  assert.equal(settingsOf(f.db, queued.task).codexModel, 'gpt-art');
  // Clearing the model returns queued tasks to the Settings model they were created with.
  const {changed} = f.db.saveSessionTeam(f.db.defaultProject.id, f.session, {codex:{model:''}, claude:{model:'opus-new'}});
  assert.deepEqual(changed, ['codex','claude']);
  assert.equal(settingsOf(f.db, queued.task).codexModel, 'gpt-default');
  assert.equal(settingsOf(f.db, queued.task).claudeModel, 'opus-new');
});

test('recovery uses the session’s current models; an explicit Retry with model still wins', async t => {
  const f = fixture(t, {team:{claude:{model:'opus-a'}}});
  await f.run(call => { if (call.phase === 1) throw new Error('provider failed'); return normal(call); });
  assert.equal(f.db.task(f.task).state, 'error');
  f.db.saveSessionTeam(f.db.defaultProject.id, f.session, {claude:{model:'opus-b'}});
  const retried = f.db.enqueueRecovery(f.db.defaultProject.id, f.task, 'retry', null, null);
  assert.equal(settingsOf(f.db, retried.task).claudeModel, 'opus-b');
  const g = fixture(t, {team:{claude:{model:'opus-a'}}});
  await g.run(call => { if (call.phase === 1) throw new Error('provider failed'); return normal(call); });
  const explicit = g.db.enqueueRecovery(g.db.defaultProject.id, g.task, 'retry', null, 'opus-explicit');
  assert.equal(settingsOf(g.db, explicit.task).claudeModel, 'opus-explicit');
});

test('both agents get every role and launch on their chosen models', async t => {
  const f = fixture(t, {team});
  const calls = [];
  await f.run(call => { calls.push(call); return normal(call); });
  assert.equal(f.db.task(f.task).state, 'done');
  for (const call of calls) {
    assert.match(call.prompt, /Team roles the user set for this session/);
    assert.match(call.prompt, /Codex:\n1\. You make Materials/);
    assert.match(call.prompt, /Claude Code:\n1\. You are the programmer/);
    assert.match(call.prompt, /Both agents:\nReview each other’s work/);
    assert.match(call.prompt, call.agent === 'codex' ? /You are Codex\./ : /You are Claude Code\./);
    assert.equal(call.model, call.agent === 'codex' ? 'gpt-art' : 'opus-code');
    assert.doesNotMatch(call.prompt, /changed them during this task/);
  }
});

test('a session without roles adds no team section', () => {
  const prompt = buildPrompt('claude', [{author:'user', state:'done', text:'hi'}], false, false, 'collaborate', '', {team:{codex:{model:'x', roles:''}, claude:{roles:''}, both:{roles:''}}});
  assert.doesNotMatch(prompt, /Team roles/);
});

test('a role edit during a task reaches the next turn without interrupting the running one', async t => {
  const f = fixture(t, {team});
  let result, claudePrompt;
  await f.run(call => {
    if (call.phase === 0) {
      result = applyTeamSetup(f.db, [f.job], f.db.defaultProject.id, f.session,
        {...team, codex:{...team.codex, roles:'You only make Niagara effects'}});
      assert.equal(call.signal.aborted, false);
    }
    if (call.phase === 1) claudePrompt = call.prompt;
    return normal(call);
  });
  assert.equal(result.applied, 'next-turn');
  assert.deepEqual(result.changed, []);
  assert.match(claudePrompt, /Codex:\nYou only make Niagara effects/);
  assert.doesNotMatch(claudePrompt, /You make Materials/);
  assert.match(claudePrompt, /changed them during this task/);
  assert.equal(f.db.messages(f.session).filter(m => m.state === 'interrupted').length, 0);
});

test('a model change restarts only that agent’s running turn on the new model, keeping its partner', async t => {
  const f = fixture(t, {team});
  const phase2 = [];
  let result;
  await f.run(async call => {
    if (call.phase !== 2) return normal(call);
    phase2.push([call.agent, call.model]);
    if (call.agent === 'claude' && call.model === 'opus-code') {
      const stopped = new Promise((resolve, reject) => call.signal.addEventListener('abort', () => reject(new Error('aborted')), {once:true}));
      result = applyTeamSetup(f.db, [f.job], f.db.defaultProject.id, f.session, {...team, claude:{...team.claude, model:'opus-new'}});
      return stopped;
    }
    if (call.agent === 'claude') assert.match(call.prompt, /Last interrupted output/);
    return normal(call);
  });
  assert.equal(result.applied, 'restarted');
  assert.deepEqual(result.changed, ['claude']);
  assert.deepEqual(phase2.filter(([a]) => a === 'codex'), [['codex','gpt-art']]);
  assert.deepEqual(phase2.filter(([a]) => a === 'claude'), [['claude','opus-code'], ['claude','opus-new']]);
  const interrupted = f.db.messages(f.session).filter(m => m.state === 'interrupted');
  assert.equal(interrupted.length, 1);
  assert.match(interrupted[0].detail, /model chosen in Team setup/);
  assert.equal(f.db.task(f.task).state, 'done');
  // Review turns after the restart also run on the new model.
  assert.equal(settingsOf(f.db, f.task).claudeModel, 'opus-new');
});

test('side questions use the session models but never save a team', t => {
  const f = fixture(t, {team});
  const before = f.db.sessionTeam(f.session).updated;
  const side = f.db.enqueue({text:'Quick question', requestKey:'side', projectId:f.db.defaultProject.id, sessionId:f.session, mode:'codex', access:'read', settings:f.settings, side:true, team:{codex:{roles:'ignored'}}});
  assert.equal(f.db.sessionTeam(f.session).updated, before);
  assert.equal(settingsOf(f.db, side.task).codexModel, 'gpt-art');
});

test('a model change restarts the agent at once, while its partner is still working in parallel', async t => {
  const f = fixture(t, {team});
  let restartedBegan;
  const began = new Promise(resolve => { restartedBegan = resolve; });
  let partnerSaw = null;
  await f.run(async call => {
    if (call.phase !== 2) return normal(call);
    if (call.agent === 'codex') {
      // The partner only finishes after Claude's restarted turn has begun; waiting for it would deadlock.
      partnerSaw = await Promise.race([began.then(() => 'restarted first'), new Promise(r => setTimeout(() => r('timed out'), 3000))]);
      return normal(call);
    }
    if (call.model === 'opus-code') {
      const stopped = new Promise((_, reject) => call.signal.addEventListener('abort', () => reject(new Error('aborted')), {once:true}));
      setTimeout(() => applyTeamSetup(f.db, [f.job], f.db.defaultProject.id, f.session, {...team, claude:{...team.claude, model:'opus-new'}}), 20);
      return stopped;
    }
    restartedBegan();
    return normal(call);
  });
  assert.equal(partnerSaw, 'restarted first');
  assert.equal(f.db.task(f.task).state, 'done');
  assert.equal(f.db.messages(f.session).filter(m => m.state === 'interrupted').length, 1);
});

test('clearing every role during a task tells both agents the earlier roles no longer apply', async t => {
  const f = fixture(t, {team});
  const later = [];
  await f.run(call => {
    if (call.phase === 0) applyTeamSetup(f.db, [f.job], f.db.defaultProject.id, f.session,
      {codex:{model:'gpt-art', roles:''}, claude:{model:'opus-code', roles:''}, both:{roles:''}});
    else later.push(call.prompt);
    return normal(call);
  });
  assert.ok(later.length >= 3);
  for (const prompt of later) {
    assert.match(prompt, /no roles are set now\. Any earlier role assignments no longer apply/);
    assert.doesNotMatch(prompt, /You make Materials/);
  }
});
