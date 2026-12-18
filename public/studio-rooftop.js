import {interpret,drawBubble} from './studio-life.js';
import {createStudioAudio} from './studio-audio.js';

const art=new Image();
art.src=new URL('./rooftop.png',import.meta.url).href;
export const loadRoof=()=>art.decode();

import {advance,destination,floors} from './roof-navigation.js';
import {robot,tabby} from './roof-sprites.js';

// Trace the visible front faces from the same panorama. Depth uses feet, not
// sprite centers. Only objects between the camera and a character cover it.
const masks=[
  ['lampLeft',409,'781,352 824,288 842,291 869,336 831,350 815,320 793,352 817,413 801,413'],
  ['lampRight',409,'1335,333 1368,289 1388,291 1426,351 1400,414 1384,414 1412,350 1386,317 1376,345'],
  ['monitors',412,'754,415 870,388 881,305 1017,328 1017,397 1060,342 1120,337 1162,385 1162,330 1290,301 1290,388 1310,347 1363,356 1358,399 1444,415 1424,520 1112,590 764,523'],
  ['desk',410,'754,415 1108,481 1444,415 1444,430 1427,435 1427,515 1110,590 768,518 768,435 754,432'],
  ['table',663,'389,612 407,600 448,592 450,577 477,577 478,599 520,606 533,616 533,647 514,658 455,666 406,655 389,640'],
  ['rail',715,'325,619 380,644 440,686 464,702 834,629 889,644 886,724 325,724'],
  ['gardenTable',411,'956,439 979,385 1040,395 1045,369 1091,350 1120,386 1182,384 1198,423 1219,442 1180,506 999,510'],
  ['gardenRail',715,'350,520 515,579 892,724 350,724']
];
const node=(parent,type,cls)=>{
  const el=document.createElement(type);el.className=cls;parent.append(el);return el;
};
function place(el,x,y){
  el.style.left=x/21.72+'%';el.style.top=y/7.24+'%';
}
function button(parent,label,fn){
  const b=node(parent,'button','roof-control');
  b.type='button';b.title=label;b.setAttribute('aria-label',label);b.onclick=fn;
  return b;
}

export function createRoof({scene,rooms,hud,people,now=()=>new Date(),onFrame}){
  const world=node(scene,'div','roof-world');
  const effects=node(world,'canvas','roof-effects');
  effects.width=1086;effects.height=362;
  const g=effects.getContext('2d');g.scale(.5,.5);
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const resize=new ResizeObserver(()=>{
    const w=scene.clientWidth,h=scene.clientHeight;
    // Crop a little sky in short panels, then contain the room to keep all desks usable.
    world.style.width=Math.min(w,h*3.4)+'px';
  });
  resize.observe(scene);
  const actors=[...scene.querySelectorAll('.actor')].map(el=>{
    const id=el.dataset.agent,canvas=el.querySelector(':scope>canvas');
    world.append(el);el.style.setProperty('--agent',people[id].color);
    const bubble=node(el,'canvas','roof-bubble');
    bubble.onclick=canvas.onclick=()=>hud.pick(id);
    return {id,el,canvas,bubble,path:[],walking:false};
  });
  const layers=masks.map(([name,depth,points])=>{
    const layer=node(world,'div','roof-layer');
    layer.dataset.object=name;layer.style.zIndex=depth;
    layer.style.clipPath='polygon('+points.split(' ').map(pair=>{
      const [x,y]=pair.split(',');return x/21.72+'% '+y/7.24+'%';
    }).join(',')+')';
    const coords=points.split(' ').map(pair=>pair.split(',').map(Number));
    const left=Math.min(...coords.map(p=>p[0])),right=Math.max(...coords.map(p=>p[0]));
    const top=Math.min(...coords.map(p=>p[1]));
    return (room,movers)=>{
      layer.hidden=room!==name.startsWith('garden')||!movers.some(a=>
        a.y<depth&&a.y>top&&a.x+90>left&&a.x-90<right);
    };
  });
  const controls=node(rooms,'div','roof-options');
  let garden=false;
  const visit=button(controls,'Conservatory unlocks at 20 completed tasks',()=>switchRoom(!garden));
  function switchRoom(open){
    garden=open;
    world.classList.toggle('conservatory',open);
    visit.textContent=open?'Office':visit.disabled?'Garden · 20':'Garden';
    visit.title=visit.disabled?'Conservatory unlocks at 20 completed tasks':open?'Return to office':'Visit conservatory';
    plants.hidden=chairs.hidden=open;

  }
  const audio=createStudioAudio({visible:()=>!document.hidden&&scene.offsetParent!==null,onChange:syncSound});
  const sound=button(controls,'Toggle Studio sound',()=>{audio.set('muted',!audio.settings.muted);syncSound();});
  function syncSound(){sound.textContent=audio.settings.muted?'Sound off':'Sound on';sound.setAttribute('aria-pressed',String(!audio.settings.muted));}
  syncSound();
  let input={},intent=interpret(input),petUntil=0,light=0,plant=true,chair=0;
  const lights=button(controls,'Cycle lighting',()=>{light=(light+1)%3;decorate();});
  const plants=button(controls,'Toggle desk plants',()=>{plant=!plant;decorate();});
  const chairs=button(controls,'Change chair upholstery',()=>{chair=(chair+1)%3;decorate();});
  const furniture=[[827,420,116,87],[1268,420,116,87]].map(([x,y,w,h])=>{
    const seat=node(world,'div','roof-seat');seat.style.zIndex=548;place(seat,x,y);
    seat.style.width=w/21.72+'%';seat.style.height=h/7.24+'%';
    seat.style.backgroundSize=2172/w*100+'% '+724/h*100+'%';
    seat.style.backgroundPosition=x/(2172-w)*100+'% '+y/(724-h)*100+'%';
    return seat;
  });
  function decorate(){
    lights.textContent=['Local time','Dusk','Night'][light];
    plants.textContent=plant?'Plants on':'Plants off';
    chairs.textContent=['Classic chairs','Mint chairs','Rose chairs'][chair];
    furniture.forEach((el,i)=>el.style.filter='hue-rotate('+[[0,0],[-110,145],[65,-35]][chair][i]+'deg)');
    try{localStorage.setItem('relay.roof.'+input.projectId,JSON.stringify({light,plant,chair}));}catch{}
  }
  function spot(label,x,y,w,h,action){
    const b=button(world,label,action);place(b,x,y);
    b.style.width=w/21.72+'%';b.style.height=h/7.24+'%';return b;
  }
  spot('Task stages',895,104,228,130,()=>hud.board.click());
  spot('Codex activity',835,306,200,213,()=>hud.pick('codex'));
  spot('Claude Code activity',1164,306,220,213,()=>hud.pick('claude'));
  spot('Change lighting',1100,210,64,60,()=>lights.click());
  spot('Desk plants',1044,331,108,142,()=>plants.click());
  const trophy=spot('Project history',1172,112,98,80,async()=>{
    if(document.fullscreenElement===scene)await document.exitFullscreen();
    document.querySelector('#questBook').click();
  });
  const petState={id:'cat'};
  let catX=579,catY=584;
  const cat=spot('Pet the cat',catX,catY,108,78,()=>{petUntil=performance.now()+2800;audio.play('purr');});
  petState.canvas=node(cat,'canvas','roof-cat');
  spot('Codex laptop',950,375,105,76,()=>hud.pick('codex')).classList.add('garden-only');
  spot('Claude Code laptop',1126,375,100,76,()=>hud.pick('claude')).classList.add('garden-only');
  spot('Fountain lighting',995,112,195,176,()=>lights.click()).classList.add('garden-only');
  function paint(t){
    g.clearRect(0,0,2172,724);
    const hour=now().getHours();
    const day=light===0?Math.max(0,Math.sin((hour-6)*Math.PI/12)):0;
    g.save();g.beginPath();
    g.moveTo(450,0);g.lineTo(2172,0);g.lineTo(2172,285);g.lineTo(1400,124);
    g.lineTo(1400,90);g.lineTo(885,90);g.lineTo(885,180);g.lineTo(700,180);
    g.lineTo(700,120);g.lineTo(550,165);g.lineTo(550,228);g.lineTo(450,150);g.clip();
    g.fillStyle='rgba(139,226,255,'+day*.33+')';g.fillRect(0,0,2172,300);
    g.fillStyle='#abf6ff80';
    for(let i=0;i<150;i++)g.fillRect((i*379)%2172,(i*71+t*(.23+i%4*.05))%320,2,10+i%20);
    const x=2180-(t*.14)%3100;
    if(!garden&&x>1740){
      g.save();g.beginPath();g.rect(1904,0,268,180);g.clip();
      g.translate(x,155-(x-1904)*.33);g.transform(1,-.33,0,1,0,0);
      for(let i=0;i<3;i++){
        g.fillStyle='#584a79';g.fillRect(i*68,-25,65,24);
        g.fillStyle='#f6c6a0';for(let j=0;j<6;j++)g.fillRect(i*68+5+j*10,-20,6,10);
      }
      g.restore();
    }
    g.restore();
    g.fillStyle=light===1?'#ff884928':light===2?'#21125638':'rgba(255,205,135,'+day*.12+')';
    g.fillRect(0,0,2172,724);
    if(garden){
      g.fillStyle='#bbfffbcc';
      for(let i=0;i<18;i++)g.fillRect(1038+i*6,209+(t*.13+i*29)%42,2,5);
      for(const a of actors)if(a.working&&!a.walking)g.fillRect(a.id==='codex'?994:1148,404,25,5);
      return;
    }
    for(const [i,a] of actors.entries()){
      const x=i?1220:950,y=363;
      if(a.working&&!a.walking){
        g.fillStyle=i?'#ff94c6':'#83ffcb';
        for(let j=0;j<7;j++){
          const h=8+Math.round(12*(1+Math.sin(j+t/180)));
          g.fillRect(x-40+j*11,y+20+(j-3)*(i?-2:2)-h,7,h);
        }
      }else{
        g.fillStyle='#130e3466';g.beginPath();
        const dy=i?-11:11;
        g.moveTo(x-56,y-38-dy);g.lineTo(x+56,y-38+dy);g.lineTo(x+56,y+38+dy);g.lineTo(x-56,y+38-dy);g.fill();
      }
      if(plant){
        const px=i?1398:790;
        g.fillStyle='#773d41';g.fillRect(px-16,389,32,28);
        g.fillStyle='#ec9860';g.fillRect(px-19,386,38,9);
        for(let k=-2;k<=2;k++){
          g.fillStyle=k%2?'#699e45':'#b7ce55';g.fillRect(px+k*9-5,354+Math.abs(k)*9,11,32-Math.abs(k)*9);
        }
      }
    }
  }
  let last=0,hudTime=-1000,timer;
  const arrival=performance.now();
  function tick(){
    const t=performance.now(),still=reduced.matches,frame=still?0:t;
    onFrame();
    if(!document.hidden&&scene.offsetParent!==null){
      if(t-hudTime>=1000){hud.tick();intent=interpret(input);hudTime=t;}

      trophy.hidden=!document.querySelector('.quest-mode');
      for(const a of actors){
        const state=intent.agents[a.id];
        const idleTime=(t-arrival+(a.id==='claude'?25000:0))%65000;
        const takingBreak=!still&&state.place==='free'&&idleTime>50000;
        const goal=takingBreak?'break':state.place;
        const target=destination(a.id,goal);
        advance(a,floors[+garden],target,Math.min(t-last,100),[...actors,petState],still);
        a.el.classList.toggle('roof-idle',state.place==='free');
        a.el.dataset.station=a.at;
        a.el.style.zIndex=Math.round(a.y);
        place(a.el,a.x,a.y);
        a.working=state.working&&a.at===target&&!a.walking;
        const pose=a.walking||a.at!==target?'stand':state.attention?'wave':goal==='bed'?'sleep':goal==='seat'||a.working?'sit':'stand';
        if(pose==='sleep'&&!garden)place(a.el,a.x,a.y+26);
        robot(a,frame,pose);
        a.bubble.hidden=!state.bubble;
        if(state.bubble)drawBubble(a.bubble,state.bubble,Math.floor(frame/350)%2);
      }
      const pet=t<petUntil,cycle=still?0:(t-arrival)%30000;
      const goal=cycle>=13000&&cycle<25500?'catEnd':'catHome';
      if(!pet||petState.floor!==floors[+garden])
        advance(petState,floors[+garden],goal,Math.min(t-last,100),actors,still);
      const pose=pet?'pet':petState.walking?'walk':goal==='catHome'?'sleep':'sit';
      for(const sync of layers)sync(garden,[...actors,petState]);
      paint(frame);
      catX=petState.x-54;catY=petState.y-78;
      cat.style.zIndex=Math.round(petState.y);
      cat.dataset.facing=petState.left?'left':'right';
      place(cat,catX,catY);
      tabby(petState,frame,pose);
      if(pet){g.fillStyle='#ff89a1';g.font='bold 42px monospace';g.fillText('♥',catX+45,catY-5);}
      audio.step(actors,{pose});last=t;
    }
    timer=setTimeout(tick,still||document.hidden?500:40);
  }
  tick();
  return {
    update(value){
      input=value||{};intent=interpret(input);
      const locked=!(input.completed>=20);
      if(!visit.textContent||visit.disabled!==locked){
        visit.disabled=locked;switchRoom(false);
      }
      if(controls.dataset.project!==String(input.projectId)){
        controls.dataset.project=String(input.projectId);
        try{
          const pref=JSON.parse(localStorage.getItem('relay.roof.'+input.projectId)||'{}');
          light=[1,2].includes(pref.light)?pref.light:0;plant=pref.plant!==false;chair=[1,2].includes(pref.chair)?pref.chair:0;
        }catch{}
        decorate();
      }
    },
    dispose(){
      clearTimeout(timer);resize.disconnect();audio.dispose();
      for(const a of actors){a.el.classList.remove('roof-idle');delete a.el.dataset.station;a.bubble.remove();a.canvas.onclick=null;scene.append(a.el);}
      world.remove();controls.remove();
    }
  };
}
