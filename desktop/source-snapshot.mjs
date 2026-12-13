// Archive the exact application/build inputs without local data, credentials, evidence or handoff notes.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'..'),version=process.argv[2];
if(!/^\d+\.\d+\.\d+$/.test(version||''))throw Error('Version required.');
const out=path.join(root,'desktop/app/target/release/bundle/ota',version);
const manifest=JSON.parse(fs.readFileSync(path.join(root,'desktop/resources/manifest.json'),'utf8'));
const files=new Set(manifest.files.filter(f=>f.path.startsWith('app/')).map(f=>f.path.slice(4)));
const all=execFileSync('git',['ls-files','--cached','--others','--exclude-standard'],{cwd:root,encoding:'utf8'}).trim().split(/\r?\n/);
for(const file of all){
  if(/^desktop\/(?:src\/|shell\/|app\/(?:src\/|icons\/|capabilities\/|build\.rs$|Cargo\.(?:toml|lock)$|tauri\.conf\.json$)|Cargo\.(?:toml|lock)$|package(?:-lock)?\.json$|runtime\.json$|webview.*\.json$|[^/]+\.(?:mjs|ps1)$)/.test(file))files.add(file);
}
const list=[...files].sort();
const hashes=list.map(file=>({path:file,sha256:createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex')}));
fs.writeFileSync(path.join(out,'source-manifest.json'),JSON.stringify({version,baseCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),workingTree:true,files:hashes},null,2));
const input=path.join(out,'source-files.txt');fs.writeFileSync(input,list.join('\n')+'\n');
execFileSync('tar.exe',['-a','-cf',path.join(out,'Relay-Source_'+version+'.zip'),'-T',input],{cwd:root,windowsHide:true});
console.log('Archived '+list.length+' source files for '+version+'.');
