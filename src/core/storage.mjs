import {capture,continuityStore} from './continuity.mjs';
import {cleanModelOptions} from '../../public/model-options.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { estimate, diagnosticsStore } from './metrics.mjs';
import { providerLimit } from '../agents/provider-limits.mjs';
import { route, routes, stageAccess, legacyModes, agentIds, attachedMode, agentsMeta, assignments, section, verdict, objections } from '../../public/routes.js';
import {summary, parseOptions} from '../../public/markdown.js';
import { checkAnswers, answersText, skippedText } from '../workflows/questions.mjs';
import { connectionStore } from '../projects/project-connections.mjs';
import { referenceStore } from '../content/references.mjs';
import { galleryStore } from '../content/gallery.mjs';
import { sideChatStore } from '../workflows/side-chats.mjs';
import { relayImportStore, repairImportedKeys } from '../content/relay-import.mjs';
import {todoStore} from '../workflows/session-todos.mjs';

// 'asking': an agent asked the user structured questions; the task continues at the same stage once they answer.
// waiting_limit: a turn was held before it started because its agent's usage limit was recorded.
const recoverable=['error','stopped','interrupted','paused','blocked','asking','waiting_limit'];
const finishedStates=['done','skipped'];
const conflict=message=>Object.assign(new Error(message),{status:409});
const json=(value,fallback)=>{try{return value==null?fallback:JSON.parse(value);}catch{return fallback;}};

export function openStore(directory, defaultFolder) {
  fs.mkdirSync(directory, {recursive:true});
  const db = new DatabaseSync(path.join(directory, 'relay.sqlite'));
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, folder TEXT NOT NULL, updated INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), author TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', state TEXT NOT NULL, detail TEXT, created INTEGER NOT NULL, finished INTEGER, mode TEXT, edits INTEGER DEFAULT 0, model TEXT, input INTEGER, read INTEGER, write INTEGER, output INTEGER, reported REAL, estimated REAL, rates TEXT); CREATE INDEX IF NOT EXISTS session_messages ON messages(session,id); CREATE INDEX IF NOT EXISTS usage_date ON messages(created,author);");
  db.prepare("UPDATE messages SET state='interrupted', detail='Relay closed before this turn finished.', finished=? WHERE state='running'").run(Date.now());
  db.prepare('INSERT OR IGNORE INTO settings VALUES (1,?)').run(JSON.stringify({folder:defaultFolder,rates:{codex:null,claude:null}}));
  const settings = () => JSON.parse(db.prepare('SELECT value FROM settings WHERE id=1').get().value);
  db.exec('CREATE TABLE IF NOT EXISTS provider_limits (agent TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const providerLimits = () => Object.fromEntries(db.prepare('SELECT agent,value FROM provider_limits').all().map(row => [row.agent, JSON.parse(row.value)]));
  const setProviderLimit = (agent, value) => value
    ? db.prepare('INSERT INTO provider_limits VALUES (?,?) ON CONFLICT(agent) DO UPDATE SET value=excluded.value').run(agent, JSON.stringify(value))
    : db.prepare('DELETE FROM provider_limits WHERE agent=?').run(agent);
  // Upgrade existing conversations once, using the time of the original failure.
  if(!settings().providerLimitsImported){
    for(const agent of ['codex','claude']){
      const last=db.prepare('SELECT state,detail,finished,created FROM messages WHERE author=? ORDER BY id DESC LIMIT 1').get(agent);
      if(last?.state==='error') { const limit=providerLimit({message:last.detail||''},last.finished||last.created);if(limit)setProviderLimit(agent,limit); }
    }
    db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...settings(),providerLimitsImported:true}));
  }
  db.exec('CREATE TABLE IF NOT EXISTS phone_pairing (id INTEGER PRIMARY KEY CHECK(id=1), address TEXT NOT NULL, digest TEXT, expires INTEGER)');
  const phonePairing = () => db.prepare('SELECT address,digest,expires FROM phone_pairing WHERE id=1').get();
  const rememberPhoneAddress = address => db.prepare('INSERT INTO phone_pairing(id,address) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET address=excluded.address').run(address);
  const rememberPhoneSession = (digest,expires) => db.prepare('UPDATE phone_pairing SET digest=?,expires=? WHERE id=1').run(digest,expires);
  const folderKey = folder => process.platform === 'win32' ? path.normalize(folder).toLowerCase() : path.normalize(folder);
  // Compare folders by their canonical location so 8.3 short names and symlinks match the stored path.
  const canonical = folder => fs.existsSync(folder) ? fs.realpathSync.native(folder) : path.normalize(folder);
  const columns = table => new Set(db.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name));
  const addColumns = (table, defs) => { const have=columns(table); for(const [name,type] of Object.entries(defs)) if(!have.has(name)) db.exec('ALTER TABLE '+table+' ADD COLUMN '+name+' '+type); };
  db.exec('CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, folder_key TEXT UNIQUE NOT NULL)');
  const project = id => db.prepare('SELECT id,name,folder FROM projects WHERE id=?').get(id);
  const byFolder = folder => db.prepare('SELECT id,name,folder FROM projects WHERE folder_key=?').get(folderKey(canonical(folder)));
  function createProject(name,folder) {
    if(byFolder(folder))throw conflict('This folder already has a project. Select it in the project menu.');
    const id=randomUUID();
    db.prepare('INSERT INTO projects VALUES (?,?,?,?)').run(id,name,folder,folderKey(folder));
    return project(id);
  }
  function importFolder(folder){
    const real=canonical(folder);
    return byFolder(real)||createProject(path.basename(real)||real,real);
  }
  let defaultProject;
  db.exec('BEGIN');
  try{
    defaultProject=importFolder(settings().folder);
    if(!columns('messages').has('access')){
      db.exec("ALTER TABLE messages ADD COLUMN access TEXT; UPDATE messages SET access=CASE WHEN edits=1 THEN 'project' ELSE 'read' END WHERE author<>'user'");
    }
    // Stage records: which task and route step produced a message, the attempt number, and recorded evidence.
    addColumns('messages',{stage:'TEXT',task:'INTEGER',step:'INTEGER',attempt:'INTEGER',files:'TEXT',checks:'TEXT',attachments:'TEXT',updated:'INTEGER',delivered:'INTEGER',submission:'TEXT',version:'INTEGER',receipt:'INTEGER'});
    // Run records (session health): when the agent last produced output, the model the turn was launched
    // with ('' = the CLI default; NULL = not recorded, older turns), and whether `model` came from the
    // provider ('reported') or was filled in from the configuration ('configured').
    addColumns('messages',{activity:'INTEGER',configured:'TEXT',model_source:'TEXT',usage_partial:'INTEGER DEFAULT 0'});
    // Whether this run's provider stream reports child agents (1), does not (0), or it predates tracking (NULL).
    addColumns('messages',{continuity:'TEXT',child_tracking:'INTEGER'});
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS message_submission ON messages(submission) WHERE submission IS NOT NULL');
    // Every change to a message records when it happened, so the app can fetch only what changed.
    db.exec(`CREATE TRIGGER IF NOT EXISTS messages_touch_insert AFTER INSERT ON messages WHEN NEW.updated IS NULL
        BEGIN UPDATE messages SET updated=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER) WHERE id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS messages_touch_update AFTER UPDATE ON messages WHEN NEW.updated IS OLD.updated
        BEGIN UPDATE messages SET updated=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER) WHERE id=NEW.id; END;`);
    if(!columns('sessions').has('project_id'))
      db.exec('ALTER TABLE sessions ADD COLUMN project_id TEXT REFERENCES projects(id)');
    for(const {folder} of db.prepare('SELECT DISTINCT folder FROM sessions WHERE project_id IS NULL').all()){
      const p=importFolder(folder);
      db.prepare('UPDATE sessions SET project_id=?,folder=? WHERE folder=? AND project_id IS NULL').run(p.id,p.folder,folder);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS sessions_by_project ON sessions(project_id,updated);
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request_key TEXT UNIQUE NOT NULL,
      session TEXT NOT NULL REFERENCES sessions(id), text TEXT NOT NULL, mode TEXT NOT NULL,
      access TEXT NOT NULL, settings TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued'
    );
    CREATE INDEX IF NOT EXISTS tasks_by_state ON tasks(state,id);`);
    // Durable task record: timestamps, recovery lineage (root/parent), resume point and agent override.
    addColumns('tasks',{created:'INTEGER',started:'INTEGER',finished:'INTEGER',root:'INTEGER',parent:'INTEGER',kind:"TEXT NOT NULL DEFAULT 'new'",start_step:'INTEGER NOT NULL DEFAULT 0',override:'TEXT',attachments:'TEXT',note:'TEXT'});
    // side=1: a read-only question asked while other work runs ("Ask Codex now"). It runs next to the
    // project's main task, is never the session's "current task" and takes no follow-ups or recovery.
    addColumns('tasks',{alongside:'TEXT',shared_changes:'INTEGER NOT NULL DEFAULT 0',side:'INTEGER NOT NULL DEFAULT 0'});
    db.exec(`UPDATE tasks SET root=id WHERE root IS NULL;
    CREATE INDEX IF NOT EXISTS tasks_by_session ON tasks(session,id);
    CREATE INDEX IF NOT EXISTS messages_by_task ON messages(task,step);
    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'accepted', source TEXT NOT NULL DEFAULT 'user', created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS decisions_by_project ON decisions(project_id,id);
    COMMIT`);
  }catch(e){db.exec('ROLLBACK');throw e;}
  const now=Date.now();
  db.prepare("UPDATE tasks SET state='interrupted', finished=coalesce(finished,?) WHERE state='running'").run(now);
  // wait: for a task in waiting_limit, what it waits for: {agent, model, resetAt, stage, step, since,
  // attempted (the reset Relay already resumed it for, so one reset starts it once)}.
  addColumns('tasks',{wait:'TEXT'});
  // Task keys from an earlier import that name the wrong task or message (see relay-import.mjs).
  repairImportedKeys(db,path.join(directory,'relay.sqlite'));
  /* ---------- Child agents (see createParser in agents.mjs) ---------- */
  // One row per child agent a turn started, linked to that turn's message. Never shown as transcript
  // messages. provider_ref is the provider's id for the child, unique within its turn; parent_ref is the
  // child that started it (nested delegation), or NULL when the turn's own agent started it.
  db.exec(`CREATE TABLE IF NOT EXISTS child_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, message INTEGER NOT NULL REFERENCES messages(id), provider_ref TEXT NOT NULL,
      parent_ref TEXT, task_ref TEXT, label TEXT, assignment TEXT, model TEXT, model_source TEXT, state TEXT NOT NULL,
      detail TEXT, depth INTEGER, started INTEGER, finished INTEGER, last_output INTEGER, UNIQUE(message,provider_ref)
    );
    CREATE INDEX IF NOT EXISTS child_runs_by_message ON child_runs(message);`);
  db.prepare("UPDATE child_runs SET state='interrupted', detail='Relay closed before this child agent reported finishing.', finished=coalesce(finished,?) WHERE state='running'").run(now);
  const saveChild=(message,c)=>db.prepare(`INSERT INTO child_runs(message,provider_ref,parent_ref,task_ref,label,assignment,model,model_source,state,detail,depth,started,finished,last_output)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(message,provider_ref) DO UPDATE SET parent_ref=coalesce(excluded.parent_ref,parent_ref),
      task_ref=coalesce(excluded.task_ref,task_ref),label=coalesce(excluded.label,label),assignment=coalesce(excluded.assignment,assignment),
      model=coalesce(excluded.model,model),model_source=coalesce(excluded.model_source,model_source),
      state=CASE WHEN child_runs.state='running' THEN excluded.state ELSE child_runs.state END,detail=CASE WHEN child_runs.state='running' THEN coalesce(excluded.detail,detail) ELSE detail END,
      depth=coalesce(excluded.depth,depth),finished=coalesce(finished,excluded.finished),last_output=max(coalesce(last_output,0),coalesce(excluded.last_output,0))`)
    .run(message,String(c.ref),c.parent??null,c.task??null,c.label||null,c.assignment||null,c.model??null,c.modelSource??null,c.state||'running',c.detail??null,c.depth??null,c.started??Date.now(),c.finished??null,c.lastOutput??null);
  // A turn that ends takes its children with it: any still marked running never reported finishing.
  const closeChildren=message=>db.prepare("UPDATE child_runs SET state='interrupted', detail='Still running when its parent turn ended; it never reported finishing.', finished=? WHERE message=? AND state='running'").run(Date.now(),message);
  const childRuns=sessionId=>db.prepare('SELECT c.id,c.message,c.provider_ref AS ref,c.parent_ref AS parent,c.task_ref AS task,c.label,c.assignment,c.model,c.model_source,c.state,c.detail,c.depth,c.started,c.finished,c.last_output AS lastOutput FROM child_runs c JOIN messages m ON m.id=c.message WHERE m.session=? ORDER BY c.id DESC LIMIT 500').all(sessionId).reverse();
  /* ---------- Build together (pair.mjs) ---------- */
  // Per durable task (root): who = 'base' (baseline commit and repository), 'claude'/'codex' (worktree,
  // branch, commit, changed files, the review of that commit) or 'merge' (merge worktree and outcome).
  db.exec('CREATE TABLE IF NOT EXISTS pair_work (root INTEGER NOT NULL, who TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(root,who))');
  const pairWork=root=>Object.fromEntries(db.prepare('SELECT who,data FROM pair_work WHERE root=?').all(root).map(r=>[r.who,json(r.data,{})]));
  db.exec('CREATE TABLE IF NOT EXISTS collaboration_work (root INTEGER PRIMARY KEY, data TEXT NOT NULL)');
  const collaborationWork=root=>json(db.prepare('SELECT data FROM collaboration_work WHERE root=?').get(root)?.data,null);
  const saveCollaborationWork=(root,value)=>db.prepare('INSERT INTO collaboration_work(root,data) VALUES(?,?) ON CONFLICT(root) DO UPDATE SET data=excluded.data').run(root,JSON.stringify(value));
  const savePairWork=(root,who,patch)=>{
    const current=json(db.prepare('SELECT data FROM pair_work WHERE root=? AND who=?').get(root,who)?.data,{});
    db.prepare('INSERT INTO pair_work(root,who,data,updated) VALUES(?,?,?,?) ON CONFLICT(root,who) DO UPDATE SET data=excluded.data,updated=excluded.updated').run(root,who,JSON.stringify({...current,...patch}),Date.now());
  };
  // Saved work of every Build together task in a session, for Details → Separate copies.
  const pairWorkFor=sessionId=>db.prepare('SELECT DISTINCT coalesce(t.root,t.id) root FROM tasks t WHERE t.session=? AND t.mode=?').all(sessionId,'pair')
    .map(r=>({root:r.root,...pairWork(r.root)})).filter(w=>w.base);
  /* ---------- Permission requests (permissions.mjs) ---------- */
  // The masked action the user saw and the outcome. The agent's raw tool input stays in memory only.
  // A request still pending when Relay closed was never answered: its agent process is gone, so it
  // becomes "interrupted" (denied) and is never approved or replayed.
  db.exec('CREATE TABLE IF NOT EXISTS permission_requests (id TEXT PRIMARY KEY, message INTEGER, task INTEGER, session TEXT, project TEXT, agent TEXT NOT NULL, data TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL, decided INTEGER); CREATE INDEX IF NOT EXISTS permission_by_session ON permission_requests(session,created)');
  db.prepare("UPDATE permission_requests SET state='interrupted',decided=? WHERE state='pending'").run(now);
  const permissionRow=r=>r&&{...json(r.data,{}),id:r.id,message:r.message,task:r.task,session:r.session,project:r.project,agent:r.agent,state:r.state,created:r.created,decided:r.decided};
  const savePermission=r=>{
    const {input,id,message,task,session,project,agent,state,created,decided,...rest}=r;
    db.prepare('INSERT INTO permission_requests(id,message,task,session,project,agent,data,state,created,decided) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,state=excluded.state,decided=excluded.decided')
      .run(id,message??null,task??null,session??null,project??null,agent,JSON.stringify(rest),state,created,decided??null);
  };
  const permission=id=>permissionRow(db.prepare('SELECT * FROM permission_requests WHERE id=?').get(id));
  const permissionsFor=sessionId=>db.prepare('SELECT * FROM permission_requests WHERE session=? ORDER BY created DESC LIMIT 100').all(sessionId).map(permissionRow).reverse();
  // A short line from Relay itself in the conversation (not an agent turn).
  function relayNote(sessionId,taskId,step,stage,text){
    const id=startAgent(sessionId,'relay',null,false,null,'read',stage,taskId,step);
    db.prepare("UPDATE messages SET state='done',text=?,finished=? WHERE id=?").run(text,Date.now(),id);
    return id;
  }
  const projects=()=>db.prepare('SELECT id,name,folder FROM projects ORDER BY name COLLATE NOCASE, folder').all();
  // archived=1: hidden from the session lists until restored (sending a message in it restores it).
  addColumns('sessions',{archived:'INTEGER NOT NULL DEFAULT 0'});
  // seen: the newest finished task whose result was on screen (the Quest Board's Done column lists the rest).
  // Everything finished before this column existed counts as seen.
  if(!columns('sessions').has('seen')){
    addColumns('sessions',{seen:'INTEGER NOT NULL DEFAULT 0'});
    db.exec("UPDATE sessions SET seen=coalesce((SELECT max(id) FROM tasks WHERE session=sessions.id AND side=0 AND state='done'),0)");
  }
  function markSeen(projectId,sessionId,taskId){
    if(!db.prepare("SELECT 1 FROM tasks t JOIN sessions s ON s.id=t.session WHERE t.id=? AND t.side=0 AND t.state='done' AND s.id=? AND s.project_id=?").get(taskId,sessionId,projectId))
      throw Object.assign(new Error('Choose a finished task in this session.'),{status:404});
    db.prepare('UPDATE sessions SET seen=max(seen,?) WHERE id=?').run(taskId,sessionId);
  }
  const sessions = (projectId=defaultProject.id,{archived=false}={}) => db.prepare(`SELECT s.*,
      (SELECT state FROM tasks t WHERE t.session=s.id ORDER BY t.id DESC LIMIT 1) AS task_state,
      (SELECT count(*) FROM tasks t WHERE t.session=s.id AND t.state='queued') AS queued,
      (SELECT id FROM tasks t WHERE t.session=s.id AND t.side=0 ORDER BY t.id DESC LIMIT 1) AS last_task,
      (SELECT mode FROM tasks t WHERE t.session=s.id AND t.side=0 ORDER BY t.id DESC LIMIT 1) AS last_mode,
      (SELECT parent FROM side_chats c WHERE c.id=s.id) AS side_parent
    FROM sessions s WHERE project_id=? AND archived=? ORDER BY updated DESC`).all(projectId,+!!archived);
  const session = id => db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
  const cardFields=`SELECT t.id,t.session,s.title,s.project_id AS project,t.mode,t.state,
    substr(t.text,1,110) AS summary,t.finished FROM tasks t JOIN sessions s ON s.id=t.session`;
  function questBoard(projectId){
    const cards=db.prepare(cardFields+` WHERE s.archived=0 AND
      (t.state IN ('running','queued') OR (t.state IN ('asking','paused','blocked','waiting_limit')
       AND t.id=(SELECT max(id) FROM tasks WHERE session=t.session AND side=0))
       OR (t.state='done' AND t.id>s.seen
       AND t.id=(SELECT max(id) FROM tasks WHERE session=t.session AND side=0 AND state<>'cancelled')))
      ORDER BY t.id`).all();
    const progress=db.prepare("SELECT count(*) total,count(*) FILTER(WHERE status='done') done FROM session_todos WHERE session=? AND archived=0");
    for(const card of cards)if(card.state==='running')Object.assign(card,progress.get(card.session));
    const {completed}=db.prepare("SELECT count(*) completed FROM tasks t JOIN sessions s ON s.id=t.session WHERE s.project_id=? AND t.state='done'").get(projectId);
    return {cards,completed};
  }
  const questHistory=(projectId,before)=>db.prepare(cardFields+
    " WHERE s.project_id=? AND t.state='done' AND t.id<? ORDER BY t.id DESC LIMIT 50").all(projectId,before);
  db.exec(`CREATE TABLE IF NOT EXISTS claude_sessions (
    session TEXT PRIMARY KEY REFERENCES sessions(id), source_id TEXT NOT NULL, source_folder TEXT NOT NULL,
    archive TEXT NOT NULL, native_id TEXT UNIQUE NOT NULL, ready INTEGER NOT NULL DEFAULT 0,
    cursor INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL, request_key TEXT UNIQUE NOT NULL
  )`);
  // protocol: the version of the question format this saved session has already been told about.
  addColumns('claude_sessions',{protocol:'INTEGER'});
  const claudeSession = id => db.prepare('SELECT * FROM claude_sessions WHERE session=?').get(id);
  const claudeAttachment = key => db.prepare('SELECT c.session,s.project_id FROM claude_sessions c JOIN sessions s ON s.id=c.session WHERE c.request_key=?').get(key);
  function attachClaude(projectId, source, requestKey) {
    const owner=project(projectId);
    if(!owner)throw new Error('Project not found.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous=claudeAttachment(requestKey);
      if(previous){
        if(previous.project_id!==projectId)throw conflict('This attachment belongs to another project.');
        db.exec('COMMIT');return previous.session;
      }
      const id=ensureSession(null,source.title,owner.folder,projectId,Date.now());
      db.prepare('INSERT INTO claude_sessions(session,source_id,source_folder,archive,native_id,size,request_key) VALUES(?,?,?,?,?,?,?)')
        .run(id,source.sourceId,source.sourceFolder,source.archive,randomUUID(),source.size,requestKey);
      db.exec('COMMIT');return id;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  function claudeStarted(id,nativeId) {
    const binding=claudeSession(id);
    if(!binding || nativeId!==binding.native_id)throw new Error('Claude returned an unexpected session ID. Continuation stopped.');
    db.prepare('UPDATE claude_sessions SET ready=1 WHERE session=?').run(id);
  }
  function finishClaude(id,message,text,protocol=null) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if(!claudeSession(id)?.ready)throw new Error('Claude did not confirm its saved session.');
      db.prepare("UPDATE messages SET state='done',text=?,detail=NULL,continuity=?,finished=? WHERE id=? AND session=?").run(text,capture(text),Date.now(),message,id);
      closeChildren(message);
      // The cursor is this turn's own message: everything before it was in the prompt, and anything
      // that arrived while the turn ran has a higher id, so it stays pending for Claude's next turn.
      db.prepare('UPDATE claude_sessions SET cursor=?,protocol=coalesce(?,protocol) WHERE session=?').run(message,protocol,id);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  // Codex thread resume (agent-threads.mjs, docs/AGENT-THREADS.md): one row per session and agent.
  // thread: the CLI's thread ID (null after a reset); config: what the thread depends on; cursor/open: the
  // agent's own last message and earlier messages still running then (what the thread has not seen);
  // head: a hash of the project context it was given; files: the file fingerprint at the end of its last turn;
  // totals: the thread's cumulative usage, which the CLI reports instead of per-turn usage after a resume.
  db.exec(`CREATE TABLE IF NOT EXISTS agent_threads (
    session TEXT NOT NULL REFERENCES sessions(id), agent TEXT NOT NULL, thread TEXT, config TEXT,
    cursor INTEGER NOT NULL DEFAULT 0, open TEXT, head TEXT, task INTEGER, files TEXT, totals TEXT,
    turns INTEGER NOT NULL DEFAULT 0, context_tokens INTEGER, context_window INTEGER,
    updated INTEGER NOT NULL, last_reset TEXT, PRIMARY KEY(session,agent))`);
  const threadRow=r=>r&&{...r,open:json(r.open,[]),files:json(r.files,null),totals:json(r.totals,null)};
  const agentThread=(sessionId,agent)=>threadRow(db.prepare('SELECT * FROM agent_threads WHERE session=? AND agent=?').get(sessionId,agent));
  function saveAgentThread(sessionId,agent,t){
    db.prepare(`INSERT INTO agent_threads(session,agent,thread,config,cursor,open,head,task,files,totals,turns,context_tokens,context_window,updated,last_reset)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(session,agent) DO UPDATE SET thread=excluded.thread,config=excluded.config,cursor=excluded.cursor,
      open=excluded.open,head=excluded.head,task=excluded.task,files=excluded.files,totals=excluded.totals,turns=excluded.turns,
      context_tokens=excluded.context_tokens,context_window=excluded.context_window,updated=excluded.updated,last_reset=excluded.last_reset`)
      .run(sessionId,agent,t.thread??null,t.config??null,t.cursor??0,JSON.stringify(t.open||[]),t.head??null,t.task??null,
        t.files?JSON.stringify(t.files):null,t.totals?JSON.stringify(t.totals):null,t.turns??0,t.context_tokens??null,t.context_window??null,Date.now(),t.last_reset??null);
  }
  // Reset agent context: the next turn starts a fresh thread with the full prompt. Refused while the session runs a task.
  function resetAgentThread(sessionId,agent,reason='reset'){
    if(db.prepare("SELECT 1 FROM tasks WHERE state='running' AND session=?").get(sessionId))throw conflict('This session has a running task. Wait for it to finish or stop it first.');
    db.prepare(`INSERT INTO agent_threads(session,agent,updated,last_reset) VALUES(?,?,?,?) ON CONFLICT(session,agent) DO UPDATE SET
      thread=NULL,totals=NULL,turns=0,context_tokens=NULL,context_window=NULL,updated=excluded.updated,last_reset=excluded.last_reset`).run(sessionId,agent,Date.now(),reason);
    return agentThreads(sessionId);
  }
  // The app's view (/api/session → agentThreads): null when the agent never had a thread in this session.
  function agentThreads(sessionId){
    const view=r=>r?{active:!!r.thread,turns:r.turns,contextTokens:r.context_tokens??null,updated:r.updated,lastReset:r.last_reset||null}:null;
    const claude=view(agentThread(sessionId,'claude'));
    return {codex:view(agentThread(sessionId,'codex')),...(claude?{claude}:{})};
  }
  // With since (a server timestamp), only messages added or changed from then on.
  const messageColumns='id,author,text,state,detail,created,finished,mode,edits,access,stage,task,step,attempt,files,checks,attachments,delivered,receipt,version,model,input,read,write,output,reported,estimated,activity,configured,model_source,child_tracking,(submission LIKE \'answers:%\') AS answers';
  const messages = (id,since=0,from=0) => db.prepare('SELECT '+messageColumns+' FROM messages WHERE session=? AND (?=0 OR updated>=?) AND id>=? ORDER BY id').all(id,since,since,from)
    .map(m=>({...m,files:json(m.files,null),checks:json(m.checks,null),attachments:json(m.attachments,null)}));
  function messagePage(id,{before=0,through=0,limit=50}={}){
    if(through&&!db.prepare('SELECT 1 FROM messages WHERE session=? AND id=?').get(id,through))throw Object.assign(new Error('Message not found in this session.'),{status:404});
    const rows=db.prepare('SELECT '+messageColumns+' FROM messages WHERE session=? AND (?=0 OR id<?) AND (?=0 OR id<=?) ORDER BY id DESC LIMIT ?').all(id,before,before,through,through,limit+1);
    const hasOlder=rows.length>limit;
    if(hasOlder)rows.pop();
    const shaped=rows.reverse().map(m=>({...m,files:json(m.files,null),checks:json(m.checks,null),attachments:json(m.attachments,null)}));
    return {messages:shaped,hasOlder,before:shaped[0]?.id||null};
  }
  // Control records are independent of transcript pages. Large prose and attachments
  // stay out of these records; keep exact parsed values used by recovery and review controls.
  function messageControls(id,since=0){
    return messages(id,since).map(({text,attachments,...m})=>({...m,text:'',control:{
      summary:summary(text,160),verdict:verdict(text),objections:objections(text),assignments:assignments(text),options:parseOptions(text),
      followUps:[...new Set((section(text,'follow-?ups?|suggested next (steps|tasks)')||'').split('\n').map(l=>l.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)/)?.[1]?.replace(/\*\*/g,'').trim()).filter(t=>t&&!/^(none|n\/a)\b/i.test(t)))].slice(0,3),
      sections:Object.fromEntries(['chosen approach','remaining uncertainty','next action','acceptance checks?','goal','constraints','assumptions','blockers'].map(name=>[name,section(text,name)?.slice(0,1400)??null]))
    }}));
  }
  function wakeAgent(projectId,agent,detectedAt,taskId=null){
    db.exec('BEGIN IMMEDIATE');
    try{
      const lim=providerLimits()[agent];
      if(!lim||lim.detectedAt!==detectedAt)throw conflict('The recorded limit changed. Refresh and try again.');
      let result=null;
      if(taskId!=null){
        const point=recoveryPoint(projectId,taskId);
        if(!['waiting_limit','error'].includes(point.task.state)|| (point.task.wait?.agent||point.message?.author)!==agent)throw conflict('This task is not waiting for this agent.');
        result=recover(projectId,taskId,'retry',null,null);
      }
      for(const w of limitWaits())if(w.wait.agent===agent){
        db.prepare('UPDATE tasks SET wait=? WHERE id=?').run(JSON.stringify({...w.wait,manualHold:true}),w.id);
      }
      setProviderLimit(agent,{...lim,manualWakeAt:Date.now(),alert:false});
      db.exec('COMMIT');return {ok:true,...result};
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  // claudeModel/codexModel: the models this task runs with (its settings copy); '' or null means the CLI default.
  const taskColumns="t.id,t.session,t.text,t.mode,t.access,t.state,t.created,t.started,t.finished,t.root,t.parent,t.kind,t.start_step,t.override,t.attachments,t.note,t.wait,t.side,json_extract(t.settings,'$.claudeModel') AS claudeModel,json_extract(t.settings,'$.codexModel') AS codexModel";
  const shapeTask=t=>t&&({...t,override:json(t.override,null),attachments:json(t.attachments,null),wait:json(t.wait,null),
    ...(t.mode==='collaborate'?{collaboration:((w)=>w?{phase:w.phase,round:w.round,parallel:w.parallel}:null)(collaborationWork(t.root??t.id))}:{})});
  const tasks = sessionId => db.prepare('SELECT '+taskColumns+' FROM tasks t WHERE t.session=? ORDER BY t.id').all(sessionId).map(shapeTask);
  const task = id => shapeTask(db.prepare('SELECT '+taskColumns+',t.settings,s.project_id AS projectId FROM tasks t JOIN sessions s ON s.id=t.session WHERE t.id=?').get(id));
  function ensureSession(id,text,folder,projectId,now) {
    if(id){
      if(!db.prepare('UPDATE sessions SET updated=?,archived=0 WHERE id=? AND project_id=?').run(now,id,projectId).changes)throw new Error('Session is outside this project.');
      return id;
    }
    const owner=project(projectId);
    if(!owner || folderKey(canonical(owner.folder))!==folderKey(canonical(folder)))throw new Error('Project folder mismatch.');
    id=randomUUID();
    db.prepare('INSERT INTO sessions(id,title,folder,updated,project_id) VALUES (?,?,?,?,?)').run(id,text.trim().replace(/\s+/g,' ').slice(0,78),owner.folder,now,projectId);
    return id;
  }
  function begin(id, text, mode, edits, folder, projectId=defaultProject.id) {
    const now = Date.now();
    db.exec('BEGIN');
    try {
      id=ensureSession(id,text,folder,projectId,now);
      db.prepare("INSERT INTO messages (session,author,text,state,created,mode,edits) VALUES (?,'user',?,'done',?,?,?)").run(id,text,now,mode,+edits);
      db.exec('COMMIT');
      return id;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const insertTask=db.prepare('INSERT INTO tasks(request_key,session,text,mode,access,settings,created,root,parent,kind,start_step,override,attachments) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const attachmentJSON=list=>list?.length?JSON.stringify(list):null;
  // team (optional): the Team setup chosen before the session's first message; saved with the session.
  function enqueue({requestKey,projectId,sessionId,text,mode,access,settings,attachments,side=false,team=null,alongside=null}) {
    const attached=!!(sessionId&&claudeSession(sessionId));
    if(side)checkSide(sessionId,mode,access,attached);
    if(team!=null)team=cleanTeam(team);
    // A skipped setup (nothing filled in) saves nothing, so the project's last real team still fills in the next one.
    if(team&&!team.codex.model&&!team.codex.roles&&!team.claude.model&&!team.claude.roles&&!team.both.roles&&!team.codex.options?.effort&&!team.codex.options?.speed&&!team.claude.options?.effort&&!team.claude.options?.speed)team=null;
    db.exec('BEGIN IMMEDIATE');
    try{const result=insertNew({requestKey,projectId,sessionId,text,mode,access,settings,attachments,side,attached,team,alongside});db.exec('COMMIT');return result;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }
  // A side question: one agent, read-only, in an existing session that isn't an attached Claude session.
  function checkSide(sessionId,mode,access,attached){
    if(!sessionId)throw conflict('Ask now needs an open conversation.');
    if(attached)throw conflict('Ask now isn’t available in an attached Claude session.');
    if(!['codex','claude'].includes(mode)||access!=='read')throw conflict('A question asked now goes to one agent, read-only.');
  }
  // The body of enqueue, inside the caller's transaction.
  function insertNew({requestKey,projectId,sessionId,text,mode,access,settings,attachments,side,attached,team=null,alongside=null}) {
    // A side chat (side-chats.mjs) is read-only and runs one turn at a time: every task in it, however it was
    // submitted (/api/side-chats, /api/run, Ask now), must be a side question to one agent with read-only access.
    if(sessionId&&db.prepare('SELECT 1 FROM side_chats WHERE id=?').get(sessionId)&&(!side||access!=='read'||!['codex','claude'].includes(mode)))
      throw conflict('A side chat is read-only: ask one agent (Claude Code or Codex) a question there. Use the main conversation to change files.');
    if(attached){
      mode=attachedMode(mode);
      if(!mode)throw conflict('Choose Ask Claude or Consult Codex in this saved conversation.');
    }else if(routes[mode]?.attachedOnly)throw conflict('This workflow needs an attached Claude session.');
      const previous=db.prepare('SELECT t.*,s.project_id FROM tasks t JOIN sessions s ON s.id=t.session WHERE request_key=?').get(requestKey);
      if(previous){
        if(previous.project_id!==projectId || (sessionId && sessionId!==previous.session) || previous.text!==text || (attached?attachedMode(previous.mode):previous.mode)!==mode || previous.access!==access || (previous.attachments??null)!==attachmentJSON(attachments) || !!previous.side!==!!side)
          throw conflict('This submission ID was already used for a different message.');
        return {task:previous.id,session:previous.session,side:!!previous.side};
      }
      const now=Date.now();
      const id=ensureSession(sessionId,text,project(projectId).folder,projectId,now);
      if(team&&!side)writeTeam(id,projectId,team);
      settings=withTeamModels(settings,sessionTeam(id));
      const row=insertTask.run(requestKey,id,text,mode,access,JSON.stringify(settings),now,null,null,'new',0,null,attachmentJSON(attachments));
      const taskId=Number(row.lastInsertRowid);
      db.prepare('UPDATE tasks SET root=?,side=?,alongside=? WHERE id=?').run(taskId,+!!side,
        !side&&Array.isArray(alongside)?JSON.stringify(alongside.filter(Number.isSafeInteger)):null,taskId);
      return {task:taskId,session:id,side:!!side};
  }
  // "Ask now" on a follow-up that is still waiting for the running task's next turn: withdraw it from
  // that task and ask it as a side question instead, in one transaction (it can't go to both).
  function askDirection(projectId,sessionId,messageId,agent,settings){
    const mode=agent==='claude'?'claude':'codex';
    checkSide(sessionId,mode,'read',!!claudeSession(sessionId));
    db.exec('BEGIN IMMEDIATE');
    try{
      const m=db.prepare("SELECT m.id,m.text,m.attachments,m.stage,m.delivered FROM messages m JOIN sessions s ON s.id=m.session WHERE m.id=? AND m.session=? AND s.project_id=?").get(messageId,sessionId,projectId);
      if(!m)throw Object.assign(new Error('Message not found in this session.'),{status:404});
      if(m.stage!=='Direction')throw conflict('This message was already withdrawn.');
      if(m.delivered)throw conflict('This message was already included in an agent turn.');
      db.prepare("UPDATE messages SET stage='Withdrawn',state='skipped',detail=? WHERE id=?").run('Asked separately: '+(mode==='claude'?'Claude Code':'Codex')+' answers it now, next to the running task.',m.id);
      const result=insertNew({requestKey:'ask:'+m.id,projectId,sessionId,text:m.text,mode,access:'read',settings,attachments:json(m.attachments,null),side:true,attached:false});
      db.exec('COMMIT');return result;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  // Where a failed, stopped or interrupted task can resume. Only the latest task of a session is recoverable,
  // and only tasks that recorded their stages (older tasks predate stage tracking).
  // Whether a Build together task resuming at `step` would run on an unusable decision (see recoveryPoint).
  function unusableDecisionAt(taskId,step){
    const st=routes.pair.stages,decide=st.findIndex(x=>x.role==='assign');
    if(decide<0||step<=decide)return false;
    const decided=lineage(taskId).filter(m=>m.state==='done'&&m.step===decide).at(-1);
    if(!decided)return true;
    const a=assignments(decided.text);
    return !a.value||!!a.problem;
  }
  function recoveryPoint(projectId,taskId){
    const t=task(taskId);
    if(!t||t.projectId!==projectId)throw Object.assign(new Error('Task not found in this project.'),{status:404});
    if(t.side)throw conflict('A question asked on the side can’t be retried. Ask it again.');
    if(!recoverable.includes(t.state))throw conflict('Only failed, stopped, paused or blocked tasks can be recovered.');
    const latest=db.prepare('SELECT max(id) id FROM tasks WHERE session=? AND side=0').get(t.session).id;
    if(latest!==t.id)throw conflict('A newer task in this session has replaced this one.');
    if(t.started==null)throw conflict('This task predates recovery support. Send the request again instead.');
    const failed=db.prepare('SELECT id,step,author,text,state FROM messages WHERE task=? AND step IS NOT NULL ORDER BY id DESC LIMIT 1').get(t.id);
    let step=failed&&!finishedStates.includes(failed.state)?failed.step:failed?failed.step+1:t.start_step;
    if(t.mode==='collaborate')step=collaborationWork(t.root??t.id)?.phase??step;
    // Both agents run at once in a parallel stage: if either lane did not finish, that stage is where to resume.
    if(failed&&finishedStates.includes(failed.state)&&routes[t.mode]?.stages[failed.step]?.parallel&&
      db.prepare("SELECT 1 FROM messages WHERE task=? AND step=? AND state NOT IN ('done','skipped') LIMIT 1").get(t.id,failed.step))step=failed.step;
    // A pause may land after a successful final turn but before its follow-ups are read: those follow-ups
    // arrived while the turn ran (before the task stopped), so that stage runs again with them. Direction
    // added after the task stopped (while paused) goes to the next stage, so resume never replays one.
    if(failed?.state==='done'&&lineage(taskId).some(m=>m.stage==='Direction'&&!m.delivered&&(t.finished==null||m.created<=t.finished)))step=failed.step;
    // A blocked task failed verification after its repair round: recovery repeats the repair.
    if(t.state==='blocked'){const repair=(routes[t.mode]?.stages||[]).findLastIndex(x=>x.role==='repair');if(repair>=0)step=repair;}
    // A blocked Build together merge resumes at the review: reviews that could not verify run again, and
    // the merge is re-checked against the saved work.
    if(t.state==='blocked'&&t.mode==='pair'){const review=routes.pair.stages.findIndex(x=>x.role==='cross-review');if(review>=0&&step>review)step=review;}
    // A Build together task past Decide whose effective (latest completed) decision gives nobody usable work
    // (no block, invalid, or both agents null) built nothing; every later stage would skip or stop again.
    // Recovery restarts at Decide. Judged by parsing the saved decision, not by an error message's wording.
    // (A task waiting for answers keeps its stage: the answers belong to the question that was asked.)
    if(t.mode==='pair'&&t.state!=='asking'&&unusableDecisionAt(taskId,step))step=routes.pair.stages.findIndex(x=>x.role==='assign');
    return {task:t,step,message:failed||null,length:route(t.mode).length};
  }
  function enqueueRecovery(projectId,taskId,kind,agent,model){
    db.exec('BEGIN IMMEDIATE');
    try{const result=recover(projectId,taskId,kind,agent,model);db.exec('COMMIT');return result;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }
  // In the conversational flow, a typed answer is enough to continue a question or failed turn.
  // Explicit Stop/Pause and provider-limit waits retain their existing controls.
  function continueCollaboration(projectId,taskId,message){
    const t=task(taskId);
    if(!t||t.projectId!==projectId||t.mode!=='collaborate'||!['asking','error','interrupted','blocked'].includes(t.state))return null;
    db.exec('BEGIN IMMEDIATE');
    try{
      const duplicate=db.prepare('SELECT id,session FROM tasks WHERE request_key=?').get('recover:'+taskId);
      if(duplicate){db.exec('COMMIT');return {task:duplicate.id,session:duplicate.session};}
      const result=recover(projectId,taskId,t.state==='asking'?'answer':'retry',null,null);
      db.prepare("UPDATE questions SET state='answered',answer_message=?,resume_task=?,answered=? WHERE task=? AND state='pending'").run(message,result.task,Date.now(),taskId);
      db.exec('COMMIT');return result;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  // The recovery itself; the caller holds the transaction.
  // model (optional): run the next attempt on this model instead of the one the task was submitted with.
  // Only the model of the agent that runs the recovered step changes; later stages keep it too, since
  // the whole recovered task reads its settings copy. Without model the original selection is kept.
  function recover(projectId,taskId,kind,agent,model){
    {
      if(db.prepare('SELECT 1 FROM tasks WHERE request_key=?').get('recover:'+taskId))throw conflict('Recovery has already started for this task.');
      const point=recoveryPoint(projectId,taskId),t=point.task;
      if(claudeSession(t.session)&&kind==='switch')throw conflict('Retry or skip this consultation step. Start a new @codex message to consult Codex; the saved Claude session keeps its owner.');
      let start=point.step,override=null;
      if(kind==='answer'&&t.state!=='asking')throw conflict('This task is no longer waiting for answers.');
      if(kind!=='answer'&&t.state==='asking')throw conflict('This task is waiting for your answers. Answer or skip its questions to continue.');
      if(kind==='resume'&&t.state!=='paused')throw conflict('Only paused tasks can be resumed.');
      // "limit": resume a task held by a usage limit. Unlike Retry, its turn still checks the limit.
      if(kind==='limit'&&t.state!=='waiting_limit')throw conflict('This task is no longer waiting for a usage limit.');
      if(kind!=='resume'&&t.state==='paused')throw conflict('This task is paused. Resume it to continue.');
      if(kind==='continue')start=point.step+1;
      if(kind==='switch'&&(routes[t.mode]?.stages[point.step]?.parallel||route(t.mode)[point.step]==='relay'))throw conflict('Both agents keep their parts in Build together. Retry this stage instead.');
      if(kind==='switch'){
        const original=route(t.mode)[point.step];
        if(!agentIds.includes(agent)||agent===original)throw Object.assign(new Error('Choose a different agent for this step.'),{status:400});
        override={step:point.step,agent};
      }
      if(start>=point.length)throw conflict('There is no later step to continue to.');
      if(start<0)start=0;
      const key='recover:'+t.id;
      const now=Date.now();
      // The session's current Team setup models apply; an explicit "Retry with model" choice overrides them.
      const recoveredSettings=withTeamModels(json(t.settings,{}),sessionTeam(t.session));
      // A user can raise the total allowance before Retry; the root's spent count is retained.
      if(t.mode==='collaborate')recoveredSettings.collaborationRepairs=settings().collaborationRepairs??recoveredSettings.collaborationRepairs??2;
      let recoveredJSON=JSON.stringify(recoveredSettings),changed=null;
      if(model!=null){
        if(typeof model!=='string')throw Object.assign(new Error('Enter a model name.'),{status:400});
        const runs=override?.step===start?override.agent:route(t.mode)[start];
        const keyName={claude:'claudeModel',codex:'codexModel'}[runs];
        if(!keyName)throw Object.assign(new Error('This step’s agent has no model setting.'),{status:400});
        const copy=json(recoveredJSON,{});
        if((copy[keyName]??'')!==model){copy[keyName]=model;copy[runs+'Options']={effort:'',speed:'standard'};recoveredJSON=JSON.stringify(copy);changed={agent:runs,model};}
      }
      const row=insertTask.run(key,t.session,t.text,t.mode,t.access,recoveredJSON,now,t.root??t.id,t.id,kind,start,override&&JSON.stringify(override),attachmentJSON(t.attachments));
      db.prepare('UPDATE sessions SET updated=?,archived=0 WHERE id=?').run(now,t.session);
      return {task:Number(row.lastInsertRowid),session:t.session,step:start,...(changed?{model:changed}:{})};
    }
  }
  /* ---------- Usage-limit waits ---------- */
  // A turn held before it started: the task keeps its stage and finished work, and waits for the reset.
  const holdTask=(taskId,wait)=>db.prepare('UPDATE tasks SET wait=? WHERE id=?').run(JSON.stringify(wait),taskId);
  // Tasks waiting for a usage limit that can still be resumed: the latest task of their session, with
  // no recovery started for them yet.
  const limitWaits=()=>db.prepare(`SELECT t.id,t.session,t.wait,s.project_id AS projectId FROM tasks t JOIN sessions s ON s.id=t.session
      WHERE t.state='waiting_limit' AND t.id=(SELECT max(id) FROM tasks WHERE session=t.session AND side=0)
      AND NOT EXISTS (SELECT 1 FROM tasks r WHERE r.request_key='recover:'||t.id) ORDER BY t.id`).all().map(r=>({...r,wait:json(r.wait,{})}));
  // Automatic resume after a reset, at most once per reset (key). The marker and the recovery are one
  // transaction; a task that can't be resumed (replaced, stopped) keeps the marker so it isn't retried.
  function autoResume(projectId,taskId,key){
    db.exec('BEGIN IMMEDIATE');
    try{
      const t=task(taskId);
      if(!t||t.projectId!==projectId||t.state!=='waiting_limit'||t.wait?.attempted===key){db.exec('COMMIT');return null;}
      db.prepare('UPDATE tasks SET wait=? WHERE id=?').run(JSON.stringify({...t.wait,attempted:key,attemptedAt:Date.now()}),taskId);
      let result=null;
      try{result=recover(projectId,taskId,'limit',null,null);}catch(error){if(!error.status)throw error;}
      db.exec('COMMIT');return result;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  // Stop a task that waits for a usage limit: it no longer resumes by itself (Retry still works).
  const stopWaiting=(projectId,taskId)=>db.prepare("UPDATE tasks SET state='stopped',note=? WHERE id=? AND state='waiting_limit' AND session IN (SELECT id FROM sessions WHERE project_id=?)")
    .run('Stopped by you while it waited for a usage limit to reset.',taskId,projectId).changes>0;
  // Child agents still running in a task's turns (the "+N helpers" count).
  const runningChildren=taskId=>db.prepare("SELECT count(*) n FROM child_runs c JOIN messages m ON m.id=c.message WHERE m.task=? AND c.state='running'").get(taskId).n;
  /* ---------- Questions from agents (see questions.mjs) ---------- */
  db.exec(`CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request TEXT UNIQUE NOT NULL, session TEXT NOT NULL REFERENCES sessions(id),
      task INTEGER NOT NULL REFERENCES tasks(id), step INTEGER NOT NULL, agent TEXT NOT NULL, message INTEGER NOT NULL,
      questions TEXT NOT NULL, draft TEXT, state TEXT NOT NULL DEFAULT 'pending', answers TEXT, answer_message INTEGER,
      resume_task INTEGER, created INTEGER NOT NULL, answered INTEGER
    );
    CREATE INDEX IF NOT EXISTS questions_by_session ON questions(session,id);`);
  const shapeQuestions=r=>r&&({id:r.id,request:r.request,session:r.session,task:r.task,step:r.step,agent:r.agent,message:r.message,
    questions:json(r.questions,[]),draft:json(r.draft,null),state:r.state,answers:json(r.answers,null),answerMessage:r.answer_message,created:r.created,answered:r.answered,open:!!r.open});
  // "open": still waiting for the user, i.e. its task is asking and nothing newer replaced it.
  const questionSQL=`SELECT q.*,(q.state='pending' AND t.state='asking' AND t.id=(SELECT max(id) FROM tasks WHERE session=q.session AND side=0)) AS open
    FROM questions q JOIN tasks t ON t.id=q.task`;
  const questionsFor=sessionId=>db.prepare(questionSQL+' WHERE q.session=? ORDER BY q.id DESC LIMIT 30').all(sessionId).map(shapeQuestions).reverse();
  // Question rounds already used by one stage of a durable task (all its attempts).
  // With `agent` (a Build together lane): only that agent's rounds, so one lane asking does not use up the
  // other's, and a request nobody could answer (its task ended another way, e.g. a restart, while it was
  // pending) does not count.
  const questionRounds=(taskId,step,agent=null)=>agent
    ?db.prepare("SELECT q.message FROM questions q JOIN tasks t ON t.id=q.task WHERE coalesce(t.root,t.id)=(SELECT coalesce(root,id) FROM tasks WHERE id=?) AND q.step=? AND q.agent=? AND NOT (q.state='pending' AND t.state<>'asking') ORDER BY q.id").all(taskId,step,agent).map(r=>r.message)
    :db.prepare('SELECT q.message FROM questions q JOIN tasks t ON t.id=q.task WHERE coalesce(t.root,t.id)=(SELECT coalesce(root,id) FROM tasks WHERE id=?) AND q.step=? ORDER BY q.id').all(taskId,step).map(r=>r.message);
  // Sessions (any project) whose latest task waits for answers; shown as a count in the studio viewer.
  const openQuestions=()=>db.prepare("SELECT count(*) n FROM tasks t WHERE t.state='asking' AND t.id=(SELECT max(id) FROM tasks WHERE session=t.session AND side=0)").get().n;
  // Finish an agent turn that ended with questions: keep its text, park it as "asked" and store the
  // request. For a saved Claude session this also advances its cursor, exactly as a finished turn does.
  function askQuestions({session:sessionId,task:taskId,step,agent,message,text,questions,continued=false,protocol=null}){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(continued){
        if(!claudeSession(sessionId)?.ready)throw new Error('Claude did not confirm its saved session.');
        db.prepare('UPDATE claude_sessions SET cursor=?,protocol=coalesce(?,protocol) WHERE session=?').run(message,protocol,sessionId);
      }
      db.prepare("UPDATE messages SET state='asked',text=?,detail=NULL,finished=? WHERE id=? AND session=?").run(text,Date.now(),message,sessionId);
      closeChildren(message);
      const request=randomUUID();
      if(questions)db.prepare('INSERT INTO questions(request,session,task,step,agent,message,questions,created) VALUES(?,?,?,?,?,?,?,?)').run(request,sessionId,taskId,step,agent,message,JSON.stringify(questions),Date.now());
      db.exec('COMMIT');return questions?request:null;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  const questionRow=(projectId,request)=>{
    const row=typeof request==='string'?db.prepare(questionSQL+' JOIN sessions s ON s.id=q.session WHERE q.request=? AND s.project_id=?').get(request,projectId):null;
    if(!row)throw Object.assign(new Error('These questions were not found in this project.'),{status:404});
    return row;
  };
  // Draft answers are kept with the request, so they survive a refresh, a restart and a change of device.
  function saveQuestionDraft(projectId,request,draft){
    const row=questionRow(projectId,request);
    if(row.state!=='pending')throw conflict('These questions were already answered.');
    const value={answers:checkAnswers(json(row.questions,[]),draft?.answers,{partial:true}),step:Number.isInteger(draft?.step)?Math.max(0,Math.min(50,draft.step)):0};
    db.prepare("UPDATE questions SET draft=? WHERE id=? AND state='pending'").run(JSON.stringify(value),row.id);
  }
  // Send all answers as one follow-up message and continue the asking stage, in one transaction:
  // a repeated click or a retried request returns the first result and never starts a second turn.
  // Build together: both agents may ask at the same stage (one request each). The task continues once the
  // last pending request is answered or skipped; until then the next request is the open one.
  function answerQuestions(projectId,request,{answers,skip=false,model}={}){
    db.exec('BEGIN IMMEDIATE');
    try{
      const row=questionRow(projectId,request),questions=json(row.questions,[]);
      const checked=skip?null:checkAnswers(questions,answers);
      const state=skip?'skipped':'answered';
      if(row.state!=='pending'){
        if(row.state!==state||(row.answers??null)!==(checked?JSON.stringify(checked):null))throw conflict('These questions were already '+(row.state==='skipped'?'skipped':'answered')+'.');
        db.exec('COMMIT');return {task:row.resume_task??row.task,session:row.session,message:row.answer_message,duplicate:true};
      }
      if(!row.open)throw conflict('This task is no longer waiting for answers. A newer task may have replaced it.');
      const name=agentsMeta[row.agent]?.name||row.agent,t=task(row.task),now=Date.now();
      const text=skip?skippedText(name):answersText(name,questions,checked);
      const others=db.prepare("SELECT count(*) n FROM questions WHERE task=? AND state='pending' AND id<>?").get(row.task,row.id).n;
      const resumed=others?null:recover(projectId,row.task,'answer',null,model);
      const message=Number(db.prepare("INSERT INTO messages(session,author,text,state,created,mode,edits,access,stage,task,submission) VALUES(?,'user',?,'done',?,?,0,?,'Direction',?,?)").run(row.session,text,now,t.mode,t.access,t.id,'answers:'+request).lastInsertRowid);
      db.prepare('UPDATE questions SET state=?,answers=?,answered=?,answer_message=?,resume_task=?,draft=NULL WHERE id=?').run(state,checked?JSON.stringify(checked):null,now,message,resumed?.task??null,row.id);
      db.exec('COMMIT');
      // Another agent's questions are still open: the task keeps waiting (no new attempt yet).
      if(!resumed)return {task:row.task,session:row.session,message,waiting:others};
      return {task:resumed.task,session:row.session,message};
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  // Folder identity for running tasks side by side: the real path (symlinks, junctions and 8.3 short
  // names resolved), compared without case so a case-sensitive folder can't slip past on any platform.
  // A folder that can't be resolved is unknown, and unknown overlaps everything (the task waits).
  const pathKey=folder=>{try{return path.normalize(fs.realpathSync.native(folder)).replace(/[\\/]+$/,'').toLowerCase();}catch{return null;}};
  const overlaps=(a,b)=>a==null||b==null||a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep);
  // Sessions may share a project. Separate projects with overlapping folders still wait.
  // One transaction, so a task is claimed once.
  // A side question (read-only, one agent) ignores projects and folders: it may run next to anything.
  // kinds: which kinds have a free slot ({main, side}); the queue counts each kind separately.
  // Whether a side chat (side-chats.mjs) already has a question running.
  const sideChatBusy=session=>!!db.prepare("SELECT 1 FROM side_chats c JOIN tasks t ON t.session=c.id WHERE c.id=? AND t.state='running' LIMIT 1").get(session);
  function claimNext(busy=[],{main=true,side=true,only=null,alongside=[]}={}){
    db.exec('BEGIN IMMEDIATE');
    try{
      const select="SELECT t.id,t.session,t.text,t.mode,t.access,t.settings,t.root,t.parent,t.kind,t.start_step,t.override,t.attachments,t.side,t.alongside,s.project_id AS projectId,s.folder FROM tasks t JOIN sessions s ON s.id=t.session WHERE state='queued' ORDER BY t.id";
      let task;
      const used=busy.map(b=>({...b,key:pathKey(b.folder)})),waitingSessions=new Set();
      for(const candidate of db.prepare(select).iterate()){
        // Send now selects one existing row without letting it overtake its own session.
        if(only!==null&&candidate.id!==only){
          if(!candidate.side)waitingSessions.add(candidate.session);
          continue;
        }
        // A side chat is one conversation: its next question waits for the previous answer (different side
        // chats, and Ask-now questions in a main conversation, still run side by side).
        if(candidate.side){if(side&&!sideChatBusy(candidate.session)){task=candidate;break;}continue;}
        if(!main)continue;
        if(waitingSessions.has(candidate.session))continue;
        waitingSessions.add(candidate.session);
        if(used.length){
          const key=pathKey(candidate.folder),approved=only===null?(json(candidate.alongside,[])||[]):alongside;
          const peers=used.filter(u=>u.projectId===candidate.projectId);
          if(used.some(u=>u.projectId!==candidate.projectId&&overlaps(u.key,key)))continue;
          if(peers.some(u=>!u.session||u.session===candidate.session||
            (candidate.access!=='read'&&!approved.includes(u.id))))continue;
          // Shared snapshots cannot distinguish the writers, even after a restart.
          if(candidate.access!=='read'){
            const mark=db.prepare('UPDATE tasks SET shared_changes=1 WHERE id=?');
            for(const peer of peers)if(peer.access!=='read'){mark.run(peer.id);mark.run(candidate.id);}
          }
        }
        task=candidate;break;
      }
      if(task){
        task.settings=JSON.parse(task.settings);
        task.override=json(task.override,null);
        task.attachments=json(task.attachments,null);
        task.side=!!task.side;
        task.started=Date.now();
        db.prepare("UPDATE tasks SET state='running',started=? WHERE id=?").run(task.started,task.id);
        // A recovery attempt continues the original request; it does not repeat the user's message.
        if(task.kind==='new')
          db.prepare("INSERT INTO messages(session,author,text,state,created,mode,edits,access,task,attachments) VALUES(?,'user',?,'done',?,?,?,?,?,?)").run(task.session,task.text,Date.now(),task.mode,+(task.access!=='read'),task.access,task.id,attachmentJSON(task.attachments));
      }
      db.exec('COMMIT');return task;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  // Waiting tasks for one project, with their position in the global queue.
  const waiting=projectId=>db.prepare(`SELECT * FROM (SELECT t.id,t.session,t.text,t.mode,t.access,t.kind,t.side,s.title,s.project_id,row_number() OVER (ORDER BY t.id) AS position
    FROM tasks t JOIN sessions s ON s.id=t.session WHERE t.state='queued') WHERE project_id=? ORDER BY id`).all(projectId).map(({project_id,...rest})=>rest);
  const cancelQueued=(projectId,id)=>db.prepare("UPDATE tasks SET state='cancelled',finished=? WHERE id=? AND state='queued' AND session IN (SELECT id FROM sessions WHERE project_id=?)").run(Date.now(),id,projectId).changes>0;
  function startAgent(id, agent, mode, edits, rates, access=edits?'project':'read', stage=null, taskId=null, step=null) {
    let attempt=null;
    if(taskId!=null&&step!=null){
      const root=db.prepare('SELECT coalesce(root,id) root FROM tasks WHERE id=?').get(taskId)?.root??taskId;
      // A stage where both agents run at once counts attempts per agent.
      const lanes=!!routes[mode]?.stages[step]?.parallel;
      attempt=1+db.prepare('SELECT count(*) n FROM messages m JOIN tasks t ON t.id=m.task WHERE coalesce(t.root,t.id)=? AND m.step=? AND m.state NOT IN (?,?)'+(lanes?' AND m.author=?':'')).get(root,step,'skipped','held',...(lanes?[agent]:[])).n;
    }
    return Number(db.prepare("INSERT INTO messages (session,author,state,created,mode,edits,rates,access,stage,task,step,attempt) VALUES (?,?,'running',?,?,?,?,?,?,?,?,?)").run(id,agent,Date.now(),mode,+edits,JSON.stringify(rates),access,stage,taskId,step,attempt).lastInsertRowid);
  }
  function recordUsage(id, usage, rates) {
    db.prepare('UPDATE messages SET input=?,read=?,write=?,output=?,reported=?,estimated=?,model=?,model_source=?,usage_partial=? WHERE id=?').run(usage.input,usage.read,usage.write,usage.output,usage.cost,estimate(usage,rates),usage.model,usage.model?(usage.assumed?'configured':'reported'):null,usage.partial?1:0,id);
  }
  function analytics(days,projectId=defaultProject.id) {
    const since = new Date(); since.setHours(0,0,0,0); since.setDate(since.getDate()-days+1);
    return db.prepare("SELECT author agent, date(created / 1000,'unixepoch','localtime') day, count(*) runs, count(input) metered, sum(usage_partial) partial, sum(input) input,sum(read) read,sum(write) write,sum(output) output,sum(reported) reported,sum(CASE WHEN reported IS NULL THEN estimated END) estimated,count(coalesce(reported,estimated)) priced FROM (SELECT messages.author,messages.state,messages.created,input,read,write,output,reported,estimated,usage_partial FROM messages JOIN sessions ON messages.session=sessions.id WHERE sessions.project_id=? UNION ALL SELECT author,state,created,input,read,write,output,reported,estimated,usage_partial FROM removed_usage WHERE project_id=?) WHERE author IN ('codex','claude','qwen') AND state NOT IN ('skipped','held') AND created>=? GROUP BY day,author ORDER BY day,author").all(projectId,projectId,since.getTime());
  }
  // Project decisions. Only "accepted" decisions travel with handoffs; "proposed" ones await the user.
  const decisions=projectId=>db.prepare('SELECT id,text,status,source,created,updated FROM decisions WHERE project_id=? ORDER BY id').all(projectId);
  const decisionText=text=>{
    const value=typeof text==='string'?text.trim().replace(/\s+/g,' '):'';
    if(!value||value.length>400)throw Object.assign(new Error('Enter a decision of up to 400 characters.'),{status:400});
    return value;
  };
  const decisionStatus=status=>{
    if(!['accepted','proposed'].includes(status))throw Object.assign(new Error('Unknown decision status.'),{status:400});
    return status;
  };
  function addDecision(projectId,text,status='accepted',source='user'){
    const now=Date.now();
    if(db.prepare('SELECT count(*) n FROM decisions WHERE project_id=?').get(projectId).n>=60)throw conflict('This project already has 60 decisions. Remove some first.');
    return Number(db.prepare('INSERT INTO decisions(project_id,text,status,source,created,updated) VALUES(?,?,?,?,?,?)').run(projectId,decisionText(text),decisionStatus(status),source==='agent'?'agent':'user',now,now).lastInsertRowid);
  }
  function updateDecision(projectId,id,{text,status}){
    const row=db.prepare('SELECT * FROM decisions WHERE id=? AND project_id=?').get(id,projectId);
    if(!row)throw Object.assign(new Error('Decision not found.'),{status:404});
    db.prepare('UPDATE decisions SET text=?,status=?,updated=? WHERE id=?').run(text===undefined?row.text:decisionText(text),status===undefined?row.status:decisionStatus(status),Date.now(),id);
  }
  // Messages from every attempt of one durable task (the original and its recovery tasks).
  const lineage=taskId=>db.prepare(`SELECT id,author,text,state,detail,stage,task,step,attempt,files,checks,attachments,created,delivered,receipt,version,(submission LIKE 'answers:%') AS answers FROM messages
    WHERE task IN (SELECT id FROM tasks WHERE coalesce(root,id)=(SELECT coalesce(root,id) FROM tasks WHERE id=?)) ORDER BY id`).all(taskId)
    .map(m=>({...m,files:json(m.files,null),checks:json(m.checks,null),attachments:json(m.attachments,null)}));
  // A conditional stage that did not need to run. Recorded so progress and recovery see it as settled.
  function skipStage(sessionId,agent,mode,stage,taskId,step,reason){
    const now=Date.now();
    db.prepare("INSERT INTO messages(session,author,text,state,detail,created,finished,mode,edits,access,stage,task,step) VALUES(?,?,'','skipped',?,?,?,?,0,'read',?,?,?)").run(sessionId,agent,reason,now,now,mode,stage,taskId,step);
  }
  // Direction from the user for a task that is still in progress (or waiting for recovery).
  function addDirection(projectId,sessionId,taskId,text,attachments=null,submission=null){
    const value=typeof text==='string'?text.trim():'';
    if(!value||value.length>24000)throw Object.assign(new Error('Enter a message of up to 24,000 characters.'),{status:400});
    const t=task(taskId);
    if(!t||t.projectId!==projectId||t.session!==sessionId)throw Object.assign(new Error('Task not found in this session.'),{status:404});
    const previous=submission&&db.prepare('SELECT * FROM messages WHERE submission=?').get(submission);
    if(previous){
      if(previous.session!==sessionId||previous.task!==taskId||previous.text!==value||(previous.attachments??null)!==attachmentJSON(attachments))throw conflict('This submission ID was already used for a different message.');
      return Number(previous.id);
    }
    if(['done','cancelled'].includes(t.state))throw conflict('This task has finished. Send a new message instead.');
    if(t.side)throw conflict('A question asked on the side takes no follow-ups. Send a new message instead.');
    if(t.state!=='running'&&db.prepare('SELECT max(id) id FROM tasks WHERE session=? AND side=0').get(t.session).id!==t.id)throw conflict('A newer task in this session has replaced this one.');
    const now=Date.now();
    const inserted=db.prepare("INSERT INTO messages(session,author,text,state,created,mode,edits,access,stage,task,attachments,submission) VALUES(?,'user',?,'done',?,?,0,?,'Direction',?,?,?)").run(sessionId,value,now,t.mode,t.access,t.id,attachmentJSON(attachments),submission);
    db.prepare('UPDATE sessions SET updated=?,archived=0 WHERE id=?').run(now,sessionId);
    return Number(inserted.lastInsertRowid);
  }
  // A receipt means the message was included in a turn, not that its request was completed.
  function deliverDirections(ids){
    const mark=db.prepare("UPDATE messages SET delivered=? WHERE id=? AND stage='Direction' AND delivered IS NULL");
    const now=Date.now();
    for(const id of ids)mark.run(now,id);
  }
  // Claim pending follow-ups for one agent turn, only at the versions that went into its prompt.
  // Returns the ids claimed. An edit after this fails with "already included".
  function claimDirections(list,receipt){
    const mark=db.prepare("UPDATE messages SET delivered=?,receipt=? WHERE id=? AND stage='Direction' AND delivered IS NULL AND coalesce(version,0)=?");
    const now=Date.now(),claimed=[];
    db.exec('BEGIN IMMEDIATE');
    try{for(const {id,version} of list)if(mark.run(now,receipt,id,version??0).changes)claimed.push(id);db.exec('COMMIT');}
    catch(e){db.exec('ROLLBACK');throw e;}
    return claimed;
  }
  // Edit or withdraw a follow-up while no agent turn has taken it. A single conditional update, so it
  // either lands before the claim (and reaches the prompt) or is refused.
  const pendingCheck=(sessionId,id)=>{
    const row=db.prepare("SELECT delivered,stage FROM messages WHERE id=? AND session=?").get(id,sessionId);
    if(!row||!['Direction','Withdrawn'].includes(row.stage))throw Object.assign(new Error('Message not found in this session.'),{status:404});
    if(row.stage==='Withdrawn')throw conflict('This message was already withdrawn.');
    if(row.delivered)throw conflict('This message was already included in an agent turn, so it can’t be changed. Send a new message with the correction.');
  };
  function editDirection(sessionId,id,text){
    const value=typeof text==='string'?text.trim():'';
    if(!value||value.length>24000)throw Object.assign(new Error('Enter a message of up to 24,000 characters.'),{status:400});
    if(!db.prepare("UPDATE messages SET text=?,version=coalesce(version,0)+1 WHERE id=? AND session=? AND stage='Direction' AND delivered IS NULL").run(value,id,sessionId).changes)pendingCheck(sessionId,id);
  }
  function withdrawDirection(sessionId,id){
    if(!db.prepare("UPDATE messages SET stage='Withdrawn',state='skipped',detail='Withdrawn by you before an agent turn took it.' WHERE id=? AND session=? AND stage='Direction' AND delivered IS NULL").run(id,sessionId).changes)pendingCheck(sessionId,id);
  }
  // Number of follow-ups still waiting for the running task (shown in the studio widget as a count).
  const pendingDirections=taskId=>db.prepare("SELECT count(*) n FROM messages WHERE stage='Direction' AND delivered IS NULL AND task IN (SELECT id FROM tasks WHERE coalesce(root,id)=(SELECT coalesce(root,id) FROM tasks WHERE id=?))").get(taskId).n;
  // Whether a sent message refers to this attachment (unsent ones can be deleted).
  const attachmentInUse=file=>!!db.prepare("SELECT 1 FROM messages WHERE attachments IS NOT NULL AND instr(attachments,?) UNION SELECT 1 FROM tasks WHERE attachments IS NOT NULL AND instr(attachments,?) LIMIT 1").get(JSON.stringify(file),JSON.stringify(file));
  /* ---------- Restore points (see snapshots.mjs) ---------- */
  db.exec(`CREATE TABLE IF NOT EXISTS snapshots (
      task INTEGER PRIMARY KEY REFERENCES tasks(id), session TEXT NOT NULL, project_id TEXT NOT NULL, folder TEXT NOT NULL,
      created INTEGER NOT NULL, finished INTEGER, state TEXT NOT NULL, changes TEXT, skipped TEXT, undone INTEGER
    );
    CREATE INDEX IF NOT EXISTS snapshots_by_session ON snapshots(session,task);
    CREATE TABLE IF NOT EXISTS prompts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT REFERENCES projects(id), title TEXT NOT NULL, text TEXT NOT NULL,
      mode TEXT, created INTEGER NOT NULL
    );`);
  addColumns('snapshots',{coverage:'TEXT',partial:'INTEGER'});
  const shapeSnapshot=r=>r&&({...r,changes:json(r.changes,[]),skipped:json(r.skipped,null),coverage:json(r.coverage,null)});
  // What the restore point does not cover (files too large to copy), recorded as soon as it is taken.
  const saveCoverage=(taskId,coverage)=>db.prepare('UPDATE snapshots SET coverage=? WHERE task=?').run(JSON.stringify(coverage),taskId);
  const beginSnapshot=(taskId,sessionId,projectId,folder)=>db.prepare("INSERT OR REPLACE INTO snapshots(task,session,project_id,folder,created,state) VALUES(?,?,?,?,?,'taking')").run(taskId,sessionId,projectId,folder,Date.now());
  const saveSnapshot=(taskId,{state,changes,skipped})=>db.prepare('UPDATE snapshots SET state=?,changes=?,skipped=?,finished=? WHERE task=?').run(state,JSON.stringify(changes||[]),skipped?.length?JSON.stringify(skipped):null,Date.now(),taskId);
  const snapshotOf=taskId=>shapeSnapshot(db.prepare('SELECT * FROM snapshots WHERE task=?').get(taskId));
  // Snapshots of every attempt of one durable task, oldest first.
  const snapshotChain=taskId=>db.prepare('SELECT s.* FROM snapshots s JOIN tasks t ON t.id=s.task WHERE coalesce(t.root,t.id)=(SELECT coalesce(root,id) FROM tasks WHERE id=?) ORDER BY s.task').all(taskId).map(shapeSnapshot);
  // Per task in a session: how many files it changed and whether that was undone (the app shows the buttons).
  const sharedChanges=taskId=>!!db.prepare('SELECT 1 FROM tasks WHERE shared_changes=1 AND coalesce(root,id)=(SELECT coalesce(root,id) FROM tasks WHERE id=?)').get(taskId);
  const snapshotSummary=sessionId=>db.prepare("SELECT task,state,(SELECT shared_changes FROM tasks WHERE id=snapshots.task) AS shared_changes,json_array_length(coalesce(changes,'[]')) AS count,undone,partial,coverage FROM snapshots WHERE session=? ORDER BY task").all(sessionId).map(r=>({...r,coverage:json(r.coverage,null)}));
  const markUndone=(taskIds,value,partial=null)=>{for(const t of taskIds)db.prepare('UPDATE snapshots SET undone=?,partial=? WHERE task=?').run(value,partial?1:null,t);};
  const unfinishedSnapshots=()=>db.prepare("SELECT s.task,s.folder FROM snapshots s JOIN tasks t ON t.id=s.task WHERE s.state='taking' AND t.state<>'running'").all();
  // Keep restore points for the most recent tasks. Returns the stored copies still in use, so the rest can be deleted.
  function pruneSnapshots(keep=150){
    db.prepare("DELETE FROM snapshots WHERE task NOT IN (SELECT task FROM snapshots ORDER BY task DESC LIMIT ?) AND state<>'taking'").run(keep);
    return db.prepare('SELECT changes FROM snapshots WHERE changes IS NOT NULL').all().flatMap(r=>json(r.changes,[]).flatMap(c=>[c.before,c.after])).filter(Boolean);
  }
  /* ---------- Spending ---------- */
  // Tokens are counted as on the usage page (input, cache reads, cache writes and output); cost is reported or estimated.
  const spendColumns="SELECT coalesce(sum(coalesce(reported,estimated)),0) cost,coalesce(sum(coalesce(input,0)+coalesce(read,0)+coalesce(write,0)+coalesce(output,0)),0) tokens,count(coalesce(reported,estimated)) priced,count(*) runs FROM ";
  const spendSQL=spendColumns+"messages WHERE author IN ('codex','claude','qwen') AND state<>'skipped'";
  // Today's spend also counts the agent turns of sessions deleted today (removed_usage), so deleting a
  // session never resets the daily limit.
  const spendToday=()=>{const d=new Date();d.setHours(0,0,0,0);
    return db.prepare(spendColumns+"(SELECT author,state,created,input,read,write,output,reported,estimated FROM messages UNION ALL SELECT author,state,created,input,read,write,output,reported,estimated FROM removed_usage) WHERE author IN ('codex','claude','qwen') AND state<>'skipped' AND created>=?").get(d.getTime());};
  const spendTask=taskId=>db.prepare(spendSQL+' AND task IN (SELECT id FROM tasks WHERE coalesce(root,id)=(SELECT coalesce(root,id) FROM tasks WHERE id=?))').get(taskId);
  const noteTask=(taskId,note)=>db.prepare('UPDATE tasks SET note=? WHERE id=?').run(note,taskId);
  /* ---------- Search ---------- */
  // Plain substring search across every project's sessions and messages, newest first.
  function search(query,limit=60){
    const q=String(query||'').trim();
    if(q.length<2)return [];
    const like='%'+q.replace(/[\\%_]/g,c=>'\\'+c)+'%';
    const rows=db.prepare(`SELECT m.id,m.session,m.author,m.text,m.created,m.stage,s.title,s.project_id AS project,p.name AS projectName
      FROM messages m JOIN sessions s ON s.id=m.session JOIN projects p ON p.id=s.project_id
      WHERE m.state<>'skipped' AND m.text LIKE ? ESCAPE '\\' ORDER BY m.id DESC LIMIT ?`).all(like,limit);
    const titles=db.prepare(`SELECT s.id AS session,s.title,s.updated AS created,s.project_id AS project,p.name AS projectName
      FROM sessions s JOIN projects p ON p.id=s.project_id WHERE s.title LIKE ? ESCAPE '\\' ORDER BY s.updated DESC LIMIT 20`).all(like);
    const lower=q.toLowerCase();
    const snippet=text=>{
      const flat=String(text).replace(/\s+/g,' '),at=flat.toLowerCase().indexOf(lower);
      if(at<0)return flat.slice(0,180);
      const start=Math.max(0,at-70);
      return (start?'…':'')+flat.slice(start,at+q.length+110)+(at+q.length+110<flat.length?'…':'');
    };
    const seen=new Set(rows.map(r=>r.session));
    return [...titles.filter(t=>!seen.has(t.session)).map(t=>({...t,id:null,author:null,snippet:'',titleMatch:true})),
      ...rows.map(({text,...r})=>({...r,snippet:snippet(text)}))];
  }
  /* ---------- Saved prompts ---------- */
  // Prompts with no project appear in every project.
  const prompts=projectId=>db.prepare('SELECT id,project_id AS project,title,text,mode FROM prompts WHERE project_id IS NULL OR project_id=? ORDER BY title COLLATE NOCASE,id').all(projectId);
  const promptFields=({title,text,mode})=>{
    const t=typeof title==='string'?title.trim().replace(/\s+/g,' '):'',body=typeof text==='string'?text.trim():'';
    if(!t||t.length>80)throw Object.assign(new Error('Give the prompt a name of up to 80 characters.'),{status:400});
    if(!body||body.length>8000)throw Object.assign(new Error('Enter prompt text of up to 8,000 characters.'),{status:400});
    if(mode!=null&&!Object.hasOwn(routes,mode))throw Object.assign(new Error('Unknown workflow.'),{status:400});
    return {title:t,text:body,mode:mode??null};
  };
  function addPrompt(projectId,fields,everywhere=false){
    if(db.prepare('SELECT count(*) n FROM prompts').get().n>=200)throw conflict('You have 200 saved prompts. Remove some first.');
    const f=promptFields(fields);
    return Number(db.prepare('INSERT INTO prompts(project_id,title,text,mode,created) VALUES(?,?,?,?,?)').run(everywhere?null:projectId,f.title,f.text,f.mode,Date.now()).lastInsertRowid);
  }
  function updatePrompt(projectId,id,fields,everywhere=false){
    const f=promptFields(fields);
    if(!db.prepare('UPDATE prompts SET title=?,text=?,mode=?,project_id=? WHERE id=? AND (project_id IS NULL OR project_id=?)').run(f.title,f.text,f.mode,everywhere?null:projectId,id,projectId).changes)
      throw Object.assign(new Error('Saved prompt not found.'),{status:404});
  }
  const removePrompt=(projectId,id)=>db.prepare('DELETE FROM prompts WHERE id=? AND (project_id IS NULL OR project_id=?)').run(id,projectId).changes>0;
  // A few starting prompts, added once.
  {
    const current=settings();
    if(!current.promptsSeeded){
      const now=Date.now(),add=db.prepare('INSERT INTO prompts(project_id,title,text,mode,created) VALUES(NULL,?,?,?,?)');
      add.run('Review the last change','Review the most recent change in this project. Inspect the changed files, look for bugs, regressions and missing edge cases, and list problems ordered by importance with the file and the fix. Do not edit files.','codex',now);
      add.run('Run the tests and fix failures','Run the project’s tests. If any fail, find the cause, fix it, and run them again. Report what failed, what you changed, and the final results.','claude',now);
      add.run('Explain this project','Give me a short tour of this project: what it does, how it is organised, the main files and how they connect, and anything risky or unusual.','codex',now);
      db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...current,promptsSeeded:true}));
    }
  }
  /* ---------- Team setup (per session) ---------- */
  // Each session can give the agents roles and pick their models: {codex:{model,roles}, claude:{model,roles},
  // both:{roles}, updated}. Roles are read fresh on every turn; an empty model means the Settings default.
  db.exec(`CREATE TABLE IF NOT EXISTS session_teams (session TEXT PRIMARY KEY REFERENCES sessions(id), project_id TEXT NOT NULL REFERENCES projects(id), data TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS session_teams_by_project ON session_teams(project_id,updated);`);
  const teamRolesLimit=3000;
  const bad=message=>Object.assign(new Error(message),{status:400});
  function cleanTeam(input){
    if(!input||typeof input!=='object'||Array.isArray(input))throw bad('Team setup missing.');
    const text=(value,label)=>{
      if(value==null)return '';
      if(typeof value!=='string')throw bad(label+' must be text.');
      const v=value.replace(/\r\n/g,'\n').trim();
      if(v.length>teamRolesLimit)throw bad(label+' can be up to '+teamRolesLimit.toLocaleString('en-US')+' characters.');
      return v;
    };
    const model=(value,label)=>{
      if(value==null)return '';
      if(typeof value!=='string'||value.length>180||!/^([a-zA-Z0-9][a-zA-Z0-9_./:\[\]-]*)?$/.test(value.trim()))throw bad('Enter a valid model name for '+label+', or leave it empty for the Settings default.');
      return value.trim();
    };
    return {codex:{model:model(input.codex?.model,'Codex'),roles:text(input.codex?.roles,'Codex’s roles'),...(input.codex?.options?{options:cleanModelOptions(input.codex.options)}:{})},
      claude:{model:model(input.claude?.model,'Claude Code'),roles:text(input.claude?.roles,'Claude Code’s roles'),...(input.claude?.options?{options:cleanModelOptions(input.claude.options)}:{})},
      both:{roles:text(input.both?.roles,'Shared roles')}};
  }
  const teamRow=row=>row?{...json(row.data,{}),updated:row.updated}:null;
  const sessionTeam=sessionId=>teamRow(db.prepare('SELECT data,updated FROM session_teams WHERE session=?').get(sessionId));
  // The team used most recently in this project, to fill in the setup for a new session.
  const lastTeam=projectId=>teamRow(db.prepare('SELECT data,updated FROM session_teams WHERE project_id=? ORDER BY updated DESC LIMIT 1').get(projectId));
  // Settings for a task in this session: the session's chosen models replace the Settings defaults.
  // settingsModels keeps the Settings models the task started with, so clearing a session's model returns to them.
  function withTeamModels(settings,team){
    if(!team)return settings;
    const base=settings.settingsModels??{codexModel:settings.codexModel,claudeModel:settings.claudeModel,codexOptions:settings.codexOptions,claudeOptions:settings.claudeOptions};
    return {...settings,settingsModels:base,codexModel:team.codex?.model||base.codexModel,claudeModel:team.claude?.model||base.claudeModel,codexOptions:team.codex?.options??base.codexOptions,claudeOptions:team.claude?.options??base.claudeOptions};
  }
  // Inside the caller's transaction, or on its own.
  function writeTeam(sessionId,projectId,team){
    const now=Math.max(Date.now(),(sessionTeam(sessionId)?.updated??0)+1);
    db.prepare('INSERT INTO session_teams VALUES(?,?,?,?) ON CONFLICT(session) DO UPDATE SET data=excluded.data,updated=excluded.updated').run(sessionId,projectId,JSON.stringify(team),now);
    // Tasks not yet started, and the running one, take the new models (a running agent restarts on it).
    const saved=sessionTeam(sessionId);
    for(const t of db.prepare("SELECT id,settings FROM tasks WHERE session=? AND state IN ('queued','running')").all(sessionId))
      db.prepare('UPDATE tasks SET settings=? WHERE id=?').run(JSON.stringify(withTeamModels(json(t.settings,{}),saved)),t.id);
    return saved;
  }
  // Save a session's team. Returns the saved team and which agents' models changed.
  function saveSessionTeam(projectId,sessionId,input){
    const team=cleanTeam(input);
    if(!db.prepare('SELECT 1 FROM sessions WHERE id=? AND project_id=?').get(sessionId,projectId))throw Object.assign(new Error('Session not found in this project.'),{status:404});
    const previous=sessionTeam(sessionId);
    db.exec('BEGIN IMMEDIATE');
    try{
      const saved=writeTeam(sessionId,projectId,team);
      db.exec('COMMIT');
      const changed=['codex','claude'].filter(a=>(previous?.[a]?.model||'')!==team[a].model||JSON.stringify(previous?.[a]?.options??{})!==JSON.stringify(team[a].options??{}));
      return {team:saved,changed};
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  /* ---------- Archiving and deleting sessions ---------- */
  // Usage of agent turns in deleted sessions: today's spend and the Usage page keep counting it.
  db.exec(`CREATE TABLE IF NOT EXISTS removed_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, author TEXT NOT NULL, state TEXT NOT NULL,
      created INTEGER NOT NULL, input INTEGER, read INTEGER, write INTEGER, output INTEGER, reported REAL, estimated REAL);
    CREATE INDEX IF NOT EXISTS removed_usage_by_date ON removed_usage(created);`);
  addColumns('removed_usage',{usage_partial:'INTEGER DEFAULT 0'});
  const missingSession=()=>Object.assign(new Error('Session not found in this project.'),{status:404});
  // The session and its side chats (each side chat is a session of its own).
  function sessionFamily(projectId,sessionId){
    if(typeof sessionId!=='string'||!db.prepare('SELECT 1 FROM sessions WHERE id=? AND project_id=?').get(sessionId,projectId))throw missingSession();
    return [sessionId,...db.prepare('SELECT id FROM side_chats WHERE parent=? AND project_id=?').all(sessionId,projectId).map(r=>r.id)];
  }
  const inList=ids=>'('+ids.map(()=>'?').join(',')+')';
  // Ends the work of these sessions that isn't running: queued tasks are cancelled; tasks waiting for a
  // usage limit, for your answers or for a decision are stopped (Retry still works after a restore).
  // Returns how many tasks changed. Running tasks are stopped by the caller (they live in the queue).
  function quietSessions(ids){
    const now=Date.now(),list=inList(ids);
    const cancelled=db.prepare("UPDATE tasks SET state='cancelled',finished=? WHERE state='queued' AND session IN "+list).run(now,...ids).changes;
    const stopped=db.prepare("UPDATE tasks SET state='stopped',finished=coalesce(finished,?) WHERE state IN ('waiting_limit','asking','paused','blocked') AND session IN "+list).run(now,...ids).changes;
    return cancelled+stopped;
  }
  function archiveSession(projectId,sessionId,archived=true){
    const ids=sessionFamily(projectId,sessionId);
    const stopped=archived?quietSessions(ids):0;
    db.prepare('UPDATE sessions SET archived=? WHERE id=? AND project_id=?').run(+!!archived,sessionId,projectId);
    return {ids,stopped};
  }
  // Removes a session, its side chats and everything recorded for them, in one transaction. Usage moves to
  // removed_usage first. Preferred copies stay in the Gallery (no longer linked to the session). Returns the
  // copies of attached Claude sessions Relay kept in its data folder, for the caller to delete.
  function deleteSession(projectId,sessionId){
    const ids=sessionFamily(projectId,sessionId);
    if(db.prepare("SELECT 1 FROM tasks WHERE state='running' AND session IN "+inList(ids)).get(...ids))throw conflict('This session still has a running task. Stop it first.');
    db.exec('BEGIN IMMEDIATE');
    try{
      const result=purgeSessions(projectId,ids);
      db.exec('COMMIT');
      return result;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  // Removes these sessions and everything recorded for them. The caller holds the transaction.
  function purgeSessions(projectId,ids){
    const list=inList(ids),tasksIn='(SELECT id FROM tasks WHERE session IN '+list+')';
    {
      const archives=db.prepare('SELECT archive FROM claude_sessions WHERE session IN '+list).all(...ids).map(r=>r.archive);
      const stopped=quietSessions(ids);
      db.prepare("INSERT INTO removed_usage(project_id,author,state,created,input,read,write,output,reported,estimated,usage_partial) SELECT ?,author,state,created,input,read,write,output,reported,estimated,usage_partial FROM messages WHERE author IN ('codex','claude','qwen') AND session IN "+list)
        .run(projectId,...ids);
      const roots=db.prepare('SELECT DISTINCT coalesce(root,id) root FROM tasks WHERE session IN '+list).all(...ids).map(r=>r.root);
      db.prepare('DELETE FROM child_runs WHERE message IN (SELECT id FROM messages WHERE session IN '+list+')').run(...ids);
      db.prepare('DELETE FROM questions WHERE session IN '+list+' OR task IN '+tasksIn).run(...ids,...ids);
      db.prepare('DELETE FROM snapshots WHERE session IN '+list+' OR task IN '+tasksIn).run(...ids,...ids);
      db.prepare('DELETE FROM permission_requests WHERE session IN '+list).run(...ids);
      db.prepare('UPDATE preferred SET session=NULL,task=NULL WHERE session IN '+list+' OR task IN '+tasksIn).run(...ids,...ids);
      db.prepare('UPDATE output_reviews SET task=NULL WHERE task IN '+tasksIn).run(...ids);
      if(roots.length){
        db.prepare('DELETE FROM pair_work WHERE root IN '+inList(roots)).run(...roots);
        db.prepare('DELETE FROM collaboration_work WHERE root IN '+inList(roots)).run(...roots);
      }
      db.prepare('DELETE FROM session_teams WHERE session IN '+list).run(...ids);
      db.prepare('DELETE FROM claude_sessions WHERE session IN '+list).run(...ids);
      db.prepare('DELETE FROM agent_threads WHERE session IN '+list).run(...ids);
      db.prepare('DELETE FROM side_chats WHERE id IN '+list+' OR parent IN '+list).run(...ids,...ids);
      db.prepare('DELETE FROM messages WHERE session IN '+list).run(...ids);
      db.prepare('DELETE FROM tasks WHERE session IN '+list).run(...ids);
      db.prepare('DELETE FROM sessions WHERE id IN '+list).run(...ids);
      return {ids,stopped,archives};
    }
  }
  /* ---------- Renaming sessions and projects, deleting projects ---------- */
  const cleanName=(value,limit,what)=>{
    const text=typeof value==='string'?value.trim().replace(/\s+/g,' '):'';
    if(!text||text.length>limit)throw Object.assign(new Error('Enter a '+what+' of up to '+limit+' characters.'),{status:400});
    return text;
  };
  // A session keeps the title it's given: nothing renames it afterwards (titles are set once, on creation).
  function renameSession(projectId,sessionId,title){
    const text=cleanName(title,120,'session name');
    if(typeof sessionId!=='string'||!db.prepare('UPDATE sessions SET title=? WHERE id=? AND project_id=?').run(text,sessionId,projectId).changes)throw missingSession();
    return text;
  }
  const missingProject=()=>Object.assign(new Error('Choose an existing project.'),{status:404});
  function renameProject(projectId,name){
    const text=cleanName(name,80,'project name');
    if(typeof projectId!=='string'||!db.prepare('UPDATE projects SET name=? WHERE id=?').run(text,projectId).changes)throw missingProject();
    if(defaultProject.id===projectId)defaultProject=project(projectId);
    return project(projectId);
  }
  // Removes a project from Relay with all its conversations and saved project data, in one transaction.
  // Files in the project folder are never touched. Usage already spent stays in removed_usage, so today's
  // spend doesn't drop. If this was the main project (the one Relay recreates from settings at startup),
  // another project becomes the main one, so the deleted one doesn't come back after a restart.
  // Returns Relay's own copies (Claude session copies, Gallery and reference files) for the caller to delete.
  function deleteProject(projectId){
    if(typeof projectId!=='string'||!project(projectId))throw missingProject();
    if(db.prepare('SELECT count(*) n FROM projects').get().n<2)throw Object.assign(new Error('Relay needs at least one project. Add another project before deleting this one.'),{status:400});
    if(db.prepare("SELECT 1 FROM tasks t JOIN sessions s ON s.id=t.session WHERE t.state='running' AND s.project_id=?").get(projectId))
      throw conflict('A task in this project is still running. Stop it first.');
    db.exec('BEGIN IMMEDIATE');
    try{
      const ids=db.prepare('SELECT id FROM sessions WHERE project_id=?').all(projectId).map(r=>r.id);
      const conversations=db.prepare('SELECT count(*) n FROM sessions s WHERE project_id=? AND NOT EXISTS (SELECT 1 FROM side_chats c WHERE c.id=s.id)').get(projectId).n;
      const archives=[];let stopped=0;
      for(let i=0;i<ids.length;i+=400){const r=purgeSessions(projectId,ids.slice(i,i+400));archives.push(...r.archives);stopped+=r.stopped;}
      const files={
        preferred:db.prepare('SELECT file FROM preferred WHERE project_id=?').all(projectId).map(r=>r.file),
        references:db.prepare('SELECT file FROM pinned_references WHERE project_id=?').all(projectId).map(r=>r.file)};
      db.prepare('DELETE FROM brief_references WHERE brief IN (SELECT id FROM gallery_briefs WHERE project_id=?)').run(projectId);
      for(const table of ['decisions','prompts','project_notes','project_profiles','output_reviews','gallery_briefs','preferred',
        'pinned_references','reference_counters','project_connections','side_chats','session_teams','snapshots'])
        db.prepare('DELETE FROM '+table+' WHERE project_id=?').run(projectId);
      db.prepare('DELETE FROM permission_requests WHERE project=?').run(projectId);
      db.prepare('DELETE FROM projects WHERE id=?').run(projectId);
      if(defaultProject.id===projectId){
        // The most recently used remaining project becomes the main one.
        defaultProject=db.prepare('SELECT p.id,p.name,p.folder FROM projects p LEFT JOIN sessions s ON s.project_id=p.id GROUP BY p.id ORDER BY max(s.updated) DESC NULLS LAST,p.name COLLATE NOCASE LIMIT 1').get();
        db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...settings(),folder:defaultProject.folder}));
      }
      db.exec('COMMIT');
      return {sessions:conversations,stopped,archives,files,project:defaultProject.id};
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  /* ---------- Project notebook ---------- */
  db.exec('CREATE TABLE IF NOT EXISTS project_notes (project_id TEXT PRIMARY KEY REFERENCES projects(id), text TEXT NOT NULL, updated INTEGER NOT NULL)');
  const notes=projectId=>db.prepare('SELECT text,updated FROM project_notes WHERE project_id=?').get(projectId)||{text:'',updated:null};
  function saveNotes(projectId,text,limit=4000){
    const value=typeof text==='string'?text.replace(/\r\n/g,'\n').trim():'';
    if(value.length>limit)throw Object.assign(new Error('Notes can be up to '+limit.toLocaleString('en-US')+' characters.'),{status:400});
    db.prepare('INSERT INTO project_notes VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET text=excluded.text,updated=excluded.updated').run(projectId,value,Date.now());
  }
  /* ---------- Project profile and restore-point setting ---------- */
  // A short, structured description of the project (engine, setup, rules, in-game pixel scale), sent to
  // every agent ahead of the notes. Restore points can be automatic (default), always on, or off.
  db.exec('CREATE TABLE IF NOT EXISTS project_profiles (project_id TEXT PRIMARY KEY REFERENCES projects(id), data TEXT NOT NULL, restore TEXT, updated INTEGER NOT NULL)');
  const profileFields={engine:120,projectFile:300,setup:300,platforms:200,look:300,plugins:600,rules:1500};
  function profile(projectId){
    const r=db.prepare('SELECT data,restore,updated FROM project_profiles WHERE project_id=?').get(projectId);
    return {data:json(r?.data,{}),restore:r?.restore||'auto',updated:r?.updated??null};
  }
  function saveProfile(projectId,input={}){
    const data={};
    for(const [k,limit] of Object.entries(profileFields)){
      if(input[k]==null||input[k]==='')continue;
      if(typeof input[k]!=='string')throw Object.assign(new Error('Profile fields must be text.'),{status:400});
      const v=input[k].replace(/\r\n/g,'\n').trim();
      if(v.length>limit)throw Object.assign(new Error('That profile field can be up to '+limit+' characters.'),{status:400});
      if(v)data[k]=v;
    }
    if(input.pixelScale!=null&&input.pixelScale!==''){
      const n=Number(input.pixelScale);
      if(!(n>0&&n<=64))throw Object.assign(new Error('The in-game pixel scale must be a number from 0.1 to 64.'),{status:400});
      data.pixelScale=Math.round(n*100)/100;
    }
    const restore=profile(projectId).restore;
    db.prepare('INSERT INTO project_profiles VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET data=excluded.data,updated=excluded.updated').run(projectId,JSON.stringify(data),restore,Date.now());
  }
  function setRestore(projectId,value){
    if(!['auto','on','off'].includes(value))throw Object.assign(new Error('Choose automatic, on or off.'),{status:400});
    db.prepare("INSERT INTO project_profiles VALUES(?, '{}', ?, ?) ON CONFLICT(project_id) DO UPDATE SET restore=excluded.restore").run(projectId,value,Date.now());
  }
  // A task that may edit files but took no restore point records why, so the task card can say so.
  const skipSnapshot=(taskId,sessionId,projectId,folder,coverage)=>db.prepare("INSERT OR REPLACE INTO snapshots(task,session,project_id,folder,created,finished,state,coverage) VALUES(?,?,?,?,?,?,'off',?)").run(taskId,sessionId,projectId,folder,Date.now(),Date.now(),JSON.stringify(coverage));
  /* ---------- Preferred copies (gallery) ---------- */
  // A preferred output is copied into Relay's data folder, so it survives the source being overwritten
  // and restore points being pruned.
  db.exec(`CREATE TABLE IF NOT EXISTS preferred (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), session TEXT, task INTEGER,
      path TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL, file TEXT NOT NULL, hash TEXT, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS preferred_by_project ON preferred(project_id,id);`);
  const preferredList=(projectId,sessionId)=>db.prepare('SELECT id,session,task,path,name,kind,size,hash,created FROM preferred WHERE project_id=? AND (? IS NULL OR session=?) ORDER BY id DESC').all(projectId,sessionId??null,sessionId??null);
  const preferredOne=(projectId,id)=>db.prepare('SELECT * FROM preferred WHERE project_id=? AND id=?').get(projectId,id);
  const preferredTotal=()=>db.prepare('SELECT count(*) n,coalesce(sum(size),0) bytes FROM preferred').get();
  const addPreferred=row=>Number(db.prepare('INSERT INTO preferred(project_id,session,task,path,name,kind,size,file,hash,created) VALUES(?,?,?,?,?,?,?,?,?,?)').run(row.projectId,row.session??null,row.task??null,row.path,row.name,row.kind,row.size,row.file,row.hash??null,Date.now()).lastInsertRowid);
  // A copy a brief names as its preferred artwork stays until the brief picks another (the check is part of the
  // DELETE, so a brief choosing it at the same moment can't leave a dangling id).
  const removePreferred=(projectId,id)=>db.prepare('DELETE FROM preferred WHERE project_id=? AND id=? AND NOT EXISTS (SELECT 1 FROM gallery_briefs WHERE project_id=? AND preferred=?)').run(projectId,id,projectId,id).changes>0;
  const preferredUsedBy=(projectId,id)=>db.prepare('SELECT id,title FROM gallery_briefs WHERE project_id=? AND preferred=? ORDER BY id').all(projectId,id);
  /* ---------- Reset alerts ---------- */
  // "Alert me at reset" is saved with the provider limit, so it survives a restart and fires once.
  function limitAlert(agent,on){
    const row=db.prepare('SELECT value FROM provider_limits WHERE agent=?').get(agent);
    if(!row)throw conflict('This agent has no usage limit recorded any more.');
    const value=JSON.parse(row.value);
    if(on&&!value.resetAt)throw conflict('The provider didn’t report a reset time, so Relay can’t alert you at the reset.');
    db.prepare('UPDATE provider_limits SET value=? WHERE agent=?').run(JSON.stringify({...value,alert:!!on,alerted:on?false:value.alerted}),agent);
  }
  const markLimitAlerted=agent=>{const row=db.prepare('SELECT value FROM provider_limits WHERE agent=?').get(agent);if(row)db.prepare('UPDATE provider_limits SET value=? WHERE agent=?').run(JSON.stringify({...JSON.parse(row.value),alerted:true}),agent);};
  const removeDecision=(projectId,id)=>db.prepare('DELETE FROM decisions WHERE id=? AND project_id=?').run(id,projectId).changes>0;
  // Qwen was removed from Relay. Once, move stored tasks, stage records and saved prompts from the
  // workflows that included it onto the current two-agent workflows, mapping each old stage index to
  // its new one so recovery, resume and conditional stages keep reading the right records.
  if(!settings().qwenRemoved){
    db.exec('BEGIN IMMEDIATE');
    try{
      const steps=(map,step)=>step==null?null:map.steps[step]??null;
      // A task that was due to start at one of Qwen's stages starts at the next stage that still exists.
      const startAt=(map,step)=>{for(let i=step||0;i<map.steps.length;i++)if(map.steps[i]!=null)return map.steps[i];return route(map.mode).length;};
      const updateTask=db.prepare('UPDATE tasks SET mode=?,start_step=?,override=?,state=?,note=coalesce(?,note),finished=coalesce(finished,?) WHERE id=?');
      for(const task of db.prepare('SELECT id,mode,start_step,override,state FROM tasks').all()){
        const map=legacyModes[task.mode];
        if(!map)continue;
        const start=startAt(map,task.start_step);
        let override=json(task.override,null);
        if(override)override=override.agent==='qwen'||steps(map,override.step)==null?null:{...override,step:steps(map,override.step)};
        // A queued task with nothing left to run once Qwen's stages are gone is cancelled, not run empty.
        const empty=task.state==='queued'&&start>=route(map.mode).length;
        updateTask.run(map.mode,Math.min(start,Math.max(0,route(map.mode).length-1)),override&&JSON.stringify(override),empty?'cancelled':task.state,
          empty?'Cancelled: its remaining step was Qwen’s, and Qwen was removed from Relay.':null,empty?Date.now():null,task.id);
      }
      const updateMessage=db.prepare('UPDATE messages SET mode=?,step=? WHERE id=?');
      for(const m of db.prepare('SELECT id,mode,step FROM messages WHERE mode IN ('+Object.keys(legacyModes).map(()=>'?').join(',')+')').all(...Object.keys(legacyModes))){
        const map=legacyModes[m.mode];
        updateMessage.run(map.mode,steps(map,m.step),m.id);
      }
      for(const p of db.prepare('SELECT id,mode FROM prompts WHERE mode IS NOT NULL').all())
        if(legacyModes[p.mode])db.prepare('UPDATE prompts SET mode=? WHERE id=?').run(legacyModes[p.mode].mode,p.id);
      db.prepare("DELETE FROM provider_limits WHERE agent='qwen'").run();
      const {qwenModel,...rest}=settings();
      db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...rest,qwenRemoved:true}));
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  // Project connections, pinned references, Gallery briefs/reviews and side chats keep their own tables.
  const extras={...connectionStore(db),...referenceStore(db),...galleryStore(db),...sideChatStore(db),...relayImportStore(db,path.join(directory,'relay.sqlite'))};
  const todos=todoStore(db);
  // Tasks waiting for a slot in any project (an application update waits for these too).
  extras.queuedCount=()=>db.prepare("SELECT count(*) n FROM tasks WHERE state='queued'").get().n;
  return {continuity:continuityStore(db),...extras,...todos,...diagnosticsStore(db),collaborationWork,saveCollaborationWork,continueCollaboration,pairWork,savePairWork,pairWorkFor,relayNote,savePermission,permission,permissionsFor,settings, projects, project, createProject, get defaultProject(){return defaultProject;}, renameProject, deleteProject, renameSession, sessions, session, messages, tasks, task, begin, startAgent, recordUsage, analytics,
    claudeSession,claudeAttachment,attachClaude,claudeStarted,finishClaude,agentThread,saveAgentThread,resetAgentThread,agentThreads,
    phonePairing,rememberPhoneAddress,rememberPhoneSession,providerLimits,setProviderLimit,wakeAgent,messagePage,messageControls,
    enqueue,askDirection,enqueueRecovery,recoveryPoint,claimNext,waiting,cancelQueued,holdTask,limitWaits,autoResume,stopWaiting,runningChildren,
    questBoard,markSeen,questHistory,questionsFor,questionRounds,openQuestions,askQuestions,saveQuestionDraft,answerQuestions,
    decisions,addDecision,updateDecision,removeDecision,lineage,skipStage,addDirection,deliverDirections,claimDirections,editDirection,withdrawDirection,pendingDirections,attachmentInUse,
    beginSnapshot,saveSnapshot,saveCoverage,snapshotOf,snapshotChain,sharedChanges,snapshotSummary,markUndone,unfinishedSnapshots,pruneSnapshots,
    sessionTeam,lastTeam,saveSessionTeam,sessionFamily,quietSessions,archiveSession,deleteSession,
    notes,saveNotes,profile,saveProfile,setRestore,skipSnapshot,preferredList,preferredOne,preferredTotal,addPreferred,removePreferred,preferredUsedBy,limitAlert,markLimitAlerted,
    spendToday,spendTask,noteTask,search,prompts,addPrompt,updatePrompt,removePrompt,
    finishTask:(id,state)=>db.prepare("UPDATE tasks SET state=?,finished=? WHERE id=? AND state='running'").run(state,Date.now(),id),
    saveSettings: s => db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(s)),
    // Run records: the model a turn was launched with, and the last time its agent produced output.
    configureRun: (id,model,tracking=null) => db.prepare('UPDATE messages SET configured=?,child_tracking=? WHERE id=?').run(model||'',tracking,id),
    saveChild,childRuns,
    // Whether two folders are the same or one contains the other (unknown folders count as overlapping).
    foldersOverlap:(a,b)=>overlaps(pathKey(a),pathKey(b)),
    touch: (id,at=Date.now()) => db.prepare("UPDATE messages SET activity=? WHERE id=? AND state='running'").run(at,id),
    progress: (id,text,detail) => {db.prepare('UPDATE messages SET text=?,detail=? WHERE id=?').run(text,detail,id);todos.syncTodos(id,text);},
    evidence: (id,{files,checks}) => db.prepare('UPDATE messages SET files=?,checks=? WHERE id=?').run(files?.length?JSON.stringify(files):null,checks?.length?JSON.stringify(checks):null,id),
    // Previous completed output for a step in the same task lineage (used to brief a retry).
    lastAttempt: (taskId,step) => db.prepare('SELECT m.id,m.author,m.text,m.state,m.detail FROM messages m JOIN tasks t ON t.id=m.task WHERE coalesce(t.root,t.id)=(SELECT coalesce(root,id) FROM tasks WHERE id=?) AND m.step=? AND m.task<>? AND m.state<>? ORDER BY m.id DESC LIMIT 1').get(taskId,step,taskId,'skipped'),
    finish: (id,state,text,detail) => {db.prepare('UPDATE messages SET state=?,text=?,detail=?,continuity=?,finished=? WHERE id=?').run(state,text,detail,state==='done'?capture(text):null,Date.now(),id);todos.syncTodos(id,text);closeChildren(id);},
    close: () => db.close()};
}
