// Run after cargo build --locked --manifest-path desktop/Cargo.toml.
// Uses only temporary data, OS-assigned ports and stand-in worker processes.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {openStore} from '../src/core/storage.mjs';

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const backendApp = process.env.RELAY_CHECK_APP || app;
const runtimeNode = process.env.RELAY_CHECK_NODE || process.execPath;
const binary = path.join(app, 'desktop/target/debug/relay-desktop-host.exe');
const delay = ms => new Promise(r => setTimeout(r, ms));
async function until(check, label, ms = 15000) {
  const end = Date.now() + ms;
  do { const value = await check(); if(value) return value; await delay(50); } while(Date.now() < end);
  throw Error('Timed out: '+label);
}
const alive = pid => { try {process.kill(pid, 0); return true;} catch {return false;} };
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay rust á '));
  const project = path.join(root, 'project ü'), data = path.join(root, 'data');
  await fs.mkdir(project);
  const cleanups=[];
  t.after(async () => {
    for(const cleanup of cleanups.reverse())await cleanup();
    await fs.rm(root, {recursive:true, force:true, maxRetries:15, retryDelay:100});
  });
  return {root, project, data, cleanups};
}
function launch(t, f, options = {}) {
  const child = spawn(binary, ['--node',runtimeNode,'--app-root',options.app||backendApp,'--data-dir',f.data,'--project-dir',f.project,...(options.port==null?[]:['--port',String(options.port)])],
    {windowsHide:true, stdio:'pipe', env:{...process.env, ...options.env}});
  let out='', err='', exit=null, spawnError=null;
  const events=[];
  child.stdout.on('data', b => {out+=b;for(;;){const i=out.indexOf('\n');if(i<0)break;const line=out.slice(0,i);out=out.slice(i+1);try{events.push(JSON.parse(line));}catch{}}});
  child.stderr.on('data', b => {err+=b;});
  child.on('error', e => {spawnError=e;});
  child.on('exit', (code,signal) => {exit={code,signal};});
  child.stdin.on('error',()=>{});
  const done = () => until(()=>exit || (spawnError && Promise.reject(spawnError)), 'host exit: '+err);
  f.cleanups.push(async () => {if(!exit&&!spawnError){child.stdin.end('stop\n');await done().catch(()=>child.kill());}});
  return {child, events, done, error:()=>err,
    ready: async (index=0) => until(()=>{
      if(spawnError)throw spawnError;
      if(exit)throw Error('Host exited before ready: '+err);
      return events.filter(e=>e.event==='ready')[index]?.backend;
    }, 'readiness')};
}
const state = async url => (await fetch(url+'/api/state')).json();
const post = (url,token,route,body={}) => fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:JSON.stringify(body)});

test('desktop UI state survives a different port and enforces authentication', {skip:process.platform!=='win32',timeout:60000},async t=>{
  const f=await fixture(t),host=launch(t,f),first=await host.ready(),snapshot=await state(first.url);
  assert.equal((await post(first.url,'bad','/api/desktop/state',{changes:{'relay.draft.fixture':'lost'}})).status,403);
  const changes={'relay.draft.fixture':'kept draft','relay.studio.sound':'{"muted":true}','relay.quotes.fixture':'quoted text'};
  assert.equal((await post(first.url,snapshot.token,'/api/desktop/state',{changes})).status,200);
  assert.equal((await post(first.url,snapshot.token,'/api/desktop/state',{changes:{token:'no'}})).status,400);
  host.child.stdin.end('stop\n');await host.done();
  const occupant=http.createServer((req,res)=>res.end('untouched'));await new Promise(r=>occupant.listen(first.port,'127.0.0.1',r));f.cleanups.push(()=>new Promise(r=>occupant.close(r)));
  const next=launch(t,f),second=await next.ready();assert.notEqual(second.port,first.port);
  assert.deepEqual((await(await fetch(second.url+'/api/desktop/state')).json()).entries,changes);
});

for(const crash of [false,true])test('explicit persistent app outlives host '+(crash?'crash':'shutdown')+' while backend workers remain contained', {skip:process.platform!=='win32',timeout:60000},async t=>{
  const f=await fixture(t),marker=path.join(f.project,'pid.txt');
  await fs.writeFile(path.join(f.project,'index.js'),"require('fs').writeFileSync("+JSON.stringify(marker)+",String(process.pid));setInterval(()=>{},1000);");
  const host=launch(t,f),ready=await host.ready(),snapshot=await state(ready.url),request={project:snapshot.project.id,file:runtimeNode};
  assert.equal((await post(ready.url,'bad','/api/desktop/application',request)).status,403);
  assert.equal((await post(ready.url,snapshot.token,'/api/desktop/application',request)).status,409);
  const plan=await(await post(ready.url,snapshot.token,'/api/desktop/application',{...request,preview:true})).json();
  assert.equal(await fs.stat(marker).then(()=>true).catch(()=>false),false,'preview never launches');
  const response=await post(ready.url,snapshot.token,'/api/desktop/application',{...request,confirmation:plan.confirmation});assert.equal(response.status,202,await response.clone().text());
  const {pid}=await response.json();f.cleanups.push(async()=>{if(alive(pid))process.kill(pid);await until(()=>!alive(pid),'persistent fixture stopped');});
  await until(()=>fs.readFile(marker,'utf8').catch(()=>null),'persistent application ready');
  if(crash)host.child.kill();else host.child.stdin.end('stop\n');await host.done();await until(()=>!alive(ready.pid),'backend exits');assert.ok(alive(pid),'explicit app stays open');
});

test('setup action HTTP previews are passive and launches need the reviewed command', {skip:process.platform!=='win32',timeout:60000},async t=>{
  const f=await fixture(t),host=launch(t,f),ready=await host.ready(),snapshot=await state(ready.url);
  assert.equal((await post(ready.url,'bad','/api/agents/action',{agent:'codex',action:'install',preview:true})).status,403);
  const plan=await(await post(ready.url,snapshot.token,'/api/agents/action',{agent:'codex',action:'install',preview:true})).json();
  assert.match(plan.command,/chatgpt.com/);assert.ok(plan.confirmation);
  assert.equal((await post(ready.url,snapshot.token,'/api/agents/action',{agent:'codex',action:'install',confirmation:'stale'})).status,409);
  assert.deepEqual((await(await fetch(ready.url+'/api/agents/actions')).json()).actions,[]);
});

test('agent setup persists selected programs and uses them for checks and tasks',{skip:process.platform!=='win32',timeout:60000},async t=>{
  const f=await fixture(t),selected=path.join(f.root,'selected agent.cmd'),script=path.join(f.root,'selected.mjs');
  const marker=path.join(f.root,'launch.json');
  await fs.writeFile(script,`import fs from 'node:fs';
if(process.argv.includes('--version'))console.log('codex-cli 1.2.3');
else if(process.argv.includes('status'))console.error('Logged in using ChatGPT secret-value');
else {let text='';for await(const c of process.stdin)text+=c;fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify(process.argv));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Fixture complete'}}));}`);
  await fs.writeFile(selected,'@node "%~dp0\\selected.mjs" %*');
  const host=launch(t,f),first=await host.ready(),url=first.url;
  let snapshot=await state(url);
  assert.equal(snapshot.settings.codexModel,'');
  assert.equal((await fetch(url+'/api/agents/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agent:'codex',path:selected})})).status,403);
  assert.equal((await fetch(url+'/api/agents/tools',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
  assert.equal((await post(url,snapshot.token,'/api/agents/setup',{agent:'codex',path:'relative.cmd'})).status,400);
  assert.equal((await post(url,snapshot.token,'/api/agents/setup',{agent:'codex',path:selected})).status,200);
  const inventory=await (await fetch(url+'/api/agents/setup')).json();
  assert.equal(inventory.agents.find(a=>a.agent==='codex').path,selected);
  const guide=inventory.agents.find(a=>a.agent==='codex').guide;
  assert.ok(guide.signin.includes(script));assert.ok(guide.signin.endsWith("'login'"));
  assert.equal(await fs.stat(marker).then(()=>true).catch(()=>false),false,'loading setup never launches the agent');
  const tools=await post(url,snapshot.token,'/api/agents/tools');assert.equal(tools.status,200);
  assert.deepEqual((await tools.json()).tools.map(t=>t.id),['powershell','git','git-bash']);
  assert.equal(await fs.stat(marker).then(()=>true).catch(()=>false),false,'tool checks never launch agents');
  const checked=await (await post(url,snapshot.token,'/api/agents/check',{agent:'codex'})).json();
  assert.equal(checked.status,'ready');assert.equal(checked.version,'1.2.3');assert.doesNotMatch(JSON.stringify(checked),/secret-value/);
  const run=await post(url,snapshot.token,'/api/run',{project:snapshot.project.id,mode:'codex',access:'read',text:'fixture only',requestKey:'setup-check'});
  assert.equal(run.status,202,await run.text());
  const args=await until(()=>fs.readFile(marker,'utf8').then(JSON.parse).catch(()=>null),'selected program launched');
  assert.ok(!args.includes('--model'),'desktop uses the CLI model default');
  await until(async()=>!(await state(url)).active,'task completion');
  await post(url,snapshot.token,'/api/restart');
  await host.ready(1);snapshot=await state(url);
  assert.equal((await (await fetch(url+'/api/agents/setup')).json()).agents.find(a=>a.agent==='codex').savedPath,selected);
  await fs.rename(selected,selected+'.removed');
  assert.equal((await (await fetch(url+'/api/agents/setup')).json()).agents.find(a=>a.agent==='codex').guide.signin,null);
  assert.equal((await (await post(url,snapshot.token,'/api/agents/check',{agent:'codex'})).json()).status,'missing');
  assert.equal((await state(url)).agents.codex,false,'missing override does not fall back to the developer CLI');
  assert.equal((await post(url,snapshot.token,'/api/agents/setup',{agent:'codex',path:''})).status,200);
  assert.equal((await (await fetch(url+'/api/agents/setup')).json()).agents.find(a=>a.agent==='codex').savedPath,'');
});

test('real backend: isolated data/project, ephemeral port, auth, restart and graceful close', {skip:process.platform!=='win32',timeout:60000}, async t => {
  const f = await fixture(t);
  const db = openStore(f.data, f.project);
  db.rememberPhoneAddress('127.0.0.2');
  db.close();
  const host = launch(t,f,{env:{STUDIO_WIDGET_PORT:'1',NODE_OPTIONS:'--require=does-not-exist'}});
  const first = await host.ready();
  assert.notEqual(first.port,0);
  assert.equal(first.protocol,1);
  let s = await state(first.url);
  assert.equal(s.app,'Relay');
  assert.equal(await fs.realpath(s.project.folder),await fs.realpath(f.project));
  assert.equal((await fetch(first.url+'/')).status,200);
  assert.equal((await fetch(first.url+'/phone')).status,404,'saved phone listener is suppressed');
  assert.equal((await post(first.url,'bad','/api/hold',{hold:true})).status,403);
  assert.equal((await fetch(first.url+'/api/state',{headers:{Origin:'https://unrelated.invalid'}})).status,403);
  const wrongHost=await new Promise((resolve,reject)=>{
    http.get(first.url+'/api/state',{headers:{Host:'unrelated.invalid'}},res=>{res.resume();resolve(res.statusCode);}).on('error',reject);
  });
  assert.equal(wrongHost,403);
  assert.equal((await post(first.url,s.token,'/api/hold',{hold:true})).status,200);
  assert.equal((await post(first.url,s.token,'/api/restart')).status,202);
  const second = await host.ready(1);
  assert.equal(second.url,first.url);
  assert.notEqual(second.pid,first.pid);
  assert.notEqual(second.boot,first.boot);
  s = await state(second.url);
  assert.equal(s.app,'Relay');
  assert.equal((await post(second.url,'bad','/api/hold',{hold:true})).status,403);
  host.child.stdin.end('stop\n');
  assert.equal((await host.done()).code,0,host.error());
  await until(()=>!alive(second.pid),'backend stopped');
  await assert.rejects(fetch(second.url+'/api/state'));
});

test('desktop profile blocks excluded routes and controls while keeping Studio and phone alerts', {skip:process.platform!=='win32',timeout:60000}, async t => {
  const f=await fixture(t);
  const host=launch(t,f), ready=await host.ready(), s=await state(ready.url);
  assert.equal(s.appProfile,'desktop');
  for(const route of ['/phone','/api/dots-preview','/api/dots-scope','/studio-widget.html','/studio-widget.js','/studio-widget.css','/studio-widget-restart.js']){
    const response=await fetch(ready.url+route);
    assert.equal(response.status,404,route);
  }
  const denied=await post(ready.url,s.token,'/api/connections',{project:s.project.id,action:'check',id:'phonebox'});
  assert.equal(denied.status,404);
  // The PhoneBox feed ships but is off until the user turns it on in Settings: no feed, no check, no traffic.
  assert.deepEqual(await (await fetch(ready.url+'/api/phonebox')).json(),{desktop:true,sender:'app',enabled:false,blocked:false,check:null,feed:null});
  const connections=await (await fetch(ready.url+'/api/connections?project='+s.project.id)).json();
  assert.deepEqual(connections.builtIn.map(c=>c.id),['folder','git','claude','codex','alerts']);
  const html=await (await fetch(ready.url+'/')).text();
  assert.match(html,/<html lang="en" data-profile="desktop">/);
  for(const id of ['dotsPreview','dotsLiveScope'])assert.match(html,new RegExp('<[^>]+id="'+id+'"[^>]+data-browser-only'));
  assert.match(html,/<section class="dotspilot" data-browser-only>/);
  assert.match(html,/id="alertTopic"/);
  const css=await (await fetch(ready.url+'/style.css')).text();
  assert.match(css,/html\[data-profile="desktop"\] \[data-browser-only\]\{display:none!important\}/);
  assert.equal((await fetch(ready.url+'/studio.js')).status,200);
  assert.equal((await fetch(ready.url+'/studio3d.js')).status,200);
  // Only a disposable local receiver: no notification goes to a real service/phone.
  const received=[];
  const receiver=http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    received.push({url:req.url,body,click:req.headers.click});res.end('{}');
  });
  await new Promise(r=>receiver.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>receiver.close(r)));
  const alert=await post(ready.url,s.token,'/api/alert-test',{alerts:{topic:'desktop-test',server:'http://127.0.0.1:'+receiver.address().port}});
  assert.equal(alert.status,200);
  assert.deepEqual(received,[{url:'/desktop-test',body:'Phone alerts from Relay are working.',click:undefined}]);
  assert.equal((await state(ready.url)).settings.alerts?.topic||'','','Send test must not save settings');
  host.child.stdin.end('stop\n');assert.equal((await host.done()).code,0);
});

test('same data folder is locked; another data folder can run independently', {skip:process.platform!=='win32',timeout:60000}, async t => {
  const f = await fixture(t), g = await fixture(t);
  const a=launch(t,f);const ready=await a.ready();
  const duplicate=launch(t,f);assert.equal((await duplicate.done()).code,1);
  assert.match(duplicate.error(),/owns this data folder/);
  const b=launch(t,g);const other=await b.ready();
  assert.notEqual(ready.port,other.port);
  assert.equal((await state(ready.url)).app,'Relay');
  a.child.stdin.end();assert.equal((await a.done()).code,0);
  const reopened=launch(t,f);await reopened.ready();
});

test('occupied explicit port fails without requesting or stopping its occupant', {skip:process.platform!=='win32',timeout:30000}, async t => {
  const f=await fixture(t);let requests=0;
  const listener=http.createServer((req,res)=>{requests++;res.end('unrelated');});
  await new Promise(r=>listener.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>listener.close(r)));
  const host=launch(t,f,{port:listener.address().port});
  assert.equal((await host.done()).code,1);
  assert.match(host.error(),/EADDRINUSE/);
  assert.equal(requests,0);
  assert.equal(listener.listening,true);
});

// Small fixture backend launches an actual descendant immediately when imported. This checks
// the startup barrier and OS containment, rather than mocking the Windows process APIs.
async function workerFixture(f, behavior='normal') {
  const source=path.join(f.root,'fake app');
  await fs.mkdir(path.join(source,'desktop'),{recursive:true});
  await fs.copyFile(path.join(app,'desktop/bootstrap.mjs'),path.join(source,'desktop/bootstrap.mjs'));
  await fs.writeFile(path.join(source,'server.mjs'),`
import {spawn} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';
const worker=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true,detached:true});
fs.writeFileSync(path.join(process.env.RELAY_DATA_DIR,'worker.json'),JSON.stringify({worker:worker.pid,backend:process.pid}));
${behavior==='fail'?"throw Error('fixture startup failure');":''}
${behavior==='stubborn'?"process.on('SIGTERM',()=>{});":''}
${behavior==='pending'?"await new Promise(()=>{});":''}
process.emit('relay:ready',{port:12345,url:'http://127.0.0.1:12345',boot:'fixture'});
setInterval(()=>{},1000);
`);
  return source;
}
for(const abrupt of [false,true]) test(`Windows Job Object removes backend and detached descendant on ${abrupt?'host crash':'close'}`,{skip:process.platform!=='win32',timeout:30000}, async t=>{
  const f=await fixture(t), source=await workerFixture(f);
  const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
  t.after(()=>unrelated.kill());
  const host=launch(t,f,{app:source});await host.ready();
  const pids=JSON.parse(await fs.readFile(path.join(f.data,'worker.json'),'utf8'));
  assert.ok(alive(pids.worker));
  if(abrupt)host.child.kill();else host.child.stdin.end('stop\n');
  await host.done();
  await until(()=>!alive(pids.worker)&&!alive(pids.backend),'owned tree terminated');
  assert.ok(alive(unrelated.pid),'pre-existing unrelated process stays alive');
});

test('shutdown deadline removes a backend that ignores graceful shutdown',{skip:process.platform!=='win32',timeout:30000},async t=>{
  const f=await fixture(t), source=await workerFixture(f,'stubborn');
  const host=launch(t,f,{app:source});await host.ready();
  const pids=JSON.parse(await fs.readFile(path.join(f.data,'worker.json'),'utf8'));
  host.child.stdin.end('stop\n');
  assert.equal((await host.done()).code,0);
  await until(()=>!alive(pids.worker)&&!alive(pids.backend),'stubborn owned tree terminated');
});

test('startup failure cleans descendants and releases the data-folder lock',{skip:process.platform!=='win32',timeout:30000},async t=>{
  const f=await fixture(t), source=await workerFixture(f,'fail');
  const host=launch(t,f,{app:source});
  assert.equal((await host.done()).code,1);
  assert.match(host.error(),/fixture startup failure/);
  const pids=JSON.parse(await fs.readFile(path.join(f.data,'worker.json'),'utf8'));
  await until(()=>!alive(pids.worker)&&!alive(pids.backend),'failed startup tree terminated');
  const retry=launch(t,f);await retry.ready();
});

test('bootstrap does not import the backend before the host releases it',{timeout:30000},async t=>{
  const f=await fixture(t),source=await workerFixture(f);
  await fs.mkdir(f.data,{recursive:true});
  const child=spawn(process.execPath,[path.join(source,'desktop/bootstrap.mjs')],{windowsHide:true,stdio:'pipe',env:{...process.env,RELAY_APP_ROOT:source,RELAY_DATA_DIR:f.data}});
  t.after(()=>child.kill());
  await delay(300);
  await assert.rejects(fs.stat(path.join(f.data,'worker.json')),{code:'ENOENT'});
  const exit=new Promise(r=>child.once('exit',r));child.stdin.end();
  assert.equal(await exit,0);
});

test('closing during startup cancels promptly and removes owned descendants',{skip:process.platform!=='win32',timeout:15000},async t=>{
  const f=await fixture(t),source=await workerFixture(f,'pending');
  const host=launch(t,f,{app:source});
  await until(()=>fs.readFile(path.join(f.data,'worker.json'),'utf8').then(JSON.parse).catch(()=>null),'startup worker');
  const pids=JSON.parse(await fs.readFile(path.join(f.data,'worker.json'),'utf8'));
  const start=Date.now();host.child.stdin.end('stop\n');
  assert.equal((await host.done()).code,0,host.error());
  assert.ok(Date.now()-start<5000,'does not wait for the 20 second readiness timeout');
  await until(()=>!alive(pids.worker)&&!alive(pids.backend),'cancelled startup tree terminated');
  const retry=launch(t,f);await retry.ready();
});
test('folder dialog requests go through the host: chosen folder, Cancel, no dialog, and authentication', {skip:process.platform!=='win32',timeout:60000},async t=>{
  // The development host has no window; RELAY_DESKTOP_TEST_FOLDER stands in for the user's answer.
  const chosen=await fixture(t),host=launch(t,chosen,{env:{RELAY_DESKTOP_TEST_FOLDER:chosen.project}}),ready=await host.ready(),{token}=await state(ready.url);
  assert.equal((await post(ready.url,'bad','/api/desktop/choose-folder')).status,403);
  const picked=await post(ready.url,token,'/api/desktop/choose-folder');
  assert.equal(picked.status,200);
  assert.equal(await fs.realpath((await picked.json()).folder),await fs.realpath(chosen.project));
  // Asking twice in a row works: the first request was cleared.
  assert.equal((await post(ready.url,token,'/api/desktop/choose-folder')).status,200);
  const cancelled=await fixture(t),second=launch(t,cancelled,{env:{RELAY_DESKTOP_TEST_FOLDER:''}}),secondReady=await second.ready();
  const none=await post(secondReady.url,(await state(secondReady.url)).token,'/api/desktop/choose-folder');
  assert.deepEqual([none.status,await none.json()],[200,{folder:null}]);
  const plain=await fixture(t),third=launch(t,plain),thirdReady=await third.ready();
  const failed=await post(thirdReady.url,(await state(thirdReady.url)).token,'/api/desktop/choose-folder');
  assert.equal(failed.status,500);
  assert.match((await failed.json()).error,/cannot show a folder dialog/);
});
