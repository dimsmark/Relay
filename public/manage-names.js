// Project management and session titles share a small, keyboard-accessible dialog.
export function createNameManager({api,project,refresh,onSessionRenamed,onProjectRenamed,onProjectDeleted,toast}){
  const $=selector=>document.querySelector(selector);
  const dialog=$('#manageItem'),form=$('#manageItemForm'),input=$('#manageItemName');
  const submit=$('#manageItemSubmit'),cancel=$('#manageItemCancel'),error=$('#manageItemError');
  const more=$('#projectMore'),menu=$('#projectActions');
  let action=null,busy=false;
  const phone=document.documentElement.dataset.profile==='phone';
  more.hidden=phone;
  // Phone access deliberately excludes project administration and new host APIs.
  $('#sessionActions [data-session-action="rename"]').hidden=phone;
  function closeMenu(focus=false){menu.hidden=true;more.setAttribute('aria-expanded','false');if(focus)more.focus();}
  more.onclick=()=>{
    if(!menu.hidden){closeMenu(true);return;}
    if(!project()||busy)return;
    menu.hidden=false;more.setAttribute('aria-expanded','true');
    const r=more.getBoundingClientRect(),m=menu.getBoundingClientRect();
    menu.style.left=Math.max(8,Math.min(r.right-m.width,innerWidth-m.width-8))+'px';
    menu.style.top=Math.max(8,Math.min(r.bottom+4,innerHeight-m.height-8))+'px';
    menu.querySelector('button').focus();
  };
  document.addEventListener('pointerdown',e=>{if(!e.target.closest('#projectActions,#projectMore'))closeMenu();});
  window.addEventListener('resize',()=>closeMenu());
  document.addEventListener('scroll',e=>{if(!menu.contains(e.target))closeMenu();},true);
  menu.onkeydown=e=>{
    if(e.key==='Escape'||e.key==='Tab'){if(e.key==='Escape')e.preventDefault();closeMenu(true);return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
    e.preventDefault();const items=[...menu.querySelectorAll('button')],i=items.indexOf(document.activeElement);
    items[e.key==='Home'?0:e.key==='End'?items.length-1:(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
  };
  function open(kind,item){
    if(busy||!item||phone)return;
    action={kind,item};error.textContent='';
    const deleting=kind==='delete',session=kind==='session';
    $('#manageItemTitle').textContent=deleting?'Delete project?':session?'Rename session':'Rename project';
    $('#manageItemDetail').textContent=deleting?
      'Permanently remove “'+item.name+'” and all its conversations and saved project data from Relay? This cannot be undone. Files in the project folder stay on disk. Queued and waiting work will be cancelled. Running work must finish or be stopped first.':
      session?'Choose a name for this conversation. It stays when you send more messages.':'Change the name shown in Relay. The project folder stays the same.';
    $('#manageItemFolder').hidden=session;$('#manageItemFolder').textContent=session?'':item.folder;
    $('#manageItemField').hidden=deleting;input.disabled=deleting;input.required=!deleting;
    $('#manageItemLabel').textContent=session?'Session name':'Project name';input.maxLength=session?120:80;
    input.value=session?item.title:item.name;submit.textContent=deleting?'Delete project':'Save name';
    submit.classList.toggle('danger',deleting);submit.classList.toggle('primary',!deleting);dialog.showModal();
    if(deleting)cancel.focus();else{input.focus();input.select();}
  }
  menu.onclick=e=>{const b=e.target.closest('[data-project-action]');if(!b)return;closeMenu(true);open(b.dataset.projectAction,project());};
  cancel.onclick=()=>dialog.close();
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  dialog.addEventListener('close',()=>{action=null;});
  input.addEventListener('input',()=>{error.textContent='';});
  form.onsubmit=async e=>{
    e.preventDefault();if(!action||busy)return;
    const {kind,item}=action,name=input.value.trim();
    if(kind!=='delete'&&!name){error.textContent='Enter a name.';input.focus();return;}
    busy=true;submit.disabled=true;cancel.disabled=true;input.readOnly=true;error.textContent='';
    try{
      if(kind==='delete'){
        const result=await api('projects/delete',{});
        dialog.close();onProjectDeleted(result.project);return;
      }
      if(kind==='session'){
        const result=await api('session/rename',{session:item.id,title:name});onSessionRenamed(item.id,result.title);
      }else{
        const result=await api('projects/rename',{name});onProjectRenamed(result.project);
      }
      dialog.close();toast((kind==='session'?'Session':'Project')+' renamed.');
      if(!await refresh())toast('The new name is saved. Reload to refresh the rest of the page.');
    }catch(err){error.textContent=err.message;}
    finally{busy=false;submit.disabled=false;cancel.disabled=false;input.readOnly=false;}
  };
  return {renameSession:session=>open('session',session)};
}
