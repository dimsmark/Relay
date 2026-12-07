import {existsSync, statSync, readFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn, execFile} from 'node:child_process';

const ids=['codex','claude'];
let savedPaths=()=>({});
export function configureAgentPaths(read){savedPaths=read;}
export function validateAgentPath(agent,value){
  if(!ids.includes(agent))throw Error('Choose Codex or Claude Code.');
  if(typeof value!=='string'||value.length>4096||/[\x00-\x1f]/.test(value))throw Error('Enter an absolute program path.');
  const file=value.trim();
  if(file&&!path.isAbsolute(file))throw Error('Enter an absolute program path, without arguments.');
  if(file&&!program(file))throw Error('Program not found or unsupported. Choose an executable or a supported npm .cmd shim.');
  return file;
}
function program(file){
  try{
    if(!statSync(file).isFile())return null;
    if(process.platform==='win32'&&file.toLowerCase().endsWith('.cmd')){
      const script=readFileSync(file,'utf8').match(/"%~?dp0%?\\?([^"%]+?\.(?:js|mjs|cjs))"/i)?.[1];
      if(!script)return null;
      const target=path.resolve(path.dirname(file),script);
      if(!existsSync(target)||!statSync(target).isFile())return null;
      return {path:file,file:process.execPath,args:[target]};
    }
    if(process.platform==='win32'&&!file.toLowerCase().endsWith('.exe'))return null;
    return {path:file,file,args:[]};
  }catch{return null;}
}
export function command(name,{env=process.env,paths=savedPaths()}={}){
  // An invalid saved choice must never silently launch a different installation.
  if(ids.includes(name)&&paths?.[name])return program(paths[name]);
  const directories=(env.PATH||env.Path||'').split(path.delimiter);
  if(ids.includes(name)){
    directories.push(path.join(env.USERPROFILE||env.HOME||os.homedir(),'.local','bin'));
    if(env.APPDATA)directories.push(path.join(env.APPDATA,'npm'));
    if(env.LOCALAPPDATA)directories.push(path.join(env.LOCALAPPDATA,'Microsoft','WinGet','Links'));
  }
  for(const directory of new Set(directories)){
    const base=directory.replace(/^"|"$/g,'');
    if(!path.isAbsolute(base))continue;
    for(const file of process.platform==='win32'?[name+'.exe',name+'.cmd']:[name]){
      const found=program(path.join(base,file));if(found)return found;
    }
  }
  return null;
}
export const agentInventory=()=>ids.map(agent=>({agent,savedPath:savedPaths()?.[agent]||'',path:command(agent)?.path||null}));

// Never return raw auth output: it can include email addresses, account IDs or keys.
export function authState(agent,result){
  if(result.timeout)return 'timeout';
  if(result.error)return 'error';
  const text=result.stdout+'\n'+result.stderr;
  if(/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|ETIMEDOUT|network error|network is unreachable|offline/i.test(text))return 'offline';
  if(agent==='claude'){
    try{const data=JSON.parse(result.stdout);if(data.loggedIn===true&&result.code===0)return 'ready';if(data.loggedIn===false)return 'signin';}catch{}
  }else{
    if(/not logged in|not signed in/i.test(text))return 'signin';
    if(result.code===0&&/(?:^|\n)\s*logged in\b/i.test(text))return 'ready';
  }
  return result.code===0?'unknown':'error';
}
export function probe(bin,args,{timeout=10000}={}){
  return new Promise(resolve=>{
    let stdout='',stderr='',error=false,timedOut=false;
    const child=spawn(bin.file,[...bin.args,...args],{cwd:os.homedir(),windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
    const kill=()=>{
      if(!child.pid)return;
      if(process.platform==='win32')execFile(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>child.kill());
      else child.kill('SIGKILL');
    };
    const timer=setTimeout(()=>{timedOut=true;kill();},timeout);
    for(const [stream,key] of [[child.stdout,'out'],[child.stderr,'err']])stream.on('data',chunk=>{
      if(key==='out')stdout=(stdout+chunk).slice(0,65537);else stderr=(stderr+chunk).slice(0,65537);
      if(stdout.length+stderr.length>65536){error=true;kill();}
    });
    child.on('error',()=>{error=true;});
    child.on('close',code=>{clearTimeout(timer);resolve({code,stdout,stderr,error,timeout:timedOut});});
  });
}
const fixes={ready:'Sign-in detected locally. Model access, network access and project tools are not verified.',signin:'Sign in using the agent’s own terminal, then check again.',missing:'Install the CLI from its official documentation, or enter its full program path.',error:'The program check failed. Verify the selected CLI works in a terminal.',unknown:'This CLI did not return a recognized sign-in status. Check it in a terminal.',offline:'The check reported a network failure. Reconnect and check again.',timeout:'The program check timed out. Check the CLI in a terminal and retry.'};
export async function checkAgent(agent,{run=probe,resolve=command}={}){
  if(!ids.includes(agent))throw Error('Unknown agent.');
  const bin=resolve(agent),base={agent,path:bin?.path||null,version:null};
  const finish=status=>({...base,status,fix:fixes[status]});
  if(!bin)return finish('missing');
  const version=await run(bin,['--version']);
  if(version.timeout)return finish('timeout');
  if(version.error||version.code!==0)return finish(authState(agent,version)==='offline'?'offline':'error');
  base.version=(version.stdout+' '+version.stderr).match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0]||null;
  if(!base.version)return finish('unknown');
  return finish(authState(agent,await run(bin,agent==='codex'?['login','status']:['auth','status'])));
}
