import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {agentEnvironment, runAgent} from '../src/agents/agents.mjs';

test('Windows agent environment adds long paths without changing its source', () => {
  for(const count of [undefined, '', '0']) {
    const source=Object.freeze({PATH:'original', ...(count===undefined?{}:{GIT_CONFIG_COUNT:count})});
    assert.deepEqual(agentEnvironment(source,'win32'), {...source,
      GIT_CONFIG_COUNT:'1', GIT_CONFIG_KEY_0:'core.longpaths', GIT_CONFIG_VALUE_0:'true'});
    assert.equal(source.GIT_CONFIG_COUNT,count);
  }
});

test('Windows appends after all existing Git entries, preserving values and case', () => {
  const source=Object.freeze({Path:'original', git_config_count:'03',
    Git_Config_Key_0:'core.longpaths', Git_Config_Value_0:'false',
    GIT_CONFIG_KEY_1:'relay.empty', GIT_CONFIG_VALUE_1:'',
    GIT_CONFIG_KEY_2:'relay.marker', GIT_CONFIG_VALUE_2:'spaces = and Unicode: café',
    GIT_CONFIG_PARAMETERS:"'relay.extra=retained'"});
  assert.deepEqual(agentEnvironment(source,'win32'), {...source,git_config_count:'4',
    GIT_CONFIG_KEY_3:'core.longpaths',GIT_CONFIG_VALUE_3:'true'});
});

test('malformed Windows Git environment fails explicitly without exposing values', () => {
  const cases=[
    ...['-1','1.5','1x','NaN','Infinity',' 1','2147483647','9007199254740992'].map(GIT_CONFIG_COUNT=>({GIT_CONFIG_COUNT})),
    {GIT_CONFIG_COUNT:'1000000000'},
    {GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'relay.marker'},
    {GIT_CONFIG_COUNT:'1',GIT_CONFIG_VALUE_0:'private-value'},
    {GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'',GIT_CONFIG_VALUE_0:'private-value'},
    {GIT_CONFIG_COUNT:'2',GIT_CONFIG_KEY_0:'relay.marker',GIT_CONFIG_VALUE_0:'private-value',GIT_CONFIG_KEY_2:'relay.extra',GIT_CONFIG_VALUE_2:''},
    {GIT_CONFIG_COUNT:'0',GIT_CONFIG_KEY_0:'relay.inactive',GIT_CONFIG_VALUE_0:'private-value'},
    {GIT_CONFIG_COUNT:'0',git_config_count:'1'},
  ];
  for(const source of cases) {
    const before={...source};
    assert.throws(()=>agentEnvironment(source,'win32'),error=>{
      assert.match(error.message,/Cannot enable Git long paths.*GIT_CONFIG_/);
      assert.match(error.message,/restart Relay/);
      assert.ok(!error.message.includes('private-value'));
      return true;
    });
    assert.deepEqual(source,before);
  }
});

test('non-Windows environments remain unchanged, including malformed Git settings', () => {
  for(const platform of ['linux','darwin'])for(const source of [{PATH:'original'},
    {GIT_CONFIG_COUNT:'bad',GIT_CONFIG_KEY_0:'core.longpaths',GIT_CONFIG_VALUE_0:'false'}]) {
    const env=agentEnvironment(Object.freeze(source),platform);
    assert.deepEqual(env,source);
    assert.notEqual(env,source);
  }
});

// Exercise the real launcher with local fake provider CLIs, then their real Node/Git descendants.
// No provider, network service, user repository, or user Git config is involved.
const fake=String.raw`
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
let input='';for await(const chunk of process.stdin)input+=chunk;
const request=JSON.parse(input);
if(request.marker)fs.writeFileSync(request.marker,'started');
const child=spawnSync(process.execPath,['-e','process.stdout.write(JSON.stringify(process.env))'],{encoding:'utf8'});
if(child.status!==0)throw Error(child.stderr);
const inherited=JSON.parse(child.stdout);
const environment=Object.fromEntries(Object.entries(inherited).filter(([key])=>/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)));
const commands=(request.commands||[]).map(args=>{
  const result=spawnSync('git',args,{encoding:'utf8',windowsHide:true});
  return {args,status:result.status,stdout:result.stdout,stderr:result.stderr,error:result.error?.message};
});
const result=JSON.stringify({environment,commands});
console.log(JSON.stringify(request.agent==='codex'
  ? {type:'item.completed',item:{type:'agent_message',text:result}}
  : {type:'result',subtype:'success',result}));
`;

async function fixture(body) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'relay-agent-longpaths-'));
  const before={...process.env};
  const savedPath=process.env.PATH;
  try {
    const bin=path.join(root,'bin');await fs.mkdir(bin);
    for(const agent of ['codex','claude']) {
      await fs.writeFile(path.join(bin,agent+'.mjs'),fake);
      if(process.platform==='win32')await fs.writeFile(path.join(bin,agent+'.cmd'),'@node "%~dp0\\'+agent+'.mjs" %*');
      else {
        await fs.writeFile(path.join(bin,agent),'#!/usr/bin/env node\n'+fake);
        await fs.chmod(path.join(bin,agent),0o755);
      }
    }
    // Isolate configuration from the developer's shell, global config and system config.
    for(const key of Object.keys(process.env))if(/^GIT_/i.test(key))delete process.env[key];
    process.env.PATH=bin+path.delimiter+savedPath;
    process.env.GIT_CONFIG_GLOBAL=path.join(root,'empty.gitconfig');
    process.env.GIT_CONFIG_NOSYSTEM='1';
    await fs.writeFile(process.env.GIT_CONFIG_GLOBAL,'');
    process.env.GIT_CONFIG_COUNT='3';
    process.env.GIT_CONFIG_KEY_0='relay.marker';process.env.GIT_CONFIG_VALUE_0='preserved café';
    process.env.GIT_CONFIG_KEY_1='relay.empty';process.env.GIT_CONFIG_VALUE_1='';
    process.env.GIT_CONFIG_KEY_2='core.longpaths';process.env.GIT_CONFIG_VALUE_2='false';
    const run=(agent,folder,request={})=>runAgent({agent,folder,access:'full',
      prompt:JSON.stringify({...request,agent}),signal:new AbortController().signal,
      onUpdate(){},onUsage(){},timeouts:{idle:10000,command:10000}}).then(JSON.parse);
    await body({root,run});
  } finally {
    for(const key of Object.keys(process.env))if(!(key in before))delete process.env[key];
    for(const [key,value] of Object.entries(before))process.env[key]=value;
    const relative=path.relative(os.tmpdir(),root);
    assert.ok(!relative.startsWith('..')&&!path.isAbsolute(relative)&&path.basename(root).startsWith('relay-agent-longpaths-'));
    await fs.rm(root,{recursive:true,force:true});
  }
}

test('both actual agent subprocesses and their children inherit the Git configuration', {timeout:30000}, async () => {
  await fixture(async ({root,run})=>{
    const parent={...process.env};
    for(const agent of ['claude','codex']) {
      const result=await run(agent,root,{commands:[['config','--get','relay.marker'],['config','--get','relay.empty'],['config','--get','core.longpaths']]});
      const expected=Object.fromEntries(Object.entries(agentEnvironment(parent)).filter(([key])=>/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)));
      assert.deepEqual(result.environment,expected);
      assert.deepEqual(result.commands.map(c=>c.status),[0,0,0],JSON.stringify(result.commands));
      assert.deepEqual(result.commands.map(c=>c.stdout.trim()),['preserved café','',process.platform==='win32'?'true':'false']);
      assert.deepEqual({...process.env},parent,'launch must not mutate Relay environment');
    }
    assert.equal(await fs.readFile(process.env.GIT_CONFIG_GLOBAL,'utf8'),'');
  });
});

test('malformed Windows configuration rejects before starting either CLI', {skip:process.platform!=='win32',timeout:30000}, async () => {
  await fixture(async ({root,run})=>{
    process.env.GIT_CONFIG_COUNT='invalid';
    const parent={...process.env},marker=path.join(root,'started');
    for(const agent of ['claude','codex'])await assert.rejects(run(agent,root,{marker}),/GIT_CONFIG_COUNT must be a non-negative integer/);
    await assert.rejects(fs.stat(marker),{code:'ENOENT'});
    assert.deepEqual({...process.env},parent);
  });
});

test('Windows agent-launched Git stages, reads and compares paths longer than 260 characters', {skip:process.platform!=='win32',timeout:30000}, async () => {
  await fixture(async ({root,run})=>{
    for(const agent of ['claude','codex']) {
      const folder=path.join(root,agent);await fs.mkdir(folder);
      const init=spawnSync('git',['init','--quiet',folder],{encoding:'utf8',windowsHide:true});
      assert.equal(init.status,0,init.stderr||String(init.error||''));
      const configPath=path.join(folder,'.git','config'),config=await fs.readFile(configPath,'utf8');
      const relative=Array.from({length:7},(_,i)=>'asset-directory-'+i+'-'+'x'.repeat(18)).join('/')+'/body.png';
      const file=path.join(folder,relative);assert.ok(file.length>260);
      await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'original asset\n');
      // Prove this fixture actually fails under the inherited false setting.
      const disabled=spawnSync('git',['add','--',relative],{cwd:folder,encoding:'utf8',windowsHide:true});
      assert.notEqual(disabled.status,0);
      assert.match(disabled.stderr,/Filename too long/i);
      const result=await run(agent,folder,{commands:[['add','--',relative],['status','--porcelain'],['show',':'+relative],['diff','--cached','--name-only']]});
      assert.deepEqual(result.commands.map(c=>c.status),[0,0,0,0],JSON.stringify(result.commands));
      assert.match(result.commands[1].stdout,/A  asset-directory/);
      assert.equal(result.commands[2].stdout,'original asset\n');
      assert.equal(result.commands[3].stdout.trim(),relative);
      await fs.writeFile(file,'updated asset\n');
      const changed=await run(agent,folder,{commands:[['diff','--',relative]]});
      assert.equal(changed.commands[0].status,0,changed.commands[0].stderr);
      assert.match(changed.commands[0].stdout,/\+updated asset/);
      assert.equal(await fs.readFile(file,'utf8'),'updated asset\n');
      assert.equal(await fs.readFile(configPath,'utf8'),config,'repository Git config unchanged');
    }
    assert.equal(process.env.GIT_CONFIG_COUNT,'3');
    assert.equal(process.env.GIT_CONFIG_VALUE_2,'false');
    assert.equal(await fs.readFile(process.env.GIT_CONFIG_GLOBAL,'utf8'),'');
  });
});
