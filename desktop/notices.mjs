// Produce a traceable dependency inventory and license texts from the locked Cargo tree.
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const here=import.meta.dirname;
const metadata=JSON.parse(execFileSync('cargo',['metadata','--locked','--format-version','1','--filter-platform','x86_64-pc-windows-msvc','--manifest-path',path.join(here,'app/Cargo.toml')],{encoding:'utf8',windowsHide:true,maxBuffer:20*1024*1024}));
const cache=path.join(here,'cache/licenses');await fs.mkdir(cache,{recursive:true});
const inventory=[],texts=[],missing=[];
for(const pkg of metadata.packages.filter(p=>p.source).sort((a,b)=>(a.name+a.version).localeCompare(b.name+b.version))){
  const directory=path.dirname(pkg.manifest_path),files=(await fs.readdir(directory)).filter(n=>/^(LICENSE|LICENCE|COPYING|NOTICE|UNLICENSE)(?:$|[-_.])/i.test(n));
  const licenses=[];
  for(const name of files){const file=path.join(directory,name);if((await fs.stat(file)).isFile())licenses.push({name,text:await fs.readFile(file,'utf8'),source:'Cargo package'});}
  if(!licenses.length&&pkg.repository?.startsWith('https://github.com/')){
    // Several upstream workspaces omit root licenses from their published crate.
    // Fetch from the exact recorded source revision, never the moving default branch.
    const vcs=JSON.parse(await fs.readFile(path.join(directory,'.cargo_vcs_info.json'),'utf8'));
    const revision=vcs.git.sha1,repo=pkg.repository.replace(/\/$/,'').replace(/\.git$/,'');
    for(const name of ['LICENSE','LICENSE-MIT','LICENSE-APACHE','LICENSE.md','COPYING','LICENSE_MIT','LICENSE_APACHE-2.0']){
      const url=repo.replace('https://github.com/','https://raw.githubusercontent.com/')+'/'+revision+'/'+name;
      const local=path.join(cache,createHash('sha256').update(url).digest('hex')+'.txt');
      let text=await fs.readFile(local,'utf8').catch(()=>null);
      if(text===null){const response=await fetch(url,{signal:AbortSignal.timeout(20000)});if(!response.ok)continue;text=await response.text();await fs.writeFile(local,text);}
      licenses.push({name,text,source:url});
    }
  }
  if(!licenses.length&&pkg.license==='MPL-2.0'){
    const url='https://www.mozilla.org/media/MPL/2.0/index.txt',file=path.join(cache,'MPL-2.0.txt');
    let text=await fs.readFile(file,'utf8').catch(()=>null);
    if(!text){const response=await fetch(url);if(!response.ok)throw Error('MPL license download failed');text=await response.text();await fs.writeFile(file,text);}
    licenses.push({name:'MPL-2.0',text,source:url});
  }
  if(!licenses.length)missing.push(pkg.name+' '+pkg.version);
  inventory.push({name:pkg.name,version:pkg.version,license:pkg.license,repository:pkg.repository,source:'https://crates.io/api/v1/crates/'+pkg.name+'/'+pkg.version+'/download',licenses:licenses.map(l=>({name:l.name,source:l.source,sha256:createHash('sha256').update(l.text).digest('hex')}))});
  texts.push('\n'+ '='.repeat(72)+'\n'+pkg.name+' '+pkg.version+' — '+pkg.license+'\nSource: https://crates.io/api/v1/crates/'+pkg.name+'/'+pkg.version+'/download\n'+licenses.map(l=>'\n'+l.name+' ('+l.source+')\n'+l.text).join('\n'));
}
if(missing.length)throw Error('Missing upstream license texts: '+missing.join(', '));
await fs.mkdir(path.join(here,'notices'),{recursive:true});
await fs.writeFile(path.join(here,'notices/rust-dependencies.json'),JSON.stringify(inventory,null,2)+'\n');
await fs.writeFile(path.join(here,'notices/THIRD-PARTY-NOTICES.txt'),'Relay Desktop third-party components\n\nThis inventory includes runtime and build dependencies for the Windows target.\nUnmodified corresponding source is available at each versioned source URL.\nNode and its bundled components: resources/runtime/LICENSE.\nThree.js: resources/app/public/three.LICENSE.txt.\nQR generator: qrcode-generator 1.4.4 (MIT), resources/app/public/qr-code-LICENSE.txt.\nSource: https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js (ES module export added).\nMicrosoft WebView2 is a separately licensed Microsoft runtime: https://developer.microsoft.com/en-us/microsoft-edge/webview2/\n\n'+texts.join('\n'));
console.log('Collected license texts for '+inventory.length+' locked Rust packages.');
