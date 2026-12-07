// Native app lifecycle check, with debug-only hidden windows. No UI inputs or providers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
const binary=path.join(here,'app/target/debug/relay-desktop.exe');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label){for(let n=0;n<300;n++){const result=await fn();if(result)return result;await wait(50);}throw Error('Timed out: '+label);}
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
function start(data){
  const child=spawn(binary,[],{windowsHide:true,stdio:'pipe',env:{...process.env,RELAY_DATA_DIR:data,RELAY_DESKTOP_QUIET_CHECK:'1'}});
  let output='',buffer='',exit=null;const statuses=[];
  child.on('error',error=>{output+=error.stack;exit={code:-1};});
  child.on('exit',(code,signal)=>{exit={code,signal};});
  child.stderr.on('data',b=>{output+=b;buffer+=b;for(;;){const end=buffer.indexOf('\n');if(end<0)break;const line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(line.startsWith('RELAY_DESKTOP_STATUS ')){try{statuses.push(JSON.parse(line.slice(21)));}catch{}}}});
  return {child,output:()=>output,exit:()=>exit,statuses,
    phase:async phase=>until(()=>{if(exit)throw Error(output);return statuses.find(s=>s.phase===phase);},phase),
    stop:async()=>{if(!exit)child.kill();await until(()=>exit,'native exit');},
  };
}
test('native app: private runtime, persisted origin, restart, second instance, crash cleanup and startup recovery', {skip:process.platform!=='win32',timeout:90000},async t=>{
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'relay desktop á '));
  const data=path.join(scratch,'data ü'),project=path.join(scratch,'project ü');
  await fs.mkdir(data);await fs.mkdir(project);
  const children=[];
  t.after(async()=>{for(const p of children.reverse())await p.stop();await fs.rm(scratch,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
  const preferences=()=>fs.readFile(path.join(data,'desktop.json'),'utf8').then(JSON.parse);
  await fs.writeFile(path.join(data,'desktop.json'),JSON.stringify({project}));
  let app=start(data);children.push(app);await app.phase('running');
  const prefs=await preferences(),url='http://127.0.0.1:'+prefs.port;
  let state=await(await fetch(url+'/api/state')).json();
  assert.equal(await fs.realpath(state.project.folder),await fs.realpath(project));
  assert.equal((await fetch(url+'/')).status,200);
  assert.equal((await fetch(url+'/phone')).status,404);
  const second=start(path.join(scratch,'ignored data'));children.push(second);
  assert.equal((await until(()=>second.exit(),'second instance exit')).code,0);
  assert.ok(!second.statuses.some(s=>s.phase==='running'));
  const post=route=>fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':state.token},body:'{}'});
  assert.equal((await post('/api/restart')).status,202);
  await until(()=>app.statuses.filter(s=>s.phase==='running').length===2,'native backend restart');
  state=await(await fetch(url+'/api/state')).json();
  assert.equal((await preferences()).port,prefs.port);
  await app.stop();
  await until(async()=>{try{await fetch(url+'/api/state');return false;}catch{return true;}},'crash removes backend');
  app=start(data);children.push(app);await app.phase('running');
  assert.equal((await preferences()).port,prefs.port,'origin survives relaunch');
  await app.stop();
  await until(async()=>{try{await fetch(url+'/api/state');return false;}catch{return true;}},'relaunch cleanup');
  let requests=0;
  const occupied=http.createServer((req,res)=>{requests++;res.end('unrelated');});
  await new Promise(r=>occupied.listen(prefs.port,'127.0.0.1',r));
  t.after(()=>new Promise(r=>occupied.close(r)));
  app=start(data);children.push(app);await app.phase('running');
  assert.notEqual((await preferences()).port,prefs.port);
  assert.equal(requests,0,'fallback never contacts the occupant');
  await app.stop();
  await fs.writeFile(path.join(data,'desktop.json'),JSON.stringify({project:path.join(scratch,'missing')}));
  app=start(data);children.push(app);await app.phase('error');
  assert.ok(alive(app.child.pid),'startup error keeps the retry shell alive');
  await app.stop();
});
