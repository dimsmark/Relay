import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test('Desktop starts the packaged viewer with migrated keyed Wi-Fi access', {timeout:30000}, async t=>{
  const app=process.env.RELAY_CHECK_APP||path.resolve(import.meta.dirname,'..');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'relay-desktop-studio-'));
  const project=path.join(dir,'project'),data=path.join(dir,'data');
  await fs.mkdir(path.join(project,'.relay'),{recursive:true});
  const key='test-studio-key-12345678901234567890';
  const viewer=await freePort(),lan=await freePort();
  await fs.writeFile(path.join(project,'.relay/studio-lan.json'),JSON.stringify({enabled:true,key,host:'127.0.0.1',port:lan}));
  const child=spawn(process.execPath,[path.join(app,'server.mjs')],{cwd:app,windowsHide:true,stdio:'pipe',env:{...process.env,RELAY_DESKTOP_HOST:'1',RELAY_DATA_DIR:data,RELAY_INITIAL_PROJECT:project,RELAY_PORT:'0',STUDIO_WIDGET_PORT:String(viewer),RELAY_STUDIO_LAN:'1',RELAY_QUOTAS:'0'}});
  let log='';child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);
  t.after(async()=>{child.kill();await delay(400);await fs.rm(dir,{recursive:true,force:true,maxRetries:5});});
  const base=`http://127.0.0.1:${lan}`;
  let response;
  for(let i=0;i<100;i++){try{response=await fetch(base+'/'+key+'/');if(response.ok)break;}catch{}await delay(100);}
  assert.ok(response?.ok,log);
  assert.equal((await fetch(base+'/')).status,403);
  const state=await fetch(base+'/'+key+'/state?scope=project');
  assert.equal(state.status,200,await state.text());
  assert.equal(JSON.parse(await fs.readFile(path.join(data,'studio-lan.json'))).key,key);
});
