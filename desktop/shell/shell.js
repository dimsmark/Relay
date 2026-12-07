const $=id=>document.getElementById(id);
const invoke=(command)=>window.__TAURI_INTERNALS__.invoke(command);
let choosing=false,localError='';
function render(s){
  $('title').textContent={choose:'Welcome to Relay',starting:'Opening your workspace',running:'Relay is running',error:'Relay could not continue',stopping:'Closing Relay'}[s.phase]||'Relay';
  $('message').textContent=s.message;
  $('detail').textContent=localError||s.detail||'';
  $('project').textContent=s.project||'';
  $('choose').hidden=!['choose','error'].includes(s.phase);
  $('retry').hidden=s.phase!=='error'||!s.project;
  $('choose').disabled=choosing;
}
$('choose').onclick=async()=>{choosing=true;localError='';$('choose').disabled=true;try{await invoke('choose_project');}catch(e){localError=String(e);$('detail').textContent=localError;}finally{choosing=false;}};
$('retry').onclick=async()=>{localError='';try{await invoke('retry_backend');}catch(e){localError=String(e);$('detail').textContent=localError;}};
async function refresh(){try{render(await invoke('desktop_status'));}catch(e){$('message').textContent='The desktop connection was interrupted.';$('detail').textContent=String(e);}setTimeout(refresh,300);}
refresh();
