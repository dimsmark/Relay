// Explicit resolutions stay outside the periodically redrawn Details sheet.
import {esc} from './markdown.js';
import {diffLines,diffHTML} from './diff.js';
const names={base:'Original',claude:'Claude Code',codex:'Codex',merged:'Merged so far',custom:'Custom text'};
export function createMergeResolver({api,project,onSaved}) {
  const dialog=document.createElement('dialog');dialog.className='merge-dialog';dialog.setAttribute('aria-label','Resolve merge conflicts');document.body.append(dialog);
  let detail=null,root=null,context=null,busy=false,generation=0;
  const valid=g=>g===generation&&context===project()&&dialog.open;
  const status=text=>{dialog.querySelector('[data-status]').textContent=text;};
  function render() {
    dialog.innerHTML='<div class="sectionhead"><h2>Resolve merge conflicts</h2><button type="button" class="iconbtn" data-close aria-label="Close merge resolution">✕</button></div><p>'+esc(detail.note||'Review each conflicting file.')+'</p><p>Preview and save your explicit choices. Then use Retry merge for the required checks and guarded application to your project.</p>'+detail.files.map((f,i)=>{
      const binary=Object.values(f.sides).some(s=>s.binary),truncated=Object.values(f.sides).some(s=>s.truncated),customAllowed=!binary&&!truncated&&!Object.values(f.modes||{}).some(mode=>['120000','160000'].includes(String(mode)));
      return '<section class="merge-file" data-merge-file="'+i+'"><h3>'+esc(f.file||f.path)+'</h3><div class="merge-sources">'+Object.entries(f.sides).map(([s,v])=>'<details><summary>'+esc(names[s]||s)+(v.exists?'':' · deleted')+'</summary>'+(v.binary?'<p>Binary file · '+v.size+' bytes</p>':'<pre>'+esc(v.text??'(File absent)')+'</pre>')+(v.truncated?'<p class="err">Preview truncated. Open the saved copy to inspect the full file.</p>':'')+'</details>').join('')+'</div><label>Resolution<select data-choice><option value="">Choose a version…</option>'+Object.keys(f.sides).filter(s=>s!=='merged').map(s=>'<option value="'+s+'">Use '+esc(names[s])+(f.sides[s].exists?'':' (delete file)')+'</option>').join('')+(customAllowed?'<option value="custom">Custom text</option>':'')+'</select></label><label data-editor hidden>Resolved file<textarea data-resolution spellcheck="false" maxlength="120000" rows="8">'+esc(customAllowed?f.marked||'':'')+'</textarea></label><button type="button" class="button" data-preview>Preview resolution</button><div data-diff></div><label class="check"><input type="checkbox" data-reviewed disabled>I reviewed this preview</label></section>';
    }).join('')+'<p role="status" aria-live="polite" data-status></p><p class="muted small">Run merge checks rechecks review coverage and may run paid agent turns when reviews or fixes are required.</p><div class="workspace-actions"><button type="button" class="button" data-reload>Reload current versions</button><button type="button" class="button" data-save disabled>Save resolutions</button><button type="button" class="button primary" data-save-continue disabled>Save and run merge checks</button></div>';
  }
  function ready(){for(const b of dialog.querySelectorAll('[data-save],[data-save-continue]'))b.disabled=busy||!detail?.revision||!detail.files.length||detail.files.some((f,i)=>!dialog.querySelector('[data-merge-file="'+i+'"] [data-reviewed]')?.checked);}
  async function load() {
    const g=++generation;detail=null;
    dialog.innerHTML='<h2>Resolve merge conflicts</h2><p role="status" data-status>Loading current versions…</p><button class="button" data-close>Close</button>';
    try {const data=await api('pair/conflicts?root='+root);if(!valid(g))return;detail=data;render();if(!detail.files.length)status('No editable conflicts were returned.');}
    catch(e){if(valid(g))status(e.message);}
  }
  dialog.addEventListener('input',e=>{const section=e.target.closest('[data-merge-file]');if(!section)return;if(e.target.matches('[data-resolution],[data-choice]')){section.querySelector('[data-reviewed]').checked=false;section.querySelector('[data-reviewed]').disabled=true;section.querySelector('[data-diff]').textContent='Preview again after editing.';section.querySelector('[data-editor]').hidden=section.querySelector('[data-choice]').value!=='custom';}ready();});
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  dialog.addEventListener('click',async e=>{
    if(e.target.closest('[data-close]')){if(!busy){generation++;dialog.close();}return;}
    if(e.target.closest('[data-reload]')){if(!busy)load();return;}
    const section=e.target.closest('[data-merge-file]');
    if(e.target.closest('[data-preview]')&&section){
      const f=detail.files[Number(section.dataset.mergeFile)],choice=section.querySelector('[data-choice]').value;
      if(!choice){status('Choose a resolution for this file first.');return;}
      const side=f.sides[choice],value=choice==='custom'?section.querySelector('textarea').value:side?.text||'';
      const ops=diffLines(f.sides[detail.ours||'merged']?.text||'',value);
      const unavailable=side?.truncated;
      section.querySelector('[data-diff]').innerHTML='<p>'+esc(choice==='custom'?'Your edited text':names[choice]+' version'+(!side.exists?' · delete this file':''))+'</p>'+(side?.binary?'<p>Binary version selected. Content hash: <code>'+esc(side.blob)+'</code></p>':unavailable?'<p class="err">This version is too large to inspect in full here. Resolve outside this screen.</p>':ops?diffHTML(ops):'<p>Too large for a line preview. Resolve a smaller file outside this screen.</p>');
      section.querySelector('[data-reviewed]').disabled=!!unavailable||(!side?.binary&&!ops);return;
    }
    const saveButton=e.target.closest('[data-save],[data-save-continue]');
    if(!saveButton||busy||!detail?.revision||context!==project()||saveButton.disabled)return;
    const runChecks=saveButton.hasAttribute('data-save-continue');
    const g=generation,files=Object.fromEntries(detail.files.map((f,i)=>{const s=dialog.querySelector('[data-merge-file="'+i+'"]');return [f.path,{choice:s.querySelector('[data-choice]').value,text:s.querySelector('textarea').value}];}));
    busy=true;for(const c of dialog.querySelectorAll('button,input,textarea,select'))c.disabled=true;status('Saving explicit resolutions…');
    try{await api('pair/resolve',{action:'save',root,revision:detail.revision,files,continue:runChecks});if(valid(g)){status(runChecks?'Saved. Merge checks were queued. Follow their progress in Details.':'Saved. Close this dialog and choose Retry merge to run checks and apply.');detail.revision=null;await onSaved();}}
    catch(e){if(valid(g)){if(e.status===409)detail.revision=null;status(e.status===409?'These versions changed. Your draft is still here. Copy it if needed, then reload current versions. '+e.message:e.message);}}
    finally{busy=false;if(valid(g)){for(const c of dialog.querySelectorAll('button,input,textarea,select'))c.disabled=false;ready();}}
  });
  return {open(task){if(busy)return;root=task;context=project();if(!dialog.open)dialog.showModal();load();},reset(){generation++;dialog.close();}};
}
