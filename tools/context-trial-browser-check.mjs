// Disposable UI/settings acceptance. No live database or provider calls.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {prepareRuntime,startServer,openBrowser,stop,until} from './relay-check-runtime.mjs';
const runtime=await prepareRuntime('relay-trial-ui-');
const results=[];let server,browser;
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
try{
  const data=path.join(runtime.scratch,'data');
  const {openStore}=await import(pathToFileURL(path.join(runtime.root,'src/core/storage.mjs')));
  const db=openStore(data,runtime.root),project=db.defaultProject.id;
  const task=db.enqueue({text:'Context controls demo',requestKey:'demo',projectId:project,mode:'collaborate',access:'full',settings:db.settings()});
  db.claimNext();db.finishTask(task.task,'done');
  for(const agent of ['codex','claude'])db.saveAgentThread(task.session,agent,{thread:crypto.randomUUID(),turns:2});
  db.close();
  server=await startServer(runtime.root,data);browser=await openBrowser(runtime.scratch);
  const {cdp,ev}=browser;
  await cdp('Page.navigate',{url:server.base});
  await until(()=>ev('!!document.querySelector("#teamSetup[open]")'));
  await ev('document.querySelector("#teamSetup").close();document.querySelector(".settingsBtn").click()');
  check('trial starts off',await ev('document.querySelector("#compactContextTrial").checked===false'));
  check('Claude resume starts off',await ev('document.querySelector("#claudeThreadResume").checked===false'));
  for(const enabled of [true,false]){
    await ev('document.querySelector("#compactContextTrial").checked='+enabled+';document.querySelector("#prefs").requestSubmit()');
    await until(()=>ev('!document.querySelector("#settings").open'));
    const state=await(await fetch(server.base+'/api/state')).json();
    check('saved trial setting '+enabled,state.settings.compactContextTrial===enabled);
    check('native reuse remains off '+enabled,state.settings.codexThreadResume!==true);
    await cdp('Page.navigate',{url:server.base});
    await until(()=>ev('!!document.querySelector("#teamSetup[open]")'));
    await ev('document.querySelector("#teamSetup").close();document.querySelector(".settingsBtn").click()');
    check('setting survives reload '+enabled,await ev('document.querySelector("#compactContextTrial").checked')===enabled);
  }
  for(const enabled of [true,false]){
    await ev('document.querySelector("#claudeThreadResume").checked='+enabled+';document.querySelector("#prefs").requestSubmit()');
    await until(()=>ev('!document.querySelector("#settings").open'));
    const state=await(await fetch(server.base+'/api/state')).json();
    check('saved Claude reuse '+enabled,state.settings.claudeThreadResume===enabled);
    check('independent experiments '+enabled,state.settings.compactContextTrial===false&&state.settings.codexThreadResume!==true);
    await cdp('Page.navigate',{url:server.base});
    await until(()=>ev('!!document.querySelector("#teamSetup[open]")'));
    await ev('document.querySelector("#teamSetup").close();document.querySelector(".settingsBtn").click()');
    check('Claude reuse survives reload '+enabled,await ev('document.querySelector("#claudeThreadResume").checked')===enabled);
  }
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  check('settings fit narrow viewport',await ev('document.documentElement.scrollWidth<=window.innerWidth'));
  check('scope is visible',await ev('document.querySelector("#compactContextTrial").parentElement.textContent.includes("Full access")'));
  await ev('document.querySelector("#settings").close()');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});
  await ev('document.querySelector('+JSON.stringify('[data-session="'+task.session+'"]')+').click()');
  await until(()=>ev('!!document.querySelector("#taskdetails [data-context-agent=claude]")'));
  await ev('document.querySelector("#taskcard [data-open-details]").click()');
  check('both saved contexts render',await ev('document.querySelectorAll("#taskdetails .agent-context").length===2'));
  await ev('document.querySelector("#taskdetails [data-context-agent=claude]").click()');
  await until(()=>ev('!document.querySelector("#taskdetails [data-context-agent=claude]")'));
  const session=await(await fetch(server.base+'/api/session?project='+project+'&id='+task.session)).json();
  check('Claude reset retires only Claude',session.agentThreads.claude.active===false&&session.agentThreads.codex.active===true);
  check('Codex reset remains available',await ev('!!document.querySelector("#taskdetails [data-context-agent=codex]")'));
  check('no browser exceptions',browser.errors.length===0);
}finally{
  browser?.close();stop(server?.child);
  console.log(JSON.stringify({checks:results.length,scratch:runtime.scratch}));
}
