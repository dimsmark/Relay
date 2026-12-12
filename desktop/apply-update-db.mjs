// Database helper for apply-update.ps1. Reads the live database read-only; the only file it writes
// is the backup named on the command line. Prints one JSON line.
//   busy   <db>         agent turns and tasks still in progress
//   keys   <db>         imported recovery keys that do not match their parent
//   backup <db> <dest>  consistent copy made through SQLite's backup interface
import {DatabaseSync,backup} from 'node:sqlite';
import fs from 'node:fs';
const [command,file,dest]=process.argv.slice(2);
if(!['busy','keys','backup'].includes(command)||!file||(command==='backup'&&!dest)){console.error('Usage: busy|keys <db> | backup <db> <dest>');process.exit(2);}
if(!fs.existsSync(file)){console.error('Database not found: '+file);process.exit(2);}
const db=new DatabaseSync(file,{readOnly:true});
try{
  const count=sql=>db.prepare(sql).get().n;
  if(command==='busy'){
    console.log(JSON.stringify({
      runningTurns:count("SELECT count(*) n FROM messages WHERE state='running'"),
      runningTasks:count("SELECT count(*) n FROM tasks WHERE state='running'"),
      queuedTasks:count("SELECT count(*) n FROM tasks WHERE state='queued'"),
    }));
  }else if(command==='keys'){
    // Same condition as desktop/recovery-copy-check.mjs: recover:<digits> whose number is not the parent.
    const rows=db.prepare("SELECT id,parent,request_key FROM tasks WHERE request_key GLOB 'recover:[0-9]*' AND substr(request_key,9) NOT GLOB '*[^0-9]*' AND request_key IS NOT 'recover:'||parent ORDER BY id").all();
    const keyed=key=>db.prepare('SELECT id,parent FROM tasks WHERE request_key=?').get(key)||null;
    const task=id=>db.prepare('SELECT id,parent,request_key,state FROM tasks WHERE id=?').get(id)||null;
    console.log(JSON.stringify({mismatches:rows.length,sample:rows.slice(0,5),recover259:keyed('recover:259'),task51:task(51),task259:task(259)}));
  }else{
    if(fs.existsSync(dest)){console.error('Backup already exists: '+dest);process.exit(2);}
    await backup(db,dest);
    const copy=new DatabaseSync(dest,{readOnly:true});
    const check=copy.prepare('PRAGMA integrity_check').get();
    const tasks=copy.prepare('SELECT count(*) n FROM tasks').get().n;
    copy.close();
    const ok=Object.values(check)[0]==='ok';
    console.log(JSON.stringify({backup:dest,bytes:fs.statSync(dest).size,tasks,integrity:Object.values(check)[0]}));
    if(!ok)process.exitCode=1;
  }
}finally{db.close();}
