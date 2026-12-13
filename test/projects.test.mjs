import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/core/storage.mjs';
import { runTask } from '../src/workflows/handoff.mjs';
import { launchArgs, windowsSandboxFrom } from '../src/agents/agents.mjs';

test('migration preserves project history, metering and task ownership across restart',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'relay-project-'));
  const one=path.join(dir,'one'),two=path.join(dir,'two');
  mkdirSync(one);mkdirSync(two);
  const old=new DatabaseSync(path.join(dir,'relay.sqlite'));
  old.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY,title TEXT NOT NULL,folder TEXT NOT NULL,updated INTEGER NOT NULL)');
  const insert=old.prepare('INSERT INTO sessions VALUES (?,?,?,?)');
  insert.run('a','Old design',one,1);insert.run('b','Other project',two,2);old.close();
  let store=openStore(dir,one);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const a=store.session('a').project_id,b=store.session('b').project_id;
  assert.notEqual(a,b);assert.equal(store.projects().length,2);
  assert.deepEqual(store.sessions(a).map(s=>s.id),['a']);
  assert.throws(()=>store.begin('b','Wrong project','codex',true,one,a));
  assert.throws(()=>store.createProject('Another name',two),/already/);
  store.begin('b','Private B context','codex',false,two,b);
  store.begin('a','Original design','relay',true,one,a);
  store.begin('a','Implement this design','relay',true,one,a);
  const seen=[];
  const adapter=async call=>{
    seen.push(call.agent);
    assert.equal(call.folder,realpathSync.native(one));
    assert.ok(!call.prompt.includes('Private B context'));
    assert.ok(call.prompt.indexOf('Original design')<call.prompt.indexOf('Implement this design'));
    assert.equal(call.access,'full');
    call.onUsage({input:7,read:0,write:0,output:3,cost:0,model:'fixture'});
    return 'Reply from '+call.agent;
  };
  await runTask(store,{session:'a',access:'full',mode:'relay',settings:store.settings(),ctrl:new AbortController()},{codex:adapter,claude:adapter});
  assert.deepEqual(seen,['codex','claude'],store.messages('a').at(-1).detail);
  assert.equal(store.messages('a').at(-1).state,'done');
  assert.equal(store.messages('a').at(-1).access,'full');
  assert.deepEqual(store.analytics(7,b),[]);
  assert.equal(store.analytics(7,a).reduce((n,r)=>n+r.runs,0),2);
  store.close();store=openStore(dir,one);
  assert.equal(store.session('b').project_id,b);
  assert.equal(store.messages('b')[0].text,'Private B context');
  assert.equal(store.projects().length,2);
});
test('full access removes CLI sandbox and tool restrictions while keeping limited modes available',()=>{
  const codex=launchArgs('codex','full'),claude=launchArgs('claude','full');
  assert.ok(codex.includes('danger-full-access')&&codex.includes('approval_policy="never"'));
  for(const access of ['full','project','read']){
    const args=launchArgs('codex',access);
    assert.equal(args[args.indexOf('--model')+1],process.env.RELAY_CODEX_MODEL?.trim()||'gpt-6-astra');
  }
  assert.ok(claude.includes('bypassPermissions')&&!claude.includes('--restricted')&&!claude.includes('--tools'));
  assert.ok(launchArgs('codex','project').includes('workspace-write'));
  assert.ok(launchArgs('claude','read').includes('dontAsk'));
});
test('limited Codex modes keep the user’s Windows sandbox, which --ignore-user-config would drop',()=>{
  const toml='model = "x"\n[desktop]\nsandbox = "wrong"\n[windows]\n# comment\nsandbox = "elevated"  # set up by Codex\n[projects.\'d:\\\\x\']\ntrust_level = "trusted"\n';
  assert.equal(windowsSandboxFrom(toml),'elevated');
  assert.equal(windowsSandboxFrom('windows.sandbox = "unelevated"\n'),'unelevated');
  assert.equal(windowsSandboxFrom('[desktop]\nsandbox = "elevated"\n'),null);
  assert.equal(windowsSandboxFrom('[windows]\nsandbox = "bad\\" value"\n'),null);
  assert.equal(windowsSandboxFrom(''),null);
  for(const access of ['read','project']){
    const args=launchArgs('codex',access,null,[],null,{windowsSandbox:'elevated'});
    const at=args.indexOf('windows.sandbox="elevated"');
    assert.ok(at>0&&args[at-1]==='-c'&&args.includes('--ignore-user-config'),access);
    assert.ok(at<args.indexOf('--sandbox'));
    assert.ok(!launchArgs('codex',access,null,[],null,{windowsSandbox:null}).some(a=>a.startsWith('windows.sandbox')),access);
  }
  assert.ok(!launchArgs('codex','full',null,[],null,{windowsSandbox:'elevated'}).some(a=>a.startsWith('windows.sandbox')));
  assert.ok(!launchArgs('codex','read',null,[],null,{windowsSandbox:'x" --oops'}).some(a=>a.includes('oops')));
});
