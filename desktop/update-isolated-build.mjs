// Build the real upgrade pair under a separate application and executable identity.
// Uses the installed WebView2 runtime and no compression to keep this local test fast.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
const here=import.meta.dirname;
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('RELAY_')&&k!=='TAURI_CONFIG'));
env.TAURI_SIGNING_PRIVATE_KEY=fs.readFileSync(path.join(os.homedir(),'.tauri/relay-updater.key'),'utf8').trim();
env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD='';
for(const version of ['0.2.0','0.2.1']){
  const overlay={version,productName:'Relay OTA Check',identifier:'local.relay.desktop.ota-check',mainBinaryName:'relay-ota-check',
    bundle:{windows:{webviewInstallMode:{type:'downloadBootstrapper',silent:true},nsis:{compression:'none'}}}};
  const result=spawnSync(process.execPath,[path.join(here,'node_modules/@tauri-apps/cli/tauri.js'),'build','--config','app/tauri.conf.json','--config',JSON.stringify(overlay),'--','--locked'],{cwd:here,env,windowsHide:true,stdio:'inherit'});
  if(result.status!==0)throw Error('Isolated build failed: '+version);
  const source=path.join(here,'app/target/release/bundle/nsis/Relay OTA Check_'+version+'_x64-setup.exe');
  const out=path.join(here,'evidence/ota/isolated-artifacts');fs.mkdirSync(out,{recursive:true});
  for(const suffix of ['', '.sig'])fs.copyFileSync(source+suffix,path.join(out,version+'.exe'+suffix));
}
