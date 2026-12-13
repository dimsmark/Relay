// Side chats: a separate, persistent conversation next to the main one, optionally started from a quote
// ("Ask in side chat"). A side chat is its own session (so its messages, tasks and history never land in the main
// conversation), linked to its parent session and to the quoted passage. Questions in it run as side questions:
// one agent, read-only, next to whatever the main conversation is doing.
//
// Quote provenance: the parent message id, the character offsets and the exact quoted text, plus a fingerprint
// of the whole message at that time. quoteState() says whether the message still holds that text.
import {randomUUID, createHash} from 'node:crypto';

const issue = (status, message) => Object.assign(new Error(message), {status});
export const quoteLimit = 4000;
export const draftLimit = 24000;
export const chatLimit = 100;
const digest = text => createHash('sha256').update(String(text)).digest('hex').slice(0, 32);

export function sideChatStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS side_chats (
      id TEXT PRIMARY KEY REFERENCES sessions(id), project_id TEXT NOT NULL REFERENCES projects(id), parent TEXT NOT NULL REFERENCES sessions(id),
      message INTEGER, quote TEXT, quote_start INTEGER, quote_end INTEGER, message_hash TEXT, draft TEXT, archived INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS side_chats_by_parent ON side_chats(parent,created);`);
  const row = (projectId, id) => db.prepare('SELECT * FROM side_chats WHERE project_id=? AND id=?').get(projectId, id);
  const quoteState = c => {
    if (c.message == null) return null;
    const m = db.prepare('SELECT text FROM messages WHERE id=? AND session=?').get(c.message, c.parent);
    if (!m) return 'missing';
    if (digest(m.text) === c.message_hash) return 'same';
    return m.text.slice(c.quote_start, c.quote_end) === c.quote || m.text.includes(c.quote) ? 'moved' : 'changed';
  };
  const shape = c => c && {id: c.id, parent: c.parent, title: db.prepare('SELECT title FROM sessions WHERE id=?').get(c.id)?.title || '',
    quote: c.message == null ? null : {message: c.message, text: c.quote, start: c.quote_start, end: c.quote_end, state: quoteState(c)},
    draft: c.draft || '', archived: !!c.archived, created: c.created, updated: c.updated,
    messages: db.prepare('SELECT count(*) n FROM messages WHERE session=?').get(c.id).n,
    running: !!db.prepare("SELECT 1 FROM tasks WHERE session=? AND state IN ('queued','running')").get(c.id)};
  return {
    sideChats: (projectId, parent, {archived = false} = {}) => db.prepare('SELECT * FROM side_chats WHERE project_id=? AND parent=? AND (?=1 OR archived=0) ORDER BY created').all(projectId, parent, +archived).map(shape),
    sideChat: (projectId, id) => shape(row(projectId, id)),
    // The side chats a session list should know about: {session id: parent id}.
    sideChatParents: projectId => Object.fromEntries(db.prepare('SELECT id,parent FROM side_chats WHERE project_id=?').all(projectId).map(r => [r.id, r.parent])),
    isSideChat: id => !!db.prepare('SELECT 1 FROM side_chats WHERE id=?').get(id),
    // quote: {message, start, end, text} or null for a side chat without a quote.
    createSideChat({projectId, parent, quote = null, title = ''}) {
      const p = db.prepare('SELECT * FROM sessions WHERE id=? AND project_id=?').get(parent, projectId);
      if (!p) throw issue(404, 'Session not found in this project.');
      if (db.prepare('SELECT 1 FROM side_chats WHERE id=?').get(parent)) throw issue(409, 'Open a side chat from the main conversation, not from another side chat.');
      if (db.prepare('SELECT count(*) n FROM side_chats WHERE parent=? AND archived=0').get(parent).n >= chatLimit) throw issue(409, 'This conversation has ' + chatLimit + ' side chats. Archive some first.');
      let q = null;
      if (quote != null) {
        if (!Number.isSafeInteger(quote.message)) throw issue(400, 'Choose the message to quote.');
        const m = db.prepare('SELECT id,text FROM messages WHERE id=? AND session=?').get(quote.message, parent);
        if (!m) throw issue(404, 'That message is not in this conversation.');
        const text = typeof quote.text === 'string' ? quote.text : '';
        if (!text.trim() || text.length > quoteLimit) throw issue(400, 'Quote up to ' + quoteLimit.toLocaleString('en-US') + ' characters.');
        let start = Number.isSafeInteger(quote.start) ? quote.start : -1;
        // The offsets the browser sent must point at the quoted text; otherwise use its first occurrence.
        if (start < 0 || m.text.slice(start, start + text.length) !== text) start = m.text.indexOf(text);
        if (start < 0) throw issue(409, 'The quoted text is not in that message (it may have changed). Select it again.');
        q = {message: m.id, text, start, end: start + text.length, hash: digest(m.text)};
      }
      const name = (typeof title === 'string' && title.trim() ? title.trim() : q ? 'Side chat: “' + q.text.replace(/\s+/g, ' ').slice(0, 60) + '”' : 'Side chat').slice(0, 78);
      const id = randomUUID(), now = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO sessions(id,title,folder,updated,project_id) VALUES(?,?,?,?,?)').run(id, name, p.folder, now, projectId);
        db.prepare('INSERT INTO side_chats(id,project_id,parent,message,quote,quote_start,quote_end,message_hash,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)')
          .run(id, projectId, parent, q?.message ?? null, q?.text ?? null, q?.start ?? null, q?.end ?? null, q?.hash ?? null, now, now);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return id;
    },
    saveSideChatDraft(projectId, id, draft) {
      if (typeof draft !== 'string' || draft.length > draftLimit) throw issue(400, 'A draft can be up to 24,000 characters.');
      if (!db.prepare('UPDATE side_chats SET draft=?,updated=? WHERE project_id=? AND id=?').run(draft, Date.now(), projectId, id).changes) throw issue(404, 'Side chat not found.');
    },
    archiveSideChat(projectId, id, archived = true) {
      if (!db.prepare('UPDATE side_chats SET archived=?,updated=? WHERE project_id=? AND id=?').run(+!!archived, Date.now(), projectId, id).changes) throw issue(404, 'Side chat not found.');
    },
    // The question text for an agent: the first question in a quoted side chat carries the quote, so the agent
    // knows what it is being asked about. Later turns see it in the side chat's own history.
    // requestKey: the submission being sent. Resending a submission that was already queued returns the exact
    // text it was queued with (even after later questions), so enqueue() sees the same submission and doesn't
    // ask twice; a different question under the same key still conflicts there.
    sideChatPrompt(projectId, id, text, requestKey = null) {
      const c = row(projectId, id);
      if (!c) throw issue(404, 'Side chat not found.');
      const quoted = () => {
        const title = db.prepare('SELECT title FROM sessions WHERE id=?').get(c.parent)?.title || 'the main conversation';
        return 'This is a side chat about a passage quoted from the conversation “' + title + '” (message ' + c.message + '):\n\n' +
          c.quote.split(/\r?\n/).map(l => '> ' + l).join('\n') + '\n\n' + text;
      };
      if (requestKey != null) {
        const sent = db.prepare('SELECT text FROM tasks WHERE session=? AND request_key=?').get(id, requestKey);
        if (sent && (sent.text === text || (c.quote != null && sent.text === quoted()))) return sent.text;
      }
      if (c.archived) throw issue(409, 'This side chat is archived. Restore it to ask in it.');
      const first = !db.prepare('SELECT 1 FROM tasks WHERE session=? AND request_key IS NOT ? LIMIT 1').get(id, requestKey);
      return first && c.quote != null ? quoted() : text;
    },
    clearSideChatDraft: (projectId, id) => db.prepare("UPDATE side_chats SET draft=NULL,updated=? WHERE project_id=? AND id=?").run(Date.now(), projectId, id),
  };
}
