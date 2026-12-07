import {canvas, texture} from './studio-room.js';
import {propKit, ambientClock, hasWork} from './studio-ambient.js';
import {enlargeUpperRoom,upperZ} from './studio-wings.js';

// The quiet end of the same floor: furniture stays behind the shared front walkway.
export function buildLounge(T) {
  const root = new T.Group(), materials = new Map(), geometries = new Map();
  function box(w,h,d,x,y,z,color) {
    if (!materials.has(color)) materials.set(color,new T.MeshLambertMaterial({color}));
    const shape=[w,h,d].join(':');
    if(!geometries.has(shape))geometries.set(shape,new T.BoxGeometry(w,h,d));
    const mesh = new T.Mesh(geometries.get(shape),materials.get(color));
    mesh.position.set(x,y+h/2,z);mesh.castShadow=true;mesh.receiveShadow=true;root.add(mesh);return mesh;
  }
  box(10.5,.5,8,-17.25,-.5,0,'#273432');
  box(10.5,.04,8,-17.25,0,0,'#677c6c');
  for(let x=-22.5;x<-12;x+=.75)box(.025,.01,8,x,.04,0,'#42594f');
  box(10.5,5.2,.2,-17.25,0,-4,'#334b47');
  box(10.5,1.3,.1,-17.25,0,-3.84,'#435c52');
  box(10.5,.1,.2,-17.25,1.3,-3.8,'#a7ad81');
  box(10.5,.22,.5,-17.25,5.2,-4.1,'#263632');
  box(.2,5.2,8,-22.5,0,0,'#273b38');
  box(8.8,.04,3.5,-17.25,.06,1,'#b4ad84');
  box(8.4,.01,3.1,-17.25,.1,1,'#748878');

  // A plain board with a small pixel book; the title itself is page text placed over the room
  // (see studio3d.js), because painted text this small breaks up when the room is scaled.
  const sign=canvas(48,12);sign.px(0,0,48,12,'#233b37');sign.px(1,1,46,10,'#2b4641');
  sign.px(3,3,4,6,'#eadfba');sign.px(7,3,4,6,'#d8cca3');sign.px(6,3,2,6,'#8a7d5c');
  const plaque=new T.Mesh(new T.PlaneGeometry(4.8,.9),new T.MeshBasicMaterial({map:texture(T,sign.c)}));
  plaque.position.set(-15.3,4.25,-3.83);root.add(plaque);

  // Reading nook and books.
  box(2.6,2.2,.55,-20.6,0,-3.35,'#534836');
  for(let row=0;row<3;row++){
    box(2.6,.1,.65,-20.6,.1+row*.7,-3.3,'#bc9971');
    for(let i=0;i<8;i++)box(.19,.4+(i%3)*.08,.38,-21.65+i*.29,.2+row*.7,-3.2,['#b7a1f6','#dfba7d','#8fd4b7'][i%3]);
  }
  box(1.6,.45,1.1,-20.6,.1,-.5,'#6c638c');
  box(1.6,.85,.24,-20.6,.5,-1,'#9284b2');
  for(const x of [-21.35,-19.85])box(.22,.65,1.1,x,.4,-.5,'#7f749f');

  // Plant bench; the watering pose faces the small plant beside its standing spot.
  box(1.4,.13,.9,-16.4,.75,-2.5,'#ba9d73');
  for(const x of [-16.95,-15.85])box(.12,.75,.6,x,0,-2.5,'#5d5140');
  for(const [x,z,y] of [[-16.8,-2.5,.88],[-16,-2.5,.88]]){
    box(.55,.45,.55,x,y,z,'#b28265');
    box(.07,.65,.07,x,y+.45,z,'#597955');
    for(let i=0;i<4;i++)box(.38,.16,.3,x+(i%2?1:-1)*.18,y+.6+i*.12,z,'#91b87f');
  }
  // Coffee counter and two cups.
  box(2.3,1.1,1.1,-14,0,-2.6,'#6e624b');
  box(2.5,.12,1.25,-14,1.1,-2.6,'#c0ad86');
  box(.8,.7,.6,-14.5,1.22,-2.7,'#34413e');
  box(.45,.25,.1,-14.5,1.5,-2.35,'#a8c9b8');
  for(const x of [-13.8,-13.3])box(.25,.25,.25,x,1.22,-2.4,'#f2dfba');
  box(1.1,.45,.9,-12.9,.05,-.45,'#a58265');
  box(1.1,.65,.18,-12.9,.5,-.85,'#c3a183');
  // A tiny original arcade: a chunky silhouette, bright bezel and a two-colour rally demo.
  // Cabinet, aquarium and coffee station remain behind z=0; z=2 is the shared aisle.
  const props=propKit(T,root), clock=ambientClock();
  const arcade=[];
  arcade.push(box(1.3,1.05,1.05,-18.5,0,-2.7,'#24363e'));
  arcade.push(box(1.3,1.45,.75,-18.5,1.05,-2.85,'#426b70'));
  arcade.push(box(1.4,.35,.95,-18.5,2.5,-2.75,'#20363e'));
  box(1.12,.18,.05,-18.5,2.58,-2.25,'#f3c980');
  box(.98,1.02,.08,-18.5,1.39,-2.44,'#172b36');
  box(1.45,.16,.75,-18.5,1.12,-2.3,'#d3a47a');
  box(.07,.18,.07,-18.8,1.28,-2.12,'#263137');
  box(.17,.09,.17,-18.8,1.46,-2.12,'#f09c79');
  for(const x of [-18.42,-18.15])box(.13,.06,.13,x,1.28,-2.12,'#e8ce89');
  box(.18,.24,.035,-18.5,.6,-2.16,'#9d9985');
  box(.08,.025,.045,-18.5,.76,-2.13,'#23353b');
  let demo=0, gatheredUntil=0, playing=false, manualPlay=false, coffee=false;
  let phase=0, lastPaint=-1, lastPhase=0, lastStill=false, force=true;
  const screen=props.panel(.85,.88,-18.5,1.9,-2.389,32,32,({px},s=0)=>{
    px(0,0,32,32,'#142d3d');
    for(let i=0;i<6;i++)px(3+i*5,3+(i*7)%21,1,1,'#42606b');
    if(demo%2===0){
      for(let y=3;y<30;y+=4)px(15,y,1,2,'#365765');
      const y=Math.round(12+Math.sin(s*1.2)*7);
      px(3,y,2,7,'#d6b4ff');px(27,24-y,2,7,'#f6b58a');
      px(Math.round(15+Math.sin(s)*10),Math.round(15+Math.cos(s*1.7)*9),2,2,'#fff1bb');
    }else{
      for(let i=0;i<4;i++)px(3+i*7,Math.round((i*8+s*5)%27),4,2,'#85c7ac');
      px(Math.round(14+Math.sin(s)*8),23,4,4,'#f6b58a');px(9,7,2,2,'#ffe1a3');
    }
    px(2,1,6,1,'#d6b4ff');px(24,1,6,1,'#f6b58a');
  });screen.mesh.name='lounge-arcade-screen';arcade.push(screen.mesh);

  // Aquarium is a single nearest-filtered texture inside a deep wooden frame, not translucent
  // geometry. This keeps the fish readable at phone size and avoids sorting/shadow overhead.
  box(2.8,.15,.8,-20.6,2.23,-3.3,'#c5a47c');
  box(2.75,1.28,.7,-20.6,2.38,-3.3,'#183c45');
  const aquarium=props.panel(2.55,1.08,-20.6,3,-2.939,64,28,({px},s=0)=>{
    px(0,0,64,28,'#174853');px(1,1,62,9,'#205c65');px(1,25,62,3,'#a49b77');
    for(let i=0;i<7;i++){const x=5+i*9;px(x,19-(i%3)*3,2,7+(i%3)*3,'#5a9c80');px(x-2,21-(i%3)*3,5,2,'#72b79b');}
    for(let i=0;i<4;i++){
      const angle=s*.45+i*1.7, feeding=s<gatheredUntil;
      const x=Math.round(feeding?31+Math.sin(angle)*8:31+Math.sin(angle)*24);
      const y=Math.round(feeding?7+i*2:10+i*3+Math.cos(angle*1.3)*2), facing=Math.cos(angle)>0?1:-1;
      px(x-2,y,5,3,['#ffc58c','#dec4fa','#a8e0ce','#eddd9f'][i]);
      px(x-facing*4,y,2,3,'#de9d7e');px(x+facing,y,1,1,'#172f38');
    }
    for(let i=0;i<4;i++){const y=Math.round(23-(s*5+i*6)%22);px(56+i%2*2,y,1,2,'#b7e2da');}
    px(2,2,1,19,'#9dcfc1');px(4,2,12,1,'#9dcfc1');
  });
  aquarium.mesh.name='lounge-aquarium';
  box(2.8,.12,.8,-20.6,3.64,-3.3,'#bba17c');
  props.box(2.3,.035,.06,-20.6,3.59,-2.92,'#c8e6b6',true);

  // Record credenza with visible vinyl, sleeves and a miniature speaker pair.
  const recordStart=root.children.length;
  box(1.8,.65,.85,-17.65,0,-.75,'#665240');
  box(1.95,.1,.95,-17.65,.65,-.75,'#c5a47c');
  for(let i=0;i<6;i++)box(.13,.42,.5,-18.32+i*.17,.13,-.57,['#a69bc5','#bda27b','#648d80'][i%3]);
  box(.85,.1,.65,-17.65,.75,-.75,'#39494b');
  const record=new T.Mesh(new T.CylinderGeometry(.29,.29,.025,20),new T.MeshLambertMaterial({color:'#202c38'}));
  record.name='lounge-record';
  record.position.set(-17.72,.87,-.75);root.add(record);
  const label=new T.Mesh(new T.CylinderGeometry(.09,.09,.028,12),new T.MeshBasicMaterial({color:'#e4b387'}));
  record.add(label);label.position.y=.005;
  const stripe=props.box(.025,.02,.18,-17.72,.884,-.91,'#c1b6d6');record.attach(stripe);
  box(.035,.035,.35,-17.3,.89,-.67,'#d8c9a5');
  for(const x of [-18.4,-16.9]){
    box(.3,.5,.38,x,.75,-.75,'#253c40');
    box(.18,.18,.025,x,.84,-.545,'#577878');box(.09,.09,.025,x,1.09,-.545,'#a5ac91');
  }
  const notes=[0,1,2].map(i=>props.panel(.18,.24,-17.7+i*.25,1.5,-.55,6,8,({px})=>{
    px(3,0,1,6,'#f6d2a0');px(3,0,3,2,'#f6d2a0');px(1,5,3,2,'#f6d2a0');
  }).mesh);
  for(const note of notes)note.visible=false;
  // Shift this whole cluster right, leaving a clear approach from the aisle to the arcade.
  for(const part of root.children.slice(recordStart))part.position.x+=.45;

  // A throw, mismatched cushions, board-game boxes and coffee paraphernalia.
  box(.5,.05,.8,-21.1,.55,-.45,'#d9c6a4');
  for(let i=0;i<5;i++)box(.045,.015,.8,-21.3+i*.1,.605,-.45,'#af8686');
  box(.38,.33,.23,-20.85,.56,-.84,'#efc08c');box(.4,.3,.23,-20.3,.56,-.84,'#8fbeb2');
  for(let i=0;i<3;i++){
    box(.8,.12,.6,-19.7,.08+i*.13,.5,['#bd8c6a','#8ba4a4','#b5a0c7'][i]);
    box(.4,.03,.02,-19.7,.12+i*.13,.81,'#ece1c7');
  }
  box(.4,.34,.4,-13.25,1.22,-2.85,'#87aaa0');box(.45,.05,.45,-13.25,1.56,-2.85,'#e6c7a0');
  for(const x of [-13.85,-13.55])box(.17,.035,.18,x,1.24,-2.12,'#c99560');
  box(.44,.035,.3,-13.7,1.22,-2.12,'#ecdbc2');
  const coffeeLamp=props.box(.08,.08,.025,-14.7,1.73,-2.385,'#bde3ad',true);
  const steam=[0,1,2].map(i=>props.box(.035,.06,.035,-13.8,1.6+i*.14,-2.4,'#d8ded2',true));
  for(const puff of steam)puff.visible=false;
  // Hand-drawn game poster, peg rail and headphones: quiet surfaces between the large props.
  props.panel(1,.75,-18.45,3.52,-3.82,24,18,({px})=>{
    px(0,0,24,18,'#d9c7a0');px(1,1,22,16,'#476b6c');px(4,8,16,6,'#b9a0c9');
    px(6,6,12,2,'#b9a0c9');px(7,9,1,4,'#253e47');px(5,10,5,1,'#253e47');px(16,10,2,2,'#e9cb8f');
  });
  box(.8,.07,.16,-13.8,2.7,-3.73,'#c5a47c');
  for(const x of [-14.05,-13.6]){box(.06,.25,.08,x,2.5,-3.62,'#c5a47c');box(.22,.35,.14,x,2.2,-3.62,'#ddd4ba');}

  const interactions=[
    {id:'arcade',label:'Switch arcade demo',meshes:arcade,onPick:()=>{demo=(demo+1)%2;force=true;}},
    {id:'aquarium',label:'Gather the fish',meshes:[aquarium.mesh],onPick:()=>{gatheredUntil=phase+4;force=true;}},
    {id:'record',label:'Toggle the record player',meshes:[record,label],onPick:()=>{manualPlay=!manualPlay;force=true;}}
  ];
  function update(state={},intent={}){
    playing=hasWork(state,intent);
    coffee=intent.agents?.claude?.activity==='coffee';force=true;
  }
  function step(t,dt,still=false){
    if(!root.visible)return false;
    phase=clock.step(dt,still);
    const frame=Math.floor(phase*4);
    if(still!==lastStill){force=true;lastStill=still;}
    if(frame===lastPaint&&!force)return false;
    const elapsed=phase-lastPhase;lastPhase=phase;
    lastPaint=frame;force=false;
    screen.redraw(phase);aquarium.redraw(phase);
    if(!still&&(playing||manualPlay))record.rotation.y+=elapsed*1.8;
    notes.forEach((note,i)=>{note.visible=(playing||manualPlay)&&!still;note.position.y=1.4+(phase*.3+i*.22)%.7;});
    steam.forEach((puff,i)=>{puff.visible=coffee&&!still;puff.position.y=1.6+(phase*.22+i*.15)%.5;});
    coffeeLamp.material.color.set(coffee?'#e9d19b':'#789b89');
    return true;
  }
  const interact=id=>{const item=interactions.find(item=>item.id===id);if(!item)return false;item.onPick();return true;};
  enlargeUpperRoom(root);
  return {root, update, step, interactions, interact,
    signs:[{text:'The Lounge',room:'lounge',at:[-15.3,4.25,upperZ(-3.83)],width:4.8}],
    favourite:{codex:[-20.6,upperZ(.45)],claude:[-14,upperZ(.45)]},
    activities:Object.fromEntries(Object.entries({arcade:[-18.5,-1.15],aquarium:[-20.6,.65],record:[-17.2,.2],water:[-15.8,-1.3],coffee:[-14,-1.35]}).map(([id,[x,z]])=>[id,[x,upperZ(z)]])),
  };
}
