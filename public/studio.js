import {createStudioHUD} from './studio-hud.js';
import {interpret} from './studio-life.js';
import {people,drawPerson} from './studio-sprites.js';
export {people,drawPerson} from './studio-sprites.js';
// The flat fallback: the original painted background with walking portraits.
function drawDesk(){
  const c=document.querySelector('#room');if(!c)return;const g=c.getContext('2d');
  // Set the scale outright (not scale()), so drawing again after a restart does not double it.
  g.setTransform(1,0,0,1,0,0);g.clearRect(0,0,c.width,c.height);g.setTransform(2,0,0,2,0,0);
  const r=(x,y,w,h,color)=>{g.fillStyle=color;g.fillRect(x,y,w,h);};
  r(254,77,29,4,'#382538');r(262,73,10,5,'#44344c');r(248,54,33,21,'#352338');r(249,52,30,2,'#566655');r(250,54,30,19,'#80947c');r(251,55,27,1,'#b4baa0');r(252,57,22,13,'#334145');r(254,58,18,10,'#67aaa0');
  r(255,60,7,1,'#acfbd2');r(256,62,10,1,'#a6e2c3');r(256,65,5,1,'#c1ffda');r(277,68,2,2,'#d8e08e');
  r(252,79,25,2,'#92918a');r(254,79,19,1,'#414655');
}
function startFlat({onFrame}={}){
  drawDesk();
  const beds=document.createElement('div');beds.className='flat-beds';beds.setAttribute('aria-hidden','true');
  for(const id of Object.keys(people)){const bed=document.createElement('div');bed.style.setProperty('--agent',people[id].color);bed.textContent=people[id].name;beds.append(bed);}
  document.querySelector('#scene').append(beds);
  const coords={codex:[32,88],claude:[68,87]};
  const desks={codex:[21,77],claude:[79,77]};
  const actors={};
  for(const el of document.querySelectorAll('.actor')){
    const id=el.dataset.agent;actors[id]={el,canvas:el.querySelector(':scope>canvas'),x:coords[id][0],y:coords[id][1]};
    el.style.setProperty('--agent',people[id].color);
  }
  let job=null,input={},intent=interpret({}),stage='',since=0,prev=0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const scene=document.querySelector('#scene');
  let stopped=false,raf=0,timer=0;
  function tick(t){
    if(stopped)return;
    onFrame?.();
    // Skip drawing while the studio is collapsed or off-screen.
    if(t-prev>=(job?72:250)&&!document.hidden&&scene.offsetParent!==null){
      intent=interpret(input);
      const dt=Math.min(t-prev,120)/1000;prev=t;
      for(const [id,a] of Object.entries(actors)){
        let goal=coords[id],active=job?.agent===id||!!job?.lanes?.some(l=>l.agent===id&&l.state==='running')||!!intent.agents[id].working,age=(t-since)/1000;
        if(active)goal=desks[id];
        if(intent.agents[id].place==='seat')goal=coords[id];
        if(intent.agents[id].bubble==='sleep')goal=desks[id];
        const inBed=intent.agents[id].place==='bed';
        a.el.hidden=scene.dataset.room==='rest'?!inBed:inBed;
        if(inBed)goal=[{codex:30,claude:70}[id],72];
        if(intent.agents[id].attention)goal=[coords[id][0],96];
        const dx=goal[0]-a.x,dy=goal[1]-a.y,d=Math.hypot(dx,dy),dist=reduced.matches?d:Math.min(d,dt*11);
        if(d){a.x+=dx/d*dist;a.y+=dy/d*dist;}
        a.el.style.left=a.x+'%';a.el.style.top=a.y+'%';a.el.style.zIndex=String(Math.round(a.y));
        const pose=d>.28?'stand':intent.agents[id].attention?'wave':intent.agents[id].bubble==='sleep'?'sleep':active||intent.agents[id].place==='seat'?'sit':'stand';
        drawPerson(a.canvas,id,reduced.matches?0:t,d>.28,active&&d<=.28,pose);
      }
    }
    timer=setTimeout(()=>{if(!stopped)raf=requestAnimationFrame(tick);},job?65:250);
  }
  raf=requestAnimationFrame(tick);
  return {
    update(current){input=current||{};intent=interpret(input);job=input.active;const key=job?(job.id??job.session)+':'+job.agent:'';if(key!==stage){stage=key;since=performance.now();}},
    // The flat scene keeps no camera; the owner keeps the 3D room's saved view through flat mode.
    capture:()=>null,
    dispose(){if(stopped)return;stopped=true;clearTimeout(timer);cancelAnimationFrame(raf);beds.remove();},
  };
}

// How long a lost 3D graphics context may take to come back before the flat room takes over.
const RECOVER_MS=10000;
// A gap this long between state updates means the room missed what happened in between (see update()).
const RESUME_GAP_MS=10000;

// The living 3D studio when WebGL is available; otherwise the flat scene. Returns a setter for the
// scene state ({active, latest, agents, lastAgent}) that is safe to call before either has loaded.
// The setter also carries restart(mode) and dispose(). Studio owns one HUD for its whole life; only the
// room behind it (3D or flat) is replaced, so conversation state elsewhere on the page is never touched.
export function startStudio({loadRooftop,onPick,onFeature,now,...actions}={}){
  const scene=document.querySelector('#scene');
  const leaveRoom=fn=>async(...args)=>{if(document.fullscreenElement===scene){try{await document.exitFullscreen();}catch{}}fn?.(...args);};
  const hud=createStudioHUD(scene,{people,onPick:leaveRoom(onPick),onFeature,...Object.fromEntries(Object.entries(actions).map(([key,fn])=>[key,leaveRoom(fn)]))});
  // Recovery notice: "Recovering graphics…" while a lost context may come back, then the reason and a retry.
  const notice=document.createElement('div');notice.className='studio-recover';notice.hidden=true;notice.setAttribute('role','status');
  const noticeText=document.createElement('span');
  const retry=document.createElement('button');retry.type='button';retry.textContent='Try 3D again';retry.onclick=()=>restart('3d');
  notice.append(noticeText,retry);scene.append(notice);
  const say=(text,offerRetry=false)=>{noticeText.textContent=text;retry.hidden=!offerRetry;notice.hidden=!text;};

  let impl=null,mode='',generation=0,pending=null,saved=null,lastSet=0,lostTimer=0,projectId,disposed=false;
  const beats={};// renderer generation -> time of its last frame-loop pass
  const beat=gen=>()=>{beats[gen]=performance.now();};
  // Clears what a room wrote onto the shared name tags and handoff label, so the next room starts clean.
  function clearShared(){
    for(const el of scene.querySelectorAll('.actor')){for(const p of ['left','top','z-index'])el.style.removeProperty(p);el.hidden=false;el.classList.remove('on');}
    for(const p of ['left','top','bottom'])hud.handoff.style.removeProperty(p);hud.handoff.hidden=true;
  }
  function stop(){
    clearTimeout(lostTimer);
    if(impl){saved=impl.capture?.()||saved;impl.dispose();impl=null;}
    clearShared();
  }
  function startFlatRoom(reason=''){
    const gen=++generation;stop();
    mode='flat';scene.dataset.render='flat';hud.setRoomView('workshop',false);
    impl=startFlat({onFrame:beat(gen)});
    if(pending)impl.update(pending,{resumed:true});
    showHelpers(pending);// the row's visibility depends on which renderer is showing; refresh it from the cached state
    say(reason,!!reason);
  }
  function start3d(){
    const gen=++generation;stop();mode='loading';say('');
    import('./studio3d.js').then(m=>{
      if(gen!==generation)return;// replaced while loading
      impl=m.createStudio({scene,people,drawPerson,onPick:agent=>hud.pick(agent),hud,saved,...(now?{now}:{}),
        onFrame:beat(gen),onContext:event=>{if(gen===generation)context(event);}});
      mode='3d';
      if(pending)impl.update(pending,{resumed:true});
      showHelpers(pending);
    }).catch(e=>{
      if(gen!==generation)return;
      console.warn('Studio 3D unavailable, using the flat scene:',e);
      startFlatRoom('3D room could not start · flat view');
    });
  }
  function context(event){
    clearTimeout(lostTimer);
    if(event==='lost'){
      say('Recovering graphics…');
      lostTimer=setTimeout(()=>startFlatRoom('3D graphics did not recover · flat view'),RECOVER_MS);
    }else{say('');if(pending)impl?.update(pending,{resumed:true});}
  }
  // Replaces only the room: mode '3d', 'flat', or automatic (3D when the browser offers WebGL).
  function restart(next){
    if(disposed)return;
    if(next==='flat')return startFlatRoom();
    if(next!=='3d'){const probe=document.createElement('canvas');if(!probe.getContext('webgl2')&&!probe.getContext('webgl'))return startFlatRoom();}
    start3d();
  }
  // The standalone widget keeps its original renderer and asset allowlist.
  const rooms=document.querySelector('.studio-rooms');
  const toggle=document.createElement('button');
  toggle.type='button';
  function startRoof(){
    const gen=++generation;stop();mode='rooftop';say('');
    scene.dataset.render=mode;
    hud.setRoomView('workshop',false);
    rooms.classList.add('on-roof');
    toggle.textContent='Classic rooms';
    loadRooftop().then(async m=>{
      await m.loadRoof();
      if(gen!==generation)return;
      impl=m.createRoof({scene,rooms,hud,people,drawPerson,now,onFrame:beat(gen)});
      if(pending)impl.update(pending);
      showHelpers(pending);
    }).catch(error=>{
      if(gen!==generation)return;
      console.warn('Rooftop unavailable',error);
      classic();
    });
  }
  function classic(){
    rooms?.classList.remove('on-roof');
    toggle.textContent='Rooftop';
    restart();
  }
  if(rooms&&loadRooftop){
    rooms.prepend(toggle);
    toggle.onclick=()=>{
      const roof=mode!=='rooftop';
      try{localStorage.setItem('relay.rooftop',String(roof));}catch{}
      if(roof)startRoof();else classic();
    };
    let roof=true;
    try{roof=localStorage.getItem('relay.rooftop')!=='false';}catch{}
    if(roof)startRoof();else classic();
  }else restart();

  // Helper (child) agents: small working copies of their parent beside its name tag in the flat room. The 3D
  // room seats them at the Helper Hub instead, so there the row stays only for screen readers (and as the
  // tooltip-free count). Counts only (from the running list), never their assignments.
  function showHelpers(state){
    const load={},inRoom=scene.dataset.render==='3d';
    for(const r of state?.running||[])if(r.agent&&Number(r.helpers)>0)load[r.agent]=(load[r.agent]||0)+Number(r.helpers);
    for(const el of scene.querySelectorAll('.actor')){
      const id=el.dataset.agent,n=load[id]||0;let row=el.querySelector('.helpers');
      if(!n||!people[id]){row?.remove();continue;}
      if(!row){row=document.createElement('div');row.className='helpers';row.setAttribute('role','img');el.querySelector('.tag')?.after(row);}
      const hide=inRoom?'position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%)':'';
      if(row.dataset.room!==String(inRoom)){row.dataset.room=String(inRoom);row.style.cssText=hide;}
      if(row.dataset.n===String(n))continue;
      row.dataset.n=String(n);
      const label=n+' helper agent'+(n===1?'':'s')+' working for '+people[id].name;
      row.title=label;row.setAttribute('aria-label',label);
      const minis=Array.from({length:Math.min(n,3)},(_,i)=>{const c=document.createElement('canvas');drawPerson(c,id,i*610,false,true,'stand');c.style.animationDelay=(i*.25)+'s';return c;});
      if(n>3){const more=document.createElement('span');more.textContent='+'+(n-3);minis.push(more);}
      row.replaceChildren(...minis);
    }
  }
  const set=state=>{
    if(disposed)return;
    const nextProject=state?.projectId;
    if(projectId!==undefined&&nextProject!==projectId){
      // No footsteps, children, completion effects, open panels or camera from the previous project.
      const nextMode=mode==='flat'?'flat':'3d';
      stop();saved=null;lastSet=0;pending=state;hud.reset();
      if(mode==='rooftop')startRoof();else restart(nextMode);
    }
    projectId=nextProject;
    scene.dataset.project=nextProject||'';
    pending=state;
    showHelpers(state);
    // Updates normally arrive every couple of seconds; after a longer gap old transitions are not replayed.
    const t=performance.now(),resumed=!!lastSet&&t-lastSet>RESUME_GAP_MS;lastSet=t;
    hud.update({...state,discussing:interpret(state||{}).mood==='discuss'});impl?.update(state,{resumed});
  };
  set.restart=restart;
  set.dispose=()=>{if(disposed)return;disposed=true;generation++;stop();toggle.remove();rooms?.classList.remove('on-roof');hud.dispose();notice.remove();};
  // For checks in the browser: which room is showing and which room loops are still running.
  scene.studio={restart,get mode(){return mode;},stats(){const t=performance.now();return {mode,generation,running:Object.keys(beats).filter(k=>t-beats[k]<1500).map(Number),...impl?.stats?.()};}};
  return set;
}
