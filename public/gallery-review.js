import {esc} from './markdown.js';
import {referenceRoles} from './workspace-tools.js';
const versionLabel=r=>r.version==null?'Version unavailable':'Version '+r.version+' · SHA-256 '+String(r.hash||'unavailable').slice(0,12);
const options=(rows,value,label,empty='Choose…')=>'<option value="">'+empty+'</option>'+rows.map(r=>'<option value="'+esc(value(r))+'">'+esc(label(r))+'</option>').join('');
export function createGalleryReview({box,api,project,session,onToast,onOpen}) {
  let context='',origin='',generation=0,data=null;
  const reset=()=>{context='';origin='';generation++;data=null;box.innerHTML='';};
  const valid=(p,g)=>g===generation&&p===project()&&origin===session();
  async function load(force=true){
    const p=project(),s=session();if(!force&&context===p&&origin===s)return;
    const g=++generation;context=p;origin=s;data=null;
    if(!s){box.innerHTML='<p class="muted">Open a session to curate its outputs.</p>';return;}
    box.innerHTML='<p role="status">Loading briefs and review inbox…</p>';
    try{
      const [gallery,refs]=await Promise.all([api('gallery?id='+encodeURIComponent(s)),api('references')]);if(!valid(p,g)||s!==session())return;data=gallery;
      const briefs=gallery.briefs||[],references=refs.references||[],preferred=gallery.preferred||[],roles=gallery.roles??referenceRoles;
      const versions=references.flatMap(r=>(r.versions||[]).map(v=>({...v,title:r.title||r.path})));
      box.innerHTML='<section class="workspace-section"><h3>Briefs</h3><p class="muted small">Project artwork goals, reference roles and preferred copies. Decisions apply to an exact output version.</p>'+briefs.map(b=>'<details class="gallery-brief" data-brief="'+b.id+'"><summary>'+esc(b.title)+' · '+esc(b.state)+'</summary><form data-kind="edit" data-id="'+b.id+'" class="workspace-form"><label>Title<input name="title" maxlength="120" required value="'+esc(b.title)+'"></label><label>Brief<textarea name="text" maxlength="8000" rows="4">'+esc(b.text)+'</textarea></label><label>State<select name="state">'+['open','done','archived'].map(s=>'<option'+(s===b.state?' selected':'')+'>'+s+'</option>').join('')+'</select></label><label>Preferred artwork<select name="preferred">'+options(preferred,r=>r.id,r=>r.path,'No preferred copy')+'</select></label><button class="button">Save brief</button><p role="status" data-status></p></form><ul>'+b.references.map(r=>'<li>'+esc(references.find(x=>x.ref===r.ref)?.title||references.find(x=>x.ref===r.ref)?.path||r.ref)+' · '+esc(versionLabel(r))+' · '+esc(r.role)+(r.note?' — '+esc(r.note):'')+'</li>').join('')+'</ul><form data-kind="reference" data-id="'+b.id+'" class="workspace-form"><label>Pinned reference version<select name="reference" required>'+options(versions,r=>r.id,r=>r.title+' · '+versionLabel(r))+'</select></label><label>Role<select name="role">'+roles.map(r=>'<option>'+esc(r)+'</option>').join('')+'</select></label><label>Note<input name="note" maxlength="400"></label><button class="button">Set reference role</button><p role="status" data-status></p></form></details>').join('')+
        '<details><summary>New brief</summary><form data-kind="add" class="workspace-form"><label>Title<input name="title" required maxlength="120"></label><label>Brief<textarea name="text" maxlength="8000" rows="4"></textarea></label><button class="button">Create brief</button><p role="status" data-status></p></form></details><h3>Review inbox</h3><p class="muted small">'+(gallery.inbox||[]).length+' output versions awaiting a decision. Open the file before deciding.</p><div data-inbox>'+
        (gallery.inbox||[]).map((r,i)=>'<details class="review-item"><summary>'+esc(r.path)+'</summary><button class="button" data-open-output="'+i+'">Open output</button><small class="mono">SHA-256 '+esc(r.hash)+'</small><form data-kind="review" data-output="'+i+'" class="workspace-form"><label>Decision<select name="decision"><option value="approved">Approve this version</option><option value="changes">Request changes</option><option value="rejected">Reject this version</option></select></label><label>Brief<select name="brief">'+options(briefs,r=>r.id,r=>r.title,'No brief')+'</select></label><label>Review note<textarea name="note" maxlength="1000" rows="2"></textarea></label><label class="check"><input type="checkbox" required>I inspected this output version</label><button class="button">Save decision</button><p role="status" data-status></p></form></details>').join('')+'</div><details><summary>Recorded decisions</summary>'+(gallery.reviews||[]).map(r=>'<p>'+esc(r.path)+' · '+esc(r.decision)+'<small class="mono">'+esc(r.hash)+'</small><br>'+esc(r.note)+'</p>').join('')+'</details></section>';
      for(const b of briefs){const field=box.querySelector('[data-kind="edit"][data-id="'+b.id+'"] [name=preferred]');if(b.preferred!=null){if(!preferred.some(p=>p.id===b.preferred)){field.add(new Option('Saved preferred copy #'+b.preferred,b.preferred));}field.value=String(b.preferred);}}
    }catch(e){if(valid(p,g))box.innerHTML='<p class="err" role="alert">'+esc(e.message)+'</p>';}
  }
  box.addEventListener('click',e=>{const b=e.target.closest('[data-open-output]');if(b&&data&&valid(context,generation))onOpen(data.inbox[Number(b.dataset.openOutput)].path);});
  box.addEventListener('submit',async e=>{
    const form=e.target.closest('form');if(!form)return;e.preventDefault();if(form.dataset.busy)return;
    if(context!==project()||origin!==session()){form.querySelector('[data-status]').textContent='The session changed. Reload Gallery before deciding.';return;}
    const g=generation,p=project(),values=Object.fromEntries(new FormData(form)),kind=form.dataset.kind;form.dataset.busy='1';form.querySelector('button').disabled=true;
    try{
      if(kind==='review'){
        const item=data.inbox[Number(form.dataset.output)],latest=await api('gallery?id='+encodeURIComponent(origin));
        if(!valid(p,g))return;
        const current=latest.groups?.flatMap(group=>group.items).find(row=>row.path===item.path);
        if(!current||current.hash!==item.hash)throw Error('This output changed since the inbox loaded. Reload Gallery and inspect the new version before deciding.');
        await api('gallery/review',{path:item.path,hash:item.hash,task:item.task,decision:values.decision,note:values.note,brief:values.brief?Number(values.brief):null});
      }
      else await api('gallery/briefs',{...values,action:kind==='edit'?'update':kind,id:form.dataset.id?Number(form.dataset.id):undefined,...(kind==='reference'?{reference:Number(values.reference)}:{}),...(kind==='edit'?{preferred:values.preferred?Number(values.preferred):null}:{})});
      if(valid(p,g)){onToast('Saved for this project.');await load();}
    }catch(e){if(valid(p,g))form.querySelector('[data-status]').textContent=e.message;}
    finally{delete form.dataset.busy;form.querySelector('button').disabled=false;}
  });
  return {load,reset};
}
