import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../public/three.module.js';
import {ambientClock,resetProgress} from '../public/studio-ambient.js';
import {interpret,chooseIdleActivity,catDestinations} from '../public/studio-life.js';
import {upperZ,buildWing} from '../public/studio-wings.js';
import {buildLounge} from '../public/studio-lounge.js';
import {buildRestRoom} from '../public/studio-rest-room.js';

const ready={agents:{codex:true,claude:true}};
test('idle activities yield to work, discussion, questions, limits and offline states',()=>{
  for(const input of [
    {...ready,active:{id:1,mode:'codex',agent:'codex',step:0}},
    {...ready,active:{id:1,mode:'team',agent:'claude',step:0}},
    {...ready,busy:{codex:2}},
    {...ready,latest:{id:1,state:'asking'},attention:{agent:'codex'},lastAgent:'codex'},
    {...ready,limits:{codex:{resetAt:Date.now()+60000}}},
    {agents:{codex:false,claude:true}},
    {...ready,active:{id:1,mode:'pair',lanes:[{agent:'codex',state:'running'}]}},
  ])assert.equal(chooseIdleActivity(input,interpret(input),'codex',180000),null,JSON.stringify(input));
  // Defend against an outdated intent too: real busy/running state still wins.
  assert.equal(chooseIdleActivity({...ready,busy:{codex:1}},interpret(ready),'codex',180000),null);
  assert.equal(chooseIdleActivity({...ready,running:[{agent:'codex'}]},interpret(ready),'codex',180000),null);
});

test('idle choices have a quiet delay, stagger destinations and never mutate supplied state',()=>{
  const intent=interpret(ready), before=JSON.stringify(intent);
  assert.equal(chooseIdleActivity(ready,intent,'codex',19999),null);
  assert.equal(chooseIdleActivity(ready,intent,'codex',NaN),null);
  const found=new Set();
  for(let age=20000;age<200000;age+=32000){
    const a=chooseIdleActivity(ready,intent,'codex',age),b=chooseIdleActivity(ready,intent,'claude',age);
    assert.notDeepEqual(a.spot,b.spot);assert.ok(a.spot[1]<14);found.add(a.activity);found.add(b.activity);
  }
  for(const name of ['arcade','water','coffee','aquarium','record','read'])assert.ok(found.has(name));
  assert.equal(JSON.stringify(intent),before);
});

test('cat destinations follow resting agents using already transformed world coordinates',()=>{
  const intent=interpret({agents:{codex:false,claude:true}});
  const target=catDestinations(intent,{codex:[14.5875,.7]})[0];
  assert.equal(target.key,'bed-codex');assert.equal(target.pose,'sleep');
  assert.ok(Math.abs(target.spot[0]-14.1375)<1e-9);assert.equal(target.spot[1],upperZ(1.65));
  assert.ok(catDestinations(interpret(ready)).some(p=>p.key==='aquarium'));
  const working=interpret({...ready,busy:{codex:1,claude:1}});
  assert.deepEqual(catDestinations(working).map(p=>p.key),['workshop-rug']);
});

test('ambient time freezes for reduced motion and clamps resume gaps',()=>{
  const c=ambientClock();assert.equal(c.step(.2),.2);
  assert.equal(c.step(100,true),.2);assert.equal(c.step(100),.45);
  assert.equal(c.step(NaN),.45);assert.equal(c.step(-2),.45);
});

test('reset progress requires a real finite interval; a reset time alone is never a percentage',()=>{
  for(const limit of [null,{}, {resetAt:100}, {startedAt:'0',resetAt:100}, {startedAt:100,resetAt:100}, {startedAt:100,resetAt:50}])assert.equal(resetProgress(limit,50),null);
  assert.equal(resetProgress({startedAt:0,resetAt:100},25),.25);
  assert.equal(resetProgress({startedAt:0,resetAt:100},-1),0);
  assert.equal(resetProgress({startedAt:0,resetAt:100},110),1);
});

// Builders use only rectangles on their canvases. Actual pixels and WebGL are checked by the
// browser harness; this minimal surface lets the resource and navigation checks use real Three meshes.
function withCanvas(fn){
  const old=globalThis.document;
  globalThis.document={createElement(){return {width:0,height:0,getContext(){return {fillRect(){},clearRect(){}};}};}};
  try{return fn();}finally{if(old===undefined)delete globalThis.document;else globalThis.document=old;}
}
function resources(root){
  const geo=new Set(),mat=new Set(),tex=new Set();let objects=0;
  root.traverse(o=>{objects++;if(o.geometry)geo.add(o.geometry);for(const m of [o.material].flat())if(m){mat.add(m);if(m.map)tex.add(m.map);}});
  return {objects,geo:geo.size,mat:mat.size,tex:tex.size};
}
function snapshot(root){const values=[];root.traverse(o=>values.push([o.position.toArray(),o.rotation.toArray(),o.visible,o.material?.map?.version]));return JSON.stringify(values);}

test('room builders preserve navigation fields and keep the front aisle clear',()=>withCanvas(()=>{
  const lounge=buildLounge(T),rest=buildRestRoom(T);
  assert.deepEqual(lounge.favourite,{codex:[-20.6,upperZ(.45)],claude:[-14,upperZ(.45)]});
  assert.ok(Math.abs(rest.beds.codex[0]-14.5875)<1e-9);assert.ok(Math.abs(rest.beds.claude[0]-18.7875)<1e-9);
  assert.equal(rest.beds.codex[1],upperZ(.7));assert.equal(rest.beds.claude[1],upperZ(.7));
  for(const room of [lounge,rest]){
    assert.equal(typeof room.update,'function');assert.equal(typeof room.step,'function');
    room.root.updateMatrixWorld(true);
    room.root.traverse(mesh=>{
      if(!mesh.geometry)return;
      const bounds=new T.Box3().setFromObject(mesh);
      // Floors/rugs, wall decorations and the tall outer wall are outside the walking volume.
      const inAisle=bounds.max.y>.16&&bounds.min.y<1.4&&bounds.max.z>13.67&&bounds.min.z<14.33;
      if(inAisle)assert.ok(bounds.max.x<-22||bounds.min.x>22,'furniture intersects front aisle: '+JSON.stringify(bounds));
    });
  }
}));

test('animation/interactions allocate no new scene resources, freeze and skip hidden rooms',()=>withCanvas(()=>{
  const lounge=buildLounge(T),rest=buildRestRoom(T),input={...ready,busy:{codex:1}};
  lounge.update(input,interpret(input));rest.update({agents:{codex:false}},interpret({agents:{codex:false}}));
  const before=[resources(lounge.root),resources(rest.root)];
  for(let i=0;i<1000;i++){lounge.step(i*250,.25,false);rest.step(i*250,.25,false);}
  for(const id of ['arcade','aquarium','record'])assert.equal(lounge.interact(id),true);
  assert.equal(lounge.interact('missing'),false);
  for(const room of [lounge,rest]){
    room.step(250001,0,true);const frozen=snapshot(room.root);
    for(let i=0;i<20;i++)room.step(250002+i*1000,1,true);
    assert.equal(snapshot(room.root),frozen,'reduced motion changes neither textures nor transforms');
    room.root.visible=false;const hidden=snapshot(room.root);
    for(let i=0;i<20;i++)assert.equal(room.step(300000+i*1000,1,false),false);
    assert.equal(snapshot(room.root),hidden,'hidden props do no animation work');
  }
  assert.deepEqual([resources(lounge.root),resources(rest.root)],before);
}));

test('every idle activity can be approached directly from the front aisle without crossing furniture',()=>withCanvas(()=>{
  const lounge=buildLounge(T),intent=interpret(ready),obstacles=[];
  lounge.root.updateMatrixWorld(true);
  lounge.root.traverse(mesh=>{if(!mesh.geometry)return;const b=new T.Box3().setFromObject(mesh);if(b.max.y>.16&&b.min.y<1.4)obstacles.push(b);});
  for(const id of ['codex','claude'])for(let age=20000;age<148000;age+=32000){
    const {activity,spot}=chooseIdleActivity(ready,intent,id,age),[x,z]=spot;
    if(activity!=='read')assert.deepEqual(spot,lounge.activities[activity]);
    for(let zz=14;zz>=z;zz-=.05){
      assert.ok(!obstacles.some(b=>x>b.min.x-.32&&x<b.max.x+.32&&zz>b.min.z-.32&&zz<b.max.z+.32),`${id} ${activity} crosses furniture at ${x},${zz}`);
    }
  }
}));

test('record responds to actual work and stops when work ends unless explicitly toggled',()=>withCanvas(()=>{
  const lounge=buildLounge(T),record=lounge.root.getObjectByName('lounge-record');
  lounge.update(ready,interpret(ready));lounge.step(250,.25,false);assert.equal(record.rotation.y,0);
  const work={...ready,busy:{codex:1}};lounge.update(work,interpret(work));lounge.step(500,.25,false);
  assert.ok(record.rotation.y>0);const angle=record.rotation.y;
  lounge.update(ready,interpret(ready));lounge.step(750,.25,false);assert.equal(record.rotation.y,angle);
  lounge.interact('record');lounge.step(1000,.25,false);assert.ok(record.rotation.y>angle);
}));

test('unknown limit intervals and awake agents never display recharge percentages',()=>withCanvas(()=>{
  const rest=buildRestRoom(T),meter=rest.root.getObjectByName('reset-progress-codex'),now=Date.now();
  const show=limit=>{const state={...ready,limits:{codex:limit}};rest.update(state,interpret(state));rest.step(0,0,true);return meter.visible;};
  assert.equal(show({resetAt:now+60000}),false);
  assert.equal(show({startedAt:now-60000,resetAt:now+60000}),true);
  const running={...ready,active:{id:1,mode:'codex',step:0,agent:'codex'},limits:{codex:{startedAt:now-60000,resetAt:now+60000}}};
  rest.update(running,interpret(running));rest.step(0,0,true);assert.equal(meter.visible,false);
  const offline={...running,active:null,agents:{codex:false,claude:true}};
  rest.update(offline,interpret(offline));rest.step(0,0,true);assert.equal(meter.visible,false,'offline is not evidence of recharging');
}));


test('upper rooms match the lower wings in floor area without stretching furniture',()=>withCanvas(()=>{
  for(const room of [buildLounge(T),buildRestRoom(T),buildWing(T,'gallery',()=>{}),buildWing(T,'library',()=>{})]){
    room.root.updateMatrixWorld(true);
    const floor=room.root.children.find(m=>m.geometry?.parameters?.width>=10&&m.geometry?.parameters?.depth>=8&&m.position.y<=.05);
    const b=new T.Box3().setFromObject(floor),size=b.getSize(new T.Vector3());
    assert.ok(Math.abs(size.x-10.5)<.01);
    assert.ok(Math.abs(size.z-20)<.01);
  }
  const lounge=buildLounge(T),record=lounge.root.getObjectByName('lounge-record');
  assert.equal(record.scale.z,1,'record stays circular');
}));
