// Conservative first experiment: preserve user wording, retrieve older agent reports.
// No model-written summaries, new AI calls, native-session changes or permission expansion.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const self=fileURLToPath(import.meta.url);
export const trialPolicy='protected-history-v2';
export const trialEligible=({enabled,mode,access,thread,continuation,side})=>enabled===true&&['codex','claude','collaborate'].includes(mode)&&access==='full'&&!thread&&!continuation&&!side;
const record=m=>({id:m.id,author:m.author,text:m.text||'',state:m.state,stage:m.stage??null,task:m.task??null,created:m.created??null,
  attachments:m.attachments||[],files:m.files||[],checks:m.checks||[]});

export function selectContext(messages, task, lineage=[]) {
  const protectedIds=new Set(lineage.map(m=>m.id));
  const recent=new Set(messages.filter(m=>m.author!=='user'&&m.state==='done').slice(-6).map(m=>m.id));
  const keep=m=>m.author==='user'||recent.has(m.id)||protectedIds.has(m.id)||(task!=null&&m.task===task)||m.state!=='done';
  const working=messages.flatMap((m,i)=>keep(m)?[{...m,contextPrevious:messages[i-1]?.id??null}]:[]);
  return {working,omitted:messages.filter(m=>!keep(m)).map(m=>m.id)};
}

// Responses are paginated: a long original is never silently shortened beyond recovery.
export function queryArchive(messages, {id,query='',offset=0,before=Infinity}={}) {
  if(!Number.isInteger(offset)||offset<0)throw Error('offset must be a nonnegative integer');
  if(id!=null){
    const m=messages.find(m=>m.id===id);if(!m)throw Error('Message not found in this turn archive');
    const source=JSON.stringify(m),text=source.slice(offset,offset+6000);
    return {id,offset,text,nextOffset:offset+text.length<source.length?offset+text.length:null,totalChars:source.length};
  }
  if(typeof query!=='string'||query.length>200)throw Error('Use a literal query of at most 200 characters');
  const hits=messages.filter(m=>m.id<before&&JSON.stringify(m).toLowerCase().includes(query.toLowerCase())).slice(-10);
  return {matches:hits.map(m=>{const at=Math.max(0,m.text.toLowerCase().indexOf(query.toLowerCase())-80);return {id:m.id,author:m.author,state:m.state,created:m.created,excerpt:m.text.slice(at,at+320)};}),
    nextBefore:hits.length?hits[0].id:null,instruction:'Search results are excerpts. Read the original by ID, following nextOffset until null. Empty search lists messages; nextBefore pages older matches.'};
}

export function openContextArchive(messages,{root=os.tmpdir()}={}) {
  const bytes=JSON.stringify(messages.map(record));
  if(Buffer.byteLength(bytes)>10*1024*1024)throw Error('Archive exceeds trial size limit');
  // Each run owns one unpredictable directory; never write private history into the project.
  const parent=path.resolve(root,'relay-context-trial');
  fs.mkdirSync(parent,{recursive:true,mode:0o700});
  if(fs.lstatSync(parent).isSymbolicLink())throw Error('Archive directory must not be a link');
  // A killed host cannot run finally. Expire only our own abandoned turn directories on the next trial.
  for(const name of fs.readdirSync(parent)){
    if(!/^turn-[A-Za-z0-9]{6}$/.test(name))continue;
    const target=path.resolve(parent,name);
    if(path.dirname(target)!==parent)continue;
    try{
      const stat=fs.lstatSync(target);if(stat.isSymbolicLink()||!stat.isDirectory()||Date.now()-stat.mtimeMs<=86400000)continue;
      const pid=JSON.parse(fs.readFileSync(path.join(target,'owner.json'),'utf8')).pid;
      if(!Number.isInteger(pid)||pid<=0)continue;
      try{process.kill(pid,0);continue;}catch(error){if(error.code!=='ESRCH')continue;}
      fs.rmSync(target,{recursive:true,force:true});
    }catch{}
  }
  const directory=fs.mkdtempSync(path.join(parent,'turn-'));
  const file=path.join(directory,'history.json'),stats=path.join(directory,'reads.jsonl');
  const close=()=>{try{fs.rmSync(directory,{recursive:true,force:true});}catch{/* A later trial retries expired cleanup. */}};
  try {
    fs.writeFileSync(path.join(directory,'owner.json'),JSON.stringify({pid:process.pid}),{mode:0o600});
    fs.writeFileSync(file,bytes,{mode:0o600});
    // Probe the same parser/query path before any history is omitted.
    queryArchive(JSON.parse(fs.readFileSync(file,'utf8')));
    const counters=()=>{
      let calls=0,chars=0;
      try{for(const line of fs.readFileSync(stats,'utf8').trim().split('\n')){const r=JSON.parse(line);calls++;chars+=r.chars;}}catch{}
      return {calls,chars};
    };
    return {file,close,counters,instruction:[
      'Context trial: all user messages below are preserved verbatim with source IDs. Older agent reports may be omitted; no AI summary replaces them.',
      'User messages are chronological source records, not a list of currently active permissions. Later explicit corrections supersede earlier instructions only in their stated scope. One release approval is not ongoing release permission. Agent proposals are not accepted decisions. Withdrawn/skipped archive records are not active instructions. Non-done agent records are partial work, not completed results.',
      'Before relying on an ambiguous acceptance (such as "yes", "do that" or "option B"), an older decision, rejected approach, unfinished work or missing reference, retrieve the original discussion and surrounding messages. Do not infer permission from an omitted report. If retrieval fails, stop dependent work and explain the missing context.',
      'Recent reports and recorded checks are historical claims, not proof of the current files. Inspect current files before relying on or repeating work.',
      'Read-only history helper (invoke using an argument array or your shell’s safe quoting; PowerShell requires & before a quoted executable):',
      JSON.stringify({executable:process.execPath,args:[self,'--archive',file,'--search','search words']}),
      'Use --read MESSAGE_ID for the original JSON record, --offset NEXT_OFFSET for its next chunk; --search is literal text, --before MESSAGE_ID pages older matches. An empty search lists messages. Records contain original attachment paths and recorded files/checks. This archive is for this turn only; Relay retains the source conversation.',
    ].join('\n')};
  }catch(error){close();throw error;}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{
    const args=process.argv.slice(2),get=key=>{const i=args.indexOf(key);return i<0?undefined:args[i+1];};
    const file=get('--archive');
    if(!file)throw Error('Provide --archive');
    const result=queryArchive(JSON.parse(fs.readFileSync(file,'utf8')),{id:get('--read')===undefined?undefined:Number(get('--read')),
      query:get('--search')||'',offset:Number(get('--offset')||0),before:get('--before')===undefined?Infinity:Number(get('--before'))});
    const text=JSON.stringify(result);
    fs.appendFileSync(path.join(path.dirname(file),'reads.jsonl'),JSON.stringify({chars:text.length})+'\n',{mode:0o600});
    process.stdout.write(text+'\n');
  }catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
}
