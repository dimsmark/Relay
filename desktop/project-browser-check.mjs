// Headless only: no visible windows, desktop input, provider login or real agent tasks.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {openStore} from '../src/core/storage.mjs';
import {createHash} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'..');
const backendApp=process.env.RELAY_CHECK_APP||root;
const runtimeNode=process.env.RELAY_CHECK_NODE||process.execPath;
const out=process.env.RELAY_CHECK_OUT||path.join(import.meta.dirname,'evidence','project-ui');
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'relay setup browser '));
const children=[],errors=[],results=[];let ws,occupant;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<200;i++){const value=await fn();if(value)return value;await delay(100);}throw Error('Timed out');}
function launch(file,args,options={}){const p=spawn(file,args,{cwd:root,windowsHide:true,stdio:'pipe',...options});children.push(p);return p;}
try{
  await fs.mkdir(out,{recursive:true});await fs.mkdir(path.join(temp,'project'));
  const selected=path.join(temp,'selected project á');await fs.mkdir(selected);
  function seed(folder,label){
    const store=openStore(path.join(folder,'.relay'),folder);
    const task=store.enqueue({requestKey:label,projectId:store.defaultProject.id,text:label,mode:'codex',access:'read',settings:{}});
    store.claimNext();store.finishTask(task.task,'done');store.close();
  }
  seed(path.join(temp,'project'),'Original folder conversation');seed(selected,'Selected folder conversation');
  const external=path.join(temp,'old Relay');await fs.mkdir(external);
  const old=openStore(path.join(external,'.relay'),external);
  const other=old.createProject('Selected project',selected);
  for(const [projectId,text] of [[old.defaultProject.id,'Foreign conversation must stay out'],[other.id,'Conversation from another Relay']]){
    const task=old.enqueue({requestKey:text,projectId,text,mode:'codex',access:'read',settings:{}});
    old.claimNext();old.finishTask(task.task,'done');
  }
  old.close();
  const externalFile=path.join(external,'.relay','relay.sqlite');
  const externalDigest=()=>fs.readFile(externalFile).then(b=>createHash('sha256').update(b).digest('hex'));
  const externalBefore=await externalDigest();
  const sourceFile=path.join(selected,'.relay','relay.sqlite');
  const digest=async()=>createHash('sha256').update(await fs.readFile(sourceFile)).digest('hex');
  const before=await digest();
  const host=launch(path.join(root,'desktop/target/debug/relay-desktop-host.exe'),['--node',runtimeNode,'--app-root',backendApp,'--data-dir',path.join(temp,'data'),'--project-dir',path.join(temp,'project')],{env:{...process.env,RELAY_DESKTOP_TEST_FOLDER:selected}});
  let log='',hostError='';host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>hostError+=b);
  const backend=await until(()=>{if(host.exitCode!==null)throw Error(hostError);for(const line of log.split('\n')){try{const event=JSON.parse(line);if(event.event==='ready')return event.backend;}catch{}}});
  const chromeDir=path.join(temp,'chrome');
  const chrome=launch(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--remote-debugging-port=0','--user-data-dir='+chromeDir,'--no-first-run','about:blank']);
  const port=await until(async()=>{if(chrome.exitCode!==null)throw Error('Chrome exited');return fs.readFile(path.join(chromeDir,'DevToolsActivePort'),'utf8').then(v=>Number(v.split('\n')[0])).catch(()=>null);});
  const target=await(await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  let seq=0;const pending=new Map();
  ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.id){const p=pending.get(d.id);if(p){clearTimeout(p.timer);pending.delete(d.id);d.error?p.reject(Error(JSON.stringify(d.error))):p.resolve(d.result);}}if(d.method==='Runtime.exceptionThrown')errors.push(d.params.exceptionDetails);};
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
  await send('Runtime.enable');await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1200,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:backend.url});
  await until(()=>ev('!!document.querySelector("#teamSetup[open]")'));

  const shot=async name=>fs.writeFile(path.join(out,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  const openProject=()=>ev('document.querySelector("#projectPicker").value="add";document.querySelector("#projectPicker").dispatchEvent(new Event("change"))');
  await ev('document.querySelector("#teamSetup").close()');
  await until(()=>ev('!document.querySelector("#relayImport").hidden'));
  check('existing empty project offers its saved conversations',await ev('document.querySelector("#relayImportAction").textContent==="Import 1 conversation"'));
  await shot('import-offer-desktop');
  await openProject();
  check('desktop Add project exposes Browse',await ev('!document.querySelector("#projectBrowse").hidden'));
  await ev('document.querySelector("#projectName").value="Selected project";document.querySelector("#projectBrowse").click()');
  await until(()=>ev('!document.querySelector("#projectBrowse").disabled'));
  check('Browse uses the real host channel and fills the chosen path',await ev('document.querySelector("#projectFolder").value==='+JSON.stringify(selected)));
  await shot('browse-desktop');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await shot('browse-mobile');
  check('mobile project dialog fits',await ev('document.querySelector("#newProject").scrollWidth<=document.querySelector("#newProject").clientWidth+1'));
  // Cancellation, failure and a slow dialog use page-local responses; no native UI is opened.
  await ev(`window.projectFetch=window.fetch.bind(window);window.pickerMode='cancel';window.pickerCalls=0;
    window.fetch=(input,options)=>{
      if(new URL(input,location.origin).pathname==='/api/desktop/choose-folder'){
        window.pickerCalls++;if(window.pickerMode==='slow')return new Promise(resolve=>window.finishPicker=()=>resolve(new Response(JSON.stringify({folder:'stale folder'}))));
        return Promise.resolve(new Response(JSON.stringify(window.pickerMode==='error'?{error:'Folder picker unavailable'}:{folder:null}),{status:window.pickerMode==='error'?500:200}));
      }return window.projectFetch(input,options);
    };document.querySelector('#projectBrowse').click();`);
  await until(()=>ev('!document.querySelector("#projectBrowse").disabled'));
  check('Cancel preserves the typed folder',await ev('document.querySelector("#projectFolder").value==='+JSON.stringify(selected)));
  await ev('window.pickerMode="error";document.querySelector("#projectBrowse").click()');
  await until(()=>ev('document.querySelector("#projectError").textContent.includes("unavailable")'));
  check('picker error is inline and typing remains enabled',await ev('!document.querySelector("#projectFolder").readOnly&&!document.querySelector("#projectForm .send").disabled'));
  await ev('window.pickerMode="slow";document.querySelector("#projectBrowse").click();document.querySelector("#projectBrowse").click()');
  check('pending picker blocks duplicate requests and submit',await ev('window.pickerCalls===3&&document.querySelector("#projectForm .send").disabled'));
  await ev('document.querySelector("#newProject").close()');await openProject();
  await ev('document.querySelector("#projectFolder").value="manual path";window.finishPicker()');
  await until(()=>ev('!document.querySelector("#projectBrowse").disabled'));
  check('late picker result cannot overwrite a reopened dialog',await ev('document.querySelector("#projectFolder").value==="manual path"'));
  await ev('window.fetch=window.projectFetch;document.querySelector("#projectName").value="Selected project";document.querySelector("#projectFolder").value='+JSON.stringify(selected)+';document.querySelector("#projectForm").requestSubmit()');
  await until(()=>ev('document.querySelector("#crumbProject").textContent==="Selected project"'));
  if(await ev('document.querySelector("#teamSetup").open'))await ev('document.querySelector("#teamSetup").close()');
  await until(()=>ev('!document.querySelector("#relayImport").hidden'));
  check('newly added project offers an import',await ev('document.querySelector("#relayImportAction").textContent==="Import 1 conversation"'));
  check('copy scope and independent histories are explained',await ev('document.querySelector("#relayImport").textContent.includes("will not stay in sync")&&document.querySelector("#relayImport").textContent.includes("Restore points")'));
  await shot('import-offer-mobile');
  check('mobile import offer fits',await ev('document.querySelector("#relayImport").scrollWidth<=document.querySelector("#relayImport").clientWidth+1'));
  await ev(`window.importFetch=window.fetch.bind(window);window.importMode='error';window.importPosts=0;
    window.fetch=(input,options)=>{
      const route=new URL(input,location.origin).pathname;
      if(route.endsWith('/relay-import')&&options?.method==='POST'){
        window.importPosts++;if(window.importMode==='error')return Promise.resolve(new Response(JSON.stringify({error:'Import unavailable; try again'}),{status:503}));
      }
      if(route==='/api/state'&&window.importMode==='reload-error')return Promise.resolve(new Response(JSON.stringify({error:'State reload unavailable'}),{status:503}));
      return window.importFetch(input,options);
    };document.querySelector('#relayImportAction').click();`);
  await until(()=>ev('document.querySelector("#relayImportStatus").textContent.includes("Import unavailable")'));
  check('import failure keeps the offer available',await ev('!document.querySelector("#relayImportAction").disabled&&document.querySelector("#relayImportAction").textContent==="Import 1 conversation"'));
  await ev('window.importMode="reload-error";document.querySelector("#relayImportAction").click()');
  await until(()=>ev('document.querySelector("#relayImportStatus").textContent.includes("session list could not reload")'));
  check('successful copy with failed refresh explains recovery',await ev('document.querySelector("#relayImportAction").textContent==="View sessions"'));
  await ev('window.importMode="ok";document.querySelector("#relayImportAction").click()');
  await until(()=>ev('!document.querySelector("#sessions").hidden&&document.querySelector("#history").textContent.includes("Selected folder conversation")'));
  check('View sessions refreshes without reimporting',await ev('window.importPosts===2'));
  check('import refresh shows the copied conversation',await ev('document.querySelectorAll("#history [data-session]").length===1'));
  check('source database is unchanged',before===await digest());
  const state=await(await fetch(backend.url+'/api/state?project='+new URL(await ev('location.href')).searchParams.get('project'))).json();
  check('imported work does not start running',!state.active&&!state.running?.length);
  await shot('import-result-mobile');
  await send('Emulation.setDeviceMetricsOverride',{width:1200,height:1000,deviceScaleFactor:1,mobile:false});await shot('import-result-desktop');
  await ev('window.fetch=window.importFetch;location.reload()');
  await until(()=>ev('document.querySelector("#crumbProject")?.textContent==="Selected project"'));
  await until(()=>ev('document.querySelectorAll("#history [data-session]").length===1'));
  await delay(300);
  check('reopening does not offer already imported conversations',await ev('document.querySelector("#relayImport").hidden'));
  check('external import stays available without a local import offer',await ev('!document.querySelector("#relayImportOpen").hidden'));
  await ev('document.querySelector("#relayImportOpen").click()');
  await ev('document.querySelector("#relayImportBrowse").click()');
  await until(()=>ev('!document.querySelector("#relayImportBrowse").disabled'));
  check('external import Browse fills source folder',await ev('document.querySelector("#relayImportFolder").value==='+JSON.stringify(selected)));
  const enterSource=async value=>ev('document.querySelector("#relayImportFolder").value='+JSON.stringify(value)+';document.querySelector("#relayImportFolder").dispatchEvent(new Event("input"))');
  await enterSource(external);
  await ev(`window.externalFetch=window.fetch.bind(window);window.externalMode='cancel';window.fetch=(input,options)=>{
    if(new URL(input,location.origin).pathname==='/api/desktop/choose-folder')return Promise.resolve(new Response(JSON.stringify(window.externalMode==='error'?{error:'Picker unavailable'}:{folder:null}),{status:window.externalMode==='error'?500:200}));
    return window.externalFetch(input,options);
  };document.querySelector('#relayImportBrowse').click()`);
  await until(()=>ev('!document.querySelector("#relayImportBrowse").disabled'));
  check('external picker Cancel preserves path',await ev('document.querySelector("#relayImportFolder").value==='+JSON.stringify(external)));
  await ev('window.externalMode="error";document.querySelector("#relayImportBrowse").click()');
  await until(()=>ev('document.querySelector("#relayImportError").textContent.includes("Picker unavailable")'));
  check('external picker error leaves manual entry available',await ev('!document.querySelector("#relayImportFolder").readOnly'));
  await ev('window.fetch=window.externalFetch;document.querySelector("#relayImportForm").requestSubmit()');
  await until(()=>ev('document.querySelector("#relayImportConfirm").textContent==="Import 1 conversation"'));
  check('external preview is project scoped and copies nothing',await ev('document.querySelector("#relayImportPreview").textContent.includes("1 matching conversation")&&document.querySelectorAll("#history [data-session]").length===1'));
  await shot('external-preview-desktop');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await shot('external-preview-mobile');
  check('external import dialog fits mobile',await ev('document.querySelector("#relayImportDialog").scrollWidth<=document.querySelector("#relayImportDialog").clientWidth+1'));
  await enterSource(path.join(temp,'project'));
  check('editing the source invalidates the preview',await ev('document.querySelector("#relayImportConfirm").textContent==="Check conversations"'));
  await ev('document.querySelector("#relayImportForm").requestSubmit()');
  await until(()=>ev('document.querySelector("#relayImportPreview").textContent.includes("no Relay conversations")'));
  check('nonmatching source gives an explanation without importing',await ev('document.querySelectorAll("#history [data-session]").length===1'));
  await enterSource(external);await ev('document.querySelector("#relayImportForm").requestSubmit()');
  await until(()=>ev('!document.querySelector("#relayImportConfirm").disabled&&document.querySelector("#relayImportConfirm").textContent==="Import 1 conversation"'));
  await ev('document.querySelector("#relayImportForm").requestSubmit()');
  await until(()=>ev('!document.querySelector("#relayImportDialog").open&&document.querySelectorAll("#history [data-session]").length===2'));
  check('external import shows only the matching project conversations',await ev('document.querySelector("#history").textContent.includes("Conversation from another Relay")&&!document.querySelector("#history").textContent.includes("Foreign conversation")'));
  check('external database stays unchanged',await externalDigest()===externalBefore);
  await shot('external-result-mobile');
  await ev('document.querySelector("#relayImportOpen").click();document.querySelector("#relayImportForm").requestSubmit()');
  await until(()=>ev('document.querySelector("#relayImportPreview").textContent.includes("already been imported")'));
  check('external reimport reports already copied conversations',await ev('document.querySelectorAll("#history [data-session]").length===2'));
  await ev('document.querySelector("#relayImportClose").click()');
  // The same module does not expose native controls in a browser-profile document.
  check('browser profile keeps desktop controls hidden',await ev(`(async()=>{
    const profile=document.documentElement.dataset.profile;
    try{document.documentElement.dataset.profile='browser';
      const {createDesktopProjects}=await import('/desktop-projects.js');
      createDesktopProjects({api(){throw Error('unexpected request')}});
      return document.querySelector('#projectBrowse').hidden&&document.querySelector('#relayImportOpen').hidden;
    }finally{document.documentElement.dataset.profile=profile;}
  })()`));
  check('no page errors',errors.length===0);
  await fs.writeFile(path.join(out,'results.json'),JSON.stringify({results,errors},null,2));
}finally{
  ws?.close();
  if(occupant)await new Promise(r=>occupant.close(r));
  for(const child of children.reverse()){
    if(child.exitCode!==null)continue;
    const done=new Promise(r=>child.once('exit',r));child.kill();await done;
  }
  await fs.rm(temp,{recursive:true,force:true,maxRetries:15,retryDelay:150});
}
