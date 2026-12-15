const count = n => Number.isFinite(n) && n >= 0 ? n : 0;
export function meter(agent, event) {
  if (agent === 'codex' && event.type === 'turn.completed' && event.usage) {
    const u = event.usage;
    const read = count(u.cached_input_tokens);
    const write = count(u.cache_write_input_tokens);
    // Assume cache writes are included in input_tokens, like cached reads, to
    // keep billing categories disjoint. Recorded CLI samples have zero writes;
    // verify this assumption against a real nonzero-write event. Older CLIs
    // omit the write field.
    return {input: Math.max(0, count(u.input_tokens) - read - write), read, write, output: count(u.output_tokens), cost: null, model: event.model || null};
  }
  if (agent === 'claude' && event.type === 'result') {
    const models = Object.entries(event.modelUsage || {});
    const usage = event.usage;
    if (!models.length && !usage && !Number.isFinite(event.total_cost_usd)) return null;
    const sum = key => models.reduce((total, [,v]) => total + count(v[key]), 0);
    const hasTokens = Boolean(models.length || usage);
    return {input: hasTokens ? (models.length ? sum('inputTokens') : count(usage.input_tokens)) : null,
      read: hasTokens ? (models.length ? sum('cacheReadInputTokens') : count(usage.cache_read_input_tokens)) : null,
      write: hasTokens ? (models.length ? sum('cacheCreationInputTokens') : count(usage.cache_creation_input_tokens)) : null,
      output: hasTokens ? (models.length ? sum('outputTokens') : count(usage.output_tokens)) : null,
      cost: Number.isFinite(event.total_cost_usd) ? event.total_cost_usd : null, model: models.map(([name]) => name).join(', ') || null};
  }
  return null;
}
export function estimate(usage, rates) {
  if (!usage || !rates || usage.input == null) return null;
  return ['input','read','write','output'].reduce((sum,key) => sum + usage[key] * rates[key] / 1e6, 0);
}

// Claude may emit multiple assistant blocks with the same message ID. Count that step once.
// Resumed result totals include earlier calls; without a trusted baseline use observed steps
// as a partial subtotal, never attribute the cumulative result to this invocation.
export function invocationMeter(agent,{resumed=false}={}) {
  const steps=new Map();
  return event=>{
    if(agent!=='claude')return meter(agent,event);
    if(event.type==='assistant' && event.message?.id && event.message?.usage){
      const u=event.message.usage;
      steps.set(event.message.id,{input:count(u.input_tokens),read:count(u.cache_read_input_tokens),
        write:count(u.cache_creation_input_tokens),output:count(u.output_tokens),cost:null,model:event.message.model||null,partial:true});
      return sumUsage([...steps.values()]);
    }
    if(event.type==='result')return resumed?(steps.size?sumUsage([...steps.values()]):null):meter(agent,event);
    return null;
  };
}

// Nullable counters stay unknown; known subtotals are explicitly labelled partial.
export function sumUsage(values) {
  const known = values.filter(Boolean);
  if (!known.length) return null;
  const result = {model:[...new Set(known.map(u=>u.model).filter(Boolean))].join(', ') || null,
    assumed:known.every(u=>u.assumed), partial:known.length!==values.length || known.some(u=>u.partial)};
  for (const key of ['input','read','write','output','cost']) {
    const numbers = known.map(u=>u[key]).filter(Number.isFinite);
    result[key] = numbers.length ? numbers.reduce((a,b)=>a+b,0) : null;
  }
  return result;
}

export function promptMeasurements(prompt) {
  let historyChars=0, messages=0, userHistoryChars=0, agentHistoryChars=0;
  for(const line of prompt.split('\n')) {
    try { const m=JSON.parse(line); if(m && typeof m.author==='string' && typeof m.text==='string'){historyChars+=line.length+1;messages++;if(m.author==='user')userHistoryChars+=line.length+1;else agentHistoryChars+=line.length+1;} } catch {}
  }
  return {promptChars:prompt.length,historyChars,userHistoryChars,agentHistoryChars,otherPromptChars:Math.max(0,prompt.length-historyChars),messages};
}

// One wrapper per Relay message; each invocation gets its own durable row. Provider snapshots
// replace only their own invocation, while retries and multipart reviews add to the message.
export function measuredCalls(store, message, rates, metadata={}) {
  const usages=[];
  return async (adapter, options, extra={}) => {
    const index=usages.push(null)-1, started=Date.now();
    let updates=0, visibleChars=0, outcome='error', filesCount=0,checksCount=0;
    const {normalizeUsage,contextCounters, ...details}=extra;
    const retrievalBefore=contextCounters?.();
    const invocation=store.startInvocation?.(message,{policy:'usage-v1',...metadata,...details,...promptMeasurements(options.prompt),
      reason:details.reason || (index?'response-repair':metadata.reason||'stage'),attempt:index+1,
      resumed:!!(options.thread?.id||options.continuation),configuredModel:options.model||null});
    const record=()=>{const total=sumUsage(usages);if(total)store.recordUsage(message,total,rates);};
    const save=()=>store.updateInvocation?.(invocation,{usage:usages[index],updates,visibleChars});
    try {
      const result=await adapter({...options,
        onUsage:raw=>{options.onUsage?.(raw);usages[index]=normalizeUsage?normalizeUsage(raw):raw;record();save();},
        onUpdate:(value,phase)=>{updates++;visibleChars=String(value||'').length;options.onUpdate?.(value,phase);},
        onEvidence:evidence=>{filesCount=evidence?.files?.length||0;checksCount=evidence?.checks?.length||0;options.onEvidence?.(evidence);}
      });
      visibleChars=String(result||'').length;outcome='done';return result;
    } catch(error) {outcome=options.signal?.aborted?'interrupted':'error';if(usages[index])usages[index]={...usages[index],partial:true};throw error;}
    finally {
      record();
      const retrievalAfter=contextCounters?.();
      store.updateInvocation?.(invocation,{usage:usages[index],updates,visibleChars,filesCount,checksCount,outcome,finished:Date.now(),durationMs:Date.now()-started,
        ...(retrievalAfter?{historyRetrievals:retrievalAfter.calls-retrievalBefore.calls,historyRetrievedChars:retrievalAfter.chars-retrievalBefore.chars}:{})});
    }
  };
}

export function diagnosticsStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS usage_invocations (
    id INTEGER PRIMARY KEY, message INTEGER NOT NULL, project TEXT NOT NULL, session TEXT NOT NULL,
    task INTEGER, agent TEXT NOT NULL, created INTEGER NOT NULL, finished INTEGER, outcome TEXT NOT NULL,
    data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS invocation_project_date ON usage_invocations(project,created);`);
  db.prepare("UPDATE usage_invocations SET outcome='interrupted',finished=? WHERE outcome='running'").run(Date.now());
  const prune=()=>{
    db.prepare("DELETE FROM usage_invocations WHERE outcome<>'running' AND (created<? OR id IN (SELECT id FROM usage_invocations ORDER BY id DESC LIMIT -1 OFFSET 10000))").run(Date.now()-30*86400000);
  };
  prune();
  return {
    recordCompaction(message){const row=db.prepare('SELECT id,data FROM usage_invocations WHERE message=? ORDER BY id DESC LIMIT 1').get(message);if(row)db.prepare('UPDATE usage_invocations SET data=? WHERE id=?').run(JSON.stringify({...JSON.parse(row.data),compacted:true}),row.id);},
    startInvocation(message,data){
      prune();
      const m=db.prepare('SELECT m.session,m.task,m.author,s.project_id FROM messages m JOIN sessions s ON s.id=m.session WHERE m.id=?').get(message);
      if(!m)return null;
      return Number(db.prepare("INSERT INTO usage_invocations(message,project,session,task,agent,created,outcome,data) VALUES(?,?,?,?,?,?,'running',?)")
        .run(message,m.project_id,m.session,m.task,m.author,Date.now(),JSON.stringify(data)).lastInsertRowid);
    },
    updateInvocation(id,patch){
      if(id==null)return;
      const old=db.prepare('SELECT * FROM usage_invocations WHERE id=?').get(id);if(!old)return;
      db.prepare('UPDATE usage_invocations SET data=?,outcome=?,finished=? WHERE id=?').run(JSON.stringify({...JSON.parse(old.data),...patch}),patch.outcome||old.outcome,patch.finished??old.finished,id);
    },
    usageDiagnostics(project,days=30){
      prune();
      const calls=db.prepare('SELECT * FROM usage_invocations WHERE project=? AND created>=? ORDER BY id DESC').all(project,Date.now()-Math.min(days,30)*86400000)
        .map(({data,...row})=>({...row,...JSON.parse(data)}));
      const summary={calls:calls.length,unknown:0,partial:0,retries:0,interruptions:0,promptChars:0,visibleChars:0,updates:0};
      for(const c of calls){summary.unknown+=!c.usage||c.usage.input==null?1:0;summary.partial+=c.usage?.partial?1:0;
        summary.retries+=c.reason==='response-repair'||c.reason==='resume-fallback'?1:0;summary.interruptions+=c.outcome==='interrupted'?1:0;
        for(const k of ['promptChars','visibleChars','updates'])summary[k]+=c[k]||0;}
      return {retentionDays:30,maxCalls:10000,summary,calls};
    }
  };
}
