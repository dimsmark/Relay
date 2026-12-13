const $=id=>document.getElementById(id);
const invoke=(command)=>window.__TAURI_INTERNALS__.invoke(command);
let choosing=false,localError='',recoveryNote='',recoveryBusy=false;
function render(s){
  $('title').textContent={choose:'Welcome to Relay',starting:'Opening your workspace',running:'Relay is running',error:'Relay could not continue',stopping:/update/i.test(s.message)?'Updating Relay':'Closing Relay'}[s.phase]||'Relay';
  $('message').textContent=s.message;
  $('detail').textContent=localError||s.detail||'';
  $('project').textContent=s.project||'';
  $('choose').hidden=!['choose','error'].includes(s.phase);
  $('retry').hidden=s.phase!=='error'||!s.project;
  $('choose').disabled=choosing;
}
// After an update, a workspace that will not start can go back: the database copy made just before the
// update, and the previous version's installer when Relay kept it.
function renderRecovery(r){
  $('recovery').hidden=!r;
  if(!r)return;
  $('recoveryText').textContent='Relay was updated from version '+r.from+' to '+r.to+' and its workspace did not start. '
    +(r.restored?'The database from before the update is back in place. ':r.backup?'A copy of your conversations from just before the update is on this computer. ':'')
    +(r.installer?'':'The previous version’s installer is not on this computer; you can download it from github.com/dimsmark/Relay/releases.');
  $('restore').hidden=!r.backup||r.restored;$('previous').hidden=!r.installer;
  $('restore').disabled=$('previous').disabled=recoveryBusy;
  $('recoveryResult').textContent=recoveryNote;
}
async function recover(command){
  recoveryBusy=true;recoveryNote='';$('restore').disabled=$('previous').disabled=true;
  try{recoveryNote=(await invoke(command))||'';if(command==='restore_update_backup')recoveryNote+=' Now choose Try again, or reinstall the previous version.';}
  catch(e){recoveryNote=String(e);}
  finally{recoveryBusy=false;$('recoveryResult').textContent=recoveryNote;}
}
$('restore').onclick=()=>recover('restore_update_backup');
$('previous').onclick=()=>recover('reinstall_previous');
$('choose').onclick=async()=>{choosing=true;localError='';$('choose').disabled=true;try{await invoke('choose_project');}catch(e){localError=String(e);$('detail').textContent=localError;}finally{choosing=false;}};
$('retry').onclick=async()=>{localError='';try{await invoke('retry_backend');}catch(e){localError=String(e);$('detail').textContent=localError;}};
async function refresh(){try{const s=await invoke('desktop_status');render(s);renderRecovery(s.phase==='error'?await invoke('update_recovery'):null);}catch(e){$('message').textContent='The desktop connection was interrupted.';$('detail').textContent=String(e);}setTimeout(refresh,300);}
refresh();
