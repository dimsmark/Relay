// Disposable, frozen Relay source; never uses the live database or port 4317.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
export const source=path.resolve(import.meta.dirname,'..');
export const delay=ms=>new Promise(r=>setTimeout(r,ms));
export async function until(fn,timeout=30000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const result=await fn();if(result)return result;await delay(100);}
  throw Error('Timed out waiting for disposable runtime');
}
export function stop(child){
  if(!child?.pid||child.exitCode!==null)return;
  if(process.platform==='win32'){try{execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});}catch{}}
  else child.kill('SIGTERM');
}
export async function prepareRuntime(prefix='relay-context-'){
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),prefix)),root=path.join(scratch,'app'),hashes={};
  await fs.mkdir(root);
  for(const file of await fs.readdir(source))if(file.endsWith('.mjs')||file==='package.json')await fs.copyFile(path.join(source,file),path.join(root,file));
  for(const folder of ['src','public','integrations','checks']){
    try{await fs.cp(path.join(source,folder),path.join(root,folder),{recursive:true});}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  async function hash(dir){for(const entry of await fs.readdir(path.join(root,dir),{withFileTypes:true})){
    const rel=path.posix.join(dir,entry.name);
    if(entry.isDirectory())await hash(rel);else hashes[rel]=createHash('sha256').update(await fs.readFile(path.join(root,rel))).digest('hex');
  }}
  await hash('');return {root,scratch,hashes};
}
export async function startServer(root,data){
  const env={...process.env,RELAY_PORT:'0',RELAY_DATA_DIR:data};
  for(const key of ['STUDIO_WIDGET_PORT','RELAY_DESKTOP_HOST','RELAY_SUPERVISED','RELAY_RESTARTING'])delete env[key];
  const child=spawn(process.execPath,['server.mjs'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let log='';child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);child.on('error',e=>log+=e.message);
  try{
    const base=await until(()=>{if(child.exitCode!==null)throw Error(log);return log.match(/Relay studio is running at (http:\/\/127\.0\.0\.1:\d+)/)?.[1];});
    if(new URL(base).port==='4317')throw Error('Refusing the live Relay port');
    return {child,base,log:()=>log};
  }catch(e){stop(child);throw e;}
}
export async function openBrowser(scratch){
  const profile=path.join(scratch,'chrome');
  const child=spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-background-networking','about:blank'],{windowsHide:true,stdio:'ignore'});
  let launchError;child.on('error',e=>{launchError=e;});let ws;
  try{
    const port=await until(async()=>{if(launchError)throw launchError;return fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8').then(s=>Number(s.split('\n')[0])).catch(()=>null);});
    const tab=await(await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
    ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
    let seq=0;const pending=new Map(),errors=[];
    ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails);};
    const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},20000);pending.set(id,m=>{clearTimeout(timer);m.error?reject(Error(JSON.stringify(m.error))):resolve(m.result);});ws.send(JSON.stringify({id,method,params}));});
    const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
    await cdp('Runtime.enable');await cdp('Page.enable');
    return {cdp,ev,errors,close:()=>{ws.close();stop(child);}};
  }catch(e){ws?.close();stop(child);throw e;}
}
