import {effortLabels,cleanModelOptions,compatibleOptions} from './model-options.js';
const catalogs=new Map();
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let sequence=0;
export class ModelPicker extends HTMLElement{
  constructor(){super();this._value='';this._options={effort:'',speed:''};this.catalog={models:[],notice:'Loading models…'};}
  get value(){return this._value;}
  set value(v){this._value=String(v??'');this.paintLabel();}
  get options(){return {...this._options};}
  set options(v){this._options=cleanModelOptions(v);this.paintLabel();}
  get disabled(){return this.hasAttribute('disabled');}
  set disabled(v){this.toggleAttribute('disabled',!!v);if(this.trigger)this.trigger.disabled=!!v;if(v)this.close();}
  focus(){this.trigger?.focus();}
  connectedCallback(){
    if(this.trigger)return;
    this._value=this.getAttribute('value')||this._value;
    const uid='model-menu-'+(++sequence);
    this.innerHTML='<button type="button" class="model-trigger" aria-haspopup="menu" aria-expanded="false" aria-controls="'+uid+'"></button><div class="model-popover" id="'+uid+'" popover="auto"><div class="model-main model-panel" role="menu"></div><div class="model-sub model-panel" role="menu" hidden></div></div>';
    this.trigger=this.querySelector('button');this.popup=this.querySelector('.model-popover');this.main=this.querySelector('.model-main');this.sub=this.querySelector('.model-sub');
    this.trigger.disabled=this.disabled;this.trigger.onclick=()=>this.popup.matches(':popover-open')?this.close():this.open();
    this.trigger.onkeydown=e=>{if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();this.open();}};
    this.popup.addEventListener('toggle',()=>{this.trigger.setAttribute('aria-expanded',String(this.popup.matches(':popover-open')));});
    this.popup.addEventListener('click',e=>this.action(e));
    this.popup.addEventListener('pointerover',e=>{const b=e.target.closest('[data-submenu]');if(b&&e.pointerType==='mouse')this.showSub(b.dataset.submenu,false);});
    this.popup.addEventListener('keydown',e=>this.key(e));
    this.paintLabel();
  }
  disconnectedCallback(){this.close();}
  paintLabel(){
    if(!this.trigger)return;
    const model=this.catalog.models.find(m=>m.id===this.value),pretty=this.value.replace(/^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/i,(_,v,n)=>'GPT-'+v+' '+n[0].toUpperCase()+n.slice(1));
    const label=model?.name||pretty||this.getAttribute('default-label')||'Default';
    const detail=this.hasAttribute('options')?[(this._options.effort&&effortLabels[this._options.effort])||'Default effort',this._options.speed==='fast'?'Fast':null].filter(Boolean).join(' · '):'';
    this.trigger.innerHTML='<span>'+esc(label)+(detail?'<small> · '+esc(detail)+'</small>':'')+'</span><span aria-hidden="true">⌄</span>';
    this.trigger.setAttribute('aria-label',(this.getAttribute('aria-label')||this.getAttribute('agent')+' model')+': '+label+(detail?', '+detail:''));
  }
  async open(){
    if(this.disabled)return;
    this.sub.hidden=true;this.popup.classList.remove('has-sub');this.render();this.popup.showPopover();this.trigger.setAttribute('aria-expanded','true');this.position();this.main.querySelector('button')?.focus();
    const agent=this.getAttribute('agent');
    if(!catalogs.has(agent)||Date.now()-catalogs.get(agent).time>300000)catalogs.set(agent,{time:Date.now(),promise:fetch('/api/models?agent='+encodeURIComponent(agent)).then(r=>{if(!r.ok)throw Error();return r.json();}).catch(()=>({models:[],notice:'Model catalog unavailable. You can still enter a custom model ID.'}))});
    this.catalog=await catalogs.get(agent).promise;this.paintLabel();
    if(this.popup.matches(':popover-open')){this.render();this.position();this.main.querySelector('[aria-checked="true"]')?.focus();}
  }
  close(){if(this.popup?.matches(':popover-open'))this.popup.hidePopover();this.trigger?.setAttribute('aria-expanded','false');}
  position(){
    const r=this.trigger.getBoundingClientRect(),wide=innerWidth>=600,w=this.sub.hidden?264:wide?536:264;
    this.popup.style.width=Math.min(w,innerWidth-24)+'px';
    this.popup.style.left=Math.max(12,Math.min(r.left,innerWidth-w-12))+'px';
    const h=Math.min(this.popup.scrollHeight,innerHeight-24);
    this.popup.style.top=Math.max(12,Math.min(r.bottom+6,innerHeight-h-12))+'px';
  }
  row(m){return '<button type="button" role="menuitemradio" aria-checked="'+(m.id===this.value)+'" data-model="'+esc(m.id)+'" title="'+esc(m.description)+'"><span>'+esc(m.name)+'</span><span class="model-tick">'+(m.id===this.value?'✓':'')+'</span></button>';}
  render(){
    const model=this.catalog.models.find(m=>m.id===this.value),current=this.value&&!model?this.row({id:this.value,name:this.value,description:'Custom or previously selected model'}):'';
    this.main.innerHTML='<div class="model-heading">'+(this.getAttribute('agent')==='codex'?'Codex':'Claude Code')+' model</div>'+(this.hasAttribute('required-model')?'':this.row({id:'',name:this.getAttribute('default-label')||'Default',description:'Use the configured default'}))+current+this.catalog.models.filter(m=>!m.more).map(m=>this.row(m)).join('')+
      (this.catalog.models.some(m=>m.more)?'<div class="model-divider"></div><button type="button" role="menuitem" aria-haspopup="menu" data-submenu="more"><span>More models</span><span>›</span></button>':'')+
      (this.hasAttribute('options')&&model?.efforts.length?'<div class="model-divider"></div><button type="button" role="menuitem" aria-haspopup="menu" data-submenu="effort"><span>Reasoning effort</span><small>'+esc(effortLabels[this._options.effort]||'Default')+' ›</small></button>':'')+
      (this.hasAttribute('options')&&model?.fast?'<button type="button" role="menuitemcheckbox" aria-checked="'+(this._options.speed===''?'mixed':this._options.speed==='fast')+'" data-fast><span>Fast mode'+(this._options.speed===''?' <small>Provider default</small>':'')+'</span><span class="model-toggle '+(this._options.speed==='fast'?'on':'')+'" aria-hidden="true"></span></button><p class="model-note">Higher usage or cost. Provider access and opt-in may be required.</p>':'')+
      '<div class="model-divider"></div><button type="button" role="menuitem" data-submenu="custom"><span>Custom model ID…</span><span>›</span></button><p class="model-note">'+esc(this.catalog.notice)+'</p>';
    this.main.querySelectorAll('button').forEach(b=>b.tabIndex=-1);
  }
  showSub(kind,focus=true){
    this.subKind=kind;this.sub.hidden=false;this.popup.classList.add('has-sub');
    const model=this.catalog.models.find(m=>m.id===this.value);
    let content='';
    if(kind==='more')content=this.catalog.models.filter(m=>m.more).map(m=>this.row(m)).join('');
    if(kind==='effort')content='<p class="model-note">Higher effort allows more thinking and can take longer and use more of your allowance.</p>'+['',...(model?.efforts||[])].map(e=>'<button type="button" role="menuitemradio" aria-checked="'+(this._options.effort===e)+'" data-effort="'+e+'"><span>'+esc(effortLabels[e]||'Default')+(e&&e===model?.defaultEffort?' <small>Recommended</small>':'')+'</span><span class="model-tick">'+(this._options.effort===e?'✓':'')+'</span></button>').join('');
    if(kind==='custom')content='<label class="model-custom-label">Model ID<input class="model-custom" maxlength="180" autocomplete="off" value="'+esc(this.value)+'" placeholder="Model ID or alias"></label><p class="model-note">Use an ID supported by your provider and account.</p><p class="model-error" role="alert"></p><button type="button" data-custom-save>Use model</button>';
    this.sub.innerHTML='<button type="button" class="model-back" role="menuitem" data-back>‹ Back</button><div class="model-heading">'+({more:'More models',effort:'Reasoning effort',custom:'Custom model'}[kind])+'</div>'+content;
    this.sub.querySelectorAll('button').forEach(b=>b.tabIndex=-1);this.position();
    if(focus)(this.sub.querySelector('input')||this.sub.querySelector('[aria-checked="true"]')||this.sub.querySelector('button:not([data-back])'))?.focus();
  }
  back(){const key=this.subKind;this.sub.hidden=true;this.popup.classList.remove('has-sub');this.position();this.main.querySelector('[data-submenu="'+key+'"]')?.focus();}
  changed(){this.paintLabel();this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));}
  select(id){this.value=id;this._options=compatibleOptions(this._options,this.catalog.models.find(m=>m.id===id));this.changed();this.close();this.focus();}
  action(e){
    const b=e.target.closest('button');if(!b)return;e.preventDefault();
    if(b.hasAttribute('data-model'))return this.select(b.dataset.model);
    if(b.dataset.submenu)return this.showSub(b.dataset.submenu);
    if(b.hasAttribute('data-back'))return this.back();
    if(b.hasAttribute('data-effort')){this._options.effort=b.dataset.effort;this.changed();this.close();this.focus();}
    if(b.hasAttribute('data-fast')){this._options.speed=this._options.speed==='fast'?'standard':'fast';this.changed();this.render();this.main.querySelector('[data-fast]')?.focus();}
    if(b.hasAttribute('data-custom-save')){
      const value=this.sub.querySelector('input').value.trim();
      if(!/^[a-zA-Z0-9][a-zA-Z0-9_./:\[\]-]*$/.test(value)){this.sub.querySelector('.model-error').textContent='Enter a valid model ID.';return;}
      this.select(value);
    }
  }
  key(e){
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(!this.sub.hidden)this.back();else{this.close();this.focus();}return;}
    if(e.target.matches('input')){if(e.key==='Enter'){e.preventDefault();this.sub.querySelector('[data-custom-save]').click();}return;}
    if(e.key==='Tab'){this.close();return;}
    if(e.key==='ArrowRight'&&e.target.dataset.submenu){e.preventDefault();this.showSub(e.target.dataset.submenu);return;}
    if(e.key==='ArrowLeft'&&!this.sub.hidden){e.preventDefault();this.back();return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
    e.preventDefault();const buttons=[...e.target.closest('.model-panel').querySelectorAll('button')],i=buttons.indexOf(e.target);
    buttons[e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
  }
}
customElements.define('model-picker',ModelPicker);
