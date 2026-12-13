// Settings → Updates (installed desktop app only): check, download progress, release notes and the two ways
// to install. The page has no native access: every action goes to the backend, which asks the app's host.
const when=at=>at?new Date(at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}):'';
const size=n=>n>=1048576?(n/1048576).toFixed(0)+' MB':Math.max(1,Math.round(n/1024))+' KB';
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
// What the panel says for a view from /api/app-update. Kept separate from the DOM so it can be tested.
export function updateStatus(view){
  const f=view.found,b=view.busy||{running:0,queued:0},work=b.running+b.queued;
  const busyText=[b.running?plural(b.running,'running task'):'',b.queued?plural(b.queued,'queued task'):''].filter(Boolean).join(' and ');
  let text,level='',actions=[];
  switch(view.phase){
    case 'checking':text='Checking for updates…';break;
    case 'available':text='Relay '+f.version+' is available.';actions=['download'];break;
    case 'downloading':{
      const p=view.progress||{};
      text='Downloading Relay '+f.version+'… '+(p.total?Math.min(100,Math.floor(p.downloaded/p.total*100))+'% of '+size(p.total):p.downloaded?size(p.downloaded):'');
      break;
    }
    case 'ready':
      text='Relay '+f.version+' is downloaded and ready to install.'+(work?' '+busyText[0].toUpperCase()+busyText.slice(1)+' right now.':'');
      level='good';actions=work?['idle','now']:['now'];break;
    case 'waiting':text=view.when==='now'?'Preparing to install Relay '+f.version+'…':'Relay '+f.version+' will install when agents finish: waiting for '+(busyText||'the last task')+'. New tasks can still start until then.';actions=['cancel'];break;
    case 'flush':text='Saving drafts before installing Relay '+f.version+'…';actions=['cancel'];break;
    case 'installing':text='Backing up your conversations and installing Relay '+f.version+'. Relay will close and reopen.';break;
    default:text=view.checkedAt?'Relay is up to date. Last checked '+when(view.checkedAt)+'.':'Not checked yet.';actions=['check'];
  }
  if(['available','ready'].includes(view.phase))actions.push('check');
  const last=view.last;
  const lastText=!last?'':last.result==='updated'?'Updated from '+last.from+' to '+last.to+' on '+when(last.finishedAt)+'.'
    :'The update to '+last.to+' on '+when(last.startedAt)+' was not installed'+(last.error?': '+last.error:'.')+(last.restored?' The database from before it was restored.':'');
  // Say what failed in plain words, then the technical reason.
  const cause={check:'Relay could not check for updates. Check your internet connection and try again. Details: ',download:'The update was not downloaded; nothing was changed. Details: '}[view.error?.during]||'';
  return {text,level,actions,lastText,error:view.error?cause+view.error.message:'',
    confirmNow:view.phase==='ready'&&b.running>0?'Restart now? '+plural(b.running,'running task')+' will be stopped and will need to be retried.':''};
}
export function createAppUpdateSettings({api,openSettings}){
  const panel=document.querySelector('#appUpdate'),bar=document.querySelector('#appUpdateBar');
  const $=id=>panel.querySelector(id);
  const buttons={check:$('#appUpdateCheck'),download:$('#appUpdateDownload'),idle:$('#appUpdateIdle'),now:$('#appUpdateNow'),cancel:$('#appUpdateCancel')};
  let view=null,timer=null,flushing=false,lastPhase=null,dismissed=sessionStorage.getItem('relay.appUpdateLater')||'';
  function render(){
    panel.hidden=!view?.supported;
    if(!view?.supported)return;
    const s=updateStatus(view);
    $('#appUpdateVersion').textContent='Relay Desktop '+view.version;
    const status=$('#appUpdateStatus');status.textContent=s.text;status.dataset.level=s.level;
    $('#appUpdateError').textContent=s.error;$('#appUpdateError').hidden=!s.error;
    $('#appUpdateLast').textContent=s.lastText;$('#appUpdateLast').hidden=!s.lastText;
    const notes=$('#appUpdateNotes');notes.hidden=!view.found?.notes;
    $('#appUpdateNotesText').textContent=view.found?.notes||'';
    const meter=$('#appUpdateProgress'),p=view.progress;
    meter.hidden=view.phase!=='downloading'||!p?.total;if(p?.total){meter.max=p.total;meter.value=p.downloaded;}
    for(const [name,button] of Object.entries(buttons))button.hidden=!s.actions.includes(name);
    $('#appUpdateAuto').checked=view.auto===true;
    clearTimeout(timer);
    // Follow a download or a pending installation while the panel is on screen.
    if(['checking','downloading','waiting','flush','installing'].includes(view.phase)&&panel.closest('dialog')?.open)timer=setTimeout(refresh,1500);
  }
  async function refresh(){
    try{view=await api('app-update');}catch{view={supported:false};}
    render();
  }
  async function act(body,button){
    if(button)button.disabled=true;
    try{view=await api('app-update',body);}catch(e){if(view)view={...view,error:{message:e.message}};}
    finally{if(button)button.disabled=false;}
    render();
  }
  buttons.check.onclick=()=>{view={...view,phase:'checking',error:null};render();act({action:'check'},buttons.check);};
  buttons.download.onclick=()=>act({action:'download'},buttons.download);
  buttons.idle.onclick=()=>act({action:'install',when:'idle'},buttons.idle);
  buttons.now.onclick=()=>{const q=updateStatus(view).confirmNow;if(q&&!confirm(q))return;act({action:'install',when:'now'},buttons.now);};
  buttons.cancel.onclick=()=>act({action:'cancel'},buttons.cancel);
  $('#appUpdateAuto').onchange=e=>act({action:'auto',enabled:e.target.checked});
  bar.querySelector('#appUpdateView').onclick=()=>{openSettings();panel.open=true;panel.scrollIntoView({block:'nearest'});};
  bar.querySelector('#appUpdateLater').onclick=()=>{dismissed=bar.dataset.version||'';sessionStorage.setItem('relay.appUpdateLater',dismissed);bar.hidden=true;};
  // Called with every state refresh: {phase,version,when} or null.
  async function sync(summary){
    const phase=summary?.phase||null;
    bar.hidden=!(phase==='ready'&&summary.version!==dismissed);
    if(phase==='ready'){bar.dataset.version=summary.version;bar.querySelector('#appUpdateBarText').textContent='Relay '+summary.version+' is ready to install.';}
    if(phase!==lastPhase){lastPhase=phase;if(panel.closest('dialog')?.open)refresh();}
    if(phase==='flush'&&!flushing){
      // The backend is about to install: save drafts first, as closing Relay does.
      flushing=true;
      let ok=true,message='';
      try{
        if(typeof window.relayDraftBackup?.flush!=='function')throw Error('Draft backup is not ready.');
        await window.relayDraftBackup.flush();
      }catch(e){ok=false;message=e.message;}
      try{await api('app-update',{action:'flushed',ok,message});}catch{}
      flushing=false;
    }
  }
  return {refresh,sync};
}
