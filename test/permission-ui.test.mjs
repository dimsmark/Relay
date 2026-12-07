import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {esc} from '../public/markdown.js';

const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const start=source.indexOf('// Structured permission records only.'),end=source.indexOf('// Details → Separate copies:',start);
assert.ok(start>0&&end>start);
const fixture=()=>({id:'req-1',task:12,session:'session-1',agent:'claude',access:'project',tool:'Bash',state:'pending',previewComplete:true,inputPreview:{tool:'Read',path:'C:/project/readme.txt'},
  action:'Read a file',scope:'C:/project/readme.txt',reason:'Inspect project instructions',
  choices:['allow','deny']});
function setup(){
  const elements=new Map(),calls=[];
  const ui=vm.createContext({esc,projectId:'project-1',id:'session-1',skew:0,sessionVersion:1,
    permissionRecords:[],permissionBusy:new Set(),permissionSent:new Set(),permissionErrors:new Map(),
    agentName:a=>({claude:'Claude Code',codex:'Codex'}[a]||a),
    $:selector=>{if(!elements.has(selector))elements.set(selector,{dataset:{},addEventListener(){}});return elements.get(selector);},
    taskCard(){},toast(){},refresh:async()=>{},api:async(...args)=>{calls.push(args);}});
  vm.runInContext(source.slice(start,end),ui);
  return {ui,calls};
}
const click=(ui,choice='allow')=>ui.permissionAction({target:{closest:()=>({dataset:{permissionRequest:'req-1',permissionChoice:choice}})}});

test('only structured resumable requests with complete scope offer provider choices',()=>{
  const {ui}=setup(),p=fixture();
  assert.equal(ui.permissionChoices(p).length,2);
  for(const field of ['id','task','agent']){
    const incomplete={...p};delete incomplete[field];assert.equal(ui.permissionChoices(incomplete).length,0,field);
  }
  p.choices.push(p.choices[0],'unknown',null);
  assert.equal(ui.permissionChoices(p).length,2);
  assert.doesNotMatch(ui.permissionHTML({...p,resumable:false}),/data-permission-choice/);
});
test('policy blocks, expiry and terminal records never offer Allow',()=>{
  const {ui}=setup();
  for(const state of ['policy_blocked','denied','cancelled','expired','interrupted','allowed','unknown']){
    assert.doesNotMatch(ui.permissionHTML({...fixture(),state}),/data-permission-choice/);
  }
  assert.match(ui.permissionHTML({...fixture(),kind:'policy'}),/Blocked by policy/);
  assert.equal(ui.permissionState({...fixture(),expires:Date.now()-1}),'expired');
  assert.doesNotMatch(ui.permissionHTML({...fixture(),expires:Date.now()-1}),/data-permission-choice/);
});
test('a summary-only backend record permits denial but cannot approve hidden arguments',()=>{
  const {ui}=setup(),p=fixture();delete p.previewComplete;delete p.inputPreview;
  assert.deepEqual(Array.from(ui.permissionChoices(p),c=>c.id),['deny']);
  assert.match(ui.permissionHTML(p),/Full action details, tool or scope are unavailable/);
  assert.doesNotMatch(ui.permissionHTML(p),/data-permission-choice="allow"/);
  p.inputPreview={command:'echo safe; hidden second command'};
  assert.deepEqual(Array.from(ui.permissionChoices(p),c=>c.id),['deny']);
  p.previewComplete=true;assert.equal(ui.permissionChoices(p).length,2);
});
test('actions, paths, explanations and choice labels are escaped without truncation',()=>{
  const {ui}=setup(),p=fixture(),long='x'.repeat(10000)+' END';
  p.action={command:'<script>bad()</script>',argument:long};p.scope='<img src=x>';p.reason='<b>reason</b>';
  p.choices=['" onclick="bad()'];
  const html=ui.permissionHTML(p);
  assert.doesNotMatch(html,/<script>|<img|<svg/);assert.match(html,/&lt;script&gt;/);assert.ok(html.includes(long));
});
test('session scoping deduplicates requests and keeps independent agent requests',()=>{
  const {ui}=setup();ui.permissionRecords=[fixture(),fixture(),{...fixture(),id:'req-2',agent:'codex'},
    {...fixture(),id:'foreign',session:'other'}];
  assert.equal(ui.sessionPermissions().length,2);
  assert.equal(ui.permissionSummary({ids:new Set([12])}),'Awaiting permission');
  assert.equal(ui.permissionSummary({ids:new Set([99])}),null);
});
test('matching click sends one bound response; repeated clicks cannot submit again',async()=>{
  const {ui,calls}=setup();ui.permissionRecords=[fixture()];
  await click(ui,'invented');assert.equal(calls.length,0);
  await click(ui);await click(ui);assert.equal(calls.length,1);
  assert.equal(calls[0][0],'permissions/answer');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1])),{id:'req-1',decision:'allow'});
  assert.match(ui.permissionHTML(fixture()),/Response sent/);
});
test('pending responses disable both surfaces and reject duplicate clicks',async()=>{
  const {ui}=setup();ui.permissionRecords=[fixture()];let finish,count=0;
  ui.api=()=>{count++;return new Promise(resolve=>{finish=resolve;});};
  const sent=click(ui);await click(ui);
  assert.equal(count,1);assert.match(ui.permissionHTML(fixture()),/disabled/);
  finish({});await sent;assert.equal(ui.permissionBusy.size,0);
});
test('rejected responses show errors and permit a deliberate retry',async()=>{
  const {ui}=setup();ui.permissionRecords=[fixture()];let count=0;
  ui.api=async()=>{count++;throw Error('Request expired <script>');};
  await click(ui,'deny');assert.equal(count,1);assert.equal(ui.permissionBusy.size,0);
  assert.match(ui.permissionHTML(fixture()),/Request expired &lt;script&gt;/);
  await click(ui,'deny');assert.equal(count,2);
});
test('switching session during response does not render into the new session',async()=>{
  const {ui}=setup();ui.permissionRecords=[fixture()];let finish,refreshes=0;
  ui.api=()=>new Promise(resolve=>{finish=resolve;});ui.refresh=async()=>{refreshes++;};
  const sent=click(ui);ui.sessionVersion++;ui.id='session-2';ui.permissionRecords=[];
  finish({});await sent;assert.equal(refreshes,0);assert.equal(ui.permissionsHTML(),'');
});

test('Codex never receives an unsupported response control',async()=>{
  const {ui,calls}=setup();ui.permissionRecords=[{...fixture(),agent:'codex'}];
  assert.equal(ui.permissionChoices(ui.permissionRecords[0]).length,0);
  await click(ui);assert.equal(calls.length,0);
});
test('empty scope and incomplete previews cannot authorize a command',()=>{
  const {ui}=setup();
  for(const p of [{...fixture(),tool:null},{...fixture(),scope:[]},{...fixture(),scope:'  '},{...fixture(),inputPreview:null},{...fixture(),previewComplete:false}])
    assert.deepEqual(Array.from(ui.permissionChoices(p),c=>c.id),['deny']);
});
test('permission summary follows the current attempt and never reopens finished work',()=>{
  const {ui}=setup();ui.permissionRecords=[fixture()];
  assert.equal(ui.permissionSummary({ids:new Set([12,13]),latest:{id:13,state:'running'}}),null);
  for(const state of ['done','cancelled'])assert.equal(ui.permissionSummary({ids:new Set([12]),latest:{id:12,state}}),null);
});

test('only Project edits can offer the supported response channel',()=>{
  const {ui}=setup();
  for(const access of ['full','read',null,undefined])assert.equal(ui.permissionChoices({...fixture(),access}).length,0);
  assert.match(ui.permissionHTML({...fixture(),tool:'PowerShell'}),/<dt>Tool<\/dt><dd><pre>PowerShell/);
});
