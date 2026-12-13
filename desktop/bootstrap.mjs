// The Rust host assigns this process to its Windows Job Object BEFORE sending start.
// Do not import the backend or launch any processes before that handshake.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const pending=new Map();
process.relayOpenApplication=request=>new Promise((resolve,reject)=>{
  const id=randomUUID(),timer=setTimeout(()=>{pending.delete(id);reject(Error('Application launch timed out.'));},10000);
  pending.set(id,{resolve,reject,timer});
  console.log('RELAY_DESKTOP_OPEN '+JSON.stringify({...request,id}));
});
// A native folder dialog shown by the host. No timeout: the user may take as long as they like.
// Resolves with the chosen folder, or null when the dialog was cancelled.
process.relayChooseFolder=()=>new Promise((resolve,reject)=>{
  const id=randomUUID();
  pending.set(id,{resolve,reject});
  console.log('RELAY_DESKTOP_FOLDER '+JSON.stringify({id}));
});
// Application updates are checked, downloaded and installed by the host; the page never gets native access.
// Present only when the installed app passed its version (a development host does not).
if(process.env.RELAY_APP_VERSION)process.relayUpdater=(action,onProgress)=>new Promise((resolve,reject)=>{
  const id=randomUUID();
  pending.set(id,{resolve,reject,onProgress});
  console.log('RELAY_DESKTOP_UPDATE '+JSON.stringify({id,action}));
});

let started = false;
const input = createInterface({input: process.stdin, crlfDelay: Infinity});
const deadline = setTimeout(() => process.exit(1), 10000);
input.on('line', line => {
  if (line === 'start' && !started) {
    started = true;
    clearTimeout(deadline);
    process.env.RELAY_DESKTOP_HOST = '1';
    process.env.RELAY_SUPERVISED = '1';
    process.once('relay:ready', info => {
      console.log('RELAY_DESKTOP_READY ' + JSON.stringify({protocol: 1, pid: process.pid, ...info}));
    });
    import(pathToFileURL(path.join(process.env.RELAY_APP_ROOT, 'server.mjs')).href)
      .catch(error => { console.error(error); process.exit(1); });
  } else if(line.startsWith('RELAY_DESKTOP_OPEN_RESULT ')){
    const result=JSON.parse(line.slice('RELAY_DESKTOP_OPEN_RESULT '.length)),entry=pending.get(result.id);
    if(entry){pending.delete(result.id);clearTimeout(entry.timer);result.error?entry.reject(Error(result.error)):entry.resolve({pid:result.pid});}
  } else if(line.startsWith('RELAY_DESKTOP_FOLDER_RESULT ')){
    const result=JSON.parse(line.slice('RELAY_DESKTOP_FOLDER_RESULT '.length)),entry=pending.get(result.id);
    if(entry){pending.delete(result.id);result.error?entry.reject(Error(result.error)):entry.resolve(typeof result.folder==='string'?result.folder:null);}
  } else if(line.startsWith('RELAY_DESKTOP_UPDATE_PROGRESS ')){
    const result=JSON.parse(line.slice('RELAY_DESKTOP_UPDATE_PROGRESS '.length));
    try{pending.get(result.id)?.onProgress?.(result);}catch{}
  } else if(line.startsWith('RELAY_DESKTOP_UPDATE_RESULT ')){
    const result=JSON.parse(line.slice('RELAY_DESKTOP_UPDATE_RESULT '.length)),entry=pending.get(result.id);
    if(entry){pending.delete(result.id);result.error?entry.reject(Error(result.error)):entry.resolve(result.result??null);}
  } else if (line === 'shutdown') {
    // The host also enforces a deadline and kills the owned job if graceful exit stalls.
    if (process.listenerCount('SIGTERM')) process.emit('SIGTERM');
    else process.exit(0);
  } else {
    console.error('Invalid desktop host command.');
    process.exit(1);
  }
});
input.on('close', () => {
  if (process.listenerCount('SIGTERM')) process.emit('SIGTERM');
  else process.exit(0);
});
