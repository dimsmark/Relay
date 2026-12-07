// The studio room: furniture built from simple geometry, surfaced with small procedurally drawn
// pixel textures (nearest-neighbour sampled, roughly one texel per screen pixel).
export const PPU = 16;               // texels per world unit; the renderer keeps one texel ≈ one pixel
export const ROOM = {x0: -12, x1: 12, z0: -4, z1: 4, height: 5.2};
export const accent = {codex: '#b7a1f6', claude: '#f3ab81'};

export function rng(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  return {c, g, px: (x, y, w2, h2, color) => { g.fillStyle = color; g.fillRect(x, y, w2, h2); }};
}

export function texture(T, c, repeat) {
  const t = new T.CanvasTexture(c);
  t.magFilter = T.NearestFilter; t.minFilter = T.NearestFilter; t.generateMipmaps = false;
  t.colorSpace = T.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}

/* ---------- Static surface textures ---------- */
function planks() {
  const {c, px} = canvas(64, 64), r = rng(11);
  const tones = ['#a0643e', '#aa6c44', '#965c3a', '#b47448', '#9c6240'];
  for (let row = 0; row < 8; row++) {
    const y = row * 8, shift = (row * 23) % 64;
    for (let seg = 0; seg < 2; seg++) {
      const x = (shift + seg * 32) % 64, tone = tones[Math.floor(r() * tones.length)];
      px(x, y, 32, 8, tone); if (x + 32 > 64) px(0, y, x + 32 - 64, 8, tone);
      for (let i = 0; i < 5; i++) px((x + Math.floor(r() * 30)) % 64, y + 2 + Math.floor(r() * 5), 2 + Math.floor(r() * 4), 1, '#8a5434');
      px(x, y, 1, 8, '#5e3a26');
    }
    px(0, y + 7, 64, 1, '#6a4028'); px(0, y, 64, 1, '#c0845a');
  }
  return c;
}
function wallpaper() {
  const {c, px} = canvas(32, 32);
  px(0, 0, 32, 32, '#5a4a7c');
  for (let x = 0; x < 32; x += 8) px(x, 0, 1, 32, '#625286');
  for (const [x, y] of [[4, 6], [4, 22], [0, 14], [8, 14]]) { // small diamonds between stripes
    px(x + 1, y, 1, 1, '#6e5e96'); px(x, y + 1, 3, 1, '#6e5e96'); px(x + 1, y + 2, 1, 1, '#6e5e96');
  }
  return c;
}
function panels() {
  const {c, px} = canvas(32, 21);
  px(0, 0, 32, 21, '#7a5040');
  px(2, 3, 28, 15, '#865a48'); px(2, 3, 28, 1, '#5a3a2e'); px(2, 3, 1, 15, '#5a3a2e');
  px(2, 17, 28, 1, '#a0705a'); px(29, 3, 1, 15, '#a0705a');
  return c;
}
function rug() {
  const {c, px} = canvas(96, 54);
  px(0, 0, 96, 54, '#7f6bb8'); px(2, 2, 92, 50, '#4a3b6c'); px(4, 4, 88, 46, '#5a4a80');
  for (let x = 6; x < 90; x += 6) { px(x, 3, 2, 1, '#cbbcf6'); px(x, 50, 2, 1, '#cbbcf6'); }
  for (let i = 0; i < 4; i++) { // mint diamonds down the middle
    const cx = 18 + i * 20, cy = 27;
    for (let d = 0; d < 6; d++) { px(cx - d, cy - 6 + d, d * 2 + 1, 1, d % 2 ? '#6fb79c' : '#8fd4b7'); px(cx - d, cy + 6 - d, d * 2 + 1, 1, d % 2 ? '#6fb79c' : '#8fd4b7'); }
    px(cx - 1, cy - 1, 3, 3, '#3c2f58');
  }
  for (let y = 0; y < 54; y += 2) { px(0, y, 1, 1, '#d8ccff'); px(95, y + 1, 1, 1, '#d8ccff'); } // fringe
  return c;
}
function corkboard(sketches) {
  const {c, px} = canvas(42, 22), r = rng(5);
  px(0, 0, 42, 22, '#5d4030'); px(1, 1, 40, 20, '#9a7148');
  for (let i = 0; i < 70; i++) px(1 + Math.floor(r() * 40), 1 + Math.floor(r() * 20), 1, 1, r() > .5 ? '#86603c' : '#a97f55');
  if (sketches) {
    const papers = [[3, 3, 11, 8], [16, 2, 9, 11], [27, 4, 11, 7], [5, 13, 9, 7], [28, 13, 10, 7]];
    papers.forEach(([x, y, w, h], i) => {
      px(x + 1, y + 1, w, h, '#4b3424'); px(x, y, w, h, '#efe6f4');
      if (i === 1) { px(x + 2, y + 2, 5, 4, '#b7a1f6'); px(x + 3, y + 3, 3, 2, '#efe6f4'); px(x + 2, y + 7, 5, 1, '#9b87d8'); px(x + 2, y + 9, 3, 1, '#9b87d8'); }
      else for (let l = 2; l < h - 1; l += 2) px(x + 2, y + l, Math.max(2, w - 3 - Math.floor(r() * 4)), 1, l === 2 ? '#7770c5' : '#b9addf');
      px(x + Math.floor(w / 2), y, 1, 1, ['#e8706a', '#8fd4b7', '#f3c26b'][i % 3]);
    });
    px(15, 6, 2, 1, '#b7a1f6'); px(25, 8, 3, 1, '#b7a1f6'); // string between notes
  }
  return c;
}
function pegboard() {
  const {c, px} = canvas(40, 22);
  px(0, 0, 40, 22, '#6b5a4a'); px(1, 1, 38, 20, '#a08a6c');
  for (let y = 3; y < 21; y += 3) for (let x = 3; x < 38; x += 3) px(x, y, 1, 1, '#7d6a52');
  const steel = '#c9ccd6', dark = '#7c8090';
  px(5, 4, 2, 12, steel); px(4, 3, 4, 2, steel); px(4, 15, 4, 2, steel);              // wrench
  px(11, 4, 1, 8, steel); px(10, 12, 3, 5, '#f3ab81'); px(10, 16, 3, 1, '#c97750');  // screwdriver
  px(16, 4, 1, 7, dark); px(19, 4, 1, 7, dark); px(17, 10, 2, 2, dark); px(15, 12, 2, 5, '#e8706a'); px(19, 12, 2, 5, '#e8706a'); // pliers
  px(24, 5, 6, 4, '#3a3a48'); px(25, 6, 4, 2, '#f3ab81');                             // multimeter
  px(24, 9, 6, 7, '#3a3a48'); px(25, 10, 1, 1, '#d6d6e0'); px(28, 10, 1, 1, '#d6d6e0');
  px(32, 4, 5, 1, '#f3c26b'); px(34, 4, 1, 12, '#8a6a3a'); px(32, 16, 5, 2, '#5e5e6e');  // soldering iron
  return c;
}
function wood(top) {
  const {c, px} = canvas(16, 16), r = rng(top ? 3 : 4);
  px(0, 0, 16, 16, top ? '#b27c52' : '#8a5a40');
  for (let i = 0; i < 14; i++) px(Math.floor(r() * 14), Math.floor(r() * 16), 2 + Math.floor(r() * 3), 1, top ? '#9c6a44' : '#764c36');
  return c;
}
// A pencilled level layout: rooms, corridors, a route, enemies and the goal.
function levelMap() {
  const {c, px} = canvas(48, 34);
  px(0, 0, 48, 34, '#efe3c4');
  for (let x = 3; x < 48; x += 6) px(x, 0, 1, 34, '#e2d3ae');
  for (let y = 3; y < 34; y += 6) px(0, y, 48, 1, '#e2d3ae');
  const room = (x, y, w, h) => { px(x, y, w, 1, '#5b4a6e'); px(x, y + h - 1, w, 1, '#5b4a6e'); px(x, y, 1, h, '#5b4a6e'); px(x + w - 1, y, 1, h, '#5b4a6e'); };
  room(3, 4, 12, 9); room(20, 3, 11, 8); room(33, 14, 12, 14); room(6, 19, 14, 11);
  px(15, 8, 5, 1, '#5b4a6e'); px(15, 10, 5, 1, '#5b4a6e'); px(26, 11, 1, 6, '#5b4a6e'); px(28, 11, 1, 6, '#5b4a6e'); px(26, 17, 7, 1, '#5b4a6e'); px(20, 24, 13, 1, '#5b4a6e');
  for (const [x, y] of [[8, 9], [11, 9], [17, 9], [23, 7], [27, 9], [27, 13], [30, 16], [36, 18], [38, 22]]) px(x, y, 1, 1, '#c8553d');
  for (const [x, y] of [[24, 6], [12, 24], [37, 25]]) { px(x, y, 2, 2, '#7770c5'); }
  px(40, 19, 3, 1, '#d4483a'); px(41, 18, 1, 3, '#d4483a');
  px(6, 6, 2, 2, '#3f7a5a');
  return c;
}
// A character turnaround sheet: three poses of the same pixel hero.
function sketchSheet() {
  const {c, px} = canvas(30, 20);
  px(0, 0, 30, 20, '#f6f0e2'); px(0, 0, 30, 1, '#d8ccb0');
  for (let i = 0; i < 3; i++) {
    const x = 3 + i * 9;
    px(x + 1, 3, 4, 4, '#e0b48c'); px(x + 1, 3, 4, 1, '#6b4a3a'); px(x + (i === 2 ? 1 : 2), 5, 1, 1, '#2a2232');
    px(x, 8, 6, 5, i === 1 ? '#b7a1f6' : '#f3ab81'); px(x - 1, 8, 1, 4, '#e0b48c'); px(x + 6, 8, 1, 4, '#e0b48c');
    px(x + 1, 13, 2, 4, '#3b3550'); px(x + 3, 13, 2, 4, '#3b3550');
  }
  px(2, 18, 26, 1, '#b9b2d6');
  return c;
}
function paper() {
  const {c, px} = canvas(5, 6);
  px(0, 0, 5, 6, '#f2ecf8'); px(1, 1, 3, 1, '#9a8fc4'); px(1, 3, 3, 1, '#b9b2d6'); px(1, 4, 2, 1, '#b9b2d6');
  return c;
}

/* ---------- Room construction ---------- */
export function buildRoom(T) {
  const root = new T.Group();
  const geos = new Map(), mats = new Map();
  const geo = (w, h, d) => { const k = w + ',' + h + ',' + d; if (!geos.has(k)) geos.set(k, new T.BoxGeometry(w, h, d)); return geos.get(k); };
  const mat = color => { if (!mats.has(color)) mats.set(color, new T.MeshLambertMaterial({color})); return mats.get(color); };
  const tex = (c, rep) => texture(T, c, rep);
  const woodTop = new T.MeshLambertMaterial({map: tex(wood(true))}), woodSide = new T.MeshLambertMaterial({map: tex(wood(false))});
  const obstacles = [], pick = {codex: [], claude: []};

  function box(w, h, d, x, y, z, m, {parent = root, cast = true, agent} = {}) {
    const mesh = new T.Mesh(geo(w, h, d), typeof m === 'string' ? mat(m) : m);
    mesh.position.set(x, y + h / 2, z); mesh.castShadow = cast; mesh.receiveShadow = true;
    parent.add(mesh); if (agent) pick[agent].push(mesh);
    return mesh;
  }
  function plane(w, h, m, x, y, z, rx = 0) {
    const mesh = new T.Mesh(new T.PlaneGeometry(w, h), m);
    mesh.position.set(x, y, z); mesh.rotation.x = rx; mesh.receiveShadow = true; root.add(mesh);
    return mesh;
  }
  const block = (x, z, w, d) => obstacles.push([x - w / 2, z - d / 2, x + w / 2, z + d / 2]);
  const basic = (c) => new T.MeshBasicMaterial({map: tex(c)});

  /* Floor, walls, trim */
  const {x0, x1, z0, z1, height: H} = ROOM, W = x1 - x0, D = z1 - z0;
  plane(W, D, new T.MeshLambertMaterial({map: tex(planks(), [W / 4, D / 4])}), 0, 0, 0, -Math.PI / 2);
  box(W + .4, .49, D + .2, 0, -.5, .1, '#2c2233', {cast: false});
  box(W + .4, .08, .1, 0, -.08, z1 + .2, '#3d3045', {cast: false});
  const wall = plane(W, H, new T.MeshLambertMaterial({map: tex(wallpaper(), [W / 2, H / 2])}), 0, H / 2, z0);
  wall.receiveShadow = true;
  box(W, 1.3, .08, 0, 0, z0 + .04, new T.MeshLambertMaterial({map: tex(panels(), [W / 2, 1])}), {cast: false});
  box(W, .1, .16, 0, 1.3, z0 + .08, '#6e5040', {cast: false});
  box(W, .14, .14, 0, H - .14, z0 + .07, '#4a3a52', {cast: false});
  box(W + .4, .22, .5, 0, H, z0 - .1, '#211a29', {cast: false});
  // Cutaway partitions leave both front passages open and walkers visible.
  for(const x of [x0,x1]) {
    box(.18,.65,4.9,x,0,-1.55,'#5b4b60',{cast:false});
    box(.22,.08,4.9,x,.65,-1.55,'#a494ac',{cast:false});
    box(.22,H,.25,x,0,-3.9,'#2a2132',{cast:false});
  }

  /* Windows with a live sky (drawn by the renderer) */
  const windows = [];
  for (const wx of [-4.6, 4.6]) {
    const sky = canvas(38, 32), t = tex(sky.c);
    plane(2.4, 2, new T.MeshBasicMaterial({map: t}), wx, 2.75, z0 + .02);
    const f = '#6e5040';
    box(2.6, .14, .16, wx, 3.75, z0 + .08, f, {cast: false}); box(2.6, .12, .16, wx, 1.68, z0 + .08, f, {cast: false});
    box(.14, 2.1, .16, wx - 1.25, 1.7, z0 + .08, f, {cast: false}); box(.14, 2.1, .16, wx + 1.25, 1.7, z0 + .08, f, {cast: false});
    box(.08, 2, .1, wx, 1.75, z0 + .06, f, {cast: false}); box(2.4, .06, .1, wx, 2.95, z0 + .06, f, {cast: false});
    box(2.9, .1, .42, wx, 1.58, z0 + .21, '#80604c');
    windows.push({canvas: sky, texture: t, x: wx, offset: wx < 0 ? 0 : 52});
  }
  // Curtains (static folds) frame each window.
  for (const wx of [-4.6, 4.6]) for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) box(.16, 2.6, .12, wx + s * (1.42 + i * .13), 1.45, z0 + .2 + (i % 2) * .05, i % 2 ? '#5b4a80' : '#6a5894', {cast: false});
  }

  /* Workstation helpers */
  const screens = {};
  function desk(x, w, agent) {
    const z = -3.3, d = 1.2, h = .88;
    box(w, .12, d, x, h, z, woodTop, {agent});
    for (const sx of [-1, 1]) box(.12, h, .12, x + sx * (w / 2 - .12), 0, z + .45, woodSide, {agent});
    box(.9, h, d - .1, x + w / 2 - .5, 0, z, woodSide, {agent});
    box(.7, .06, .02, x + w / 2 - .5, .55, z + .56, '#a07a5a', {cast: false});
    block(x, z, w, d);
    return h + .12;
  }
  function screen(agent, x, y, z, w, h, frame, glow) {
    box(w + .12, h + .12, .1, x, y - .06, z, frame, {agent: agent.replace(/2$/, '')});
    const pw = 192, ph = 112, sc = canvas(pw, ph), t = tex(sc.c);
    const m = plane(w, h, new T.MeshBasicMaterial({map: t}), x, y + h / 2, z + .051);
    screens[agent] = {canvas: sc, texture: t, mesh: m, glow, w: pw, h: ph};
  }
  function books(x, y, z, width, r) {
    const tones = ['#7770c5', '#4f9689', '#c97750', '#d8c48a', '#8a4a5a', '#5a6a9a', '#b7a1f6', '#e0d6c0'];
    let cx = x - width / 2;
    while (cx < x + width / 2 - .1) {
      const bw = .07 + r() * .07, bh = .26 + r() * .16;
      box(bw, bh, .3, cx + bw / 2, y, z, tones[Math.floor(r() * tones.length)], {cast: false});
      cx += bw + .01;
      if (r() > .86 && cx < x + width / 2 - .5) { box(.32, .12, .3, cx + .16, y, z, '#efe6dc', {cast: false}); cx += .36; }
    }
  }
  function shelf(x, z, w, h, r) {
    box(.08, h, .55, x - w / 2, 0, z, woodSide); box(.08, h, .55, x + w / 2, 0, z, woodSide);
    box(w, h, .04, x, 0, z - .26, '#4a3530', {cast: false});
    for (let i = 0; i < 4; i++) { const y = .1 + i * (h - .1) / 3.4; box(w, .06, .55, x, y, z, woodTop); if (i < 3) books(x, y + .06, z + .02, w - .14, r); }
    block(x, z, w + .1, .6);
  }
  function plant(x, z, scale, potColor, y = 0) {
    const g = new T.Group(); g.position.set(x, y, z); root.add(g);
    box(.5 * scale, .45 * scale, .5 * scale, 0, 0, 0, potColor, {parent: g});
    box(.56 * scale, .07 * scale, .56 * scale, 0, .4 * scale, 0, '#8a5a48', {parent: g});
    const leaves = [];
    for (let i = 0; i < 7; i++) {
      const pivot = new T.Group(); pivot.position.y = .45 * scale; pivot.rotation.y = i * 2.4; pivot.rotation.z = .35 + (i % 3) * .18;
      box(.1 * scale, (.7 + (i % 3) * .25) * scale, .26 * scale, 0, 0, 0, i % 2 ? '#5f9a63' : '#4b8455', {parent: pivot});
      g.add(pivot); leaves.push({pivot, base: pivot.rotation.z, phase: i * 1.7 + x});
    }
    if (!y) block(x, z, .55 * scale, .55 * scale);
    return leaves;
  }
  const r = rng(21);
  const plants = [];

  /* Codex: sketches, pinboard, lilac lamp */
  const deskTop = desk(-8.6, 3.2, 'codex');
  screen('codex', -8.9, deskTop + .12, -3.55, 1.1, .68, '#3b3550', accent.codex);
  box(.18, .12, .14, -8.9, deskTop, -3.55, '#3b3550', {agent: 'codex'});
  box(.8, .04, .28, -8.9, deskTop, -3.0, '#2e2a3c', {cast: false});
  box(.6, .02, .45, -7.6, deskTop, -3.1, '#efe6f4', {cast: false}); box(.06, .03, .36, -7.4, deskTop + .02, -3.1, '#b7a1f6', {cast: false});
  box(.4, .02, .3, -10, deskTop, -3.2, '#d8ccff', {cast: false});
  box(.08, .7, .08, -9.95, deskTop, -3.55, '#3b3550'); const codexShade=box(.36, .2, .3, -9.85, deskTop + .62, -3.45, '#b7a1f6');
  plane(2.6, 1.36, basic(corkboard(true)), -8.6, 2.85, z0 + .02);
  box(.1, 1.55, .1, -11.1, 0, -3.3, '#3b3550'); box(.4, .06, .4, -11.1, 0, -3.3, '#3b3550'); // floor lamp
  const lampShade = new T.Mesh(new T.CylinderGeometry(.16, .3, .34, 8), new T.MeshBasicMaterial({color: '#cdb8ff'}));
  lampShade.position.set(-11.1, 1.72, -3.3); root.add(lampShade);
  plants.push(...plant(-6.5, -3.5, 1.1, '#7770c5'));

  /* Centre: the shared game design table, with the stage board above it */
  const gTop = desk(0, 2.6);
  // A drafting board propped on the table with a level layout, and a character turnaround sheet beside it.
  box(1.2, .08, .9, -.35, gTop, -3.4, '#5a4636');
  const map = plane(1.08, .78, new T.MeshLambertMaterial({map: tex(levelMap())}), -.35, gTop + .09, -3.4, -Math.PI / 2);
  map.rotation.z = .04;
  box(.08, .5, .08, -.35, gTop, -3.9, '#5a4636');
  const sheet = plane(.62, .42, new T.MeshLambertMaterial({map: tex(sketchSheet())}), .62, gTop + .012, -2.95, -Math.PI / 2);
  sheet.rotation.z = -.18;
  // A controller for playtesting, dice for tuning, and a little figurine of the hero.
  box(.4, .07, .2, -.95, gTop, -2.9, '#2e2a3c'); box(.08, .02, .08, -1.07, gTop + .07, -2.9, '#8a86a0', {cast: false});
  for (const [dx, col] of [[.06, '#d4483a'], [.12, '#f3c26b'], [.09, '#5f9a63']]) box(.04, .02, .04, -.95 + dx + .02, gTop + .07, -2.9 + (col === '#f3c26b' ? -.04 : .03), col, {cast: false});
  box(.12, .12, .12, .2, gTop, -2.85, '#d4483a'); box(.1, .1, .1, .36, gTop, -2.8, '#f2ecf8');
  box(.12, .2, .1, .95, gTop, -3.55, '#f3ab81'); box(.1, .1, .1, .95, gTop + .2, -3.55, '#e0b48c');
  const boardCanvas = canvas(42, 22);
  const boardTex = tex(boardCanvas.c);
  const boardMesh = plane(2.6, 1.36, new T.MeshLambertMaterial({map: boardTex}), 0, 2.95, z0 + .02);
  shelf(-2.25, -3.7, 1.2, 2.5, r); shelf(2.25, -3.7, 1.2, 2.5, r);

  /* Claude: hardware, pegboard, amber monitor, rack */
  const cTop = desk(8.6, 3.2, 'claude');
  screen('claude', 8.4, cTop + .12, -3.55, 1.1, .68, '#4a3a36', accent.claude);
  box(.18, .12, .14, 8.4, cTop, -3.55, '#4a3a36', {agent: 'claude'});
  screen('claude2', 9.75, cTop + .1, -3.5, .55, .4, '#4a3a36', accent.claude);
  box(.8, .04, .28, 8.4, cTop, -3.0, '#2e2a3c', {cast: false});
  box(.7, .3, .4, 7.2, cTop, -3.2, '#c8553d'); box(.7, .06, .4, 7.2, cTop + .3, -3.2, '#9a3f2e');
  box(.5, .05, .4, 9.7, cTop, -3.0, '#3f7a5a', {cast: false});
  for (let i = 0; i < 4; i++) box(.06, .04, .06, 9.55 + i * .1, cTop + .05, -2.95, '#f3c26b', {cast: false});
  box(.14, .18, .14, 7.8, cTop, -2.85, '#e9e2d6'); // mug
  plane(2.5, 1.36, basic(pegboard()), 8.6, 2.85, z0 + .02);
  box(.95, 2.7, .9, 11.15, 0, -3.4, '#262431'); block(11.15, -3.4, 1, 1);
  const leds = [];
  for (let i = 0; i < 6; i++) {
    box(.8, .02, .02, 11.15, .4 + i * .38, -2.94, '#3a3848', {cast: false});
    for (let j = 0; j < 3; j++) { const m = new T.MeshBasicMaterial({color: '#3a3a3a'}); leds.push({mesh: box(.06, .06, .02, 10.85 + j * .12, .5 + i * .38, -2.94, m, {cast: false}), on: false}); }
  }

  /* Centre: rug, discussion table, table lamp */
  const rugMesh = plane(6, 3.38, new T.MeshLambertMaterial({map: tex(rug())}), 0, .012, 1.2, -Math.PI / 2);
  rugMesh.receiveShadow = true;
  const top = new T.Mesh(new T.CylinderGeometry(1.35, 1.35, .12, 14), woodTop);
  top.position.set(0, .82, 1.2); top.castShadow = top.receiveShadow = true; root.add(top);
  const leg = new T.Mesh(new T.CylinderGeometry(.18, .26, .78, 8), woodSide); leg.position.set(0, .39, 1.2); leg.castShadow = true; root.add(leg);
  box(1, .06, 1, 0, 0, 1.2, '#4e3832');
  block(0, 1.2, 2.6, 2.6);
  box(.3, .06, .3, -.55, .88, 1.15, '#2f2a3c', {cast: false});
  const shade = new T.Mesh(new T.CylinderGeometry(.14, .3, .28, 8), new T.MeshBasicMaterial({color: '#ffd59a'}));
  shade.position.set(.5, 1.3, 1.0); root.add(shade);
  box(.05, .38, .05, .5, .88, 1.0, '#6e5040'); box(.22, .04, .22, .5, .88, 1.0, '#6e5040');
  box(.5, .02, .36, -.2, .88, 1.55, '#efe6f4', {cast: false}); box(.36, .02, .28, .3, .9, 1.6, '#e2ecdd', {cast: false});
  box(.14, .16, .14, -.75, .88, 1.5, '#b7a1f6'); // table mug

  /* Front corners: reading nook and coffee counter */
  const bean = new T.Mesh(new T.SphereGeometry(.7, 9, 6), mat('#4f9689'));
  bean.scale.set(1, .55, 1); bean.position.set(-9.6, .36, 2.6); bean.castShadow = bean.receiveShadow = true; root.add(bean);
  block(-9.6, 2.6, 1.3, 1.3);
  plants.push(...plant(-11.2, 3.2, 1.4, '#c97750'));
  box(2.2, .95, .9, 10.6, 0, 2.9, woodSide); box(2.3, .08, 1, 10.6, .95, 2.9, '#d8cfc0'); block(10.6, 2.9, 2.3, 1);
  box(.5, .6, .45, 10.1, 1.03, 2.75, '#3b3550'); box(.3, .1, .2, 10.1, 1.25, 2.98, '#2a2534');
  box(.12, .14, .12, 11, 1.03, 2.7, '#e9e2d6'); box(.12, .14, .12, 11.2, 1.03, 2.95, '#f3ab81');
  plants.push(...plant(11.5, 2.9, .7, '#7770c5', 1.03));
  plants.push(...plant(-4.6, -3.79, .55, '#8fd4b7', 1.63));

  /* Trailing plants on the shelf tops */
  for (const sx of [-2.25, 2.25]) {
    box(.4, .3, .4, sx, 2.56, -3.7, sx < 0 ? '#c97750' : '#7770c5');
    for (let i = 0; i < 9; i++) {
      const side = i % 2 ? 1 : -1, k = Math.floor(i / 2);
      box(.16, .14, .1, sx + side * (.22 + k * .02), 2.75 - k * .32, -3.4 + (i % 3) * .05, i % 3 ? '#5f9a63' : '#4b8455', {cast: false});
    }
    plants.push(...plant(sx, -3.7, .42, '#c97750', 2.86).slice(0, 4));
  }

  /* String lights along the top of the wall: twinkle independently */
  const bulbs = [];
  for (let i = 0; i <= 46; i++) {
    const x = -11.5 + i * .5, sag = Math.abs(Math.sin((i / 46) * Math.PI * 4)) * .3, y = 4.55 - sag;
    box(.06, .03, .03, x + .25, y + .01, z0 + .06, '#2a2232', {cast: false});
    if (i % 2) continue;
    const m = new T.MeshBasicMaterial({color: ['#ffd27a', '#ffb4a2', '#cdb8ff', '#b3f5cc'][i / 2 % 4]});
    bulbs.push({mesh: box(.11, .13, .08, x, y - .13, z0 + .08, m, {cast: false}), base: m.color.clone(), phase: i * 1.37});
  }

  /* Wall clock */
  const clock = canvas(12, 12), clockTex = tex(clock.c);
  plane(.75, .75, new T.MeshBasicMaterial({map: clockTex, transparent: true, alphaTest: .5}), -6.85, 3.45, z0 + .02);

  /* Lights */
  const lights = {
    ambient: new T.AmbientLight('#8a7cae', 2.6),
    hemi: new T.HemisphereLight('#b8a8e8', '#6a4030', 1.2),
    sky: new T.DirectionalLight('#9aa8ff', 1.2),
    table: new T.PointLight('#ffc47a', 7, 7, 1),
    desk: {}
  };
  lights.sky.position.set(-6, 10, -12); lights.sky.target.position.set(0, 0, 1);
  lights.sky.castShadow = true;
  Object.assign(lights.sky.shadow.camera, {left: -15, right: 15, top: 9, bottom: -9, near: 1, far: 40});
  lights.sky.shadow.mapSize.set(1024, 1024); lights.sky.shadow.bias = -.0015;
  lights.table.position.set(.5, 1.45, 1.1);
  root.add(lights.ambient, lights.hemi, lights.sky, lights.sky.target, lights.table);
  for (const [agent, x] of [['codex', -8.9], ['claude', 8.4]]) {
    const l = new T.PointLight(accent[agent], 2, 5.5, 1); l.position.set(x, 1.7, -2.6); root.add(l); lights.desk[agent] = l;
  }
  // A warm work light over the design table.
  lights.design = new T.PointLight('#ffd9a0', 2.2, 5, 1); lights.design.position.set(0, 1.8, -2.6); root.add(lights.design);
  lights.lamp = new T.PointLight('#d0b8ff', 5, 5, 1); lights.lamp.position.set(-11, 1.6, -2.8); root.add(lights.lamp);

  /* Light shafts from the windows: additive, dithered fade */
  // A soft shaft in a few hard bands, fading toward the floor and at the edges.
  const shaftCanvas = canvas(12, 24);
  for (let y = 0; y < 24; y++) for (let x = 0; x < 12; x++) {
    const a = Math.min(1, Math.min(x + 1, 12 - x) / 3) * Math.max(0, 1 - y / 24);
    shaftCanvas.px(x, y, 1, 1, 'rgba(255,255,255,' + (Math.round(a * 4) / 4).toFixed(2) + ')');
  }
  const shaftTex = tex(shaftCanvas.c);
  const shaftMat = new T.MeshBasicMaterial({map: shaftTex, color: '#8b93d8', transparent: true, opacity: .11, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide});
  for (const wx of [-4.6, 4.6]) {
    const g = new T.BufferGeometry(), sx = .9;
    g.setAttribute('position', new T.Float32BufferAttribute([wx - 1.1, 3.7, z0 + .05, wx + 1.1, 3.7, z0 + .05, wx - 1.1 + sx, 0.02, 1.6, wx + 1.1 + sx, 0.02, 1.6], 3));
    g.setAttribute('uv', new T.Float32BufferAttribute([0, 1, 1, 1, 0, 0, 1, 0], 2));
    g.setIndex([0, 2, 1, 1, 2, 3]);
    root.add(new T.Mesh(g, shaftMat));
  }

  const spots = {
    desk: {codex: [-8.6, -2.25], claude: [8.6, -2.25]},
    seat: {codex: [-1.95, 1.05], claude: [1.95, 1.05]},
    front: {codex: [-3.8, 3.1], claude: [3.8, 3.1]},
    favourite: {codex: [-2.25, -2.5], claude: [10.6, 1.9]},
    near: {codex: [-6.4, -2.3], claude: [6.6, -2.3]},
    // Where both agents gather at the design table (handoffs, reviewing the board together).
    design: {codex: [-.75, -2.2], claude: [.75, -2.2]},
    pois: [[-4.6, -3.2], [4.6, -3.2], [-2.25, -3.0], [2.25, -3.0], [9.6, 1.95], [-8.2, 2.5], [-5, 2.7], [5.2, 2.6], [-1.2, -1.2], [3.6, .4]]
  };
  // Chairs are behind the upright characters; their legs remain on the floor.
  for(const group of [spots.desk, spots.seat]) for(const [agent,[x,z]] of Object.entries(group)) {
    box(.72,.1,.6,x,.42,z,'#3c3449');
    box(.72,.65,.08,x,.48,z-.24,accent[agent]);
    for(const dx of [-.27,.27]) for(const dz of [-.22,.22]) box(.07,.42,.07,x+dx,0,z+dz,'#302a38');
  }
  const detail = workshopDetail({T, root, box, mat, block, deskTop, cTop, gTop});
  const hub = helperHub({T, root, box, mat, block, tex});
  const tray = new T.Group(); tray.position.set(1.15,1,-3.05); root.add(tray);
  box(.8,.07,.55,0,0,0,'#473d56',{parent:tray});
  const sheets=[];
  for(let i=0;i<40;i++){const sheet=box(.63,.018,.43,(i%3-1)*.025,.08+i*.024,0,'#f3e9cc',{parent:tray,cast:false});sheet.visible=false;sheets.push(sheet);}
  return {root, fixtures:[{id:'table',label:'Meeting table lamp',light:lights.table,meshes:[shade]}, {id:'floor',label:'Workshop floor lamp',light:lights.lamp,meshes:[lampShade]}, {id:'codex',label:'Codex desk lamp',light:lights.desk.codex,meshes:[codexShade]}], screens, windows, leds, plants, bulbs, lights, shaftMat, tray, sheets, board: {mesh:boardMesh,canvas: boardCanvas, texture: boardTex}, clock: {canvas: clock, texture: clockTex},
    obstacles, pick, spots, detail, hub, steam: [[7.8, 1.15, -2.85], [-.75, 1.06, 1.5], [11.2, 1.2, 2.95]], dust: windows.map(w => w.x), paper: paper()};
}


/* ---------- Workshop detail: lived-in props, plus the few that show real state ---------- */
// Everything that moves is returned for studio3d.js to animate. Decorations never use the red or yellow
// signal colours of the rack beacon and the question lamps, so a glance at those stays meaningful.
function workshopDetail({T, root, box, mat, block, deskTop, cTop, gTop}) {
  const glow = color => new T.MeshBasicMaterial({color});
  const props = [];
  const prop = (mesh, label, interact) => { mesh.userData.kind = 'prop'; mesh.userData.label = label; mesh.userData.interact = interact; props.push(mesh); return mesh; };

  // Desk mats under the keyboards, cable trays and a few drooping cables behind each desk.
  box(1.5, .014, .55, -8.9, deskTop, -3.0, '#3a3156', {cast: false});
  box(1.5, .014, .55, 8.4, cTop, -3.0, '#4a2f2a', {cast: false});
  for (const [x, cols] of [[-8.6, ['#7770c5', '#2e2a3c', '#8fd4b7']], [8.6, ['#c97750', '#2e2a3c', '#f3c26b']]]) {
    box(2.6, .06, .2, x, .62, -3.82, '#2a2533', {cast: false});
    cols.forEach((c, i) => box(.03, .58 - i * .1, .03, x - .5 + i * .45, .04 + i * .1, -3.78, c, {cast: false}));
  }

  // Headphones hung over a monitor corner, sticky notes on the bezels.
  function headphones(x, y, z, side, color) {
    box(.05, .26, .1, x, y, z, '#2e2a3c', {cast: false});
    box(.2, .05, .1, x - side * .08, y + .26, z, '#2e2a3c', {cast: false});
    box(.08, .16, .14, x, y - .08, z + .07, color, {cast: false});
    box(.08, .16, .14, x, y - .08, z - .07, color, {cast: false});
  }
  headphones(-8.28, deskTop + .5, -3.55, 1, '#b7a1f6');
  headphones(7.78, cTop + .5, -3.55, -1, '#f3ab81');
  for (const [x, y, c] of [[-9.38, deskTop + .7, '#f6e7a6'], [-8.45, deskTop + .12, '#8fd4b7'], [8.88, cTop + .72, '#f6e7a6'], [7.98, cTop + .16, '#cdb8ff'], [9.95, cTop + .46, '#8fd4b7']])
    box(.1, .1, .012, x, y, -3.49, c, {cast: false});

  // Codex: a pencil cup and a rack of finished game cartridges.
  box(.14, .16, .14, -9.55, deskTop, -2.88, '#7770c5');
  for (const [dx, c] of [[-.03, '#f3c26b'], [.02, '#8fd4b7'], [.04, '#e8706a']]) box(.02, .14, .02, -9.55 + dx, deskTop + .16, -2.88 + dx, c, {cast: false});
  box(.5, .03, .16, -7.25, deskTop, -3.55, '#5a4636', {cast: false});
  ['#7770c5', '#4f9689', '#c97750', '#d8c48a', '#5a6a9a'].forEach((c, i) => {
    box(.07, .17, .13, -7.43 + i * .09, deskTop + .03, -3.55, c, {cast: false});
    box(.072, .05, .132, -7.43 + i * .09, deskTop + .12, -3.55, '#efe6dc', {cast: false});
  });

  // A desk phone each: its handset rattles and the lamp on the monitor pulses while that agent waits for you.
  const phones = {}, lamps = {};
  for (const [id, x, z, top, lampX] of [['codex', -9.7, -2.84, deskTop, -8.42], ['claude', 7.2, -2.84, cTop, 8.88]]) {
    box(.3, .07, .2, x, top, z, '#2e2a3c', {cast: false});
    box(.08, .02, .08, x + .08, top + .07, z + .03, '#8a86a0', {cast: false});
    const handset = box(.32, .05, .08, x, top + .07, z - .05, id === 'codex' ? '#b7a1f6' : '#f3ab81', {cast: false});
    phones[id] = {mesh: handset, x, y: handset.position.y};
    const m = glow('#4a4558');
    lamps[id] = {mesh: box(.1, .1, .1, lampX, top + .88, -3.55, m, {cast: false}), material: m};
  }

  // The rack's beacon: red when the latest task failed or is blocked, yellow when a task waits for you.
  box(.24, .05, .24, 11.15, 2.7, -3.4, '#3a3848', {cast: false});
  const beaconMat = glow('#3c3a46');
  const beacon = box(.16, .16, .16, 11.15, 2.75, -3.4, beaconMat, {cast: false});

  // A bell on the design table: rung when a task finishes (or when clicked).
  const bell = new T.Group(); bell.position.set(-1.12, gTop, -3.5); root.add(bell);
  box(.24, .03, .24, 0, 0, 0, '#4e3832', {parent: bell, cast: false});
  const dome = new T.Mesh(new T.CylinderGeometry(.05, .12, .12, 8), mat('#e8c25a')); dome.position.y = .09; bell.add(dome);
  box(.04, .04, .04, 0, .15, 0, '#f6dc8a', {parent: bell, cast: false});
  const ring = {t: 0};
  prop(dome, 'Ring the bell', () => { ring.t = 1.2; });

  // The robot Claude is building, on a crate between the shelf and Claude's desk.
  box(.72, .36, .6, 5.9, 0, -3.45, '#8a5a40');
  box(.74, .04, .62, 5.9, .36, -3.45, '#a06c48', {cast: false});
  block(5.9, -3.45, .75, .65);
  const robot = new T.Group(); robot.position.set(5.85, .4, -3.45); root.add(robot);
  box(.36, .34, .26, 0, 0, 0, '#c9ccd6', {parent: robot});
  box(.2, .1, .02, 0, .14, .135, '#7c8090', {parent: robot, cast: false});
  const arm = new T.Group(); arm.position.set(-.22, .3, 0); robot.add(arm);
  box(.08, .26, .08, 0, -.26, 0, '#aeb2bf', {parent: arm});
  const head = new T.Group(); head.position.y = .36; robot.add(head);
  box(.3, .22, .24, 0, 0, 0, '#d6d9e2', {parent: head});
  const eyeMat = glow('#2b3a36');
  box(.2, .06, .02, 0, .09, .125, eyeMat, {parent: head, cast: false});
  box(.03, .16, .03, .08, .22, 0, '#7c8090', {parent: head, cast: false});
  const tipMat = glow('#3a4a6a');
  box(.06, .06, .06, .08, .38, 0, tipMat, {parent: head, cast: false});
  box(.26, .08, .08, 6.12, .4, -3.3, '#aeb2bf', {cast: false});              // the right arm, not fitted yet
  box(.04, .03, .2, 6.1, .4, -3.58, '#f3ab81', {cast: false});               // screwdriver
  const wave = {t: 0};
  for (const part of [head.children[0], robot.children[0]]) prop(part, 'Say hello to the robot', () => { wave.t = 1.6; });

  return {phones, lamps, beacon: {mesh: beacon, material: beaconMat}, bell: {group: bell, ring}, robot: {group: robot, head, arm, eyeMat, tipMat, wave}, props};
}

/* ---------- The Helper Hub: where helper (child) agents go to work on their little laptops ---------- */
// A low kids' table on its own mint rug in the middle of the workshop floor, right of the discussion rug.
// Three stools per parent (Codex lilac on the left, Claude Code orange on the right), a laptop at every
// stool and a shared charging dock between the two halves. Seats are behind the table, facing the camera.
export const HUB = {x: 5.9, x0: 3.55, x1: 8.25, z0: -1.35, z1: -.3, top: .36, seatZ: -1.12, seatY: .4, approachZ: -1.75, laptopZ: -.78,
  cols: {codex: [3.95, 4.65, 5.35], claude: [6.45, 7.15, 7.85]}, perAgent: 3};
// Seat records, Codex's three first. 'at' is where a seated helper stands its sprite (y = seatY, on a stool);
// 'approach' is the free floor behind the table that a walking helper reaches before stepping onto the stool.
export function hubSeats() {
  return ['codex', 'claude'].flatMap(agent => HUB.cols[agent].map((x, index) => ({
    id: agent + '-' + index, agent, index, at: [x, HUB.seatZ], y: HUB.seatY, approach: [x, HUB.approachZ], laptop: [x, HUB.top, HUB.laptopZ], facing: 1})));
}
// Seats in use and the "+N" overflow per parent, from helper counts only (no identities exist to show).
export function hubOccupancy(counts) {
  const out = {};
  for (const agent of ['codex', 'claude']) {
    const n = Math.max(0, Math.floor(Number(counts?.[agent]) || 0));
    out[agent] = {seated: Math.min(n, HUB.perAgent), overflow: Math.max(0, n - HUB.perAgent)};
  }
  return out;
}
// The "+N" sign's pixels: a framed plate wide enough for every digit of N (never capped), as fill rectangles
// [x, y, w, h, colour]. Digits are 3x5 with one pixel between them.
const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
export function overflowArt(n) {
  const text = String(Math.max(0, Math.floor(Number(n) || 0))), ink = '#2a2338';
  const w = 7 + text.length * 4 + 2, h = 7;
  const rects = [[0, 0, w, h, ink], [1, 1, w - 2, h - 2, '#fbf7ff'], [2, 3, 3, 1, ink], [3, 2, 1, 3, ink]];
  [...text].forEach((d, k) => [...DIGITS[+d]].forEach((b, i) => { if (b === '1') rects.push([7 + k * 4 + i % 3, 1 + Math.floor(i / 3), 1, 1, ink]); }));
  return {text: '+' + text, w, h, rects};
}
function hubRug() {
  const {c, px} = canvas(80, 34);
  px(0, 0, 80, 34, '#8fd4b7'); px(2, 2, 76, 30, '#2f6b66'); px(4, 4, 72, 26, '#37786f');
  px(4, 4, 36, 1, '#b7a1f6'); px(4, 29, 36, 1, '#b7a1f6'); px(40, 4, 36, 1, '#f3ab81'); px(40, 29, 36, 1, '#f3ab81');
  for (let x = 6; x < 76; x += 4) { px(x, 2, 2, 1, '#d9f5ea'); px(x, 31, 2, 1, '#d9f5ea'); }
  for (let i = 0; i < 6; i++) { // a little pixel laptop woven under every stool
    const x = 8 + i * 11 + (i > 2 ? 2 : 0), y = 9;
    px(x, y, 7, 5, '#24524c'); px(x + 1, y + 1, 5, 3, i < 3 ? '#b7a1f6' : '#f3ab81'); px(x - 1, y + 5, 9, 2, '#24524c');
  }
  for (let y = 0; y < 34; y += 2) { px(0, y, 1, 1, '#d9f5ea'); px(79, y + 1, 1, 1, '#d9f5ea'); }
  return c;
}
function hubBanner() {
  const {c, px} = canvas(48, 6);
  px(0, 0, 48, 6, '#24524c'); px(0, 0, 48, 1, '#8fd4b7'); px(0, 5, 48, 1, '#1b3d39');
  px(3, 1, 5, 3, '#d9f5ea'); px(4, 2, 3, 1, '#7dff9a'); px(2, 4, 7, 1, '#d9f5ea');   // laptop icon (left quarter)
  return c;
}
function helperHub({T, root, box, mat, block, tex}) {
  const {x, x0, x1, top, seatZ, laptopZ} = HUB, glow = color => new T.MeshBasicMaterial({color});
  const rugMesh = new T.Mesh(new T.PlaneGeometry(5.2, 2.2), new T.MeshLambertMaterial({map: tex(hubRug())}));
  rugMesh.rotation.x = -Math.PI / 2; rugMesh.position.set(x, .013, -.95); rugMesh.receiveShadow = true; root.add(rugMesh);
  // The table: a kids'-height top on four legs, its front skirt carrying the hub's banner.
  box(x1 - x0 - .1, .05, .62, x, top - .05, -.66, '#c99a6a');
  box(x1 - x0 - .1, .015, .64, x, top, -.66, '#d8ae7e', {cast: false});
  for (const lx of [x0 + .12, x1 - .12]) for (const lz of [-.92, -.4]) box(.07, top - .05, .07, lx, 0, lz, '#8a5a40');
  const banner = new T.Mesh(new T.PlaneGeometry(2.4, .3), new T.MeshBasicMaterial({map: tex(hubBanner())}));
  banner.position.set(x, .17, -.33); root.add(banner);
  block((x0 + x1) / 2, (HUB.z0 + HUB.z1) / 2, x1 - x0, HUB.z1 - HUB.z0);
  // Bunting on two poles behind the stools: lilac on Codex's half, orange on Claude Code's.
  for (const px of [x0 - .05, x1 + .05]) box(.05, 1.45, .05, px, 0, -1.42, '#6e5040');
  box(x1 - x0 + .1, .015, .015, x, 1.42, -1.42, '#d9cfc0', {cast: false});
  for (let i = 0; i < 11; i++) {
    const fx = x0 + .2 + i * (x1 - x0 - .4) / 10, sag = Math.sin(i / 10 * Math.PI) * .12;
    box(.16, .1, .012, fx, 1.3 - sag, -1.42, fx < x ? '#b7a1f6' : '#f3ab81', {cast: false});
    box(.08, .06, .012, fx, 1.24 - sag, -1.42, fx < x ? '#9b87d8' : '#e8956a', {cast: false});
  }
  // Stools with a cushion in the parent's colour, and a laptop at every seat.
  const laptops = [];
  for (const seat of hubSeats()) {
    const [sx] = seat.at, accentColor = seat.agent === 'codex' ? '#b7a1f6' : '#f3ab81';
    const stool = new T.Mesh(new T.CylinderGeometry(.12, .14, HUB.seatY - .06, 8), mat('#5a4636'));
    stool.position.set(sx, (HUB.seatY - .06) / 2, seatZ); stool.castShadow = true; root.add(stool);
    box(.26, .05, .24, sx, HUB.seatY - .06, seatZ, accentColor, {cast: false});
    box(.4, .022, .26, sx, top + .015, laptopZ, '#8e92a4', {cast: false});              // base and keyboard
    box(.32, .004, .1, sx, top + .037, laptopZ - .06, '#3a3848', {cast: false});
    // The lid hinges on the edge nearest the camera; open, its silver back (with a logo in the parent's colour,
    // lit while the helper types) faces the room. Closed, it lies on the base and the logo is dark.
    const lid = new T.Group(); lid.position.set(sx, top + .037, laptopZ + .13); root.add(lid);
    box(.4, .02, .26, 0, 0, -.13, '#c9ccd6', {parent: lid, cast: false});
    box(.4, .004, .02, 0, .02, -.25, '#8e92a4', {parent: lid, cast: false});
    const logoMat = glow('#5a5e6e'), screenMat = glow('#12111a');
    box(.12, .006, .1, 0, .02, -.14, logoMat, {parent: lid, cast: false});
    const screenMesh = box(.36, .004, .22, 0, -.005, -.13, screenMat, {parent: lid, cast: false});
    laptops.push({seat, lid, logoMat, screenMat, screenMesh, accent: accentColor, mode: '', open: 0});
  }
  // The shared charging dock: a light per laptop, green while that laptop sits closed and charging.
  box(.34, .12, .36, x, top + .015, -.7, '#2a2533');
  box(x1 - x0 - .5, .012, .03, x, top + .015, -.42, '#2a2533', {cast: false});
  const leds = [0, 1, 2, 3, 4, 5].map(i => {   // on top of the dock: Codex's column left, Claude Code's right
    const m = glow('#2f3a32'); box(.08, .012, .07, x + (i < 3 ? -.08 : .08), top + .135, -.8 + (i % 3) * .1, m, {cast: false}); return m;
  });
  return {seats: hubSeats(), laptops, leds, banner,
    sign: {text: 'Helper Hub', room: 'workshop', at: [x, .17, -.32], width: 2.4},
    overflow: {codex: [x0 - .55, .55, -.5], claude: [x1 + .55, .55, -.5]}};
}

/* ---------- Pure helpers (no DOM, no three.js): what the workshop's live details show ---------- */
// Rack lights: how often they change and how many flip at once follows how many tasks run (any project).
export function rackPace(input) {
  const load = Array.isArray(input?.running) ? input.running.length : input?.active ? 1 : 0;
  if (!load) return {load, interval: 900, chance: .06, warm: 0};
  return {load, interval: Math.max(110, 320 - (load - 1) * 70), chance: Math.min(.45, .18 + load * .07), warm: Math.min(.4, .1 * load)};
}
const failed = new Set(['blocked', 'error', 'stopped', 'interrupted']);
// 'fail' only from a recorded failure of the latest task (Relay's own page), 'ask' when something waits for
// the user, else null. The widget sends counts instead of the latest task: those only ever mean 'ask'.
export function beaconFor(input) {
  if (!input) return null;
  if (!input.active && failed.has(input.latest?.state)) return 'fail';
  if (input.latest?.state === 'asking' || input.latest?.state === 'paused') return 'ask';
  if (input.attention && typeof input.attention === 'object') return 'ask';
  if (Number(input.attention) > 0 || Number(input.asking) > 0) return 'ask';
  return null;
}
// What each monitor shows: 'off' (agent offline), 'rest' (asleep on a usage limit), 'diff' (checking work),
// 'code' (working), 'ask' (waiting for your answer) or 'idle' (screensaver).
export function screenMode(input, intentAgent, id) {
  if (input?.agents?.[id] === false) return 'off';
  if (!intentAgent) return 'idle';
  if (intentAgent.place === 'bed') return 'rest';
  if (intentAgent.working) return intentAgent.bubble === 'look' ? 'diff' : 'code';
  if (intentAgent.attention) return 'ask';
  return 'idle';
}
// Helper (child) agents per parent agent, from the running list's counts only.
export function helperCounts(running) {
  const out = {codex: 0, claude: 0};
  for (const r of running || []) if (r && r.agent in out && Number(r.helpers) > 0) out[r.agent] += Math.floor(Number(r.helpers));
  return out;
}
// 0 by day, 1 at night, easing in 18:30–19:30 and out 05:30–07:00.
export function nightFactor(hour) {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 19.5 || h < 5.5) return 1;
  if (h >= 18.5) return h - 18.5;
  if (h < 7) return 1 - (h - 5.5) / 1.5;
  return 0;
}
// Outside the window: a shooting star now and then (night only), and a train along the elevated line.
// Both are pure functions of the clock, so the two windows and every redraw agree.
export function shootingStar(ms) {
  const period = 37000, length = 1200, n = Math.floor(ms / period), k = (ms - n * period) / length;
  if (k < 0 || k >= 1) return null;
  const r = rng(n + 1);
  return {x: Math.floor(10 + r() * 110), y: Math.floor(2 + r() * 8), k, dir: r() < .5 ? -1 : 1};
}
export function trainAt(ms) {
  const period = 83000, crossing = 16000, k = (ms % period) / crossing;
  return k < 1 ? Math.round(-40 + k * 190) : null;
}
// The monitor picture: a pure function of mode, time and agent, drawn with px(x, y, w, h, colour).
// Frame changes are quantised, so the caller can skip redraws when screenFrame() has not changed.
export function screenFrame(mode, t) {
  return mode === 'code' ? Math.floor(t / 140) : mode === 'diff' ? Math.floor(t / 260) : mode === 'off' ? 0 : Math.floor(t / 500);
}
export function drawScreenArt(px, {mode, t = 0, color, w = 192, y0 = 38, y1 = 94, seed = 1}) {
  const f = screenFrame(mode, t), h = y1 - y0;
  if (mode === 'off') { px(w - 30, y0 + 6, 18, 2, '#ffffff10'); return; }
  if (mode === 'rest') { if (f % 4 !== 3) px(w - 16, y1 - 8, 4, 4, '#6fb79c'); return; }
  if (mode === 'ask') {
    const on = f % 2 === 0, c = on ? '#2a1f08' : '#f3c26b', cx = Math.floor(w / 2) - 6;
    px(0, y0 - 2, w, h + 4, on ? '#f3c26b' : '#3a2c10');
    px(cx, y0 + 6, 12, 4, c); px(cx + 10, y0 + 10, 4, 10, c); px(cx + 4, y0 + 20, 8, 4, c); px(cx + 4, y0 + 24, 4, 8, c); px(cx + 4, y0 + 38, 4, 4, c);
    return;
  }
  if (mode === 'idle') { // a drifting diamond logo over a few dim stars
    const r = rng(seed); for (let i = 0; i < 9; i++) px(Math.floor(r() * w), y0 + Math.floor(r() * h), 2, 2, '#ffffff18');
    const span = w - 24, x = Math.abs((f * 7) % (2 * span) - span), y = Math.abs((f * 5) % (2 * (h - 18)) - (h - 18));
    for (let d = 0; d < 8; d++) { px(x + 8 - d, y0 + y + d, d * 2 + 1, 1, color); px(x + 8 - d, y0 + y + 16 - d, d * 2 + 1, 1, color); }
    return;
  }
  const rows = 6, lh = Math.floor(h / rows);
  if (mode === 'diff') { // a review: added and removed lines scrolling past, with a progress bar
    for (let i = 0; i < rows; i++) {
      const r = rng(seed * 131 + f + i), kind = r(), y = y0 + i * lh;
      const c = kind < .3 ? '#3f9a6b' : kind < .5 ? '#c8553d' : '#ffffff30';
      px(4, y + 1, 6, lh - 3, c); px(14, y + 2, 20 + Math.floor(r() * (w - 60)), lh - 5, kind < .5 ? c + 'b0' : '#ffffff40');
    }
    px(4, y1 + 1, w - 8, 2, '#ffffff20'); px(4, y1 + 1, Math.floor((w - 8) * ((f % 24) / 23)), 2, color);
    return;
  }
  // 'code': lines of syntax-coloured blocks scroll up; the last line is being typed with a blinking cursor.
  const line = Math.floor(f / 12), typed = f % 12;
  for (let i = 0; i < rows; i++) {
    const r = rng(seed * 977 + line + i), y = y0 + i * lh, indent = Math.floor(r() * 4) * 8;
    let x = 4 + indent;
    const tokens = 2 + Math.floor(r() * 4), last = i === rows - 1;
    for (let k = 0; k < tokens; k++) {
      if (last && k * 3 > typed) break;
      const tw = 6 + Math.floor(r() * 26), c = k === 0 ? color : r() < .3 ? '#8fd4b7' : '#e8e2f0';
      if (x + tw > w - 6) break;
      px(x, y + 2, tw, lh - 5, c); x += tw + 5;
    }
    if (last && f % 6 < 3) px(x, y + 1, 5, lh - 3, '#ffffff');
  }
}
