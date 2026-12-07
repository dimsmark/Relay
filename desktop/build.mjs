// A signed build requires an existing signing identity, never a generated self-signed substitute.
import {spawnSync} from 'node:child_process';
import path from 'node:path';
const here=import.meta.dirname,signed=process.argv.includes('--signed');
let overlay;
if(signed){
  const certificateThumbprint=process.env.RELAY_SIGN_THUMBPRINT,timestampUrl=process.env.RELAY_SIGN_TIMESTAMP;
  if(!/^[a-fA-F0-9]{40}$/.test(certificateThumbprint||'')||!/^https?:\/\//.test(timestampUrl||''))throw Error('Set RELAY_SIGN_THUMBPRINT and RELAY_SIGN_TIMESTAMP for your installed code-signing identity. No installer was built.');
  overlay={bundle:{windows:{certificateThumbprint,timestampUrl,digestAlgorithm:'sha256',tsp:true}}};
}
function run(file,args){const r=spawnSync(file,args,{cwd:here,stdio:'inherit',windowsHide:true});if(r.error)throw r.error;if(r.status!==0)process.exit(r.status||1);}
run(process.execPath,['notices.mjs']);
run(process.execPath,['stage.mjs']);
run(process.execPath,['webview-check.mjs']);
run(process.execPath,[path.join(here,'node_modules/@tauri-apps/cli/tauri.js'),'build','--config','app/tauri.conf.json',...(overlay?['--config',JSON.stringify(overlay)]:[]),'--','--locked']);
run(process.execPath,['package-check.mjs']);
run(process.execPath,['webview-check.mjs','--installer']);
if(signed)run(process.execPath,['release-check.mjs','--signature-only']);
