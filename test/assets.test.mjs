import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {loadAssets} from '../src/core/assets.mjs';
import {routes} from '../public/routes.js';
import {fileURLToPath} from 'node:url';

test('the published workflow picker and the shared route catalog agree',()=>{
  const assets=loadAssets(fileURLToPath(new URL('../public/',import.meta.url)));
  const picker=assets.get('/').data.toString().match(/<select id="mode"[^>]*>([\s\S]*?)<\/select>/)[1];
  const choices=Array.from(picker.matchAll(/<option value="([^"]+)"/g),m=>m[1]);
  // Routes that only apply to an attached Claude conversation are offered there, not in the picker.
  const general=Object.entries(routes).filter(([,r])=>!r.attachedOnly).map(([key])=>key);
  assert.deepEqual(choices.sort(),general.sort());
  assert.ok(Object.values(routes).some(r=>r.attachedOnly));
  assert.ok(routes.team.summary);
});

test('an edit introducing a browser module is served together on the next start', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-assets-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const entry = path.join(directory, 'app.js');
  fs.writeFileSync(entry, 'export const version = 1;');
  const running = loadAssets(directory);

  fs.writeFileSync(entry, "import './new.js';");
  fs.writeFileSync(path.join(directory, 'new.js'), 'export const version = 2;');
  const restarted = loadAssets(directory);
  assert.equal(running.get('/app.js').data.toString(), 'export const version = 1;');
  assert.equal(running.has('/new.js'), false);
  assert.equal(restarted.get('/app.js').data.toString(), "import './new.js';");
  assert.match(restarted.get('/new.js').type, /javascript/);
});
