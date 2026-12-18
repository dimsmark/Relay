// Explicit application inputs only. Never copy the checkout recursively.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {missingImports} from './imports.mjs';

const here=path.dirname(fileURLToPath(import.meta.url)), root=path.dirname(here);
const output=path.join(here,'resources'), cache=path.join(here,'cache');
const runtime=JSON.parse(await fs.readFile(path.join(here,'runtime.json'),'utf8'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function download(url){
  const result=await fetch(url,{signal:AbortSignal.timeout(180000)});
  if(!result.ok)throw Error(`Download failed: ${result.status} ${url}`);
  return Buffer.from(await result.arrayBuffer());
}
await fs.mkdir(cache,{recursive:true});
const nodeFile=path.join(cache,`node-${runtime.version}-${runtime.platform}.exe`);
let bytes=await fs.readFile(nodeFile).catch(()=>null);
if(!bytes){bytes=await download(runtime.url);if(sha(bytes)!==runtime.sha256)throw Error('Node checksum mismatch');await fs.writeFile(nodeFile,bytes);}
if(sha(bytes)!==runtime.sha256)throw Error('Cached Node checksum mismatch. Remove the invalid cached file and retry.');
const probe=JSON.parse(execFileSync(nodeFile,['--input-type=module','-e',"import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(':memory:'); console.log(JSON.stringify({version:process.versions.node,sqlite:db.prepare('select 42 as n').get().n}));db.close();"],{windowsHide:true,encoding:'utf8',env:{...process.env,NODE_OPTIONS:'',NODE_PATH:''}}));
if(probe.version!==runtime.version||probe.sqlite!==42)throw Error('Pinned runtime probe failed');
const licenseFile=path.join(cache,`node-${runtime.version}-LICENSE`);
let license=await fs.readFile(licenseFile).catch(()=>null);
if(!license){license=await download(runtime.licenseUrl);await fs.writeFile(licenseFile,license);}
if(sha(license)!==runtime.licenseSha256)throw Error('Node license checksum mismatch');
const files=[
  'studio-widget.mjs','src/platform/desktop-studio.mjs',
  'src/agents/context-trial.mjs','src/agents/model-catalog.mjs',
  'src/agents/agent-launcher.mjs','src/agents/agent-onboarding.mjs','src/platform/app-update.mjs','src/agents/agent-threads.mjs','src/agents/agent-setup.mjs','src/platform/desktop-state.mjs','src/agents/agents.mjs','src/platform/alerts.mjs','src/core/assets.mjs','src/agents/claude-sessions.mjs','src/workflows/collaboration.mjs',
  'src/content/export.mjs','src/content/gallery.mjs','src/workflows/handoff.mjs','src/projects/merge-resolution.mjs','src/core/metrics.mjs','src/workflows/pair.mjs','src/platform/permissions.mjs','src/platform/phone.mjs',
  'src/projects/project-connections.mjs','src/projects/project-files.mjs','src/projects/project-images.mjs','src/projects/project-profile.mjs',
  'src/agents/provider-limits.mjs','src/agents/provider-quotas.mjs','src/workflows/questions.mjs','src/workflows/queue.mjs','src/content/references.mjs','src/content/relay-import.mjs','src/projects/review-material.mjs','server.mjs',
  'src/workflows/session-todos.mjs','src/workflows/side-chats.mjs','src/projects/snapshots.mjs','src/core/storage.mjs','src/core/continuity.mjs','src/platform/studio-state.mjs','src/projects/workspaces.mjs','package.json','ROADMAP.md',
  // PhoneBox status feed (Settings switch, off by default): the sender, its payload and the page PhoneBox imports.
  'integrations/phonebox/push.mjs','integrations/phonebox/feed.mjs','integrations/phonebox/relay-studio-page.json',
  'desktop/bootstrap.mjs','desktop/notices/THIRD-PARTY-NOTICES.txt','desktop/notices/rust-dependencies.json',
];
for(const entry of await fs.readdir(path.join(root,'public'),{withFileTypes:true})){
  if(entry.isFile()&&/\.(?:html|js|css|png|svg|txt)$/.test(entry.name))files.push('public/'+entry.name);
}
// Every relative import of a staged module must itself be staged. The list above is hand-maintained.
const sources=new Map();
for(const name of files)sources.set(name,await fs.readFile(path.join(root,name),'utf8').catch(()=>{throw Error('Staged file not found: '+name);}));
const unstaged=missingImports(sources);
if(unstaged.length)throw Error('Local imports are not staged (add them to desktop/stage.mjs):\n'+unstaged.map(m=>`  ${m.from} imports ${m.target}`).join('\n'));
// Resolve and check the exact generated directory before recursive cleanup.
if(path.resolve(output)!==path.join(path.resolve(here),'resources'))throw Error('Unsafe staging directory');
const existing=await fs.lstat(output).catch(()=>null);
if(existing?.isSymbolicLink())throw Error('Staging directory must not be a link');
if(existing)await fs.rm(output,{recursive:true,force:true});
await fs.mkdir(path.join(output,'runtime'),{recursive:true});
await fs.writeFile(path.join(output,'runtime/node.exe'),bytes);
await fs.writeFile(path.join(output,'runtime/LICENSE'),license);
const manifest=[];
for(const name of files.sort()){
  const source=path.join(root,name);
  if((await fs.lstat(source)).isSymbolicLink())throw Error('Refusing linked resource: '+name);
  const data=await fs.readFile(source), dest=path.join(output,'app',name);
  await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,data);
  manifest.push({path:'app/'+name,bytes:data.length,sha256:sha(data)});
}
manifest.push({path:'runtime/node.exe',bytes:bytes.length,sha256:sha(bytes)},{path:'runtime/LICENSE',bytes:license.length,sha256:sha(license)});
await fs.writeFile(path.join(output,'manifest.json'),JSON.stringify({runtime,files:manifest},null,2)+'\n');
console.log(`Staged ${manifest.length} files with Node ${runtime.version}; node:sqlite probe passed.`);
