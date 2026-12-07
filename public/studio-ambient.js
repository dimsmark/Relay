// Small shared prop tools. No timers, listeners, random seeds or extra render loops:
// the owning room calls step(t in milliseconds, dt in seconds, still).
import {canvas, texture} from './studio-room.js';

export function propKit(T, root) {
  const materials = new Map(), geometries = new Map();
  function box(w, h, d, x, y, z, color, glow = false) {
    const key = `${color}:${glow}`;
    if (!materials.has(key)) materials.set(key, glow ? new T.MeshBasicMaterial({color}) : new T.MeshLambertMaterial({color}));
    const shape = [w,h,d].join(':');
    if (!geometries.has(shape)) geometries.set(shape, new T.BoxGeometry(w,h,d));
    const mesh = new T.Mesh(geometries.get(shape), materials.get(key));
    mesh.position.set(x,y+h/2,z); mesh.receiveShadow=true; root.add(mesh); return mesh;
  }
  function panel(w,h,x,y,z,pixelsW,pixelsH,paint) {
    const art=canvas(pixelsW,pixelsH), tex=texture(T,art.c);
    const mesh=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map:tex,alphaTest:.1}));
    mesh.position.set(x,y,z);root.add(mesh);
    const redraw=(...args)=>{paint(art,...args);tex.needsUpdate=true;};
    redraw(0); return {mesh,texture:tex,canvas:art.c,redraw};
  }
  return {box,panel};
}

// Freeze at the current phase, including on a reduced-motion preference change.
// Clamp the delta so returning to a hidden tab never fast-forwards decorative motion.
export function ambientClock() {
  let time=0;
  return {step(dt,still=false){if(!still && Number.isFinite(dt))time+=Math.max(0,Math.min(dt,.25));return time;}};
}

// A reset timestamp alone is a countdown, not evidence of how much allowance is replenished.
// Show progress only if the provider also supplies the beginning of that exact limit window.
export function resetProgress(limit, now) {
  const start=limit?.startedAt, end=limit?.resetAt;
  if(!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(now)||end<=start)return null;
  return Math.max(0,Math.min(1,(now-start)/(end-start)));
}

export function hasWork(state={}, intent={}) {
  return Object.values(intent.agents||{}).some(a=>a.working) ||
    Object.values(state.busy||{}).some(n=>Number(n)>0) ||
    (state.running||[]).length>0 || !!state.active;
}
