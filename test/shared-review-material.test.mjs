import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createSnapshots,limits,snapshotChanges} from '../src/projects/snapshots.mjs';
import {filesystemReviewMaterial,manifestText,partNote,pendingParts,summarize,reviewState} from '../src/projects/review-material.mjs';

function captures(before,after){
  const objects=new Map();
  const state=input=>({files:Object.fromEntries(Object.entries(input).map(([file,value])=>{
    const bytes=Buffer.isBuffer(value)?value:Buffer.from(value),hash=createHash('sha256').update(bytes).digest('hex');
    objects.set(hash,bytes);return [file,{hash,size:bytes.length,type:'file',mode:0o644}];
  }))});
  return {before:state(before),after:state(after),readObject:async hash=>objects.get(hash)};
}

test('file reviews include full additions, deletions and edits, independent of Git',async()=>{
  const c=captures({'src/a':'existing user edit\n','old':'deleted\n','other':'one'},{'src/a':'agent edit\n','new':'new without newline','other':'two'});
  const m=await filesystemReviewMaterial(c.before,c.after,{readObject:c.readObject,only:['src','old','new']});
  assert.deepEqual(m.manifest.map(f=>[f.path,f.status]),[['new','A'],['old','D'],['src/a','M']]);
  const all=m.parts.map(p=>p.text).join('');
  assert.match(all,/-existing user edit\n/);assert.match(all,/\+agent edit\n/);assert.match(all,/-deleted\n/);
  assert.match(all,/\+new without newline\n\\ No newline at end of file/);
  assert.equal(m.source,'filesystem');assert.equal(m.unavailable.length,0);
  assert.equal(summarize(m,null).outcome,'unverified');
  const review={key:m.key,parts:Object.fromEntries(m.parts.map(p=>[p.id,{outcome:'pass'}]))};
  assert.equal(summarize(m,review).outcome,'pass');
});

test('large text is bounded, complete and deterministic; later contents invalidate verdicts',async()=>{
  const text=Array.from({length:160},(_,i)=>'unique-'+i+' '+'.'.repeat(70)).join('\n')+'\n';
  const c=captures({'code.js':'old\n'},{'code.js':text});
  const opts={readObject:c.readObject,limit:2048};
  const m=await filesystemReviewMaterial(c.before,c.after,opts);
  assert.ok(m.parts.length>1);assert.ok(m.parts.every(p=>p.text.length<=2048));
  const all=m.parts.map(p=>p.text).join('');
  for(let i=0;i<160;i++)assert.equal(all.split('+unique-'+i+' ').length-1,1);
  assert.deepEqual(await filesystemReviewMaterial(c.before,c.after,opts),m);
  const saved={key:m.key,parts:Object.fromEntries(m.parts.map(p=>[p.id,{outcome:'pass'}]))};
  const next=captures({'code.js':'old\n'},{'code.js':'later edit\n'});
  const revised=await filesystemReviewMaterial(next.before,next.after,{readObject:next.readObject});
  assert.notEqual(revised.key,m.key);assert.equal(pendingParts(revised,saved,2).length,revised.parts.length);
});

test('metadata-only changes are explicit and can pass review like binaries',async()=>{
  const c=captures({},{'image.bin':Buffer.from([0,1,2])});
  for(const [file,type] of [['large.bin','file'],['budget.bin','file'],['link','link'],['special','other'],['unstable','file']]){
    c.before.files[file]={hash:null,size:999,type,mtime:1};
    c.after.files[file]={hash:null,size:1000,type,mtime:2};
  }
  c.before.files.deleted={hash:null,size:12,type:'file'};
  c.after.files.added={hash:null,size:34,type:'link'};
  const m=await filesystemReviewMaterial(c.before,c.after,{readObject:c.readObject});
  assert.deepEqual(m.unavailable,[]);assert.ok(m.manifest.every(f=>f.binary));
  assert.match(m.parts.map(p=>p.text).join(''),/Snapshot metadata only/);
  assert.match(manifestText(m),/before: link, 999 bytes, contents not kept; after: link, 1000 bytes, contents not kept/);
  assert.match(manifestText(m),/before: file, 12 bytes, contents not kept; after: absent/);
  assert.match(manifestText(m),/before: absent; after: link, 34 bytes, contents not kept/);
  assert.match(partNote(m,m.parts[0],{author:'Codex'}),/Could not verify/);
  assert.equal(summarize(m,null).reason,'not-reviewed');
  const review={key:m.key,parts:Object.fromEntries(m.parts.map(p=>[p.id,{outcome:'pass'}]))};
  assert.equal(summarize(m,review).outcome,'pass');
  review.parts[m.parts[0].id].outcome='unverified';
  assert.equal(summarize(m,review).reason,'reviewer');
});

test('an assigned asset over 15 MB remains uncovered by Undo but can reach a passing review state',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'relay-large-review-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const folder=path.join(root,'project');await fs.mkdir(folder);
  const snapshots=createSnapshots(path.join(root,'data'),{});
  const asset=path.join(folder,'large.uasset'),only=['large.uasset'];
  await fs.writeFile(asset,Buffer.alloc(limits.fileSize+1,1));
  const before=await snapshots.capture(folder,{only});
  await fs.appendFile(asset,Buffer.from([2]));
  const after=await snapshots.capture(folder,{only});
  assert.equal(before.files['large.uasset'].hash,null);assert.equal(after.files['large.uasset'].hash,null);
  assert.deepEqual(before.skipped,only);assert.equal(snapshotChanges(before,after)[0].restorable,false);
  const m=await filesystemReviewMaterial(before,after,{only,readObject:()=>assert.fail('omitted contents must not be read')});
  assert.deepEqual(m.unavailable,[]);assert.equal(m.manifest.length,1);
  assert.deepEqual(m.manifest[0].before,{size:limits.fileSize+1,type:'file',contentKept:false});
  assert.deepEqual(m.manifest[0].after,{size:limits.fileSize+2,type:'file',contentKept:false});
  assert.match(m.parts[0].text,/content not embedded/);
  const review={key:m.key,commit:m.commit,by:'claude',parts:Object.fromEntries(m.parts.map(p=>[p.id,{outcome:'pass'}]))};
  Object.assign(review,summarize(m,review));
  assert.equal(review.outcome,'pass');
  assert.equal(reviewState({commit:m.commit,files:only,review}).state,'pass');
});

test('missing or corrupted saved objects are reported without pretending to have reviewed the text',async()=>{
  const c=captures({'a':'old'},{'a':'new'});
  for(const readObject of [async()=>{throw new Error('missing');},async()=>undefined,async()=>Buffer.from('wrong')]){
    for(const after of [c.after,{files:{a:{hash:null,size:limits.fileSize+1,type:'file'}}}]){
      const m=await filesystemReviewMaterial(c.before,after,{readObject});
      assert.deepEqual(m.unavailable,['a']);assert.match(m.parts[0].text,/cannot verify/);
      const review={key:m.key,commit:m.commit,parts:Object.fromEntries(m.parts.map(p=>[p.id,{outcome:'pass'}]))};
      Object.assign(review,summarize(m,review));
      assert.equal(review.reason,'unavailable');
      assert.equal(reviewState({commit:m.commit,files:['a'],review}).state,'blocked');
    }
  }
});

test('unchanged contents have no review parts and limits reject invalid values',async()=>{
  const c=captures({'a':'same'},{'a':'same'});
  const m=await filesystemReviewMaterial(c.before,c.after,{readObject:c.readObject});
  assert.deepEqual(m.parts,[]);assert.deepEqual(m.manifest,[]);
  await assert.rejects(filesystemReviewMaterial(c.before,c.after,{readObject:c.readObject,limit:0}),RangeError);
});
