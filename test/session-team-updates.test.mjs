import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {runTask, applyTeamSetup} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';

const team = {
  codex:{model:'codex-old', roles:'Make the materials.'},
  claude:{model:'claude-old', roles:'Write the gameplay code.'},
  both:{roles:'Review each other’s work.'}
};
const normal = call => call.phase === 0 ? 'Plan the work.' : call.phase === 1
  ? 'Work independently.\n[[relay:parallel]]' : call.phase === 2 ? 'Work complete.' : '## Verdict\nPass';
const deferred = () => {
  let resolve;
  const promise = new Promise(r => {resolve = r;});
  return {promise, resolve};
};
async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label)), 10000);
    })]);
  } finally { clearTimeout(timer); }
}
function fixture(t) {
  const folder = mkdtempSync(path.join(tmpdir(), 'relay-team-updates-'));
  const db = openStore(folder, folder);
  t.after(() => {db.close(); rmSync(folder, {recursive:true, force:true});});
  const added = db.enqueue({text:'Build a level', requestKey:'goal', projectId:db.defaultProject.id,
    mode:'collaborate', access:'full', settings:db.settings(), team});
  let active;
  return {db, ...added, get job(){return active;},
    update(input){return applyTeamSetup(db, [active], db.defaultProject.id, added.session, input);},
    run(answer){return createQueue(db, job => {
      active = job;
      const adapter = call => {
        const message = db.messages(job.session).findLast(m => m.author === call.agent && m.state === 'running');
        return answer({...call, phase:message.step});
      };
      return runTask(db, job, {codex:adapter, claude:adapter});
    }).drain();}
  };
}

for (const changedAgent of ['codex','claude']) {
  test(`changing ${changedAgent}'s model restarts after its exit while its partner is still working`, async t => {
    const f = fixture(t);
    const bothStarted = deferred(), abortSeen = deferred(), allowExit = deferred();
    const replacementStarted = deferred(), releasePartner = deferred();
    const started = new Set(), calls = [];
    let oldExited = false, partnerExited = false, partnerAborted = false;
    const running = f.run(async call => {
      if (call.phase !== 2) return normal(call);
      calls.push([call.agent, call.model]);
      started.add(call.agent);
      if (started.size === 2) bothStarted.resolve();
      if (call.agent !== changedAgent) {
        call.signal.addEventListener('abort', () => {partnerAborted = true;}, {once:true});
        await releasePartner.promise;
        partnerExited = true;
        return normal(call);
      }
      if (call.model === `${changedAgent}-new`) {
        replacementStarted.resolve({oldExited, partnerExited, partnerAborted, prompt:call.prompt});
        return normal(call);
      }
      await new Promise(resolve => call.signal.addEventListener('abort', () => {
        abortSeen.resolve(); resolve();
      }, {once:true}));
      await allowExit.promise;
      oldExited = true;
      throw new Error('Old process exited after cancellation');
    });
    try {
      await within(bothStarted.promise, 'Both agents did not start');
      const result = f.update({...team, [changedAgent]:{...team[changedAgent], model:`${changedAgent}-new`}});
      assert.equal(result.applied, 'restarted');
      await within(abortSeen.promise, 'The changed agent was not cancelled');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls.length, 2, 'Replacement must wait for the old process to exit');
      allowExit.resolve();
      const replacement = await within(replacementStarted.promise, 'Replacement waited for the unchanged partner to finish');
      assert.equal(replacement.oldExited, true);
      assert.equal(replacement.partnerExited, false);
      assert.equal(replacement.partnerAborted, false);
      assert.match(replacement.prompt, /Last interrupted output/);
    } finally {
      allowExit.resolve(); releasePartner.resolve();
      await running;
    }
    assert.equal(calls.filter(([agent]) => agent !== changedAgent).length, 1);
    assert.equal(f.db.task(f.task).state, 'done');
  });
}

test('clearing every role explicitly removes earlier assignments in both agents’ subsequent prompts', async t => {
  const f = fixture(t), later = [];
  await f.run(async call => {
    if (call.phase === 0) {
      // Make the change later than the original prompt, including on a coarse clock.
      await new Promise(resolve => setTimeout(resolve, 20));
      f.update({codex:{model:team.codex.model, roles:''}, claude:{model:team.claude.model, roles:''}, both:{roles:''}});
      assert.equal(call.signal.aborted, false);
    } else later.push(call);
    return normal(call);
  });
  assert.deepEqual(new Set(later.map(call => call.agent)), new Set(['codex','claude']));
  for (const call of later) {
    assert.match(call.prompt, /no roles are set|(?:roles|responsibilities|assignments)[^\n]*(?:cleared|removed)|(?:cleared|removed)[^\n]*(?:roles|responsibilities|assignments)/i);
    assert.match(call.prompt, /(?:no longer|do not|don't)[^\n]*(?:roles|responsibilities|assignments)|(?:roles|responsibilities|assignments)[^\n]*(?:no longer|do not|don't)/i);
  }
  assert.equal(f.db.task(f.task).state, 'done');
});
