// Desktop project conveniences. All native actions go through the authenticated backend.
export function createDesktopProjects({api,project,onImported}){
  const $=selector=>document.querySelector(selector);
  const browse=$('#projectBrowse'),enabled=document.documentElement.dataset.profile==='desktop';
  browse.hidden=!enabled;
  const importOpen=$('#relayImportOpen');
  importOpen.hidden=!enabled;
  if(!enabled)return {check(){}};
  const folder=$('#projectFolder'),form=$('#projectForm'),dialog=$('#newProject');
  let pickerVersion=0;
  dialog.addEventListener('close',()=>pickerVersion++);
  browse.onclick=async()=>{
    const version=++pickerVersion,submit=form.querySelector('.send');
    browse.disabled=true;submit.disabled=true;folder.readOnly=true;browse.textContent='Choosing…';
    $('#projectError').textContent='';
    try{
      const result=await api('desktop/choose-folder',{});
      if(version===pickerVersion&&dialog.open&&result.folder!==null){
        folder.value=result.folder;folder.dispatchEvent(new Event('input',{bubbles:true}));
      }
    }catch(error){if(version===pickerVersion&&dialog.open)$('#projectError').textContent=error.message;}
    finally{browse.disabled=false;submit.disabled=false;folder.readOnly=false;browse.textContent='Browse…';}
  };
  // Enter in another field must not submit while the native picker is outstanding.
  form.addEventListener('submit',event=>{if(browse.disabled){event.preventDefault();event.stopImmediatePropagation();}},true);

  const box=$('#relayImport'),title=$('#relayImportTitle'),detail=$('#relayImportDetail');
  const action=$('#relayImportAction'),status=$('#relayImportStatus');
  const dismissed=new Set();
  const dismissKey=()=> 'relay.importDismissed.'+project();
  const isDismissed=()=>{try{return localStorage.getItem(dismissKey())==='1'||dismissed.has(project());}catch{return dismissed.has(project());}};
  $('#relayImportDismiss').onclick=()=>{dismissed.add(project());try{localStorage.setItem(dismissKey(),'1');}catch{}box.hidden=true;};
  let busy=false,mode='check';
  async function check(){
    if(isDismissed()){box.hidden=true;return;}
    if(busy)return;busy=true;action.disabled=true;
    try{
      const info=await api('projects/'+encodeURIComponent(project())+'/relay-import');
      box.hidden=!info.available||isDismissed();
      if(info.available){
        title.textContent='Conversations found in this project folder';
        action.textContent='Import '+info.conversations+' conversation'+(info.conversations===1?'':'s');
        detail.hidden=false;status.textContent='';mode='import';
      }
    }catch(error){
      box.hidden=isDismissed();title.textContent='Could not check for saved conversations';detail.hidden=true;
      status.textContent=error.message;action.textContent='Try again';mode='check';
    }finally{busy=false;action.disabled=false;}
  }
  action.onclick=async()=>{
    if(busy)return;
    if(mode==='check'){await check();return;}
    busy=true;action.disabled=true;status.textContent='';
    try{
      if(mode==='import'){
        const result=await api('projects/'+encodeURIComponent(project())+'/relay-import',{});
        title.textContent=result.conversations+' conversation'+(result.conversations===1?'':'s')+' imported';
        status.textContent=result.messages+' messages copied. The original conversations are unchanged.';
        detail.hidden=true;mode='view';action.textContent='View sessions';
      }
      if(!await onImported())status.textContent='The import is saved, but the session list could not reload. Select View sessions to try again.';
    }catch(error){status.textContent=error.message;}
    finally{busy=false;action.disabled=false;}
  };
  // A database may live under a different project (for example Alex owns Inferno's history).
  const sourceDialog=$('#relayImportDialog'),sourceForm=$('#relayImportForm'),sourceFolder=$('#relayImportFolder');
  const sourceBrowse=$('#relayImportBrowse'),confirm=$('#relayImportConfirm'),close=$('#relayImportClose');
  const preview=$('#relayImportPreview'),error=$('#relayImportError');
  let revision=0,sourceBusy=false,copying=false,reviewed=null,target=null,copied=false;
  function lock(value){sourceBusy=value;sourceBrowse.disabled=value;confirm.disabled=value;sourceFolder.readOnly=value;close.disabled=copying;}
  function resetPreview(){reviewed=null;copied=false;preview.textContent='';error.textContent='';confirm.textContent='Check conversations';}
  importOpen.onclick=()=>{
    revision++;target=project();resetPreview();lock(false);
    $('#relayImportTarget').textContent='Import into '+$('#crumbProject').textContent+' ('+$('#crumbProject').title+').';
    sourceDialog.showModal();sourceFolder.focus();
  };
  close.onclick=()=>sourceDialog.close();
  sourceDialog.addEventListener('cancel',event=>{if(copying)event.preventDefault();});
  sourceDialog.addEventListener('close',()=>revision++);
  sourceFolder.addEventListener('input',resetPreview);
  sourceBrowse.onclick=async()=>{
    if(sourceBusy)return;
    const version=revision;lock(true);error.textContent='';
    try{
      const result=await api('desktop/choose-folder',{});
      if(version===revision&&sourceDialog.open&&result.folder!==null){sourceFolder.value=result.folder;resetPreview();}
    }catch(err){if(version===revision)error.textContent=err.message;}
    finally{if(version===revision)lock(false);}
  };
  sourceForm.onsubmit=async event=>{
    event.preventDefault();if(sourceBusy)return;
    const version=revision,folder=sourceFolder.value.trim(),route='projects/'+encodeURIComponent(target)+'/relay-import';
    copying=copied||reviewed===folder;lock(true);error.textContent='';
    try{
      if(copying){
        if(!copied){
          const result=await api(route,{sourceFolder:folder});copied=true;
          preview.textContent=result.conversations+' conversation'+(result.conversations===1?'':'s')+' imported; '+result.messages+' messages copied. Originals are unchanged.';
        }
        confirm.textContent='View sessions';
        if(await onImported()){sourceDialog.close();box.hidden=true;}
        else error.textContent='The import is saved, but the session list could not reload. Select View sessions to try again.';
      }else{
        const info=await api(route,{sourceFolder:folder,preview:true});
        if(version!==revision||!sourceDialog.open)return;
        reviewed=info.available?folder:null;
        preview.textContent=info.available?info.conversations+' matching conversation'+(info.conversations===1?'':'s')+' found for '+$('#crumbProject').textContent+'. '+info.imported+' already imported.':info.reason;
        confirm.textContent=info.available?'Import '+info.conversations+' conversation'+(info.conversations===1?'':'s'):'Check conversations';
      }
    }catch(err){if(version===revision)error.textContent=err.message;}
    finally{copying=false;if(version===revision)lock(false);}
  };
  return {check};
}
