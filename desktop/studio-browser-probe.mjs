// Optional visual acceptance hook for phonebox-active.test.mjs; uses its disposable real servers.
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
export async function studioBrowserProbe({dir,viewer,desktopProject,browserProject,cleanup}) {
  const out=path.resolve('desktop/evidence/studio');await fs.mkdir(out,{recursive:true});
  const profile=path.join(dir,'chrome');
  const child=spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--enable-unsafe-swiftshader','about:blank'],{windowsHide:true,stdio:'ignore'});
  let ws;const errors=[],results=[];
  cleanup(async()=>{ws?.close();if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}});
  async function until(fn,label){for(let i=0;i<200;i++){const v=await fn();if(v)return v;await delay(100);}throw Error('Timed out: '+label);}
  const port=await until(()=>fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8').then(v=>Number(v.split('\n')[0])).catch(()=>null),'Chrome');
  const target=await(await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
  ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open');let seq=0;const pending=new Map();
  ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.id){const p=pending.get(d.id);if(p){pending.delete(d.id);clearTimeout(p.timer);d.error?p.reject(Error(JSON.stringify(d.error))):p.resolve(d.result);}}if(d.method==='Runtime.exceptionThrown')errors.push(d.params.exceptionDetails);};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  const shot=async name=>{await fs.writeFile(path.join(out,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));};
  const ready=async(id,busy)=>until(()=>ev(`document.querySelector('#studioProject')?.value===${JSON.stringify(id)}&&document.querySelector('#connection')?.textContent==='Connected'&&!!document.querySelector('#roster [data-agent="claude"].on')===${busy}`),'project and roster');
  const select=async id=>{await ev(`(()=>{const p=document.querySelector('#studioProject');p.value=${JSON.stringify(id)};p.dispatchEvent(new Event('change',{bubbles:true}));})()`);};
  await send('Runtime.enable');await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:960,height:540,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:viewer+'/'});
  await ready(desktopProject,true);
  await until(()=>ev(`document.querySelector('#scene')?.dataset.render==='3d'&&document.querySelector('.actor[data-agent="claude"]')?.classList.contains('on')`),'3D working actor');
  await delay(4500);await shot('desktop-working');results.push('Desktop project opens with working Claude actor and roster');
  await select(browserProject);await ready(browserProject,false);await shot('browser-idle');results.push('Project picker switches to idle browser project');
  await select(desktopProject);await ready(desktopProject,true);results.push('Project picker switches back to working desktop project');
  return {async idle(){await ready(desktopProject,false);await until(()=>ev(`document.querySelector('#widgetStatus')?.textContent==='No task running'`),'idle status');await delay(2500);await shot('desktop-idle');results.push('Desktop room and roster return to idle after task ends');assert.deepEqual(errors,[]);results.push('No browser exceptions');await fs.writeFile(path.join(out,'browser.json'),JSON.stringify({results,errors},null,2));console.log('Studio visual checks: '+results.length+' passed');}};
}
