// Loaded before app initialization. Browser Relay keeps its original local storage behavior.
if(document.documentElement.dataset.profile==='desktop') {
  const local=localStorage, proto=Storage.prototype, set=proto.setItem, remove=proto.removeItem;
  const eligible=key=>/^relay\.[^\x00-\x1f]{1,1024}$/.test(key)&&key!=='relay.studio.sound.owner';
  let token='', pending={}, saving=false, timer;
  const status=message=>{
    let el=document.getElementById('desktopDraftStatus');
    if(!el){el=document.createElement('p');el.id='desktopDraftStatus';el.className='desktop-draft-status';el.setAttribute('role','status');document.body.append(el);}
    el.textContent=message;el.hidden=!message;
  };
  async function flush(){
    if(saving||!Object.keys(pending).length)return;
    saving=true;const batch=pending;pending={};
    try {
      // Keep each request below both Relay's body limit and fetch keepalive's quota.
      for(const [key,value] of Object.entries(batch)){
        const response=await fetch('/api/desktop/state',{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:JSON.stringify({changes:{[key]:value}}),signal:AbortSignal.timeout(5000)});
        if(!response.ok)throw Error('Save failed');
        delete batch[key];
      }
      status('');
    }catch{pending={...batch,...pending};status('Draft backup is waiting. Keep Relay open until this message clears.');}
    finally{saving=false;if(Object.keys(pending).length)timer=setTimeout(flush,1500);}
  }
  function changed(key,value){if(!eligible(key))return;pending[key]=value;clearTimeout(timer);timer=setTimeout(flush,100);}
  try {
    const response=await fetch('/api/desktop/state');if(!response.ok)throw Error('Load failed');
    const saved=await response.json();token=saved.token;
    for(let i=0;i<local.length;i++){const key=local.key(i);if(eligible(key)&&!Object.hasOwn(saved.entries,key))pending[key]=local.getItem(key);}
    for(const [key,value] of Object.entries(saved.entries))value===null?remove.call(local,key):set.call(local,key,value);
    // navpref.js runs before this module, so apply its recovered early-paint choice now.
    document.body.classList.toggle('navcollapsed',local.getItem('relay.nav')==='collapsed');
    proto.setItem=function(key,value){set.call(this,key,value);if(this===local)changed(String(key),String(value));};
    proto.removeItem=function(key){remove.call(this,key);if(this===local)changed(String(key),null);};
    addEventListener('storage',e=>{if(e.storageArea===local&&e.key)changed(e.key,e.newValue);});
    addEventListener('pagehide',()=>{
      // Best effort for last keystrokes; normal writes are acknowledged while editing.
      for(const [key,value] of Object.entries(pending)){
        const body=JSON.stringify({changes:{[key]:value}});
        if(new Blob([body]).size<60000)fetch('/api/desktop/state',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json','X-Relay-Token':token},body}).catch(()=>{});
      }
    });
    await flush();
    async function finish(){
      const deadline=Date.now()+10000;
      while(saving&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
      if(saving)throw Error('Draft backup is still saving.');
      await flush();if(Object.keys(pending).length)throw Error('Draft backup is waiting. Try again after the message clears.');
    }
    window.relayDraftBackup={flush:finish,pending:()=>saving||Object.keys(pending).length>0};
    window.relayDesktopClose=async()=>{
      try{await finish();const response=await fetch('/api/desktop/close',{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:'{}'});if(!response.ok)throw Error('Close failed');}
      catch{status('Relay stayed open because draft backup could not finish. Wait for backup, then close again.');}
    };
  }catch{
    status('Desktop draft recovery failed. Reload before editing to avoid replacing saved drafts.');
    // Fail closed: do not initialize a blank composer over a failed recovery.
    throw Error('Desktop draft recovery failed');
  }
}
