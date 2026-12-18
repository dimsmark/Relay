import assert from 'node:assert/strict';
import {prepareRuntime,startServer,openBrowser,stop,until,delay} from './relay-check-runtime.mjs';
import {openStore} from '../src/core/storage.mjs';
const {root,scratch}=await prepareRuntime('relay-chat-check-'),data=scratch+'/data';
const db=openStore(data,root),projectId=db.defaultProject.id;
let sessionId,server,browser;
try{
  for(let i=0;i<40;i++){
    const mode=i%2?'claude':'codex';
    const row=db.enqueue({text:'Prompt '+i,requestKey:'chat-'+i,sessionId,projectId,mode,access:'read',settings:db.settings()});
    sessionId=row.session;
    db.claimNext();
    const mid=db.startAgent(sessionId,mode,mode,false,null,'read','Answer',row.task,0);
    db.finish(mid,'done','Reply '+i,null);
    db.finishTask(row.task,'done');
  }
}finally{db.close();}
try{
  server=await startServer(root,data);
  browser=await openBrowser(scratch);
  const {ev,cdp}=browser;
  const size=async width=>{
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:950,deviceScaleFactor:1,mobile:false});
    await delay(400);
  };
  await size(1550);
  await cdp('Page.navigate',{url:server.base+'/?project='+projectId+'&session='+sessionId});
  await until(()=>ev('!!document.querySelector("#timeline article")'),10000);
  await ev('newsClose.click()');
  await delay(500);
  const check=async label=>{
    const stats=await ev(`Array.from(document.querySelectorAll('#timeline,.agent-list')).filter(x=>x.getClientRects().length).map(list=>{
      const ids=Array.from(list.children,x=>Number(x.dataset.id)),scroll=list.closest('.agent-scroll,.feed');
      return [ids.length,ids.every((v,i)=>!i||v>ids[i-1]),scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop];
    })`);
    console.log(label,stats);
    assert.ok(stats.length);
    for(const [n,ordered,gap] of stats)assert.ok(n>0&&ordered&&Math.abs(gap)<2,label);
  };
  await check('Timeline');
  await ev('document.querySelector(".tbdetails").click();sheetPin.click()');
  const dock=async()=>{
    await delay(400);
    const geometry=await ev(`[feed,composer,sheet].map(e=>{const {left,right,top,bottom}=e.getBoundingClientRect();return {left,right,top,bottom}})`);
    const panel=geometry.pop();
    console.log('Panel',panel);
    assert.ok(panel.bottom>panel.top);
    for(const r of geometry)assert.ok(r.bottom>r.top&&(r.right<=panel.left||r.left>=panel.right||r.bottom<=panel.top||r.top>=panel.bottom));
    await check('Docked');
  };
  await dock();
  await ev('sheetCollapse.click()');await dock();
  await ev('sheetCollapse.click()');await size(1200);await dock();
  await ev('feed.scrollTop=140');await delay(200);
  const pos=await ev('timeline.firstElementChild.getBoundingClientRect().top');
  await ev('document.querySelector("#messages .history-older").click()');
  await until(()=>ev('timeline.children.length===80'),5000);
  await delay(300);
  assert.ok(Math.abs(await ev('timeline.children[30].getBoundingClientRect().top')-pos)<2,'History preserves position');
  await ev('jump.click()');await check('Jump to latest');
  await size(900);await dock();
  await size(1550);
  await ev('sheetPin.click();sheetClose.click();questToggle.click()');
  for(const view of ['bubbles','split']){
    await ev(`document.querySelector('#viewMenu [data-view="${view}"]').click()`);
    await delay(450);await check(view);
    if(view==='split')assert.ok(await ev('document.querySelector(".center").classList.contains("split-chat")'));
  }
  assert.deepEqual(browser.errors,[]);
}finally{browser?.close();stop(server?.child);}
