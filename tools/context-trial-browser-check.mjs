// Disposable UI/settings acceptance. No live database or provider calls.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {prepareRuntime,startServer,openBrowser,stop,until} from './relay-check-runtime.mjs';
const runtime=await prepareRuntime('relay-trial-ui-');
const results=[];let server,browser;
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
try{
  server=await startServer(runtime.root,path.join(runtime.scratch,'data'));browser=await openBrowser(runtime.scratch);
  const {cdp,ev}=browser;
  await cdp('Page.navigate',{url:server.base});
  await until(()=>ev('!!document.querySelector("#teamSetup[open]")'));
  await ev('document.querySelector("#teamSetup").close();document.querySelector(".settingsBtn").click()');
  check('trial starts off',await ev('document.querySelector("#compactContextTrial").checked===false'));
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
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  check('settings fit narrow viewport',await ev('document.documentElement.scrollWidth<=window.innerWidth'));
  check('scope is visible',await ev('document.querySelector("#compactContextTrial").parentElement.textContent.includes("Full access")'));
  check('no browser exceptions',browser.errors.length===0);
}finally{
  browser?.close();stop(server?.child);
  console.log(JSON.stringify({checks:results.length,scratch:runtime.scratch}));
}
