export function createDesktopSetup({api,project,rediscover}){
  const enabled=document.documentElement.dataset.profile==='desktop';
  if(!enabled)return {guide(){},refresh(){}};
  const dialog=document.createElement('dialog');dialog.className='desktop-confirm';dialog.setAttribute('aria-label','Review desktop action');
  dialog.innerHTML='<form method="dialog"><h2></h2><p class="desktop-explanation"></p><pre></pre><p class="err" role="alert"></p><div class="actions"><button value="cancel" class="button">Cancel</button><button value="continue" class="send">Continue</button></div></form>';
  document.body.append(dialog);
  let reviewing=false;
  async function review(title,explanation,command){
    if(reviewing)return false;reviewing=true;
    dialog.querySelector('h2').textContent=title;dialog.querySelector('p').textContent=explanation;dialog.querySelector('pre').textContent=command;dialog.returnValue='cancel';dialog.showModal();
    await new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));reviewing=false;return dialog.returnValue==='continue';
  }
  const section=document.createElement('section');section.id='desktopActions';
  section.innerHTML='<h3>Desktop actions</h3><div class="desktop-jobs" role="status"></div><details><summary>Open project in another app</summary><p class="muted small">Choose an editor or app executable. Relay passes the current project folder to it. This app stays open when Relay closes; agent workers still stop with Relay.</p><label class="field">Application path<input class="desktop-program" placeholder="C:\\Path\\Editor.exe" autocomplete="off"></label><button type="button" class="button desktop-open">Review and open…</button><p class="desktop-open-status small" role="status"></p></details>';
  document.getElementById('agentSetup').append(section);
  const trayHint=document.createElement('p');trayHint.className='muted small';trayHint.textContent='Closing the window keeps Relay and running tasks in the system tray. Use Open Relay to return, or Quit Relay to exit.';section.prepend(trayHint);
  const input=section.querySelector('input');input.value=localStorage.getItem('relay.desktop.editor')||'';
  section.querySelector('.desktop-open').onclick=async()=>{
    const out=section.querySelector('.desktop-open-status');out.textContent='';
    try{
      const request={file:input.value.trim(),project:project()},plan=await api('desktop/application',{...request,preview:true});
      if(!await review('Open project in this app?','This application will remain open after Relay closes.',plan.file+'\nProject: '+plan.cwd))return;
      await api('desktop/application',{...request,confirmation:plan.confirmation});localStorage.setItem('relay.desktop.editor',plan.file);out.textContent='Application launched. It is managed separately from Relay.';
    }catch(error){out.textContent=error.message;}
  };
  let timer,refreshing=false;const watched=new Set(),finished=new Set(),outcomes=new Map();
  async function refresh(){
    clearTimeout(timer);if(refreshing)return;refreshing=true;
    const box=section.querySelector('.desktop-jobs');
    try{
      const {actions}=await api('agents/actions');box.replaceChildren();
      for(const action of actions){
        const row=document.createElement('p');row.className='small';row.textContent=(action.agent==='codex'?'Codex':'Claude')+' '+(action.action==='install'?'installation':'sign-in')+': '+action.status+'. ';
        if(['running','cancelling'].includes(action.status)){
          watched.add(action.id);
          const cancel=document.createElement('button');cancel.type='button';cancel.className='button';cancel.textContent='Cancel setup';cancel.disabled=action.status==='cancelling';
          cancel.onclick=async()=>{cancel.disabled=true;try{await api('agents/action',{cancel:action.id});await refresh();}catch(e){row.append(e.message);cancel.disabled=false;}};row.append(cancel);
        }else if(watched.has(action.id)&&!finished.has(action.id)){
          finished.add(action.id);
          if(action.status==='completed'){
            await rediscover();
            if(action.action==='signin'){
              const result=await api('agents/check',{agent:action.agent});outcomes.set(action.id,result.fix);
            }else outcomes.set(action.id,'Programs refreshed. Sign in when ready.');
          }else outcomes.set(action.id,'You can retry from Install or sign in. Cancelling does not undo installed files or an account login.');
        }
        if(outcomes.has(action.id))row.append(outcomes.get(action.id));
        box.append(row);
      }
    }catch(error){box.textContent=error.message;}
    finally{refreshing=false;if(document.getElementById('settings').open)timer=setTimeout(refresh,1200);}
  }
  return {
    refresh,
    guide(el){
      const details=el.querySelector('.agent-guide'),agent=el.dataset.agent;
      for(const [action,label] of [['install','Install in terminal…'],['signin','Sign in in terminal…']]){
        if(action==='signin'&&!details.querySelector('[aria-label="Sign in with the selected program command"]'))continue;
        const button=document.createElement('button');button.type='button';button.className='button desktop-launch';button.dataset.action=action;button.textContent=label;details.append(button);
        button.onclick=async()=>{
          const out=el.querySelector('.agent-status');button.disabled=true;
          try{
            const plan=await api('agents/action',{agent,action,preview:true});
            if(!await review(action==='install'?'Install '+agent+'?':'Sign in to '+agent+'?',action==='install'?'Downloads and runs the official provider installer in a separate terminal. Internet access is required. Cancel stops setup but cannot undo changes already made.':'Opens the selected provider program in a separate terminal. It may open your browser. Relay does not read or store your sign-in output.',plan.command))return;
            const job=await api('agents/action',{agent,action,confirmation:plan.confirmation});watched.add(job.id);out.textContent='Setup terminal opened. Finish there, or use Cancel setup below.';await refresh();
          }catch(error){out.textContent=error.message;}finally{button.disabled=false;}
        };
      }
    },
  };
}
