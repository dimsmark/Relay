import {accent,canvas,texture} from './studio-room.js';
import {propKit,ambientClock,resetProgress} from './studio-ambient.js';
import {restReason,effectiveLimit} from './studio-limits.js';
import {enlargeUpperRoom,upperZ} from './studio-wings.js';

// A separate, connected quiet room. The workshop keeps its original coordinates.
export function buildRestRoom(T) {
  const root=new T.Group(), beds={}, effects={}, fixtures=[];
  const props=propKit(T,root), clock=ambientClock();
  root.add(new T.AmbientLight('#b3a9d9',1.4),new T.HemisphereLight('#d4d5ff','#4c394c',1));
  const materials=new Map(),geometries=new Map();
  function box(w,h,d,x,y,z,color){
    if(!materials.has(color))materials.set(color,new T.MeshLambertMaterial({color}));
    const shape=[w,h,d].join(':');
    if(!geometries.has(shape))geometries.set(shape,new T.BoxGeometry(w,h,d));
    const mesh=new T.Mesh(geometries.get(shape),materials.get(color));
    mesh.position.set(x,y+h/2,z);mesh.receiveShadow=true;mesh.castShadow=true;root.add(mesh);return mesh;
  }
  box(14,.45,8,24,-.45,0,'#24253d');
  box(14,.05,8,24,0,0,'#45465b');
  for(let x=17;x<31;x+=.8)box(.025,.012,8,x,.05,0,'#33344c');
  box(14,4.6,.2,24,0,-4,'#393855');
  box(14,.12,.3,24,1.1,-3.86,'#807492');
  box(14,.2,.3,24,4.4,-3.86,'#25253e');
  box(.2,4.6,8,31,0,0,'#29283e');
  box(10,.045,3.5,24,.06,1,'#64617c');
  box(9.6,.015,3.1,24,.106,1,'#51516d');
  // A plain board with a small pixel moon; the title is page text over the room (see studio3d.js).
  const sign=canvas(48,14);sign.px(0,0,48,14,'#202239');sign.px(1,1,46,12,'#2a2c47');
  sign.px(4,3,5,8,'#edddae');sign.px(3,4,1,6,'#edddae');sign.px(7,4,3,5,'#2a2c47');
  const plaque=new T.Mesh(new T.PlaneGeometry(6,1.75),new T.MeshBasicMaterial({map:texture(T,sign.c)}));plaque.position.set(24,2.9,-3.87);root.add(plaque);
  // Two beds, spaced evenly across the room.
  for(const [i,id] of ['codex','claude'].entries()){
    const x=21.2+i*5.6,z=.4;
    box(3,.35,1.8,x,.12,z,'#27283d');
    box(3,.25,1.75,x,.47,z,'#dfd9e8');
    box(2.1,.12,1.8,x-.35,.72,z,accent[id]);
    box(.7,.16,1.45,x+1,.72,z,'#fff0dd');
    box(.16,1.2,1.9,x+1.6,.12,z,'#625d78');
    for(const dx of [-1.2,1.2])for(const dz of [-.6,.6])box(.12,.18,.12,x+dx,0,z+dz,'#181c2e');
    box(.7,.6,.7,x+1.25,0,-1.5,'#61556a');
    box(.1,.35,.1,x+1.25,.6,-1.5,'#c9b38b');
    const shade=box(.5,.35,.5,x+1.25,.9,-1.5,'#e5c795');
    const light=new T.PointLight('#e8c69c',2,4,1);light.position.set(x+1.25,1.2,-1.5);root.add(light);
    fixtures.push({id:'bed-'+id,label:(id==='codex'?'Codex':'Claude')+' bedside lamp',light,meshes:[shade]});
    beds[id]=[x-.75,z+.3];
    // Quilted covers and stitched borders, deliberately below the sleeping sprite.
    const colors=id==='codex'?['#b7a1f6','#8d84b2','#e6d4df']:['#f3ab81','#bd8f86','#e9d3b9'];
    for(let row=0;row<3;row++)for(let col=0;col<4;col++){
      const xx=x-1.13+col*.51,zz=z-.59+row*.59;
      box(.47,.018,.55,xx,.843,zz,colors[(row+col)%3]);
      box(.035,.012,.16,xx,.864,zz,'#f0e5d1');
      box(.16,.012,.035,xx,.864,zz,'#f0e5d1');
    }
    // Slippers stay beside the bed, clear of the front walking route at z=2.
    for(const dx of [-.19,.19]){
      box(.22,.1,.43,x+dx,.06,1.4,'#b7a5b5');
      box(.22,.12,.2,x+dx,.16,1.33,colors[1]);
    }
    // Books, a charging dock and a glass of water on a second low bedside table.
    box(.75,.48,.65,x-1.3,0,-1.4,'#63566d');
    for(let j=0;j<2;j++){
      box(.42,.07,.32,x-1.35,.48+j*.085,-1.4,colors[j]);
      box(.37,.035,.325,x-1.35,.497+j*.085,-1.4,'#e8d9c6');
    }
    box(.25,.05,.35,x-1.28,.65,-1.4,'#292d42');
    props.box(.16,.014,.21,x-1.28,.706,-1.4,accent[id],true);
    box(.14,.18,.14,x-1.04,.48,-1.4,'#a1b6c0');
    // Low headboard trim and a folded towel at the foot; no new point lights.
    box(.04,.06,1.75,x+1.51,1.14,z,'#c7b49c');
    box(.33,.06,1.5,x-1.33,.87,z,'#e2d0b9');
    const status=props.panel(1.65,.24,x-.4,1.9,-3.73,33,5,({px})=>{
      px(0,0,33,5,'#27293f');px(1,1,31,3,'#44465e');
    });
    status.mesh.name='reset-progress-'+id;status.mesh.visible=false;
    const sleep=[0,1,2].map(j=>{
      const p=props.panel(.22+j*.06,.22+j*.06,x+.7+j*.22,1.7+j*.35,.1,7,7,({px})=>{
        px(1,1,5,1,'#ead9b4');px(4,2,1,1,'#ead9b4');px(3,3,1,1,'#ead9b4');px(2,4,1,1,'#ead9b4');px(1,5,5,1,'#ead9b4');
      });p.mesh.visible=false;return p.mesh;
    });
    effects[id]={status,sleep,x,light};
  }
  // Moon windows flank the central title. This is a painted night motif, not local weather.
  for(const x of [18.8,29.3]){
    box(1.5,1.7,.14,x,2.3,-3.79,'#c1ad9e');
    props.panel(1.31,1.48,x,3.15,-3.709,26,30,({px})=>{
      px(0,0,26,30,'#252e4b');px(1,22,24,7,'#3a4260');
      px(13,5,7,9,'#e7d8b4');px(12,7,9,5,'#e7d8b4');px(16,4,6,8,'#252e4b');
      for(const [xx,yy] of [[4,5],[8,17],[21,20],[3,24],[21,3]]){px(xx,yy,1,3,'#b4afd4');px(xx-1,yy+1,3,1,'#b4afd4');}
      px(0,26,26,4,'#56617c');px(3,24,5,2,'#56617c');px(20,25,5,2,'#56617c');
    });
    box(1.7,.12,.45,x,2.23,-3.6,'#9c8b88');
  }
  // Paper-star garland across the back wall and a soft, low nightlight.
  for(let i=0;i<9;i++){
    const x=19.8+i*1.06,y=4.02-Math.sin(i/8*Math.PI)*.3;
    box(.025,.22,.025,x,y,-3.65,'#8b8197');
    props.box(.08,.3,.04,x,y-.26,-3.65,'#c7bd9b',true);
    props.box(.25,.08,.04,x,y-.15,-3.65,'#c7bd9b',true);
  }
  box(.55,.45,.23,24,.05,-3.64,'#666079');
  const nightShade=props.box(.33,.19,.025,24,.2,-3.51,'#ead1a2',true);
  const nightLamp=new T.PointLight('#ead1a2',3,5,1);nightLamp.position.set(24,.5,-3.3);root.add(nightLamp);
  fixtures.push({id:'night',label:'Bedroom nightlight',light:nightLamp,meshes:[nightShade]});
  let input={}, wants={}, lastFrame=-1, lastStill=false, force=true;
  function update(state={},intent={}){input=state;wants=intent;force=true;}
  function step(t,dt,still=false){
    if(!root.visible)return false;
    const phase=clock.step(dt,still),frame=Math.floor(phase*4);
    if(still!==lastStill){force=true;lastStill=still;}
    if(frame===lastFrame&&!force)return false;
    lastFrame=frame;force=false;
    for(const [id,effect] of Object.entries(effects)){
      const sleeping=wants.agents?.[id]?.place==='bed';
      effect.light.intensity=sleeping ? 5 : 9;effect.light.distance=9;
      effect.sleep.forEach((mesh,j)=>{
        mesh.visible=sleeping&&!still;
        mesh.position.y=1.6+j*.3+(phase*.18% .4);
        mesh.position.x=effect.x+.7+j*.22+Math.sin(phase*.6+j)*.06;
      });
      const progress=resetProgress(effectiveLimit(input,id),Date.now()+(input.skew||0));
      effect.status.mesh.visible=sleeping&&restReason(input,id)==='limit'&&progress!==null;
      if(effect.status.mesh.visible)effect.status.redraw(progress);
      if(effect.status.mesh.visible){
        const g=effect.status.canvas.getContext('2d');g.fillStyle=accent[id];g.fillRect(1,1,Math.round(31*progress),3);effect.status.texture.needsUpdate=true;
      }
    }
    return true;
  }
  // Join the workshop directly at x=12; keep the wing compact in the overview.
  enlargeUpperRoom(root);
  root.scale.x=.75;root.position.x=-.75;
  for(const spot of Object.values(beds)){spot[0]=spot[0]*.75-.75;spot[1]=upperZ(spot[1]);}
  return {root,beds,fixtures,update,step,interactions:[],
    catSpots:Object.fromEntries(Object.entries(beds).map(([id,[x]])=>[id,[x-.45,upperZ(1.65)]])),
    signs:[{text:'Rest & Recharge',room:'rest',at:[24*.75-.75,2.9,upperZ(-3.87)],width:4.5}]};
}
