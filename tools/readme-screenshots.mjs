// Real UI and API with disposable data. Hold the queue before creating tasks: no agents run.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import net from 'node:net';
import {buildEnvironment} from '../desktop/publish.mjs';
import {openStore} from '../src/core/storage.mjs';
const HERE=path.dirname(fileURLToPath(import.meta.url)),ROOT=path.resolve(HERE,'..');
const OUT=path.resolve(process.env.RELAY_BROWSER_OUT||path.join(ROOT,'assets/readme')),PORT=Number(process.env.RELAY_BROWSER_PORT||4766),CDP=Number(process.env.RELAY_BROWSER_CDP||4767),BASE=`http://127.0.0.1:${PORT}`;
const evidence=path.join(ROOT,'desktop/evidence/structure');
const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'relay-sessions-ui-'));
const results=[],errors=[],children=[],requests=[];let ws,diagnose;
await fs.mkdir(OUT,{recursive:true});
await fs.mkdir(evidence,{recursive:true});
for(const name of ['failure-state.json','failure.png'])await fs.rm(path.join(evidence,name),{force:true});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const check=(name,ok,detail)=>{results.push({name,ok:!!ok,...(detail?{detail}:{})});console.log((ok?'PASS ':'FAIL ')+name);if(!ok)throw Error(name);};
async function available(port){
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid test port '+port);
  const probe=net.createServer();
  await new Promise((resolve,reject)=>{probe.once('error',()=>reject(Error('Test port '+port+' is occupied or unavailable; choose unused RELAY_BROWSER_PORT and RELAY_BROWSER_CDP ports.')));probe.listen({host:'127.0.0.1',port,exclusive:true},resolve);});
  await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
}
async function ready(url,child){for(let i=0;i<150;i++){if(child.exitCode!==null||child.signalCode!==null)throw Error('Test process exited before ready: '+url);try{const r=await fetch(url);if(r.ok)return r;}catch{}await wait(100);}throw Error('Not ready '+url);}
const stop=p=>new Promise(r=>{if(p.exitCode!==null||p.signalCode!==null)return r();p.once('exit',r);p.kill();});
try{
  if(PORT===CDP)throw Error('Relay and Chrome test ports must differ.');
  // Check both before launching anything or sending requests to either service.
  await available(PORT);await available(CDP);
  const server=spawn(process.execPath,['server.mjs'],{cwd:ROOT,env:{...buildEnvironment(),RELAY_QUOTAS:'0',RELAY_PORT:String(PORT),RELAY_DATA_DIR:path.join(scratch,'data'),STUDIO_WIDGET_PORT:'',RELAY_PHONEBOX_PUSH:'0'},windowsHide:true,stdio:['ignore','pipe','pipe']});children.push(server);
  server.stderr.on('data',d=>process.stderr.write(d));
  const state=await(await ready(BASE+'/api/state',server)).json(),project=state.project.id;
  const post=async(endpoint,data)=>{const r=await fetch(BASE+'/api/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':state.token},body:JSON.stringify({project,...data})});const v=await r.json();if(!r.ok)throw Error(JSON.stringify(v));return v;};
  await post('hold',{hold:true});
  const chrome=spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new',`--remote-debugging-port=${CDP}`,'--user-data-dir='+path.join(scratch,'chrome'),'--no-first-run','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','about:blank'],{windowsHide:true,stdio:'ignore'});children.push(chrome);
  await ready(`http://127.0.0.1:${CDP}/json/version`,chrome);
  const target=await(await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`,{method:'PUT'})).json();
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  let seq=0;const pending=new Map();
  ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.id){const p=pending.get(d.id);if(p){clearTimeout(p.timer);pending.delete(d.id);d.error?p.reject(Error(JSON.stringify(d.error))):p.resolve(d.result);}}if(d.method==='Runtime.exceptionThrown')errors.push(d.params.exceptionDetails.exception?.description||d.params.exceptionDetails.text);};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('CDP timeout '+method)),15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  diagnose=async()=>{
    const page=await ev(`({url:location.href,visibility:document.visibilityState,session:sessionStorage.getItem('relay.session.'+new URL(location.href).searchParams.get('project')),title:document.querySelector('#crumb')?.textContent,toast:document.querySelector('#toast')?.textContent,lastError:document.querySelector('#alert')?.textContent,online:document.querySelector('#online')?.textContent,prompt:document.querySelector('#prompt')?.value,dialogs:[...document.querySelectorAll('dialog[open]')].map(d=>d.id)})`);
    await fs.writeFile(path.join(evidence,'failure-state.json'),JSON.stringify({page,requests,errors},null,2)+'\n');
    const screenshot=await send('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(path.join(evidence,'failure.png'),Buffer.from(screenshot.data,'base64'));
  };
  await send('Network.enable');
  ws.addEventListener('message',e=>{const d=JSON.parse(e.data);if(d.method==='Network.responseReceived'&&d.params.response.url.includes('/api/')){const r=d.params.response;requests.push({time:Date.now(),url:r.url,status:r.status});if(requests.length>60)requests.shift();}});
  const until=async expression=>{for(let i=0;i<100;i++){if(await ev(expression))return;await wait(100);}throw Error('Timeout '+expression);};
  const click=selector=>ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const fill=(selector,value)=>ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const size=async(width,height)=>{await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await wait(150);};
  const shot=async name=>{await wait(300);const r=await send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(OUT,name+'.png'),Buffer.from(r.data,'base64'));};
  const key=async(key,code)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:key==='Escape'?27:9});await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:key==='Escape'?27:9});};
  await send('Runtime.enable');await send('Page.enable');await size(1280,900);
  const showTab=async()=>{await send('Page.bringToFront');await send('Emulation.setFocusEmulationEnabled',{enabled:true});await until('document.visibilityState==="visible"');};
  await showTab();


  // Synthetic showcase data only. The real agent queue remains held.
  const db=new DatabaseSync(path.join(scratch,'data','relay.sqlite'));
  const demoFolder='C:\\Projects\\demo';
  db.prepare('UPDATE projects SET name=?,folder=? WHERE id=?').run('Demo project',demoFolder,project);
  for (const [id,title,archived] of [['demo-studio','Plan a welcoming project homepage',0],['demo-archive','Explore the first design',1]]) {
    db.prepare('INSERT INTO sessions(id,title,folder,updated,project_id,archived) VALUES(?,?,?,?,?,?)').run(id,title,demoFolder,Date.now(),project,archived);
  }
  const messages=[
    ['user','Help me plan a welcoming homepage for this project. Keep the first version simple and accessible.'],
    ['codex','Start with a clear introduction, a preview of the app, and a short getting-started guide.\n\nI can shape the layout and check readability on small screens.'],
    ['claude','I can build the page and check keyboard navigation.\n\nOnce the first version is ready, we can review each other’s changes and refine it together.']
  ];
  for(const [i,[author,text]] of messages.entries())db.prepare('INSERT INTO messages(session,author,text,state,created) VALUES(?,?,?,?,?)').run('demo-studio',author,text,'done',Date.now()+i);
  db.close();
  await send('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('relay.nav','collapsed');localStorage.setItem('relay.side','closed');localStorage.setItem('relay.studio','expanded');localStorage.setItem('relay.studio.height','300');"});
  await send('Page.addScriptToEvaluateOnNewDocument',{source: `const originalFetch=window.fetch;window.fetch=async(...args)=>{const response=await originalFetch(...args);if(String(args[0]).includes('/api/state')&&response.ok){const data=await response.json();data.accountQuotas={codex:{source:'Codex account',updatedAt:Date.now(),limits:[{label:'Weekly',usedPercent:38,resetAt:Date.now()+86400000}]},claude:{source:'Claude account',updatedAt:Date.now(),limits:[{label:'5-hour',usedPercent:62,resetAt:Date.now()+3600000},{label:'Weekly',usedPercent:45,resetAt:Date.now()+86400000}]}};return new Response(JSON.stringify(data),{status:response.status,headers:response.headers});}return response;};`});
  await size(1800,1100);
  await send('Page.navigate',{url:BASE+'/?project='+project+'&session=demo-studio'});
  await until('document.querySelector("#scene")?.studio?.mode==="3d"&&document.querySelector("#scene").studio.stats().renders>3');
  if(await ev('document.querySelector("#newsClose")?.offsetParent!==null'))await click('#newsClose');
  await fill('#prompt','');
  await wait(1800);
  await shot('studio');
  await size(1280,900);
  await click('#teamSetupOpen');
  await until('document.querySelector("#teamSetup").open&&!document.querySelector("#teamSetupSave").disabled');
  await fill('#teamCodexRoles','Plan the interface and visual design.\nReview accessibility and mobile layouts.');
  await fill('#teamClaudeRoles','Implement the agreed design.\nCheck behavior and cover important edge cases.');
  await fill('#teamBothRoles','Keep the first version focused. Coordinate shared files and review each other’s changes.');
  await ev('document.activeElement.blur()');
  await shot('team-setup');
  await click('#teamSetupSkip');
  // A finished demo task with an ongoing checklist: no provider is called.
  const store=openStore(path.join(scratch,'data'),demoFolder);
  const job=store.enqueue({requestKey:'readme-todos',projectId:project,text:'Build a welcoming homepage',mode:'codex',access:'read',settings:{}});store.claimNext();
  const message=store.startAgent(job.session,'codex','codex',false,null,'read','Answer',job.task,0);
  const todos={items:[{id:'intro',text:'Write a clear introduction',status:'done'},{id:'keyboard',text:'Check keyboard navigation',status:'done'},{id:'mobile',text:'Review the layout on a phone',status:'in_progress'}]};
  store.finish(message,'done','The introduction and keyboard navigation are ready. Next, review the layout on a phone.\n\n'+ '\x60\x60\x60relay-todos\n'+JSON.stringify(todos)+'\n\x60\x60\x60',null);store.finishTask(job.task,'done');store.close();
  await size(1440,1000);
  await send('Page.navigate',{url:BASE+'/?project='+project+'&session='+job.session});
  await until('!!document.querySelector("[data-open-details]")');
  await click('[data-open-details]');await until('!!document.querySelector(".session-todos")');await click('#sheetPin');
  await click('[data-todo-insert][data-todo-id="mobile"]');
  await shot('task-details');
  await click('#sheetClose');
  await click('#studioToggle');await size(1440,900);await wait(300);
  const cards=await ev('(()=>{const r=document.querySelector(".teamstrip").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()');
  check('quota cards are visible',cards?.height>0);
  if(cards&&cards.height>0){const capture=await send('Page.captureScreenshot',{format:'png',clip:cards});await fs.writeFile(path.join(OUT,'account-quotas.png'),Buffer.from(capture.data,'base64'));}
  await size(1280,900);
  await click('[data-page="sessions"]');
  await ev('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Archived").click()');
  await until('document.querySelector("#history [data-session-more=demo-archive]")');
  await click('#history [data-session-more="demo-archive"]');
  await until('!document.querySelector("#sessionActions").hidden');
  await wait(300);const sessionShot=await send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:1280,height:370,scale:1}});await fs.writeFile(path.join(OUT,'sessions.png'),Buffer.from(sessionShot.data,'base64'));
  check('no browser exceptions',errors.length===0,errors);
}catch(e){errors.push(e.stack);console.error(e.stack);try{await diagnose?.();}catch(d){errors.push('Diagnostics: '+d.stack);}process.exitCode=1;}
finally{
  ws?.close();for(const child of children.reverse())await stop(child);
  const resolved=path.resolve(scratch);if(!resolved.startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(resolved).startsWith('relay-sessions-ui-'))throw Error('Unsafe scratch path');
  await fs.rm(resolved,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  await fs.writeFile(path.join(ROOT,'desktop/evidence/structure/capture-results.json'),JSON.stringify({results,errors},null,2)+'\n');
}
