import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {routes,assignments,normalizeAssignedPaths,pathInAssignment} from '../public/routes.js';
import {sharedFolderHTML,sharedRecovery,isSharedWork} from '../public/shared-folder.js';

const plan=(a,b)=>'```relay-assignments\n'+JSON.stringify({claude:{task:'one',paths:a},codex:{task:'two',paths:b}})+'\n```';
test('assignments reject traversal, glob patterns, Windows aliases and case-insensitive overlaps',()=>{
  for(const bad of ['../x','src/../x','C:\\x','/x','\\\\host\\x','src//x','src/./x','src/*','file:stream','src.','nul.txt','.git/config',42])
    assert.ok(assignments(plan([bad],['b'])).problem,String(bad));
  for(const [a,b] of [['Src/','src/file.js'],['a.js','A.js'],['a/b','A']])assert.match(assignments(plan([a],[b])).problem,/same files/);
  assert.equal(assignments(plan(['src/a'],['src/b'])).problem,undefined);
});
test('assignment normalization accepts portable paths and deduplicates nested scopes',()=>{
  assert.deepEqual(normalizeAssignedPaths(['./src\\one.js','src/','docs/readme.md']),['src','docs/readme.md']);
  assert.equal(pathInAssignment('SRC/one.js',['src']),true);
  assert.equal(pathInAssignment('src-other/file',['src']),false);
});
test('Build together ends with Check in the existing workflow position',()=>{
  assert.equal(routes.pair.stages.length,7);assert.equal(routes.pair.stages[6].stage,'Check');
  assert.equal(routes.pair.stages[6].agent,'relay');assert.equal(routes.pair.stages[6].role,'integrate');
  assert.match(routes.pair.summary,/project folder/);assert.doesNotMatch(routes.pair.summary,/separate Git|merges/);
});
test('shared details show checks and escaped output without copy or merge controls',()=>{
  const html=sharedFolderHTML({shared:true,claude:{files:2},codex:{files:1},coverage:{skipped:['<large>']},check:{state:'failed',attempts:2,command:'npm test',output:'<script>bad</script>'}});
  assert.match(html,/Working in your folder/);assert.match(html,/2 of 3 repair attempts/);assert.match(html,/&lt;script&gt;/);assert.match(html,/&lt;large&gt;/);
  assert.doesNotMatch(html,/<script>|data-pair-discard|data-resolve-merge|Separate copies/);
  assert.match(sharedFolderHTML({shared:true,check:{state:'skipped'}}),/No checks configured/);
});
test('repair exhaustion and ownership stops expose supported recovery actions',()=>{
  assert.equal(sharedRecovery({shared:true,check:{state:'failed',attempts:3}}).action,'Run checks again');
  assert.equal(sharedRecovery({shared:true,outside:['other.js']}).action,'Retry');
  assert.equal(sharedRecovery({shared:true,check:{state:'failed',attempts:2}}).action,'Resume checks');
  assert.equal(isSharedWork({shared:true}),true);assert.equal(isSharedWork({merge:{state:'conflict'}}),false);
});
test('app routes shared records away from legacy controls and preserves explicit legacy Discard',async()=>{
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(app,/if\(isSharedWork\(w\)\)return sharedFolderHTML/);
  assert.match(app,/return sharedRecovery\(w\)/);
  assert.match(app,/Start a new Build together task/);assert.match(app,/data-pair-discard/);
});

test('restore settings distinguish manual Off from the automatic size cutoff',async()=>{
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const source=app.slice(app.indexOf('function restoreText(p){'),app.indexOf('\nfor(const k of profileKeys)',app.indexOf('function restoreText(p){')));
  const restoreText=vm.runInNewContext(source+';restoreText',{fmt:String});
  const measured={fits:false,over:'size',git:true};
  assert.match(restoreText({restore:'off',measured}),/Build together takes no restore point/);
  assert.doesNotMatch(restoreText({restore:'off',measured}),/still captures/);
  assert.match(restoreText({restore:'auto',measured}),/Build together still captures assigned files/);
});
