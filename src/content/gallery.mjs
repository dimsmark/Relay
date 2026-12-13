// Output gallery: images, documents and other outputs each task produced, and preferred copies.
// Outputs come from three places, combined and de-duplicated: files the restore point saw change
// (this catches images made by scripts), files the agent reported editing, and project files an agent
// referenced in its reply (this catches outputs of read-only tasks and files too large for restore points).
// Every candidate is checked to be a real file inside the project before it is listed.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import {fileInfo, safeName, attachmentFolder} from '../projects/project-files.mjs';

// Text outputs worth showing; source code changes are in "View changes" instead.
const textOutputs = new Set(['.md', '.markdown', '.csv', '.tsv', '.txt', '.html', '.htm', '.svg', '.log']);
const outputLike = /\.(png|jpe?g|gif|webp|avif|bmp|svg|pdf|mp4|webm|mov|m4v|mp3|wav|ogg|flac|csv|tsv|md|markdown|html?|txt|glb|gltf|fbx|obj|zip|docx?|xlsx?|pptx?|psd|ase|aseprite|tga|ico)$/i;
export const preferredLimits = {file: 50 * 1024 * 1024, total: 1024 * 1024 * 1024, count: 500};
const issue = (status, message) => Object.assign(new Error(message), {status});

export function isOutput(info) {
  if (['image', 'pdf', 'video', 'audio', 'other'].includes(info.kind)) return true;
  return textOutputs.has(path.extname(info.path).toLowerCase());
}

// Project paths an agent referenced in a reply: Markdown images and links, and file names in backticks.
export function references(text) {
  const out = new Set();
  const value = String(text || '');
  for (const m of value.matchAll(/!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))/g)) out.add(m[1] || m[2]);
  for (const m of value.matchAll(/`([^`\n]{3,300})`/g)) if (outputLike.test(m[1].replace(/(?::\d+(?::\d+)?|#L\d+)$/, ''))) out.add(m[1]);
  return [...out].filter(p => p && !/^(https?|data|mailto):/i.test(p));
}

export async function gallery({folder, store, snapshots, session, limit = 80}) {
  const roots = new Map();
  for (const t of store.tasks(session.id)) {
    const root = t.root ?? t.id;
    if (!roots.has(root)) roots.set(root, []);
    roots.get(root).push(t);
  }
  const messages = store.messages(session.id).filter(m => m.author !== 'user' && m.task != null);
  const groups = [];
  for (const [root, list] of [...roots].reverse()) {
    const ids = new Set(list.map(t => t.id)), latest = list.at(-1);
    const candidates = new Map();
    const add = (p, source) => { if (!p) return; if (!candidates.has(p)) candidates.set(p, new Set()); candidates.get(p).add(source); };
    try { for (const c of snapshots.combined(latest.id).changes) if (c.exists) add(c.path, 'changed'); } catch {}
    for (const m of messages.filter(m => ids.has(m.task))) {
      for (const f of m.files || []) add(f, 'recorded');
      if (m.state === 'done') for (const r of references(m.text)) add(r, 'mentioned');
    }
    const items = new Map();
    for (const [source, sources] of [...candidates].slice(0, 300)) {
      if (items.size >= limit) break;
      let info;
      try { info = await fileInfo(folder, source); } catch { continue; }
      if (info.path.startsWith(attachmentFolder + '/') || !isOutput(info)) continue;
      const prior = items.get(info.path);
      if (prior) { for (const s of sources) if (!prior.sources.includes(s)) prior.sources.push(s); continue; }
      items.set(info.path, {path: info.path, name: info.name, size: info.size, modified: info.modified, kind: info.kind, sources: [...sources]});
    }
    if (items.size) groups.push({task: latest.id, root, title: list[0].text.slice(0, 140), state: latest.state, items: [...items.values()]});
  }
  return groups;
}

// Copy a project file into Relay's data folder as a preferred version.
export async function keepPreferred({folder, directory, store, projectId, session, task, source}) {
  const info = await fileInfo(folder, source);
  if (info.size > preferredLimits.file) throw issue(413, 'Preferred copies can be up to 50 MB each.');
  const total = store.preferredTotal();
  if (total.n >= preferredLimits.count) throw issue(409, 'You have ' + preferredLimits.count + ' preferred copies. Remove some first.');
  if (total.bytes + info.size > preferredLimits.total) throw issue(409, 'Preferred copies would use more than 1 GB. Remove some first.');
  const data = await fs.readFile(path.join(await fs.realpath(folder), info.path));
  const hash = createHash('sha256').update(data).digest('hex');
  if (store.preferredList(projectId).some(p => p.path === info.path && p.hash === hash)) throw issue(409, 'This exact version is already marked as preferred.');
  await fs.mkdir(directory, {recursive: true});
  const file = randomBytes(6).toString('hex') + '-' + safeName(info.name);
  await fs.writeFile(path.join(directory, file), data, {flag: 'wx'});
  return store.addPreferred({projectId, session, task, path: info.path, name: info.name, kind: info.kind, size: info.size, file, hash});
}

export async function dropPreferred({directory, store, projectId, id}) {
  const row = store.preferredOne(projectId, id);
  if (!row) throw issue(404, 'Preferred copy not found.');
  if (!store.removePreferred(projectId, id)) {
    // A brief names this copy as its preferred artwork: keep it until the brief picks another.
    const briefs = store.preferredUsedBy(projectId, id);
    if (briefs.length) throw issue(409, 'This copy is the preferred artwork of the brief ' + briefs.slice(0, 3).map(b => '“' + b.title + '”').join(', ') + '. Choose another preferred copy there (or clear it) first.');
    throw issue(404, 'Preferred copy not found.');
  }
  await fs.rm(path.join(directory, row.file), {force: true});
}

/* ---------- Briefs, reference roles and the review inbox ---------- */
// A brief says what artwork is wanted. It can list pinned references (references.mjs) with the role each plays,
// and name one preferred copy as the chosen artwork. The review inbox lists gallery outputs whose current content
// (by SHA-256) has no decision yet; a decision belongs to that exact content, so a file that changes again
// comes back to the inbox.
export const briefStates = ['open', 'done', 'archived'];
export const referenceRoles = ['style', 'subject', 'composition', 'color', 'character', 'avoid', 'other'];
export const decisions = ['approved', 'changes', 'rejected'];
export function galleryStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS gallery_briefs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, text TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open', preferred INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS brief_references (
      brief INTEGER NOT NULL REFERENCES gallery_briefs(id) ON DELETE CASCADE, ref TEXT NOT NULL, role TEXT NOT NULL, note TEXT, PRIMARY KEY(brief,ref)
    );
    CREATE TABLE IF NOT EXISTS output_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL, hash TEXT NOT NULL,
      decision TEXT NOT NULL, note TEXT, brief INTEGER, task INTEGER, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS output_reviews_by_file ON output_reviews(project_id,path,hash);`);
  // reference_id: the exact pinned version (a pinned_references row) the brief uses. A brief lists one version
  // per reference; a newer version of the same file is used only when the user picks it.
  if (!db.prepare('PRAGMA table_info(brief_references)').all().some(c => c.name === 'reference_id')) db.exec('ALTER TABLE brief_references ADD COLUMN reference_id INTEGER');
  const pinnedRow = (projectId, id) => Number.isSafeInteger(id) ? db.prepare('SELECT id,ref,version,hash,name FROM pinned_references WHERE project_id=? AND id=?').get(projectId, id) : null;
  const brief = (projectId, id) => db.prepare('SELECT * FROM gallery_briefs WHERE project_id=? AND id=?').get(projectId, id);
  const need = (projectId, id) => { const b = Number.isSafeInteger(id) && brief(projectId, id); if (!b) throw issue(404, 'Brief not found.'); return b; };
  const fields = v => {
    const title = typeof v?.title === 'string' ? v.title.trim() : '';
    const text = typeof v?.text === 'string' ? v.text.trim() : '';
    if (!title || title.length > 120) throw issue(400, 'Give the brief a title of up to 120 characters.');
    if (text.length > 8000) throw issue(400, 'Keep the brief to 8,000 characters.');
    return {title, text};
  };
  const note = (v, limit = 1000) => { if (v == null || v === '') return null; if (typeof v !== 'string' || v.length > limit) throw issue(400, 'Keep the note to ' + limit + ' characters.'); return v.trim() || null; };
  return {
    briefs: projectId => db.prepare('SELECT * FROM gallery_briefs WHERE project_id=? ORDER BY state=\'archived\', updated DESC').all(projectId).map(b => ({
      id: b.id, title: b.title, text: b.text, state: b.state, preferred: b.preferred ?? null, created: b.created, updated: b.updated,
      // reference/version/hash: the exact pinned version; null if it predates version pinning in briefs.
      references: db.prepare('SELECT r.ref,r.role,r.note,r.reference_id,p.version,p.hash FROM brief_references r LEFT JOIN pinned_references p ON p.id=r.reference_id AND p.project_id=? WHERE r.brief=? ORDER BY r.rowid').all(projectId, b.id)
        .map(r => ({ref: r.ref, reference: r.version == null ? null : r.reference_id, version: r.version ?? null, hash: r.hash ?? null, role: r.role, note: r.note || ''}))})),
    addBrief(projectId, v) {
      const f = fields(v);
      if (db.prepare('SELECT count(*) n FROM gallery_briefs WHERE project_id=?').get(projectId).n >= 200) throw issue(409, 'This project has 200 briefs. Remove some first.');
      const now = Date.now();
      return Number(db.prepare('INSERT INTO gallery_briefs(project_id,title,text,state,created,updated) VALUES(?,?,?,\'open\',?,?)').run(projectId, f.title, f.text, now, now).lastInsertRowid);
    },
    updateBrief(projectId, id, v) {
      const b = need(projectId, id);
      const f = v.title === undefined && v.text === undefined ? {title: b.title, text: b.text} : fields({title: v.title ?? b.title, text: v.text ?? b.text});
      const state = v.state === undefined ? b.state : v.state;
      if (!briefStates.includes(state)) throw issue(400, 'A brief is open, done or archived.');
      let preferred = b.preferred;
      if (v.preferred !== undefined) {
        if (v.preferred !== null && (!Number.isSafeInteger(v.preferred) || !db.prepare('SELECT 1 FROM preferred WHERE project_id=? AND id=?').get(projectId, v.preferred))) throw issue(404, 'Preferred copy not found.');
        preferred = v.preferred;
      }
      db.prepare('UPDATE gallery_briefs SET title=?,text=?,state=?,preferred=?,updated=? WHERE id=?').run(f.title, f.text, state, preferred, Date.now(), id);
    },
    removeBrief(projectId, id) { need(projectId, id); db.prepare('DELETE FROM brief_references WHERE brief=?').run(id); db.prepare('DELETE FROM gallery_briefs WHERE id=?').run(id); },
    // Lists one exact pinned version in the brief with its role. `reference` is that version's id (a
    // pinned_references row in this project); without it, the reference's latest version at this moment is
    // recorded, and keeps being the one used after newer versions are pinned. Changing only the role or note
    // keeps the recorded version unless `reference` names another. role null removes the reference from the brief.
    // Returns {ref, reference, version}.
    setBriefReference(projectId, id, ref, role, text, reference = null) {
      need(projectId, id);
      let row = null;
      if (reference != null) {
        row = pinnedRow(projectId, reference);
        if (!row) throw issue(404, 'Pinned version not found in this project.');
        if (ref != null && ref !== row.ref) throw issue(400, 'That version belongs to another reference.');
        ref = row.ref;
      }
      if (typeof ref !== 'string' || !db.prepare('SELECT 1 FROM pinned_references WHERE project_id=? AND ref=?').get(projectId, ref)) throw issue(404, 'Pinned reference not found.');
      if (role == null) { db.prepare('DELETE FROM brief_references WHERE brief=? AND ref=?').run(id, ref); db.prepare('UPDATE gallery_briefs SET updated=? WHERE id=?').run(Date.now(), id); return {ref, reference: null, version: null}; }
      if (!referenceRoles.includes(role)) throw issue(400, 'Choose a role: ' + referenceRoles.join(', ') + '.');
      const existing = db.prepare('SELECT reference_id FROM brief_references WHERE brief=? AND ref=?').get(id, ref);
      if (!row && existing?.reference_id != null) row = pinnedRow(projectId, existing.reference_id);
      if (!row) row = db.prepare('SELECT id,ref,version,hash,name FROM pinned_references WHERE project_id=? AND ref=? ORDER BY version DESC LIMIT 1').get(projectId, ref);
      if (!existing && db.prepare('SELECT count(*) n FROM brief_references WHERE brief=?').get(id).n >= 30) throw issue(409, 'A brief can list up to 30 references.');
      db.prepare('INSERT INTO brief_references(brief,ref,role,note,reference_id) VALUES(?,?,?,?,?) ON CONFLICT(brief,ref) DO UPDATE SET role=excluded.role,note=excluded.note,reference_id=excluded.reference_id')
        .run(id, ref, role, note(text, 400), row.id);
      db.prepare('UPDATE gallery_briefs SET updated=? WHERE id=?').run(Date.now(), id);
      return {ref, reference: row.id, version: row.version};
    },
    reviewOutput(projectId, {path: p, hash, decision, text, brief: briefId = null, task = null}) {
      if (typeof p !== 'string' || !p || p.length > 1000) throw issue(400, 'Choose a file.');
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) throw issue(400, 'Reload the gallery: this file has no content fingerprint.');
      if (!decisions.includes(decision)) throw issue(400, 'Choose approve, ask for changes or reject.');
      if (briefId != null) need(projectId, briefId);
      return Number(db.prepare('INSERT INTO output_reviews(project_id,path,hash,decision,note,brief,task,created) VALUES(?,?,?,?,?,?,?,?)').run(projectId, p, hash, decision, note(text), briefId, task, Date.now()).lastInsertRowid);
    },
    // The latest decision for each exact (path, content), most recent first: a capped list for display only.
    // Whether an output is reviewed is decided by reviewsFor(), never by presence in this list.
    outputReviews: (projectId, limit = 500) => db.prepare('SELECT r.* FROM output_reviews r WHERE r.project_id=? AND r.id=(SELECT max(id) FROM output_reviews x WHERE x.project_id=r.project_id AND x.path=r.path AND x.hash=r.hash) ORDER BY r.id DESC LIMIT ?').all(projectId, limit).map(reviewRow),
    // The latest decision for each of exactly these (path, hash) pairs, keyed path + '\0' + hash. Uses the
    // output_reviews_by_file index per pair, so it does not depend on how many decisions the project has.
    reviewsFor(projectId, pairs) {
      const one = db.prepare('SELECT * FROM output_reviews WHERE project_id=? AND path=? AND hash=? ORDER BY id DESC LIMIT 1');
      const found = new Map();
      for (const {path: p, hash} of pairs) {
        const key = p + '\0' + hash;
        if (found.has(key)) continue;
        const row = one.get(projectId, p, hash);
        if (row) found.set(key, reviewRow(row));
      }
      return found;
    },
  };
}

// Content fingerprints of gallery outputs, cached by (path, size, modified) so polling doesn't re-read files.
const hashes = new Map();
export async function fingerprint(folder, item) {
  if (item.size > preferredLimits.file) return null;
  const key = folder + '\0' + item.path + '\0' + item.size + '\0' + item.modified;
  if (hashes.has(key)) return hashes.get(key);
  try {
    const hash = createHash('sha256').update(await fs.readFile(path.join(await fs.realpath(folder), item.path))).digest('hex');
    if (hashes.size > 2000) hashes.clear();
    hashes.set(key, hash);
    return hash;
  } catch { return null; }
}

const reviewRow = r => ({id: r.id, path: r.path, hash: r.hash, decision: r.decision, note: r.note || '', brief: r.brief ?? null, task: r.task ?? null, created: r.created});

// Adds hash and review to each gallery item and returns the inbox: items whose current content has no decision.
// `lookup(pairs)` returns a Map of the decisions for exactly the displayed (path, hash) pairs (store.reviewsFor),
// so an older decision is never mistaken for a missing one.
export async function reviewInbox({folder, groups, lookup}) {
  for (const g of groups) for (const item of g.items) item.hash = await fingerprint(folder, item);
  const pairs = groups.flatMap(g => g.items.filter(i => i.hash).map(i => ({path: i.path, hash: i.hash})));
  const byKey = pairs.length ? lookup(pairs) : new Map();
  const inbox = [];
  for (const g of groups) for (const item of g.items) {
    item.review = item.hash ? byKey.get(item.path + '\0' + item.hash) || null : null;
    if (item.hash && !item.review && !inbox.some(i => i.path === item.path)) inbox.push({path: item.path, name: item.name, kind: item.kind, hash: item.hash, task: g.task});
  }
  return inbox;
}
