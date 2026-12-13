// Version-pinned references: a project file the user wants agents and themselves to refer to exactly as it was
// when pinned. Each pin copies the file into Relay's data folder with its SHA-256, so the reference keeps that
// version when the source is edited, replaced or deleted. Pinning the same path again (after it changed) adds
// the next version; earlier versions are never rewritten. A version can be removed, but not changed, and its
// number is never reused (reference_counters), so a reference id plus a version always names the same bytes.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash, randomBytes} from 'node:crypto';
import {fileInfo, safeName} from '../projects/project-files.mjs';

const issue = (status, message) => Object.assign(new Error(message), {status});
export const referenceLimits = {file: 50 * 1024 * 1024, total: 1024 * 1024 * 1024, count: 500};

export function referenceStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS pinned_references (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), ref TEXT NOT NULL, version INTEGER NOT NULL,
      path TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, file TEXT NOT NULL,
      title TEXT, note TEXT, created INTEGER NOT NULL, UNIQUE(ref,version)
    );
    CREATE INDEX IF NOT EXISTS references_by_project ON pinned_references(project_id,ref,version);
    CREATE TABLE IF NOT EXISTS reference_counters (ref TEXT PRIMARY KEY, project_id TEXT NOT NULL, last INTEGER NOT NULL);`);
  // The highest version number a reference ever had. It only grows, so removing a version never frees its number:
  // (ref, version) always names the same bytes, even after that version is gone.
  const nextVersion = (projectId, ref) => 1 + Math.max(
    db.prepare('SELECT last FROM reference_counters WHERE ref=? AND project_id=?').get(ref, projectId)?.last ?? 0,
    db.prepare('SELECT coalesce(max(version),0) v FROM pinned_references WHERE ref=?').get(ref).v);
  // Briefs (gallery.mjs) that list one exact version.
  const usedBy = (projectId, ids) => ids.length ? db.prepare(`SELECT DISTINCT b.id,b.title FROM brief_references r JOIN gallery_briefs b ON b.id=r.brief
    WHERE b.project_id=? AND r.reference_id IN (${ids.map(() => '?').join(',')}) ORDER BY b.id`).all(projectId, ...ids) : [];
  const shape = r => r && {id: r.id, ref: r.ref, version: r.version, path: r.path, name: r.name, kind: r.kind, size: r.size, hash: r.hash, title: r.title || '', note: r.note || '', created: r.created};
  return {
    referenceRows: projectId => db.prepare('SELECT * FROM pinned_references WHERE project_id=? ORDER BY ref,version').all(projectId).map(shape),
    referenceOne: (projectId, id) => db.prepare('SELECT * FROM pinned_references WHERE project_id=? AND id=?').get(projectId, id),
    referenceLatest: (projectId, ref) => shape(db.prepare('SELECT * FROM pinned_references WHERE project_id=? AND ref=? ORDER BY version DESC LIMIT 1').get(projectId, ref)),
    referenceByPath: (projectId, p) => db.prepare('SELECT ref FROM pinned_references WHERE project_id=? AND path=? ORDER BY id DESC LIMIT 1').get(projectId, p)?.ref ?? null,
    referenceTotal: () => db.prepare('SELECT count(*) n,coalesce(sum(size),0) bytes FROM pinned_references').get(),
    // Numbers the new version and records it in one transaction; returns {id, version}.
    addReference(row) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const version = nextVersion(row.projectId, row.ref);
        const id = Number(db.prepare('INSERT INTO pinned_references(project_id,ref,version,path,name,kind,size,hash,file,title,note,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(row.projectId, row.ref, version, row.path, row.name, row.kind, row.size, row.hash, row.file, row.title || null, row.note || null, Date.now()).lastInsertRowid);
        db.prepare('INSERT INTO reference_counters(ref,project_id,last) VALUES(?,?,?) ON CONFLICT(ref) DO UPDATE SET last=max(last,excluded.last)').run(row.ref, row.projectId, version);
        db.exec('COMMIT');
        return {id, version};
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    referenceUsedBy: usedBy,
    // Only the title and note can change: they describe the reference, not its pinned content.
    describeReference: (projectId, ref, title, note) => db.prepare('UPDATE pinned_references SET title=?,note=? WHERE project_id=? AND ref=?').run(title || null, note || null, projectId, ref).changes > 0,
    removeReferenceVersion: (projectId, id) => db.prepare('DELETE FROM pinned_references WHERE project_id=? AND id=?').run(projectId, id).changes > 0,
    referenceFiles: (projectId, ref) => db.prepare('SELECT id,file FROM pinned_references WHERE project_id=? AND ref=?').all(projectId, ref),
    // Removing the whole reference also removes it from every brief that listed it (gallery.mjs); the counter
    // stays, so its version numbers are never handed out again.
    removeReference(projectId, ref) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const gone = db.prepare('DELETE FROM pinned_references WHERE project_id=? AND ref=?').run(projectId, ref).changes > 0;
        if (gone) db.prepare('DELETE FROM brief_references WHERE ref=? AND brief IN (SELECT id FROM gallery_briefs WHERE project_id=?)').run(ref, projectId);
        db.exec('COMMIT');
        return gone;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

const text = (value, limit, label) => {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > limit) throw issue(400, label + ' can be up to ' + limit + ' characters.');
  return value.trim();
};

async function sha(file) { return createHash('sha256').update(await fs.readFile(file)).digest('hex'); }

// Pins `source` (a project file). With an existing reference for the same path, adds the next version unless
// the content is the same as the latest version.
export async function pin({folder, directory, store, projectId, source, title, note}) {
  const info = await fileInfo(folder, source);
  if (info.size > referenceLimits.file) throw issue(413, 'References can be up to 50 MB each.');
  const total = store.referenceTotal();
  if (total.n >= referenceLimits.count) throw issue(409, 'You have ' + referenceLimits.count + ' pinned versions. Remove some first.');
  if (total.bytes + info.size > referenceLimits.total) throw issue(409, 'Pinned references would use more than 1 GB. Remove some first.');
  const data = await fs.readFile(path.join(await fs.realpath(folder), info.path));
  const hash = createHash('sha256').update(data).digest('hex');
  const ref = store.referenceByPath(projectId, info.path);
  const latest = ref ? store.referenceLatest(projectId, ref) : null;
  if (latest?.hash === hash) throw issue(409, 'This exact version is already pinned (version ' + latest.version + ').');
  await fs.mkdir(directory, {recursive: true});
  const file = randomBytes(6).toString('hex') + '-' + safeName(info.name);
  await fs.writeFile(path.join(directory, file), data, {flag: 'wx'});
  const family = ref || randomBytes(8).toString('hex');
  let added;
  try {
    added = store.addReference({projectId, ref: family, path: info.path, name: info.name, kind: info.kind,
      size: info.size, hash, file, title: text(title, 120, 'The title') || latest?.title, note: text(note, 1000, 'The note') || latest?.note});
  } catch (e) { await fs.rm(path.join(directory, file), {force: true}); throw e; }
  return {id: added.id, ref: family, version: added.version};
}

// References grouped with their versions, and whether the source file still matches the latest pinned version:
// source 'same' | 'changed' | 'missing' (deleted, moved, or no longer readable).
export async function listReferences({folder, store, projectId}) {
  const groups = new Map();
  for (const r of store.referenceRows(projectId)) {
    if (!groups.has(r.ref)) groups.set(r.ref, {ref: r.ref, path: r.path, title: r.title, note: r.note, versions: []});
    groups.get(r.ref).versions.push(r);
  }
  const root = await fs.realpath(folder).catch(() => null);
  const list = [];
  for (const g of groups.values()) {
    const latest = g.versions.at(-1);
    let source = 'missing';
    if (root) {
      try { source = (await sha(path.join(root, (await fileInfo(folder, g.path)).path))) === latest.hash ? 'same' : 'changed'; } catch {}
    }
    list.push({...g, title: latest.title, note: latest.note, latest: latest.version, source});
  }
  return list;
}

export async function removeReference({directory, store, projectId, ref, id = null}) {
  const rows = store.referenceFiles(projectId, ref).filter(r => id == null || r.id === id);
  if (!rows.length) throw issue(404, 'Reference not found.');
  // A brief names one exact version; that version can't go while a brief relies on it.
  if (id != null) {
    const briefs = store.referenceUsedBy(projectId, [id]);
    if (briefs.length) throw issue(409, 'This version is used by the brief ' + briefs.slice(0, 3).map(b => '“' + b.title + '”').join(', ') + '. Remove it from the brief or choose another version there first.');
  }
  if (id == null) store.removeReference(projectId, ref); else store.removeReferenceVersion(projectId, id);
  for (const r of rows) await fs.rm(path.join(directory, r.file), {force: true});
}
