// Application updates for the installed desktop app (Settings → Updates).
// The native host checks the signed release feed, downloads and installs; this module decides when, and
// makes the installation safe: wait for agents (or not), let the page save drafts, back up the database,
// record the pending update, then hand over to the host. The browser version never loads an updater.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync,backup} from 'node:sqlite';

export const PENDING_FILE='update-pending.json', LAST_FILE='update-last.json', INSTALL_ERROR_FILE='update-install-error.txt';
export const installerName=version=>'Relay-Desktop_'+version+'_x64-setup.exe';

// 1.2.3 with an optional -prerelease; build metadata is ignored. Returns null when it is not a version.
export function parseVersion(text){
  const m=/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(text??'').trim());
  return m?{major:+m[1],minor:+m[2],patch:+m[3],pre:m[4]||''}:null;
}
// Negative when a is older than b. A prerelease is older than its release.
export function compareVersions(a,b){
  const x=parseVersion(a),y=parseVersion(b);
  if(!x||!y)throw Error('Not a version: '+(x?b:a));
  for(const key of ['major','minor','patch'])if(x[key]!==y[key])return x[key]-y[key];
  if(x.pre===y.pre)return 0;
  if(!x.pre)return 1;
  if(!y.pre)return -1;
  return x.pre<y.pre?-1:1;
}

const stamp=at=>{const d=new Date(at),p=n=>String(n).padStart(2,'0');return d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+'-'+p(d.getHours())+p(d.getMinutes())+p(d.getSeconds());};
const readJson=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};
function writeJson(file,value){
  const temp=file+'.tmp',fd=fs.openSync(temp,'w');
  try{fs.writeFileSync(fd,JSON.stringify(value,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temp,file);
}
const sha256File=file=>new Promise((resolve,reject)=>{
  const hash=createHash('sha256');
  fs.createReadStream(file).on('data',chunk=>hash.update(chunk)).on('error',reject).on('end',()=>resolve(hash.digest('hex')));
});

// A consistent copy through SQLite's backup interface, from a second read-only connection.
export async function backupDatabase(file,dest){
  if(fs.existsSync(dest))throw Error('A backup with this name already exists.');
  const db=new DatabaseSync(file,{readOnly:true});
  try{await backup(db,dest);}finally{db.close();}
  const copy=new DatabaseSync(dest,{readOnly:true});
  let result;
  try{result=Object.values(copy.prepare('PRAGMA integrity_check').get())[0];}finally{copy.close();}
  if(result!=='ok'){fs.rmSync(dest,{force:true});throw Error('The database backup did not pass its integrity check.');}
  return dest;
}

// What the previous run left behind: the outcome of an installation, and installers no longer needed.
// Call once the database has opened, so a workspace that cannot start keeps its pending record for the
// host's recovery screen.
export function settleUpdate(dataDir,version,now=Date.now()){
  const pendingFile=path.join(dataDir,PENDING_FILE),errorFile=path.join(dataDir,INSTALL_ERROR_FILE);
  const pending=readJson(pendingFile);
  let installError=null;
  try{installError=fs.readFileSync(errorFile,'utf8').trim().slice(0,500)||null;}catch{}
  if(pending&&typeof pending.to==='string'){
    const updated=pending.to===version;
    writeJson(path.join(dataDir,LAST_FILE),{from:pending.from,to:pending.to,startedAt:pending.at,finishedAt:now,
      result:updated?'updated':'not-applied',backup:pending.backup||null,restored:pending.restored===true,
      ...(updated||!installError?{}:{error:installError})});
  }
  fs.rmSync(pendingFile,{force:true});fs.rmSync(errorFile,{force:true});
  // Keep only this version's installer: after the next update it is the way back.
  const folder=path.join(dataDir,'updates');
  try{
    for(const name of fs.readdirSync(folder))
      if(name!==installerName(version)&&/^Relay-Desktop_.*-setup\.exe(?:\.tmp)?$/.test(name))fs.rmSync(path.join(folder,name),{force:true});
  }catch{}
  return readJson(path.join(dataDir,LAST_FILE));
}

// host(action,onProgress): the native updater ('check' | 'download' | 'install').
// busy(): {running,queued}. hold.set(bool) controls an update-owned pause, independent of the user's pause.
export function createAppUpdate({host,version,dataDir,busy,hold,auto=()=>true,now=Date.now,
  tickMs=1000,flushWaitMs=90000,firstCheckMs=30000,checkEveryMs=6*60*60*1000,backupTo=backupDatabase}){
  let phase='idle',found=null,progress=null,checkedAt=null,error=null,when=null,flushBy=null,heldByUpdate=false;
  let last=readJson(path.join(dataDir,LAST_FILE)),ticker=null,schedule=null,stopped=false;
  const fail=(message,during)=>{error={message:String(message||'The update failed.').slice(0,500),during,at:now()};};
  function releaseHold(){if(heldByUpdate){heldByUpdate=false;hold.set(false);}}
  function takeHold(){if(!heldByUpdate){heldByUpdate=true;hold.set(true);}}
  function requireSafeHandover(){
    if(!heldByUpdate)throw Error('The update pause is no longer active. Try again.');
    const b=busy();
    if(when==='idle'&&b.running+b.queued>0)throw Error('New work arrived while preparing the update. Let it finish, then try again.');
  }
  function stopTicker(){clearInterval(ticker);ticker=null;}

  async function check(){
    if(phase!=='idle'&&phase!=='available'&&phase!=='ready')return view();
    const before=phase;phase='checking';error=null;
    try{
      const result=await host('check');
      checkedAt=now();
      if(result?.available&&parseVersion(result.version)){
        found={version:result.version,notes:typeof result.notes==='string'?result.notes.slice(0,20000):'',date:Number.isFinite(result.date)?result.date*1000:null};
        phase=result.downloaded?'ready':'available';
      }else{found=null;phase='idle';}
    }catch(e){fail(e.message,'check');phase=before==='ready'?'ready':before==='available'?'available':'idle';}
    return view();
  }
  async function download(){
    if(phase!=='available')return view();
    phase='downloading';progress={downloaded:0,total:null};error=null;
    try{
      await host('download',p=>{progress={downloaded:Number(p.downloaded)||0,total:Number.isFinite(p.total)?p.total:null};});
      phase='ready';
    }catch(e){fail(e.message,'download');phase='available';}
    progress=null;
    return view();
  }
  // Automatic rounds: look, and fetch what was found, so installing later needs no waiting.
  async function round(){
    if(stopped||!auto())return;
    await check();
    if(phase==='available'&&!error)await download();
  }

  // when: 'now' holds new starts at once and does not wait for running agents;
  //       'idle' lets running and queued work finish first, then holds.
  function install(mode){
    if(phase!=='ready')throw Error(phase==='waiting'||phase==='flush'||phase==='installing'?'The update is already being installed.':'Download the update first.');
    if(mode!=='now'&&mode!=='idle')throw Error('Choose when to install.');
    when=mode;error=null;phase='waiting';
    if(mode==='now')takeHold();
    ticker=setInterval(()=>{tick().catch(e=>abort(e.message));},tickMs);ticker.unref?.();
    tick().catch(e=>abort(e.message));
    return view();
  }
  function abort(message){
    stopTicker();releaseHold();
    if(message)fail(message,'install');
    phase='ready';when=null;flushBy=null;
  }
  async function tick(){
    if(phase==='waiting'){
      const b=busy();
      if(when==='idle'&&b.running+b.queued>0)return;
      // Same synchronous step as the idle check: nothing can start in between.
      takeHold();
      phase='flush';flushBy=now()+flushWaitMs;
    }else if(phase==='flush'&&now()>=flushBy){
      abort('Relay was not updated because draft saving was not confirmed. Open the workspace and try again.');
    }
  }
  // The page reports that its drafts are saved (or could not be).
  async function flushed(ok,message){
    if(phase!=='flush')return view();
    if(ok!==true){abort('Relay was not updated because drafts could not be saved'+(message?': '+String(message).slice(0,200):'.')+' Try again when the draft message clears.');return view();}
    await proceed(true);
    return view();
  }
  async function proceed(draftsSaved){
    if(phase!=='flush')return;
    phase='installing';stopTicker();
    const pendingFile=path.join(dataDir,PENDING_FILE);
    try{
      requireSafeHandover();
      const at=now(),dest=path.join(dataDir,'relay.sqlite.before-update-'+stamp(at));
      await backupTo(path.join(dataDir,'relay.sqlite'),dest);
      const kept=path.join(dataDir,'updates',installerName(version));
      const installer=fs.existsSync(kept)?{file:path.basename(kept),sha256:await sha256File(kept)}:null;
      // Backup and hashing yield to requests. Recheck immediately before the synchronous handover.
      requireSafeHandover();
      writeJson(pendingFile,{from:version,to:found.version,at,backup:path.basename(dest),installer,draftsSaved});
      // The host now stops this backend, runs the installer and reopens Relay.
      await host('install');
    }catch(e){
      fs.rmSync(pendingFile,{force:true});
      phase='flush';abort('Relay was not updated: '+e.message);
    }
  }
  function cancel(){
    if(phase==='waiting'||phase==='flush')abort(null);
    return view();
  }

  const summary=()=>({phase,version:found?.version||null,when});
  function view(){
    return {supported:true,version,phase,found,progress,checkedAt,error,last,when,flushBy,auto:auto(),busy:busy()};
  }
  function start(){
    if(schedule||stopped)return;
    const first=setTimeout(()=>{round().catch(()=>{});},firstCheckMs);first.unref?.();
    schedule=setInterval(()=>{round().catch(()=>{});},checkEveryMs);schedule.unref?.();
  }
  function stop(){stopped=true;clearInterval(schedule);stopTicker();}
  return {check,download,install,cancel,flushed,view,summary,start,stop,round,setLast:value=>{last=value;}};
}
