// Project-scoped curation. Requests never connect a service or enable transmission.
import {esc} from './markdown.js';

export const referenceRoles = ['style','subject','composition','color','character','avoid','other'];
const option = values => values.map(v=>`<option value="${v}">${v}</option>`).join('');
const field = (name,label,extra='') => `<label>${label}<input name="${name}" ${extra}></label>`;
export function createWorkspaceTools({box,api,project,session,onError,onToast,onReference}) {
  let context='',origin='',generation=0;
  const current=(p,g)=>p===project()&&g===generation;
  async function load(force=true) {
    const p=project(),s=session();if(!force&&context===p&&origin===s)return;
    const g=++generation;context=p;origin=s;
    box.innerHTML='<p role="status">Loading project connections and references…</p>';
    const results=await Promise.allSettled([api('connections'),api('references')]);
    if(!current(p,g))return;
    const [connections,references]=results;
    box.innerHTML='<section class="workspace-section"><h3>Connections & access</h3><p class="muted small">Configured access and verified availability are separate. Saving a record does not connect a service or send data.</p>'+ (connections.status==='fulfilled'?connectionHTML(connections.value):failure(connections.reason))+'</section>'+
      '<section class="workspace-section"><h3>Pinned references</h3><p class="muted small">Keep an immutable copy of a local file. Later source edits do not change a pinned version.</p>'+(references.status==='fulfilled'?referenceHTML(references.value,p):failure(references.reason))+'</section>';
  }
  const failure=e=>'<p class="err" role="alert">'+esc(e.message)+'</p><button class="button" data-workspace-reload>Reload</button>';
  function connectionHTML(data) {
    const rows=[...(data.builtIn||[]),...(data.saved||[])];
    return '<p>Last task access: '+esc(data.access?.last||'No task recorded')+'</p><details><summary>What access modes allow</summary>'+Object.entries(data.access?.modes||{}).map(([k,v])=>'<p>'+esc(v)+'</p>').join('')+'</details><ul class="workspace-list">'+rows.map(c=>`<li><b>${esc(c.name)}</b><p>Configured: ${c.configured?'Yes':'No'} · Availability: ${esc(c.status||'not-checked')}</p><p>${esc(c.access)}</p><p>${esc(c.detail||c.checkDetail||c.note||'')}</p><small>${esc(c.target||'')}${c.verified?' · Checked '+esc(new Date(c.verified).toLocaleString()):''}</small>${c.id==='phonebox'||(Number.isSafeInteger(c.id)&&c.kind==='folder')?'<button class="button" data-connection-check="'+esc(c.id)+'">Check availability</button>':''}</li>`).join('')+'</ul>'+
      '<details><summary>Record a connection</summary><form data-workspace-form="connection" class="workspace-form">'+field('name','Name','required maxlength="80"')+'<label>Kind<select name="kind">'+option(['folder','url','service'])+'</select></label>'+field('target','Folder, address or service','required maxlength="1000"')+field('note','Scope note','maxlength="400"')+'<label>Configured access<select name="access">'+option(['none','read','write'])+'</select></label><button class="button" type="submit">Save connection record</button><p role="status" data-status></p></form></details>';
  }
  function referenceHTML(data,p) {
    const rows=data.references||[];
    return '<ul class="workspace-list">'+rows.map(r=>`<li><b>${esc(r.title||r.path)}</b><p>${esc(r.path)} · Source ${esc(r.source)}</p><p>${esc(r.note)}</p>${(r.versions||[]).map(v=>'<p><a target="_blank" rel="noopener" href="/api/reference-file?'+esc(new URLSearchParams({project:p,id:v.id}))+'">Version '+v.version+' · '+esc(v.name)+'</a><small class="mono">SHA-256 '+esc(v.hash)+'</small><button type="button" class="linkbtn" data-pin-use="'+v.id+'" data-pin-name="'+esc(v.name)+'">Attach version '+v.version+'</button></p>').join('')}</li>`).join('')+'</ul>'+(!rows.length?'<p class="muted">No pinned references yet.</p>':'')+
      '<form data-workspace-form="reference" class="workspace-form">'+field('path','Project file','required maxlength="500" placeholder="art/reference.png"')+field('title','Title','maxlength="120"')+field('note','Reference note','maxlength="1000"')+'<button class="button" type="submit">Pin this version</button><p role="status" data-status></p></form>';
  }
  box.addEventListener('click',async e=>{if(e.target.closest('[data-workspace-reload]'))load();const b=e.target.closest('[data-connection-check]');if(!b||b.disabled)return;const p=project(),g=generation;b.disabled=true;try{await api('connections',{action:'check',id:b.dataset.connectionCheck==='phonebox'?'phonebox':Number(b.dataset.connectionCheck)});if(current(p,g))await load();}catch(e){if(current(p,g))onError(e.message);}finally{b.disabled=false;}});
  box.addEventListener('click',async e=>{const b=e.target.closest('[data-pin-use]');if(!b||b.disabled)return;const p=project(),s=session(),g=generation;b.disabled=true;try{const res=await fetch('/api/reference-file?'+new URLSearchParams({project:p,id:b.dataset.pinUse}));if(!res.ok)throw Error('Pinned version is unavailable.');const bytes=await res.blob();if(current(p,g)&&s===session()){onReference(new File([bytes],b.dataset.pinName,{type:bytes.type}));onToast('Pinned version attached to your next message.');}}catch(e){if(current(p,g))onError(e.message);}finally{b.disabled=false;}});
  box.addEventListener('submit',async e=>{
    const form=e.target.closest('[data-workspace-form]');if(!form)return;e.preventDefault();
    if(form.dataset.busy||context!==project())return;
    const p=project(),g=generation,values=Object.fromEntries(new FormData(form));
    form.dataset.busy='1';const button=form.querySelector('button');button.disabled=true;
    try {
      await api(form.dataset.workspaceForm==='reference'?'references':'connections',{action:form.dataset.workspaceForm==='reference'?'pin':'add',...values});
      if(current(p,g)){onToast('Saved for this project.');await load();}
    } catch(e) {if(current(p,g))form.querySelector('[data-status]').textContent=e.message;}
    finally {delete form.dataset.busy;button.disabled=false;}
  });
  return {load,reset(){context='';origin='';generation++;box.innerHTML='';}};
}
