// Draw on an image in the viewer: boxes, arrows and numbered notes. The result is a new PNG (the
// original file is never changed) plus the written notes, handed to the composer as an attachment.
import { esc } from './markdown.js';

export const annotatable = name => /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(String(name));
const colors = ['#ff4d4f', '#ffd43b', '#4dabf7'];

export function annotate({body, image, name, path, onDone, onCancel}) {
  const shapes = [];
  let tool = 'box', color = colors[0], draft = null;
  body.replaceChildren();
  body.className = 'viewbody annotating';
  body.innerHTML = '<div class="annobar" role="toolbar" aria-label="Annotation tools">' +
    ['box:Box', 'arrow:Arrow', 'note:Numbered note'].map(t => { const [k, l] = t.split(':'); return '<button type="button" class="button" data-tool="' + k + '" aria-pressed="' + (k === tool) + '">' + l + '</button>'; }).join('') +
    '<span class="annocolors">' + colors.map(c => '<button type="button" class="swatch" data-color="' + c + '" style="--c:' + c + '" aria-label="Colour ' + c + '" aria-pressed="' + (c === color) + '"></button>').join('') + '</span>' +
    '<button type="button" class="button" data-undo>Undo</button><span class="annospacer"></span>' +
    '<button type="button" class="button" data-cancel>Cancel</button><button type="button" class="button primary" data-done>Attach to message</button></div>' +
    '<div class="annowrap"><div class="annostage"></div><ol class="annonotes" aria-label="Notes"></ol></div>' +
    '<p class="muted small annohelp">Drag to draw a box or arrow. With Numbered note, click where the note belongs and type it in the list. The original image stays unchanged.</p>';
  const stage = body.querySelector('.annostage'), notes = body.querySelector('.annonotes');
  const img = image.cloneNode(); img.className = 'annoimage'; img.draggable = false;
  const canvas = document.createElement('canvas'); canvas.className = 'annocanvas';
  stage.append(img, canvas);
  const ctx = canvas.getContext('2d');
  const W = () => image.naturalWidth, H = () => image.naturalHeight;
  // Shapes are stored in image pixels; drawing scales them to whatever size the image is shown at.
  const width = scale => Math.max(2, Math.round(Math.max(W(), H()) / 320)) * scale;
  function drawShape(c, s, k) {
    c.save(); c.strokeStyle = c.fillStyle = s.color; c.lineWidth = width(k); c.lineJoin = 'round'; c.lineCap = 'round';
    if (s.type === 'box') c.strokeRect(s.x * k, s.y * k, (s.x2 - s.x) * k, (s.y2 - s.y) * k);
    if (s.type === 'arrow') {
      const [x1, y1, x2, y2] = [s.x * k, s.y * k, s.x2 * k, s.y2 * k], a = Math.atan2(y2 - y1, x2 - x1), head = width(k) * 5;
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
      c.beginPath(); c.moveTo(x2, y2); c.lineTo(x2 - head * Math.cos(a - .45), y2 - head * Math.sin(a - .45)); c.lineTo(x2 - head * Math.cos(a + .45), y2 - head * Math.sin(a + .45)); c.closePath(); c.fill();
    }
    if (s.type === 'note') {
      const r = width(k) * 5.5;
      c.beginPath(); c.arc(s.x * k, s.y * k, r, 0, Math.PI * 2); c.fill();
      c.lineWidth = Math.max(1, width(k) / 2); c.strokeStyle = '#111'; c.stroke();
      c.fillStyle = s.color === colors[1] ? '#111' : '#fff'; c.font = 'bold ' + Math.round(r * 1.15) + 'px system-ui,sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(String(s.n), s.x * k, s.y * k + r * .05);
    }
    c.restore();
  }
  function redraw() {
    const rect = img.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * ratio); canvas.height = Math.round(rect.height * ratio);
    canvas.style.width = rect.width + 'px'; canvas.style.height = rect.height + 'px';
    const k = rect.width * ratio / W();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of [...shapes, ...(draft ? [draft] : [])]) drawShape(ctx, s, k);
  }
  function renderNotes() {
    const list = shapes.filter(s => s.type === 'note');
    const focused = document.activeElement?.dataset?.note;
    notes.innerHTML = list.map(s => '<li><span class="annonum" style="--c:' + s.color + '">' + s.n + '</span><input data-note="' + s.n + '" maxlength="500" placeholder="What should change here?" value="' + esc(s.text || '') + '"></li>').join('');
    notes.hidden = !list.length;
    if (focused) notes.querySelector('[data-note="' + focused + '"]')?.focus();
  }
  notes.addEventListener('input', e => { const n = Number(e.target.dataset.note); const s = shapes.find(x => x.type === 'note' && x.n === n); if (s) s.text = e.target.value; });
  const point = e => { const r = canvas.getBoundingClientRect(); return {x: Math.max(0, Math.min(W(), (e.clientX - r.left) / r.width * W())), y: Math.max(0, Math.min(H(), (e.clientY - r.top) / r.height * H()))}; };
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const p = point(e);
    if (tool === 'note') {
      const n = shapes.filter(s => s.type === 'note').length + 1;
      shapes.push({type: 'note', x: p.x, y: p.y, n, color, text: ''});
      redraw(); renderNotes(); requestAnimationFrame(() => notes.querySelector('[data-note="' + n + '"]')?.focus());
      return;
    }
    draft = {type: tool, x: p.x, y: p.y, x2: p.x, y2: p.y, color};
    canvas.setPointerCapture(e.pointerId); e.preventDefault();
  });
  canvas.addEventListener('pointermove', e => { if (!draft) return; const p = point(e); draft.x2 = p.x; draft.y2 = p.y; redraw(); });
  canvas.addEventListener('pointerup', () => {
    if (!draft) return;
    const big = Math.hypot(draft.x2 - draft.x, draft.y2 - draft.y) > Math.max(W(), H()) / 100;
    if (big) {
      if (draft.type === 'box') Object.assign(draft, {x: Math.min(draft.x, draft.x2), y: Math.min(draft.y, draft.y2), x2: Math.max(draft.x, draft.x2), y2: Math.max(draft.y, draft.y2)});
      shapes.push(draft);
    }
    draft = null; redraw();
  });
  body.querySelector('.annobar').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tool) { tool = b.dataset.tool; for (const x of body.querySelectorAll('[data-tool]')) x.setAttribute('aria-pressed', String(x === b)); }
    else if (b.dataset.color) { color = b.dataset.color; for (const x of body.querySelectorAll('[data-color]')) x.setAttribute('aria-pressed', String(x === b)); }
    else if (b.hasAttribute('data-undo')) { shapes.pop(); redraw(); renderNotes(); }
    else if (b.hasAttribute('data-cancel')) onCancel?.();
    else if (b.hasAttribute('data-done')) finish(b);
  });
  async function finish(button) {
    if (!shapes.length) { alert('Draw at least one box, arrow or note first.'); return; }
    button.disabled = true;
    try {
      const out = document.createElement('canvas'); out.width = W(); out.height = H();
      const c = out.getContext('2d'); c.drawImage(image, 0, 0);
      for (const s of shapes) drawShape(c, s, 1);
      const blob = await new Promise((resolve, reject) => out.toBlob(b => b ? resolve(b) : reject(Error('The image could not be saved.')), 'image/png'));
      const base = String(name).replace(/^[0-9a-f]{8}-/, '').replace(/\.[a-z0-9]+$/i, '');
      const file = new File([blob], 'annotated-' + base.slice(0, 60) + '.png', {type: 'image/png'});
      const written = shapes.filter(s => s.type === 'note').map(s => ({n: s.n, text: (s.text || '').trim()}));
      await onDone?.({file, notes: written, source: path, marks: shapes.length});
    } catch (e) { alert(e.message); button.disabled = false; }
  }
  const resize = new ResizeObserver(redraw); resize.observe(img);
  if (img.complete) redraw(); else img.onload = redraw;
  renderNotes();
  return {dispose() { resize.disconnect(); }};
}
