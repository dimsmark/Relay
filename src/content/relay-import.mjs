// One-time copy of a project's conversations from another Relay's database, found at
// <source folder>/.relay/relay.sqlite (defaults to the project folder). Read-only source.
// Copied: conversations, their tasks, messages, questions, child-agent records and team settings.
// Not copied: restore points, saved agent sessions, permission requests, side chats, shared-folder
// and collaboration work state, and project-level notes. Unfinished work is imported as stopped,
// so nothing starts running here because of an import.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const folderKey=folder=>process.platform==='win32'?path.normalize(folder).toLowerCase():path.normalize(folder);
const canonical=file=>{try{return fs.realpathSync.native(file);}catch{return path.resolve(file);}};
const columnsOf=(db,table)=>new Set(db.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name));
// Task states that would otherwise wait for, or resume, work that belongs to the other Relay.
const taskState={queued:'cancelled',running:'interrupted',waiting_limit:'stopped',asking:'stopped',paused:'stopped',blocked:'stopped'};
const unavailable={
  none:'This folder has no Relay conversations to import.',
  same:'These conversations are already in this Relay.',
  unreadable:'Relay could not read the conversations saved in this folder.',
  old:'The Relay data in this folder is from an older version and cannot be imported.',
};

// Task keys that name a row by id: 'recover:<task>' is the recovery of that task (its parent), and
// 'ask:<message>' / 'review:<message>:<agent>' are a side question or review of that message. Relay
// looks tasks up by these exact keys, so one that names the wrong row blocks that row's Retry, Ask or review.
const recoveryKey=/^recover:\d+$/,messageKey=/^(?:ask:\d+|review:\d+:[a-z]+)$/;

// Repairs keys that an earlier import copied without following the ids they name. Runs when the store
// opens; changes nothing when every key names its own row. `file` is the database, copied to a backup
// beside it before the first change. Returns {repaired, backup}.
export function repairImportedKeys(db,file){
  const inSession=db.prepare('SELECT 1 FROM messages WHERE id=? AND session=?');
  const stale=()=>db.prepare("SELECT id,parent,session,request_key AS key FROM tasks WHERE request_key GLOB 'recover:*' OR request_key GLOB 'ask:*' OR request_key GLOB 'review:*' ORDER BY id").all()
    .filter(t=>recoveryKey.test(t.key)?t.key!=='recover:'+t.parent:messageKey.test(t.key)&&!inSession.get(Number(t.key.split(':')[1]),t.session));
  if(!stale().length)return {repaired:0,backup:null};
  const backup=file+'.before-key-repair-'+Date.now();
  try{db.prepare('VACUUM INTO ?').run(backup);}
  catch(error){console.warn('Relay left mismatched task keys as they are: the backup could not be written ('+error.message+').');return {repaired:0,backup:null};}
  const setKey=db.prepare('UPDATE tasks SET request_key=? WHERE id=?'),taken=db.prepare('SELECT 1 FROM tasks WHERE request_key=?');
  db.exec('BEGIN IMMEDIATE');
  try{
    const rows=stale();
    // First every stale key steps aside (the task's own id keeps it unique), so that none of them holds
    // the key another one is about to take. Then each recovery takes the key of its real parent.
    for(const t of rows)setKey.run(t.key+':import:repair:'+t.id,t.id);
    for(const t of rows)if(recoveryKey.test(t.key)&&t.parent!=null&&!taken.get('recover:'+t.parent))setKey.run('recover:'+t.parent,t.id);
    db.exec('COMMIT');
    console.log('Relay repaired '+rows.length+' imported task key'+(rows.length===1?'':'s')+'. Backup: '+backup);
    return {repaired:rows.length,backup};
  }catch(error){db.exec('ROLLBACK');throw error;}
}

export function relayImportStore(db,ownFile){
  const exists=db.prepare('SELECT 1 FROM sessions WHERE id=?');
  // Opens the source and lists the conversations that belong to this project's folder.
  function open(project,sourceFolder){
    if(sourceFolder!==undefined&&(typeof sourceFolder!=='string'||!path.isAbsolute(sourceFolder)||sourceFolder.includes('\0')))
      throw Object.assign(new Error('Choose an absolute path to the folder containing the old Relay’s .relay data.'),{status:400});
    const file=path.join(sourceFolder??project.folder,'.relay','relay.sqlite');
    if(!fs.statSync(file,{throwIfNoEntry:false})?.isFile())return {reason:'none'};
    if(folderKey(canonical(file))===folderKey(canonical(ownFile)))return {reason:'same'};
    let source;
    try{
      source=new DatabaseSync(file,{readOnly:true});
      const tables=new Set(source.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
      if(!['projects','sessions','messages','tasks'].every(t=>tables.has(t))||!columnsOf(source,'sessions').has('project_id')){source.close();return {reason:'old'};}
      // One read transaction: a consistent view even while the other Relay is running.
      source.exec('BEGIN');
      const want=folderKey(canonical(project.folder));
      const owners=source.prepare('SELECT id,folder FROM projects').all().filter(p=>folderKey(canonical(p.folder))===want).map(p=>p.id);
      const marks=owners.map(()=>'?').join(',');
      const sessions=owners.length?source.prepare('SELECT * FROM sessions WHERE project_id IN ('+marks+')'+(tables.has('side_chats')?' AND id NOT IN (SELECT id FROM side_chats)':'')+' ORDER BY updated').all(...owners):[];
      return {source,tables,sessions,fresh:sessions.filter(s=>!exists.get(s.id))};
    }catch{
      try{source?.close();}catch{}
      return {reason:'unreadable'};
    }
  }
  function relayImportInfo(project,sourceFolder){
    const found=open(project,sourceFolder);
    if(found.reason)return {available:false,conversations:0,imported:0,reason:unavailable[found.reason]};
    found.source.close();
    const {sessions,fresh}=found;
    return {available:fresh.length>0,conversations:fresh.length,imported:sessions.length-fresh.length,
      reason:fresh.length?null:sessions.length?'Every conversation from this folder has already been imported.':unavailable.none};
  }
  function importRelay(project,sourceFolder){
    const found=open(project,sourceFolder);
    if(found.reason)throw Object.assign(new Error(unavailable[found.reason]),{status:409});
    const {source,tables,sessions,fresh}=found,now=Date.now();
    const statements=new Map(),have=new Map();
    const insert=(table,row)=>{
      if(!have.has(table))have.set(table,columnsOf(db,table));
      // Only columns both versions know; names are taken from this database's own schema.
      const names=Object.keys(row).filter(n=>have.get(table).has(n)&&row[n]!==undefined),key=table+':'+names.join(',');
      if(!statements.has(key))statements.set(key,db.prepare('INSERT INTO '+table+'('+names.join(',')+') VALUES('+names.map(()=>'?').join(',')+')'));
      return Number(statements.get(key).run(...names.map(n=>row[n])).lastInsertRowid);
    };
    const all=(table,where,id)=>tables.has(table)?source.prepare('SELECT * FROM '+table+' WHERE '+where+' ORDER BY '+(table==='session_teams'?'session':'id')).all(id):[];
    const count={conversations:0,messages:0,tasks:0};
    db.exec('BEGIN IMMEDIATE');
    try{
      const taskKey=db.prepare('SELECT 1 FROM tasks WHERE request_key=?'),questionKey=db.prepare('SELECT 1 FROM questions WHERE request=?');
      const receipt=db.prepare('UPDATE messages SET receipt=? WHERE id=?');
      for(const session of fresh){
        insert('sessions',{...session,seen:0,project_id:project.id,folder:project.folder});
        const tasks=new Map(),messages=new Map(),receipts=[];
        for(const {id,...task} of all('tasks','session=?',session.id)){
          const state=taskState[task.state]||task.state,changed=state!==task.state;
          const parent=tasks.get(task.parent)??null;
          // A key that names a row follows that row to its id here, or stops naming one: left as it was,
          // it would claim whichever local task or message happens to have the other Relay's number.
          let key=task.request_key;
          if(recoveryKey.test(key))key=parent==null?null:'recover:'+parent;
          else if(messageKey.test(key))key=null;
          if(key==null||taskKey.get(key))key=task.request_key+':import:'+now+':'+id;
          tasks.set(id,insert('tasks',{...task,state,wait:null,request_key:key,
            root:tasks.get(task.root)??null,parent,
            finished:changed?task.finished??now:task.finished,
            note:changed?task.note??'Imported before it finished in the Relay it came from.':task.note}));
          count.tasks++;
        }
        // Imported results are history, not new work for the Quest Board's Done column.
        db.prepare('UPDATE sessions SET seen=? WHERE id=?').run(Math.max(0,...tasks.values()),session.id);
        for(const {id,...message} of all('messages','session=?',session.id)){
          const running=message.state==='running';
          messages.set(id,insert('messages',{...message,task:tasks.get(message.task)??null,receipt:null,submission:null,
            state:running?'interrupted':message.state,
            detail:running?'Imported while this turn was still running in the Relay it came from.':message.detail,
            finished:running?message.finished??now:message.finished}));
          if(message.receipt!=null)receipts.push([id,message.receipt]);
          count.messages++;
        }
        // A receipt can point at a later message, so it is filled in once every message has its new id.
        for(const [id,target] of receipts)if(messages.has(target))receipt.run(messages.get(target),messages.get(id));
        for(const {id,...question} of all('questions','session=?',session.id)){
          if(!tasks.has(question.task)||!messages.has(question.message)||questionKey.get(question.request))continue;
          insert('questions',{...question,task:tasks.get(question.task),message:messages.get(question.message),draft:null,
            answer_message:messages.get(question.answer_message)??null,resume_task:tasks.get(question.resume_task)??null});
        }
        for(const {id,...child} of all('child_runs','message IN (SELECT id FROM messages WHERE session=?)',session.id)){
          const running=child.state==='running';
          insert('child_runs',{...child,message:messages.get(child.message),state:running?'interrupted':child.state,
            detail:running?'Imported while this child agent was still running.':child.detail,finished:running?child.finished??now:child.finished});
        }
        for(const team of all('session_teams','session=?',session.id))insert('session_teams',{...team,project_id:project.id});
        count.conversations++;
      }
      db.exec('COMMIT');
    }catch(error){
      db.exec('ROLLBACK');
      throw error;
    }finally{
      source.close();
    }
    return {...count,skipped:sessions.length-fresh.length};
  }
  return {relayImportInfo,importRelay};
}
