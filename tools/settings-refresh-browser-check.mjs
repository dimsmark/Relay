// Independent regression for settings saves that overlap a polling response.
// Uses a disposable server/browser and never launches an agent or uses live Relay.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {prepareRuntime,startServer,openBrowser,stop,until} from './relay-check-runtime.mjs';

const runtime=await prepareRuntime('relay-settings-refresh-');
const failureProbe=process.argv.includes('--refresh-failure');
const out=path.resolve('docs/agent-context-ui/settings-refresh'+(failureProbe?'-failure':'')+'-review.json');
const results=[];let server,browser;
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
try{
  server=await startServer(runtime.root,path.join(runtime.scratch,'data'));
  browser=await openBrowser(runtime.scratch);
  const {cdp,ev}=browser;
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.pollReview={gates:[],held:null,saves:0};
    const original=window.fetch.bind(window);
    window.fetch=async(input,options)=>{
      const route=new URL(input,location.origin).pathname,d=window.pollReview;
      const response=await original(input,options);
      if(route==='/api/settings'&&options?.body){d.saves++;if(d.failAfterSave){d.failAfterSave=false;d.failState=true;}}
      if(route!=='/api/state')return response;
      // Snapshot before holding the response, so the old poll really is stale.
      const text=await response.text(),gate=d.gates.shift();
      if(d.failState){d.failState=false;return new Response(JSON.stringify({error:'Simulated state refresh failure'}),{status:503});}
      if(gate){d.held=gate;await new Promise(resolve=>{d.release=resolve;});d.held=null;}
      return new Response(text,{status:response.status,headers:{'Content-Type':'application/json'}});
    };`});
  await cdp('Page.navigate',{url:server.base});
  await until(()=>ev('!!document.querySelector("#teamSetup[open]")'));
  await ev('document.querySelector("#teamSetup").close()');
  for(const enabled of [true,false]){
    await ev('document.querySelector(".settingsBtn").click()');
    check('initial toggle before saving '+enabled,await ev('document.querySelector("#codexThreadResume").checked')===!enabled);
    await ev('window.pollReview.gates=["old-poll","post-save"]');
    await until(()=>ev('window.pollReview.held==="old-poll"'));
    const saves=await ev('window.pollReview.saves');
    await ev('document.querySelector("#codexThreadResume").checked='+enabled+';document.querySelector("#prefs").requestSubmit()');
    await until(()=>ev('window.pollReview.saves>'+saves));
    await ev('new Promise(resolve=>setTimeout(resolve,100))');
    check('dialog waits for old poll when saving '+enabled,await ev('document.querySelector("#settings").open'));
    await ev('window.pollReview.release()');
    await until(()=>ev('window.pollReview.held==="post-save"'));
    check('dialog waits for post-save response when saving '+enabled,await ev('document.querySelector("#settings").open'));
    await ev('window.pollReview.release()');
    await until(()=>ev('!document.querySelector("#settings").open'));
    await ev('document.querySelector(".settingsBtn").click()');
    check('immediate reopen shows '+enabled,await ev('document.querySelector("#codexThreadResume").checked')===enabled);
    check('real backend saved '+enabled,(await(await fetch(server.base+'/api/state')).json()).settings.codexThreadResume===enabled);
    await ev('document.querySelector("#close").click()');
  }
  if(failureProbe){
    const failures=[];
    for(const queued of [true,false]){
      // Reload between cases to start with authoritative settings even when the
      // preceding case reproduced the bug. Arm the failure only after save.
      await cdp('Page.navigate',{url:server.base});
      await until(()=>ev('!!document.querySelector("#teamSetup[open]")'));
      await ev('document.querySelector("#teamSetup").close();document.querySelector(".settingsBtn").click()');
      const enabled=!(await ev('document.querySelector("#codexThreadResume").checked'));
      if(queued){
        await ev('window.pollReview.gates=["old-poll"]');
        await until(()=>ev('window.pollReview.held==="old-poll"'));
      }
      await ev('window.pollReview.failAfterSave=true;document.querySelector("#codexThreadResume").checked='+enabled+';document.querySelector("#prefs").requestSubmit()');
      await until(()=>ev('window.pollReview.saves===1'));
      if(queued)await ev('window.pollReview.release()');
      await until(()=>ev('!document.querySelector("#settings").open||!!document.querySelector("#preferror").textContent'));
      const open=await ev('document.querySelector("#settings").open');
      if(!open)await ev('document.querySelector(".settingsBtn").click()');
      const result={queued,enabled,dialogStayedOpen:open,
        displayedToggle:await ev('document.querySelector("#codexThreadResume").checked'),
        error:await ev('document.querySelector("#preferror").textContent'),
        backendToggle:(await(await fetch(server.base+'/api/state')).json()).settings.codexThreadResume};
      results.push(result);
      // Retaining the dialog must preserve the user's choice and explain the
      // failure. Closing is valid only if reopening uses authoritative values.
      const ok=result.backendToggle===enabled&&result.displayedToggle===enabled&&(!open||!!result.error.trim());
      const name=(queued?'queued':'direct')+' failed refresh preserves saved settings and reports failure';
      if(ok)check(name,true);else{failures.push(name);console.log('FAIL '+name);}
    }
    assert.deepEqual(failures,[],'failed refresh must not expose stale settings');
  }
  check('no browser exceptions',browser.errors.length===0);
}finally{
  await fs.mkdir(path.dirname(out),{recursive:true});
  await fs.writeFile(out,JSON.stringify({results,errors:browser?.errors,hashes:runtime.hashes,scratch:runtime.scratch,scope:'Real settings endpoint with held pre-save and post-save state responses, enabling and disabling resume. No providers launched.'},null,2));
  browser?.close();stop(server?.child);
}
