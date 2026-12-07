// Count-based children for the dedicated laptop area. The renderer owns furniture, routing,
// freshness, scheduling and visibility. This module owns no timers or independent render loop.
import {drawPerson, people} from './studio-sprites.js';

const parents = ['codex', 'claude'];
const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const same = (a,b) => a[0] === b[0] && a[1] === b[1];
const count = n => typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(n)) : 0;
const digits=['111101101101111','010110010010111','111001111100111','111001111001111','101101111001001',
  '111100111001111','111100111101111','111001001001001','111101111101111','111101111001111'];

export function helperCounts(state = {}) {
  const out = {codex:0, claude:0};
  for (const row of Array.isArray(state.running) ? state.running : []) {
    if (parents.includes(row?.agent)) out[row.agent] = Math.min(Number.MAX_SAFE_INTEGER, out[row.agent] + count(row.helpers));
  }
  return out;
}

function prepareSeats(seats) {
  if (!Array.isArray(seats) || seats.length > 6) throw new Error('Helpers need at most six seats');
  const ids = new Set(), positions = new Set(), perParent = {codex:0,claude:0};
  return seats.map(seat => {
    if (!seat || !parents.includes(seat.parent) || typeof seat.id !== 'string' || !seat.id || ids.has(seat.id) ||
        !point(seat.position) || positions.has(seat.position.join(',')) || ++perParent[seat.parent] > 3) {
      throw new Error('Invalid or duplicate helper seat');
    }
    ids.add(seat.id); positions.add(seat.position.join(','));
    const input = seat.route ?? [seat.position];
    if (!Array.isArray(input) || !input.length || !input.every(point)) throw new Error('Invalid helper route');
    const route = input.map(p => [...p]).filter((p,i,a) => !i || !same(p,a[i-1]));
    if (!same(route.at(-1), seat.position)) route.push([...seat.position]);
    const lengths = [0];
    for (let i=1;i<route.length;i++) lengths.push(lengths[i-1]+Math.hypot(route[i][0]-route[i-1][0],route[i][1]-route[i-1][1]));
    if (![seat.y ?? 0,seat.seatedY ?? seat.y ?? 0].every(Number.isFinite)) throw new Error('Invalid helper height');
    return {...seat, position:[...seat.position], route, lengths, length:lengths.at(-1),
      y:seat.y ?? 0, seatedY:seat.seatedY ?? seat.y ?? 0, facing:seat.facing === -1 ? -1 : 1};
  });
}

function positionAt(seat, distance) {
  if (distance >= seat.length) return [...seat.position];
  for (let i=1;i<seat.route.length;i++) {
    if (distance <= seat.lengths[i]) {
      const f=(distance-seat.lengths[i-1])/(seat.lengths[i]-seat.lengths[i-1]);
      return seat.route[i-1].map((v,k)=>v+(seat.route[i][k]-v)*f);
    }
  }
  return [...seat.route[0]];
}

export function createHelperState(seats, {speed=1.8} = {}) {
  if (!Number.isFinite(speed) || speed <= 0) throw new Error('Invalid helper walking speed');
  const slots=prepareSeats(seats).map(seat=>({seat, distance:0, wanted:false, phase:'absent'}));
  let counts={codex:0,claude:0}, stale=false, disposed=false, still=false;
  const moving=()=>!disposed&&!stale&&!still&&slots.some(s=>s.phase==='arriving'||s.phase==='departing');
  const clear=s=>{s.wanted=false;s.distance=0;s.phase='absent';};
  function snapshot() {
    return {
      counts:{...counts}, overflow:Object.fromEntries(parents.map(id=>[id,Math.max(0,counts[id]-slots.filter(s=>s.seat.parent===id).length)])),
      stale, moving:moving(), seats:slots.map(s=>({id:s.seat.id,parent:s.seat.parent,phase:s.phase,
        position:positionAt(s.seat,s.distance), y:s.phase==='seated'?s.seat.seatedY:s.seat.y,
        facing:s.seat.facing, wanted:s.wanted, occupied:s.phase==='seated', typing:s.phase==='seated'&&!stale&&!disposed}))
    };
  }
  return {
    update(state={}) {
      if(disposed)return snapshot();
      stale=state.stale===true;
      const disconnected=state.offline===true||state.connected===false;
      const incoming=helperCounts(state), indexes={codex:0,claude:0};
      for(const id of parents) {
        if(disconnected||state.agents?.[id]===false)counts[id]=0;
        else if(!stale)counts[id]=incoming[id];
      }
      for(const s of slots) {
        const wanted=indexes[s.seat.parent]++<counts[s.seat.parent];
        if(disconnected||state.agents?.[s.seat.parent]===false){clear(s);continue;}
        if(stale)continue;
        s.wanted=wanted;
        if(wanted && (s.phase==='absent'||s.phase==='departing'))s.phase=s.distance>=s.seat.length?'seated':'arriving';
        if(!wanted && (s.phase==='arriving'||s.phase==='seated'))s.phase=s.distance>0?'departing':'absent';
      }
      return snapshot();
    },
    step(dt, reduced=false, visible=true) {
      if(disposed||!visible)return false;
      still=!!reduced;
      if(stale)return false;
      const delta=Number.isFinite(dt)?Math.max(0,Math.min(.25,dt))*speed:0;
      for(const s of slots) {
        if(still){s.distance=s.wanted?s.seat.length:0;s.phase=s.wanted?'seated':'absent';continue;}
        if(s.phase==='arriving') {s.distance=Math.min(s.seat.length,s.distance+delta);if(s.distance===s.seat.length)s.phase='seated';}
        else if(s.phase==='departing') {s.distance=Math.max(0,s.distance-delta);if(!s.distance)s.phase='absent';}
      }
      return moving();
    },
    snapshot,
    get moving(){return moving();},
    dispose(){if(disposed)return;disposed=true;counts={codex:0,claude:0};slots.forEach(clear);}
  };
}

export function buildHelpers(T, options = {}) {
  const {seats=[],overflow={},onSeatChange,billboard,release,PPU=16}=options;
  const model=createHelperState(seats,options),root=new T.Group();root.name='studio-children';
  const geometry=new T.PlaneGeometry(.58,.64),resources=[],drawings=new Map(),labels=new Map();
  let elapsed=0,disposed=false,still=false;
  function art(w,h) {
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const texture=new T.CanvasTexture(canvas);texture.magFilter=texture.minFilter=T.NearestFilter;
    texture.generateMipmaps=false;texture.colorSpace=T.SRGBColorSpace;
    const material=new T.MeshBasicMaterial({map:texture,transparent:true,alphaTest:.1,depthWrite:false});
    resources.push(texture,material);return {canvas,texture,material};
  }
  function meshFor(a,w,h){
    if(billboard){
      const mesh=billboard(a.texture,w*PPU,h*PPU,0);
      mesh.material.transparent=true;mesh.material.depthWrite=false;
      resources.push(mesh.geometry,mesh.material);a.material=mesh.material;return mesh;
    }
    const mesh=new T.Mesh(geometry,a.material);mesh.scale.set(w/.58,h/.64,1);return mesh;
  }
  for(const seat of seats) {
    const a=art(22,24),mesh=meshFor(a,.58,.64);mesh.name='child-'+seat.id;root.add(mesh);
    drawings.set(seat.id,{...a,mesh,parent:seat.parent,key:'',occupancy:''});
  }
  for(const parent of parents) {
    if(!overflow[parent])continue;
    const p=overflow[parent];
    if(!Array.isArray(p)||p.length!==3||!p.every(Number.isFinite)){dispose();throw new Error('Invalid helper overflow position');}
    const a=art(75,9),sprite=meshFor(a,2.3,2.3*9/75);
    sprite.position.set(...p);sprite.name='child-overflow-'+parent;
    root.add(sprite);labels.set(parent,{...a,mesh:sprite,key:''});
  }
  function visible(){for(let p=root;p;p=p.parent)if(!p.visible)return false;return true;}
  function sync() {
    const state=model.snapshot();
    for(const s of state.seats) {
      const a=drawings.get(s.id),walking=s.phase==='arriving'||s.phase==='departing';
      a.mesh.visible=s.phase!=='absent';a.mesh.position.set(s.position[0],s.y+(billboard?0:.32),s.position[1]);
      if(!billboard)a.mesh.scale.x=s.facing;
      a.material.opacity=state.stale ? .45 : 1;
      const phase=still||state.stale?0:Math.floor(elapsed/(walking?155:610))%2;
      const key=[s.phase,s.typing,phase,still,state.stale].join(':');
      if(a.mesh.visible&&key!==a.key){
        drawPerson(a.canvas,s.parent,phase*(walking?155:610),walking&&!still&&!state.stale,s.typing,s.occupied?'sit':'stand');
        a.texture.needsUpdate=true;a.key=key;
      }
      const occupancy=[s.occupied,s.typing].join(':');
      if(a.occupancy!==occupancy){a.occupancy=occupancy;onSeatChange?.(s.id,{occupied:s.occupied,typing:s.typing,parent:s.parent});}
    }
    for(const [parent,a] of labels) {
      const n=state.overflow[parent],key=[n,state.stale].join(':');a.mesh.visible=n>0;
      a.mesh.material.opacity=state.stale ? .45 : 1;
      if(key!==a.key){
        // A real 3x5 pixel font survives the viewer's tiny render target; browser font
        // antialiasing loses strokes at this scale. The exact count fits a bounded 75x9 canvas.
        const text=(state.stale?'~':'')+'+'+n;
        const g=a.canvas.getContext('2d');g.fillStyle='#262237';g.fillRect(0,0,a.canvas.width,9);g.fillStyle=people[parent].color;
        const left=Math.floor((a.canvas.width-(text.length*4-1))/2);
        [...text].forEach((ch,index)=>{
          const pattern=ch==='+'?'000010111010000':ch==='~'?'000101010000000':digits[Number(ch)];
          [...pattern].forEach((bit,i)=>{if(bit==='1')g.fillRect(left+index*4+i%3,2+Math.floor(i/3),1,1);});
        });
        // Keep GPU storage fixed. Crop only the displayed blank margins, with matching
        // plane proportions so short labels remain legible without stretching pixels.
        // Even the longest safe-integer count stays within its 2.3-unit laptop bank.
        const width=text.length*4+3,height=Math.min(.4,2.3*9/width),worldWidth=height*width/9;
        a.texture.offset.x=(left-2)/75;a.texture.repeat.x=width/75;
        if(billboard)a.mesh.userData.size=[worldWidth,height];
        else a.mesh.scale.set(worldWidth/.58,height/.64,1);
        a.texture.needsUpdate=true;a.key=key;
      }
    }
  }
  function dispose() {
    if(disposed)return;disposed=true;model.dispose();
    // Notify laptop owners before detaching, so externally owned furniture dims too.
    for(const [id,a] of drawings)if(a.occupancy!=='false:false')onSeatChange?.(id,{occupied:false,typing:false,parent:a.parent});
    for(const a of [...drawings.values(),...labels.values()])release?.(a.mesh);
    root.removeFromParent();root.clear();geometry.dispose();resources.forEach(r=>r.dispose());
  }
  sync();
  return {
    root,
    update(state, _intent){if(disposed)return;model.update(state);sync();},
    step(_t,dt,reduced=false){
      if(disposed||!visible())return false;
      still=!!reduced;
      if(!still&&!model.snapshot().stale&&Number.isFinite(dt))elapsed+=Math.max(0,Math.min(.25,dt))*1000;
      const moving=model.step(dt,still);sync();return moving;
    },
    get moving(){return visible()&&model.moving;},
    snapshot:model.snapshot,
    dispose
  };
}

// Renderer-facing adapter for Claude's Helper Hub contract. The same tested controller powers
// both interfaces; routes are supplied by the room navigator, not guessed here. Reversing that
// exact route makes a mid-arrival cancellation continuous even if a separate exit route exists.
export function createHelperCrew(options) {
  const seats=options.seats.map(s=>({id:s.id,parent:s.agent,position:s.at,y:0,seatedY:s.y,facing:s.facing,
    route:[s.from,...s.route]}));
  // Put each plate at the front of its own bank of laptops, inside the hub rug.
  // Raising the end anchors above child heads overlaps the parent's desk behind the hub.
  const overflow=Object.fromEntries(Object.entries(options.overflow||{}).map(([parent,p])=>{
    const bank=seats.filter(s=>s.parent===parent);
    return [parent,[bank.length?bank.reduce((sum,s)=>sum+s.position[0],0)/bank.length:p[0],.02,p[2]+.55]];
  }));
  const helpers=buildHelpers(options.T,{...options,seats,overflow});
  if(options.parent)options.parent.add(helpers.root);
  return {
    root:helpers.root,drawsOverflow:true,
    update(counts,ctx={}){
      const source=counts.counts||counts;
      helpers.update({running:parents.map(agent=>({agent,helpers:source[agent]})),
        agents:ctx.online||ctx.state?.agents,stale:ctx.stale===true||ctx.live===false,
        offline:ctx.state?.offline===true,connected:ctx.state?.connected});
      if(ctx.still||options.reduced?.())helpers.step(0,0,true);
    },
    step:helpers.step,
    walking:()=>helpers.moving,
    seated:()=>new Set(helpers.snapshot().seats.filter(s=>s.occupied).map(s=>s.id)),
    stats:helpers.snapshot,
    dispose:helpers.dispose
  };
}
