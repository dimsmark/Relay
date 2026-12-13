import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createSnapshots, snapshotChanges, limits} from '../src/projects/snapshots.mjs';

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'relay-scoped-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'project'));const folder=await fs.realpath(path.join(root,'project'));
  const rows=new Map();
  const store={
    beginSnapshot(task,session,project,folder){rows.set(task,{task,session,project,folder,state:'taking',changes:[]});},
    saveCoverage(task,coverage){rows.get(task).coverage=coverage;},
    saveSnapshot(task,value){Object.assign(rows.get(task),value);},
    snapshotChain(task){return rows.has(task)?[rows.get(task)]:[];},
    snapshotOf(task){return rows.get(task);},
    unfinishedSnapshots(){return [...rows.values()].filter(r=>r.state==='taking');},
    markUndone(tasks,undone,partial){for(const task of tasks)Object.assign(rows.get(task),{undone,partial});},
    pruneSnapshots(){return [...rows.values()].flatMap(r=>r.changes.flatMap(c=>[c.before,c.after]).filter(Boolean));}
  };
  const directory=path.join(root,'data');
  const snapshots=createSnapshots(directory,store);
  const put=async(file,text)=>{await fs.mkdir(path.dirname(path.join(folder,file)),{recursive:true});await fs.writeFile(path.join(folder,file),text);};
  return {root,folder,directory,store,rows,snapshots,put};
}

test('scoped Undo captures pre-existing edits, additions and deletions without a repository',async t=>{
  const f=await fixture(t);await f.put('src/edit.txt','my uncommitted text');await f.put('src/delete.txt','keep me');await f.put('outside.txt','outside');
  const baseline=await f.snapshots.begin({id:1,session:1},f.folder,1,{only:['src/','new.txt']});
  assert.deepEqual(Object.keys(baseline.files),['src/delete.txt','src/edit.txt']);
  await f.put('src/edit.txt','agent text');await fs.rm(path.join(f.folder,'src/delete.txt'));await f.put('new.txt','new');await f.put('outside.txt','user edit');
  await f.snapshots.finish(1);
  assert.deepEqual(f.snapshots.combined(1).changes.map(c=>[c.path,c.status]),[['new.txt','added'],['src/delete.txt','deleted'],['src/edit.txt','modified']]);
  assert.equal((await f.snapshots.restore(1)).restored,3);
  assert.equal(await fs.readFile(path.join(f.folder,'src/edit.txt'),'utf8'),'my uncommitted text');
  assert.equal(await fs.readFile(path.join(f.folder,'src/delete.txt'),'utf8'),'keep me');
  assert.equal(await fs.readFile(path.join(f.folder,'outside.txt'),'utf8'),'user edit');
  await assert.rejects(fs.stat(path.join(f.folder,'new.txt')),{code:'ENOENT'});
  await assert.rejects(fs.stat(path.join(f.folder,'.git')),{code:'ENOENT'});
  assert.equal((await f.snapshots.restore(1,{redo:true})).restored,3);
});

test('later edits block Undo without overwriting any file',async t=>{
  const f=await fixture(t);await f.put('a','before');await f.put('b','before');
  await f.snapshots.begin({id:1},f.folder,1,{only:['a','b']});
  await f.put('a','after');await f.put('b','after');await f.snapshots.finish(1);await f.put('a','later user edit');
  await assert.rejects(f.snapshots.restore(1),e=>e.status===409&&e.conflicts[0].path==='a');
  assert.equal(await fs.readFile(path.join(f.folder,'a'),'utf8'),'later user edit');
  assert.equal(await fs.readFile(path.join(f.folder,'b'),'utf8'),'after');
});

test('scoped baseline survives restart and repeated begin does not replace the starting contents',async t=>{
  const f=await fixture(t);await f.put('a','before');
  const before=await f.snapshots.begin({id:1},f.folder,1,{only:['a']});
  await f.put('a','after');await f.snapshots.finish(1);
  const restarted=createSnapshots(f.directory,f.store);
  assert.deepEqual(await restarted.begin({id:1},f.folder,1,{only:['a']}),before);
  assert.equal((await restarted.changes(1))[0].before,before.files.a.hash);
  assert.equal(restarted.combined(1).taking,true);
  await assert.rejects(restarted.restore(1),/still recording/);
  await restarted.finish(1);
  await restarted.restore(1);assert.equal(await fs.readFile(path.join(f.folder,'a'),'utf8'),'before');
});

test('crash during Retry recovers every attempt from the original scoped baseline',async t=>{
  const f=await fixture(t);
  await f.put('a','original a');await f.put('b','original b');await f.put('outside','user text');
  const job={id:1,session:1},options={only:['a','b','new']};
  const original=await f.snapshots.begin(job,f.folder,1,options);
  await f.put('a','first attempt');await f.snapshots.finish(1);
  assert.equal(f.rows.get(1).state,'ready');
  await f.snapshots.begin(job,f.folder,1,options);
  assert.equal(f.rows.get(1).state,'taking');
  assert.deepEqual(f.rows.get(1).coverage.only,options.only);
  await assert.rejects(f.snapshots.restore(1),/still recording/);
  await f.put('b','retry only');await f.put('new','retry addition');await f.put('outside','later user text');
  const recovered=createSnapshots(f.directory,f.store);
  await recovered.recover();
  assert.equal(recovered.combined(1).taking,false);
  assert.deepEqual(await recovered.baseline(1),original);
  assert.deepEqual(recovered.combined(1).changes.map(c=>c.path),['a','b','new']);
  assert.equal((await recovered.restore(1)).restored,3);
  assert.equal(await fs.readFile(path.join(f.folder,'a'),'utf8'),'original a');
  assert.equal(await fs.readFile(path.join(f.folder,'b'),'utf8'),'original b');
  assert.equal(await fs.readFile(path.join(f.folder,'outside'),'utf8'),'later user text');
  await assert.rejects(fs.stat(path.join(f.folder,'new')),{code:'ENOENT'});
});

test('large assigned files are warned about before editing, unrelated assets are not captured',async t=>{
  const f=await fixture(t);await f.put('assets/big.bin','');
  await fs.truncate(path.join(f.folder,'assets/big.bin'),limits.fileSize+1);
  await f.put('unassigned/asset.bin','not copied');
  const before=await f.snapshots.begin({id:1},f.folder,1,{only:['assets']});
  assert.deepEqual(before.skipped,['assets/big.bin']);assert.equal(before.files['assets/big.bin'].hash,null);
  assert.deepEqual(f.rows.get(1).coverage.examples,['assets/big.bin']);
  assert.deepEqual(Object.keys(before.files),['assets/big.bin']);
  await f.put('assets/big.bin','changed');await f.snapshots.finish(1);
  assert.equal(f.snapshots.combined(1).changes[0].restorable,false);
});

test('metadata inventories find external changes without storing file contents',async t=>{
  const f=await fixture(t);await f.put('owned/a','a');await f.put('external','old');await f.put('node_modules/dependency','ignored');
  const before=await f.snapshots.scan(f.folder,{metadata:true,store:false});
  await f.put('external','new contents');await f.put('external-added','new');
  const after=await f.snapshots.scan(f.folder,{metadata:true,store:false});
  assert.deepEqual(snapshotChanges(before,after).map(c=>c.path),['external','external-added']);
  assert.ok(Object.values(after.files).every(f=>f.hash===null));
  assert.ok(!after.files['node_modules/dependency']);
  await assert.rejects(fs.stat(path.join(f.directory,'snapshots','objects')),{code:'ENOENT'});
});

test('scans fail on traversal and never follow assigned folder links',async t=>{
  const f=await fixture(t);const outside=path.join(f.root,'outside');await fs.mkdir(outside);await fs.writeFile(path.join(outside,'a'),'external');
  await fs.symlink(outside,path.join(f.folder,'linked'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(f.snapshots.capture(f.folder,{only:['../outside']}));
  await assert.rejects(f.snapshots.capture(f.folder,{only:['linked/a']}),/crosses a link/);
  const saved=await f.snapshots.capture(f.folder,{only:['linked']});assert.deepEqual(saved.skipped,['linked']);
  assert.ok(!saved.files['linked/a']);
});

test('Undo cannot delete or overwrite files through a replaced parent link',async t=>{
  const f=await fixture(t);await f.put('owned/a','before');
  await f.snapshots.begin({id:1},f.folder,1,{only:['owned']});await f.put('owned/a','after');await f.put('owned/new','added');await f.snapshots.finish(1);
  const outside=path.join(f.root,'outside');await fs.mkdir(outside);await fs.writeFile(path.join(outside,'a'),'after');await fs.writeFile(path.join(outside,'new'),'added');
  await fs.rm(path.join(f.folder,'owned'),{recursive:true});await fs.symlink(outside,path.join(f.folder,'owned'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(f.snapshots.restore(1),e=>e.conflicts.every(c=>c.reason==='not a regular file'));
  await f.snapshots.restore(1,{force:true});
  assert.equal(await fs.readFile(path.join(outside,'a'),'utf8'),'after');assert.equal(await fs.readFile(path.join(outside,'new'),'utf8'),'added');
});

test('ordinary scans tolerate unreadable folders and files and disappearing entries without enabling unsafe Undo',async t=>{
  const f=await fixture(t);
  for(const name of ['closed/a','denied','vanished','good'])await f.put(name,'before');
  await f.snapshots.begin({id:1},f.folder,1);
  await f.put('denied','changed');await f.put('good','after');
  const readdir=fs.readdir,lstat=fs.lstat,readFile=fs.readFile;
  t.mock.method(fs,'readdir',async(file,...args)=>{
    if(file===path.join(f.folder,'closed'))throw Object.assign(new Error('denied'),{code:'EACCES'});
    return readdir(file,...args);
  });
  t.mock.method(fs,'lstat',async(file,...args)=>{
    if(file===path.join(f.folder,'vanished'))throw Object.assign(new Error('gone'),{code:'ENOENT'});
    return lstat(file,...args);
  });
  t.mock.method(fs,'readFile',async(file,...args)=>{
    if(file===path.join(f.folder,'denied'))throw Object.assign(new Error('denied'),{code:'EPERM'});
    return readFile(file,...args);
  });
  await f.snapshots.finish(1);
  assert.equal(f.rows.get(1).state,'ready');assert.equal(f.snapshots.combined(1).taking,false);
  for(const name of ['closed/a','denied','vanished'])assert.equal(f.rows.get(1).changes.find(c=>c.path===name).restorable,false,name);
  assert.equal(f.rows.get(1).changes.find(c=>c.path==='good').restorable,true);
  const before=await f.snapshots.begin({id:2},f.folder,1);
  assert.deepEqual(before.skipped,['closed','denied','vanished']);
  await assert.rejects(f.snapshots.scan(f.folder,{metadata:true,store:false}),{code:'EACCES'});
});

for(const only of [null,['a']])test(`a file changed during recording is uncovered (${only?'scoped':'ordinary'})`,async t=>{
  const f=await fixture(t);await f.put('a','before');
  const readFile=fs.readFile;
  t.mock.method(fs,'readFile',async(file,...args)=>{
    const result=await readFile(file,...args);
    if(file===path.join(f.folder,'a'))await fs.appendFile(file,' changing');
    return result;
  });
  const before=await f.snapshots.begin({id:1},f.folder,1,{only});
  assert.deepEqual(before.skipped,['a']);assert.equal(before.files.a.hash,null);
  await f.snapshots.finish(1);
  assert.equal(f.rows.get(1).state,'ready');assert.equal(f.rows.get(1).changes[0].restorable,false);
});

test('scoped comparison accepts actual Unix names without loosening assignment validation',async t=>{
  const names=['aux.txt','con.js','a:b','trailing.','trailing '].map(n=>'owned/'+n);
  const after={files:Object.fromEntries([...names,'owned-other/aux.txt'].map(n=>[n,{hash:'changed'}]))};
  assert.deepEqual(new Set(snapshotChanges({files:{}},after,{only:['OWNED']}).map(c=>c.path)),new Set(names));
  if(process.platform!=='win32'){
    const f=await fixture(t);for(const name of names)await f.put(name,'before');
    const before=await f.snapshots.begin({id:1},f.folder,1,{only:['owned']});
    for(const name of names)await f.put(name,'after');
    const after=await f.snapshots.capture(f.folder,{only:['owned']});
    assert.equal(snapshotChanges(before,after,{only:['owned']}).length,names.length);
    await f.snapshots.finish(1);assert.equal(f.rows.get(1).state,'ready');
  }
});

for(const recovery of [false,true])test(`${recovery?'recover':'finish'} marks a failed capture failed instead of leaving Undo taking`,async t=>{
  const f=await fixture(t);await f.put('owned/a','before');
  await f.snapshots.begin({id:1},f.folder,1,{only:['owned']});
  const readdir=fs.readdir;
  t.mock.method(fs,'readdir',async(file,...args)=>{
    if(file===path.join(f.folder,'owned'))throw Object.assign(new Error('denied'),{code:'EACCES'});
    return readdir(file,...args);
  });
  if(recovery)await createSnapshots(f.directory,f.store).recover();else await f.snapshots.finish(1);
  assert.equal(f.rows.get(1).state,'failed');assert.equal(f.snapshots.combined(1).taking,false);
  await assert.rejects(f.snapshots.restore(1),e=>!/still recording/.test(e.message));
});

test('ordinary finish reuses unchanged hashes while scoped captures read fresh content',async t=>{
  const f=await fixture(t);await f.put('asset','unchanged');await f.put('edit','before');
  await f.snapshots.begin({id:1},f.folder,1);await f.put('edit','after');
  const readFile=fs.readFile,reads=[];
  t.mock.method(fs,'readFile',async(file,...args)=>{if(path.dirname(String(file))===f.folder)reads.push(path.basename(file));return readFile(file,...args);});
  await f.snapshots.finish(1);assert.deepEqual(reads,['edit']);
  await f.snapshots.begin({id:2},f.folder,1,{only:['asset']});reads.length=0;
  await f.snapshots.finish(2);assert.deepEqual(reads,['asset']);
  reads.length=0;await f.snapshots.capture(f.folder,{only:['asset']});assert.deepEqual(reads,['asset']);
});

test('saved records cap changes at 2000 and skipped entries at 200',async t=>{
  const f=await fixture(t);const before=await f.snapshots.begin({id:1},f.folder,1);
  before.files=Object.fromEntries(Array.from({length:2200},(_,i)=>['missing-'+i,{hash:null,size:limits.fileSize+1}]));
  before.skipped=Object.keys(before.files);
  await fs.writeFile(path.join(f.directory,'snapshots','manifests','1.json'),JSON.stringify(before));
  await f.snapshots.finish(1);
  assert.equal(f.rows.get(1).state,'ready');assert.equal(f.rows.get(1).changes.length,2000);assert.equal(f.rows.get(1).skipped.length,200);
});

test('cleanup removes pruned scoped manifests and their old objects while retaining live baselines',async t=>{
  const f=await fixture(t);await f.put('a','pruned baseline');await f.put('b','live baseline');
  const pruned=await f.snapshots.begin({id:1},f.folder,1,{only:['a']});
  const live=await f.snapshots.begin({id:2},f.folder,1,{only:['b']});
  const old=new Date(Date.now()-8*86400000);
  for(const hash of [pruned.files.a.hash,live.files.b.hash])await fs.utimes(f.snapshots.objectPath(hash),old,old);
  const prune=f.store.pruneSnapshots;
  f.store.pruneSnapshots=()=>{f.rows.delete(1);return prune();};
  // Restart clears the opportunistic hash cache, so only durable references retain objects.
  const restarted=createSnapshots(f.directory,f.store);await restarted.clean();
  assert.equal(await restarted.baseline(1),null);assert.deepEqual(await restarted.baseline(2),live);
  assert.equal(await restarted.has(pruned.files.a.hash),false);assert.equal(await restarted.has(live.files.b.hash),true);
});
