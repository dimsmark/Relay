// Each session preselects the agent it last spoke to, so a message isn't sent to the wrong one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';
import {sessionMode} from '../public/routes.js';

test('sessions report who their last main message went to, ignoring side questions', t => {
  const folder = mkdtempSync(path.join(tmpdir(), 'relay-mode-')), db = openStore(folder, folder);
  t.after(() => {db.close(); rmSync(folder, {recursive:true, force:true});});
  const projectId = db.defaultProject.id;
  const send = (mode, sessionId, extra={}) => db.enqueue({text:'Hi', requestKey:'k'+Math.random(), projectId, sessionId, mode, access:'read', settings:db.settings(), ...extra});
  const a = send('claude').session, b = send('codex').session;
  const row = id => db.sessions(projectId).find(s => s.id === id);
  assert.equal(row(a).last_mode, 'claude');
  assert.equal(row(b).last_mode, 'codex');
  const second = send('collaborate', a);
  assert.equal(row(a).last_mode, 'collaborate');
  send('codex', a, {side:true});
  assert.equal(row(a).last_mode, 'collaborate');
  assert.equal(row(a).last_task, second.task);
});

test('a session opens on its last agent, whatever was used elsewhere', () => {
  assert.equal(sessionMode({last_task:4, last_mode:'claude'}, null, 'codex'), 'claude');
  assert.equal(sessionMode(null, null, 'codex'), 'codex');
  assert.equal(sessionMode(null, null, null), 'collaborate');
});

test('an unsent choice is kept until the session gets a newer message', () => {
  const saved = {mode:'codex', last:4};
  assert.equal(sessionMode({last_task:4, last_mode:'claude'}, saved, 'claude'), 'codex');
  assert.equal(sessionMode({last_task:5, last_mode:'claude'}, saved, 'codex'), 'claude');
  assert.equal(sessionMode(null, {mode:'explore', last:null}, 'claude'), 'explore');
  assert.equal(sessionMode({last_task:4, last_mode:'claude'}, {mode:'gone', last:4}, 'codex'), 'claude');
});

test('attached Claude sessions only offer Claude or Consult Codex', () => {
  const at = last_mode => sessionMode({claude:{}, last_task:1, last_mode}, null, 'collaborate');
  assert.deepEqual(['continued', 'consult', 'direct'].map(at), ['claude', 'codex', 'codex']);
  assert.equal(sessionMode({claude:{}}, null, 'codex'), 'claude');
});
