import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {phoneAdapters,startPhone,phoneRouteAllowed,createPhoneAccess} from '../src/platform/phone.mjs';
import {openStore} from '../src/core/storage.mjs';

const adapter=phoneAdapters()[0];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function unusedPort(address){const s=http.createServer();s.listen(0,address);await once(s,'listening');const port=s.address().port;await new Promise(r=>s.close(r));return port;}

test('phone capabilities allow conversation controls and deny machine APIs, including future routes',()=>{
  assert.equal(phoneRouteAllowed('GET','/api/usage-diagnostics'),true);
  assert.equal(phoneRouteAllowed('POST','/api/usage-diagnostics'),false);
  for(const route of ['run','direction','questions','permissions/answer','stop','recover','pause'])assert.ok(phoneRouteAllowed('POST','/api/'+route));
  for(const route of ['phone-access','desktop/state','desktop/choose-folder','desktop/application','desktop/close','agents/action','agents/setup','agents/check','agents/tools','projects','projects/one/relay-import','restart','new-host-feature']){
    assert.equal(phoneRouteAllowed('POST','/api/'+route),false,route);
    assert.equal(phoneRouteAllowed('GET','/api/'+route),false,route);
  }
});

test('port conflicts are reported and recover without changing the saved LAN port', {skip:!adapter},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'relay-phone-port-')),store=openStore(dir,dir);
  const occupied=http.createServer().listen(0,adapter.address);await once(occupied,'listening');const port=occupied.address().port;
  const phone=createPhoneAccess(store,(_req,res)=>res.end('ok'));
  t.after(async()=>{await phone.close();if(occupied.listening)await new Promise(r=>occupied.close(r));store.close();await fs.rm(dir,{recursive:true,force:true});});
  await assert.rejects(phone.change({enabled:true,address:adapter.address,port}),/port is in use/);
  assert.equal(phone.status().listening,false);assert.equal(store.settings().phoneAccess.port,port);
  await new Promise(r=>occupied.close(r));await phone.restore();
  assert.equal(phone.status().listening,true);assert.equal(phone.status().port,port);assert.equal(phone.status().error,'');
  await phone.change({enabled:false});assert.equal(phone.status().listening,false);
  await phone.restore();assert.equal(phone.status().listening,false,'disabled access does not silently reopen');
});

test('invitations expire, are single use, replace a browser and reject foreign origins/hosts', {skip:!adapter},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'relay-phone-auth-'));
  const store=openStore(dir,dir),listener=startPhone(adapter.address,0,(_req,res)=>res.end('paired'),store);
  await once(listener,'listening');
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));store.close();await fs.rm(dir,{recursive:true,force:true});});
  const origin='http://'+adapter.address+':'+listener.address().port;
  const pair=key=>fetch(origin+'/phone/pair',{method:'POST',headers:{Origin:origin,'X-Relay-Pair':key}});
  const key=new URL(listener.invitation()).hash.slice(1),now=Date.now();
  t.mock.method(Date,'now',()=>now+30*60*1000+1);
  assert.equal((await pair(key)).status,403);t.mock.restoreAll();
  const first=new URL(listener.invitation()).hash.slice(1);
  const paired=await pair(first);assert.equal(paired.status,204);
  assert.match(paired.headers.get('set-cookie'),/SameSite=Lax/,'notification navigation retains pairing');
  const cookie=paired.headers.get('set-cookie').split(';')[0];
  assert.equal((await pair(first)).status,403);
  assert.equal(await(await fetch(origin+'/api/state',{headers:{Cookie:cookie}})).text(),'paired');
  assert.equal((await fetch(origin+'/api/state',{headers:{Cookie:cookie,Origin:'http://evil.invalid'}})).status,403);
  const badHost=await new Promise((resolve,reject)=>{http.get(origin+'/api/state',{headers:{Cookie:cookie,Host:'evil.invalid'}},r=>{r.resume();resolve(r.statusCode);}).on('error',reject);});
  assert.equal(badHost,403);
  const second=await pair(new URL(listener.invitation()).hash.slice(1));assert.equal(second.status,204);
  assert.equal((await fetch(origin+'/api/state',{headers:{Cookie:cookie}})).status,401);
  listener.forget();assert.equal((await fetch(origin+'/api/state',{headers:{Cookie:second.headers.get('set-cookie').split(';')[0]}})).status,401);
});

test('desktop LAN access persists independently of loopback, supports shared tasks and revokes access', {skip:!adapter,timeout:30000},async t=>{
  const root=path.resolve(import.meta.dirname,'..'),dir=await fs.mkdtemp(path.join(os.tmpdir(),'relay-phone-api-'));
  const dataDir=path.join(dir,'data');let child,base,token,project,log='';
  const stop=async()=>{if(child&&child.exitCode===null){const done=once(child,'exit');child.kill();await done;}};
  t.after(async()=>{await stop();await fs.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const start=async()=>{
    log='';child=spawn(process.execPath,['server.mjs'],{cwd:root,windowsHide:true,stdio:'pipe',env:{...process.env,RELAY_PORT:'0',RELAY_DESKTOP_HOST:'1',RELAY_DATA_DIR:dataDir,RELAY_INITIAL_PROJECT:dir}});
    child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);
    for(let i=0;i<150;i++){const match=log.match(/Relay studio is running at (http:\/\/127.0.0.1:\d+)/);if(match){base=match[1];break;}if(child.exitCode!==null)throw Error(log);await delay(50);}
    const state=await(await fetch(base+'/api/state')).json();token=state.token;project=state.project.id;
  };
  const post=(url,route,data={},cookie)=>fetch(url+'/api/'+route,{method:'POST',headers:{Origin:url,'Content-Type':'application/json','X-Relay-Token':token,...cookie?{Cookie:cookie}:{}},body:JSON.stringify({project,...data})});
  await start();assert.equal((await(await fetch(base+'/api/phone-access')).json()).enabled,false);
  const port=await unusedPort(adapter.address);
  const enabled=await post(base,'phone-access',{enabled:true,address:adapter.address,port});assert.equal(enabled.status,200,await enabled.clone().text());
  const lan=(await enabled.json()).url;
  const invitation=await(await post(base,'phone-access',{action:'invite'})).json();
  assert.equal((await fetch(lan+'/api/state')).status,401);
  const pair=await fetch(lan+'/phone/pair',{method:'POST',headers:{Origin:lan,'X-Relay-Pair':new URL(invitation.invitation).hash.slice(1)}});
  assert.equal(pair.status,204);const cookie=pair.headers.get('set-cookie').split(';')[0];
  const get=route=>fetch(lan+route,{headers:{Cookie:cookie}});
  const remote=await(await get('/api/state')).json();assert.equal(remote.appProfile,'phone');assert.equal(remote.capabilities.native,false);
  assert.match(await(await get('/')).text(),/data-profile="phone"/);
  for(const route of ['phone-access','desktop/state','desktop/choose-folder','desktop/application','agents/action','agents/setup','projects','restart']){
    assert.equal((await post(lan,route,{},cookie)).status,403,route);
    assert.equal((await get('/api/'+route)).status,403,route);
  }
  // Hold dispatch so this integration test never launches a provider.
  assert.equal((await post(base,'hold',{hold:true})).status,200);
  const message={text:'Task from the phone',mode:'codex',access:'read',requestKey:'phone-task'};
  const sent=await post(lan,'run',message,cookie);assert.equal(sent.status,202,await sent.clone().text());const task=await sent.json();
  const retry=await(await post(lan,'run',message,cookie)).json();assert.equal(retry.task,task.task);
  const desktop=await(await fetch(base+'/api/session?id='+task.session+'&project='+project)).json();assert.equal(desktop.tasks.length,1);
  assert.ok(desktop.tasks.some(m=>m.text==='Task from the phone'));
  assert.equal((await post(lan,'unqueue',{task:task.task},cookie)).status,200);
  const oldBase=base;await stop();await start();
  assert.notEqual(base,oldBase); // OS-selected desktop port; LAN port stays configured.
  for(let i=0;i<50;i++){try{if((await get('/api/state')).ok)break;}catch{}await delay(50);}
  assert.equal((await get('/api/state')).status,200);
  assert.equal((await(await fetch(base+'/api/phone-access')).json()).url,lan);
  assert.equal((await post(base,'phone-access',{action:'forget'})).status,200);
  assert.equal((await get('/api/state')).status,401);
  assert.equal((await post(base,'phone-access',{enabled:false})).status,200);
  await assert.rejects(get('/api/state'));
  await stop();await start();assert.equal((await(await fetch(base+'/api/phone-access')).json()).enabled,false);
});
