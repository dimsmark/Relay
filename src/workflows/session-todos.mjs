// Explicit agent progress, persisted as complete streamed blocks arrive.
import {createHash} from 'node:crypto';

export function todoUpdates(text){
  const updates=[];
  for(const match of String(text||'').matchAll(/(?:^|\n)```relay-todos\s*\n([\s\S]*?)\n```/g)){
    try{
      const value=JSON.parse(match[1]);
      if(!Array.isArray(value.items)||value.items.length>40)continue;
      const items=value.items.filter(i=>i&&typeof i.id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(i.id)&&typeof i.text==='string'&&i.text.trim()&&i.text.length<=300&&['pending','in_progress','done','blocked'].includes(i.status));
      // The same status may recur later (e.g. reopen an item after a failed check).
      // Its ordinal distinguishes a new update from replaying the growing stream.
      if(items.length===value.items.length)updates.push({key:updates.length+':'+createHash('sha256').update(match[1]).digest('hex'),items});
    }catch{}
  }
  return updates;
}

export function todoStore(db){
  db.exec(`CREATE TABLE IF NOT EXISTS session_todos (
    session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    agent TEXT NOT NULL, item TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL,
    task INTEGER, updated INTEGER NOT NULL, PRIMARY KEY(session,agent,item));
    CREATE TABLE IF NOT EXISTS todo_events (
    message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    hash TEXT NOT NULL, PRIMARY KEY(message,hash));`);
  if(!db.prepare('PRAGMA table_info(session_todos)').all().some(c=>c.name==='archived'))db.exec('ALTER TABLE session_todos ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  const list=db.prepare('SELECT agent,item AS id,text,status,task,updated,archived FROM session_todos WHERE session=? ORDER BY updated,rowid');
  const put=db.prepare(`INSERT INTO session_todos(session,agent,item,text,status,task,updated) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(session,agent,item) DO UPDATE SET text=excluded.text,status=excluded.status,task=excluded.task,
    updated=CASE WHEN text<>excluded.text OR status<>excluded.status THEN excluded.updated ELSE updated END,
    archived=CASE WHEN excluded.status='done' THEN archived ELSE 0 END`);
  function syncTodos(message,text){
    if(!String(text||'').includes('```relay-todos'))return;
    const row=db.prepare('SELECT session,author,task FROM messages WHERE id=?').get(message);
    if(!row||!['codex','claude'].includes(row.author))return;
    for(const event of todoUpdates(text)){
      if(db.prepare('SELECT 1 FROM todo_events WHERE message=? AND hash=?').get(message,event.key))continue;
      db.exec('SAVEPOINT relay_todos');
      try{
        for(const item of event.items)put.run(row.session,row.author,item.id,item.text.trim(),item.status,row.task,Date.now());
        db.prepare('INSERT INTO todo_events VALUES(?,?)').run(message,event.key);
        db.exec('RELEASE relay_todos');
      }catch(error){db.exec('ROLLBACK TO relay_todos; RELEASE relay_todos');throw error;}
    }
  }
  function updateTodo(session,{agent,id,status,action}){
    if(action==='archive_done'){
      db.prepare("UPDATE session_todos SET archived=1 WHERE session=? AND status='done'").run(session);
      return list.all(session);
    }
    if(action==='archive'||action==='restore'){
      const row=db.prepare('SELECT status FROM session_todos WHERE session=? AND agent=? AND item=?').get(session,agent,id);
      if(!row)throw Object.assign(Error('Checklist item not found.'),{status:404});
      if(action==='archive'&&row.status!=='done')throw Object.assign(Error('Only completed items can be archived.'),{status:400});
      db.prepare('UPDATE session_todos SET archived=? WHERE session=? AND agent=? AND item=?').run(action==='archive'?1:0,session,agent,id);
      return list.all(session);
    }
    if(action!==undefined)throw Object.assign(Error('Choose a valid checklist action.'),{status:400});
    if(!['pending','in_progress','done','blocked'].includes(status))throw Object.assign(Error('Choose a valid checklist status.'),{status:400});
    const result=db.prepare('UPDATE session_todos SET status=?,updated=?,archived=0 WHERE session=? AND agent=? AND item=?').run(status,Date.now(),session,agent,id);
    if(!result.changes)throw Object.assign(Error('Checklist item not found.'),{status:404});
    return list.all(session);
  }
  return {sessionTodos:session=>list.all(session),syncTodos,updateTodo};
}

export function todoInstruction(items=[]){
  return 'For multi-step work, keep the session checklist updated with a fenced relay-todos JSON block in your progress messages: '+
    '```relay-todos\n{"items":[{"id":"short-stable-id","text":"Concrete work item","status":"in_progress"}]}\n```\n'+
    'Use pending, in_progress, done or blocked. Emit a complete block when starting or finishing an item, before the next tool call. Reuse each item id when updating it. Items belong to you; omitted items are kept. Mark unfinished work pending or blocked before ending your turn. Keep the list short. Skip this for a simple answer. '+
    'Recent session checklist (agent-reported): '+JSON.stringify(items.filter(i=>!i.archived).slice(-80).map(({agent,id,text,status})=>({agent,id,text,status})));
}
