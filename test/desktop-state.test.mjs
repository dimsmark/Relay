import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDesktopState} from '../src/platform/desktop-state.mjs';
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay ui state '));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
test('desktop drafts, attachments, quotes and settings survive reopening with deletion tombstones',t=>{
  const dir=fixture(t),state=openDesktopState(dir);
  const entries={'relay.draft.project':'hello','relay.attachments.project':'["sprite.png"]','relay.quotes.project':'["quote"]','relay.studio.sound':'{"muted":true}'};
  state.save(entries);assert.deepEqual(openDesktopState(dir).read(),entries);
  state.save({'relay.draft.project':null});assert.equal(openDesktopState(dir).read()['relay.draft.project'],null);
  assert.equal(openDesktopState(dir).read()['relay.quotes.project'],'["quote"]');
});
test('desktop state rejects unrelated secrets, sound leases and oversized values without losing drafts',t=>{
  const state=openDesktopState(fixture(t));state.save({'relay.draft.a':'keep'});
  for(const changes of [{token:'secret'},{'relay.studio.sound.owner':'lease'},{'relay.draft.a':3},{'relay.draft.a':'x'.repeat(110001)}])assert.throws(()=>state.save(changes));
  assert.deepEqual(state.read(),{'relay.draft.a':'keep'});
});
test('corrupt desktop state fails closed and preserves recovery bytes',t=>{
  const dir=fixture(t),file=path.join(dir,'desktop-ui-state.json');fs.writeFileSync(file,'broken');
  assert.throws(()=>openDesktopState(dir),/recovery/);assert.equal(fs.readFileSync(file,'utf8'),'broken');
});
