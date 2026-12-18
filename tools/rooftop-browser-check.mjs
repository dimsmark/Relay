import assert from 'node:assert/strict';
import {prepareRuntime,startServer,openBrowser,stop,until,delay} from './relay-check-runtime.mjs';
import {openStore} from '../src/core/storage.mjs';
const {root,scratch}=await prepareRuntime('relay-rooftop-check-'),data=scratch+'/data';
const db=openStore(data,root),projectId=db.defaultProject.id;
let sessionId,server,browser;
try{
  for(let i=0;i<20;i++){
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
  await size(1920);
  await cdp('Page.navigate',{url:server.base+'/?project='+projectId+'&session='+sessionId});
  await until(()=>ev('!!document.querySelector("#timeline article")'),10000);
  await ev('newsClose.click()');
  await until(()=>ev('!!document.querySelector(".roof-world .actor")'));
  await delay(450);
  assert.equal(await ev('scene.dataset.render'),'rooftop');
  const clip=await ev('JSON.parse(JSON.stringify(scene.getBoundingClientRect()))');
  const fs=await import('node:fs/promises');
  await fs.mkdir('docs/studio-concepts',{recursive:true});
  const shot=async name=>fs.writeFile('docs/studio-concepts/'+name+'.png',Buffer.from((await cdp('Page.captureScreenshot',{clip:{...clip,scale:1}})).data,'base64'));
  await shot('roof-live');
  assert.equal(await ev('document.querySelector(".roof-options button").disabled'),false);
  await ev('document.querySelector(".roof-options button").click()');
  await until(()=>ev('!!document.querySelector(".roof-world.conservatory")'));
  await ev('new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(true);img.onerror=reject;img.src="/conservatory.png"})');
  await delay(250);await shot('garden-live');
  await ev('document.querySelector(".roof-options button").click()');
  await ev('document.querySelector(".roof-options [title^=Cycle]").click()');
  await ev('document.querySelector(".roof-world [title^=Task]").click()');
  assert.equal(await ev('document.querySelector(".studio-board-panel").hidden'),false);
  await ev('document.querySelector(".studio-rooms button").click()');
  await until(()=>ev('["flat","3d"].includes(scene.studio.mode)'));
  await ev('document.querySelector(".studio-rooms button").click()');
  await until(()=>ev('!!document.querySelector(".roof-world .actor")'));
  assert.equal(await ev('document.querySelector(".roof-options [title^=Cycle]").textContent'),'Dusk');
  assert.equal(await ev('document.querySelectorAll(".roof-world .actor").length'),2);
  // Exercise live intent changes without launching either provider.
  const transitions=await ev(`(async()=>{
    const {createRoof}=await import('/studio-rooftop.js');
    const {people,drawPerson}=await import('/studio-sprites.js');
    const host=document.createElement('div');document.body.append(host);
    host.className='scene';
    host.dataset.render='rooftop';host.id='motionFixture';
    host.style.cssText='position:absolute;left:0;top:0;width:1200px;height:400px;max-height:none;z-index:99999';
    for(const actor of scene.querySelectorAll('.actor')){
      const clone=actor.cloneNode(true);clone.querySelector('.roof-bubble').remove();host.append(clone);
    }
    for(const status of host.querySelectorAll('.studio-status'))status.remove();
    let picked;
    const rooms=document.createElement('div');
    const roof=createRoof({scene:host,rooms,people,drawPerson,hud:{tick(){},pick(id){picked=id}},onFrame(){}});
    const agent=host.querySelector('[data-agent=codex]');
    const wait=()=>new Promise(resolve=>setTimeout(resolve,550));
    try{
      roof.update({projectId:'fixture',completed:19});await wait();
      const idle=parseFloat(agent.style.left),locked=rooms.querySelector('button').disabled;
      roof.update({active:{mode:'codex',agent:'codex',step:0}});await wait();
      const working=parseFloat(agent.style.left)>idle;
      roof.update({latest:{state:'asking'},lastAgent:'codex',attention:{agent:'codex'}});await wait();
      const bubble=agent.querySelector('.roof-bubble');bubble.click();
      return [locked,working,!bubble.hidden,picked];
    }finally{window.fixture=roof;}
  })()`);
  assert.deepEqual(transitions,[true,true,true,'codex']);
  const motionShot=async name=>fs.writeFile('docs/studio-concepts/'+name+'.png',Buffer.from((await cdp('Page.captureScreenshot',{clip:{x:0,y:0,width:1200,height:400,scale:1}})).data,'base64'));
  const reached=key=>until(()=>ev('!!document.querySelector("#motionFixture [data-station='+key+']")'),14000);
  await ev('fixture.update({active:{mode:"codex",agent:"codex",step:0},agents:{claude:false}})');
  await reached('leftDesk');await motionShot('roof-work');
  await reached('back');await delay(280);await motionShot('roof-crossing');
  await reached('rightBed');await motionShot('roof-rest');
  await ev('fixture.update({active:{mode:"claude",agent:"claude",step:0}})');
  await reached('rightDesk');
  const catSample=()=>ev('(()=>{const b=motionFixture.querySelector(".roof-cat").parentNode;return [parseFloat(b.style.left),b.dataset.facing]})()');
  for(const direction of ['left','right']){
    await until(async()=>{
      const [x]=await catSample();await delay(120);
      const [y,facing]=await catSample();
      return facing===direction&&(direction==='left'?y<x:y>x);
    },32000);
  }
  await ev('fixture.dispose();motionFixture.remove()');
  assert.deepEqual(browser.errors,[]);
}finally{browser?.close();stop(server?.child);}
