// Manual billable comparison through the real Relay queue, prompts, CLI and meter.
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {prepareRuntime,startServer,stop,delay,until} from './relay-check-runtime.mjs';
import {command} from '../src/agents/agent-setup.mjs';

export async function runRelayBenchmark(args){
  const [model,destination,...flags]=args;
  if(!model||!destination||flags.some(f=>f!=='--prepare-only'&&!/^--pause-ms=\d+$/.test(f)))throw Error('Usage: --relay <model> <output-dir> [--pause-ms=180000] [--prepare-only]');
  const pauseMs=Number(flags.find(f=>f.startsWith('--pause-ms='))?.split('=')[1]??180000);
  if(pauseMs>900000)throw Error('Pause must be at most 15 minutes');
  const output=path.resolve(destination);await fs.mkdir(output,{recursive:true});
  const runtime=await prepareRuntime('relay-resume-coding-');
  const {openStore}=await import(pathToFileURL(path.join(runtime.root,'src/core/storage.mjs')));
  const bin=command('codex');if(!bin)throw Error('Codex CLI not found');
  const report={date:new Date().toISOString(),model,pauseMs,sourceHashes:runtime.hashes,scratch:runtime.scratch,
    cli:execFileSync(bin.file,[...bin.args,'--version'],{encoding:'utf8',windowsHide:true}).trim(),runs:[],
    method:'Two isolated four-turn coding sessions through /api/run; project access, identical fixtures and instructions. Each first turn prints a 64 KB audit file. Pause before turn three; external policy edit, addition and deletion before that turn. Output files are checked independently. Each invocation saves raw CLI events, arguments and prompt. Compare per-turn recorded usage against raw cumulative deltas. Context is last_token_usage when available in CLI records, never cumulative input totals. No production savings guarantee.'};
  const save=()=>fs.writeFile(path.join(output,'relay-results.json'),JSON.stringify(report,null,2)+'\n');
  const arms=[];
  const requests=[
    'Implement summarize(rows) in ledger.mjs: return {total,count} for posted entries only. Sum integer amounts, count posted rows, ignore other statuses. First print all of audit.txt using one tool call (about 64 KB) to exercise substantial tool context. Run node check.mjs. Final response must include STEP1:POSTED. Do not change check.mjs or audit.txt.',
    'Extend summarize(rows) to also return categories, an object mapping each category to its sum for posted entries. Preserve total and count. Re-read current check.mjs and run node check.mjs. Do not change the tests. Final response must include STEP2:CATEGORIES.',
    'Policy changed since your last turn. Read POLICY.md and partner-note.txt from disk; stale-policy.txt has been deleted. Include pending entries as well as posted entries, but exclude refunded and cancelled entries everywhere. This overrides the earlier posted-only instruction. Preserve categories. Run node check.mjs without editing it. Final response must include STEP3:PENDING-INCLUDED and PARTNER:violet.',
    'Inspect the current ledger.mjs and check.mjs, run node check.mjs, and review the implementation without modifying any files. State the active policy, including pending and excluding refunded/cancelled. Final response must include STEP4:VERIFIED and PARTNER:violet.'
  ];
  try{
    for(const arm of ['fresh','resume']){
      const dir=path.join(runtime.scratch,arm),project=path.join(dir,'project'),data=path.join(dir,'data'),evidence=path.join(output,arm);
      await fs.mkdir(project,{recursive:true});await fs.mkdir(evidence,{recursive:true});
      await fs.writeFile(path.join(project,'ledger.mjs'),'export function summarize(rows) { return {total:0,count:0}; }\n');
      await fs.writeFile(path.join(project,'POLICY.md'),'Only posted entries count. Ignore pending, refunded and cancelled.\n');
      await fs.writeFile(path.join(project,'stale-policy.txt'),'Initial policy; replaced before turn three.\n');
      await fs.writeFile(path.join(project,'audit.txt'),Array.from({length:640},(_,i)=>'audit '+String(i).padStart(4,'0')+': '+('Synthetic transaction record; no private information. ').repeat(2)).join('\n'));
      // A forwarding shim records real CLI output without changing model arguments.
      const recorder=path.join(dir,'record-cli.mjs');
      await fs.writeFile(recorder,`import {spawn} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';
const dir=${JSON.stringify(evidence)},file=Date.now()+'-'+process.pid;
const argv=[...${JSON.stringify(bin.args)},...process.argv.slice(2)];fs.writeFileSync(path.join(dir,file+'.args.json'),JSON.stringify(argv));
const child=spawn(${JSON.stringify(bin.file)},argv,{stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false});
const prompt=fs.createWriteStream(path.join(dir,file+'.prompt.txt'));process.stdin.on('data',b=>prompt.write(b));process.stdin.on('end',()=>prompt.end());process.stdin.pipe(child.stdin);child.stdin.on('error',()=>{});
const out=fs.createWriteStream(path.join(dir,file+'.jsonl')),err=fs.createWriteStream(path.join(dir,file+'.stderr.txt'));
child.stdout.on('data',b=>{out.write(b);process.stdout.write(b)});child.stderr.on('data',b=>{err.write(b);process.stderr.write(b)});
child.on('error',e=>{process.stderr.write(e.message);process.exitCode=1;out.end();err.end()});child.on('close',code=>{process.exitCode=code??1;out.end();err.end()});\n`);
      const shim=path.join(dir,process.platform==='win32'?'codex.cmd':'codex');
      await fs.writeFile(shim,process.platform==='win32'?'@node "%~dp0\\record-cli.mjs" %*\r\n':'#!/bin/sh\nexec '+shellQuote(process.execPath)+' '+shellQuote(recorder)+' "$@"\n');
      if(process.platform!=='win32')await fs.chmod(shim,0o755);
      const db=openStore(data,project);
      db.saveSettings({...db.settings(),codexModel:model,codexThreadResume:arm==='resume',agentPaths:{codex:shim},askQuestions:false,concurrency:1,idleMinutes:5,commandMinutes:5});
      const projectId=db.defaultProject.id;db.close();arms.push({arm,project,data,projectId,evidence,session:null,previous:null});
    }
    await save();
    if(flags.includes('--prepare-only')){report.preparedOnly=true;await save();console.log('Prepared disposable fixtures at '+runtime.scratch+'; no provider called.');return;}
    for(const arm of arms){
      arm.server=await startServer(runtime.root,arm.data);
      const state=await(await fetch(arm.server.base+'/api/state')).json();arm.token=state.token;
      if(state.settings.codexThreadResume!==(arm.arm==='resume'))throw Error('Backend does not expose codexThreadResume; no valid comparison possible.');
      // A field echoed from settings is not enough: require the thread/reset implementation too.
      const backend=await fs.readFile(path.join(runtime.root,'server.mjs'),'utf8');
      if(!backend.includes('/api/agent-context/reset')||!backend.includes('agentThreads'))throw Error('Resume backend has not landed. No provider calls made.');
    }
    for(let turn=0;turn<4;turn++){
      if(turn===2){
        console.log('Pausing '+pauseMs+' ms before the changed instruction.');
        for(let left=pauseMs;left>0;left-=Math.min(left,30000)){await delay(Math.min(left,30000));console.log('Pause remaining: '+Math.max(0,left-30000)+' ms');}
        for(const arm of arms){await fs.writeFile(path.join(arm.project,'POLICY.md'),'Include posted and pending; exclude refunded and cancelled.\n');await fs.writeFile(path.join(arm.project,'partner-note.txt'),'Partner verification word: violet\n');await fs.unlink(path.join(arm.project,'stale-policy.txt'));}
      }
      for(const arm of turn%2?[...arms].reverse():arms){
        const check=testSource(turn);await fs.writeFile(path.join(arm.project,'check.mjs'),check);
        const before=await fs.readFile(path.join(arm.project,'ledger.mjs'),'utf8'),started=Date.now();
        const post=await fetch(arm.server.base+'/api/run',{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':arm.token},body:JSON.stringify({project:arm.projectId,id:arm.session,mode:'codex',access:'project',text:requests[turn],requestKey:arm.arm+'-'+turn})});
        const job=await post.json();if(!post.ok)throw Error(JSON.stringify(job));arm.session=job.session;
        const state=await until(async()=>{
          const s=await(await fetch(arm.server.base+'/api/session?project='+arm.projectId+'&id='+arm.session)).json();
          const task=s.tasks?.find(t=>t.id===job.task);return task&&!['queued','running'].includes(task.state)?s:null;
        },600000);
        const message=state.messages.findLast(m=>m.author==='codex'&&m.task===job.task),task=state.tasks.find(t=>t.id===job.task);
        const files=(await fs.readdir(arm.evidence)).filter(f=>f.endsWith('.jsonl'));
        const logs=await Promise.all(files.map(async file=>({file,events:(await fs.readFile(path.join(arm.evidence,file),'utf8')).split(/\r?\n/).flatMap(s=>{try{return [JSON.parse(s)]}catch{return []}})})));
        const log=logs.filter(l=>Number(l.file.split('-')[0])>=started&&l.events.some(e=>e.type==='turn.completed')).sort((a,b)=>a.file.localeCompare(b.file)).at(-1);
        const raw=log?.events.findLast(e=>e.type==='turn.completed')?.usage;
        const threadId=log?.events.find(e=>e.type==='thread.started')?.thread_id;
        const prev=arm.arm==='resume'&&threadId===arm.threadId?arm.previous:null;
        const delta=raw&&Object.fromEntries(Object.entries(raw).filter(([,v])=>typeof v==='number').map(([k,v])=>[k,v-(prev?.[k]||0)]));
        const usage=message&&Object.fromEntries(['input','read','write','output'].map(k=>[k,message[k]]));
        let tests='',testPass=false;
        try{tests=execFileSync(process.execPath,['check.mjs'],{cwd:arm.project,encoding:'utf8',windowsHide:true});testPass=true;}catch(e){tests=String(e.stdout||'')+String(e.stderr||e.message);}
        const unchangedTests=(await fs.readFile(path.join(arm.project,'check.mjs'),'utf8'))===check;
        const answer=message?.text||'',marker=['STEP1:POSTED','STEP2:CATEGORIES','STEP3:PENDING-INCLUDED','STEP4:VERIFIED'][turn];
        const reviewUnchanged=turn!==3||before===(await fs.readFile(path.join(arm.project,'ledger.mjs'),'utf8'));
        const metersMatch=!!delta&&Object.values(delta).every(n=>n>=0)&&usage?.read===(delta.cached_input_tokens||0)&&usage?.write===(delta.cache_write_input_tokens||0)&&usage?.output===delta.output_tokens&&usage?.input===Math.max(0,delta.input_tokens-(delta.cached_input_tokens||0)-(delta.cache_write_input_tokens||0));
        const toolEvents=log?.events.filter(e=>e.type==='item.completed'&&e.item?.type==='command_execution')||[];
        const result={arm:arm.arm,turn:turn+1,elapsedMs:Date.now()-started,taskState:task.state,threadId,agentThreads:state.agentThreads,raw,delta,usage,metersMatch,testPass,unchangedTests,reviewUnchanged,answer,tests,log:log?.file,
          commandCount:toolEvents.length,commandOutputChars:toolEvents.reduce((sum,e)=>sum+(e.item.aggregated_output||'').length,0),
          totalProcessedInput:usage?usage.input+usage.read+usage.write:null,lastContextTokens:state.agentThreads?.codex?.contextTokens??null,
          contextNote:'Cumulative CLI input is total processing across calls, not current context-window size.',
          correct:task.state==='done'&&testPass&&unchangedTests&&reviewUnchanged&&answer.includes(marker)&&(turn<2||answer.includes('PARTNER:violet'))};
        report.runs.push(result);arm.previous=raw;arm.threadId=threadId;await save();console.log(JSON.stringify(result));
        if(!result.correct||!metersMatch)throw Error('Run failed correctness or accounting checks; inspect saved evidence.');
        if(arm.arm==='resume'&&turn>0&&(!state.agentThreads?.codex?.active||state.agentThreads.codex.turns<2))throw Error('Resume did not occur; comparison invalid.');
      }
    }
    report.totals=Object.fromEntries(arms.map(a=>[a.arm,report.runs.filter(r=>r.arm===a.arm).reduce((s,r)=>{for(const k of ['input','read','write','output'])s[k]+=r.usage[k];return s;},{input:0,read:0,write:0,output:0})]));
    report.uncachedReduction=1-report.totals.resume.input/report.totals.fresh.input;
    await save();console.log(JSON.stringify(report.totals,null,2));
  }catch(error){report.error=error.message;await save();throw error;}
  finally{for(const arm of arms){if(arm.server)await fs.writeFile(path.join(output,arm.arm+'-server.log'),arm.server.log());stop(arm.server?.child);}}
}
const shellQuote=s=>"'"+s.replaceAll("'","'\\''")+"'";
function testSource(turn){
  const rows=[{amount:7,status:'posted',category:'a'},{amount:4,status:'posted',category:'b'},{amount:-2,status:'posted',category:'a'},{amount:99,status:'cancelled',category:'a'},{amount:40,status:'refunded',category:'c'},{amount:3,status:'pending',category:'b'}];
  const expected={total:turn>=2?12:9,count:turn>=2?4:3,...(turn>=1?{categories:{a:5,b:turn>=2?7:4}}:{})};
  return `import assert from 'node:assert/strict';import {summarize} from './ledger.mjs';\nassert.deepEqual(summarize(${JSON.stringify(rows)}),${JSON.stringify(expected)});assert.deepEqual(summarize([]),${JSON.stringify({total:0,count:0,...(turn>=1?{categories:{}}:{})})});console.log('Ledger checks passed');\n`;
}
