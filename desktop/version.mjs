// The desktop app's version lives in desktop/app/tauri.conf.json. These helpers keep the other places
// in step with it and describe a release for the in-app updater. Pure functions; desktop/release.mjs runs them.
import {parseVersion,compareVersions,installerName} from '../src/platform/app-update.mjs';
export {parseVersion,compareVersions};
export const REPOSITORY='dimsmark/Relay';
// Tauri names the installer after the product; the published copy has no space (GitHub would rewrite it).
export const bundleName=version=>'Relay Desktop_'+version+'_x64-setup.exe';
export const assetName=installerName;

// A release must be a plain x.y.z above everything already published, or installed apps would not see it.
export function guardVersion(next,published=[]){
  const v=parseVersion(next);
  if(!v||v.pre||String(next).startsWith('v'))throw Error('Use a version like 0.2.0.');
  for(const old of published){
    if(!parseVersion(old))continue;
    if(compareVersions(next,old)<=0)throw Error('Version '+next+' is not above the published '+String(old).replace(/^v/,'')+'.');
  }
  return next;
}
// New text for the three files that carry the version. Throws when a file does not have the expected shape.
export function setVersion({conf,cargoToml,cargoLock},version){
  const swap=(text,pattern,label)=>{
    let hits=0;const out=text.replace(pattern,(_,before,after)=>{hits++;return before+version+after;});
    if(hits!==1)throw Error('Could not find the version in '+label+'.');
    return out;
  };
  return {
    conf:swap(conf,/("version"\s*:\s*")[^"]+(")/,'tauri.conf.json'),
    cargoToml:swap(cargoToml,/(\[package\]\r?\nname = "relay-desktop"\r?\nversion = ")[^"]+(")/,'Cargo.toml'),
    cargoLock:swap(cargoLock,/(name = "relay-desktop"\r?\nversion = ")[^"]+(")/,'Cargo.lock'),
  };
}
// The feed the installed app reads: latest.json attached to the newest GitHub release.
export function latestManifest({version,notes='',date=new Date(),signature}){
  if(!parseVersion(version))throw Error('Not a version: '+version);
  if(typeof signature!=='string'||!signature.trim())throw Error('The installer has no update signature.');
  return {version,notes,pub_date:new Date(date).toISOString(),
    platforms:{'windows-x86_64':{signature:signature.trim(),url:'https://github.com/'+REPOSITORY+'/releases/download/v'+version+'/'+assetName(version)}}};
}
