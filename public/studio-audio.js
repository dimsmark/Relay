// Quiet, original synthesized room sounds. No downloads, autoplay or task notifications.
// A Web Lock gives one visible Relay tab ownership; a short lease covers plain HTTP LAN viewers.
export function createStudioAudio({visible=()=>!document.hidden,onChange=()=>{}}={}) {
  const key='relay.studio.sound',leaseKey=key+'.owner',id=globalThis.crypto?.randomUUID?.()||String(Math.random());
  const read=raw=>{const p={muted:true,ambience:.28,effects:.45,cat:.35};try{const saved=JSON.parse(raw||'null');if(saved){p.muted=saved.muted!==false;for(const k of ['ambience','effects','cat'])if(Number.isFinite(saved[k]))p[k]=Math.max(0,Math.min(1,saved[k]));}}catch{}return p;};
  let pref=read(null);try{pref=read(localStorage.getItem(key));}catch{}
  let ctx,master,ambience,effects,cat,owner=false,release=null,pending=false,disposed=false,unlocked=false,noise,hum;
  const due=new Map(),played={step:0,key:0,meow:0,purr:0};let lastMeow=0;
  function save(){try{localStorage.setItem(key,JSON.stringify(pref));}catch{}onChange({...pref});}
  function make(){
    const Audio=globalThis.AudioContext||globalThis.webkitAudioContext;if(!Audio)return false;
    if(ctx)return true;ctx=new Audio();master=ctx.createGain();master.gain.value=0;master.connect(ctx.destination);
    const group=()=>{const g=ctx.createGain();g.connect(master);return g;};ambience=group();effects=group();cat=group();
    const b=ctx.createBuffer(1,ctx.sampleRate*3,ctx.sampleRate),d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*.12;
    noise=ctx.createBufferSource();noise.buffer=b;noise.loop=true;const f=ctx.createBiquadFilter();f.type='lowpass';f.frequency.value=650;noise.connect(f);f.connect(ambience);noise.start();
    hum=ctx.createOscillator();hum.frequency.value=72;const h=ctx.createGain();h.gain.value=.012;hum.connect(h);h.connect(ambience);hum.start();return true;
  }
  function gains(){if(!ctx)return;const t=ctx.currentTime;master.gain.setTargetAtTime(owner && !pref.muted && visible() ? .7 : 0,t,.08);ambience.gain.setTargetAtTime(pref.ambience,t,.08);effects.gain.setTargetAtTime(pref.effects,t,.04);cat.gain.setTargetAtTime(pref.cat,t,.04);}
  function drop(){owner=false;release?.();release=null;try{const l=JSON.parse(localStorage.getItem(leaseKey)||'null');if(l?.id===id)localStorage.removeItem(leaseKey);}catch{}gains();if(ctx?.state==='running')ctx.suspend().catch(()=>{});}
  async function claim(){
    if(disposed||pref.muted||!visible()||!unlocked){drop();return;}
    if(navigator.locks){
      if(!owner&&!pending){pending=true;navigator.locks.request('relay-studio-audio',{ifAvailable:true},async lock=>{
        if(!lock||disposed||pref.muted||!visible()){ctx?.suspend().catch(()=>{});return;}
        owner=true;gains();const held=new Promise(r=>{release=r;});ctx?.resume().catch(()=>{});await held;
      }).catch(()=>{}).finally(()=>{pending=false;});}
    }else{
      try{const l=JSON.parse(localStorage.getItem(leaseKey)||'null');if(l&&l.id!==id&&l.until>Date.now()){drop();return;}localStorage.setItem(leaseKey,JSON.stringify({id,until:Date.now()+2500}));owner=true;}catch{owner=document.hasFocus();}
    }
    if(owner){gains();await ctx?.resume().catch(()=>{});}
  }
  function tone(group,freq,end,duration,level,type='sine'){
    if(!owner||pref.muted||!visible()||ctx?.state!=='running')return;
    const t=ctx.currentTime,o=ctx.createOscillator(),g=ctx.createGain();o.type=type;o.frequency.setValueAtTime(freq,t);o.frequency.exponentialRampToValueAtTime(end,t+duration);
    g.gain.setValueAtTime(.001,t);g.gain.linearRampToValueAtTime(level,t+.012);g.gain.exponentialRampToValueAtTime(.001,t+duration);o.connect(g);g.connect(group);o.start();o.stop(t+duration+.02);o.onended=()=>{o.disconnect();g.disconnect();};
  }
  function play(kind,tag=kind){
    if(!owner||pref.muted||!visible()||ctx?.state!=='running')return;const t=performance.now();if(t<(due.get(tag)||0))return;
    due.set(tag,t+(kind==='step'?320:kind==='key'?140+Math.random()*450:kind==='meow'?80000:2200));
    if(kind in played)played[kind]++;
    if(kind==='step')tone(effects,95+Math.random()*30,45,.085,.075);
    if(kind==='key')tone(effects,800+Math.random()*900,220,.025,.035,'triangle');
    if(kind==='meow')tone(cat,600,330,.48,.05,'triangle');
    if(kind==='purr')tone(cat,29,25,1.8,.055,'triangle');
  }
  const gesture=()=>{if(pref.muted||disposed)return;if(make()){unlocked=true;ctx.resume().catch(()=>{});claim();}};
  const visibility=()=>claim();document.addEventListener('pointerdown',gesture);document.addEventListener('keydown',gesture);document.addEventListener('visibilitychange',visibility);
  const storage=e=>{if(e.key!==key)return;pref=read(e.newValue);onChange({...pref});gains();claim();};window.addEventListener('storage',storage);
  const timer=setInterval(()=>claim(),1000);
  return {get settings(){return {...pref};},set(name,value){if(name==='muted')pref.muted=!!value;else if(['ambience','effects','cat'].includes(name))pref[name]=Math.max(0,Math.min(1,Number(value)||0));save();if(!pref.muted)gesture();else drop();gains();},play,
    step(actors,catState){for(const a of actors){if(a.walking)play('step','step-'+a.id);else if(a.working&&!a.path.length&&Math.random()<.55)play('key','key-'+a.id);}if(performance.now()-lastMeow>85000&&catState.pose==='sit'){lastMeow=performance.now();play('meow');}},
    stats:()=>({owner,muted:pref.muted,state:ctx?.state||'not-started',played:{...played}}),
    dispose(){disposed=true;clearInterval(timer);drop();document.removeEventListener('pointerdown',gesture);document.removeEventListener('keydown',gesture);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('storage',storage);noise?.stop();hum?.stop();ctx?.close().catch(()=>{});}};
}
