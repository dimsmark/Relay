// The workshop's live details: pure state → picture rules (no browser), and the viewer serving every module.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {rackPace, beaconFor, screenMode, helperCounts, hubOccupancy, overflowArt, hubSeats, HUB, nightFactor, shootingStar, trainAt, drawScreenArt, screenFrame, buildRoom} from '../public/studio-room.js';
import {interpret, navigator} from '../public/studio-life.js';
import * as T from '../public/three.module.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('rack lights calm down with nothing running and speed up with load', () => {
  const idle = rackPace({running: []});
  assert.equal(idle.load, 0);
  assert.equal(idle.warm, 0, 'no warm (blue) flicker when idle');
  let prev = idle;
  for (let n = 1; n <= 6; n++) {
    const p = rackPace({running: Array.from({length: n}, () => ({agent: 'codex'}))});
    assert.equal(p.load, n);
    assert.ok(p.interval < prev.interval || p.interval === 110, 'faster with more tasks');
    assert.ok(p.chance >= prev.chance && p.chance <= .45);
    assert.ok(p.interval >= 110, 'never faster than the room can draw at its normal rate');
    prev = p;
  }
  assert.equal(rackPace({active: {agent: 'claude'}}).load, 1, 'an active task without a running list counts as one');
  assert.equal(rackPace(undefined).load, 0);
});

test('the rack beacon is red only for a recorded failure, yellow only when something waits for you', () => {
  assert.equal(beaconFor({}), null);
  assert.equal(beaconFor(null), null);
  for (const state of ['blocked', 'error', 'stopped', 'interrupted']) assert.equal(beaconFor({latest: {state}}), 'fail', state);
  assert.equal(beaconFor({latest: {state: 'error'}, active: {agent: 'codex'}}), null, 'a running task replaces an older failure');
  assert.equal(beaconFor({latest: {state: 'done'}}), null);
  assert.equal(beaconFor({latest: {state: 'asking'}}), 'ask');
  assert.equal(beaconFor({latest: {state: 'paused'}}), 'ask');
  assert.equal(beaconFor({attention: {agent: 'claude', label: 'Needs your answers'}}), 'ask');
  // The embedded widget sends counts only: those mean "needs you", never a failure it cannot see.
  assert.equal(beaconFor({attention: 2, asking: 0}), 'ask');
  assert.equal(beaconFor({attention: 0, asking: 1}), 'ask');
  assert.equal(beaconFor({attention: 0, asking: 0}), null);
});

test('monitors follow what each agent is really doing', () => {
  const pick = (input, id) => screenMode(input, interpret(input).agents[id], id);
  assert.equal(pick({}, 'codex'), 'idle');
  assert.equal(pick({agents: {codex: false, claude: true}}, 'codex'), 'off');
  assert.equal(pick({limits: {claude: {resetAt: Date.now() + 3600e3}}}, 'claude'), 'rest');
  assert.equal(pick({active: {agent: 'claude', mode: 'solo', step: 0, phase: 'Build'}}, 'claude'), 'code');
  assert.equal(screenMode({}, {place: 'desk', working: true, bubble: 'look'}, 'codex'), 'diff');
  assert.equal(screenMode({}, {place: 'front', working: false, attention: true}, 'claude'), 'ask');
  assert.equal(screenMode({}, undefined, 'claude'), 'idle');
});

test('helper counts come from the running list only', () => {
  assert.deepEqual(helperCounts(undefined), {codex: 0, claude: 0});
  assert.deepEqual(helperCounts([{agent: 'claude', helpers: 2}, {agent: 'claude', helpers: '3'}, {agent: 'codex', helpers: 0}, {agent: 'other', helpers: 4}, {agent: 'codex', helpers: -1}, null]), {codex: 0, claude: 5});
});

test('night eases in after sunset and out at dawn', () => {
  assert.equal(nightFactor(12), 0);
  assert.equal(nightFactor(18.5), 0);
  assert.equal(nightFactor(19), .5);
  assert.equal(nightFactor(19.5), 1);
  assert.equal(nightFactor(23.9), 1);
  assert.equal(nightFactor(0), 1);
  assert.equal(nightFactor(5.5), 1);
  assert.ok(Math.abs(nightFactor(6.25) - .5) < 1e-9);
  assert.equal(nightFactor(7), 0);
  assert.equal(nightFactor(24 + 12), 0, 'hours wrap');
});

test('shooting stars and trains are rare, brief and the same for both windows', () => {
  let stars = 0, trains = 0;
  for (let ms = 0; ms < 600000; ms += 100) { if (shootingStar(ms)) stars++; if (trainAt(ms) !== null) trains++; }
  assert.ok(stars > 0 && stars / 6000 < .05, 'a star is visible under 5% of the time: ' + stars);
  assert.ok(trains > 0 && trains / 6000 < .25, 'a train is visible under a quarter of the time: ' + trains);
  assert.deepEqual(shootingStar(37000 * 3 + 200), shootingStar(37000 * 3 + 200), 'deterministic');
  const a = shootingStar(37000 * 4 + 10), b = shootingStar(37000 * 4 + 1100);
  assert.equal(a.x, b.x); assert.ok(b.k > a.k, 'one streak moves along its path');
  assert.equal(trainAt(0), -40);
  assert.ok(trainAt(15999) > 140, 'the train has left the skyline by the end of its crossing');
});

test('monitor art stays on the screen, is still under reduced motion, and moves while working', () => {
  const record = (mode, t) => {
    const out = [];
    drawScreenArt((x, y, w, h, c) => out.push([x, y, w, h, c]), {mode, t, color: '#f3ab81', seed: 2});
    return out;
  };
  for (const mode of ['code', 'diff', 'idle', 'ask', 'rest', 'off']) for (const t of [0, 777, 12345, 98765]) {
    for (const [x, y, w, h, c] of record(mode, t)) {
      assert.ok(x >= 0 && y >= 0 && x + w <= 192 && y + h <= 112, mode + ' draws inside the screen: ' + [x, y, w, h]);
      assert.match(c, /^#[0-9a-f]{6}([0-9a-f]{2})?$/i, 'plain colours only');
    }
    assert.deepEqual(record(mode, t), record(mode, t), mode + ' is a pure function of time');
  }
  // Reduced motion passes t = 0: one fixed frame.
  assert.equal(screenFrame('code', 0), 0);
  assert.notDeepEqual(record('code', 0), record('code', 140 * 13), 'code scrolls and types while working');
  assert.notDeepEqual(record('diff', 0), record('diff', 260 * 5), 'the review scrolls');
  assert.notDeepEqual(record('idle', 0), record('idle', 500 * 3), 'the screensaver drifts');
  assert.ok(record('off', 0).length <= 1, 'an offline screen is dark');
  // Frames are quantised, so a redraw is skipped until the picture really changes.
  assert.equal(screenFrame('idle', 100), screenFrame('idle', 400));
  assert.notEqual(screenFrame('code', 100), screenFrame('code', 400));
});

test('the viewer allows every module the Studio imports, including the room add-ons', () => {
  const source = fs.readFileSync(path.join(root, 'studio-widget.mjs'), 'utf8');
  const list = source.match(/const allowed=new Set\(\[([^\]]+)\]/)[1];
  const allowed = new Set([...list.matchAll(/'([^']+)'/g)].map(m => m[1]));
  for (const match of source.matchAll(/allowed\.add\('\/([^']+)'\)/g)) allowed.add(match[1]);
  assert.ok(allowed.has('studio-ambient.js'), 'the shared ambient module is served');
  // Walk the import graph from the viewer's entry script; every local module must be on the list.
  const seen = new Set(), queue = ['studio-widget.js'];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const full = path.join(root, 'public', file);
    if (!fs.existsSync(full)) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const m of text.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]\.\/([^'"]+)['"]|import\(\s*['"]\.\/([^'"]+)['"]\s*\)/g)) queue.push(m[1] || m[2]);
  }
  assert.ok(seen.has('studio3d.js') && seen.has('studio-room.js') && seen.has('studio-lounge.js'), 'the walk reaches the 3D room: ' + [...seen]);
  for (const file of seen) assert.ok(allowed.has(file), file + ' is imported by the Studio but not served to the widget');
});

test('decorative detail never forces the fast frame loop', () => {
  const source = fs.readFileSync(path.join(root, 'public/studio3d.js'), 'utf8');
  const moving = source.match(/const moving=([^;]+);/)[1];
  for (const word of ['beacon', 'leds', 'lamps', 'phones', 'helpers', 'fireworks', 'train', 'shootingStar', 'wings', 'laptop', 'lid', 'hubStep', 'seated', 'overflow']) assert.ok(!moving.includes(word), word + ' must not keep the room at 33 ms');
  assert.match(moving, /crew\.walking\(\)/, 'only helpers actually walking to or from the hub ask for the fast rate');
  assert.match(moving, /bell\.ring\.t>0/, 'a clicked prop plays briefly at full rate');
});

/* ---------- The Helper Hub ---------- */
// buildRoom only needs canvases to exist; a do-nothing 2D context is enough to get the real layout and obstacles.
function realRoom() {
  const ctx = new Proxy({}, {get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => ((t[k] = v), true)});
  const saved = globalThis.document;
  globalThis.document = {createElement: () => ({width: 0, height: 0, getContext: () => ctx})};
  try { return buildRoom(T); } finally { globalThis.document = saved; }
}
const inside = ([x, z], [a, b, c, d]) => x > a && x < c && z > b && z < d;
function crossesFurniture(points, obstacles) {
  for (let k = 1; k < points.length; k++) {
    const [a, b] = [points[k - 1], points[k]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / .05);
    for (let i = 0; i <= n; i++) { const p = [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]; const o = obstacles.find(box => inside(p, box)); if (o) return {p, o}; }
  }
  return null;
}

test('the Helper Hub has three laptop stools per parent, Codex first, and an honest "+N" beyond that', () => {
  const seats = hubSeats();
  assert.equal(seats.length, 6);
  assert.deepEqual(seats.map(s => s.id), ['codex-0', 'codex-1', 'codex-2', 'claude-0', 'claude-1', 'claude-2']);
  for (const s of seats) {
    assert.ok(s.at[0] > HUB.x0 && s.at[0] < HUB.x1, s.id + ' is inside the hub');
    assert.equal(s.laptop[0], s.at[0], 'each stool has its own laptop');
    assert.ok(s.approach[1] < HUB.z0, s.id + ' is approached from the free floor behind the table');
  }
  const xs = seats.map(s => s.at[0]);
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i] - xs[i - 1] >= .6, 'stools do not overlap');
  assert.deepEqual(hubOccupancy({}), {codex: {seated: 0, overflow: 0}, claude: {seated: 0, overflow: 0}});
  assert.deepEqual(hubOccupancy({codex: 1, claude: 3}), {codex: {seated: 1, overflow: 0}, claude: {seated: 3, overflow: 0}});
  assert.deepEqual(hubOccupancy({codex: 6, claude: '4'}), {codex: {seated: 3, overflow: 3}, claude: {seated: 3, overflow: 1}});
  assert.deepEqual(hubOccupancy({codex: -2, claude: 'x'}), {codex: {seated: 0, overflow: 0}, claude: {seated: 0, overflow: 0}});
  assert.deepEqual(hubOccupancy(helperCounts([{agent: 'claude', helpers: 2}, {agent: 'claude', helpers: 2}])).claude, {seated: 3, overflow: 1});
});

test('helpers reach every stool from their parent, and the hub leaves the agents’ own routes clear', () => {
  const room = realRoom(), nav = navigator(room.obstacles);
  assert.equal(room.hub.laptops.length, 6, 'a laptop per stool');
  assert.equal(room.hub.leds.length, 6, 'a charging light per laptop');
  assert.equal(room.hub.sign.room, 'workshop');
  for (const s of room.hub.seats) {
    const from = room.spots.near[s.agent], walk = [from, ...nav.path(from, s.approach)];
    assert.deepEqual(walk.at(-1), s.approach);
    assert.equal(crossesFurniture(walk, room.obstacles), null, s.id + ': the walk to the hub goes round the furniture');
    assert.ok(!room.obstacles.some(o => inside(s.approach, o)), s.id + ' approach is free floor');
  }
  // Everything the two agents already do still has a furniture-free route.
  const doors = {lounge: [-11.2, 2], rest: [11.2, 2]};
  for (const id of ['codex', 'claude']) {
    const desk = room.spots.desk[id];
    for (const [name, to] of [['seat', room.spots.seat[id]], ['front', room.spots.front[id]], ['design', room.spots.design[id]], ['near', room.spots.near[id]], ['lounge door', doors.lounge], ['rest door', doors.rest]]) {
      const walk = [desk, ...nav.path(desk, to)];
      assert.equal(crossesFurniture(walk, room.obstacles), null, id + ' desk → ' + name + ' crosses furniture: ' + JSON.stringify(walk));
    }
  }
  for (const p of room.spots.pois) assert.ok(!room.obstacles.some(o => inside(p, o)), 'point of interest ' + p + ' stays free');
});

test('the renderer loads the helper crew on its own and keeps a built-in crew to fall back on', () => {
  const source = fs.readFileSync(path.join(root, 'public/studio3d.js'), 'utf8');
  assert.match(source, /import\('\.\/studio-helpers\.js'\)\.catch\(/, 'a missing or broken controller never stops the room loading');
  assert.match(source, /createHelperCrew/, 'the documented factory name');
  assert.match(source, /function builtInCrew\(/);
  assert.doesNotMatch(source, /helperSpots/, 'helpers no longer stand beside the parent desks');
});

test('the "+N" sign shows every digit of the overflow, however large', () => {
  // Paint the rectangles into a grid and read the digits back, so a capped or truncated number fails.
  const read = art => {
    const grid = Array.from({length: art.h}, () => Array(art.w).fill(''));
    for (const [x, y, w, h, c] of art.rects) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) { assert.ok(i >= 0 && i < art.w && j >= 0 && j < art.h, 'pixel stays on the sign'); grid[j][i] = c; }
    const ink = grid[0][0], digits = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
    let out = '';
    for (let x = 7; x + 3 <= art.w - 2; x += 4) {
      let bits = ''; for (let j = 1; j < 6; j++) for (let i = x; i < x + 3; i++) bits += grid[j][i] === ink ? '1' : '0';
      out += digits.indexOf(bits);
    }
    return out;
  };
  for (const n of [1, 9, 10, 13 - 3, 47, 120, 9999]) {
    const art = overflowArt(n);
    assert.equal(art.text, '+' + n);
    assert.equal(read(art), String(n), 'the sign for ' + n + ' reads ' + n);
  }
  // 13 helpers for one parent: three stools plus "+10", not "+9".
  assert.equal(hubOccupancy({claude: 13}).claude.overflow, 10);
  assert.equal(read(overflowArt(hubOccupancy({claude: 13}).claude.overflow)), '10');
  assert.ok(overflowArt(10).w > overflowArt(9).w, 'a two-digit sign is wider than a one-digit sign');
  const source = fs.readFileSync(path.join(root, 'public/studio3d.js'), 'utf8');
  assert.doesNotMatch(source, /Math\.min\(9,/, 'no cap left in the renderer');
  assert.match(source, /o\.tex\.dispose\(\);o\.more=pixelCanvas\(art\.w,art\.h\)/, 'a wider sign gets a fresh texture (three.js keeps a texture at its first size)');
});

test('helpers walking in a hidden workshop do not keep the room at the fast frame rate', () => {
  const source = fs.readFileSync(path.join(root, 'public/studio3d.js'), 'utf8');
  const moving = source.match(/const moving=([^;]+);/)[1];
  assert.match(moving, /crew&&room\.root\.visible&&guard\(\(\)=>crew\.walking\(\)\)/, 'only a visible workshop lets walking helpers ask for 33 ms');
  // The same gate as the one that pauses them: in the lounge or rest room crew.step() does not run.
  assert.match(source, /if \(room\.root\.visible\) \{ if \(crew\) guard\(\(\) => crew\.step\(t, dt, still\)\)/);
  // Simulate switching rooms mid-walk with the expression itself.
  const fast = new Function('handoff', 'celebrate', 'cat', 'room', 'crew', 'guard', 'actors', 'return ' + moving);
  const room = {root: {visible: true}, detail: {bell: {ring: {t: 0}}, robot: {wave: {t: 0}}}};
  const crew = {walking: () => true};
  const args = () => [null, 0, {pose: 'sleep'}, room, crew, fn => fn(), {}];
  assert.equal(fast(...args()), true, 'walking helpers in view use the fast rate');
  room.root.visible = false;
  assert.equal(fast(...args()), false, 'after switching to the lounge or rest room they no longer do');
});

test('the helper row beside the name tags is refreshed whenever a renderer starts', () => {
  const source = fs.readFileSync(path.join(root, 'public/studio.js'), 'utf8');
  const flat = source.match(/function startFlatRoom\([^)]*\)\{([\s\S]*?)\n  \}/)[1];
  const three = source.match(/function start3d\(\)\{([\s\S]*?)\}\)\.catch/)[1];
  for (const [name, body] of [['flat', flat], ['3d', three]]) assert.match(body, /showHelpers\(pending\)/, name + ' start reapplies helper visibility from the cached state');
});
