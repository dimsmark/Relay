// Two lower wings of the same floor, leaving the conversation in the courtyard between them.
// Furniture lives outside the clear central aisle used by point-and-click movement.
import {canvas,texture} from './studio-room.js';
// Keep the rear wall at z=-4 while giving the upper rooms the same 20-unit
// depth as the lower wings. Furniture keeps its proportions; only the shell grows.
export const upperZ = z => -4 + (z + 4) * 2.5;
export function enlargeUpperRoom(root) {
  for(const object of root.children){
    object.position.z=upperZ(object.position.z);
    if(object.geometry?.parameters?.depth>=8)object.scale.z*=2.5;
  }
}
export const wingRooms = {gallery: {name:'Art room', x:-17.25, color:'#bda5fa'}, library: {name:'Library', x:17.25, color:'#e5bd83'}};
export function roomAt(x,z) { return z>16 && Math.abs(x)>12 ? (x<0?'gallery':'library') : x>12?'rest':x<-12?'lounge':'workshop'; }
export function canMoveAgent(state,intent,id) {
  return !!intent?.agents?.[id] && intent.agents[id].place==='free' && !intent.agents[id].working && !state?.stale && state?.live!==false &&
    !state?.busy?.[id] && !(state?.running||[]).some(r=>r.agent===id||r.lanes?.some(l=>l.agent===id&&l.state==='running'));
}
export function wingDestination(name,x,z) {
  const w=wingRooms[name];
  // Reject walls and furniture; no teleporting a character onto a bookshelf.
  return w && Math.abs(x-w.x)<=(z<17?1.1:2.15) && z>=16.15 && z<=34.8 ? [x,z] : null;
}
export function buildWing(T,id,onOpen) {
  const spec=wingRooms[id], x=spec.x, art=id==='gallery', root=new T.Group();root.name=id;root.position.z=12;
  const mats=new Map(), shapes=new Map(), props=[];
  function box(w,h,d,dx,y,z,color) {
    if(!mats.has(color))mats.set(color,new T.MeshLambertMaterial({color}));
    const key=[w,h,d].join(',');if(!shapes.has(key))shapes.set(key,new T.BoxGeometry(w,h,d));
    const m=new T.Mesh(shapes.get(key),mats.get(color));m.position.set(x+dx,y+h/2,z);m.castShadow=true;m.receiveShadow=true;root.add(m);return m;
  }
  const wood=art?'#765b53':'#62584a',wall=art?'#443b57':'#344841',trim=art?'#9f87ad':'#a1a77c';
  function picture(dx,y,z,w,h,paint){const c=canvas(48,40);paint(c);const m=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map:texture(T,c.c)}));m.position.set(x+dx,y,z);root.add(m);return m;}
  const landscape=({px},warm)=>{
    px(0,0,48,40,warm?'#53445f':'#344d65');for(let j=0;j<14;j++)px(0,j*2,48,2,warm?['#53445f','#5b4a65','#71556e','#916676','#b88984','#d8a58d','#e2ba99'][Math.min(6,Math.floor(j/2))]:['#344d65','#3d5c76','#55768d','#6f95a1','#8db1b5','#acc8be','#d3d5ba'][Math.min(6,Math.floor(j/2))]);
    px(31,6,6,6,'#f2d5a6');for(let i=0;i<48;i++){const ridge=Math.round(18+Math.sin(i*.22)*4+Math.sin(i*.43)*2);px(i,ridge,1,40-ridge,warm?'#685469':'#466572');const front=Math.round(29+Math.sin(i*.13+2)*5);px(i,front,1,40-front,warm?'#40374e':'#2d4853');}px(0,37,48,3,'#252e3a');
  };
  box(10.5,.4,20,0,-.4,14,wood);
  for(let z=4.1;z<24;z+=.55){box(10.4,.025,.025,0,.01,z,'#352e33');for(let n=0;n<3;n++)box(.025,.025,.55,-4+n*3.4+(Math.round(z*2)%2),.01,z,'#473c3c');}
  // Side walls and a rear wall with a doorway connecting to the upper room.
  for(const dx of [-5.2,5.2]){box(.16,3.8,20,dx,0,14,wall);box(.21,.12,20,dx,1.2,14,trim);}
  for(const dx of [-3.3,3.3])box(3.8,.65,.16,dx,0,4.1,wall);
  for(const dx of [-1.35,1.35])box(.15,2.7,.25,dx,0,4.1,trim);
  box(2.8,.2,.25,0,2.7,4.1,trim);
  // The threshold meets the upper floor at z=4, with a clear opening in the partition.
  box(2.55,.045,.65,0,.015,4.1,trim);
  box(4.25,.04,8.8,0,.04,10,art?'#4d4566':'#4e6358');
  for(const dx of [-1.95,1.95])box(.08,.01,8.5,dx,.085,10,art?'#9783ab':'#b9ac7f');
  for(const z of [5.9,14.1])for(let i=0;i<17;i++)box(.12,.02,.3,-1.8+i*.22,.09,z,art?'#aa92ad':'#a4a789');
  for(const z of [7,13])for(let i=0;i<5;i++)box(.18,.01,.18,-.7+i*.35,.1,z,art?'#8b749e':'#9b9d77');
  const interactive=(meshes,label)=>props.push({meshes,label,onPick:()=>onOpen(id)});
  if(art){
    // Abstract studies, a materials shelf, a paint-covered workbench and an easel.
    for(const [dx,z,col] of [[-3.2,5,'#aa9374'],[3.2,5,'#7babc0']]){
      const frame=box(2.3,1.7,.16,dx,1.6,z,'#d1ae80');box(2.05,1.43,.18,dx,1.74,z+.03,'#263448');
      picture(dx,2.45,z+.14,2.02,1.4,c=>landscape(c,dx<0));
      interactive([frame],'Open the project Gallery');
    }
    box(1.75,1.1,3,-3.65,0,9,'#524858');box(2,.14,3.2,-3.65,1.1,9,'#b4987f');
    for(let i=0;i<6;i++){box(.27,.2,.3,-4.2+(i%3)*.48,1.24,8.3+Math.floor(i/3)*.8,['#d69780','#a7bdf0','#b6cc9b'][i%3]);}
    box(.75,.03,.8,-3.5,1.24,9.8,'#e5d6bd');for(let i=0;i<3;i++)box(.06,.03,.7,-3.75+i*.22,1.28,9.8,['#9980b6','#bd866a','#7fa9a6'][i]);
    for(const dx of [2.85,3.95])box(.12,2.6,.12,dx,0,10.3,'#b59170');
    const easel=box(1.9,1.8,.18,3.4,.7,10.35,'#e1cbb2');
    box(1.6,.7,.2,3.4,.85,10.48,'#87779c');box(.6,.6,.22,3.1,1.5,10.49,'#e0b178');interactive([easel],'Open the project Gallery');
    picture(3.4,1.6,10.62,1.55,1.35,c=>landscape(c,true));
    box(2.15,.12,.4,3.4,.65,10.5,'#ad8c6c');
    box(1.65,.5,1.65,-3.5,0,13.8,'#877092');box(1.65,.75,.25,-3.5,.5,13.2,'#ab8bb2');
    box(1.6,2.3,.65,3.6,0,14.5,'#524858');
    for(let row=0;row<3;row++)for(let i=0;i<3;i++)box(.3,.32,.45,3.1+i*.5,.25+row*.7,14.4,['#96c6bb','#d9ac79','#a49ac9'][i]);
  }else{
    for(const z of [6.2,9.4,12.6]){
      const shelf=box(1.9,2.7,.3,-3.65,0,z,'#493e36');
      for(const dx of [-4.6,-2.7])box(.12,2.7,.8,dx,0,z+.24,'#b49b70');
      for(let row=0;row<4;row++){box(2,.1,.85,-3.65,.12+row*.65,z+.25,'#b49b70');for(let i=0;i<6;i++){box(.22,.4+(i%2)*.08,.55,-4.4+i*.3,.22+row*.65,z+.3,['#b49bca','#82afa0','#c5a27c','#d0c3a3'][i%4]);box(.15,.025,.57,-4.4+i*.3,.52+row*.65,z+.3,'#dbcba4');}}
      interactive([shelf],'Open project notes and decisions');
    }
    box(1.8,.5,1.8,3.35,0,10,'#7b6553');box(1.8,1,.3,3.35,.45,9.3,'#a68c6e');
    for(const dx of [2.5,4.2])box(.22,.6,1.7,dx,.4,10,'#92795d');
    box(1.4,.12,1.25,3.4,.75,12.5,'#c2a378');box(.22,.75,.22,3.4,0,12.5,'#665543');
    const book=box(.9,.08,.65,3.4,.87,12.5,'#ece0b7');box(.04,.03,.65,3.4,.95,12.5,'#8e8061');interactive([book],'Open project notes and decisions');
    const board=box(2.4,1.6,.18,3.2,1.6,4.4,'#a18968');
    for(let i=0;i<4;i++)box(.65,.5,.22,2.65+(i%2)*1.05,1.85+Math.floor(i/2)*.65,4.5,i%2?'#b0c3a0':'#e0cca1');interactive([board],'Open project notes and decisions');
  }
  // Lamp, plant and threshold are shared visual cues across both wings.
  box(.12,2.1,.12,3.6,0,7.1,'#ad9c7c');const shade=box(.85,.55,.85,3.6,2.1,7.1,art?'#d6b6ef':'#ead2a0');
  const lamp=new T.PointLight(art?'#d8b5ff':'#ffcf90',18,17,1);lamp.position.set(x+3.6,2.2,7.1);root.add(lamp);
  const bulb=new T.Mesh(new T.BoxGeometry(.62,.14,.62),new T.MeshBasicMaterial({color:art?'#e2c9ff':'#ffe3a1'}));bulb.position.set(x+3.6,2.13,7.1);root.add(bulb);
  box(.9,.7,.9,-3.6,0,15,'#b18b71');for(let i=0;i<4;i++)box(.4,.8,.4,-3.6+(i%2?-.25:.25),.65+i*.22,15,'#85a18a');
  return {root,props,lamp,shade,bulb,spot:[x,22],spec};
}
