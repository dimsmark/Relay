import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {esc} from '../public/markdown.js';
import {routes,assignments} from '../public/routes.js';
import {isSharedWork,sharedRecovery,sharedFolderHTML} from '../public/shared-folder.js';

// Exercise the production render functions without booting Studio or starting agent work.
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const start=source.indexOf('function pairRecovery('),end=source.indexOf('function taskCard()',start);
assert.ok(start>0&&end>start);
const ui=vm.createContext({esc,routes,assignments,isSharedWork,sharedRecovery,sharedFolderHTML,reviewLabels:{pass:'passed',changes:'asked for changes',unverified:'could not verify'},agentName:a=>({claude:'Claude Code',codex:'Codex'}[a]||a),pairRecords:[],recoveryPoint:()=>({step:3})});
vm.runInContext(source.slice(source.indexOf('function recoveryStep('),source.indexOf('function recoveryPoint(')),ui);
vm.runInContext(source.slice(start,end),ui);
const decision={step:1,state:'done',text:'```relay-assignments\n{"claude":{"task":"Build","paths":["a.js"]},"codex":null}\n```'};
const chain={root:1,mode:'pair',latest:{state:'blocked'},messages:[decision,{step:6}]};
const legacyFixture=()=>({root:1,base:'abcd1234',claude:{files:3,folder:'C:/saved/claude',review:{by:'codex',outcome:'unverified',current:true}},codex:{files:2,review:{by:'claude',outcome:'pass',current:true}}});
const fixture=()=>({...legacyFixture(),shared:true,base:null});

test('incomplete independent review names the reviewer and offers review recovery',()=>{
  const w=fixture(),r=ui.pairRecovery(chain,w);
  assert.equal(r.title,'Review blocked');assert.equal(r.action,'Resume review');
  assert.match(r.detail,/Codex reviewing Claude Code/);
  assert.doesNotMatch(r.detail,/Claude Code reviewing Codex/);
  assert.match(ui.pairRecoveryHTML(r,w),/paid agent turns/);
});
test('requested fixes precede checks; passed reviews expose check recovery',()=>{
  const w=fixture();w.claude.review.outcome='changes';
  assert.equal(ui.pairRecovery(chain,w).action,'Retry fixes');
  w.check={state:'failed',attempts:1};
  assert.equal(ui.pairRecovery(chain,w).action,'Retry fixes');
  w.claude.review.outcome='pass';
  assert.equal(ui.pairRecovery(chain,w).title,'Checks need attention');
  assert.equal(ui.pairRecovery(chain,w).action,'Resume checks');
});
test('stale passing reviews need new coverage; valid reviews need no recovery',()=>{
  const w=fixture();w.claude.review.outcome='pass';
  assert.equal(ui.pairRecovery(chain,w),null);
  w.claude.review.current=false;
  assert.equal(ui.pairRecovery(chain,w).title,'Review blocked');
  assert.match(ui.reviewCoverageHTML(w.claude.review),/out of date/);
});
test('discarded copies and partial application never promise a safe retry or no writes',()=>{
  const w=legacyFixture();w.merge={state:'partial',destination:['a.js']};
  const partial=ui.pairRecovery(chain,w);
  assert.equal(partial.action,null);
  assert.doesNotMatch(ui.pairRecoveryHTML(partial,w),/Nothing has been copied/);
  ui.pairRecords=[w];assert.doesNotMatch(ui.pairHTML(chain,false),/Nothing was copied/);
  w.discarded=true;
  assert.equal(ui.pairRecovery(chain,w).action,null);
  assert.doesNotMatch(ui.pairHTML(chain,false),/data-pair-discard/);
});
test('building, running, non-pair and successfully applied work are not review blockers',()=>{
  const w=fixture();
  assert.equal(ui.pairRecovery({...chain,messages:[decision,{step:2}]},w),null);
  assert.equal(ui.pairRecovery({...chain,latest:{state:'running'}},w),null);
  assert.equal(ui.pairRecovery({...chain,mode:'team'},w),null);
  const legacy={...legacyFixture(),merge:{state:'applied'}};assert.equal(ui.pairRecovery(chain,legacy).action,null);assert.equal(ui.pairRecovery(chain,legacy).kind,'applied');
});
test('legacy records do not invent coverage, truncation or access-denied causes',()=>{
  const html=ui.reviewCoverageHTML(fixture().claude.review);
  assert.match(html,/not recorded/);assert.doesNotMatch(html,/cut off|denied|parts reviewed/);
});
test('coverage distinguishes missing material, stale progress and escaped reasons',()=>{
  const r={current:true},status={reviewed:2,total:5,reason:'reviewer',text:'Complete material supplied; Access denied: <script>bad()</script>',missing:['part-3','<img src=x onerror=bad()>']};
  const html=ui.reviewCoverageHTML(r,status);
  assert.match(html,/2 of 5 parts reviewed/);assert.match(html,/Still unverified \(2\)/);
  assert.doesNotMatch(html,/cut off/);assert.match(html,/Access denied/);
  assert.doesNotMatch(html,/<script>|<img/);assert.match(html,/&lt;script&gt;/);
  status.reviewed=9;assert.match(ui.reviewCoverageHTML(r,status),/not recorded/);
});
test('out-of-assignment changes offer Retry without Discard in a shared folder',()=>{
  const w=fixture();w.claude.outside=['server.mjs'];
  assert.equal(ui.pairRecovery(chain,w).action,'Retry');
  ui.pairRecords=[w];const html=ui.pairHTML(chain,false);
  assert.match(html,/Outside its assignment: server.mjs/);
  assert.doesNotMatch(html,/data-pair-discard|Separate copies/);
});

test('backend split action suppresses retry and explains how to reduce the material',()=>{
  const w=fixture();w.claude.status={state:'blocked',action:'split',reason:'too-large',text:'Split the work into smaller tasks.'};
  const r=ui.pairRecovery(chain,w);assert.equal(r.action,null);assert.match(r.detail,/Split the work/);
});

test('no-review status is explained without invented part counts',()=>{
  const html=ui.reviewCoverageHTML(null,{state:'waiting',text:'Not reviewed <yet>.',total:2,reviewed:0});
  assert.match(html,/no review recorded/);assert.match(html,/Not reviewed &lt;yet&gt;/);
  assert.doesNotMatch(html,/parts reviewed|out of date/);
});
test('null, zero and malformed coverage stays unknown; visible missing list is capped',()=>{
  for(const [total,reviewed] of [[null,null],[0,0],[-1,0],[2,-1],[2,3],['2',1],[2,1.5]])
    assert.doesNotMatch(ui.reviewCoverageHTML({current:true},{total,reviewed}),/parts reviewed/);
  const html=ui.reviewCoverageHTML({current:true},{total:3,reviewed:3,missing:Array.from({length:70},(_,i)=>'file-'+i)});
  assert.match(html,/3 of 3 parts reviewed/);assert.match(html,/reviewed does not mean passed/);
  assert.match(html,/Still unverified \(50\)/);assert.doesNotMatch(html,/shown/);
  assert.equal((html.match(/<li>/g)||[]).length,50);assert.doesNotMatch(html,/file-50/);
});
test('truncated missing files show the full count and the number displayed',()=>{
  const missing=Array.from({length:50},(_,i)=>'file-'+i);
  const html=ui.reviewCoverageHTML({current:true},{missing,missingCount:70});
  assert.match(html,/Still unverified \(70; 50 shown\)/);
  assert.equal((html.match(/<li>/g)||[]).length,50);
});
test('exactly 50 missing files do not imply a truncated list',()=>{
  const missing=Array.from({length:50},(_,i)=>'file-'+i);
  for(const missingCount of [50,undefined,null,-1,1.5,'70']){
    const html=ui.reviewCoverageHTML({current:true},{missing,missingCount});
    assert.match(html,/Still unverified \(50\)/);assert.doesNotMatch(html,/shown/);
    assert.equal((html.match(/<li>/g)||[]).length,50);
  }
});
test('current prerequisites override check failures, and mixed blockers explain fixes',()=>{
  const w=fixture();w.check={state:'failed',attempts:3};
  assert.equal(ui.pairRecovery(chain,w).action,'Resume review');
  w.codex.status={state:'changes'};
  assert.match(ui.pairRecovery(chain,w).detail,/also run fixes/);
  w.claude.outside=['outside.js'];assert.equal(ui.pairRecovery(chain,w).kind,'ownership');
  w.claude.outside=[];w.claude.status={state:'stale'};
  assert.equal(ui.pairRecovery(chain,w).action,'Resume review');
});
test('legacy destination and branch conflicts remain inspectable without rejected continuation controls',()=>{
  const w=legacyFixture();w.claude.review.outcome='pass';ui.pairRecords=[w];
  w.merge={state:'conflict',destination:['local.js']};assert.match(ui.pairHTML(chain,false),/Changed in your folder meanwhile: local.js/);
  w.merge={state:'conflict',conflicts:['branch.js']};assert.match(ui.pairHTML(chain,false),/branches conflict in branch.js/);
  w.merge={state:'merged',checks:{ok:false}};
  assert.equal(ui.pairRecovery(chain,w).kind,'legacy');assert.equal(ui.pairRecovery(chain,w).action,null);
  assert.doesNotMatch(ui.pairHTML(chain,false),/data-resolve-merge|Retry merge/);
});
test('paused, queued and usage-limited work retain their own lifecycle',()=>{
  for(const state of ['paused','queued','waiting_limit','running','done','cancelled'])
    assert.equal(ui.pairRecovery({...chain,latest:{state}},fixture()),null);
});
test('older, build-stage and cancelled tasks retain guarded discard controls',()=>{
  ui.pairRecords=[legacyFixture()];ui.recoveryPoint=()=>null;
  for(const task of [chain,{...chain,messages:[{step:2}]},{...chain,latest:{state:'cancelled'}}]){
    const html=ui.pairHTML(task,false);
    assert.match(html,/<details class="discardcopies"><summary>Discard saved work/);
    assert.match(html,/data-pair-discard="1"/);
  }
  ui.recoveryPoint=()=>({step:3});
});
test('discard is hidden on active, applied, partial and already discarded copies',()=>{
  ui.pairRecords=[legacyFixture()];
  assert.doesNotMatch(ui.pairHTML(chain,true),/data-pair-discard/);
  for(const state of ['partial','applied']){
    ui.pairRecords[0].merge={state,applied:[]};
    assert.doesNotMatch(ui.pairHTML(chain,false),/data-pair-discard/);
  }
  ui.pairRecords[0]={...legacyFixture(),discarded:true};
  assert.doesNotMatch(ui.pairHTML(chain,false),/data-pair-discard/);
});

test('shared early-stage failures retain normal recovery, unless a scope stop needs attention',()=>{
  for(const step of [0,1,2])for(const state of ['error','stopped','interrupted','blocked']){
    const task={...chain,latest:{state},messages:[decision,{step}]},w=fixture();
    // Stale review and Check records must not replace a newer Build/Decide failure.
    w.check={state:'failed',attempts:3};
    assert.equal(ui.pairRecovery(task,w),null);
    w.outside=['src/foreign.js'];
    assert.equal(ui.pairRecovery(task,w).action,'Retry');
    assert.match(ui.pairRecovery(task,w).detail,/Nothing was reverted/);
  }
});

test('shared Check recovery survives exhausted attempts and cancelled commands',()=>{
  const w=fixture();w.claude.review.outcome='pass';
  for(const state of ['failed','stopped','interrupted','running']){
    w.check={state,attempts:3,output:'build failed <details>'};
    const r=ui.pairRecovery(chain,w);
    assert.equal(r.action,'Run checks again');
    assert.match(r.detail,/without another automatic repair/);
    assert.match(r.detail,/does not reset the repair count/);
    w.check.attempts=2;assert.equal(ui.pairRecovery(chain,w).action,'Resume checks');
  }
  w.check={state:'passed',attempts:3};assert.equal(ui.pairRecovery(chain,w),null);
});

test('health hints use the shared folder for shared stops and Separate copies for legacy work',()=>{
  const healthStart=source.indexOf('function chainHealth('),healthEnd=source.indexOf('// Child agents',healthStart);
  const context=vm.createContext({...ui,state:{},skew:0,childRecords:[],runRecords:()=>[],sessionHealth:()=>({title:'Blocked'}),permissionSummary:()=>null});
  vm.runInContext(source.slice(healthStart,healthEnd),context);
  context.pairRecords=[{...fixture(),outside:['x']}];
  const shared=context.chainHealth({...chain,tasks:[]},false).h;
  assert.match(shared.hint,/Working in your folder/);assert.doesNotMatch(shared.hint,/Separate copies/);
  context.pairRecords=[legacyFixture()];
  assert.match(context.chainHealth({...chain,tasks:[]},false).h.hint,/Separate copies/);
});

// Run the complete production task card renderer with small DOM and unrelated UI stubs.
// This verifies that recovery actions actually become buttons, not just helper return values.
function renderCard(work,{step=6,state='blocked',decisionText=decision.text}={}){
  const task={...chain,text:'Finish the work',tasks:[],ids:new Set([1]),latest:{id:1,state},messages:[{...decision,task:1,text:decisionText},{step,task:1}]};
  const nodes=Object.fromEntries(['#taskcard','#taskdetails','#sheetBody'].map(k=>[k,{innerHTML:'',dataset:{},scrollTop:0,querySelector:()=>null,insertAdjacentHTML(_position,html){this.innerHTML+=html;}}]));
  const empty=()=>'',noop=()=>{};
  const context=vm.createContext({...ui,
    $:selector=>nodes[selector],id:1,projectId:'fixture',store:{get:()=>null},state:{settings:{},agents:{}},sessionTodos:[],skew:0,document:{activeElement:null},
    chains:()=>[task],stageStatus:()=>[],pairRecords:work?[work]:[],chainHealth:()=>({h:{title:'Blocked'},runs:[],children:[]}),
    permissionSummary:()=>null,stateLabels:{blocked:'Blocked',error:'Failed',stopped:'Stopped'},
    recoveryPoint:()=>({step,stage:routes.pair.stages[step],message:{detail:'specific failure reason'}}),
    verificationEvidence:()=>({files:[],checks:[]}),failedStates:['error','blocked','interrupted','stopped'],waitShort:()=>'',resetSeen:new Set(),
    teamSummary:empty,snapFor:()=>null,permissionsHTML:empty,openRequest:()=>null,agentContext:()=>null,agentContextsHTML:empty,
    ids:['claude','codex'],continuedSession:()=>false,splitDetail:s=>[s],modelRetryHTML:()=>'<button data-with-model>Retry with model</button>',
    verdictHTML:empty,verificationHTML:empty,rememberSideLogs:noop,accessLabels:{},taskModelsHTML:empty,
    healthHTML:empty,briefHTML:empty,decisionHTML:empty,changesRow:empty,syncSheetButtons:noop,recoveryBusy:false
  });
  const cardEnd=source.indexOf("$('#taskdetails').addEventListener('input'",end);
  vm.runInContext(source.slice(start,cardEnd),context);context.taskCard();
  return {card:nodes['#taskcard'].innerHTML,details:nodes['#taskdetails'].innerHTML};
}

test('task card renders scope Retry and exhausted-check buttons on the existing recovery route',()=>{
  const w=fixture();w.claude.review.outcome='pass';
  for(const [fields,label] of [[{outside:['x']},'Retry'],[{check:{state:'failed',attempts:3}},'Run checks again']]){
    const html=renderCard({...w,...fields});
    for(const location of [html.card,html.details])assert.match(location,new RegExp('data-recover="retry">'+label+'</button>'));
    assert.doesNotMatch(html.details,/data-pair-discard|Separate copies/);
  }
});

test('task card preserves specific failure and model retry for ordinary Decide errors',()=>{
  const html=renderCard(fixture(),{step:1,state:'error'});
  assert.match(html.details,/specific failure reason/);
  assert.match(html.details,/data-with-model/);
  assert.match(html.card,/data-recover="retry">Retry Decide/);
  assert.doesNotMatch(html.details,/Work paused in your folder/);
});

test('invalid decisions render Retry Decide in the card and details without a review loop',()=>{
  for(const work of [undefined,{root:1,shared:true}]){
    const html=renderCard(work,{decisionText:'Connectivity looks fine.'});
    for(const location of [html.card,html.details])assert.match(location,/data-recover="retry">Retry Decide<\/button>/);
    assert.match(html.details,/Add direction describing the work/);
    assert.doesNotMatch(html.card+html.details,/Retry Cross-review|Resume review|Separate copies/);
  }
});

test('legacy cards keep inspection and Discard but expose no unsupported Retry',()=>{
  for(const state of ['blocked','error','paused','waiting_limit']){
    const html=renderCard(legacyFixture(),{state});
    assert.match(html.details,/data-pair-discard/);
    assert.match(html.details,/Start a new Build together task/);
    assert.doesNotMatch(html.card+html.details,/data-recover=|data-with-model|data-resolve-merge/);
  }
});

test('unrecorded concurrent changes are explained and escaped in shared Details',()=>{
  const w={...fixture(),unrecorded:[{file:'src/<script>.js',owner:'codex',turn:'codex'}]};ui.pairRecords=[w];
  const html=ui.pairHTML(chain,false);
  assert.match(html,/Changed without an edit record: src\/&lt;script&gt;.js/);
  assert.match(html,/cannot always be attributed/);assert.doesNotMatch(html,/<script>/);
});
