import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const here=import.meta.dirname,{version}=JSON.parse(await fs.readFile(path.join(here,'app/tauri.conf.json'),'utf8'));
const artifact=path.join(here,'app/target/release/bundle/nsis/Relay Desktop_'+version+'_x64-setup.exe');
for(const file of [path.join(here,'app/target/release/relay-desktop.exe'),artifact]){
  const result=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(here,'verify-signature.ps1'),'-Path',file],{encoding:'utf8',windowsHide:true,env:Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='psmodulepath'))}));
  if(result.status!=='Valid')throw Error(path.basename(file)+' is not validly signed. This is a prototype, not a release.');
  if(process.env.RELAY_SIGN_THUMBPRINT&&result.thumbprint.toLowerCase()!==process.env.RELAY_SIGN_THUMBPRINT.toLowerCase())throw Error('Unexpected signing identity.');
}
if(!process.argv.includes('--signature-only')){
  const acceptance=JSON.parse(await fs.readFile(path.join(here,'acceptance.json'),'utf8'));
  const sha=createHash('sha256').update(await fs.readFile(artifact)).digest('hex');
  if(acceptance.artifactSha256!==sha)throw Error('Acceptance does not cover this exact installer.');
  const required=['nativeWindowKeyboardFolderPicker','realAgentInstallSignInCancel','realAgentWorkSteeringShutdown','cleanWindowsOfflineInstall','upgradeAndUninstallPreserveData','idleNetworkCapture','realPhoneAlerts','distributionNoticeReview'];
  const pending=required.filter(key=>acceptance.checks?.[key]!=='passed');
  if(pending.length)throw Error('Acceptance incomplete: '+pending.join(', '));
}
console.log('Release checks passed.');
