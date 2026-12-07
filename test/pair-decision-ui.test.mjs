import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {routes,assignments} from '../public/routes.js';
import {esc} from '../public/markdown.js';
import {runRecords,sessionHealth} from '../public/health.js';
import {isSharedWork,sharedRecovery} from '../public/shared-folder.js';

const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const block=value=>'```relay-assignments\n'+JSON.stringify(value)+'\n```';
const valid=block({claude:{task:'Build',paths:['a.js']},codex:null});
const both=block({claude:{task:'Build',paths:['a.js']},codex:{task:'Build',paths:['b.js']}});
const invalid=['No implementation planned.','```relay-assignments\n{broken}\n```',block({claude:null,codex:null}),
  block({claude:{paths:['same.js']},codex:{paths:['same.js']}})];
const decision=(text=valid,over={})=>({id:1,task:1,step:1,stage:'Decide',author:'codex',state:'done',text,...over});
const check=(over={})=>({id:2,task:1,step:6,stage:'Check',author:'relay',state:'error',detail:'No saved work.',...over});
const chain=(messages=[decision(),check()],over={})=>({root:1,mode:'pair',latest:{id:1,started:1,state:'blocked'},tasks:[],messages,...over});
function context(task){
  const ui=vm.createContext({routes,assignments,esc,runRecords,sessionHealth,isSharedWork,sharedRecovery,
    recoverableStates:['blocked','error','stopped','interrupted','paused','waiting_limit'],mainTasks:()=>[task.latest],
    state:{},skew:0,pairRecords:[],childRecords:[],permissionSummary:()=>null});
  vm.runInContext(source.slice(source.indexOf('function recoveryStep('),source.indexOf('function relative(')),ui);
  vm.runInContext(source.slice(source.indexOf('function verificationHTML('),source.indexOf('const rolePhase=')),ui);
  vm.runInContext(source.slice(source.indexOf('function pairRecovery('),source.indexOf('function reviewCoverageHTML(')),ui);
  vm.runInContext(source.slice(source.indexOf('function chainHealth('),source.indexOf('// Child agents a run')),ui);
  return ui;
}

test('missing, malformed, empty and overlapping assignments recover at Decide regardless of error wording',()=>{
  for(const text of invalid){
    const task=chain([decision(text),check({detail:'Unrelated text'})]),ui=context(task);
    assert.equal(ui.recoveryPoint(task).stage.stage,'Decide');
    assert.equal(ui.pairRecovery(task).action,'Retry Decide');
    assert.match(ui.pairRecoveryHTML(ui.pairRecovery(task)),/Add direction/);
    const health=ui.chainHealth(task,false).h;
    assert.equal(health.title,'Decide needs assignments');
    assert.match(health.hint,/Retry Decide/);
    assert.doesNotMatch(health.detail+health.hint,/repair round|Separate copies/);
  }
  const task=chain([check()]);
  assert.equal(context(task).recoveryPoint(task).step,1);
});

test('valid one-agent and two-agent decisions with no saved work retain normal recovery',()=>{
  for(const text of [valid,both]){
    const task=chain([decision(text),check()]),ui=context(task);
    assert.equal(ui.recoveryPoint(task).stage.stage,'Cross-review');
    assert.equal(ui.pairRecovery(task),null);
    assert.equal(ui.chainHealth(task,false).h.detail,'No saved work.');
  }
});

test('latest completed decision in the lineage wins; failed and skipped attempts do not replace it',()=>{
  const latest={id:2,started:2,state:'blocked'};
  for(const state of ['error','skipped']){
    const task=chain([decision(),decision(invalid[0],{id:2,task:2,state}),check({id:3,task:2})],{latest});
    assert.equal(context(task).recoveryPoint(task).step,3);
  }
  for(const [first,last,step] of [[valid,invalid[0],1],[invalid[0],valid,3]]){
    const task=chain([decision(first),decision(last,{id:2,task:2}),check({id:3,task:2})],{latest});
    assert.equal(context(task).recoveryPoint(task).step,step);
  }
});

test('recovery after Decide matches server policy across failed and paused attempts',()=>{
  for(const state of ['blocked','error','stopped','interrupted','paused','waiting_limit']){
    const task=chain([decision(invalid[0]),check()],{latest:{id:1,started:1,state}});
    assert.equal(context(task).recoveryPoint(task).step,1);
  }
  // A completed invalid decision immediately before a pause also needs a new Decide.
  const task=chain([decision(invalid[0])],{latest:{id:1,started:1,state:'paused'}});
  assert.equal(context(task).recoveryPoint(task).step,1);
  for(const state of ['done','running','queued','asking','cancelled']){
    const task=chain([decision(invalid[0]),check()],{latest:{id:1,started:1,state}}),ui=context(task);
    assert.equal(ui.recoveryPoint(task),null);
    assert.equal(ui.pairRecovery(task),null);
  }
});

test('ordinary Decide errors and older tasks retain existing recovery guards',()=>{
  const task=chain([decision(invalid[0],{state:'error'})]),ui=context(task);
  assert.equal(ui.recoveryPoint(task).step,1);
  assert.equal(ui.pairRecovery(task),null);
  ui.mainTasks=()=>[{id:3}];assert.equal(ui.recoveryPoint(task),null);
  const old=chain([decision(invalid[0]),check()],{latest:{id:1,state:'blocked'}});
  assert.equal(context(old).recoveryPoint(old),null);
});

test('Relay Check blocking reason reaches health while run counts still count only agents',()=>{
  const task=chain([decision(),check({detail:'Checks not run: missing configuration.\nAdditional detail.'})]),ui=context(task);
  const health=ui.chainHealth(task,false);
  assert.equal(health.h.detail,'Checks not run: missing configuration.');
  assert.equal(health.runs.length,1);
  assert.doesNotMatch(health.h.detail,/repair round/);
});

test('pair verification excludes agent commands and prior attempts, but preserves their message evidence',()=>{
  const old=check({checks:[{command:'old test',ok:true}]}),agent=decision(valid,{task:2,checks:[{command:'inspect',ok:true}]});
  const task=chain([old,agent,check({task:2})],{latest:{id:2,state:'blocked'}}),ui=context(task);
  assert.equal(ui.verificationEvidence(task).checks.length,0);
  assert.equal(ui.evidence(task.messages).checks.length,2);
  assert.doesNotMatch(ui.verificationHTML(ui.verificationEvidence(task),'This attempt only.'),/all passed/);
  assert.match(ui.verificationHTML(ui.verificationEvidence(task),'This attempt only.'),/No checks recorded/);
});

test('latest Relay Check replaces earlier results and is invalidated by later implementation',()=>{
  const task=chain([decision(),check({checks:[{command:'old',ok:false}]}),check({id:3,state:'done',checks:[{command:'current',ok:true}]})]);
  const ui=context(task);
  assert.equal(ui.verificationEvidence(task).checks.length,1);
  assert.equal(ui.verificationEvidence(task).checks[0].command,'current');
  assert.match(ui.verificationHTML(ui.verificationEvidence(task),''),/1 command run, all passed/);
  task.messages.push({id:4,task:1,step:4,state:'done',author:'claude'});
  assert.equal(ui.verificationEvidence(task).checks.length,0);
  task.messages.push(check({id:5,checks:[{command:'new',ok:false}]}));
  assert.match(ui.verificationHTML(ui.verificationEvidence(task),''),/1 command run, 1 failed/);
  // Automatic check repairs share the Check step number but are agent turns.
  task.messages.push({id:6,task:1,step:6,state:'error',author:'claude'});
  assert.equal(ui.verificationEvidence(task).checks.length,0);
});

test('non-pair evidence retains its existing agent-reported behavior',()=>{
  const task=chain([decision(valid,{checks:[{command:'inspect',ok:true}]})],{mode:'team'});
  assert.equal(context(task).verificationEvidence(task).checks.length,1);
});
