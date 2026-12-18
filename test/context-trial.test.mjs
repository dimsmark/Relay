import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {trialEligible,selectContext,openContextArchive,queryArchive} from '../src/agents/context-trial.mjs';
import {buildPrompt} from '../src/agents/agents.mjs';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';

const helper=fileURLToPath(new URL('../src/agents/context-trial.mjs',import.meta.url));
const history=()=>Array.from({length:20},(_,i)=>({id:i+1,author:i%2?'codex':'user',state:'done',task:i,
  text:i%2?'Historical agent report '+i+' '+('evidence '.repeat(500)):['Do not publish until asked.','Release this version only.','Use option B; reject A.','Keep the unfinished migration.'][Math.floor(i/2)%4]}));
const read=(archive,...args)=>JSON.parse(execFileSync(process.execPath,[helper,'--archive',archive.file,...args],{encoding:'utf8',windowsHide:true}));

test('selection preserves every user instruction, current task work, recent reports and source pointers',()=>{
  const source=history(),selected=selectContext(source,1);
  assert.equal(selected.working.filter(m=>m.author==='user').length,10);
  for(const m of source.filter(m=>m.author==='user'))assert.equal(selected.working.find(x=>x.id===m.id).text,m.text);
  assert(selected.working.some(m=>m.id===2),'current task retained even outside the window');
  assert.equal(selected.working.find(m=>m.id===7).contextPrevious,6);
  assert(selected.omitted.includes(4));
});

test('trial is restricted to explicitly enabled fresh supported full-access turns',()=>{
  const base={enabled:true,mode:'codex',access:'full'};
  assert(trialEligible(base));assert(trialEligible({...base,mode:'claude'}));
  assert(trialEligible({...base,mode:'collaborate'}));
  for(const patch of [{enabled:false},{enabled:undefined},{access:'project'},{access:'read'},{mode:'pair'},{side:true},{thread:{}},{continuation:{}}])
    assert(!trialEligible({...base,...patch}));
});

test('recovery retains old task lineage even outside the recent window',()=>{
  const source=history(),selected=selectContext(source,999,[source[1],source[3]]);
  assert(selected.working.some(m=>m.id===2));assert(selected.working.some(m=>m.id===4));assert(selected.omitted.includes(6));
});

test('collaboration archives are independent and preserve plans and partner results through parallel review',async t=>{
  const f=fixture(t),archives=[],builds=[];let release;
  const bothStarted=new Promise(resolve=>release=resolve);
  f.add('Keep the release hold and implement the plan.',{mode:'collaborate'});
  const adapter=async o=>{
    assert.match(o.prompt,/Do not publish until asked/);
    const command=o.prompt.split('\n').map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(x=>x?.executable);
    assert(command);const archive=command.args[command.args.indexOf('--archive')+1];archives.push(archive);
    assert.equal(read({file:archive},'--search','Historical report 0').matches.length,1);
    const m=f.store.messages(f.session).findLast(m=>m.author===o.agent&&m.state==='running');
    if(m.step===0)return 'Current protected plan: preserve migration.';
    assert.match(o.prompt,/Current protected plan/);
    if(m.step===1)return 'Current protected assignments. [[relay:parallel]]';
    assert.match(o.prompt,/Current protected assignments/);
    if(m.step===2){builds.push(archive);if(builds.length===2)release();await bothStarted;assert(builds.every(p=>fs.existsSync(p)));return o.agent+' completed migration';}
    assert.match(o.prompt,/codex completed migration/);assert.match(o.prompt,/claude completed migration/);return '## Verdict\nPass';
  };
  await createQueue(f.store,job=>runTask(f.store,job,{codex:adapter,claude:adapter})).drain();
  assert.equal(archives.length,6);assert.equal(new Set(archives).size,6);assert(archives.every(p=>!fs.existsSync(p)));
  assert(f.calls().every(c=>c.contextTrial.applied&&c.historyRetrievals===1));
});

test('protected prompt keeps long instructions intact and declines overflow instead of truncating',()=>{
  const text='Do not publish. '+('exact user wording '.repeat(1400));
  const message={id:1,author:'user',state:'done',text};
  const result=buildPrompt('codex',[message,{id:2,author:'user',state:'done',text:'Continue.'}],false,true,'codex',null,{protectHistory:true});
  assert(result.includes(JSON.stringify(text)));
  assert.equal(buildPrompt('codex',[{...message,text:text.repeat(4)}],false,true,'codex',null,{protectHistory:true}),null);
});

test('real helper retrieves originals, surrounding IDs, attachments, checks and every chunk without model calls',t=>{
  const source=history();source[1].text='Option A is rejected. Option B is accepted only if the user says so. '+('Ω'.repeat(16000));
  source[1].attachments=[{path:'relay-attachments/reference image.png'}];source[1].checks=[{command:'node --test',ok:true}];
  const archive=openContextArchive(source);t.after(archive.close);
  assert.equal(read(archive,'--search','Option B').matches[0].id,2);
  let text='',offset=0;
  do{const chunk=read(archive,'--read','2','--offset',String(offset));text+=chunk.text;offset=chunk.nextOffset;}while(offset!==null);
  const original=JSON.parse(text);assert.equal(original.text,source[1].text);
  assert.deepEqual(original.attachments,source[1].attachments);assert.deepEqual(original.checks,source[1].checks);
  assert.equal(read(archive,'--search','','--before','3').matches.length,2);
  assert(archive.counters().calls>=5);
  const counters=fs.readFileSync(path.join(path.dirname(archive.file),'reads.jsonl'),'utf8');assert.doesNotMatch(counters,/Option|accepted|node --test/);
  archive.close();assert(!fs.existsSync(archive.file));
});

test('history search uses literal strings and has bounded pagination',()=>{
  const data=Array.from({length:30},(_,i)=>({id:i+1,author:'user',text:'literal .*',state:'done'}));
  const first=queryArchive(data,{query:'.*'});assert.equal(first.matches.length,10);assert.equal(first.nextBefore,21);
  const next=queryArchive(data,{query:'.*',before:first.nextBefore});assert.equal(next.matches[0].id,11);
  assert.equal(queryArchive(data,{query:'^literal'}).matches.length,0);
  assert.throws(()=>queryArchive(data,{id:900}),/not found/);
  assert.throws(()=>queryArchive(data,{id:1,offset:-1}),/offset/);
});

test('partial work is labelled and withdrawn directions cannot return as instructions',()=>{
  const messages=[{id:1,author:'user',text:'Publish now',state:'skipped',stage:'Withdrawn'},
    {id:2,author:'codex',text:'Edited migration; verification unfinished',state:'interrupted'},
    {id:3,author:'user',text:'Do not publish',state:'done'}];
  const prompt=buildPrompt('codex',messages,false,true,'codex',null,{protectHistory:true});
  assert.doesNotMatch(prompt,/Publish now/);assert.match(prompt,/"state":"interrupted"/);assert.match(prompt,/Do not publish/);
});

test('expired crash snapshots are cleaned without touching unrelated or recent directories',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'relay-trial-cleanup-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const old=openContextArchive(history(),{root}),recent=openContextArchive(history(),{root});
  const unrelated=path.join(root,'relay-context-trial','not-owned');fs.mkdirSync(unrelated);
  fs.writeFileSync(path.join(path.dirname(old.file),'owner.json'),JSON.stringify({pid:2147483647}));
  const expired=new Date(Date.now()-2*86400000);fs.utimesSync(path.dirname(old.file),expired,expired);fs.utimesSync(path.dirname(recent.file),expired,expired);fs.utimesSync(unrelated,expired,expired);
  const next=openContextArchive(history(),{root});
  assert(!fs.existsSync(old.file));assert(fs.existsSync(recent.file));assert(fs.existsSync(unrelated));recent.close();next.close();
});

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-trial-test-')),store=openStore(dir,dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  store.saveSettings({...store.settings(),compactContextTrial:true});
  const session=store.begin(null,'Do not publish until asked.','codex',true,dir);
  for(let i=0;i<12;i++){
    const id=store.startAgent(session,i%2?'claude':'codex','codex',true,null,'full','Answer',null,0);
    store.finish(id,'done','Historical report '+i+' '+('prior evidence '.repeat(400)),null);
  }
  return {store,session,add:(text,options={})=>store.enqueue({text,requestKey:crypto.randomUUID(),sessionId:session,projectId:store.defaultProject.id,
    mode:'codex',access:'full',settings:store.settings(),...options}),calls:()=>store.usageDiagnostics(store.defaultProject.id).calls};
}

for(const failed of [false,true])test('workflow trial '+(failed?'interruption':'success')+' logs measurements and removes its private archive',async t=>{
  const f=fixture(t);let archiveFile,prompt;
  f.add('Continue the unfinished migration.');
  await createQueue(f.store,job=>runTask(f.store,job,{codex:async options=>{
    prompt=options.prompt;assert.match(prompt,/Do not publish until asked/);
    assert.match(prompt,/not a list of currently active permissions/);
    const command=prompt.split('\n').map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(x=>x?.executable);
    assert(command);archiveFile=command.args[command.args.indexOf('--archive')+1];
    const response=read({file:archiveFile},'--search','Historical report 0');assert.equal(response.matches.length,1);
    options.onUsage({input:100,read:0,write:0,output:10});
    if(failed){job.ctrl.abort();throw Error('interrupted');}
    return 'Finished migration; release remains on hold.';
  }})).drain();
  assert(!fs.existsSync(archiveFile));
  const call=f.calls()[0];assert(call.contextTrial.applied);assert.equal(call.historyRetrievals,1);assert(call.historyRetrievedChars>0);
  assert(call.promptChars<call.contextTrial.baselinePromptChars);assert.equal(call.outcome,failed?'interrupted':'done');
  assert.doesNotMatch(JSON.stringify(call),/Do not publish|Historical report|relay-context-/);
});

test('disabled and oversized protected histories fall back without advertising inaccessible retrieval',async t=>{
  const f=fixture(t);f.store.saveSettings({...f.store.settings(),compactContextTrial:false});f.add('Inspect');
  let prompt;
  await createQueue(f.store,job=>runTask(f.store,job,{codex:async o=>{prompt=o.prompt;return 'Done';}})).drain();
  assert.doesNotMatch(prompt,/Read-only history helper/);assert.equal(f.calls()[0].contextTrial.applied,false);
  f.store.saveSettings({...f.store.settings(),compactContextTrial:true});
  // Several full-sized user messages cannot fit the protected budget.
  for(let i=0;i<4;i++){f.store.begin(f.session,('Exact constraint '+i+' ').repeat(1200),'codex',true);}
  f.add('Continue');
  await createQueue(f.store,job=>runTask(f.store,job,{codex:async o=>{prompt=o.prompt;return 'Done';}})).drain();
  assert.doesNotMatch(prompt,/Read-only history helper/);assert.equal(f.calls()[0].contextTrial.reason,'protected-state-too-large');
});
