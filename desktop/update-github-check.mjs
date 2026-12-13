// Read/download the public feed through the real native updater under the separate debug identity.
// Does not install or touch the running production Relay.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const here=import.meta.dirname,scratch=await fs.mkdtemp(path.join(os.tmpdir(),'relay-github-update-'));
const version=process.argv[2]||'0.2.1',delay=ms=>new Promise(r=>setTimeout(r,ms));
const expected=createHash('sha256').update(await fs.readFile(path.join(here,'app/target/release/bundle/ota',version,'Relay-Desktop_'+version+'_x64-setup.exe'))).digest('hex');
let child,output='';
try{
  const data=path.join(scratch,'data'),project=path.join(scratch,'project');await fs.mkdir(data);await fs.mkdir(project);
  await fs.writeFile(path.join(data,'desktop.json'),JSON.stringify({project}));
  const env={...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('RELAY_'))),RELAY_DATA_DIR:data,RELAY_QUOTAS:'0',RELAY_DESKTOP_QUIET_CHECK:'1',RELAY_UPDATE_AUTO:'0',RELAY_UPDATE_FEED:'https://github.com/dimsmark/Relay/releases/latest/download/latest.json'};
  child=spawn(path.join(here,'app/target/debug/relay-desktop.exe'),[],{env,windowsHide:true,stdio:'pipe'});
  child.stderr.on('data',b=>output+=b);child.stdout.on('data',b=>output+=b);
  async function until(fn,label,ms=60000){const end=Date.now()+ms;while(Date.now()<end){if(child.exitCode!==null)throw Error(output);try{const value=await fn();if(value)return value;}catch{}await delay(250);}throw Error('Timed out: '+label+'\n'+output);}
  const base=await until(async()=>{if(!output.includes('"phase":"running"'))return false;const p=JSON.parse(await fs.readFile(path.join(data,'desktop.json'),'utf8'));return 'http://127.0.0.1:'+p.port;},'native app');
  const {token}=await(await fetch(base+'/api/desktop/state')).json();
  const view=async body=>(await fetch(base+'/api/app-update',body?{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:JSON.stringify(body)}:undefined)).json();
  const initial=await view();assert.equal(initial.version,'0.2.0');
  await view({action:'check'});
  const downloaded=await until(async()=>{const value=await view();if(value.error)throw Error(value.error.message);return value.phase==='ready'?value:null;},'GitHub signed download',300000);
  assert.equal(downloaded.found.version,version);
  const kept=path.join(data,'updates','Relay-Desktop_'+version+'_x64-setup.exe');
  const actual=createHash('sha256').update(await fs.readFile(kept)).digest('hex');assert.equal(actual,expected);
  const result={from:initial.version,to:version,feed:env.RELAY_UPDATE_FEED,signatureVerified:true,sha256:actual,installed:false,checkedAt:new Date().toISOString()};
  await fs.writeFile(path.join(here,'evidence/ota/github.json'),JSON.stringify(result,null,2));
  console.log('PASS Native 0.2.0 discovered '+version+' through GitHub, verified its signature and downloaded the exact published installer. No installation requested.');
}finally{
  if(child?.exitCode===null){const ended=new Promise(r=>child.once('exit',r));child.kill();await ended;}
  await delay(500);await fs.rm(scratch,{recursive:true,force:true,maxRetries:20,retryDelay:100});
}
