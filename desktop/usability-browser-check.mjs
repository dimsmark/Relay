// Desktop-profile UI and notification-navigation checks with disposable data and no agents.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../storage.mjs';
import {phoneAdapters} from '../phone.mjs';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'desktop/evidence/usability');
const appRoot=process.env.RELAY_CHECK_APP||root,node=process.env.RELAY_CHECK_NODE||process.execPath;
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'relay-usability-')),children=[],errors=[],results=[];
let ws;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<150;i++){const value=await fn();if(value)return value;await delay(100);}throw Error('Timed out');}
function launch(file,args,options={}){const p=spawn(file,args,{cwd:root,windowsHide:true,stdio:'pipe',...options});children.push(p);return p;}
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
try{
  await fs.mkdir(out,{recursive:true});
  const folder=path.join(temp,'project'),dataDir=path.join(temp,'data');await fs.mkdir(folder);
  const source=openStore(path.join(folder,'.relay'),folder);
  source.enqueue({requestKey:'import',projectId:source.defaultProject.id,text:'Import fixture',mode:'codex',access:'read',settings:{}});source.close();
  const store=openStore(dataDir,folder),project=store.defaultProject.id;
  const job=store.enqueue({requestKey:'ui',projectId:project,text:'Verify Relay usability',mode:'codex',access:'read',settings:{}});store.claimNext();
  const message=store.startAgent(job.session,'codex','codex',false,null,'read','Answer',job.task,0);
  const text='A saved answer for selecting and quoting.\n\n```relay-todos\n'+JSON.stringify({items:[{id:'verify',text:'Check notification navigation and selection actions',status:'in_progress'},{id:'repair',text:'Repair imported recovery keys',status:'done'}]})+'\n```';
  store.finish(message,'done',text,null);store.finishTask(job.task,'done');store.close();
  let log='';const backend=launch(node,[path.join(appRoot,'server.mjs')],{cwd:appRoot,env:{...process.env,RELAY_PORT:'0',RELAY_DATA_DIR:dataDir,RELAY_DESKTOP_HOST:'1',RELAY_INITIAL_PROJECT:folder}});
  backend.stdout.on('data',b=>log+=b);backend.stderr.on('data',b=>log+=b);
  const base=await until(()=>{if(backend.exitCode!==null)throw Error(log);return log.match(/Relay studio is running at (http:\/\/127.0.0.1:\d+)/)?.[1];});
  const state=await(await fetch(base+'/api/state')).json();
  const post=(route,data={})=>fetch(base+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':state.token},body:JSON.stringify({project,...data})});
  await post('hold',{hold:true});
  check('Explicit backend model defaults',state.settings.codexModel==='gpt-6-astra'&&state.settings.claudeModel==='sonnet');
  const chromeDir=path.join(temp,'chrome');
  launch(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--remote-debugging-port=0','--user-data-dir='+chromeDir,'--no-first-run','about:blank']);
  const port=await until(()=>fs.readFile(path.join(chromeDir,'DevToolsActivePort'),'utf8').then(v=>Number(v.split('\n')[0])).catch(()=>null));
  const target=await(await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
  ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open');
  let seq=0;const pending=new Map();
  ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.id){const p=pending.get(d.id);if(p){clearTimeout(p.timer);pending.delete(d.id);d.error?p.reject(Error(JSON.stringify(d.error))):p.resolve(d.result);}}if(d.method==='Runtime.exceptionThrown')errors.push(d.params.exceptionDetails);};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},20000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  const shot=async name=>fs.writeFile(path.join(out,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  const navigate=async url=>{await send('Page.navigate',{url});await until(()=>ev('!!document.querySelector("#prompt") && !document.querySelector("#projectPicker").disabled'));};
  const click=async selector=>{const p=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p});};
  const select=async()=>{await ev(`(()=>{const el=document.querySelector('article[data-id="${message}"] .msgtext p');el.scrollIntoView({block:'center'});const range=document.createRange();range.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(range);})()`);await until(()=>ev('!document.querySelector("#selectionTools").hidden'));};
  await send('Runtime.enable');await send('Page.enable');await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await navigate(base+'/?project='+project+'&session='+job.session);
  await until(()=>ev('!document.querySelector("#relayImport").hidden'));
  await click('#relayImportDismiss');await navigate(base+'/?project='+project+'&session='+job.session);
  check('Import dismissal survives reload',await ev('document.querySelector("#relayImport").hidden'));
  await until(()=>ev(`!!document.querySelector('article[data-id="${message}"] .msgtext p')`));
  await select();await shot('selection');await click('#selectionQuote');
  check('Pointer click adds exact quote',await ev('document.querySelector("#quoteList").textContent.includes("A saved answer for selecting and quoting.")'));
  await select();await click('#selectionSideChat');
  await until(()=>ev('!!document.querySelector("dialog[open] [data-quote] blockquote")'));
  check('Selection opens side chat with quote',await ev('document.querySelector("dialog[open] [data-quote]").textContent.includes("A saved answer")'));
  await ev('document.querySelector("dialog[open] [data-close]").click()');
  await select();await click('#selectionDecision');
  await until(async()=> (await(await fetch(base+'/api/state?project='+project)).json()).decisions.some(d=>d.text==='A saved answer for selecting and quoting.'));
  check('Selection saves a decision',true);
  await navigate(base+'/?project='+project+'&session='+job.session);
  await until(()=>ev('!!document.querySelector("[data-open-details]")'));await click('[data-open-details]');
  await until(()=>ev('!!document.querySelector(".session-todos input")'));
  check('Checklist current item visible',await ev('document.querySelector(".todo-current").textContent.includes("Check notification navigation")'));
  await shot('task-details');await click('[data-todo-id="verify"]');
  await until(async()=> (await(await fetch(base+'/api/session?id='+job.session+'&project='+project)).json()).todos?.find(i=>i.id==='verify')?.status==='done');
  check('Checklist completion persists through API',true);
  await navigate(base+'/?project='+project);
  await ev('document.querySelector("#new").click()');
  await until(()=>ev('document.querySelector("#teamSetup").open'));
  check('New-session form has both models',await ev('document.querySelector("#teamCodexModel").value==="gpt-6-astra"&&document.querySelector("#teamClaudeModel").value==="sonnet"'));
  await ev('document.querySelector("#teamSetupClose").click();document.querySelector(".settingsBtn").click();document.querySelector("#phoneboxHelp").open=true');
  check('PhoneBox instructions available in desktop Settings',await ev('document.querySelector("#phoneboxHelp").textContent.includes("does not currently ship")'));
  check('Per-agent usage is visible',await ev('document.querySelectorAll(".agent-usage").length===2'));
  await ev('document.querySelector("#settings").close();document.querySelector("#studioToggle").click()');
  check('Usage remains visible in compact studio',await ev('getComputedStyle(document.querySelector(".agent-usage")).display!=="none"'));
  await navigate(base+'/?project='+project+'&session='+job.session+'#analytics');
  await ev(`window.Notification=class {static permission='granted';constructor(title,options){this.title=title;this.options=options;window.testNotice=this;}close(){}};document.hasFocus=()=>false;localStorage.setItem('relay.notify','1');`);
  const queued=await(await post('run',{id:job.session,text:'Notification fixture',mode:'codex',access:'read'})).json();
  await ev('window.dispatchEvent(new Event("online"))');
  await until(()=>ev('document.querySelector("#taskcard").textContent.includes("Queued")'));
  const fixture=new DatabaseSync(path.join(dataDir,'relay.sqlite'));
  fixture.prepare("UPDATE tasks SET state='done',finished=? WHERE id=?").run(Date.now(),queued.task);fixture.close();
  await ev('window.dispatchEvent(new Event("online"))');await until(()=>ev('!!window.testNotice'));
  check('Desktop notification describes next step',await ev('window.testNotice.options.body.includes("Open to review the result.")'));
  await ev('window.testNotice.onclick()');
  await until(()=>ev(`location.hash==='#studio'&&!!document.querySelector('article[data-id="${message}"]')`));
  check('Desktop notification leaves Usage and opens its session',true);
  const nic=phoneAdapters()[0];
  if(nic){
    const enabled=await post('phone-access',{enabled:true,address:nic.address,port:54319});assert.equal(enabled.status,200);
    const invitation=await(await post('phone-access',{action:'invite'})).json();
    await send('Page.navigate',{url:invitation.invitation});await until(()=>ev('!!document.querySelector("#key")'));
    await click('button');await until(()=>ev('!!document.querySelector("#prompt")'));
    const cookies=await send('Network.getCookies',{urls:[invitation.url]});const cookie=cookies.cookies.find(c=>c.name==='relay_phone');
    check('Pairing cookie supports external navigation',cookie?.sameSite==='Lax');
    // Recreate a pre-upgrade Strict cookie, then navigate across origins into a session link.
    await send('Network.setCookie',{...cookie,sameSite:'Strict',url:invitation.url});
    await send('Page.navigate',{url:base});await until(()=>ev('!!document.querySelector("#prompt")'));
    const link=invitation.url+'/?project='+project+'&session='+job.session;
    await ev(`(()=>{const a=document.createElement('a');a.href=${JSON.stringify(link)};a.textContent='Notification';document.body.append(a);a.click();})()`);
    await until(()=>ev(`!!document.querySelector('article[data-id="${message}"]')`));
    check('Notification link opens exact session with legacy pairing',true);
  }
  check('No browser exceptions',errors.length===0);
  await fs.writeFile(path.join(out,'browser.json'),JSON.stringify({results,errors},null,2));
}catch(error){
  console.error('Browser errors:',JSON.stringify(errors));throw error;
}finally{
  ws?.close();
  for(const child of children.reverse())if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
  await fs.rm(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
