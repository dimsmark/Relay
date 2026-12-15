// The living studio: a pixel-textured 3D room rendered at low resolution and upscaled without smoothing.
// Characters, lights and screens follow the recorded task state that app.js passes to update().
import * as T from './three.module.js';
import {buildRoom, PPU, accent, texture, rng, canvas as pixelCanvas, rackPace, beaconFor, screenMode, helperCounts, hubOccupancy, overflowArt, nightFactor, shootingStar, trainAt, drawScreenArt, screenFrame} from './studio-room.js';
import * as life from './studio-life.js';
const {navigator, interpret, drawBubble, drawCat, ids} = life;
// The helper crew controller (studio-helpers.js) walks helper agents to the Helper Hub. It is loaded on its own,
// so the room still starts, with a built-in seated crew, if it is missing or fails; see createCrew() below.
const helperModule = import('./studio-helpers.js').catch(e => { console.warn('Studio helpers: using the built-in crew.', e?.message || e); return null; });
import {buildRestRoom} from './studio-rest-room.js';
import {buildLounge} from './studio-lounge.js';
import {buildWing,wingRooms,roomAt,wingDestination,canMoveAgent} from './studio-wings.js';
import {studioControls} from './studio-controls.js';

const RES_W = 432, RES_H = 144;               // 27 × 9 world units at 16 texels per unit
const VIEW_W = RES_W / PPU, VIEW_H = RES_H / PPU;
const BASE = {yaw: 0, pitch: .58, zoom: 1};

// saved: presentation state from capture() of an earlier room ({cam, requestedRoom}), so a restart keeps the view.
// onContext('lost' | 'restored') reports graphics-context changes; three.js itself restores its GPU resources.
// onFrame is called on every pass of the frame loop (used to check that a disposed room has really stopped).
export function createStudio({scene: host, people, drawPerson, onPick, hud, now = () => new Date(), saved = null, onContext = null, onFrame = null}) {
  // Everything this room adds to the page is registered here, so dispose() is complete, safe to call twice,
  // and also undoes a start that failed half-way.
  const abort = new AbortController(), signal = abort.signal, cleanups = [];
  let disposed = false;
  function dispose() {
    if (disposed) return; disposed = true; abort.abort();
    for (const fn of cleanups.splice(0).reverse()) { try { fn(); } catch (e) { console.warn('Studio cleanup:', e); } }
  }
  try {
  const renderer = new T.WebGLRenderer({antialias: false, powerPreference: 'low-power', preserveDrawingBuffer: false});
  // Release the GPU context too, so repeated restarts never pile up live WebGL contexts.
  cleanups.push(() => { renderer.dispose(); renderer.forceContextLoss(); });
  if (!renderer.getContext()) throw new Error('WebGL unavailable');
  renderer.setPixelRatio(1); renderer.setSize(RES_W, RES_H, false);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.BasicShadowMap;
  renderer.setClearColor('#151419');
  const view = renderer.domElement; view.className = 'room3d'; view.setAttribute('aria-hidden', 'true');
  const original = host.querySelector('#room');
  original?.replaceWith(view);
  // Put the flat scene's canvas back where the 3D canvas was.
  cleanups.push(() => { if (original && view.isConnected) view.replaceWith(original); else view.remove(); });
  host.dataset.render = '3d';

  const world = new T.Scene();
  cleanups.push(() => world.traverse(o => {
    o.geometry?.dispose();
    for (const m of [o.material].flat()) { if (!m) continue; for (const v of Object.values(m)) if (v?.isTexture) v.dispose(); m.dispose(); }
  }));
  const room = buildRoom(T); world.add(room.root);
  const rest=buildRestRoom(T), lounge=buildLounge(T);
  const openWing=async id=>{if(!host.closest('.center')){controls.say('Open '+(id==='gallery'?'Gallery':'Notebook')+' in Relay.');return;}if(document.fullscreenElement===host){try{await document.exitFullscreen();}catch{}}host.dispatchEvent(new CustomEvent('studio-open-panel',{detail:id==='gallery'?'gallery':'decisions'}));};
  const gallery=buildWing(T,'gallery',openWing),library=buildWing(T,'library',openWing);
  world.add(gallery.root,library.root);
  world.add(rest.root,lounge.root);room.spots.bed=rest.beds;room.spots.favourite=lounge.favourite;
  // Ambient lights illuminate the connected floor consistently in every room view.
  for(const light of [room.lights.ambient,room.lights.hemi])world.attach(light);
  for(const light of [...rest.root.children])if(light.isAmbientLight||light.isHemisphereLight)rest.root.remove(light);
  // The lounge and rest room animate themselves and offer clickable props (contract: docs/screenshots/studio-detail/
  // README.md): update(state, intent) on each state, step(t ms, dt s, still) per frame while shown (true = props
  // changed: a redraw, never the fast frame rate) and interactions [{id, label, meshes, onPick}]. All optional.
  const wings=[lounge,rest,gallery,library];
  const roomRoots={workshop:room.root,lounge:lounge.root,rest:rest.root,gallery:gallery.root,library:library.root};
  // Fixtures own their saved state. Room switches are convenient group controls.
  const fixtures=[];
  const register=(roomId,f)=>{f.room=roomId;f.key=roomId+'.'+f.id;fixtures.push(f);return f;};
  for(const f of room.fixtures)register('workshop',f);
  for(const f of rest.fixtures)register('rest',f);
  for(const [id,wing] of [['gallery',gallery],['library',library]])register(id,{id:'floor',label:wing.spec.name+' floor lamp',light:wing.lamp,meshes:[wing.shade],bulb:wing.bulb});
  function lamp(roomId,id,label,x,y,z,color,power=18,distance=16,existing=null){
    const root=roomRoots[roomId];
    const light=existing||new T.PointLight(color,power,distance,1);
    if(!existing){light.position.set(x,y,z);root.add(light);}
    const shade=new T.Mesh(new T.CylinderGeometry(.45,.7,.38,8),new T.MeshLambertMaterial({color}));
    shade.position.set(x,y+.1,z);root.add(shade);
    const stem=new T.Mesh(new T.BoxGeometry(.07,.7,.07),new T.MeshLambertMaterial({color:'#96846e'}));
    stem.position.set(x,y+.65,z);root.add(stem);
    return register(roomId,{id,label,light,meshes:[shade,stem]});
  }
  lamp('workshop','claude','Claude desk lamp',8.4,2.5,-2.6,'#f3ab81',18,16,room.lights.desk.claude);
  lamp('workshop','design','Design table lamp',0,2.8,-2.6,'#ffd9a0',18,16,room.lights.design);
  lamp('lounge','reading','Lounge reading light',-20,3.1,2,'#e7c59a',24,17);
  lamp('lounge','sofa','Lounge sofa light',-14.3,3.1,10,'#e7c59a',24,17);
  lamp('rest','ceiling','Bedroom ceiling light',24,3.3,9,'#d6c5ed',23,17);
  lamp('gallery','easel','Art room easel light',gallery.spec.x+3.6,2.8,18,'#d6b6ef',20,16);
  lamp('library','reading','Library reading light',library.spec.x+3.6,2.8,18,'#ead2a0',20,16);
  // A string is one electrical fixture; clicking any bulb switches the string.
  register('workshop',{id:'string',label:'Workshop string lights',meshes:room.bulbs.map(b=>b.mesh)});
  let roomDefaults={workshop:true,lounge:true,rest:true,gallery:true,library:true},savedFixtures={};
  try{const old=JSON.parse(localStorage.getItem('relay.studio.lights')||'null');for(const id of Object.keys(roomDefaults))if(typeof old?.[id]==='boolean')roomDefaults[id]=old[id];savedFixtures=JSON.parse(localStorage.getItem('relay.studio.fixtures')||'{}')||{};}catch{}
  const fixtureSettings=Object.fromEntries(fixtures.map(f=>[f.key,typeof savedFixtures[f.key]==='boolean'?savedFixtures[f.key]:roomDefaults[f.room]]));
  let lightSettings={...roomDefaults};
  // Clone shared materials before dimming bulbs, so a lamp switch never changes its furniture.
  for(const f of fixtures)for(const m of f.meshes){m.material=m.material.clone();m.userData.lamp=f.key;m.userData.lampColor=m.material.color.clone();}
  const unlitMaterials={};
  for(const [id,root] of Object.entries(roomRoots)){
    const set=new Set();root.traverse(o=>{if(o.material?.isMeshBasicMaterial&&!o.userData.lamp&&!o.material.transparent){set.add(o.material);}});
    unlitMaterials[id]=[...set].map(material=>({material,color:material.color.clone()}));
  }
  function paintFixtures(){
    for(const f of fixtures){const on=fixtureSettings[f.key];if(f.light)f.light.visible=on;if(f.bulb)f.bulb.visible=on;
      for(const m of f.meshes){
        if(f.id!=='string'||!on)m.material.color.copy(m.userData.lampColor).multiplyScalar(on?1:.23);
        if(m.material.emissive)m.material.emissive.copy(m.userData.lampColor).multiplyScalar(on ? .35 : 0);
      }
    }
  }
  function applyLights(){
    // Restore the string immediately too when reduced motion has paused its twinkle.
    if(fixtureSettings['workshop.string'])for(const b of room.bulbs)b.mesh.material.color.copy(b.base);
    for(const id of Object.keys(roomRoots)){
      const states=fixtures.filter(f=>f.room===id).map(f=>fixtureSettings[f.key]);
      lightSettings[id]=states.every(Boolean)?true:states.some(Boolean)?'mixed':false;
      for(const {material,color} of unlitMaterials[id])material.color.copy(color).multiplyScalar(states.some(Boolean)?1:.22);
    }
    paintFixtures();controls.lights(lightSettings);dirty=true;
  }
  function saveLights(){try{localStorage.setItem('relay.studio.fixtures',JSON.stringify(fixtureSettings));localStorage.setItem('relay.studio.lights',JSON.stringify(lightSettings));}catch{}}
  function toggleFixture(key){fixtureSettings[key]=!fixtureSettings[key];applyLights();saveLights();controls.say(fixtures.find(f=>f.key===key).label+(fixtureSettings[key]?' on.':' off.'));}
  function toggleLight(id){const group=fixtures.filter(f=>id==='all'||f.room===id),on=!group.every(f=>fixtureSettings[f.key]);for(const f of group)fixtureSettings[f.key]=on;applyLights();saveLights();controls.say('');}
  const controls=studioControls(host,{onLight:toggleLight,onVisit:id=>moveAgent(controls.selected,wingRooms[id].x,22,id),onOpen:openWing,onMoveChange:id=>{if(!id)for(const ac of Object.values(actors)){ac.manual=false;ac.idleUntil=0;}},visible:()=>!disposed&&!document.hidden&&host.offsetParent!==null});
  cleanups.push(()=>controls.dispose());
  // One camera and canvas draw the entire U. These transparent regions only provide
  // keyboard access and floor picking beside the conversation; they never render rooms.
  const center=host.closest('.center'), feed=center?.querySelector('.feedwrap');
  let connected=false, renderHeight=RES_H;
  const wingViews={};
  for(const [id,panel] of Object.entries(controls.panels)){
    const surface=panel.viewport;surface.tabIndex=0;surface.setAttribute('role','button');
    surface.setAttribute('aria-label',wingRooms[id].name+': click clear floor to walk, or press Enter to visit with the selected idle agent');
    surface.addEventListener('click',e=>pickWing(e,id),{signal});
    surface.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();moveAgent(controls.selected,wingRooms[id].x,22,id);}},{signal});
    wingViews[id]={panel:panel.panel,surface};
  }
  cleanups.push(()=>{center?.classList.remove('studio-connected');view.style.height='';});
  const nav = navigator(room.obstacles);
  const upperNav={};
  for(const [id,root] of [['lounge',lounge.root],['rest',rest.root]]){
    root.updateMatrixWorld(true);const obstacles=[];
    root.traverse(mesh=>{if(!mesh.geometry)return;const b=new T.Box3().setFromObject(mesh);if(b.max.y>.16&&b.min.y<1.4)obstacles.push([b.min.x,b.min.z,b.max.x,b.max.z]);});
    upperNav[id]=navigator(obstacles,{x0:id==='lounge'?-22.5:12,x1:id==='lounge'?-12:22.5,z0:-4,z1:16});
  }
  const upperPath=(a,b)=>upperNav[a[0]<0?'lounge':'rest'].path(a,b);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  /* Camera: fixed elevated orthographic view; fullscreen allows a limited orbit and zoom. */
  const camera = new T.OrthographicCamera(-VIEW_W / 2, VIEW_W / 2, VIEW_H / 2, -VIEW_H / 2, .1, 120);
  const cam = {...BASE, ...saved?.cam}, target = new T.Vector3(0, 1.75, .2);
  let selectedRoom='workshop', requestedRoom=saved?.requestedRoom ?? null;
  function fitCamera(){
    const width=host.clientWidth||432;
    const wide=width>=900;
    selectedRoom=requestedRoom==='all'&&!wide?'workshop':requestedRoom||(wide?'all':'workshop');
    connected=!!center&&document.body.classList.contains('studio-focus')&&center.clientWidth>=1100&&host.closest('.stage')?.dataset.view==='expanded'&&selectedRoom==='all'&&!document.fullscreenElement;
    center?.classList.toggle('studio-connected',connected);
    const height=host.clientHeight||144,ratio=width/height;
    hud.setRoomView(selectedRoom,wide);
    for(const [id,root] of Object.entries(roomRoots))root.visible=connected||id===selectedRoom||selectedRoom==='all'&&!wingRooms[id];
    renderHeight=connected?Math.max(height,feed.getBoundingClientRect().bottom-host.getBoundingClientRect().top):height;
    view.style.height=connected?renderHeight+'px':'';
    if(connected){
      Object.assign(cam,BASE,{pitch:.42});target.set(0,0,0);
      camera.left=-23.25;camera.right=23.25;camera.top=6.4;camera.bottom=6.4-renderHeight/width*46.5;
    }else{
      target.set(wingRooms[selectedRoom]?.x??(selectedRoom==='rest'?17.25:selectedRoom==='lounge'?-17.25:0),2.5,wingRooms[selectedRoom]?22:selectedRoom==='rest'||selectedRoom==='lounge'?6:.2);
      const minWidth=selectedRoom==='all'?46.5:selectedRoom==='workshop'?25.5:12,minHeight=wingRooms[selectedRoom]||selectedRoom==='rest'||selectedRoom==='lounge'?18:selectedRoom==='all'?13:10;
      const viewWidth=Math.max(minWidth,minHeight*ratio),viewHeight=viewWidth/ratio;
      camera.left=-viewWidth/2;camera.right=viewWidth/2;camera.top=viewHeight/2;camera.bottom=-viewHeight/2;
    }
    const pixels=Math.min(1440,Math.max(432,Math.round(width/2)));
    renderer.setSize(pixels,Math.round(pixels*renderHeight/width),false);placeCamera();controls.lights(lightSettings);
  }
  const roomChange=e=>{requestedRoom=e.detail;Object.assign(cam,BASE);fitCamera();};
  host.addEventListener('studio-room',roomChange,{signal});
  function placeCamera() {
    const d = 50;
    camera.position.set(target.x + Math.sin(cam.yaw) * Math.cos(cam.pitch) * d, target.y + Math.sin(cam.pitch) * d, target.z + Math.cos(cam.yaw) * Math.cos(cam.pitch) * d);
    camera.zoom = cam.zoom; camera.updateProjectionMatrix(); camera.lookAt(target);
    dirty = true;
  }

  /* Upright billboards: they turn to face the camera only around the vertical axis, so a character standing
     in front of a desk is always drawn in front of it (a fully camera-facing sprite leans back into the desk).
     The height is stretched by 1 / cos(pitch) so they look exactly as tall as a flat sprite would. */
  const billboards = [];
  function billboard(tex, w, h, floorRow = 0) {
    const g = new T.PlaneGeometry(1, 1); g.translate(0, .5 - floorRow / h, 0);
    const mesh = new T.Mesh(g, new T.MeshBasicMaterial({map: tex, alphaTest: .3, side: T.DoubleSide}));
    mesh.userData.size = [w / PPU, h / PPU]; billboards.push(mesh);
    return mesh;
  }
  function faceCamera() {
    const stretch = 1 / Math.cos(cam.pitch);
    for (const b of billboards) { b.rotation.y = cam.yaw; b.scale.set(b.userData.size[0], b.userData.size[1] * stretch, 1); }
  }
  // A one-texel rim in the agent's own light colour, so characters stand out from wood of similar tones.
  // The portrait's built-in translucent shadow is dropped here; a shadow on the floor replaces it.
  function rim(src, dst, color) {
    const w = src.width, h = src.height, W = w + 2, H = h + 2;
    if (dst.width !== W) { dst.width = W; dst.height = H; }
    const s = src.getContext('2d').getImageData(0, 0, w, h).data, g = dst.getContext('2d'), out = g.createImageData(W, H), o = out.data;
    const [cr, cg, cb] = [1, 3, 5].map(k => parseInt(color.slice(k, k + 2), 16));
    const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && s[(y * w + x) * 4 + 3] > 200;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const sx = x - 1, sy = y - 1, i = (y * W + x) * 4;
      if (solid(sx, sy)) { const j = (sy * w + sx) * 4; o[i] = s[j]; o[i + 1] = s[j + 1]; o[i + 2] = s[j + 2]; o[i + 3] = 255; }
      else if (solid(sx - 1, sy) || solid(sx + 1, sy) || solid(sx, sy - 1) || solid(sx, sy + 1)) { o[i] = cr; o[i + 1] = cg; o[i + 2] = cb; o[i + 3] = 255; }
    }
    g.putImageData(out, 0, 0);
  }
  const shadowGeo = new T.CircleGeometry(.4, 14); shadowGeo.scale(1, .42, 1); shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new T.MeshBasicMaterial({color: '#0b0812', transparent: true, opacity: .55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2});

  /* Characters drawn by the existing portrait renderer. */
  const actors = {};
  for (const id of ids) {
    const c = document.createElement('canvas'); c.getContext('2d', {willReadFrequently: true}); drawPerson(c, id);
    const out = document.createElement('canvas'); rim(c, out, people[id].color);
    const tex = texture(T, out);
    const sprite = billboard(tex, out.width, out.height, 1);
    const shadow = new T.Mesh(shadowGeo, shadowMat); shadow.renderOrder = 1;
    const bc = drawBubble(null, null), btex = texture(T, bc);
    const bubble = new T.Sprite(new T.SpriteMaterial({map: btex, alphaTest: .5, depthTest: false}));
    bubble.center.set(.5, 0); bubble.scale.set(13 / PPU, 11 / PPU, 1); bubble.renderOrder = 10; bubble.visible = false;
    const start = room.spots.desk[id];
    sprite.position.set(start[0], 0, start[1]); shadow.position.set(start[0], .012, start[1]);
    world.add(sprite, shadow, bubble);
    actors[id] = {id, c, out, tex, sprite, shadow, bubble, bc, btex, bubbleKind: null, x: start[0], z: start[1], ox: 0, oz: 0, path: [], goal: start, goalKey: '',
      facing: 1, walking: false, working: false, hop: 0, idleUntil: 0, poi: null, el: host.querySelector('.actor[data-agent="' + id + '"]')};
    room.pick[id].push(sprite);
    actors[id].el?.style.setProperty('--agent', people[id].color);
  }

  /* Helper (child) agents work at the Helper Hub (studio-room.js): a crew controller walks each one from its
     parent's side of the room to a laptop stool, has it type while its parent's task runs, and walks it back.
     Contract with studio-helpers.js, which exports createHelperCrew(options) -> crew:
       options: {T, parent (a Group inside the workshop: add every mesh/sprite here), seats, overflow, drawPerson,
                 people, accent, PPU, scale, billboard(texture, wPx, hPx, floorRow) -> upright Mesh the renderer
                 turns to the camera, release(mesh) (stop turning a removed billboard), texture(canvas), reduced()}
       seats[i]: {id:'codex-0', agent, index, at:[x,z], y, approach:[x,z], laptop:[x,y,z], from:[x,z],
                  route:[[x,z]… ending at 'at'], exit:[[x,z]… ending at 'from']}   (Codex's three first)
       crew.update(counts, ctx)  counts {codex:n, claude:n}; ctx {live, stale, online:{codex,claude}, still, state, intent}.
                                 Called only when one of those changes, so an unchanged update never restarts a walk.
       crew.step(t ms, dt s, still)   crew.walking() -> true only while a helper is walking (fast frame rate)
       crew.seated() -> seat ids with a helper sitting there (their laptops open)   crew.dispose()
       optional: crew.drawsOverflow (it draws its own "+N"), crew.stats().
     If the module is missing, lacks createHelperCrew or throws, a built-in crew seats helpers directly. */
  const hubGroup = new T.Group(); hubGroup.name = 'helper-hub'; room.root.add(hubGroup);
  const hubSeatList = room.hub.seats.map(seat => {
    const from = room.spots.near[seat.agent];
    return {...seat, from, route: [...nav.path(from, seat.approach), seat.at], exit: [seat.approach, ...nav.path(seat.approach, from)]};
  });
  const crewOptions = {T, parent: hubGroup, seats: hubSeatList, overflow: room.hub.overflow, drawPerson, people, accent, PPU, scale: .55,
    billboard: (tex, w, h, floorRow = 0) => billboard(tex, w, h, floorRow),
    release: mesh => { const i = billboards.indexOf(mesh); if (i >= 0) billboards.splice(i, 1); },
    texture: c => texture(T, c), reduced: () => reduced.matches};
  function builtInCrew(o) {
    const minis = o.seats.map(seat => {
      const c = document.createElement('canvas'); drawPerson(c, seat.agent, 0, false, true, 'sit');
      const tex = texture(T, c), sprite = o.billboard(tex, c.width * o.scale, c.height * o.scale, 1);
      sprite.position.set(seat.at[0], seat.y, seat.at[1]); sprite.visible = false; o.parent.add(sprite);
      return {seat, c, tex, sprite, key: ''};
    });
    let typing = {codex: true, claude: true};
    return {kind: 'built-in', drawsOverflow: false,
      update(counts, ctx) {
        const occ = hubOccupancy(counts);
        for (const id of ids) typing[id] = ctx.live && ctx.online[id];
        for (const m of minis) m.sprite.visible = m.seat.index < occ[m.seat.agent].seated;
      },
      step(t, dt, still) {
        for (const m of minis) {
          if (!m.sprite.visible) continue;
          const on = typing[m.seat.agent], f = still || !on ? 0 : Math.floor((t + m.seat.index * 250) / 610) % 2, key = f + ':' + on;
          if (m.key !== key) { m.key = key; drawPerson(m.c, m.seat.agent, f * 610, false, on, 'sit'); m.tex.needsUpdate = true; }
        }
      },
      walking: () => false,
      seated: () => new Set(minis.filter(m => m.sprite.visible).map(m => m.seat.id)),
      dispose() { for (const m of minis) { o.release(m.sprite); m.sprite.removeFromParent(); m.sprite.geometry.dispose(); m.sprite.material.dispose(); m.tex.dispose(); } }};
  }
  // Adapts the controller to what the renderer calls, tolerating small differences in how it reports state.
  function adoptCrew(made) {
    if (!made || typeof made.update !== 'function') return null;
    if (made.root?.isObject3D && !made.root.parent) hubGroup.add(made.root);
    const flag = k => { const v = made[k]; return typeof v === 'function' ? !!v.call(made) : !!v; };
    return {kind: 'studio-helpers', drawsOverflow: !!made.drawsOverflow,
      update: (counts, ctx) => made.update({...counts, counts: {...counts}, running: inputState.running || [], live: ctx.live}, ctx),
      step: (t, dt, still) => made.step?.(t, dt, still),
      walking: () => ['walking', 'moving', 'isWalking'].some(k => k in made && flag(k)),
      seated: () => {
        const s = made.seated?.() ?? made.occupied?.();
        if (s == null) return null;
        if (s instanceof Set || Array.isArray(s)) return new Set([...s].map(v => typeof v === 'string' ? v : v?.seat?.id ?? v?.seatId ?? v?.id).filter(v => typeof v === 'string'));
        return new Set(hubSeatList.filter(seat => seat.index < Math.min(3, Number(s[seat.agent]) || 0)).map(seat => seat.id));
      },
      stats: () => made.stats?.(),
      dispose: () => made.dispose?.()};
  }
  let crew = null, crewKey = '', crewCtx = {counts: {codex: 0, claude: 0}, live: true, online: {codex: true, claude: true}}, crewFailed = false;
  function guard(fn) {
    try { return fn(); } catch (e) {
      if (crew?.kind !== 'built-in' && !crewFailed) {
        crewFailed = true; console.warn('Studio helpers failed; using the built-in crew.', e);
        try { crew?.dispose(); } catch {}
        crew = builtInCrew(crewOptions); crewKey = ''; syncCrew();
      } else console.warn('Studio helpers:', e);
      return null;
    }
  }
  function syncCrew() {
    const counts = helperCounts(inputState.running);
    const stale = !!host.closest('.disconnected') || document.body.classList.contains('disconnected');
    const online = {codex: inputState.agents?.codex !== false, claude: inputState.agents?.claude !== false};
    crewCtx = {counts, live: !stale, stale, online, still: reduced.matches, state: inputState, intent};
    const key = JSON.stringify([counts, stale, online, reduced.matches]);
    if (!crew || key === crewKey) return;
    crewKey = key;
    guard(() => crew.update(counts, crewCtx));
    const occ = hubOccupancy(counts);
    for (const id of ids) { const o = overflowSigns[id], n = occ[id].overflow; o.sprite.visible = n > 0 && !crew.drawsOverflow; if (n > 0 && o.n !== n) drawMore(o, n); o.n = n; }
  }
  helperModule.then(mod => {
    if (disposed) return;
    let made = null;
    const make = mod && (mod.createHelperCrew || mod.createHelpers || mod.default);
    if (typeof make === 'function') { try { made = make(crewOptions); } catch (e) { console.warn('Studio helpers: using the built-in crew.', e); } }
    crew = adoptCrew(made) || builtInCrew(crewOptions); crewKey = ''; syncCrew(); dirty = true;
  });
  cleanups.push(() => { try { crew?.dispose(); } catch {} crew = null; });
  // "+N" signs at the ends of the table for helpers beyond the three stools per parent.
  const overflowSigns = {};
  for (const id of ids) {
    const more = pixelCanvas(13, 7), tex = texture(T, more.c), sprite = billboard(tex, 13 * .7, 7 * .7);
    const [x, y, z] = room.hub.overflow[id]; sprite.position.set(x, y, z); sprite.visible = false; hubGroup.add(sprite);
    overflowSigns[id] = {more, tex, sprite, n: 0};
  }
  // The sign grows with the number of digits. three.js keeps a texture's GPU storage at its first size, so a
  // wider sign gets a fresh canvas and texture (the old one is released) and the plane widens to match.
  function drawMore(o,n){
    const art=overflowArt(n);
    if(o.more.c.width!==art.w){
      o.tex.dispose();o.more=pixelCanvas(art.w,art.h);o.tex=texture(T,o.more.c);
      o.sprite.material.map=o.tex;o.sprite.material.needsUpdate=true;
      o.sprite.userData.size=[art.w*.7/PPU,art.h*.7/PPU];
    }
    const {px,g}=o.more;g.clearRect(0,0,art.w,art.h);
    for(const r of art.rects)px(...r);
    o.tex.needsUpdate=true;
  }
  // Laptops follow the stools: open while a helper sits there (screen lit, logo flickering while it types,
  // dimmed when Relay's status is stale or the parent is offline), closed and charging on the dock otherwise.
  function hubStep(t, dt, still) {
    let seated = crew ? guard(() => crew.seated()) : null;
    if (!seated) { const occ = hubOccupancy(crewCtx.counts); seated = new Set(hubSeatList.filter(s => s.index < occ[s.agent].seated).map(s => s.id)); }
    room.hub.laptops.forEach((lap, i) => {
      const on = seated.has(lap.seat.id), typing = on && crewCtx.live && crewCtx.online[lap.seat.agent];
      const goal = on ? 1 : 0;
      lap.open = still ? goal : lap.open + (goal - lap.open) * Math.min(1, dt * 6);
      if (Math.abs(goal - lap.open) < .03) lap.open = goal;
      lap.lid.rotation.x = lap.open * 1.85; lap.screenMesh.visible = lap.open > .1;
      const mode = !on ? 'closed' : typing ? 'typing' + (still ? 0 : Math.floor(t / 300 + lap.seat.index * 1.7) % 3) : 'open';
      if (mode === lap.mode) return;
      lap.mode = mode;
      lap.logoMat.color.set(on ? lap.accent : '#5a5e6e').multiplyScalar(mode === 'open' ? .5 : mode.endsWith('2') ? .75 : 1);
      lap.screenMat.color.set(!on ? '#12111a' : typing ? '#cfe9ff' : '#3a4a5a');
      room.hub.leds[i].color.set(on ? '#2f3a32' : '#7dff9a');
    });
  }

  /* The cat (it sleeps on top of the beanbag, whose highest point is y ≈ .745) */
  const catCanvas = document.createElement('canvas'); drawCat(catCanvas, 'sleep', 0);
  const catTex = texture(T, catCanvas);
  const catSprite = billboard(catTex, 14, 10);
  const CAT_BED = .74;
  const cat = {x: -9.55, z: 2.6, y: CAT_BED, home: [-9.55, 2.6], pose: 'sleep', path: [], until: 0, facing: 1};
  catSprite.position.set(cat.x, cat.y, cat.z); world.add(catSprite);
  const catButton=document.createElement('button');catButton.type='button';catButton.className='studio-cat';catButton.textContent='Pet cat';host.append(catButton);
  cleanups.push(()=>catButton.remove());
  function petCat(){controls.audio.play('purr');cat.pose='pet';cat.path=[];cat.until=performance.now()+2400;catButton.textContent='Purr ♥';drawCat(catCanvas,'pet',0);catTex.needsUpdate=true;dirty=true;}
  catButton.onclick=petCat;
  // Room titles are page text over the painted boards, so they stay sharp at any scale (like the name tags).
  const signs=[...rest.signs,...lounge.signs,room.hub.sign].map(sign=>{const el=document.createElement('div');el.className='studio-sign';el.textContent=sign.text;el.setAttribute('aria-hidden','true');host.append(el);return {...sign,el};});
  cleanups.push(()=>{for(const sign of signs)sign.el.remove();});
  const tooltip=document.createElement('div');tooltip.className='studio-tooltip';tooltip.hidden=true;host.append(tooltip);
  cleanups.push(()=>tooltip.remove());

  /* Particles: steam, dust in the window light, confetti, the handoff document */
  function points(count, color, size, opacity) {
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(new Float32Array(count * 3), 3));
    const m = new T.PointsMaterial({color, size, sizeAttenuation: false, transparent: true, opacity, depthWrite: false});
    const p = new T.Points(g, m); p.frustumCulled = false; world.add(p); return p;
  }
  const r = rng(99);
  const steam = points(room.steam.length * 5, '#e9e4f4', 1, .55), steamSeeds = Array.from({length: room.steam.length * 5}, () => r());
  const dust = points(36, '#d9dcff', 1, .5), dustSeeds = Array.from({length: 36}, () => [r(), r(), r()]);
  const confetti = points(60, '#ffffff', 2, 1);
  confetti.geometry.setAttribute('color', new T.Float32BufferAttribute(new Float32Array(180), 3)); confetti.material.vertexColors = true; confetti.visible = false;
  const confettiState = Array.from({length: 60}, () => ({}));
  const paperTex = texture(T, room.paper);
  const paper = new T.Sprite(new T.SpriteMaterial({map: paperTex, alphaTest: .5})); paper.scale.set(5 / PPU, 6 / PPU, 1); paper.visible = false; world.add(paper);
  let handoff = null, celebrate = 0;

  /* State from app.js */
  let intent = interpret({}), inputState = {}, lastStage = '', lastActive = null, boardState = null, dirty = true;
  let beaconState = null, pace = rackPace({}), lastT = 0, fireworks = 0;
  // Drops the handoff and confetti, playing or about to play. Used when what the room last saw is out of date.
  function quiet() {
    handoff = null; paper.visible = false; hud.handoff.hidden = true;
    celebrate = 0; confetti.visible = false;
  }
  // resumed: this state follows a long gap (a lost connection or graphics context, or a new room). Positions,
  // bubbles and the comparison baseline update, but a handoff or finish seen only now is history: no animation.
  function update(input, {resumed = false} = {}) {
    inputState = input || {};
    intent = interpret(input || {});
    controls.update(id=>canMoveAgent(inputState,intent,id));
    if (resumed) quiet();
    const a = input?.active, key = a ? (a.id + ':' + a.step) : '';
    if (key !== lastStage) {
      if (!resumed && a && lastActive && lastActive.agent !== a.agent && !reduced.matches) {
        const from = actors[lastActive.agent], to = actors[a.agent];
        if(from && to && lastActive.root === (a.root ?? a.id)) {
          handoff = {t: 0, from: [from.x, 1.2, from.z], to};
          hud.handoff.textContent = people[lastActive.agent].name + ' → ' + people[a.agent].name + ' · ' + (input.stages?.[a.step]?.stage || a.phase || 'Next stage');
          hud.handoff.hidden = false;
        }
      }
      if (!resumed && !a && lastActive && input?.latest?.id === lastActive.id && input.latest.state === 'done' && !reduced.matches) startCelebration();
      lastStage = key;
    }
    lastActive = a ? {id: a.id, root:a.root??a.id, agent: a.agent} : null;
    if(!a) { handoff = null; paper.visible = false; hud.handoff.hidden = true; }
    boardState = intent.board;
    for (const id of ids) {
      const want = intent.agents[id], ac = actors[id];
      ac.working = want.working; setBubble(ac, want.bubble);
      if (want.place === 'desk') setGoal(ac, room.spots.desk[id]);
      else if (want.place === 'seat') setGoal(ac, room.spots.seat[id]);
      else if (want.place === 'front') setGoal(ac, room.spots.front[id]);
      else if (want.place === 'bed') setGoal(ac, room.spots.bed[id]);
      else if (ac.mode !== 'free') { ac.idleUntil = 0; ac.freeSince = performance.now(); }
      // Real work (any other place) ends an idle activity at once; while still free, the arrived activity stays.
      if (want.place !== 'free') { ac.activity = null; ac.freeSince = null; ac.manual=false; }
      else if (ac.activity?.arrived) want.activity = ac.activity.name;
      ac.mode = want.place;
      if (reduced.matches) snap(ac);
    }
    const queueCount=input.waiting?.length||0;
    while(room.sheets.length<queueCount){const sheet=room.sheets[0].clone();room.tray.add(sheet);sheet.userData.kind='queue';room.sheets.push(sheet);pickables.push(sheet);}
    room.sheets.forEach((sheet,i)=>{sheet.visible=i<queueCount;sheet.position.y=.089+i*Math.min(.024,.9/Math.max(1,queueCount));});
    for(const k of Object.keys(room.screens)) drawScreen(k,k==='claude2'?'claude':k,lastT);
    syncCrew(); beaconState=beaconFor(inputState); pace=rackPace(inputState);
    for(const w of wings){try{w.update?.(inputState,intent);}catch(e){console.warn('Studio room update:',e);}}
    drawBoard(); dirty = true;
  }
  function setGoal(ac, spot) {
    const k = spot.join(',');
    if (k === ac.goalKey) return;
    ac.goalKey = k; ac.goal = spot;
    ac.path = route([ac.x, ac.z], spot);
  }
  // Both upper rooms route around their furniture; lower wings use their central doorway and aisle.
  function route([x, z], spot) {
    // Lower wings enter through the central doorway; furniture stays beside the aisle.
    if(z>16||spot[1]>16){
      const fromRoom=roomAt(x,z),toRoom=roomAt(...spot),fromWing=wingRooms[fromRoom],toWing=wingRooms[toRoom];
      if(fromWing&&fromRoom===toRoom)return [[fromWing.x,z],[fromWing.x,spot[1]],spot];
      const start=fromWing?[fromWing.x,14]:[x,z],end=toWing?[toWing.x,14]:spot;
      return [...(fromWing?[[fromWing.x,z],[fromWing.x,17],start]:[]),...route(start,end),...(toWing?[[toWing.x,17],[toWing.x,spot[1]],spot]:[])];
    }
    const wing=x=>x>12?1:x<-12?-1:0,from=wing(x),to=wing(spot[0]);
    const door=side=>[side*11.2,2],entry=side=>[side*12.8,2];
    if(from===to)return to?upperPath([x,z],spot):nav.path([x,z],spot);
    const start=from?door(from):[x,z],end=to?door(to):spot;
    return [...(from?[...upperPath([x,z],entry(from)),start]:[]),...nav.path(start,end),...(to?[entry(to),...upperPath(entry(to),spot)]:[])];
  }
  function snap(ac) { ac.x = ac.goal[0]; ac.z = ac.goal[1]; ac.path = []; }
  function setBubble(ac, kind) {
    if (ac.bubbleKind === kind) return;
    ac.bubbleKind = kind; ac.bubble.visible = !!kind; drawBubble(ac.bc, kind, 3); ac.btex.needsUpdate = true;
  }
  function startCelebration() {
    celebrate = 2.6; confetti.visible = true; room.detail.bell.ring.t = 1.6; fireworks = 4;
    const cols = [accent.codex, accent.claude, '#8fd4b7', '#f3c26b'].map(c => new T.Color(c));
    const colors = confetti.geometry.attributes.color;
    confettiState.forEach((p, i) => {
      Object.assign(p, {x: (r() - .5) * 2, y: 2.4 + r(), z: 1.2 + (r() - .5) * 1.4, vx: (r() - .5) * 2.2, vy: 1.5 + r() * 2, vz: (r() - .5) * 1.2});
      const c = cols[i % cols.length]; colors.setXYZ(i, c.r, c.g, c.b);
    });
    colors.needsUpdate = true;
  }

  /* Idle life: characters wander between points of interest, never to the same spot. After a while idle they
     take up a clubhouse activity (studio-life.js chooseIdleActivity: arcade, aquarium, watering, coffee…);
     its pose and the room's reaction (the lounge's coffee machine) start only on arrival. */
  function wingsUpdate() { for (const w of wings) { try { w.update?.(inputState, intent); } catch (e) { console.warn('Studio room update:', e); } } }
  function leaveActivity(ac) {
    const was = ac.activity?.arrived; ac.activity = null;
    if (was && intent.agents[ac.id]) { delete intent.agents[ac.id].activity; wingsUpdate(); }
  }
  function idleStep(ac, t) {
    if(ac.manual)return;
    if (ac.activity && !ac.activity.arrived && !ac.path.length) {
      ac.activity.arrived = true; if (ac.activity.facing) ac.facing = ac.activity.facing < 0 ? -1 : 1;
      if (intent.agents[ac.id]) intent.agents[ac.id].activity = ac.activity.name;
      wingsUpdate();
    }
    if (t < ac.idleUntil || ac.path.length) return;
    let pick = null;
    try { pick = life.chooseIdleActivity?.(inputState, intent, ac.id, t - (ac.freeSince ?? t)) || null; } catch (e) { pick = null; }
    if (pick && Array.isArray(pick.spot) && pick.activity !== ac.activity?.name) {
      leaveActivity(ac); ac.poi = null;
      ac.activity = {name: pick.activity, pose: pick.pose, facing: pick.facing, arrived: false};
      setGoal(ac, pick.spot); ac.idleUntil = t + (Number(pick.holdMs) || 30000); return;
    }
    if (pick && pick.activity === ac.activity?.name) { ac.idleUntil = t + 2000; return; }
    leaveActivity(ac);
    const atDesk = Math.hypot(ac.x - room.spots.desk[ac.id][0], ac.z - room.spots.desk[ac.id][1]) < .3;
    if (atDesk) {
      ac.poi = ac.id;
      setGoal(ac, room.spots.favourite[ac.id]); ac.idleUntil = t + 18000 + r() * 10000;
    } else {
      ac.poi = null; setGoal(ac, room.spots.desk[ac.id]); ac.idleUntil = t + 7000 + r() * 12000;
    }
  }
  /* Walking characters step sideways around each other instead of passing through. This is a visual offset
     only: the route itself (and where they end up) is unchanged, and the offset eases back to zero. */
  const NEAR = 1.2, MAX_STEP = .38;
  function sidestep(dt, still) {
    const list = Object.values(actors);
    for (const ac of list) {
      let tx = 0, tz = 0;
      if (!still && ac.walking && ac.path.length) {
        const [gx, gz] = ac.path[0], len = Math.hypot(gx - ac.x, gz - ac.z) || 1, px = -(gz - ac.z) / len, pz = (gx - ac.x) / len;
        for (const o of list) {
          if (o === ac) continue;
          const dx = ac.x - o.x, dz = ac.z - o.z, d = Math.hypot(dx, dz);
          if (d >= NEAR) continue;
          // Pick the side away from the other character. Head-on, that is undecided, so break the tie in world terms
          // (by a fixed character order) so the two walkers always part in opposite directions.
          const across = dx * px + dz * pz;
          const side = Math.abs(across) > .05 ? Math.sign(across) : (ids.indexOf(ac.id) < ids.indexOf(o.id) ? 1 : -1) * (Math.sign(pz) || Math.sign(px) || 1);
          const push = (NEAR - d) / NEAR * MAX_STEP * (o.walking ? 1 : 1.4);
          tx += px * side * push; tz += pz * side * push;
        }
      }
      const m = Math.hypot(tx, tz); if (m > MAX_STEP) { tx *= MAX_STEP / m; tz *= MAX_STEP / m; }
      const k = still ? 1 : Math.min(1, dt * 9);
      ac.ox += (tx - ac.ox) * k; ac.oz += (tz - ac.oz) * k;
    }
  }
  function walk(obj, dt, speed) {
    if (!obj.path.length) return false;
    const [gx, gz] = obj.path[0], dx = gx - obj.x, dz = gz - obj.z, d = Math.hypot(dx, dz), stepLen = speed * dt;
    if (Math.abs(dx) > .02) obj.facing = dx < 0 ? -1 : 1;
    if (d <= stepLen) { obj.x = gx; obj.z = gz; obj.path.shift(); }
    else { obj.x += dx / d * stepLen; obj.z += dz / d * stepLen; }
    return true;
  }

  /* Dynamic textures */
  const hourNow = () => { const d = now(); return d.getHours() + d.getMinutes() / 60; };
  const skyKeys = [ // hour, sky top, horizon, light colour, light intensity, star alpha
    [0, '#15132e', '#2e2550', '#7f8fe8', .9, 1], [5, '#1f1d44', '#5a3f6e', '#9a8fe0', 1, .7], [6.5, '#4a4f8a', '#f0a37f', '#ffc49a', 1.4, .1],
    [8, '#6c9cd6', '#bcd8ee', '#fff1d8', 2, 0], [16.5, '#6a98d0', '#c6dcec', '#fff0d0', 2, 0], [18.5, '#3d3878', '#f39a6c', '#ffae72', 1.6, .1],
    [20, '#25204c', '#704a7a', '#a090e8', 1.1, .6], [24, '#15132e', '#2e2550', '#7f8fe8', .9, 1]];
  const lerpC = (a, b, k) => '#' + new T.Color(a).lerp(new T.Color(b), k).getHexString();
  function skyAt(h) {
    let i = 0; while (h > skyKeys[i + 1][0]) i++;
    const a = skyKeys[i], b = skyKeys[i + 1], k = (h - a[0]) / (b[0] - a[0]);
    return {top: lerpC(a[1], b[1], k), low: lerpC(a[2], b[2], k), light: lerpC(a[3], b[3], k), power: a[4] + (b[4] - a[4]) * k, stars: a[5] + (b[5] - a[5]) * k};
  }
  const skyline = (() => { const rr = rng(8), out = []; let x = 0; while (x < 140) { const w = 5 + Math.floor(rr() * 8), h = 5 + Math.floor(rr() * 12); out.push([x, w, h, Math.floor(rr() * 1000)]); x += w + Math.floor(rr() * 2); } return out; })();
  const starField = (() => { const rr = rng(4); return Array.from({length: 40}, () => [Math.floor(rr() * 140), Math.floor(rr() * 20), rr()]); })();
  function drawSky(t) {
    const h = hourNow(), sky = skyAt(h), dusk = nightFactor(h), star = t && sky.stars > .4 ? shootingStar(t) : null, train = t ? trainAt(t) : null;
    for (const w of room.windows) {
      const {g, px} = w.canvas, o = w.offset;
      for (let y = 0; y < 32; y++) px(0, y, 38, 1, lerpC(sky.top, sky.low, Math.min(1, y / 28)));
      if (sky.stars > .05) for (const [sx, sy, ph] of starField) {
        const x = sx - o; if (x < 0 || x >= 38) continue;
        if (Math.sin(t / 900 + ph * 30) > -.3) { g.globalAlpha = sky.stars * (.5 + ph * .5); px(x, sy, 1, 1, '#ffffff'); g.globalAlpha = 1; }
      }
      const night = h < 6 || h > 19.5, arc = night ? ((h + 24 - 19.5) % 24) / 10.5 : (h - 6) / 13.5;
      const bx = Math.round(arc * 90) - o, by = Math.round(18 - Math.sin(arc * Math.PI) * 14);
      if (bx > -6 && bx < 44) {
        if (night) { px(bx - 2, by - 3, 5, 6, '#f4f0d8'); px(bx - 3, by - 2, 7, 4, '#f4f0d8'); px(bx, by - 2, 3, 4, sky.top); px(bx + 1, by - 3, 2, 6, sky.top); }
        else { px(bx - 3, by - 3, 7, 7, '#ffe9a8'); px(bx - 4, by - 2, 9, 5, '#ffe9a8'); px(bx - 2, by - 2, 5, 5, '#fff6d0'); }
      }
      const cloud = h > 7 && h < 18 ? '#f4f6ff' : lerpC(sky.low, '#ffffff', .25);
      for (let k = 0; k < 4; k++) {
        const cx = Math.round(((t / 1000) * (1.2 + k * .35) + k * 41) % 150) - 20 - o, cy = 3 + k * 4;
        if (cx < -16 || cx > 40) continue;
        px(cx, cy, 12, 2, cloud); px(cx + 2, cy - 1, 7, 1, cloud); px(cx + 3, cy - 2, 4, 1, cloud); px(cx - 2, cy + 1, 15, 1, cloud);
      }
      if (star) for (let k = 0; k < 5; k++) { // a shooting star: a short fading streak
        const sx = star.x + star.dir * Math.round(star.k * 16 - k) - o, sy = star.y + Math.round(star.k * 8) - Math.round(k / 2);
        if (sx >= 0 && sx < 38) { g.globalAlpha = (1 - k / 5) * sky.stars; px(sx, sy, 1, 1, '#ffffff'); g.globalAlpha = 1; }
      }
      if (fireworks > 0 && dusk > .3) for (let b = 0; b < 3; b++) { // finish fireworks, only when it is dark outside
        const life = (4 - fireworks + b * .6) % 1.8 / 1.8, fx = 6 + ((b * 29 + (o ? 13 : 0)) % 26), fy = 8 + b * 3, rad = Math.round(life * 7);
        const col = [accent.codex, accent.claude, '#8fd4b7'][b];
        for (let a = 0; a < 8; a++) px(fx + Math.round(Math.cos(a * Math.PI / 4) * rad), fy + Math.round(Math.sin(a * Math.PI / 4) * rad), 1, 1, col);
      }
      const bld = night ? '#1a1630' : h > 17 ? '#3a2c52' : '#4a5a82', lit = night || h > 18 || h < 7;
      for (const [bx2, bw, bh, seed] of skyline) {
        const x = bx2 - o; if (x + bw < 0 || x > 38) continue;
        px(x, 32 - bh, bw, bh, bld);
        if (seed % 3 === 0) { // rooftop antenna; its light blinks after dark
          const ax = x + Math.floor(bw / 2); if (ax >= 0 && ax < 38) { px(ax, 32 - bh - 3, 1, 3, bld); if (lit && Math.floor((t + seed * 97) / 1000) % 2) px(ax, 32 - bh - 4, 1, 1, '#ff6a5a'); }
        }
        if (lit) for (let wy = 32 - bh + 2; wy < 31; wy += 3) for (let wx = x + 1; wx < x + bw - 1; wx += 2) {
          const on = ((seed + wx * 7 + wy * 13 + Math.floor(t / 7000)) % 11) < 3;
          if (on && wx >= 0 && wx < 38) px(wx, wy, 1, 1, '#f3d27a');
        }
      }
      // The elevated line: rails always, a train now and then (lit windows after dark).
      px(0, 27, 38, 1, dusk > .5 ? '#2a2440' : '#55607a');
      if (train !== null) for (let k = 0; k < 30; k++) {
        const x = train - o + k; if (x < 0 || x >= 38) continue;
        px(x, 25, 1, 2, k % 10 === 9 ? '#2a2233' : '#c8553d');
        if (k % 10 > 1 && k % 10 < 8 && k % 2) px(x, 25, 1, 1, lit ? '#ffe6a8' : '#9fc3e0');
      }
      w.texture.needsUpdate = true;
    }
    room.lights.sky.color.set(sky.light); room.lights.sky.intensity = sky.power * .16;
    room.lights.ambient.intensity = .12 + sky.power * .06; room.lights.hemi.intensity = .12 + sky.power * .04;
    room.shaftMat.color.set(sky.light); room.shaftMat.opacity = .015 + sky.power * .015;
    // Evenings: the lilac floor lamp and the table lamp warm up as the daylight goes.
    room.lights.lamp.intensity = 5 + dusk * 3; nightGlow = dusk;
  }
  let nightGlow = 0;
  function drawScreen(key, agent, t) {
    const s = room.screens[key]; if (!s) return;
    const {px,g} = s.canvas, w = s.w, h = s.h, want = intent.agents[agent];
    const mode = screenMode(inputState, want, agent), online = mode !== 'off';
    const activity = inputState.activity?.[agent] || {};
    const stage = !online ? 'Offline' : mode === 'rest' ? 'Resting' : mode === 'ask' ? 'Needs you' : activity.stage || (want?.working ? 'Working' : 'Ready');
    const file = activity.file || '';
    const signature = mode + ':' + stage + ':' + file + ':' + screenFrame(mode, t);
    if(s.signature===signature)return; s.signature=signature;
    const bg = !online ? '#0c0b10' : key.startsWith('claude') ? '#2a1a14' : '#1d1736';
    px(0, 0, w, h, bg);
    if (online) {
      g.fillStyle=accent[agent]; g.font='bold 21px monospace';g.fillText(stage.slice(0,14),9,29);
      if (file) { g.font='13px monospace';g.fillStyle='#ddd4e7';g.fillText(file.split(/[\\/]/).at(-1).slice(-22),9,108); }
      px(9,34,w-18,2,accent[agent]+'80');
    }
    drawScreenArt(px, {mode, t, color: accent[agent], w, seed: key === 'claude2' ? 3 : agent === 'codex' ? 1 : 2});
    s.texture.needsUpdate = true;
  }
  function drawBoard() {
    const {g, px} = room.board.canvas, rr = rng(5);
    px(0, 0, 42, 22, '#5d4030'); px(1, 1, 40, 20, '#9a7148');
    for (let i = 0; i < 70; i++) px(1 + Math.floor(rr() * 40), 1 + Math.floor(rr() * 20), 1, 1, rr() > .5 ? '#86603c' : '#a97f55');
    const b = boardState;
    if (b?.notes) b.notes.forEach((agent, i) => {
      const x = 3 + (i % 6) * 6.3, y = 3 + Math.floor(i / 6) * 9, cur = i === b.current;
      const status=inputState.stages?.[i]?.status;
      g.globalAlpha=status==='waiting'?.35:status==='skipped'?.5:1;
      px(Math.round(x) + 1, y + 1, 5, 6, '#4b3424'); px(Math.round(x), y, 5, 6, accent[agent] || '#d9d2e6');
      px(Math.round(x) + 1, y + 2, 3, 1, '#ffffff80'); px(Math.round(x) + 1, y + 4, 2, 1, '#ffffff80');
      px(Math.round(x) + 2, y, 1, 1, cur ? '#ffffff' : '#e8706a');
      if (cur) { g.strokeStyle = '#ffffff'; g.lineWidth = 1; g.strokeRect(Math.round(x) - .5, y - .5, 6, 7); }
      g.globalAlpha=1;
    });
    else { px(5, 5, 9, 7, '#efe6f4'); px(6, 7, 6, 1, '#b9addf'); px(6, 9, 4, 1, '#b9addf'); px(27, 9, 8, 8, '#f3e3a0'); px(28, 11, 5, 1, '#c9a84a'); }
    const end = b?.end;
    if (end === 'done') { px(33, 12, 1, 1, '#3f9a6b'); px(34, 13, 1, 1, '#3f9a6b'); px(35, 14, 1, 1, '#3f9a6b'); for (let k = 0; k < 4; k++) px(36 + k, 13 - k, 1, 1, '#3f9a6b'); }
    if (end === 'blocked' || end === 'failed') for (let k = 0; k < 5; k++) { px(34 + k, 11 + k, 1, 1, '#e5534b'); px(38 - k, 11 + k, 1, 1, '#e5534b'); }
    if (end === 'paused') { px(34, 11, 2, 6, '#7d6bd0'); px(37, 11, 2, 6, '#7d6bd0'); }
    room.board.texture.needsUpdate = true;
  }
  function drawClock() {
    const {g, px} = room.clock.canvas, d = now();
    g.clearRect(0, 0, 12, 12);
    px(3, 0, 6, 12, '#4a3a52'); px(0, 3, 12, 6, '#4a3a52'); px(1, 1, 10, 10, '#4a3a52');
    px(3, 1, 6, 10, '#f2ead8'); px(1, 3, 10, 6, '#f2ead8'); px(2, 2, 8, 8, '#f2ead8');
    const hand = (ang, len, c) => { for (let k = 0; k <= len; k += .5) px(Math.round(5.5 + Math.sin(ang) * k - .5), Math.round(5.5 - Math.cos(ang) * k - .5), 1, 1, c); };
    hand((d.getHours() % 12 + d.getMinutes() / 60) / 12 * Math.PI * 2, 2.5, '#2a2338');
    hand(d.getMinutes() / 60 * Math.PI * 2, 3.8, '#7770c5');
    room.clock.texture.needsUpdate = true;
  }

  /* Name tags follow the characters (HTML stays crisp and keyboard reachable). */
  const v = new T.Vector3();
  function placeTags() {
    if(handoff){v.copy(paper.position).project(camera);hud.handoff.style.left=((v.x+1)/2*100)+'%';hud.handoff.style.top=((1-v.y)/2*renderHeight/host.clientHeight*100-9)+'%';hud.handoff.style.bottom='auto';}
    // Room titles sit on their boards; the font follows the board's size on screen.
    for (const sign of signs) {
      sign.el.hidden=selectedRoom!=='all'&&selectedRoom!==sign.room;
      if(sign.el.hidden)continue;
      const [x,y,z]=sign.at;
      v.set(x-sign.width/2,y,z).project(camera);const l=v.x;v.set(x+sign.width/2,y,z).project(camera);
      // The icon fills the left quarter of the board; the title is centred in the rest and sized to fit it.
      const px=(v.x-l)/2*host.clientWidth, cx=((l+(v.x-l)*.61)+1)/2*100, cy=(1-v.y)/2*renderHeight/host.clientHeight*100;
      const font=Math.max(8,Math.min(20,px*.7/(.68*sign.text.length))).toFixed(1)+'px';
      if(sign.el.style.fontSize!==font)sign.el.style.fontSize=font;
      sign.el.style.left=cx.toFixed(2)+'%';sign.el.style.top=cy.toFixed(2)+'%';
    }
    for (const ac of Object.values(actors)) {
      if (!ac.el) continue;
      const actorRoom=roomAt(ac.x,ac.z);
      ac.el.hidden=selectedRoom!==actorRoom&&!(selectedRoom==='all'&&(connected||!wingRooms[actorRoom]));
      ac.sprite.visible=!ac.el.hidden;ac.bubble.visible=!ac.el.hidden&&!!ac.bubbleKind;
      ac.shadow.visible=!ac.el.hidden&&!(ac.mode==='bed'&&!ac.path.length);
      v.set(ac.x + ac.ox, 24 / PPU + (ac.bubble.visible ? 13 / PPU + .12 : 0) + .05 + ac.hop, ac.z + ac.oz).project(camera);
      const left = ((v.x + 1) / 2 * 100).toFixed(2) + '%', top = ((1 - v.y) / 2 * renderHeight).toFixed(2) + 'px';
      if (ac.el.style.left !== left) ac.el.style.left = left;
      if (ac.el.style.top !== top) ac.el.style.top = top;
      ac.el.style.zIndex = String(Math.round(ac.z * 5) + 60);
      ac.el.classList.toggle('on', !!(ac.working || intent.agents[ac.id]?.speaking));
    }
  }

  /* Frame loop */
  let last = 0, lastSky = -1e9, lastScreens = 0, lastLeds = 0, lastClock = -1e9, frame = 0, inView = true;
  const observer=new IntersectionObserver(([e]) => { inView = e.isIntersecting; dirty=true; });observer.observe(host);
  cleanups.push(()=>observer.disconnect());
  const visible = () => inView && !document.hidden && host.offsetParent !== null || document.fullscreenElement === host;
  function step(t, dt) {
    const still = reduced.matches;
    if (t - lastSky > (still ? 60000 : 250)) { lastSky = t; drawSky(still ? 0 : t); }
    if (t - lastClock > 10000) { lastClock = t; drawClock(); }
    lastT = still ? 0 : t;
    if (t - lastScreens > 120 && room.root.visible) { lastScreens = t; for (const k of Object.keys(room.screens)) drawScreen(k, k === 'claude2' ? 'claude' : k, still ? 0 : t); }
    // Rack lights follow the load: calm and green with nothing running, busier and warmer with more tasks.
    if (!still && t - lastLeds > pace.interval) { lastLeds = t; for (const l of room.leds) if (r() < pace.chance) { l.on = !l.on; l.mesh.material.color.set(l.on ? (r() < 1 - pace.warm ? '#7dff9a' : '#7ec8ff') : '#2f3a32'); } }
    detailStep(t, dt, still);
    for (const w of wings) if (w.root.visible) { try { if (w.step?.(t, dt, still)) dirty = true; } catch (e) { console.warn('Studio room step:', e); } }
    frame++;
    for (const ac of Object.values(actors)) {
      if (ac.mode === 'free' && !still) idleStep(ac, t);
      ac.walking = still ? (snap(ac), false) : walk(ac, dt, 1.9);
    }
    sidestep(dt, still);
    for (const ac of Object.values(actors)) {
      ac.hop = celebrate > 0 && intent.agents[ac.id]?.bubble !== 'sleep' ? Math.abs(Math.sin((celebrate * 6) + ids.indexOf(ac.id))) * .35 : 0;
      const x = ac.x + ac.ox, z = ac.z + ac.oz + ids.indexOf(ac.id) * .012; // tiny fixed nudge: never exactly coplanar
      const inBed=ac.mode==='bed'&&!ac.path.length;
      ac.sprite.rotation.z=inBed?-Math.PI/2:0;
      ac.sprite.position.set(x,inBed?1.03:ac.hop,z); ac.shadow.position.set(x,.012,z);ac.shadow.visible=!inBed;
      const arrived = !ac.path.length;
      const pose=!arrived?'stand':intent.agents[ac.id]?.attention?'wave':ac.bubbleKind==='sleep'?'sleep':ac.mode==='seat'||ac.mode==='desk'?'sit':ac.activity?.arrived&&ac.activity.pose?ac.activity.pose:ac.poi===ac.id?({codex:'read',claude:'coffee'}[ac.id]):'sit';
      const speaking=intent.agents[ac.id]?.speaking && arrived && !still && Math.floor(t/380)%3===0;
      const drawTime=still?0:t;
      const spriteKey=[pose,ac.walking,ac.working&&arrived,Math.floor(drawTime/(ac.walking?155:610))%2,Math.floor(drawTime/220)%21===20,speaking].join(':');
      if(ac.spriteKey!==spriteKey){
        ac.spriteKey=spriteKey;drawPerson(ac.c,ac.id,drawTime,ac.walking,ac.working&&arrived,pose);
        if(speaking){const g=ac.c.getContext('2d');g.fillStyle='#262237';g.fillRect(10,10,2,1);}
        rim(ac.c,ac.out,people[ac.id].color);ac.tex.needsUpdate=true;
      }
      ac.tex.repeat.x = ac.facing; ac.tex.offset.x = ac.facing < 0 ? 1 : 0;
      ac.bubble.position.set(x, 24 / PPU + .05 + ac.hop, z);
      if (ac.bubbleKind === 'talk' && !still) { const f = Math.floor(t / 260); if (f !== ac.bf) { ac.bf = f; drawBubble(ac.bc, 'talk', f); ac.btex.needsUpdate = true; } }
      // Desk light follows the agent's real activity.
      const l = room.lights.desk[ac.id], online = intent.agents[ac.id]?.bubble !== 'sleep';
      const goal = !online ? 0 : ac.working && arrived ? 6 + (still ? 0 : Math.sin(t / 90) * .4 * (r() > .7 ? 1 : 0)) : 2 + nightGlow * 1.5;
      l.intensity += (goal - l.intensity) * Math.min(1, dt * 4);
    }
    const tableGoal = intent.mood === 'discuss' ? 10 : 6.5;
    room.lights.table.intensity += (tableGoal - room.lights.table.intensity) * Math.min(1, dt * 3);
    if (!still) {
      for (const leaf of room.plants) leaf.pivot.rotation.z = leaf.base + Math.sin(t / 1400 + leaf.phase) * .05;
      for (const b of room.bulbs) { const k = .55 + .45 * Math.max(0, Math.sin(t / 900 + b.phase) * Math.sin(t / 2300 + b.phase * 2.1)); b.mesh.material.color.copy(b.base).multiplyScalar(.45 + k * .55); }
      const sp = steam.geometry.attributes.position;
      steamSeeds.forEach((s, i) => { const src = room.steam[Math.floor(i / 5)], k = ((t / 2600) + s) % 1; sp.setXYZ(i, src[0] + Math.sin(k * 7 + s * 9) * .06, src[1] + k * .55, src[2]); });
      sp.needsUpdate = true; steam.material.opacity = .45;
      const dp = dust.geometry.attributes.position;
      dustSeeds.forEach(([a, b, c], i) => { const wx = room.dust[i % 2], k = (t / 30000 + a) % 1; dp.setXYZ(i, wx - 1 + b * 2 + k * .9 + Math.sin(t / 3000 + c * 6) * .15, 3.6 - k * 3.3, -3.6 + k * 4.6); });
      dp.needsUpdate = true;
      catStep(t, dt);
    } else { steam.visible = false; dust.visible = false; }
    if (handoff) {
      handoff.t += dt / 1.1; const k = Math.min(1, handoff.t), to = [handoff.to.x, 1.2, handoff.to.z];
      paper.visible = true;
      paper.position.set(handoff.from[0] + (to[0] - handoff.from[0]) * k, 1.2 + Math.sin(k * Math.PI) * 1.4, handoff.from[2] + (to[2] - handoff.from[2]) * k);
      if (k >= 1) { handoff = null; paper.visible = false; hud.handoff.hidden=true; }
    }
    if (celebrate > 0) {
      celebrate -= dt;
      const cp = confetti.geometry.attributes.position;
      confettiState.forEach((p, i) => { p.vy -= 4 * dt; p.x += p.vx * dt; p.y = Math.max(.03, p.y + p.vy * dt); p.z += p.vz * dt; cp.setXYZ(i, p.x, p.y, p.z); });
      cp.needsUpdate = true;
      if (celebrate <= 0) confetti.visible = false;
    }
  }
  /* Live workshop details: beacon, question lamps and phones, the bell, the robot, helpers typing. */
  const dim = new T.Color('#3c3a46'), lampOff = new T.Color('#4a4558');
  function detailStep(t, dt, still) {
    const d = room.detail;
    const beam = beaconState === 'fail' ? '#ff4a3d' : beaconState === 'ask' ? '#ffc83d' : null;
    if (!beam) d.beacon.material.color.copy(dim);
    else { const on = still || (beaconState === 'fail' ? Math.floor(t / 300) % 2 === 0 : .5 + .5 * Math.sin(t / 400) > .35); d.beacon.material.color.set(on ? beam : '#5a4a3a'); }
    for (const id of ids) {
      const wants = !!intent.agents[id]?.attention, lamp = d.lamps[id], phone = d.phones[id];
      if (!wants) { lamp.material.color.copy(lampOff); phone.mesh.position.y = phone.y; phone.mesh.position.x = phone.x; phone.mesh.rotation.z = 0; continue; }
      const k = still ? 1 : .55 + .45 * Math.sin(t / 260);
      lamp.material.color.set('#ffc83d').multiplyScalar(k);
      const rattle = !still && Math.floor(t / 1600) % 2 === 0;
      phone.mesh.position.y = phone.y + (rattle ? .03 + (Math.floor(t / 90) % 2) * .02 : 0);
      phone.mesh.rotation.z = rattle ? (Math.floor(t / 90) % 2 ? .12 : -.12) : 0;
    }
    const bell = d.bell;
    if (bell.ring.t > 0 && !still) { bell.ring.t = Math.max(0, bell.ring.t - dt); bell.group.rotation.z = Math.sin(t / 45) * .25 * Math.min(1, bell.ring.t); }
    else { bell.ring.t = 0; bell.group.rotation.z = 0; }
    if (fireworks > 0) fireworks = still ? 0 : Math.max(0, fireworks - dt);
    // The robot perks up while any task runs: it looks around and its eyes light; a click makes it wave.
    const bot = d.robot, busy = !!(inputState.active || inputState.running?.length);
    bot.eyeMat.color.set(busy ? '#7dff9a' : '#2b3a36');
    bot.tipMat.color.set(!still && Math.floor(t / 700) % 2 ? '#7ec8ff' : '#3a4a6a');
    bot.head.rotation.y = still ? 0 : busy ? Math.sin(t / 1300) * .5 : 0;
    if (bot.wave.t > 0 && !still) { bot.wave.t = Math.max(0, bot.wave.t - dt); bot.arm.rotation.z = -2.4 + Math.sin(t / 110) * .4; bot.eyeMat.color.set('#ffb4a2'); }
    else { bot.wave.t = 0; bot.arm.rotation.z = 0; }
    if (room.root.visible) { if (crew) guard(() => crew.step(t, dt, still)); hubStep(t, dt, still); }
  }
  function catStep(t, dt) {
    if(cat.pose==='pet'&&t>cat.until){cat.pose='walk';cat.path=route([cat.x,cat.z],cat.home);cat.y=0;cat.stay=null;catButton.textContent='Pet cat';}
    if (cat.pose === 'sleep' && t > cat.until) {
      if (!cat.until) { cat.until = t + 20000 + r() * 30000; return; }
      cat.pose = 'stretch'; cat.until = t + 1500;
    } else if (cat.pose === 'stretch' && t > cat.until) {
      cat.pose = 'walk'; cat.y = 0;
      // Somewhere the agents are (studio-life.js catDestinations: by a resting agent's bed, the aquarium, the
      // rugs), or a stroll round the workshop. It stays a while in the destination's pose, then heads home.
      let dest = null;
      try { const list = life.catDestinations?.(intent, room.spots.bed) || [];for(const ac of Object.values(actors))if(wingRooms[roomAt(ac.x,ac.z)])list.push({spot:[wingRooms[roomAt(ac.x,ac.z)].x,12],pose:'sit'});dest = list.length ? list[Math.floor(r() * list.length)] : null; } catch (e) { dest = null; }
      const away = cat.x > 12 || cat.x < -12 || Math.hypot(cat.x - cat.home[0], cat.z - cat.home[1]) > .5;
      if (dest && Array.isArray(dest.spot) && !away) { cat.path = route([cat.x, cat.z], dest.spot); cat.stay = dest; }
      else {
        const spots = [[-7.5, 3.1], [-5.5, 1.6], [-3.6, 3.2], [-7, 1.2], [5.2, .9]], s = spots[Math.floor(r() * spots.length)];
        cat.path = away ? route([cat.x, cat.z], cat.home) : [...nav.path([cat.x, cat.z], s), ...nav.path(s, cat.home)]; cat.stay = null;
      }
      cat.until = Infinity;
    } else if (cat.pose === 'walk') {
      if (!walk(cat, dt, .9)) {
        if (cat.stay) { cat.pose = cat.stay.pose === 'sit' ? 'sit' : 'sleep'; cat.stay = null; cat.y = 0; cat.until = t + 25000 + r() * 30000; }
        else { cat.pose = 'sleep'; cat.y = CAT_BED; cat.x = cat.home[0]; cat.z = cat.home[1]; cat.until = t + 30000 + r() * 40000; }
      }
    } else if (cat.pose === 'sit' && t > cat.until) { cat.pose = 'walk'; cat.path = route([cat.x, cat.z], cat.home); }
    const catFrame=Math.floor(t/(cat.pose==='walk'?160:500)),catKey=cat.pose+':'+catFrame;
    if(cat.key!==catKey){cat.key=catKey;drawCat(catCanvas,cat.pose,catFrame);catTex.needsUpdate=true;}
    catTex.repeat.x = cat.facing; catTex.offset.x = cat.facing < 0 ? 1 : 0;
    catSprite.position.set(cat.x, cat.y, cat.z);
  }
  let raf = 0, timer=0, lastHud=0, renders=0;
  cleanups.push(()=>{clearTimeout(timer);cancelAnimationFrame(raf);});
  function loop(t) {
    if (disposed) return;
    onFrame?.();
    // A click on a prop (bell, robot) plays briefly at full rate; idle decoration alone never speeds the loop up.
    const moving=!!handoff||celebrate>0||cat.pose==='walk'||cat.pose==='pet'||room.detail.bell.ring.t>0||room.detail.robot.wave.t>0||!!(crew&&room.root.visible&&guard(()=>crew.walking()))||Object.values(actors).some(ac=>ac.path.length);
    const interval=reduced.matches?1000:moving||inputState.active?33:250;
    timer=setTimeout(()=>{if(!disposed)raf=requestAnimationFrame(loop);},visible()?interval:1000);
    if (!visible()) return;
    if(t-lastHud>1000){hud.tick();lastHud=t;syncCrew();const next=interpret(inputState);if(ids.some(id=>next.agents[id].place!==intent.agents[id].place))update(inputState);}
    if (reduced.matches) { if(cat.pose==='pet'&&t>cat.until){cat.pose='sleep';catButton.textContent='Pet cat';drawCat(catCanvas,'sleep',0);catTex.needsUpdate=true;dirty=true;} if (!dirty && t-lastClock<10000) return; step(t, 0); }
    else step(t, Math.min(t - last, 300) / 1000);
    last = t; dirty = false;
    faceCamera();paintFixtures();
    for(const [id,root] of Object.entries(roomRoots))root.visible=connected||id===selectedRoom||selectedRoom==='all'&&!wingRooms[id];
    placeTags();{const catRoom=roomAt(cat.x,cat.z);catSprite.visible=connected||selectedRoom===catRoom||selectedRoom==='all'&&!wingRooms[catRoom];}
    controls.audio.step(Object.values(actors).filter(ac=>ac.sprite.visible||wingViews[roomAt(ac.x,ac.z)]?.panel.offsetParent),cat);
    steam.visible=dust.visible=room.root.visible&&!reduced.matches;
    // While the context is lost three.js skips drawing; count only frames that really reached the screen.
    if(!contextLost){renderer.render(world, camera);renders++;}
  }

  /* Picking: click a character or workstation to open that agent's activity. */
  const ray = new T.Raycaster(), ndc = new T.Vector2();
  const floorPlane=new T.Plane(new T.Vector3(0,1,0),0),destination=new T.Vector3();
  const marker=new T.Mesh(new T.RingGeometry(.22,.29,20),new T.MeshBasicMaterial({color:'#e6d7ac',side:T.DoubleSide,transparent:true,opacity:.8}));marker.rotation.x=-Math.PI/2;marker.visible=false;world.add(marker);
  let markerTimer;
  cleanups.push(()=>clearTimeout(markerTimer));
  function moveAgent(id,x,z,name=roomAt(x,z)){
    if(!id){controls.say('Choose an idle agent in Move first.');return false;}
    if(!canMoveAgent(inputState,intent,id)){controls.say('That agent is working or resting. Try again when idle.');return false;}
    let spot=wingRooms[name]?wingDestination(name,x,z):null;
    if(name==='workshop'&&x>=-11&&x<=11&&z>=-3.3&&z<=3.4&&!room.obstacles.some(([a,b,c,d])=>x>a-.4&&x<c+.4&&z>b-.4&&z<d+.4))spot=[x,z];
    if((name==='rest'||name==='lounge')&&Math.abs(x)>=12.8&&Math.abs(x)<=21.5&&z>=12&&z<=15.4)spot=[x,z];
    if(!spot){controls.say('Choose the clear aisle, away from walls and furniture.');return false;}
    const ac=actors[id];leaveActivity(ac);ac.manual=true;ac.poi=null;setGoal(ac,spot);if(reduced.matches)snap(ac);
    marker.position.set(...[spot[0],.06,spot[1]]);marker.visible=true;clearTimeout(markerTimer);markerTimer=setTimeout(()=>{marker.visible=false;dirty=true;},5000);dirty=true;
    controls.say(people[id].name+' is heading to the '+(wingRooms[name]?.name||name)+'.');return true;
  }
  function pickWing(e,id){
    const h=hit(e),data=h?.object.userData;
    if(data?.lamp){toggleFixture(data.lamp);return;}
    if(controls.selected){if(ray.ray.intersectPlane(floorPlane,destination))moveAgent(controls.selected,destination.x,destination.z);return;}
    if(data?.kind==='cat')petCat();
    else if(data?.kind==='prop'){data.interact();dirty=true;}
    else if(data?.agent)onPick?.(data.agent);
    else controls.say('Choose an idle agent in Move, then click the floor.');
  }
  const pickables = ids.flatMap(id => [...room.pick[id],...Object.entries(room.screens).filter(([k])=>k.replace(/2$/,'')===id).map(([,s])=>s.mesh)].map(m => (m.userData.agent = id, m)));
  room.board.mesh.userData.kind='board';catSprite.userData.kind='cat';
  room.tray.children.forEach(m=>m.userData.kind='queue');
  pickables.push(room.board.mesh,catSprite,...room.tray.children);
  // Silent props: the workshop's own, plus any the lounge and rest room offer.
  // Accepts a mesh with userData.interact, {mesh|object, label, interact|onPick} or {id, label, meshes, onPick}.
  function addProp(item){
    if(Array.isArray(item?.meshes)){for(const m of item.meshes)addProp({mesh:m,label:item.label,onPick:item.onPick});return;}
    const mesh=item?.isObject3D?item:item?.mesh||item?.object;if(!mesh?.isObject3D)return;
    const act=mesh.userData.interact||item.interact||item.onPick;if(typeof act!=='function')return;
    mesh.userData.kind='prop';mesh.userData.interact=act;mesh.userData.label=mesh.userData.label||item.label||'';
    if(!pickables.includes(mesh))pickables.push(mesh);
  }
  for(const p of room.detail.props)addProp(p);
  for(const f of fixtures)addProp({meshes:f.meshes,label:'Toggle '+f.label,onPick:()=>toggleFixture(f.key)});
  for(const w of wings){
    for(const p of w.props||w.interactions||w.pickables||[])addProp(p);
    w.root.traverse(o=>{if(typeof o.userData.interact==='function')addProp(o);});
  }
  function hit(e) {
    const b = view.getBoundingClientRect();
    ndc.set((e.clientX - b.left) / b.width * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    return ray.intersectObjects(pickables.filter(m=>{for(let p=m;p;p=p.parent)if(!p.visible)return false;return true;}), false)[0] || null;
  }
  let drag = null;
  view.addEventListener('pointerdown', e => { drag = {x: e.clientX, y: e.clientY, yaw: cam.yaw, pitch: cam.pitch, moved: false}; });
  view.addEventListener('pointermove', e => {
    if (drag && document.fullscreenElement === host && (e.buttons & 1)) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) { cam.yaw = Math.max(-.5, Math.min(.5, drag.yaw - dx * .004)); cam.pitch = Math.max(.3, Math.min(1, drag.pitch + dy * .004)); placeCamera(); }
      return;
    }
    if(e.pointerType==='mouse'){
      const h=hit(e),data=h?.object.userData;view.style.cursor=h?'pointer':'';
      let text='';
      if(data?.kind==='board'){
        const i=boardIndex(h);const s=inputState.stages?.[i];text=s?s.stage+' · '+(s.parallel?'Claude Code + Codex':people[s.agent]?.name||'Relay')+' · '+s.status:'Task stages';
      }else if(data?.agent){const a=inputState.activity?.[data.agent];text=people[data.agent].name+' · '+(a?.stage||'Ready')+'\nLast recorded file: '+(a?.file||'None');}
      else if(data?.kind==='cat')text='Pet the studio cat';
      else if(data?.kind==='prop')text=data.label||'';
      else if(data?.kind==='queue')text=(inputState.waiting?.length||0)+' queued messages';
      tooltip.textContent=text;tooltip.hidden=!text;
    }
  });
  function boardIndex(h){const x=h.uv.x*42-3,y=(1-h.uv.y)*22-3;if(x<0||y<0||x>=37.8||y>=18||x%6.3>5||y%9>6)return -1;return Math.floor(y/9)*6+Math.floor(x/6.3);}
  view.addEventListener('pointerleave',()=>{tooltip.hidden=true;drag=null;});
  view.addEventListener('pointercancel',()=>{drag=null;});
  view.addEventListener('pointerup', e => { const d = drag; drag = null; if (d && !d.moved) {
    const h=hit(e),data=h?.object.userData;
    if(data?.lamp){toggleFixture(data.lamp);return;}
    if(controls.selected){if(ray.ray.intersectPlane(floorPlane,destination))moveAgent(controls.selected,destination.x,destination.z);return;}
    if(data?.kind==='cat')petCat();
    else if(data?.kind==='prop'){try{data.interact();}catch(err){console.warn('Studio prop:',err);}dirty=true;}
    else if(data?.kind==='queue')hud.queue.click();
    else if(data?.kind==='board'){hud.selectStage(boardIndex(h));}
    else if(data?.agent)onPick?.(data.agent);
  } });
  view.addEventListener('wheel', e => { if (document.fullscreenElement !== host) return; e.preventDefault(); cam.zoom = Math.max(1, Math.min(2.2, cam.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))); placeCamera(); }, {passive: false});
  const reset = document.createElement('button');
  reset.type = 'button'; reset.className = 'camreset'; reset.textContent = 'Reset view'; reset.title = 'Reset the camera';
  reset.onclick = () => { Object.assign(cam, BASE); placeCamera(); };
  host.append(reset);
  cleanups.push(()=>reset.remove());
  document.addEventListener('fullscreenchange', () => { if (document.fullscreenElement !== host) { Object.assign(cam, BASE); placeCamera(); } fitCamera();dirty = true; }, {signal});
  reduced.addEventListener?.('change', () => { steam.visible = dust.visible = !reduced.matches; dirty = true; }, {signal});
  document.addEventListener('visibilitychange', () => { dirty = true; }, {signal});

  /* Graphics context loss: three.js keeps the context restorable and re-uploads its resources itself, so the
     room only reports the state, drops stale effects and asks for a redraw (reduced motion would otherwise wait). */
  let contextLost = false;
  view.addEventListener('webglcontextlost', () => { contextLost = true; quiet(); onContext?.('lost'); }, {signal});
  view.addEventListener('webglcontextrestored', () => {
    contextLost = false; lastSky = lastClock = -1e9; dirty = true; quiet(); onContext?.('restored');
  }, {signal});

  const resizeObserver=new ResizeObserver(fitCamera);resizeObserver.observe(host);if(feed)resizeObserver.observe(feed);if(center)resizeObserver.observe(center);
  cleanups.push(()=>resizeObserver.disconnect());
  fitCamera(); drawBoard(); drawSky(0); drawClock();applyLights();
  raf = requestAnimationFrame(loop);
  return {
    update, dispose,
    // A copy of what a replacement room needs to look the same: the camera and the chosen room.
    capture: () => ({cam: {...cam}, requestedRoom}),
    // Counts for checking that recovery and restarts do not duplicate anything.
    stats: () => { let objects = 0; world.traverse(() => objects++); return {objects, billboards: billboards.length, renders, contextLost, cam: {...cam}, room: selectedRoom, handoff: !!handoff, celebrating: celebrate > 0,
      connected,renderHeight,canvasCount:1,projection:Object.fromEntries(ids.map(id=>{const ac=actors[id],p=ac.sprite.position.clone().project(camera);return [id,{x:(p.x+1)/2*view.clientWidth,y:(1-p.y)/2*renderHeight,visible:ac.sprite.visible,drawnX:ac.sprite.position.x,drawnZ:ac.sprite.position.z}];})),lights:{...lightSettings},fixtures:fixtures.map(f=>{const p=f.meshes[0].getWorldPosition(new T.Vector3()).project(camera);return {key:f.key,room:f.room,on:fixtureSettings[f.key],x:(p.x+1)/2*view.clientWidth,y:(1-p.y)/2*renderHeight};}),audio:controls.audio.stats(),surround:Object.keys(wingViews).filter(id=>wingViews[id].panel.offsetParent!==null),actors:Object.fromEntries(ids.map(id=>[id,{x:actors[id].x,z:actors[id].z,mode:actors[id].mode,manual:!!actors[id].manual,walking:actors[id].walking,goal:actors[id].goal,path:actors[id].path}])),
      detail: {beacon: beaconState, rackInterval: pace.interval, helpers: Object.fromEntries(ids.map(id => [id, room.hub.laptops.filter(l => l.seat.agent === id && l.open > 0).length + (overflowSigns[id].sprite.visible ? '+' : '')])),
      activity: Object.fromEntries(ids.map(id => [id, actors[id].activity?.arrived ? actors[id].activity.name : null])), cat: {pose: cat.pose, x: Math.round(cat.x * 10) / 10},
      hub: {crew: crew?.kind || 'loading', walking: !!(crew && guard(() => crew.walking())), seated: crew ? [...(guard(() => crew.seated()) || [])] : [], open: room.hub.laptops.filter(l => l.open > 0).map(l => l.seat.id), overflow: Object.fromEntries(ids.map(id => [id, overflowSigns[id].sprite.visible ? overflowSigns[id].n : 0])), controller: crew?.stats?.() ?? null}, props: pickables.filter(m => m.userData.kind === 'prop').length, screens: Object.fromEntries(Object.keys(room.screens).map(k => [k, screenMode(inputState, intent.agents[k === 'claude2' ? 'claude' : k], k === 'claude2' ? 'claude' : k)]))}}; },
  };
  } catch (e) { dispose(); throw e; }
}

