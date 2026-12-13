// Disposable viewer and quota fixtures; no live accounts or Relay database.
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'desktop/evidence/studio-quotas');
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'relay-studio-quota-')),children=[],errors=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<300;i++){const r=await fn();if(r)return r;await delay(100);}throw Error('Timed out');}
function launch(file,args,env=process.env){const p=spawn(file,args,{cwd:root,env,windowsHide:true,stdio:'ignore'});children.push(p);return p;}
let mode='ready',ws;
const backend=http.createServer((req,res)=>{
  if(!req.url.startsWith('/api/state')){res.writeHead(404);res.end();return;}
  if(mode==='offline'){res.writeHead(503);res.end();return;}
  const now=Date.now(),q=(limits)=>({updatedAt:now-(mode==='stale'?900000:10000),error:mode==='stale'?'Unavailable':null,limits});
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({now,project:{id:'alex',name:'Alex'},projects:[{id:'alex',name:'Alex'}],agents:{codex:true,claude:true},settings:{claudeModel:'opus'},providerLimits:{claude:{model:'fable',resetAt:now+3600000}},sessions:[],blockers:mode==='working'?[{project:'alex',task:1,agent:'claude',mode:'claude',phase:'Writing response',started:now-1000}]:[],waiting:[],accountQuotas:mode==='missing'?{}:{
    codex:q([{label:'5-hour',usedPercent:42,resetAt:now+7200000},{label:'Weekly',usedPercent:79,resetAt:now+172800000}]),
    claude:q([{label:mode==='scoped'?'Weekly · Sonnet':'5-hour',usedPercent:mode==='available'?20:100,resetAt:now+(mode==='reset'?-1000:3600000)},{label:'Weekly',usedPercent:92,resetAt:now+86400000},{label:'Weekly · Fable',usedPercent:64,resetAt:now+86400000}])
  }}));
});
try{
  await fs.mkdir(out,{recursive:true});backend.listen(0,'127.0.0.1');await once(backend,'listening');
  const reserve=http.createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=reserve.address().port;await new Promise(r=>reserve.close(r));
  const viewer='http://127.0.0.1:'+port;
  launch(process.execPath,['studio-widget.mjs'],{...process.env,RELAY_PORT:String(backend.address().port),STUDIO_WIDGET_PORT:String(port),RELAY_STUDIO_ADVERTISE:path.join(temp,'absent'),RELAY_STUDIO_LAN:'0',RELAY_PHONEBOX_PUSH:'0'});
  await until(()=>fetch(viewer+'/health').then(r=>r.ok).catch(()=>false));
  const profile=path.join(temp,'chrome');launch(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--enable-unsafe-swiftshader','about:blank']);
  const debug=await until(()=>fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8').then(x=>Number(x.split('\n')[0])).catch(()=>null));
  const target=await(await fetch('http://127.0.0.1:'+debug+'/json/new?about:blank',{method:'PUT'})).json();
  ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open');let seq=0;const pending=new Map();
  ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.id){const p=pending.get(d.id);pending.delete(d.id);d.error?p?.reject(Error(JSON.stringify(d.error))):p?.resolve(d.result);}if(d.method==='Runtime.exceptionThrown')errors.push(d.params.exceptionDetails);};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  const shot=async name=>fs.writeFile(path.join(out,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await send('Runtime.enable');await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:960,height:540,deviceScaleFactor:1,mobile:false});await send('Page.navigate',{url:viewer});
  await until(()=>ev('document.querySelectorAll(".studio-quotas meter").length===5'));await delay(3500);
  const status=()=>ev('document.querySelector("#roster [data-agent=claude] .state")?.textContent');
  const actor=()=>ev('document.querySelector("#scene").studio.stats().actors?.claude.mode');
  await until(async()=>await status()==='Asleep'&&await actor()==='bed');
  await ev('document.querySelector("button[data-room=rest]").click()');
  await until(()=>ev('document.querySelector("#scene").studio.stats().actors.claude.path.length===0'));
  await delay(500);await shot('quota-sleep');
  for(const [width,height] of [[960,540],[770,350],[390,600]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await delay(300);
    assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),'No page overflow');
    assert.ok(await ev('[...document.querySelectorAll(".studio-quotas")].every(e=>e.scrollWidth<=e.clientWidth+1)'),'No quota overflow');
    assert.ok(await ev('document.querySelector("#scene").getBoundingClientRect().height>100'),'Room stays visible');
    await shot('limits-'+width);
  }
  mode='working';await until(async()=>await status()==='Writing response'&&await actor()==='desk');
  mode='ready';await until(async()=>await status()==='Asleep'&&await actor()==='bed');
  mode='available';await until(async()=>(await status()).startsWith('Idle')&&await actor()!=='bed');
  mode='scoped';await until(async()=>(await status()).startsWith('Idle')&&await actor()!=='bed');
  mode='reset';await until(async()=>(await status()).includes('availability unknown'));
  mode='stale';await until(()=>ev('document.querySelector(".studio-quota-note").textContent.includes("Stale")'));assert.match(await status(),/availability unknown/);await shot('stale');
  mode='missing';await until(()=>ev('document.querySelector(".studio-quotas").textContent.includes("Checking")'));
  mode='ready';await until(()=>ev('document.querySelectorAll(".studio-quotas meter").length===5'));
  mode='offline';await until(()=>ev('document.body.classList.contains("disconnected")'));await until(()=>ev('document.querySelector(".studio-quota-note").textContent.includes("Stale")'));
  assert.match(await status(),/availability unknown/);
  assert.deepEqual(errors,[]);console.log('PASS: quota sleep in the 3D room and roster, active work, recovered allowance, other-model limits, passed reset, three viewport layouts, stale/missing/disconnected states, no browser exceptions');
}finally{ws?.close();backend.closeAllConnections();await new Promise(r=>backend.close(r));for(const child of children.reverse())if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}}
