// Settings → PhoneBox status widget in the desktop profile, against a disposable stand-in for PhoneBox.
// States: PhoneBox absent, answering with the switch off, and sending. Screenshots go to desktop/evidence/phonebox.
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'desktop/evidence/phonebox');
const appRoot=process.env.RELAY_CHECK_APP||root,node=process.env.RELAY_CHECK_NODE||process.execPath;
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'relay-phonebox-ui-')),children=[],errors=[],results=[];
let ws,receiver;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label='condition'){for(let i=0;i<150;i++){const value=await fn();if(value)return value;await delay(100);}throw Error('Timed out: '+label);}
function launch(file,args,options={}){const p=spawn(file,args,{cwd:root,windowsHide:true,stdio:'pipe',...options});children.push(p);return p;}
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
try{
  await fs.mkdir(out,{recursive:true});
  const folder=path.join(temp,'project'),dataDir=path.join(temp,'data');await fs.mkdir(folder);
  // The stand-in refuses connections until `answering` is set, like a PC without PhoneBox running.
  let answering=false;const pushes=[];
  receiver=http.createServer(async(req,res)=>{
    if(!answering){req.socket.destroy();return;}
    let body='';for await(const chunk of req)body+=chunk;
    if(req.method==='POST')pushes.push(JSON.parse(body));
    res.setHeader('Content-Type','application/json');
    res.end(req.url==='/api/info'?JSON.stringify({version:'0.11.0',connected:true,via:'Wi-Fi',sensors:{lhm:'unavailable'}}):'{}');
  });
  await new Promise(r=>receiver.listen(0,'127.0.0.1',r));
  const env={...process.env,RELAY_PORT:'0',RELAY_DATA_DIR:dataDir,RELAY_DESKTOP_HOST:'1',RELAY_INITIAL_PROJECT:folder,RELAY_PHONEBOX_URL:'http://127.0.0.1:'+receiver.address().port,RELAY_PHONEBOX_PUSH:''};
  let log='';const backend=launch(node,[path.join(appRoot,'server.mjs')],{cwd:appRoot,env});
  backend.stdout.on('data',b=>log+=b);backend.stderr.on('data',b=>log+=b);
  const base=await until(()=>{if(backend.exitCode!==null)throw Error(log);return log.match(/Relay studio is running at (http:\/\/127.0.0.1:\d+)/)?.[1];},'backend');
  const chromeDir=path.join(temp,'chrome');
  launch(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--remote-debugging-port=0','--user-data-dir='+chromeDir,'--no-first-run','about:blank']);
  const port=await until(()=>fs.readFile(path.join(chromeDir,'DevToolsActivePort'),'utf8').then(v=>Number(v.split('\n')[0])).catch(()=>null),'browser');
  const target=await(await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
  ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open');
  let seq=0;const pending=new Map();
  ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.id){const p=pending.get(d.id);if(p){clearTimeout(p.timer);pending.delete(d.id);d.error?p.reject(Error(JSON.stringify(d.error))):p.resolve(d.result);}}if(d.method==='Runtime.exceptionThrown')errors.push(d.params.exceptionDetails);};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},20000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  const shot=async name=>{await ev('document.querySelector("#phoneboxHelp").scrollIntoView({block:"start"})');await delay(150);await fs.writeFile(path.join(out,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));};
  const click=async selector=>{await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);const p=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p});};
  const diag=()=>ev('document.querySelector("#phoneboxDiag").innerText');
  await send('Runtime.enable');await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:base});
  await until(()=>ev('!!document.querySelector("#prompt") && !document.querySelector("#projectPicker").disabled'),'page');
  await ev('document.querySelector("dialog[open]")?.close();document.querySelector(".settingsBtn").click();document.querySelector("#phoneboxHelp").open=true');
  await until(async()=>/Not checked yet/.test(await diag()),'first render');
  check('Switch is shown in the desktop app and is off',await ev('!document.querySelector("[data-phonebox-toggle]").hidden&&!document.querySelector("#phoneboxFeed").checked'));
  check('Opening the panel contacts nothing',pushes.length===0&&/Off\. Turn on/.test(await diag()));

  await click('#phoneboxCheck');
  await until(async()=>/did not answer/.test(await diag()),'absent');
  check('PhoneBox absent is reported',true);await shot('absent');

  answering=true;
  await click('#phoneboxCheck');
  await until(async()=>/Answering · version 0\.11\.0/.test(await diag()),'answering');
  check('PhoneBox answering shows version and phone link',/Connected over Wi-Fi/.test(await diag()));
  check('Check alone sends no status',pushes.length===0);await shot('answering');

  await click('#phoneboxFeed');
  await until(()=>pushes.length>0,'first push');
  await until(async()=>/Status from Relay\s+Sent/.test(await diag()),'sending');
  const text=await diag();
  check('Sending shows the last status',/Last status\s+Idle · Nothing running/.test(text));
  check('Sensor source unavailable is explained',/Hardware sensors\s+PhoneBox reports its sensor source unavailable/.test(text));
  check('Pushed status has fixed fields only',pushes[0].value==='Idle'&&pushes[0].relay.online===true&&!JSON.stringify(pushes[0]).includes('project'));
  await shot('sending');

  await click('#phoneboxFeed');
  await until(async()=>/Off\. Turn on/.test(await diag()),'off');
  await delay(300);const count=pushes.length;await delay(3600);
  check('Switching off stops the feed',pushes.length===count);
  check('No browser exceptions',errors.length===0);
  await fs.writeFile(path.join(out,'browser.json'),JSON.stringify({results,errors},null,2));
}catch(error){
  console.error('Browser errors:',JSON.stringify(errors));throw error;
}finally{
  ws?.close();
  for(const child of children.reverse())if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
  if(receiver){receiver.closeAllConnections();await new Promise(r=>receiver.close(r));}
  await fs.rm(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
