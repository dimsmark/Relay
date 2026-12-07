// Asset review in the image viewer: zoom (fit, exact multiples, or the game's own pixel scale from the
// project profile), crisp pixels, light/dark/checker/custom backgrounds, and sprite-sheet playback.
// The same zoom and background bar is used to compare two images side by side.
import { esc } from './markdown.js';

const zooms = [1, 2, 4, 8];
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const backgrounds = [['checker', 'Checker'], ['light', 'Light'], ['dark', 'Dark'], ['custom', 'Colour']];

// The toolbar shared by the single view and the comparison: zoom and background.
function viewBar({gameScale, state, onChange, extra = ''}) {
  const bar = document.createElement('div'); bar.className = 'assetbar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'View options');
  const game = Number(gameScale) > 0 ? Number(gameScale) : 0;
  bar.innerHTML = '<span class="assetgroup" aria-label="Zoom"><button type="button" class="button" data-zoom="fit">Fit</button>' +
    zooms.map(z => '<button type="button" class="button" data-zoom="' + z + '">' + z + '×</button>').join('') +
    '<button type="button" class="button" data-zoom="game"' + (game ? ' title="The size sprites appear in game, from the project profile"' : ' disabled title="Set the in-game pixel scale in Notebook → Project profile"') + '>Game size' + (game ? ' (' + game + '×)' : '') + '</button></span>' +
    '<label class="assetcheck"><input type="checkbox" data-crisp> Crisp pixels</label>' +
    '<span class="assetgroup" aria-label="Background">' + backgrounds.map(([k, l]) => '<button type="button" class="button" data-bg="' + k + '">' + l + '</button>').join('') +
    '<input type="color" data-bgcolor aria-label="Background colour" title="Background colour"></span>' + extra;
  const sync = () => {
    for (const b of bar.querySelectorAll('[data-zoom]')) b.setAttribute('aria-pressed', String(b.dataset.zoom === String(state.zoom)));
    for (const b of bar.querySelectorAll('[data-bg]')) b.setAttribute('aria-pressed', String(b.dataset.bg === state.bg));
    bar.querySelector('[data-crisp]').checked = state.crisp;
    bar.querySelector('[data-bgcolor]').value = state.color;
  };
  bar.addEventListener('click', e => {
    const z = e.target.closest('[data-zoom]'), b = e.target.closest('[data-bg]');
    if (z) state.zoom = z.dataset.zoom === 'fit' || z.dataset.zoom === 'game' ? z.dataset.zoom : Number(z.dataset.zoom);
    else if (b) state.bg = b.dataset.bg;
    else return;
    sync(); onChange();
  });
  bar.addEventListener('change', e => {
    if (e.target.matches('[data-crisp]')) state.crisp = e.target.checked;
    else if (e.target.matches('[data-bgcolor]')) { state.color = e.target.value; state.bg = 'custom'; }
    else return;
    sync(); onChange();
  });
  sync();
  return {bar, game, sync};
}

function paintStage(stage, state) {
  stage.className = 'assetstage bg-' + state.bg + (state.crisp ? ' crisp' : '') + (state.zoom === 'fit' ? ' fit' : '');
  stage.style.background = state.bg === 'custom' ? state.color : '';
}
const factor = (state, game) => state.zoom === 'game' ? game : state.zoom === 'fit' ? null : state.zoom;
const remembered = () => ({bg: read('relay.asset.bg', 'checker'), color: read('relay.asset.color', '#5a7a5a')});
const remember = state => { write('relay.asset.bg', state.bg); write('relay.asset.color', state.color); };

// One image with the review tools. Returns the <img> (the annotator draws on a copy of it).
export function assetView({body, url, name, path, gameScale, referrer = false}) {
  body.classList.add('kind-image', 'asset');
  const img = document.createElement('img'); img.src = url; img.alt = name || ''; img.className = 'viewimage'; img.draggable = false;
  if (referrer) img.referrerPolicy = 'no-referrer';
  const stage = document.createElement('div');
  const key = path ? 'relay.sprite.' + path : null;
  const state = {zoom: 'fit', crisp: false, ...remembered(), sheet: false, cols: 1, rows: 1, frames: 1, fps: 8, frame: 0, playing: true};
  const sheetBar = document.createElement('div'); sheetBar.className = 'assetbar sheetbar'; sheetBar.hidden = true;
  let canvas = null, raf = 0, lastTick = 0;
  const tools = viewBar({gameScale, state, onChange: () => { remember(state); layout(); },
    extra: '<label class="assetcheck" title="Treat this image as a grid of animation frames"><input type="checkbox" data-sheet> Sprite sheet</label>'});
  tools.bar.querySelector('[data-sheet]').addEventListener('change', e => { state.sheet = e.target.checked; saveSheet(); layout(); });
  body.append(tools.bar, sheetBar, stage);
  stage.append(img);

  function saveSheet() { if (key) write(key, {sheet: state.sheet, cols: state.cols, rows: state.rows, frames: state.frames, fps: state.fps}); }
  function frameSize() { return [Math.floor(img.naturalWidth / state.cols), Math.floor(img.naturalHeight / state.rows)]; }
  function fitFactor(w, h) {
    const r = stage.getBoundingClientRect(), k = Math.min((r.width - 32) / w, (r.height - 32) / h);
    // Crisp pixels at fit size use whole multiples when the image is smaller than the view.
    return state.crisp && k >= 1 ? Math.floor(k) : Math.max(.05, k);
  }
  function layout() {
    paintStage(stage, state);
    const k = factor(state, tools.game);
    if (!state.sheet) {
      sheetBar.hidden = true; cancelAnimationFrame(raf); canvas?.remove(); canvas = null;
      if (!img.isConnected) stage.append(img);
      img.style.width = k ? img.naturalWidth * k + 'px' : '';
      img.style.height = k ? img.naturalHeight * k + 'px' : '';
      return;
    }
    img.remove();
    if (!canvas) { canvas = document.createElement('canvas'); canvas.className = 'spritecanvas'; stage.append(canvas); }
    renderSheetBar();
    const [w, h] = frameSize(), scale = k || fitFactor(w, h);
    canvas.width = w; canvas.height = h;
    canvas.style.width = Math.round(w * scale) + 'px'; canvas.style.height = Math.round(h * scale) + 'px';
    draw();
    cancelAnimationFrame(raf); lastTick = 0; raf = requestAnimationFrame(tick);
  }
  function draw() {
    if (!canvas) return;
    const [w, h] = frameSize(), i = state.frame % state.frames, ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = !state.crisp;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, (i % state.cols) * w, Math.floor(i / state.cols) * h, w, h, 0, 0, w, h);
    const label = sheetBar.querySelector('[data-framelabel]');
    if (label) label.textContent = 'Frame ' + (i + 1) + ' / ' + state.frames;
  }
  function tick(t) {
    if (!body.isConnected || !canvas?.isConnected) return;
    if (state.playing && state.frames > 1) {
      if (!lastTick) lastTick = t;
      if (t - lastTick >= 1000 / state.fps) { lastTick = t; state.frame = (state.frame + 1) % state.frames; draw(); }
    }
    raf = requestAnimationFrame(tick);
  }
  function renderSheetBar() {
    sheetBar.hidden = false;
    const [w, h] = frameSize();
    const num = (k, label, max) => '<label>' + label + ' <input type="number" min="1" max="' + max + '" value="' + state[k] + '" data-sheetnum="' + k + '"></label>';
    sheetBar.innerHTML = num('cols', 'Columns', 256) + num('rows', 'Rows', 256) + num('frames', 'Frames', state.cols * state.rows) + num('fps', 'FPS', 60) +
      '<span class="assetgroup"><button type="button" class="button" data-step="-1" aria-label="Previous frame">◀</button>' +
      '<button type="button" class="button" data-play>' + (state.playing ? 'Pause' : 'Play') + '</button>' +
      '<button type="button" class="button" data-step="1" aria-label="Next frame">▶</button></span>' +
      '<span class="muted small" data-framelabel></span><span class="muted small">' + w + '×' + h + ' px per frame</span>';
  }
  sheetBar.addEventListener('change', e => {
    const input = e.target.closest('[data-sheetnum]'); if (!input) return;
    const k = input.dataset.sheetnum, v = Math.max(1, Math.min(Number(input.max) || 256, Math.round(Number(input.value) || 1)));
    state[k] = v;
    if (k === 'cols' || k === 'rows') state.frames = state.cols * state.rows;
    state.frame = 0; saveSheet(); layout();
  });
  sheetBar.addEventListener('click', e => {
    const step = e.target.closest('[data-step]'), play = e.target.closest('[data-play]');
    if (step) { state.playing = false; state.frame = (state.frame + Number(step.dataset.step) + state.frames) % state.frames; sheetBar.querySelector('[data-play]').textContent = 'Play'; draw(); }
    if (play) { state.playing = !state.playing; play.textContent = state.playing ? 'Pause' : 'Play'; }
  });
  // Clicking the image switches between fit and actual size, as before.
  img.addEventListener('click', () => { state.zoom = state.zoom === 'fit' ? 1 : 'fit'; tools.sync(); layout(); });

  function ready() {
    const w = img.naturalWidth, h = img.naturalHeight;
    // Small images are most likely pixel art: show them crisp by default.
    state.crisp = Math.max(w, h) <= 1024;
    // A strip of square frames is most likely an animation; remembered settings win.
    const saved = key ? read(key, null) : null;
    if (saved) Object.assign(state, saved);
    else if (w > h && w % h === 0 && w / h <= 64) Object.assign(state, {cols: w / h, rows: 1, frames: w / h});
    else if (h > w && h % w === 0 && h / w <= 64) Object.assign(state, {cols: 1, rows: h / w, frames: h / w});
    state.frames = Math.min(state.frames, state.cols * state.rows);
    tools.bar.querySelector('[data-sheet]').checked = state.sheet;
    tools.sync(); layout();
  }
  if (img.complete && img.naturalWidth) ready(); else img.addEventListener('load', ready, {once: true});
  img.addEventListener('error', () => { body.innerHTML = '<div class="viewempty">This image could not be displayed.</div>'; }, {once: true});
  return img;
}

// Two images side by side with one shared zoom and background.
export function compareImages({body, items, gameScale}) {
  body.classList.add('asset');
  const state = {zoom: 'fit', crisp: true, ...remembered()};
  const wrap = document.createElement('div'); wrap.className = 'assetcompare';
  wrap.innerHTML = items.map(r => '<figure><figcaption>' + esc(r.label) + '</figcaption><div class="assetstage"><img src="' + esc(r.url) + '" alt="' + esc(r.name || '') + '" class="viewimage"></div></figure>').join('');
  const tools = viewBar({gameScale, state, onChange: () => { remember(state); layout(); }});
  body.replaceChildren(tools.bar, wrap);
  function layout() {
    const k = factor(state, tools.game);
    for (const stage of wrap.querySelectorAll('.assetstage')) {
      paintStage(stage, state);
      const img = stage.querySelector('img');
      img.style.width = k && img.naturalWidth ? img.naturalWidth * k + 'px' : '';
      img.style.height = k && img.naturalHeight ? img.naturalHeight * k + 'px' : '';
    }
  }
  for (const img of wrap.querySelectorAll('img')) img.addEventListener('load', layout, {once: true});
  layout();
}
