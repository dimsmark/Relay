import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/core/storage.mjs';

test('restoring the LAN listener preserves the paired browser across restarts',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'relay-phone-'));
  let store=openStore(dir,dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  assert.equal(store.phonePairing(),undefined);
  const address='192.168.1.40', expires=Date.now()+100000;
  store.rememberPhoneAddress(address);
  store.rememberPhoneSession('saved-digest',expires);
  store.close();
  store=openStore(dir,dir);
  store.rememberPhoneAddress(store.phonePairing().address);
  assert.deepEqual({...store.phonePairing()},{address,digest:'saved-digest',expires});
  assert.ok(!JSON.stringify(store.settings()).includes('saved-digest'));
});
