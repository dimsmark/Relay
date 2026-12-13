// A signed build requires an existing signing identity, never a generated self-signed substitute.
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
const here=import.meta.dirname,signed=process.argv.includes('--signed');
let overlay;
if(signed){
  const certificateThumbprint=process.env.RELAY_SIGN_THUMBPRINT,timestampUrl=process.env.RELAY_SIGN_TIMESTAMP;
  if(!/^[a-fA-F0-9]{40}$/.test(certificateThumbprint||'')||!/^https?:\/\//.test(timestampUrl||''))throw Error('Set RELAY_SIGN_THUMBPRINT and RELAY_SIGN_TIMESTAMP for your installed code-signing identity. No installer was built.');
  overlay={bundle:{windows:{certificateThumbprint,timestampUrl,digestAlgorithm:'sha256',tsp:true}}};
}
// Every installer is signed for the in-app updater (separate from Windows code signing). The private key
// stays outside the repository: TAURI_SIGNING_PRIVATE_KEY, or the file made by `tauri signer generate`.
const env={...process.env};
if(!env.TAURI_SIGNING_PRIVATE_KEY){
  const keyFile=env.TAURI_SIGNING_PRIVATE_KEY_PATH||path.join(os.homedir(),'.tauri','relay-updater.key');
  if(!fs.existsSync(keyFile))throw Error('The update signing key was not found at '+keyFile+'. Restore it from your backup; a new key cannot update installed copies. No installer was built.');
  env.TAURI_SIGNING_PRIVATE_KEY=fs.readFileSync(keyFile,'utf8').trim();
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD??='';
}
function run(file,args){const r=spawnSync(file,args,{cwd:here,stdio:'inherit',windowsHide:true,env});if(r.error)throw r.error;if(r.status!==0)process.exit(r.status||1);}
run(process.execPath,['notices.mjs']);
run(process.execPath,['stage.mjs']);
run(process.execPath,['webview-check.mjs']);
run(process.execPath,[path.join(here,'node_modules/@tauri-apps/cli/tauri.js'),'build','--config','app/tauri.conf.json',...(overlay?['--config',JSON.stringify(overlay)]:[]),'--','--locked']);
run(process.execPath,['package-check.mjs']);
run(process.execPath,['webview-check.mjs','--installer']);
if(signed)run(process.execPath,['release-check.mjs','--signature-only']);
