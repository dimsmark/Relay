// Prepares one desktop release for the in-app updater:
//   node desktop/release.mjs <version> [--notes <file>] [--published <v,v,...>] [--skip-build]
// Sets the version, builds and signs the installer (desktop/build.mjs), then writes a folder holding the
// installer, its signature and latest.json. It does not publish: it prints the command that does.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {guardVersion,setVersion,latestManifest,bundleName,assetName,REPOSITORY} from './version.mjs';
const here=import.meta.dirname,args=process.argv.slice(2);
const option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1];};
const version=args[0];
if(!version||version.startsWith('--')){console.error('Usage: node desktop/release.mjs <version> [--notes <file>] [--published <v,v,...>] [--skip-build]');process.exit(2);}
// Published versions: named on the command line, or read from GitHub with the gh tool.
let published=option('--published')?.split(',').filter(Boolean);
if(!published){
  try{published=JSON.parse(execFileSync('gh',['release','list','--repo',REPOSITORY,'--exclude-drafts','--json','tagName','--limit','100'],{encoding:'utf8',windowsHide:true})).map(r=>r.tagName);}
  catch{console.error('Could not read the published releases with gh. Sign in to gh, or name them: --published 0.1.2');process.exit(1);}
}
process.on('uncaughtException',error=>{console.error(error.message);process.exit(1);});
guardVersion(version,published);
const files={conf:path.join(here,'app/tauri.conf.json'),cargoToml:path.join(here,'app/Cargo.toml'),cargoLock:path.join(here,'app/Cargo.lock')};
const next=setVersion(Object.fromEntries(Object.entries(files).map(([key,file])=>[key,fs.readFileSync(file,'utf8')])),version);
for(const [key,file] of Object.entries(files))fs.writeFileSync(file,next[key]);
console.log('Version set to '+version+'.');
if(!args.includes('--skip-build')){
  const built=spawnSync(process.execPath,[path.join(here,'build.mjs')],{cwd:here,stdio:'inherit',windowsHide:true});
  if(built.status!==0)process.exit(built.status||1);
}
const bundle=path.join(here,'app/target/release/bundle/nsis'),installer=path.join(bundle,bundleName(version));
if(!fs.existsSync(installer)||!fs.existsSync(installer+'.sig'))throw Error('The signed installer for '+version+' was not built: '+installer);
if(fs.statSync(installer+'.sig').mtimeMs<fs.statSync(installer).mtimeMs-60000)throw Error('The signature is older than the installer. Build again.');
const notesFile=option('--notes'),notes=notesFile?fs.readFileSync(notesFile,'utf8').trim():'';
const out=path.join(here,'app/target/release/bundle/ota',version);
fs.rmSync(out,{recursive:true,force:true});fs.mkdirSync(out,{recursive:true});
fs.copyFileSync(installer,path.join(out,assetName(version)));
const signature=fs.readFileSync(installer+'.sig','utf8');
fs.writeFileSync(path.join(out,assetName(version)+'.sig'),signature);
fs.writeFileSync(path.join(out,'latest.json'),JSON.stringify(latestManifest({version,notes,signature}),null,2)+'\n');
const sha=createHash('sha256').update(fs.readFileSync(installer)).digest('hex');
console.log('Release folder: '+out+'\nInstaller sha256: '+sha+'\n\nTo publish (public, and the installed apps will then offer it):\n  gh release create v'+version+' --repo '+REPOSITORY+' --title "Relay Desktop '+version+'" '+(notesFile?'--notes-file "'+notesFile+'" ':'--notes "" ')
  +'"'+path.join(out,assetName(version))+'" "'+path.join(out,assetName(version)+'.sig')+'" "'+path.join(out,'latest.json')+'"');
