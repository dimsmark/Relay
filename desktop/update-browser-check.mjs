// Settings → Updates in the desktop profile. The real bootstrap and backend run with this script standing in
// for the native host on the private pipe, so no feed is contacted and no installer runs.
// States: unreachable feed, update found, downloading, ready (idle and with a running count), and installing
// after the page saved its drafts. Screenshots go to desktop/evidence/update-ui.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'desktop/evidence/update-ui');
const appRoot=process.env.RELAY_CHECK_APP||root,node=process.env.RELAY_CHECK_NODE||process.execPath;
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'relay-update-ui-')),children=[],errors=[],results=[];
let ws;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label='condition'){for(let i=0;i<150;i++){const value=await fn();if(value)return value;await delay(100);}throw Error('Timed out: '+label);}
function launch(file,args,options={}){const p=spawn(file,args,{cwd:root,windowsHide:true,stdio:'pipe',...options});children.push(p);return p;}
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
try{
  await fs.mkdir(out,{recursive:true});
  const folder=path.join(temp,'project'),dataDir=path.join(temp,'data');await fs.mkdir(folder);
  const env={...process.env,RELAY_APP_ROOT:appRoot,RELAY_PORT:'0',RELAY_DATA_DIR:dataDir,RELAY_INITIAL_PROJECT:folder,RELAY_APP_VERSION:'0.2.0',RELAY_UPDATE_AUTO:'',RELAY_QUOTAS:'0',RELAY_PHONEBOX_PUSH:'0'};
  for(const key of ['RELAY_DESKTOP_HOST','RELAY_SUPERVISED','RELAY_RESTARTING','STUDIO_WIDGET_PORT'])delete env[key];
  // The stand-in host: `feed` decides what a check finds; the download finishes when `finish` is called.
  const host={feed:'offline',requests:[],finish:null};
  let log='',base;const backend=launch(node,[path.join(appRoot,'desktop/bootstrap.mjs')],{cwd:appRoot,env});
  backend.stderr.on('data',b=>log+=b);
  createInterface({input:backend.stdout}).on('line',line=>{
    if(line.startsWith('RELAY_DESKTOP_READY '))base=JSON.parse(line.slice(20)).url;
    if(!line.startsWith('RELAY_DESKTOP_UPDATE '))return;
    const request=JSON.parse(line.slice(21));host.requests.push(request.action);
    const reply=value=>backend.stdin.write('RELAY_DESKTOP_UPDATE_RESULT '+JSON.stringify({id:request.id,...value})+'\n');
    if(request.action==='check')reply(host.feed==='offline'?{error:'error sending request for url (https://github.com/…/latest.json)'}
      :{result:{available:true,current:'0.2.0',version:'0.2.1',notes:'## Relay Desktop 0.2.1\n\n- Updates now arrive inside the app.\n- Account limits refresh faster.',date:1797000000,downloaded:false}});
    else if(request.action==='download'){
      backend.stdin.write('RELAY_DESKTOP_UPDATE_PROGRESS '+JSON.stringify({id:request.id,downloaded:120*1048576,total:330*1048576})+'\n');
      host.finish=()=>reply({result:{version:'0.2.1',bytes:330*1048576}});
    }else reply({result:{accepted:true}});
  });
  backend.stdin.write('start\n');
  await until(()=>{if(backend.exitCode!==null)throw Error(log);return base;},'backend');
  const chromeDir=path.join(temp,'chrome');
  launch(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--remote-debugging-port=0','--user-data-dir='+chromeDir,'--no-first-run','about:blank']);
  const port=await until(()=>fs.readFile(path.join(chromeDir,'DevToolsActivePort'),'utf8').then(v=>Number(v.split('\n')[0])).catch(()=>null),'browser');
  const target=await(await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
  ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open');
  let seq=0;const pending=new Map();
  ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.id){const p=pending.get(d.id);if(p){clearTimeout(p.timer);pending.delete(d.id);d.error?p.reject(Error(JSON.stringify(d.error))):p.resolve(d.result);}}if(d.method==='Runtime.exceptionThrown')errors.push(d.params.exceptionDetails);};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},20000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  const shot=async(name,selector='#appUpdate')=>{await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"start"})`);await delay(200);await fs.writeFile(path.join(out,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));};
  const click=async selector=>{await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);const p=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p});};
  const status=()=>ev('document.querySelector("#appUpdateStatus").innerText');
  const shown=()=>ev('[...document.querySelectorAll("#appUpdate button")].filter(b=>!b.hidden).map(b=>b.textContent).join("|")');
  await send('Runtime.enable');await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:base});
  await until(()=>ev('!!document.querySelector("#prompt") && !document.querySelector("#projectPicker").disabled'),'page');
  await ev('document.querySelector("dialog[open]")?.close();document.querySelector(".settingsBtn").click();document.querySelector("#appUpdate").open=true');
  await until(async()=>/Not checked yet/.test(await status()),'first render');
  check('Updates panel shows the installed version',await ev('!document.querySelector("#appUpdate").hidden&&document.querySelector("#appUpdateVersion").textContent')==='Relay Desktop 0.2.0');
  check('Automatic checks are on by default and nothing was asked yet',await ev('document.querySelector("#appUpdateAuto").checked')&&host.requests.length===0);

  await click('#appUpdateCheck');
  await until(async()=>!(await ev('document.querySelector("#appUpdateError").hidden')),'feed error');
  check('An unreachable feed is reported and Check now stays available',/error sending request/.test(await ev('document.querySelector("#appUpdateError").innerText'))&&await shown()==='Check now');
  await shot('feed-unreachable');

  host.feed='update';
  await click('#appUpdateCheck');
  await until(async()=>/Downloading Relay 0\.2\.1… 36% of 330 MB/.test(await status()),'downloading');
  check('A found update downloads in the background with progress',await ev('!document.querySelector("#appUpdateProgress").hidden')&&await ev('document.querySelector("#appUpdateError").hidden'));
  await ev('document.querySelector("#appUpdateNotes").open=true');
  check('Release notes are shown as plain text',/Updates now arrive inside the app/.test(await ev('document.querySelector("#appUpdateNotesText").innerText'))&&await ev('document.querySelector("#appUpdateNotesText").children.length')===0);
  await shot('downloading');

  host.finish();
  await until(async()=>/downloaded and ready to install/.test(await status()),'ready');
  check('Ready offers Restart and update (nothing running, so no "when agents finish")',await shown()==='Restart and update|Check now');
  await shot('ready');
  await ev('document.querySelector("#settings").close()');
  await until(()=>ev('!document.querySelector("#appUpdateBar").hidden'),'notice');
  check('A notice outside Settings says the update is ready',/Relay 0\.2\.1 is ready to install/.test(await ev('document.querySelector("#appUpdateBar").innerText')));
  await shot('notice','#appUpdateBar');
  await click('#appUpdateView');
  await until(()=>ev('document.querySelector("#settings").open&&document.querySelector("#appUpdate").open'),'view opens the panel');
  check('View update opens Settings at the Updates panel',true);

  // A draft typed just before installing must reach the data folder before the host is asked to install.
  await ev('localStorage.setItem("relay.check.draft","typed just before the update")');
  await click('#appUpdateNow');
  await until(()=>host.requests.includes('install'),'install request');
  const saved=JSON.parse(await fs.readFile(path.join(dataDir,'desktop-ui-state.json'),'utf8'));
  const record=JSON.parse(await fs.readFile(path.join(dataDir,'update-pending.json'),'utf8'));
  check('The page saved its drafts before the installation was handed over',saved['relay.check.draft']==='typed just before the update'&&record.draftsSaved===true);
  check('The database was backed up and the pending update recorded',record.from==='0.2.0'&&record.to==='0.2.1'&&(await fs.stat(path.join(dataDir,record.backup))).size>0);
  await until(async()=>/Backing up your conversations and installing Relay 0\.2\.1/.test(await status()),'installing');
  check('Installing hides every action',await shown()==='');
  await shot('installing');
  check('Host was asked in order',host.requests.join(',')==='check,check,download,install');
  check('No browser exceptions',errors.length===0);
  await fs.writeFile(path.join(out,'browser.json'),JSON.stringify({results,errors},null,2));
}catch(error){
  console.error('Browser errors:',JSON.stringify(errors));throw error;
}finally{
  ws?.close();
  for(const child of children.reverse())if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
  await fs.rm(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
