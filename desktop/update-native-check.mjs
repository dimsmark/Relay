// The real native updater (Tauri plugin in the debug app, hidden windows) against a feed on this computer:
// unreachable feed, nothing newer, a download whose signature does not match, a download cut off midway, and
// a correctly signed download. Nothing is installed. Evidence: desktop/evidence/ota/native.json.
//
// Build the binary first with a separate identity, so it does not collide with an installed, running Relay:
//   cd desktop/app && TAURI_CONFIG='{"identifier":"local.relay.desktop.check"}' cargo build --locked
// The payload is a text file signed with the real update key; it and its signature are deleted afterwards.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
const here=import.meta.dirname,binary=path.join(here,'app/target/debug/relay-desktop.exe');
const key=process.env.TAURI_SIGNING_PRIVATE_KEY_PATH||path.join(os.homedir(),'.tauri','relay-updater.key');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label){for(let n=0;n<400;n++){const result=await fn();if(result)return result;await wait(100);}throw Error('Timed out: '+label);}
const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'relay-update-native-')),results=[];
const check=(name,value)=>{assert.ok(value,name);results.push(name);console.log('PASS '+name);};
let child,server;
try{
  const data=path.join(scratch,'data'),project=path.join(scratch,'project');
  await fs.mkdir(data);await fs.mkdir(project);
  await fs.writeFile(path.join(data,'desktop.json'),JSON.stringify({project}));
  const good=Buffer.from('Relay updater check payload. Not a program.\n'.repeat(4000)),payload=path.join(scratch,'payload.bin');
  await fs.writeFile(payload,good);
  execFileSync(process.execPath,[path.join(here,'node_modules/@tauri-apps/cli/tauri.js'),'signer','sign','-f',key,'-p','',payload],{cwd:here,stdio:'pipe',windowsHide:true,env:Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('TAURI_SIGNING_')))});
  const signature=(await fs.readFile(payload+'.sig','utf8')).trim();
  let mode='error';const hits=[];
  server=http.createServer((req,res)=>{
    hits.push(req.url);
    const origin='http://127.0.0.1:'+server.address().port;
    if(req.url==='/latest.json'){
      if(mode==='error'){res.writeHead(500);return res.end('down');}
      const version={none:'0.0.1',bad:'9.0.1',cut:'9.0.2',good:'9.0.3'}[mode];
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify({version,notes:'Check '+mode,pub_date:'2026-12-12T00:00:00Z',platforms:{'windows-x86_64':{signature,url:origin+'/'+mode+'.bin'}}}));
    }
    if(req.url==='/good.bin')return res.end(good);
    if(req.url==='/bad.bin')return res.end(Buffer.concat([good,Buffer.from('tampered')]));
    if(req.url==='/cut.bin'){res.writeHead(200,{'Content-Length':good.length});res.write(good.subarray(0,5000));return setTimeout(()=>req.socket.destroy(),100);}
    res.writeHead(404);res.end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const env={...process.env,RELAY_DATA_DIR:data,RELAY_DESKTOP_QUIET_CHECK:'1',RELAY_UPDATE_FEED:'http://127.0.0.1:'+server.address().port+'/latest.json',RELAY_UPDATE_AUTO:'0',RELAY_QUOTAS:'0'};
  for(const name of Object.keys(env))if(/^RELAY_(DESKTOP_HOST|SUPERVISED|APP_VERSION|PORT|INITIAL_PROJECT|APP_ROOT)$/.test(name))delete env[name];
  let output='';child=spawn(binary,[],{windowsHide:true,stdio:'pipe',env});
  child.stderr.on('data',b=>output+=b);child.stdout.on('data',b=>output+=b);
  const base=await until(async()=>{
    if(child.exitCode!==null)throw Error('The app exited (is another copy with this identity running?):\n'+output);
    if(!/"phase":"running"/.test(output))return null;
    return 'http://127.0.0.1:'+JSON.parse(await fs.readFile(path.join(data,'desktop.json'),'utf8')).port;
  },'native app');
  const token=(await(await fetch(base+'/api/desktop/state')).json()).token;
  const view=async body=>(await fetch(base+'/api/app-update',body?{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:JSON.stringify(body)}:undefined)).json();
  const settle=()=>until(async()=>{const v=await view();return ['checking','downloading'].includes(v.phase)?null:v;},'update settles');
  const round=async next=>{mode=next;await view({action:'check'});return settle();};
  const kept=()=>fs.readdir(path.join(data,'updates')).catch(()=>[]);

  const first=await view();
  check('The native app passes its version and offers updates',first.supported===true&&first.version==='0.2.0'&&first.phase==='idle');
  check('Nothing was requested before the first check',hits.length===0);
  let v=await round('error');
  check('An unavailable feed is an error and Relay stays as it is',v.phase==='idle'&&v.error?.during==='check'&&!v.found);
  v=await round('none');
  check('A feed with nothing newer reports up to date',v.phase==='idle'&&!v.error&&!v.found&&v.checkedAt>0);
  v=await round('bad');
  check('A download that does not match its signature is refused',v.phase==='available'&&v.found.version==='9.0.1'&&v.error?.during==='download');
  console.log('     reported: '+v.error.message);
  check('A refused download is not kept',(await kept()).length===0);
  check('A refused download cannot be installed',(await fetch(base+'/api/app-update',{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:JSON.stringify({action:'install',when:'now'})})).status===409);
  v=await round('cut');
  check('A download cut off midway is an error, not an update',v.phase==='available'&&v.found.version==='9.0.2'&&v.error?.during==='download'&&(await kept()).length===0);
  console.log('     reported: '+v.error.message);
  v=await round('good');
  check('A correctly signed download is accepted and ready',v.phase==='ready'&&v.found.version==='9.0.3'&&v.found.notes==='Check good'&&!v.error);
  const files=await kept();
  check('The verified installer is kept in the data folder',files.length===1&&files[0]==='Relay-Desktop_9.0.3_x64-setup.exe'&&(await fs.readFile(path.join(data,'updates',files[0]))).equals(good));
  check('The backend was not asked to close and is still serving',(await fetch(base+'/api/state')).status===200&&child.exitCode===null);
  await fs.mkdir(path.join(here,'evidence/ota'),{recursive:true});
  await fs.writeFile(path.join(here,'evidence/ota/native.json'),JSON.stringify({results,requests:hits},null,2));
}finally{
  if(child&&child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}
  if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
  await wait(500);
  await fs.rm(scratch,{recursive:true,force:true,maxRetries:20,retryDelay:200});
}
