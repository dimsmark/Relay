// Verify the actual imported lineage without changing the installed database or launching agents.
import {DatabaseSync,backup} from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {openStore} from '../src/core/storage.mjs';
const root=path.resolve(import.meta.dirname,'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-recovery-check-'));
const source=path.join(process.env.LOCALAPPDATA,'Relay','relay.sqlite');
let child;
try{
  const live=new DatabaseSync(source,{readOnly:true});
  await backup(live,path.join(dir,'relay.sqlite'));live.close();
  const copy=new DatabaseSync(path.join(dir,'relay.sqlite'));
  const mismatches=db=>db.prepare("SELECT id,parent,request_key FROM tasks WHERE request_key GLOB 'recover:[0-9]*' AND substr(request_key,9) NOT GLOB '*[^0-9]*' AND request_key IS NOT 'recover:'||parent").all();
  const before=mismatches(copy).length;
  // A copied queue must not dispatch real work, restore phone access or send alerts.
  copy.exec("UPDATE tasks SET state='stopped' WHERE state IN ('queued','running','waiting_limit');");
  const settings=JSON.parse(copy.prepare('SELECT value FROM settings WHERE id=1').get().value);
  copy.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...settings,phoneAccess:{enabled:false},alerts:{topic:''},autoResume:false}));
  copy.close();
  const store=openStore(dir,root);store.close();
  const repaired=new DatabaseSync(path.join(dir,'relay.sqlite'),{readOnly:true});
  assert.equal(mismatches(repaired).length,0);
  const task51=repaired.prepare('SELECT parent,request_key FROM tasks WHERE id=51').get();
  assert.equal(task51.parent,50);assert.equal(task51.request_key,'recover:50');
  assert.equal(repaired.prepare("SELECT count(*) n FROM tasks WHERE request_key='recover:259'").get().n,0);
  const target=repaired.prepare('SELECT t.session,s.project_id FROM tasks t JOIN sessions s ON s.id=t.session WHERE t.id=259').get();repaired.close();
  const env={...process.env,RELAY_PORT:'0',RELAY_DATA_DIR:dir,RELAY_DESKTOP_HOST:'1',RELAY_INITIAL_PROJECT:root};
  delete env.STUDIO_WIDGET_PORT;
  child=spawn(process.execPath,['server.mjs'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let log='';child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);
  let base;
  for(let i=0;i<200;i++){
    base=log.match(/Relay studio is running at (http:\/\/127.0.0.1:\d+)/)?.[1];if(base)break;
    if(child.exitCode!==null)throw Error(log);await new Promise(r=>setTimeout(r,50));
  }
  assert.ok(base,'test server started');
  const state=await(await fetch(base+'/api/state')).json();
  const post=(name,data)=>fetch(base+'/api/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':state.token},body:JSON.stringify(data)});
  assert.equal((await post('hold',{hold:true})).status,200);
  const current=await post('recover',{project:target.project_id,task:259,kind:'retry'});
  // The user has since started another task in this session. Confirm the current legitimate
  // guard, then exclude that later history in this disposable copy to reproduce the original point.
  assert.equal(current.status,409);assert.match((await current.json()).error,/newer task/);
  const fixture=new DatabaseSync(path.join(dir,'relay.sqlite'));
  fixture.prepare('UPDATE tasks SET side=1 WHERE session=? AND id>259').run(target.session);fixture.close();
  const retry=await post('recover',{project:target.project_id,task:259,kind:'retry'});
  assert.equal(retry.status,202,await retry.clone().text());
  const duplicate=await post('recover',{project:target.project_id,task:259,kind:'retry'});
  assert.equal(duplicate.status,409);assert.match((await duplicate.json()).error,/Recovery has already started/);
  const result={before,after:0,task51,currentTask259:'superseded by newer task',retryWithLaterHistoryExcluded:retry.status,duplicateRetry:duplicate.status,agentsStarted:0};
  fs.mkdirSync(path.join(root,'desktop/evidence/usability'),{recursive:true});
  fs.writeFileSync(path.join(root,'desktop/evidence/usability/recovery.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
}finally{
  if(child&&child.exitCode===null){const ended=once(child,'exit');child.kill();await ended;}
  // This directory was created by mkdtemp above and contains only the verification copy.
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
