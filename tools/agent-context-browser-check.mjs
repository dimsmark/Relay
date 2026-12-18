// Tests the UI contract with staged responses; never starts a provider or touches live Relay.
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {prepareRuntime,startServer,openBrowser,stop,until} from './relay-check-runtime.mjs';
const out=path.resolve(process.argv[2]||'docs/agent-context-ui');await fs.mkdir(out,{recursive:true});
const runtime=await prepareRuntime(),results=[];let server,browser,actualThreadSeeded=false;
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
try{
  const {openStore}=await import(pathToFileURL(path.join(runtime.root,'src/core/storage.mjs')));
  const data=path.join(runtime.scratch,'data'),db=openStore(data,runtime.root),sessions=[],projectId=db.defaultProject.id;
  for(const text of ['Resume controls demo','Separate conversation']){
    const job=db.enqueue({requestKey:text,projectId:db.defaultProject.id,text,mode:'codex',access:'project',settings:db.settings()});
    db.claimNext();const m=db.startAgent(job.session,'codex','codex',true,null,'project','Answer',job.task,0);
    db.finish(m,'done','The example change is complete.',null);db.finishTask(job.task,'done');sessions.push(job.session);
  }
  if(db.saveAgentThread){db.saveAgentThread(sessions[0],'codex',{thread:'11111111-1111-4111-8111-111111111111',turns:2,last_reset:'config'});actualThreadSeeded=true;}
  db.close();server=await startServer(runtime.root,data);browser=await openBrowser(runtime.scratch);
  const {cdp,ev}=browser;
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.demo={thread:null,enabled:false,busy:false,resets:[],settings:[],fail:false,delay:0,gate:null,held:0};
    const original=window.fetch.bind(window);
    window.actualFetch=original;
    window.fetch=async(input,options)=>{
      const url=new URL(input,location.origin),route=url.pathname,d=window.demo;
      if(route==='/api/agent-context/reset'){
        const body=JSON.parse(options.body);d.resets.push(body);
        if(d.delay)await new Promise(r=>setTimeout(r,d.delay));
        if(d.fail||d.busy)return new Response(JSON.stringify({error:'This conversation is running. Stop it before resetting context.'}),{status:409});
        d.thread={active:false,turns:0,contextTokens:0,updated:Date.now(),lastReset:'reset'};
        return new Response(JSON.stringify({agentThreads:{codex:d.thread}}));
      }
      // A gated state request reports the setting as it was when the request started (an in-flight poll).
      let snapshot=null;
      if(route==='/api/state'&&d.gate){const gate=d.gate;d.gate=null;snapshot=d.enabled;d.held++;await gate;}
      if(route==='/api/settings'&&options?.body){const body=JSON.parse(options.body);d.enabled=body.codexThreadResume===true;d.settings.push(body);}
      const response=await original(input,options);
      if(route==='/api/state'||route==='/api/session'){
        const body=await response.json();
        if(route==='/api/state'){body.settings.codexThreadResume=snapshot===null?d.enabled:snapshot;body.agents.codex=true;}
        else{body.agentThreads={codex:url.searchParams.get('id')===${JSON.stringify(sessions[0])}?d.thread:null};if(d.busy)body.tasks=body.tasks.map(t=>({...t,state:'running'}));}
        return new Response(JSON.stringify(body),{status:response.status,headers:{'Content-Type':'application/json'}});
      }
      return response;
    };`});
  await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url:server.base});
  await until(()=>ev('!!document.querySelector(".recent[data-session]")'));
  await until(()=>ev('!!document.querySelector("#teamSetup[open]")'));
  await ev('document.querySelector("#teamSetup").close()');
  const click=selector=>ev('document.querySelector('+JSON.stringify(selector)+').click()');
  await click('[data-session="'+sessions[0]+'"]');
  await until(()=>ev('!!document.querySelector("#taskcard [data-open-details]")'));
  await click('.settingsBtn');
  check('resume defaults off',await ev('!document.querySelector("#codexThreadResume").checked'));
  await ev('document.querySelector("#codexThreadResume").checked=true;document.querySelector("#prefs").requestSubmit()');
  await until(()=>ev('!document.querySelector("#settings").open'));
  check('Settings posts the agreed setting',await ev('window.demo.settings.at(-1).codexThreadResume===true'));
  await click('.settingsBtn');check('saved toggle reloads',await ev('document.querySelector("#codexThreadResume").checked'));
  await ev('document.querySelector("#codexThreadResume").scrollIntoView({block:"center"})');
  await fs.writeFile(path.join(out,'settings.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
  await click('#close');
  // Save while a polling refresh is in flight: the dialog must close only after a refresh that sees the save.
  await ev('window.demo.gate=new Promise(r=>window.demo.release=r);0');
  await until(()=>ev('window.demo.held===1'));
  await click('.settingsBtn');
  await ev('document.querySelector("#codexThreadResume").checked=false;document.querySelector("#prefs").requestSubmit()');
  await until(()=>ev('window.demo.settings.at(-1).codexThreadResume===false'));
  await new Promise(r=>setTimeout(r,300));
  await ev('window.demo.release()');
  await until(()=>ev('!document.querySelector("#settings").open'));
  await click('.settingsBtn');check('save during an in-flight poll reopens with the saved value',await ev('!document.querySelector("#codexThreadResume").checked'));
  // Turn resume back on (in the real backend too) for the checks below.
  await ev('document.querySelector("#codexThreadResume").checked=true;document.querySelector("#prefs").requestSubmit()');
  await until(()=>ev('!document.querySelector("#settings").open'));
  await click('#taskcard [data-open-details]');
  check('no thread hides reset',await ev('!document.querySelector("[data-reset-context]")'));
  await ev('window.demo.thread={active:true,turns:3,contextTokens:20000,updated:Date.now(),lastReset:"config"}');
  await until(()=>ev('!!document.querySelector("#taskdetails [data-reset-context]")'));
  check('details names conversation and fresh-start reason',await ev('document.querySelector("#taskdetails .agent-context").textContent.includes("Resume controls demo")&&document.querySelector("#taskdetails .agent-context").textContent.includes("settings changed")'));
  await ev('document.querySelector("#taskdetails .agent-context").scrollIntoView({block:"center"})');
  check('details control is visible and unobstructed',await ev('(()=>{const b=document.querySelector("#taskdetails [data-reset-context]"),r=b.getBoundingClientRect();return r.height>0&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b})()'));
  await fs.writeFile(path.join(out,'details.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
  await ev('window.demo.thread.lastReset="compacted"');
  await until(()=>ev('document.querySelector("#taskdetails .agent-context").textContent.includes("Codex compacted its earlier session")'));
  check('Details explains a fresh start after compaction',true);
  await fs.writeFile(path.join(out,'details-compacted.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
  await ev('window.demo.busy=true');await until(()=>ev('document.querySelector("#taskdetails [data-reset-context]")?.disabled'));
  await click('#taskdetails [data-reset-context]');check('running task cannot reset',await ev('window.demo.resets.length===0'));
  await ev('window.demo.busy=false');await until(()=>ev('document.querySelector("#taskdetails [data-reset-context]")?.disabled===false'));
  await ev('window.demo.fail=true');await click('#taskdetails [data-reset-context]');
  await until(()=>ev('document.querySelector("#alert").textContent.includes("Stop it before")'));
  check('409 explains recovery and keeps saved context',await ev('document.querySelector("#taskdetails .agent-context").textContent.includes("3 turns")'));
  await ev('window.demo.fail=false');await click('#taskdetails [data-reset-context]');
  await until(()=>ev('document.querySelector("#taskdetails .agent-context").textContent.includes("you reset")'));
  check('reset posts correct session and agent',await ev('window.demo.resets.at(-1).session==='+JSON.stringify(sessions[0])+'&&window.demo.resets.at(-1).agent==="codex"'));
  check('reset preserves transcript',await ev('document.body.textContent.includes("The example change is complete.")'));
  check('Details hides reset after context is retired',await ev('!document.querySelector("#taskdetails [data-reset-context]")&&document.querySelector("#taskdetails .agent-context").textContent.includes("Next turn starts fresh")'));
  await fs.writeFile(path.join(out,'details-reset.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
  await ev('window.demo.thread={active:true,turns:4,contextTokens:25000,updated:Date.now(),lastReset:"size"};document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await until(()=>ev('document.querySelector("#taskdetails .agent-context").textContent.includes("size limit")'));
  await click('#sheetClose');
  await click('.actor[data-agent=codex] .tag');
  await until(()=>ev('!document.querySelector(".studio-offline").hidden&&!!document.querySelector(".studio-offline [data-reset-context]")'));
  check('Studio Codex panel has reset',true);
  await ev('window.demo.thread.lastReset="compacted"');
  await until(()=>ev('document.querySelector(".studio-offline .agent-context").textContent.includes("Codex compacted its earlier session")'));
  check('Studio explains a fresh start after compaction',true);
  await fs.writeFile(path.join(out,'studio.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
  await ev('window.demo.busy=true');await until(()=>ev('document.querySelector(".studio-offline [data-reset-context]")?.disabled'));
  check('open Studio panel updates when work starts',true);
  await ev('window.demo.busy=false');await until(()=>ev('document.querySelector(".studio-offline [data-reset-context]")?.disabled===false'));
  await click('.studio-offline [data-reset-context]');await until(()=>ev('document.querySelector(".studio-offline .agent-context").textContent.includes("you reset")'));
  check('Studio reset updates the panel',true);
  check('Studio hides reset after context is retired',await ev('!document.querySelector(".studio-offline [data-reset-context]")&&document.querySelector(".studio-offline .agent-context").textContent.includes("Next turn starts fresh")'));
  await ev('window.demo.thread={active:true,turns:5,contextTokens:26000,updated:Date.now(),lastReset:null}');
  await click('[data-session="'+sessions[1]+'"]');await until(()=>ev('document.querySelector("#taskdetails").textContent.includes("Separate conversation")'));
  check('switching sessions hides old context',await ev('!document.querySelector("#taskdetails [data-reset-context]")&&document.querySelector(".studio-offline").hidden'));
  await click('[data-session="'+sessions[0]+'"]');await until(()=>ev('!!document.querySelector("#taskdetails [data-reset-context]")'));
  await ev('window.demo.delay=1600');await click('#taskdetails [data-reset-context]');await click('[data-session="'+sessions[1]+'"]');
  await until(()=>ev('document.querySelector("#taskdetails").textContent.includes("Separate conversation")'));
  await new Promise(r=>setTimeout(r,1900));
  check('late reset cannot attach context to another session',await ev('!document.querySelector("#taskdetails [data-reset-context]")'));
  await ev('window.demo.thread={active:true,turns:1,contextTokens:1000,updated:Date.now(),lastReset:"reset"}');
  await click('[data-session="'+sessions[0]+'"]');await until(()=>ev('!!document.querySelector("#taskdetails [data-reset-context]")'));
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await click('#sideClose');
  await click('#taskcard [data-open-details]');await ev('document.querySelector("#taskdetails .agent-context").scrollIntoView({block:"center"})');
  check('mobile details fit',await ev('document.querySelector("#sheetBody").scrollWidth<=document.querySelector("#sheetBody").clientWidth+1'));
  await until(()=>ev('document.querySelector("#toast").hidden'));
  await fs.writeFile(path.join(out,'mobile.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
  await click('#sheetClose');
  await ev('document.querySelector("#scene").scrollIntoView({block:"center"})');
  await click('.actor[data-agent=codex] .tag');
  // Chat focus keeps the Studio shallow; its popup is scrollable, so reveal the control first.
  await ev('document.querySelector(".studio-offline [data-reset-context]").scrollIntoView({block:"center"})');
  check('mobile Studio context fits and is unobstructed',await ev('(()=>{const p=document.querySelector(".studio-offline"),r=p.getBoundingClientRect(),b=p.querySelector("[data-reset-context]"),br=b.getBoundingClientRect();return !p.hidden&&r.x>=0&&r.right<=innerWidth+1&&p.scrollWidth<=p.clientWidth+1&&document.elementFromPoint(br.x+br.width/2,br.y+br.height/2)===b})()'));
  await fs.writeFile(path.join(out,'studio-mobile.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
  if(actualThreadSeeded){
    await ev('window.fetch=window.actualFetch');
    await until(()=>ev('document.querySelector("#taskdetails .agent-context")?.textContent.includes("2 turns")'));
    await click('#taskcard [data-open-details]');
    check('real backend supplies saved context',true);
    await click('#taskdetails [data-reset-context]');
    await until(()=>ev('document.querySelector("#taskdetails .agent-context")?.textContent.includes("you reset")'));
    const actual=await(await fetch(server.base+'/api/session?project='+projectId+'&id='+sessions[0])).json();
    check('real reset endpoint retires only the selected thread',actual.agentThreads.codex.active===false&&actual.agentThreads.codex.lastReset==='reset');
    check('real reset removes the control',await ev('!document.querySelector("#taskdetails [data-reset-context]")'));
    const other=await(await fetch(server.base+'/api/session?project='+projectId+'&id='+sessions[1])).json();check('real reset leaves the other conversation without a thread',other.agentThreads.codex===null);
    await click('.settingsBtn');check('real backend persisted the toggle',await ev('document.querySelector("#codexThreadResume").checked'));
    await ev('document.querySelector("#codexThreadResume").checked=false;document.querySelector("#prefs").requestSubmit()');
    await until(()=>ev('!document.querySelector("#settings").open'));
    check('real backend persists disabling resume',(await(await fetch(server.base+'/api/state')).json()).settings.codexThreadResume===false);
  }
  check('no browser exceptions',browser.errors.length===0);
}finally{
  await fs.writeFile(path.join(out,'results.json'),JSON.stringify({results,errors:browser?.errors,hashes:runtime.hashes,scratch:runtime.scratch,scope:'Staged error/race responses plus '+(actualThreadSeeded?'real setting and reset endpoints.':'no backend integration yet.')+' No providers launched.'},null,2));
  browser?.close();stop(server?.child);
}
