// Shared-folder task presentation, kept separate from legacy Git-copy controls.
export const isSharedWork=work=>work?.shared===true||work?.base?.shared===true||work?.mode==='shared';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names={claude:'Claude Code',codex:'Codex'};
export function sharedRecovery(work){
  const check=work.check||{};
  const outside=[...new Set([...(work.outside||[]),...['claude','codex'].flatMap(a=>work[a]?.outside||[])])];
  if(outside.length)return {kind:'ownership',title:'Assignment blocked',detail:'Assignment check stopped for: '+outside.join(', ')+'. Nothing was reverted. Inspect these files before Retry. Retry keeps their current contents; they stop the task again only if they change.',action:'Retry'};
  const blocked=['claude','codex'].filter(a=>work[a]?.status?.action==='split');
  const authors=['claude','codex'].filter(a=>Array.isArray(work[a]?.files)?work[a].files.length:work[a]?.files>0);
  const missing=authors.filter(a=>work[a].status?['waiting','stale','blocked'].includes(work[a].status.state):!work[a].review||!work[a].review.current||work[a].review.outcome==='unverified');
  const changes=authors.filter(a=>work[a].status?work[a].status.state==='changes':work[a].review?.current&&work[a].review.outcome==='changes');
  if(blocked.length||missing.length||changes.length){
    const blockers=[...new Set([...blocked,...missing,...changes])].map(a=>{
      const lane=work[a],repair=changes.includes(a);
      return {title:(repair?'Outstanding repairs':'Missing review evidence')+' · '+names[a],
        detail:names[lane.status?.by||lane.review?.by||(a==='claude'?'codex':'claude')]+' reviewing '+names[a]+': '+
          (lane.status?.text||(repair?'Changes requested. Read and resolve the saved review findings.':'Review evidence is incomplete or out of date.'))};
    });
    const needsReview=blocked.length||missing.length;
    const guidance='Check waits for independent review and completion of requested repairs. '+
      (needsReview?'Supply missing evidence, or review the updated work, before retrying. An unchanged retry may block again. ':'Read and resolve the review findings before retrying fixes. ')+
      'Changes remain in your folder. Recovery may include paid agent turns.'+(needsReview&&changes.length?' Recovery may also run fixes.':'');
    return {kind:needsReview?'review':'changes',title:needsReview?'Review blocked':'Changes requested',blockers,guidance,
      detail:blockers.map(b=>b.title+': '+b.detail).join(' ')+ ' '+guidance,
      action:blocked.length?null:needsReview?'Resume review':'Retry fixes'};
  }
  if(Number(check.attempts)>=3&&!['passed','pass','done','skipped','none','unavailable'].includes(check.state))return {kind:'check',title:'Checks still failing',detail:'Three repair attempts have been used. Read the Check output and fix the files before running checks again. Retry runs checks without another automatic repair and does not reset the repair count.',action:'Run checks again'};
  if(['failed','error','blocked','stopped','interrupted','running','fixing','repairing'].includes(check.state))return {kind:'check',title:'Checks need attention',detail:'Changes are already in your folder. Read the Check output; only one agent repairs the work at a time.',action:'Resume checks'};
  return null;
}
export function sharedFolderHTML(work,{name=a=>names[a]||a,review=()=>''}={}){
  const check=work.check||{},attempts=Number.isSafeInteger(check.attempts)?check.attempts:0;
  const unrecorded=(work.unrecorded||[]).map(item=>typeof item==='string'?item:item.file).filter(Boolean);
  const labels={passed:'Passed',pass:'Passed',done:'Passed',failed:'Failed',error:'Failed',blocked:'Blocked',running:'Running',fixing:'One agent is repairing',repairing:'One agent is repairing',skipped:'No checks configured',none:'No checks configured',unavailable:'No checks configured'};
  const state=check.state?labels[check.state]||check.state:'Waiting for coding and reviews to finish';
  const lanes=['claude','codex'].map(a=>{
    const lane=work[a];if(!lane)return '';
    const count=Array.isArray(lane.files)?lane.files.length:lane.files||0;
    return '<li><b>'+escape(name(a))+'</b> · '+count+' file'+(count===1?'':'s')+' changed'+
      (lane.outside?.length?'<p class="failnote">Outside its assignment: '+escape(lane.outside.join(', '))+'</p>':'')+review(lane.review,lane.status)+'</li>';
  }).join('');
  const coverage=work.coverage||{},skipped=Array.isArray(coverage.skipped)?coverage.skipped:coverage.examples||[];
  return '<details class="paircopies sharedfolder" open><summary>Working in your folder</summary>'+
    '<p class="muted small">Both agents share your project folder and have separate file assignments. Changes are already in your folder, uncommitted. Undo covers captured assigned files and checks for later edits.</p>'+
    '<ul class="pairlist">'+lanes+'</ul>'+
    (work.outside?.length?'<p class="failnote">Assignment check stopped for: '+escape(work.outside.join(', '))+'. Nothing was reverted.</p>':'')+
    (unrecorded.length?'<p class="muted small">Changed without an edit record: '+escape(unrecorded.join(', '))+'. Concurrent writes cannot always be attributed to an agent.</p>':'')+
    (skipped.length?'<p class="failnote">Undo cannot restore these files: '+escape(skipped.join(', '))+'.</p>':'')+
    '<section aria-label="Final checks"><strong>Check · '+escape(state)+'</strong><p>'+attempts+' of 3 repair attempts used. Checks run after both agents finish; repairs run one agent at a time.</p>'+
    (check.command||check.runs?.at(-1)?.command?'<p class="mono">'+escape(Array.isArray(check.command)?check.command.join(' '):check.command||check.runs.at(-1).command)+'</p>':'')+
    (check.output?'<details><summary>Check output</summary><pre>'+escape(check.output)+'</pre></details>':'')+'</section></details>';
}
