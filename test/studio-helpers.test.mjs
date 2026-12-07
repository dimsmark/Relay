import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../public/three.module.js';
import {helperCounts,createHelperState,buildHelpers,createHelperCrew} from '../public/studio-helpers.js';

const seats=()=>['codex','claude'].flatMap((parent,p)=>[0,1,2].map(i=>({
  id:parent+'-'+i,parent,position:[p*4+i,0],route:[[p*4+i,3],[p*4+i,1],[p*4+i,0]],seatedY:.2
})));
const input=(codex,claude=0,extra={})=>({agents:{codex:true,claude:true},running:[{agent:'codex',helpers:codex},{agent:'claude',helpers:claude}],...extra});
const advance=(m,n=30)=>{for(let i=0;i<n;i++)m.step(.25);};

test('counts aggregate finite numeric helper data without inventing identities',()=>{
  assert.deepEqual(helperCounts({running:[null,{agent:'codex',helpers:2.9},{agent:'codex',helpers:3},
    {agent:'claude',helpers:Infinity},{agent:'claude',helpers:-3},{agent:'other',helpers:5},{agent:'claude',helpers:'7'}]}),{codex:5,claude:0});
  assert.deepEqual(helperCounts({running:{}}),{codex:0,claude:0});
  assert.equal(helperCounts({running:[{agent:'codex',helpers:Number.MAX_VALUE},{agent:'codex',helpers:10}]}).codex,Number.MAX_SAFE_INTEGER);
});

test('zero, one, six and overflow counts use six stable, separate visual seats',()=>{
  const m=createHelperState(seats());m.update(input(0));assert.ok(m.snapshot().seats.every(s=>s.phase==='absent'));
  m.update(input(1));advance(m);assert.deepEqual(m.snapshot().seats.filter(s=>s.occupied).map(s=>s.id),['codex-0']);
  m.update(input(3,3));advance(m);assert.equal(m.snapshot().seats.filter(s=>s.occupied).length,6);
  m.update(input(8,5));assert.deepEqual(m.snapshot().overflow,{codex:5,claude:2});
  assert.equal(new Set(m.snapshot().seats.map(s=>s.position.join(','))).size,6);
  m.update(input(0));assert.ok(m.moving);advance(m);assert.ok(m.snapshot().seats.every(s=>s.phase==='absent'));assert.equal(m.moving,false);
});

test('arrivals follow every supplied waypoint and departures reverse the exact route',()=>{
  const m=createHelperState([{id:'a',parent:'codex',position:[1,1],route:[[0,0],[0,1],[1,1]]}],{speed:1});
  m.update(input(1));m.step(.25);assert.deepEqual(m.snapshot().seats[0].position,[0,.25]);
  advance(m,4);assert.deepEqual(m.snapshot().seats[0].position,[.25,1]);
  m.update(input(0));m.step(.25);assert.deepEqual(m.snapshot().seats[0].position,[0,1]);
  m.step(.25);assert.deepEqual(m.snapshot().seats[0].position,[0,.75]);
  advance(m);assert.equal(m.snapshot().seats[0].phase,'absent');
});

test('unchanged updates preserve journeys and count churn reverses without teleporting',()=>{
  const m=createHelperState(seats());m.update(input(2));advance(m,2);
  const before=m.snapshot().seats.map(s=>s.position);
  m.update(input(2));assert.deepEqual(m.snapshot().seats.map(s=>s.position),before);
  m.update(input(1));assert.equal(m.snapshot().seats[1].phase,'departing');
  assert.deepEqual(m.snapshot().seats.map(s=>s.position),before);
  m.step(.25);const reversed=m.snapshot().seats[1].position;
  m.update(input(2));assert.equal(m.snapshot().seats[1].phase,'arriving');assert.deepEqual(m.snapshot().seats[1].position,reversed);
  advance(m);const settled=m.snapshot();m.update(input(2));assert.deepEqual(m.snapshot(),settled);
});

test('stale state holds last known positions without typing or movement, fresh state resumes',()=>{
  const m=createHelperState(seats());m.update(input(4,1));m.step(0,true);
  m.update(input(99,99,{stale:true}));const stale=m.snapshot();
  assert.deepEqual(stale.counts,{codex:4,claude:1});assert.equal(stale.moving,false);assert.ok(stale.seats.every(s=>!s.typing));
  advance(m);assert.deepEqual(m.snapshot(),stale);
  m.update(input(0,1));m.step(.25);assert.equal(m.snapshot().seats[0].phase,'departing');assert.ok(m.snapshot().seats[3].typing);
  const empty=createHelperState(seats());empty.update(input(8,8,{stale:true}));assert.ok(empty.snapshot().seats.every(s=>s.phase==='absent'));
});

test('global or per-parent offline clears occupants and counts immediately even when stale',()=>{
  const m=createHelperState(seats());m.update(input(8,5));m.step(0,true);
  m.update(input(8,5,{agents:{codex:false,claude:true},stale:true}));
  assert.equal(m.snapshot().counts.codex,0);assert.equal(m.snapshot().overflow.codex,0);
  assert.ok(m.snapshot().seats.filter(s=>s.parent==='codex').every(s=>s.phase==='absent'));
  assert.equal(m.snapshot().seats.filter(s=>s.occupied).length,3);
  for(const flag of [{offline:true},{connected:false}]){
    m.update(input(3,3));m.step(0,true);m.update(input(3,3,{...flag,stale:true}));
    assert.ok(m.snapshot().seats.every(s=>s.phase==='absent'));assert.deepEqual(m.snapshot().counts,{codex:0,claude:0});
  }
});

test('reduced motion places occupants immediately, hides departures and never requests fast cadence',()=>{
  const m=createHelperState(seats());m.update(input(3,3));assert.equal(m.step(.01,true),false);
  assert.ok(m.snapshot().seats.every(s=>s.phase==='seated'));assert.equal(m.moving,false);
  m.update(input(1,0));m.step(.01,true);assert.equal(m.snapshot().seats.filter(s=>s.occupied).length,1);
  assert.equal(m.step(.25,false),false,'seated typing does not request movement');
});

test('hidden steps freeze movement and resume deltas are clamped',()=>{
  const m=createHelperState(seats(),{speed:1});m.update(input(1));const before=m.snapshot();
  assert.equal(m.step(600,false,false),false);assert.deepEqual(m.snapshot(),before);
  m.step(600);assert.deepEqual(m.snapshot().seats[0].position,[0,2.75]);
  const resumed=m.snapshot();m.step(NaN);m.step(-1);assert.deepEqual(m.snapshot(),resumed);
});

test('route and state inputs and returned snapshots cannot mutate the controller',()=>{
  const layout=seats(),state=input(1),before=JSON.stringify([layout,state]);
  const m=createHelperState(layout);m.update(state);advance(m);
  assert.equal(JSON.stringify([layout,state]),before);
  layout[0].position[0]=99;layout[0].route[0][0]=99;
  const snap=m.snapshot();snap.seats[0].position[0]=88;snap.counts.codex=88;
  assert.deepEqual(m.snapshot().seats[0].position,[0,0]);assert.equal(m.snapshot().counts.codex,1);
});

test('invalid layouts fail early and routes append the final seat when necessary',()=>{
  const one=seats().slice(0,1);
  for(const bad of [null,[...seats(),one[0]],[...one,one[0]], [{...one[0],parent:'unknown'}],
    [{...one[0],position:[Infinity,0]}],[{...one[0],route:[]}],[{...one[0],seatedY:NaN}],
    [...one,{...one[0],id:'other'}]])assert.throws(()=>createHelperState(bad));
  assert.throws(()=>createHelperState(one,{speed:0}));
  const m=createHelperState([{...one[0],route:[[0,3],[0,2]]}]);m.update(input(1));advance(m);
  assert.deepEqual(m.snapshot().seats[0].position,[0,0]);
});

function withCanvas(fn){
  const previous=globalThis.document;
  globalThis.document={createElement(){return {width:0,height:0,getContext(){return {fillRect(){},clearRect(){},fillText(){}};}};}};
  try{fn();}finally{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;}
}
function resources(root){const result=new Set();root.traverse(o=>{if(o.geometry)result.add(o.geometry);if(o.material){result.add(o.material);if(o.material.map)result.add(o.material.map);}});return result;}
function pixels(root){const values=[];root.traverse(o=>values.push([o.position.toArray(),o.visible,o.material?.map?.version]));return JSON.stringify(values);}

test('shared sprites allocate once, callbacks track actual seating, and static typing stays at idle cadence',()=>withCanvas(()=>{
  const events=[],h=buildHelpers(T,{seats:seats(),overflow:{codex:[0,1,0],claude:[4,1,0]},onSeatChange:(id,s)=>events.push([id,s])});
  const before=resources(h.root);h.update(input(8,5));assert.ok(h.step(0,.25));
  for(let i=0;i<30;i++)h.step(i*250,.25);
  assert.equal(h.step(9000,.25),false);assert.equal(h.moving,false);
  assert.ok(events.some(([id,s])=>id==='codex-0'&&s.occupied&&s.typing));
  const eventCount=events.length;h.update(input(8,5));assert.equal(events.length,eventCount);
  for(let i=0;i<1500;i++)h.step(i*250,.25);
  assert.deepEqual(resources(h.root),before);assert.equal(h.root.children.length,8);
  h.update(input(8,5,{stale:true}));assert.ok(events.slice(eventCount).every(([,s])=>!s.typing));
  h.dispose();
}));

test('overflow keeps fixed texture storage and square pixels across digit and freshness changes',()=>withCanvas(()=>{
  const h=buildHelpers(T,{seats:seats(),overflow:{codex:[0,1,0]}});
  const badge=h.root.getObjectByName('child-overflow-codex'),texture=badge.material.map,canvas=texture.image;
  let version=texture.version;
  for(const state of [input(8),input(15),input(15,0,{stale:true}),input(Number.MAX_SAFE_INTEGER),input(Number.MAX_SAFE_INTEGER,0,{stale:true})]){
    h.update(state);
    assert.equal(badge.material.map,texture);assert.equal(texture.image,canvas);
    assert.deepEqual([canvas.width,canvas.height],[75,9]);
    assert.ok(texture.version>version);version=texture.version;
    const displayedPixels=75*texture.repeat.x;
    assert.ok(Math.abs((.58*badge.scale.x)/(.64*badge.scale.y)-displayedPixels/9)<1e-10);
    assert.ok(.58*badge.scale.x<=2.3+1e-10);
    assert.ok(texture.offset.x>=0&&texture.offset.x+texture.repeat.x<=1);
  }
  h.dispose();
}));

test('reduced motion, stale status and hidden ancestors freeze actual sprite textures',()=>withCanvas(()=>{
  const h=buildHelpers(T,{seats:seats()}),ancestor=new T.Group();ancestor.add(h.root);h.update(input(3,3));h.step(0,0,true);
  let frozen=pixels(h.root);for(let i=0;i<20;i++)h.step(i*1000,1,true);assert.equal(pixels(h.root),frozen);
  h.update(input(3,3,{stale:true}));h.step(0,0);frozen=pixels(h.root);for(let i=0;i<20;i++)h.step(i*1000,1);assert.equal(pixels(h.root),frozen);
  h.update(input(1,1));ancestor.visible=false;frozen=pixels(h.root);
  assert.equal(h.moving,false);for(let i=0;i<20;i++)assert.equal(h.step(i*1000,1),false);assert.equal(pixels(h.root),frozen);
  h.dispose();
}));

test('disposal detaches the root, releases each owned resource once and makes future calls inert',()=>withCanvas(()=>{
  const h=buildHelpers(T,{seats:seats(),overflow:{codex:[0,1,0]}}),parent=new T.Group();parent.add(h.root);
  const owned=resources(h.root),released=new Map();for(const r of owned)r.addEventListener('dispose',()=>released.set(r,(released.get(r)||0)+1));
  h.update(input(1));h.dispose();h.dispose();h.update(input(3));assert.equal(h.step(0,1),false);
  assert.equal(parent.children.length,0);assert.equal(h.root.children.length,0);assert.equal(h.moving,false);
  assert.ok(h.snapshot().seats.every(s=>s.phase==='absent'));assert.equal(released.size,owned.size);
  assert.ok([...released.values()].every(n=>n===1));
}));

test('Helper Hub adapter honors renderer routes, freshness, seating and billboard cleanup',()=>withCanvas(()=>{
  const parent=new T.Group(),billboards=[],released=[];
  const crew=createHelperCrew({T,parent,seats:seats().map((s,index)=>({id:s.id,agent:s.parent,index:index%3,
    at:s.position,y:.4,from:s.route[0],route:s.route.slice(1),exit:[s.route[0]]})),overflow:{codex:[-1,1,0]},
    billboard(tex,w,h){const mesh=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:tex}));mesh.userData.size=[w/16,h/16];billboards.push(mesh);return mesh;},
    release:mesh=>released.push(mesh)});
  crew.update({codex:4,claude:1},{live:true,online:{codex:true,claude:true}});crew.step(0,.25,false);
  assert.equal(crew.walking(),true);assert.equal(crew.seated().size,0);
  crew.update({counts:{codex:4,claude:1}},{live:true,still:true});assert.equal(crew.seated().size,4);assert.equal(crew.walking(),false);
  assert.equal(crew.stats().overflow.codex,1);assert.equal(crew.drawsOverflow,true);
  assert.ok(billboards.every(b=>b.material.transparent));
  crew.update({codex:4,claude:1},{live:false,stale:true});assert.ok(crew.stats().seats.every(s=>!s.typing));
  crew.update({codex:4,claude:1},{live:false,online:{codex:false,claude:false}});assert.equal(crew.seated().size,0);
  crew.dispose();crew.dispose();assert.deepEqual(released,billboards);assert.equal(parent.children.length,0);
}));
