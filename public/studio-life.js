// Studio behaviour: walkable paths around furniture, and a mapping from recorded task state to what
// each character should be doing. Purely visual; nothing here waits on or delays execution.
import {upperZ} from './studio-wings.js';
import {routes} from './routes.js';
import {ROOM, canvas} from './studio-room.js';
import {restReason} from './studio-limits.js';

/* ---------- Navigation on a coarse occupancy grid ---------- */
const CELL = .5, PAD = .32;
export function navigator(obstacles, ROOM_BOUNDS=ROOM) {
  const ROOM=ROOM_BOUNDS;
  const cols = Math.round((ROOM.x1 - ROOM.x0) / CELL), rows = Math.round((ROOM.z1 - ROOM.z0) / CELL);
  const blocked = new Uint8Array(cols * rows);
  const cx = i => ROOM.x0 + (i + .5) * CELL, cz = j => ROOM.z0 + (j + .5) * CELL;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x = cx(i), z = cz(j);
    if (x < ROOM.x0 + .5 || x > ROOM.x1 - .5 || z < ROOM.z0 + .5 || z > ROOM.z1 - .35) blocked[j * cols + i] = 1;
    else if (obstacles.some(([a, b, c, d]) => x > a - PAD && x < c + PAD && z > b - PAD && z < d + PAD)) blocked[j * cols + i] = 1;
  }
  const cell = ([x, z]) => [Math.max(0, Math.min(cols - 1, Math.floor((x - ROOM.x0) / CELL))), Math.max(0, Math.min(rows - 1, Math.floor((z - ROOM.z0) / CELL)))];
  const free = (i, j) => i >= 0 && j >= 0 && i < cols && j < rows && !blocked[j * cols + i];
  function nearestFree([i, j]) {
    if (free(i, j)) return [i, j];
    for (let r = 1; r < 8; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if (free(i + di, j + dj)) return [i + di, j + dj];
    return [i, j];
  }
  function clear(a, b) {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(d / .2);
    for (let k = 1; k < n; k++) { const [i, j] = cell([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); if (!free(i, j)) return false; }
    return true;
  }
  // A* with octile moves (no corner cutting), then string-pulled into straight segments.
  function path(from, to) {
    if (clear(from, to)) return [to];
    const s = nearestFree(cell(from)), g = nearestFree(cell(to)), key = (i, j) => j * cols + i;
    const open = [[0, s[0], s[1]]], cost = new Map([[key(...s), 0]]), prev = new Map();
    const h = (i, j) => { const dx = Math.abs(i - g[0]), dz = Math.abs(j - g[1]); return Math.max(dx, dz) + .414 * Math.min(dx, dz); };
    while (open.length) {
      let best = 0; for (let k = 1; k < open.length; k++) if (open[k][0] < open[best][0]) best = k;
      const [, i, j] = open.splice(best, 1)[0];
      if (i === g[0] && j === g[1]) break;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = i + di, nj = j + dj;
        if (!free(ni, nj) || (di && dj && (!free(i + di, j) || !free(i, j + dj)))) continue;
        const c = cost.get(key(i, j)) + (di && dj ? 1.414 : 1);
        if (c < (cost.get(key(ni, nj)) ?? Infinity)) { cost.set(key(ni, nj), c); prev.set(key(ni, nj), [i, j]); open.push([c + h(ni, nj), ni, nj]); }
      }
    }
    const cells = []; let cur = g;
    while (cur && !(cur[0] === s[0] && cur[1] === s[1])) { cells.unshift([cx(cur[0]), cz(cur[1])]); cur = prev.get(key(...cur)); }
    if (!cur) return [to];                      // unreachable: go straight rather than freeze
    cells.push(to);
    const out = []; let anchor = from, k = 0;
    while (k < cells.length) {
      let far = k; while (far + 1 < cells.length && clear(anchor, cells[far + 1])) far++;
      out.push(cells[far]); anchor = cells[far]; k = far + 1;
    }
    return out;
  }
  return {path};
}

/* ---------- Task state → scene intent ---------- */
const discussRoles = new Set(['understand', 'propose', 'challenge', 'revise', 'decide', 'collaborate-plan']);
const discussNames = new Set(['Brief', 'Suggestions', 'Proposal', 'Critique', 'Revised plan', 'Design', 'Plan', 'Options', 'Summary']);
export const ids = ['codex', 'claude'];

export function stageOf(active) {
  const stages = routes[active?.mode]?.stages || [];
  return stages[active?.step] || {agent: active?.agent, stage: active?.phase || 'Working'};
}
export function stageKind(active) {
  const route = routes[active.mode], st = stageOf(active);
  if (st.role) return discussRoles.has(st.role) ? 'discuss' : st.role === 'verify' ? 'verify' : 'build';
  const team = new Set((route?.stages || []).map(s => s.agent)).size > 1;
  return team && discussNames.has(st.stage) ? 'discuss' : 'work';
}

// input: {active, latest:{id,state,mode}, agents, lastAgent}
// returns per-agent {place:'desk'|'seat'|'free', working, bubble} plus scene-wide mood and the stage board.
export function interpret(input) {
  const out = {mood: 'idle', agents: {}, board: null};
  const resting = a => !!restReason(input, a);
  const online = a => !resting(a);
  for (const a of ids) out.agents[a] = resting(a) ? {place:'bed',working:false,bubble:'sleep'} : {place: 'free', working: false, bubble: null};
  const active = input.active;
  if (active) {
    const kind = stageKind(active), st = stageOf(active), who = active.agent;
    out.mood = kind;
    const stages = routes[active.mode]?.stages || [];
    // Build together: every agent with a running lane works at its desk at the same time.
    const lanes = (active.lanes || []).filter(l => l.state === 'running' && out.agents[l.agent] && online(l.agent)).map(l => l.agent);
    if (lanes.length || !ids.includes(who)) {
      for (const a of lanes) out.agents[a] = {place: 'desk', working: true, bubble: ['investigate', 'cross-review', 'collaborate-review'].includes(st.role) ? 'look' : null};
      if (active.stopping) for (const a of lanes) Object.assign(out.agents[a], {working: false, bubble: 'stop'});
      out.board = {notes: stages.map(s => s.agent), current: active.step, end: null, key: active.root ?? active.id};
      elsewhere(out, input, online, lanes[0] || null);
      return out;
    }
    if (kind === 'discuss') {
      for (const a of ids) if (online(a)) out.agents[a] = {place: 'seat', working: false, bubble: null, listening: a !== who};
      out.agents[who] = {place: 'seat', working: false, speaking: true, bubble: st.role === 'challenge' ? 'alert' : st.role === 'decide' ? 'check' : 'talk'};
    } else {
      out.agents[who] = {place: 'desk', working: true, bubble: kind === 'verify' ? 'look' : null};
    }
    if (active.pausing) out.agents[who].bubble = 'pause';
    if (active.stopping) Object.assign(out.agents[who], {working: false, bubble: 'stop'});
    out.board = {notes: stages.map(s => s.agent), current: active.step, end: null, key: active.root ?? active.id};
    elsewhere(out, input, online, who);
    return out;
  }
  const s = input.latest?.state, last = input.lastAgent;
  // asking: the agent raised questions (a question-mark bubble) and waits for the answer form.
  const waiting = {paused: 'pause', blocked: 'alert', error: 'fail', stopped: 'fail', interrupted: 'fail', asking: 'ask'}[s];
  if (waiting) {
    out.mood = 'waiting';
    for (const a of ids) if (online(a)) out.agents[a] = {place: 'desk', working: false, bubble: null};
    if (last && out.agents[last] && !resting(last)) out.agents[last].bubble = s === 'blocked' ? 'blocked' : waiting;
  }
  elsewhere(out, input, online, null);
  if (input.latest) out.board = {notes:(input.stages||[]).map(s=>s.agent),current:-1,end: s === 'done' ? 'done' : s === 'blocked' ? 'blocked' : waiting ? (s === 'paused' || s === 'asking' ? 'paused' : 'failed') : null, key: input.latest.root ?? input.latest.id};
  if(input.attention?.agent && out.agents[input.attention.agent] && !resting(input.attention.agent)) Object.assign(out.agents[input.attention.agent],{place:'front',bubble:s === 'asking' ? 'ask' : 'alert',attention:true});
  return out;
}

// input.busy: running tasks per agent across every project. An agent that isn't the featured task's
// agent but runs another task works at its desk (it is not listening in on the featured discussion).
function elsewhere(out, input, online, featuredAgent) {
  for (const a of ids) {
    const n = input.busy?.[a] || 0;
    if (a !== featuredAgent && n > 0 && online(a)) out.agents[a] = {place: 'desk', working: true, bubble: null, elsewhere: true};
  }
}

/* ---------- Optional clubhouse activities (the renderer owns elapsed idle time) ---------- */
// No timers or state mutation here. Re-evaluate after every state update; a desk, bed, question,
// discussion, or another project's running task always wins over an idle destination.
export function chooseIdleActivity(input, intent, id, idleMs = 0) {
  const want=intent?.agents?.[id];
  if(!ids.includes(id)||want?.place!=='free'||want.working||want.attention||want.bubble||
    restReason(input,id)||input.busy?.[id]>0||input.active?.agent===id||
    input.active?.lanes?.some(l=>l.agent===id&&l.state==='running')||
    input.running?.some(row=>row.agent===id)||!Number.isFinite(idleMs)||idleMs<20000)return null;
  const choices=id==='codex'?
    [['read',[-20.6,.45],'read'],['water',[-15.8,-1.3],'water'],['arcade',[-18.5,-1.15],'stand'],['aquarium',[-20.6,.65],'stand']]:
    [['coffee',[-14,-1.35],'coffee'],['aquarium',[-20.6,.65],'stand'],['record',[-17.2,.2],'stand'],['read',[-14,.45],'read']];
  const [activity,spot,pose]=choices[Math.floor((idleMs-20000)/32000)%choices.length];
  return {activity,spot:[spot[0],upperZ(spot[1])],pose,facing:activity==='water'?-1:1,holdMs:32000};
}

// Floor-level destinations only: the renderer routes around upper-room furniture
// when crossing room boundaries, exactly as it does for the agents. Never send a floor cat
// straight through the wall, onto a keyboard, or on top of a bed without a vertical transition.
export function catDestinations(intent, beds = {}) {
  const resting=ids.find(id=>intent?.agents?.[id]?.place==='bed');
  if(resting && beds[resting])return [{key:'bed-'+resting,spot:[beds[resting][0]-.45,upperZ(1.65)],pose:'sleep'}];
  const free=ids.some(id=>intent?.agents?.[id]?.place==='free');
  if(free)return [
    {key:'aquarium',spot:[-20.6,upperZ(1.25)],pose:'sit'},
    {key:'lounge-rug',spot:[-19,upperZ(1.2)],pose:'sleep'},
    {key:'workshop-rug',spot:[-7.5,3.1],pose:'sleep'},
  ];
  return [{key:'workshop-rug',spot:[-7.5,3.1],pose:'sleep'}];
}

/* ---------- Pixel icons ---------- */
const icons = {
  talk: ['.........', '.........', '.x..x..x.', '.........'],
  ask: ['..lll....', '.l...l...', '....l....', '...l.....', '.........', '...l.....'],
  alert: ['....r....', '....r....', '....r....', '....r....', '.........', '....r....'],
  check: ['.......g.', '......g..', '.g...g...', '..g.g....', '...g.....'],
  pause: ['..l..l...', '..l..l...', '..l..l...', '..l..l...'],
  stop: ['..rrrr...', '..rrrr...', '..rrrr...', '..rrrr...'],
  fail: ['.r....r..', '..r..r...', '...rr....', '..r..r...', '.r....r..'],
  blocked: ['..rrrr...', '.r...rr..', '.r..r.r..', '.r.r..r..', '..rrrr...'],
  look: ['..aaa....', '.a...a...', '.a...a...', '..aaa....', '.....a...', '......a..'],
  sleep: ['.zzz.....', '...z.....', '..z......', '.zzz.....'],
  done: ['...y.....', '..yyy....', 'yyyyyyy..', '.yyyyy...', '.y...y...']
};
const ink = {x: '#3a3350', r: '#e5534b', g: '#3f9a6b', l: '#7d6bd0', a: '#c97750', z: '#7d8ab8', y: '#e8b23a'};
// A small speech bubble (13×11 texels with tail) holding one icon. `frame` animates the talking dots.
export function drawBubble(target, kind, frame = 0) {
  const c = target || canvas(13, 11).c;
  c.width = 13; c.height = 11;
  const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
  const px = (x, y, w, h, color) => { g.fillStyle = color; g.fillRect(x, y, w, h); };
  if (!kind) return c;
  px(1, 0, 11, 1, '#2a2338'); px(1, 8, 11, 1, '#2a2338'); px(0, 1, 1, 7, '#2a2338'); px(12, 1, 1, 7, '#2a2338');
  px(1, 1, 11, 7, '#fbf7ff'); px(5, 9, 3, 1, '#2a2338'); px(6, 10, 1, 1, '#2a2338'); px(6, 9, 1, 1, '#fbf7ff');
  const rows = icons[kind] || icons.talk, top = 1 + Math.floor((7 - rows.length) / 2);
  rows.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === '.') return;
    if (kind === 'talk' && Math.floor(x / 3) > frame % 4 - 1 && frame % 4 !== 3) return;
    px(x + 2, y + top, 1, 1, ink[ch]);
  }));
  return c;
}

/* ---------- The studio cat ---------- */
export function drawCat(target, pose, frame) {
  const c = target; c.width = 14; c.height = 10;
  const g = c.getContext('2d');
  const px = (x, y, w, h, color) => { g.fillStyle = color; g.fillRect(x, y, w, h); };
  const fur = '#d9894e', dark = '#9a5a33', light = '#f2c08e', eye = '#2a2338';
  px(2, 9, 11, 1, '#231b3460');
  if (pose === 'sleep') {
    px(3, 5, 9, 4, fur); px(4, 4, 7, 1, fur); px(4, 6, 6, 1, dark); px(3, 8, 9, 1, dark);
    px(9, 3, 4, 4, fur); px(9, 2, 1, 1, fur); px(12, 2, 1, 1, fur); px(10, 5, 1, 1, eye); px(12, 5, 1, 1, eye);
    const tail = frame % 6 === 0 ? 0 : 1; px(1, 7 - tail, 3, 1, dark); px(1, 6 - tail, 1, 1, dark);
    return c;
  }
  const step = pose === 'walk' ? frame % 2 : 0, stretch = pose === 'stretch';
  px(2, 4 + (stretch ? 1 : 0), 8, 3, fur); px(3, 5 + (stretch ? 1 : 0), 6, 1, dark);
  px(9, 1 + (stretch ? 2 : 0), 4, 4, fur); px(9, 0 + (stretch ? 2 : 0), 1, 1, fur); px(12, 0 + (stretch ? 2 : 0), 1, 1, fur);
  px(10, 2 + (stretch ? 2 : 0), 1, 1, eye); px(12, 2 + (stretch ? 2 : 0), 1, 1, eye); px(11, 4 + (stretch ? 2 : 0), 1, 1, light);
  px(3 + step, 7, 1, 2, dark); px(5 - step, 7, 1, 2, fur); px(7 + step, 7, 1, 2, dark); px(9 - step, 7, 1, 2, fur);
  px(0, 1 + (frame % 4 === 0 ? 1 : 0), 1, 3, fur); px(1, 3, 1, 2, fur);
  return c;
}
