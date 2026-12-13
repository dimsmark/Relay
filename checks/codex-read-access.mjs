// Live check: a read-only Codex turn, started exactly as Relay starts it, can read a file.
// Runs real Codex once in a throwaway temp folder (one small model call). No project files are opened.
// Usage: node checks/codex-read-access.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {command, launchArgs, codexWindowsSandbox} from '../src/agents/agents.mjs';

const bin=command('codex');
if(!bin){console.log('SKIP: codex CLI not found on PATH.');process.exit(0);}
if(process.platform==='win32'&&!codexWindowsSandbox())
  console.log('NOTE: no "[windows] sandbox" in your Codex config, so Relay passes none; Codex will likely refuse shell commands.');

const root=await fs.mkdtemp(path.join(os.tmpdir(),'relay-codex-read-'));
const word='READ-'+randomUUID().slice(0,8);
await fs.writeFile(path.join(root,'probe.txt'),word+'\n');
const args=[...bin.args,...launchArgs('codex','read',null)];
const out=await new Promise((resolve,reject)=>{
  const child=spawn(bin.file,args,{cwd:root,windowsHide:true,stdio:'pipe'});
  let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
  const timer=setTimeout(()=>child.kill(),180000);
  child.on('error',reject);
  child.on('close',code=>{clearTimeout(timer);resolve({code,stdout,stderr});});
  child.stdin.end('Read the file probe.txt in the current folder with a shell command and reply with only its contents. Do not edit anything.');
});
try{
  const events=out.stdout.split('\n').flatMap(l=>{try{return [JSON.parse(l)];}catch{return [];}});
  const text=JSON.stringify(events);
  const blocked=/blocked by policy|rejected/i.test(text);
  assert.equal(out.code,0,'codex exited '+out.code+': '+out.stderr.slice(-500));
  assert.ok(!blocked,'Codex reported the command as blocked by policy');
  assert.ok(text.includes(word),'the answer does not contain the file contents');
  // Still read-only: it must not be able to write.
  assert.deepEqual((await fs.readdir(root)).sort(),['probe.txt']);
  console.log('PASS: read-only Codex, started with Relay\'s arguments, read a file'+(codexWindowsSandbox()?' (windows.sandbox="'+codexWindowsSandbox()+'")':'')+'.');
}finally{
  assert(path.basename(root).startsWith('relay-codex-read-')&&path.dirname(root)===os.tmpdir());
  await fs.rm(root,{recursive:true,force:true});
}
