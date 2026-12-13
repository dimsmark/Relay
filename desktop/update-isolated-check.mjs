// Real signed NSIS upgrade and recovery, isolated from the user's Relay installation.
// First run update-isolated-build.mjs. No provider task or production data is used.
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {openStore} from '../src/core/storage.mjs';
const here=import.meta.dirname,out=path.join(here,'evidence/ota'),artifacts=path.join(out,'isolated-artifacts');
const install=path.join(out,'isolated-install'),binary=path.join(install,'relay-ota-check.exe');
const data=path.join(process.env.LOCALAPPDATA,'local.relay.desktop.ota-check'),project=path.join(out,'isolated-project');
const results=[],sockets=[];
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,seconds=90){let last;for(let n=0;n<seconds*5;n++){try{const v=await fn();if(v)return v;}catch(e){last=e;}await wait(200);}throw Error('Timed out: '+label+(last?' ('+last.message+')':''));}
function check(label,value){assert.ok(value,label);results.push(label);console.log('PASS '+label);}
async function run(file,args,env=process.env){const child=spawn(file,args,{env,windowsHide:true,stdio:'ignore'});const [code]=await once(child,'exit');assert.equal(code,0,path.basename(file)+' exit');}
let base,server,debugPort;
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('RELAY_')));
const prefs=async()=>JSON.parse(await fs.readFile(path.join(data,'desktop.json'),'utf8'));
const view=async()=>{base='http://127.0.0.1:'+(await prefs()).port;return (await fetch(base+'/api/app-update',{signal:AbortSignal.timeout(1500)})).json();};
async function post(route,body){const {token}=await(await fetch(base+'/api/desktop/state')).json();const response=await fetch(base+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:JSON.stringify(body)});if(!response.ok)throw Error(await response.text());return response.json();}
async function stop(){if(base){try{await post('desktop/close',{});}catch{}await until(async()=>{try{await fetch(base+'/api/state',{signal:AbortSignal.timeout(500)});return false;}catch{return true;}},'test backend closed',15);await wait(1200);}}
async function connect(match){
  const target=await until(async()=>{
    for(const folder of ['EBWebView','webview/EBWebView']){
      try{
        const port=Number((await fs.readFile(path.join(data,folder,'DevToolsActivePort'),'utf8')).split('\n')[0]);
        const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(500)})).json();
        const found=targets.find(match);if(found)return found;
      }catch{}
    }
    // WebView2 can leave a stale DevToolsActivePort after reopening a profile.
    // Enumerate only this test executable's WebView listeners, never production Relay.
    const ports=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-Command',
      "$ids=@(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object {$_.CommandLine -like '*--embedded-browser-webview=1 --webview-exe-name=relay-ota-check.exe*'} | Select-Object -ExpandProperty ProcessId); ConvertTo-Json -Compress -InputObject @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object {$_.OwningProcess -in $ids -and $_.LocalAddress -eq '127.0.0.1'} | Select-Object -ExpandProperty LocalPort)"],{windowsHide:true,encoding:'utf8'}));
    for(const port of ports){try{const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(500)})).json();const found=targets.find(match);if(found)return found;}catch{}}
  },'native webview');
  const ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open');sockets.push(ws);
  let seq=0;const pending=new Map();
  ws.onmessage=e=>{const d=JSON.parse(e.data),p=pending.get(d.id);if(p){pending.delete(d.id);d.error?p.reject(Error(JSON.stringify(d.error))):p.resolve(d.result);}};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  return {ev,shot:async name=>fs.writeFile(path.join(out,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64')),close:()=>ws.close()};
}
function start(){const child=spawn(binary,[],{windowsHide:true,stdio:'ignore',env});child.unref();return child;}
try{
  assert.equal(await fs.stat(data).then(()=>true,()=>false),false,'Isolated data folder must be fresh; preserve any previous run for inspection first.');
  await fs.mkdir(data,{recursive:true});await fs.mkdir(project,{recursive:true});
  const store=openStore(data,project),session=store.begin(null,'Conversation survives the OTA upgrade','ask',false,project);
  store.saveSettings({...store.settings(),autoUpdate:false});store.close();
  await fs.writeFile(path.join(data,'desktop.json'),JSON.stringify({project}));
  await fs.mkdir(path.join(data,'updates'));
  const previous=path.join(data,'updates/Relay-Desktop_0.2.0_x64-setup.exe');
  await fs.copyFile(path.join(artifacts,'0.2.0.exe'),previous);
  const portProbe=net.createServer();await new Promise(r=>portProbe.listen(0,'127.0.0.1',r));debugPort=portProbe.address().port;await new Promise(r=>portProbe.close(r));
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=0';
  env.RELAY_QUOTAS='0';env.RELAY_UPDATE_AUTO='0';
  const payload=await fs.readFile(path.join(artifacts,'0.2.1.exe')),signature=(await fs.readFile(path.join(artifacts,'0.2.1.exe.sig'),'utf8')).trim();
  server=http.createServer((req,res)=>{if(req.url==='/installer.exe'){res.setHeader('Content-Length',payload.length);return res.end(payload);}res.setHeader('Content-Type','application/json');res.end(JSON.stringify({version:'0.2.1',notes:'Isolated signed upgrade check',pub_date:'2026-12-12T00:00:00Z',platforms:{'windows-x86_64':{signature,url:'http://127.0.0.1:'+server.address().port+'/installer.exe'}}}));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));env.RELAY_UPDATE_FEED='http://127.0.0.1:'+server.address().port+'/latest.json';
  await run(path.join(artifacts,'0.2.0.exe'),['/S','/D='+install],env);
  start();await until(async()=>(await view()).version==='0.2.0','installed 0.2.0');
  check('The isolated 0.2.0 installation starts with its own data',true);
  let page=await connect(t=>t.url?.startsWith(base));
  await until(()=>page.ev('typeof window.relayDraftBackup?.flush === "function"'),'native draft bridge');
  await page.ev('localStorage.setItem("relay.ota.preserved-draft","Draft typed before a real OTA installation")');
  await post('app-update',{action:'check'});
  await until(async()=>(await view()).phase==='ready','signed download');
  check('The installed app verifies and downloads 0.2.1',true);
  await page.ev('document.querySelector("dialog[open]")?.close();document.querySelector(".settingsBtn").click();document.querySelector("#appUpdate").open=true');
  await wait(1000);await page.ev('document.querySelector("#appUpdate").scrollIntoView({block:"start"})');await wait(300);await page.shot('native-ready');
  await post('app-update',{action:'install',when:'idle'});
  await until(async()=>(await view()).version==='0.2.1','OTA relaunch',120);
  check('The real installer replaces 0.2.0 and automatically reopens 0.2.1',true);
  const state=await(await fetch(base+'/api/state')).json();
  check('Saved conversation survives',state.sessions.some(s=>s.id===session));
  const saved=JSON.parse(await fs.readFile(path.join(data,'desktop-ui-state.json'),'utf8'));
  check('The native page saved its last draft before installing',saved['relay.ota.preserved-draft']==='Draft typed before a real OTA installation');
  const last=JSON.parse(await fs.readFile(path.join(data,'update-last.json'),'utf8'));
  check('The reopened app records a successful update and keeps its database backup',last.result==='updated'&&last.from==='0.2.0'&&last.to==='0.2.1'&&(await fs.stat(path.join(data,last.backup))).size>0);
  // Force a failed database open, with the real pre-update backup and previous signed installer.
  await stop();
  await fs.copyFile(path.join(artifacts,'0.2.0.exe'),previous);
  const sha=createHash('sha256').update(await fs.readFile(previous)).digest('hex');
  await fs.writeFile(path.join(data,'update-pending.json'),JSON.stringify({from:'0.2.0',to:'0.2.1',at:Date.now(),backup:last.backup,installer:{file:path.basename(previous),sha256:sha},draftsSaved:true}));
  await fs.rename(path.join(data,'relay.sqlite'),path.join(data,'relay.sqlite.successful-upgrade'));
  await fs.writeFile(path.join(data,'relay.sqlite'),'deliberately invalid test database');
  start();page=await connect(t=>t.url?.includes('tauri.localhost')||t.url?.startsWith('tauri://'));
  await until(()=>page.ev('document.querySelector("#recovery") && !document.querySelector("#recovery").hidden'),'native recovery panel');
  check('A failed database start displays both native recovery actions',await page.ev('!document.querySelector("#restore").hidden && !document.querySelector("#previous").hidden'));
  await page.shot('native-recovery');
  await page.ev('document.querySelector("#restore").click()');
  await until(()=>page.ev('document.querySelector("#recoveryResult").textContent.includes("Restored the database")'),'database restore');
  check('The recovery button restores the pre-update database',JSON.parse(await fs.readFile(path.join(data,'update-pending.json'),'utf8')).restored===true);
  await page.shot('native-restored');
  await page.ev('document.querySelector("#previous").click()');
  await until(async()=>(await view()).version==='0.2.0','previous version reinstalls',120);
  check('The recovery button reinstalls and reopens the previous version',true);
  check('Recovered conversations and drafts survive the reinstall',(await(await fetch(base+'/api/state')).json()).sessions.some(s=>s.id===session)&&JSON.parse(await fs.readFile(path.join(data,'desktop-ui-state.json'),'utf8'))['relay.ota.preserved-draft']===saved['relay.ota.preserved-draft']);
  await fs.writeFile(path.join(out,'isolated.json'),JSON.stringify({results,install,data,session},null,2));
}finally{
  for(const ws of sockets)ws.close();
  await stop().catch(()=>{});
  if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
}
