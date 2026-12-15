const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=value=>Number(value||0).toLocaleString();
const tokens=u=>u?['input','read','write','output'].reduce((n,k)=>n+(u[k]||0),0):null;
export function diagnosticsHTML(data) {
  if(!data)return '';
  const s=data.summary, tasks=new Map();
  for(const c of data.calls){
    const key=c.task??('message '+c.message),t=tasks.get(key)||{key,calls:0,tokens:0,unknown:0,round:0};
    t.calls++;t.tokens+=tokens(c.usage)||0;t.unknown+=!c.usage||c.usage.partial||c.usage.input==null?1:0;t.round=Math.max(t.round,c.repairRound||0);tasks.set(key,t);
  }
  const rows=[...tasks.values()].sort((a,b)=>b.tokens-a.tokens||b.calls-a.calls).slice(0,10);
  const trials=data.calls.filter(c=>c.contextTrial?.applied);
  return '<div class="panel tablepanel"><div class="sectionhead"><h2>Usage diagnostics</h2><button class="button" id="exportUsageDiagnostics">Export JSON</button></div>'+
    '<p>'+number(s.calls)+' calls · '+number(s.unknown)+' unknown · '+number(s.partial)+' partial · '+number(s.retries)+' response retries · '+number(s.interruptions)+' interrupted</p>'+
    '<p>'+number(s.promptChars)+' prompt characters · '+number(s.visibleChars)+' reply characters · '+number(s.updates)+' stream updates</p>'+
    (trials.length?'<p>Compact history trial: '+number(trials.length)+' calls · '+number(trials.reduce((n,c)=>n+Math.max(0,c.contextTrial.baselinePromptChars-c.promptChars),0))+' fewer supplied prompt characters · '+number(trials.reduce((n,c)=>n+(c.historyRetrievals||0),0))+' history lookups. This compares prompt sizes, not token savings or task quality; retrieval also consumes context. Per-call trial status and bypass reasons are in the JSON export.</p>':'')+
    '<p class="muted">Local measurements, retained for 30 days or 10,000 calls. No raw prompts or tool contents in these logs. Character counts are not tokens; stream updates are not progress-message counts. Provider output can include reasoning. Unknown and partial calls make totals incomplete.</p>'+
    (rows.length?'<h3>Highest recorded usage by task</h3><div class="tablewrap"><table><thead><tr><th>Task</th><th>Calls</th><th>Known tokens</th><th>Incomplete calls</th><th>Repair round</th></tr></thead><tbody>'+rows.map(t=>'<tr><td>'+esc(t.key)+'</td><td>'+t.calls+'</td><td>'+number(t.tokens)+'</td><td>'+t.unknown+'</td><td>'+t.round+'</td></tr>').join('')+'</tbody></table></div>':'<p>New calls will appear here after installing this version. Older calls cannot be reconstructed reliably.</p>')+
    '<details><summary>Recent calls</summary><div class="tablewrap"><table><thead><tr><th>Agent / stage</th><th>Reason</th><th>Context</th><th>Outcome</th><th>Tokens</th><th>Reply chars</th></tr></thead><tbody>'+data.calls.slice(0,30).map(c=>'<tr><td>'+esc(c.agent+' / '+c.stage)+'</td><td>'+esc(c.reason)+'</td><td>'+(c.resumed?'Resumed':'Fresh')+'</td><td>'+esc(c.outcome)+'</td><td>'+(c.usage?number(tokens(c.usage))+(c.usage.partial?' (partial)':''):'Unknown')+'</td><td>'+number(c.visibleChars)+'</td></tr>').join('')+'</tbody></table></div></details></div>';
}
