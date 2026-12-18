import {esc} from './markdown.js';

const reasons={config:'project, access or agent settings changed',size:'saved context reached its size limit',reset:'you reset the saved context',compacted:'Codex compacted its earlier session','resume-failed':'the earlier session could not be continued'};
export function agentContextHTML(context){
  if(!context?.thread)return '';
  const {thread,session,title,busy,resetting,enabled,agent='codex'}=context;
  const name=agent==='claude'?'Claude Code':'Codex';
  const count=Number.isFinite(thread.turns)?thread.turns:0;
  const status=thread.active?'Saved context · '+count+' turn'+(count===1?'':'s'):'Next turn starts fresh';
  const reason=thread.lastReset?'Last fresh start: '+(reasons[thread.lastReset]||String(thread.lastReset))+'.':'';
  return '<section class="agent-context" aria-label="'+name+' context"><strong>'+name+' context</strong>'+
    '<p class="small">'+esc(status)+(enabled?'':' · Resume is off')+'</p>'+
    '<p class="muted small">Conversation: '+esc(title||'Current conversation')+'</p>'+
    (reason?'<p class="muted small">'+esc(reason)+'</p>':'')+
    '<p class="muted small">'+(thread.active?'Reset makes '+name+' start fresh next turn. ':'')+'Your conversation and project files stay.</p>'+
    (thread.active?'<button type="button" class="button" data-reset-context="'+esc(session)+'" data-context-agent="'+esc(agent)+'"'+(busy||resetting?' disabled':'')+'>'+(resetting?'Resetting…':'Reset agent context')+'</button>':'')+
    (thread.active&&busy?'<span class="muted small">Available when this conversation’s work stops.</span>':'')+'</section>';
}
