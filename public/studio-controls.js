import {createStudioAudio} from './studio-audio.js';
import {wingRooms} from './studio-wings.js';

export function studioControls(host,{onLight,onVisit,onOpen,onMoveChange,visible}) {
  const abort=new AbortController(),{signal}=abort,owned=[];
  const make=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;if(text)el.textContent=text;return el;};
  const button=(text,fn)=>{const b=make('button','',text);b.type='button';b.addEventListener('click',fn,{signal});return b;};
  const bar=make('div','studio-play-controls');bar.setAttribute('role','group');bar.setAttribute('aria-label','Studio interactions');
  const mount=host.closest('.stage')?.querySelector('.studio-toolbar')||document.querySelector('.studio-toolbar')||host.parentElement;
  mount.append(bar);owned.push(bar);
  document.addEventListener('fullscreenchange',()=>{(document.fullscreenElement===host?host:mount).append(bar);},{signal});
  const moveLabel=make('label','studio-move','Move '),select=make('select','');select.setAttribute('aria-label','Move an idle agent');
  for(const [value,label] of [['','Off'],['codex','Codex'],['claude','Claude']]){const o=document.createElement('option');o.value=value;o.textContent=label;select.append(o);}moveLabel.append(select);bar.append(moveLabel);
  const roomLight=button('Lights on',()=>onLight(host.dataset.room==='all'?'all':host.dataset.room));roomLight.setAttribute('aria-label','Toggle lights in the selected room');bar.append(roomLight);
  const mute=button('Sound off',()=>audio.set('muted',!audio.settings.muted));mute.setAttribute('aria-pressed','true');bar.append(mute);
  const detail=make('details','studio-sound-options'),summary=make('summary','','Mix');summary.setAttribute('aria-label','Studio sound volumes');detail.append(summary);
  const mixer=make('div','studio-mixer');
  for(const [name,label] of [['ambience','Ambience'],['effects','Footsteps & typing'],['cat','Cat']]){
    const row=make('label','',label),input=document.createElement('input');input.type='range';input.min=0;input.max=100;input.dataset.sound=name;input.setAttribute('aria-label',label+' volume');input.addEventListener('input',()=>audio.set(name,Number(input.value)/100),{signal});row.append(input);mixer.append(row);
  }
  mixer.append(make('small','','Sound plays in one visible Studio at a time.'));detail.append(mixer);bar.append(detail);
  const status=make('p','studio-play-hint');status.setAttribute('role','status');status.hidden=true;host.append(status);owned.push(status);
  let hintTimer;
  function say(text){clearTimeout(hintTimer);status.textContent=text;status.hidden=!text;if(text)hintTimer=setTimeout(()=>{status.hidden=true;},5000);}
  select.addEventListener('change',()=>{onMoveChange?.(select.value);say(select.value?'Click a clear floor to walk. Work always takes priority.':'Idle wandering resumed.');},{signal});
  const audio=createStudioAudio({visible,onChange:p=>{mute.textContent=p.muted?'Sound off':'Sound on';mute.setAttribute('aria-label',p.muted?'Unmute Studio sounds':'Mute Studio sounds');mute.setAttribute('aria-pressed',String(p.muted));for(const input of mixer.querySelectorAll('input'))input.value=Math.round(p[input.dataset.sound]*100);}});
  mute.textContent=audio.settings.muted?'Sound off':'Sound on';mute.setAttribute('aria-pressed',String(audio.settings.muted));mute.setAttribute('aria-label',audio.settings.muted?'Unmute Studio sounds':'Mute Studio sounds');
  for(const input of mixer.querySelectorAll('input'))input.value=Math.round(audio.settings[input.dataset.sound]*100);
  const feed=host.closest('.center')?.querySelector('.feedwrap'),panels={};
  if(feed)for(const [id,spec] of Object.entries(wingRooms)){
    const panel=make('aside','studio-wing studio-wing-'+id);panel.setAttribute('aria-label',spec.name);panel.dataset.wing=id;
    const header=make('div','studio-wing-header'),name=make('strong','',spec.name),light=button('☀',()=>onLight(id));light.setAttribute('aria-label',spec.name+' lights');header.append(name,light);
    const viewport=make('div','studio-wing-view'),footer=make('div','studio-wing-footer');
    footer.append(button(id==='gallery'?'Open Gallery':'Open Notebook',()=>onOpen(id)),button('Walk here',()=>onVisit(id)));
    panel.append(header,viewport,footer);feed.append(panel);owned.push(panel);panels[id]={panel,viewport,light};
  }
  feed?.classList.add('studio-surround');
  return {audio,panels,get selected(){return select.value;},say,
    update(canMove){for(const o of select.options)if(o.value){o.disabled=!canMove(o.value);o.textContent=(o.value==='codex'?'Codex':'Claude')+(o.disabled?' · busy / resting':'');}if(select.value&&!canMove(select.value)){select.value='';say('Back to work. Movement is available again when idle.');}},
    lights(values){for(const [id,p] of Object.entries(panels)){p.light.setAttribute('aria-pressed',String(values[id]!==false));p.light.textContent=values[id]===false?'☾':'☀';}const name=host.dataset.room;const on=name==='all'?Object.values(values).every(v=>v===true):values[name]!==false;roomLight.textContent=(name==='all'?Object.values(values).some(v=>v!==false)&&!on:values[name]==='mixed')?'Lights mixed':on?'Lights on':'Lights off';roomLight.setAttribute('aria-pressed',String(on));},
    dispose(){abort.abort();clearTimeout(hintTimer);audio.dispose();for(const el of owned)el.remove();feed?.classList.remove('studio-surround');}};
}
