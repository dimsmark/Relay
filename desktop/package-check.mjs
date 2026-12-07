import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const here=path.dirname(fileURLToPath(import.meta.url)), resources=path.join(here,'resources');
const manifest=JSON.parse(await fs.readFile(path.join(resources,'manifest.json'),'utf8'));
const files=new Set();
async function scan(dir,prefix=''){
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
    assert.ok(!entry.isSymbolicLink(),'No linked resources');
    const name=prefix+entry.name;
    if(entry.isDirectory())await scan(path.join(dir,entry.name),name+'/');else files.add(name);
  }
}
await scan(resources);
assert.ok(files.has('app/desktop/notices/THIRD-PARTY-NOTICES.txt'),'Dependency notices must ship');
assert.ok(files.has('app/desktop/notices/rust-dependencies.json'),'Dependency source inventory must ship');
assert.deepEqual([...files].sort(),[...manifest.files.map(f=>f.path),'manifest.json'].sort());
for(const item of manifest.files){
  assert.ok(!/(?:^|\/)(?:\.relay|relay-attachments|test|checks|docs|node_modules|\.git)(?:\/|$)/.test(item.path),item.path);
  assert.ok(!/^app\/(?:integrations\/(?:phonebox|dots)\/|(?:phone|dots-export|studio-widget)\.mjs)/.test(item.path),'Excluded desktop dependency: '+item.path);
  assert.ok(!item.path.startsWith('app/public/studio-widget'),'Standalone viewer must not ship: '+item.path);
  const bytes=await fs.readFile(path.join(resources,item.path));
  assert.equal(bytes.length,item.bytes,item.path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),item.sha256,item.path);
  if(/\.(mjs|js)$/.test(item.path)){
    for(const match of bytes.toString().matchAll(/(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g)){
      const target=path.posix.normalize(path.posix.join(path.posix.dirname(item.path),match[1]));
      assert.ok(files.has(target),`${item.path} imports missing resource ${target}`);
    }
  }
}
const conf=JSON.parse(await fs.readFile(path.join(here,'app/tauri.conf.json'),'utf8'));
assert.equal(conf.bundle.windows.webviewInstallMode.type,'offlineInstaller');
assert.equal(conf.bundle.windows.nsis.installMode,'currentUser');
assert.notEqual(conf.productName,'Relay','Installer directory must differ from the Relay data directory');
assert.deepEqual(conf.app.security.capabilities,[],'No native capabilities granted to remote app content');
console.log(`Package audit passed: ${manifest.files.length} hashed resources, imports present, private data excluded, offline WebView2 and separate install/data folders.`);
