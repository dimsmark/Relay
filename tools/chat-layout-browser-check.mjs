// Disposable layout acceptance with real rendering, no provider calls or live app data.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {openStore} from '../src/core/storage.mjs';
import {prepareRuntime,startServer,openBrowser,stop,until} from './relay-check-runtime.mjs';
const runtime=await prepareRuntime('relay-chat-layout-');
const out=path.resolve('desktop/evidence/chat-layout');await fs.mkdir(out,{recursive:true});
const data=path.join(runtime.scratch,'data'),folder=path.join(runtime.scratch,'project');await fs.mkdir(folder);
const store=openStore(data,folder),project=store.defaultProject.id;
const job=store.enqueue({requestKey:'layout',projectId:project,text:'Give the conversation more room while keeping the Studio available.',mode:'codex',access:'read',settings:{}});store.claimNext();
for(let i=0;i<5;i++){
  const m=store.startAgent(job.session,i%2?'claude':'codex','codex',false,null,'Answer',job.task,i);
  store.finish(m,'done','The conversation now has space for the work.\n\n- Chat focus keeps a shallow, resizable Studio above the messages.\n- Agent details expand to show quota windows and reset times.\n- Pinned task details can collapse without losing the pin.\n\n```relay-todos\n{"items":[{"id":"layout","text":"Verify conversation space at 1920 × 1080","status":"in_progress"}]}\n```',null);
}
store.finishTask(job.task,'done');store.close();
const results=[];let server,browser;
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
try{
  server=await startServer(process.env.RELAY_CHECK_APP||runtime.root,data);browser=await openBrowser(runtime.scratch);
  const {cdp,ev}=browser;
  const size=(width,height)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
  const click=selector=>ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const shot=async name=>fs.writeFile(path.join(out,name+'.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
  const navigate=async()=>{await cdp('Page.navigate',{url:server.base+'/?project='+project+'&session='+job.session});await until(()=>ev('!!document.querySelector("#roster .party")&&!!document.querySelector("[data-open-details]")'));await ev('document.querySelectorAll("dialog[open]").forEach(d=>d.close())');};
  const geometry=()=>ev(`(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};return {feed:rect('.feedwrap'),center:rect('#studio .center'),composer:rect('#composer'),stage:rect('#stage'),scene:rect('#scene'),sheet:rect('#sheet'),scroll:document.documentElement.scrollWidth,viewport:innerWidth};})()`);
  await size(1920,1080);
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`
    // Exercise Chat focus here. The board has its own geometry checks in chat-order-browser-check.
    localStorage.setItem('relay.board','off');
    const realFetch=window.fetch;window.fetch=async(...args)=>{const r=await realFetch(...args);if(String(args[0]).includes('/api/state')&&r.ok){const d=await r.json();d.accountQuotas={codex:{updatedAt:Date.now(),limits:[{label:'Weekly',usedPercent:27,resetAt:Date.now()+86400000}]},claude:{updatedAt:Date.now(),limits:[{label:'5-hour',usedPercent:46,resetAt:Date.now()+3600000},{label:'Weekly',usedPercent:63,resetAt:Date.now()+86400000}]}};return new Response(JSON.stringify(d),{headers:r.headers});}return r;};
  `});
  await navigate();await click('#newsClose');await click('#navToggle');await click('#panelToggle');
  await until(()=>ev('document.querySelectorAll(".roof-world .actor").length===2'));
  check('Default rooftop loads with both agents',true);
  await click('.studio-rooms.on-roof > button');
  await until(()=>ev('document.querySelector("#scene").dataset.render==="3d"'));
  let g=await geometry();check('1080p conversation receives at least 60% of workspace height',g.feed.height/g.center.height>=.60);
  check('Conversation uses full center width instead of decorative wings',g.feed.width/g.center.width>.95);
  check('Compact agent row keeps status and quota indicators visible',await ev('!document.querySelector("#stage").classList.contains("agent-details")&&document.querySelector(".quota-summary").checkVisibility()&&!document.querySelector(".agent-metrics").checkVisibility()'));
  check('Composer remains visible at 1080p',g.composer.bottom<=1080&&g.composer.height>=65);
  await shot('chat-1080p');console.log('GEOMETRY '+JSON.stringify(g));
  await click('#agentDetails');check('Agent details expose reset times',await ev('document.querySelector(".quota-reset").checkVisibility()'));
  await navigate();check('Expanded agent details survive reload',await ev('document.querySelector("#agentDetails").getAttribute("aria-expanded")==="true"'));await click('#agentDetails');
  await ev('document.querySelector("#studioResize").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}))');
  const height=await ev('document.querySelector("#studioResize").getAttribute("aria-valuenow")');
  await navigate();check('Resized Studio height survives reload',await ev('document.querySelector("#studioResize").getAttribute("aria-valuenow")')===height);
  // Real pointer drag, including pointer capture and persisted height.
  await until(()=>ev('document.querySelector("#scene").dataset.render==="3d"'));
  const p=await ev('(()=>{const r=document.querySelector("#studioResize").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...p});
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...p});
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',buttons:1,x:p.x,y:p.y-40});
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:p.x,y:p.y-40});
  await until(async()=>await ev('Number(localStorage.getItem("relay.studio.chatHeight"))')<Number(height),3000);
  check('Pointer divider shrinks Studio and saves height',await ev('Number(localStorage.getItem("relay.studio.chatHeight"))')<Number(height));
  await click('#studioFocus');await until(()=>ev('document.querySelector(".center").classList.contains("studio-connected")'));
  check('Studio focus restores the connected room',true);await shot('studio-focus');
  await navigate();check('Studio focus survives reload',await ev('document.body.classList.contains("studio-focus")'));
  await click('#chatFocus');await until(()=>ev('!document.querySelector(".center").classList.contains("studio-connected")'));
  check('Chat focus returns full conversation width',true);
  await click('[data-open-details]');await click('#sheetPin');
  g=await geometry();check('Pinned details have a separate column without squeezing chat',g.center.width>=1000&&g.center.right<=g.sheet.x+1);
  await click('#sheetCollapse');check('Pinned details collapse to a rail',(await geometry()).sheet.width<=48);
  await navigate();check('Collapsed pin survives reload',await ev('document.querySelector("#studio").classList.contains("details-collapsed")'));
  await click('#sheetCollapse');check('Pinned details reopen with content intact',await ev('document.querySelector(".session-todos").checkVisibility()'));
  await shot('chat-pinned-1080p');
  for(const [width,height] of [[1366,768],[1024,768],[390,844]]){
    await size(width,height);await until(async()=>{const g=await geometry();return g.scroll<=width;});g=await geometry();
    check('No horizontal overflow at '+width,g.scroll<=width);
    check('Composer visible with pin at '+width,g.composer.bottom<=height&&g.composer.height>=55);
    check('Conversation remains usable with pin at '+width,g.feed.height>=140);
    await shot('chat-pinned-'+width);
  }
  await click('#sheetCollapse');g=await geometry();check('Phone pin can collapse to recover height',g.sheet.height<=40);
  await click('[data-open-details]');check('Details button expands a collapsed pin',await ev('!document.querySelector("#studio").classList.contains("details-collapsed")'));
  await click('#sheetClose');
  await size(1920,1080);await click('#studioToggle');
  check('Focus controls remain reachable with Studio hidden',await ev('document.querySelector("#chatFocus").checkVisibility()&&document.querySelector("#studioFocus").checkVisibility()'));
  await click('#studioFocus');check('Studio focus reopens hidden Studio',await ev('document.querySelector("#stage").dataset.view==="expanded"'));
  check('No browser exceptions',browser.errors.length===0);
  await fs.writeFile(path.join(out,'browser.json'),JSON.stringify({results,errors:browser.errors},null,2));
}finally{browser?.close();stop(server?.child);console.log(JSON.stringify({checks:results.length,scratch:runtime.scratch}));}
