import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const here=import.meta.dirname,pin=JSON.parse(await fs.readFile(path.join(here,'webview-runtime.json'),'utf8'));
const file=path.join(process.env.LOCALAPPDATA,'tauri',pin.cachePath);
let bytes=await fs.readFile(file).catch(()=>null);
if(!bytes){
  const response=await fetch(pin.url,{signal:AbortSignal.timeout(180000)});if(!response.ok)throw Error('Pinned WebView2 installer download failed.');
  bytes=Buffer.from(await response.arrayBuffer());
  if(createHash('sha256').update(bytes).digest('hex')!==pin.sha256)throw Error('WebView2 download checksum mismatch.');
  await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);
}
if(createHash('sha256').update(bytes).digest('hex')!==pin.sha256)throw Error('Cached WebView2 installer differs from the reviewed pin.');
const signature=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(here,'verify-signature.ps1'),'-Path',file],{encoding:'utf8',windowsHide:true,env:Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='psmodulepath'))}));
if(signature.status!=='Valid'||!signature.subject.includes('O=Microsoft Corporation,'))throw Error('WebView2 Microsoft signature is not valid.');
if(process.argv.includes('--installer')){
  const nsi=await fs.readFile(path.join(here,'app/target/release/nsis/x64/installer.nsi'),'utf8');
  const included=nsi.match(/!define WEBVIEW2INSTALLERPATH "([^"]+)"/)?.[1];
  if(!included||path.resolve(included).toLowerCase()!==path.resolve(file).toLowerCase())throw Error('Tauri selected a different WebView2 installer. Review and update the pin before distribution.');
}
console.log('WebView2 SHA-256 and Microsoft signature verified'+(process.argv.includes('--installer')?'; generated installer uses pinned file.':'.'));
