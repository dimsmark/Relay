import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {localImports} from './imports.mjs';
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
  assert.ok(!/^app\/(?:integrations\/dots\/|(?:dots-export|studio-widget)\.mjs)/.test(item.path),'Excluded desktop dependency: '+item.path);
  assert.notEqual(item.path,'app/src/content/dots-export.mjs','Browser-only Dots exporter must not ship');
  // PhoneBox: only the opt-in status feed and the importable page ship; the page builder and its source stay out.
  if(item.path.startsWith('app/integrations/'))assert.ok(['app/integrations/phonebox/push.mjs','app/integrations/phonebox/feed.mjs','app/integrations/phonebox/relay-studio-page.json'].includes(item.path),'Excluded desktop dependency: '+item.path);
  assert.ok(!item.path.startsWith('app/public/studio-widget'),'Standalone viewer must not ship: '+item.path);
  const bytes=await fs.readFile(path.join(resources,item.path));
  assert.equal(bytes.length,item.bytes,item.path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),item.sha256,item.path);
  if(/\.(mjs|js)$/.test(item.path)){
    for(const target of localImports(item.path,bytes.toString()))assert.ok(files.has(target),`${item.path} imports missing resource ${target}`);
  }
}
const conf=JSON.parse(await fs.readFile(path.join(here,'app/tauri.conf.json'),'utf8'));
assert.equal(conf.bundle.windows.webviewInstallMode.type,'offlineInstaller');
assert.equal(conf.bundle.windows.nsis.installMode,'currentUser');
assert.notEqual(conf.productName,'Relay','Installer directory must differ from the Relay data directory');
assert.deepEqual(conf.app.security.capabilities,[],'No native capabilities granted to remote app content');
// In-app updates: signed artifacts, an HTTPS feed, and Relay's public update key. Plain HTTP is accepted by the
// plugin only so the host's own rule (desktop/app/src/main.rs, allowed_feed) can admit a loopback test feed.
assert.equal(conf.bundle.createUpdaterArtifacts,true,'Installers must carry an update signature');
assert.ok(conf.plugins.updater.endpoints.length===1&&conf.plugins.updater.endpoints[0].startsWith('https://github.com/'),'Update feed must be the HTTPS release feed');
assert.match(Buffer.from(conf.plugins.updater.pubkey,'base64').toString(),/minisign public key/,'Update public key must be configured');
assert.ok(files.has('app/src/platform/app-update.mjs'),'Update sequence must ship');
console.log(`Package audit passed: ${manifest.files.length} hashed resources, imports present, private data excluded, offline WebView2 and separate install/data folders.`);
