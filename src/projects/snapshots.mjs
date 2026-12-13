// Restore points: before a task that may edit files, Relay records every project file and keeps a copy
// of its contents; when the task ends it records what changed. That gives each task a "view changes"
// diff and an "undo" that works without git. Copies are stored once per distinct content (by hash),
// so unchanged files cost nothing after the first task.
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {kindOf} from './project-files.mjs';
import {normalizeAssignedPaths} from '../../public/routes.js';

// Folders that are tooling, caches or dependencies rather than project work.
export const skippedFolders = new Set(['.git', '.hg', '.svn', 'node_modules', '.relay', 'relay-attachments', '__pycache__', '.venv', 'venv',
  '.next', '.nuxt', '.cache', '.parcel-cache', '.turbo', '.godot', '.import', '.gradle', '.idea', '.vs', 'target', 'bower_components']);
export const limits = {fileSize: 15 * 1024 * 1024, files: 25000, total: 1024 * 1024 * 1024};
// Engine caches and build output, skipped only next to the engine's own project file, so a folder that
// happens to be called "Saved" or "Library" in another kind of project is still covered.
const unrealFolders = new Set(['Saved', 'Intermediate', 'DerivedDataCache', 'Binaries', 'Build']);
const unityFolders = new Set(['Library', 'Temp', 'Logs', 'obj', 'Build', 'Builds', 'UserSettings']);
export function skipIn(entries) {
  const names = new Set(entries.map(e => e.name));
  const unreal = entries.some(e => e.isFile() && /\.uproject$/i.test(e.name));
  const unity = names.has('Assets') && names.has('ProjectSettings');
  return name => skippedFolders.has(name) || (unreal && unrealFolders.has(name)) || (unity && unityFolders.has(name));
}

// A quick check of whether restore points can cover a project: walks the folders (with the same skips
// as a real scan) and stops as soon as the file or size budget is passed. Reads no file contents.
export async function measure(folder, {maxEntries = 60000} = {}) {
  const root = await fs.realpath(folder);
  let files = 0, total = 0, large = 0, seen = 0, over = null;
  async function walk(dir) {
    if (over) return;
    let entries;
    try { entries = await fs.readdir(dir, {withFileTypes: true}); } catch { return; }
    const skip = skipIn(entries);
    for (const entry of entries) {
      if (over) return;
      if (++seen > maxEntries) { over = 'files'; return; }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!skip(entry.name)) await walk(full); continue; }
      if (!entry.isFile()) continue;
      let stat;
      try { stat = await fs.stat(full); } catch { continue; }
      if (stat.size > limits.fileSize) { large++; continue; }
      files++; total += stat.size;
      if (files > limits.files) over = 'files';
      else if (total > limits.total) over = 'size';
    }
  }
  await walk(root);
  const git = !!(await fs.stat(path.join(root, '.git')).catch(() => null));
  return {fits: !over, over, files, total, large, git, at: Date.now()};
}

const issue = (status, message, extra) => Object.assign(new Error(message), {status}, extra);
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const posix = file => file.split(path.sep).join('/');

export function inside(root, file) {
  const relative = path.relative(root, file);
  return !!relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
}

// Shared-folder comparisons are independent of Git, including existing uncommitted files.
export function snapshotChanges(before, after, {only = null} = {}) {
  const aFiles=before.files||{}, bFiles=after.files||{};
  // Scanned names are real filesystem names, not user-supplied assignments. In particular,
  // Unix permits names that assignment validation rejects for Windows portability.
  const within=(file,scope)=>file.toLowerCase()===scope.toLowerCase()||file.toLowerCase().startsWith(scope.toLowerCase()+'/');
  const scope=only==null?null:normalizeAssignedPaths(only);
  const unavailable=[...Object.entries(aFiles),...Object.entries(bFiles)].filter(([,f])=>f.type==='unavailable').map(([file])=>file);
  const changes=[];
  for(const file of new Set([...Object.keys(aFiles),...Object.keys(bFiles)])){
    if(scope&&!scope.some(p=>within(file,p)))continue;
    const a=Object.hasOwn(aFiles,file)?aFiles[file]:null,b=Object.hasOwn(bFiles,file)?bFiles[file]:null;
    const modeChanged=a?.mode!=null&&b?.mode!=null&&a.mode!==b.mode;
    if(a&&b&&(a.type||'file')===(b.type||'file')&&!modeChanged&&(a.hash&&b.hash?a.hash===b.hash:
      a.size===b.size&&a.mtime===b.mtime&&a.ctime===b.ctime&&a.link===b.link))continue;
    changes.push({path:file,status:!a?'added':!b?'deleted':'modified',before:a?.hash??null,after:b?.hash??null,
      beforeMode:a?.mode,afterMode:b?.mode,size:b?.size??a?.size??0,existed:!!a,exists:!!b,
      restorable:!(a&&!a.hash)&&!(b&&!b.hash)&&!unavailable.some(p=>p==='.'||within(file,p)),kind:kindOf(file)});
  }
  return changes.sort((a,b)=>a.path.localeCompare(b.path));
}

export function createSnapshots(directory, store) {
  const objects = path.join(directory, 'snapshots', 'objects');
  const manifests = path.join(directory, 'snapshots', 'manifests');
  // Hashes by absolute path, reused while size and modification time are unchanged.
  const cache = new Map();
  const objectPath = hash => path.join(objects, hash.slice(0, 2), hash);
  const has = async hash => !!(await fs.stat(objectPath(hash)).catch(() => null));
  async function keep(hash, buffer) {
    if (await has(hash)) return;
    await fs.mkdir(path.dirname(objectPath(hash)), {recursive: true});
    const temp = objectPath(hash) + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp';
    await fs.writeFile(temp, buffer);
    await fs.rename(temp, objectPath(hash)).catch(async error => {
      await fs.rm(temp, {force: true});
      if(!(await has(hash)))throw error;
    });
  }

  // Every regular file under the project (links are not followed), with its hash. Files over the size
  // limit, or past the file and total-size budgets, are listed in "skipped" and are not restorable.
  async function scan(folder, {store: save = true, only = null, metadata = false, fresh = false} = {}) {
    const root = await fs.realpath(folder);
    const scope=only==null?null:normalizeAssignedPaths(only);
    const tolerant=!scope&&!metadata;
    const files = Object.create(null), skipped = [];
    let count = 0, total = 0;
    function unreadable(full,error){
      if(!tolerant)throw error;
      const relative=posix(path.relative(root,full))||'.';
      skipped.push(relative);
      files[relative]={type:'unavailable',hash:null};
      cache.delete(full);
    }
    async function record(full, stat) {
      const relative=posix(path.relative(root,full));
      const details={size:stat.size,mtime:stat.mtimeMs,ctime:stat.ctimeMs,mode:stat.mode&0o777,type:stat.isSymbolicLink()?'link':stat.isFile()?'file':'other'};
      if(!stat.isFile()){
        let link;
        try{if(stat.isSymbolicLink())link=await fs.readlink(full);}catch(error){unreadable(full,error);return;}
        skipped.push(relative);
        files[relative]={...details,hash:null,...(link==null?{}:{link})};
        return;
      }
      if(metadata){files[relative]={...details,hash:null};return;}
      if(stat.size>limits.fileSize||count>=limits.files||total+stat.size>limits.total){
        skipped.push(relative);files[relative]={...details,hash:null};return;
      }
      count++;total+=stat.size;
      const known=cache.get(full);
      let hash=!fresh&&known&&known.size===stat.size&&known.mtime===stat.mtimeMs&&known.ctime===stat.ctimeMs?known.hash:null;
      if(!hash||(save&&!(await has(hash)))){
        let buffer,next;
        try{buffer=await fs.readFile(full);next=await fs.lstat(full);}
        catch(error){unreadable(full,error);return;}
        if(!next.isFile()||next.size!==stat.size||next.mtimeMs!==stat.mtimeMs||next.ctimeMs!==stat.ctimeMs){
          cache.delete(full);skipped.push(relative);files[relative]={...details,hash:null};return;
        }
        hash=sha(buffer);if(save)await keep(hash,buffer);
        cache.set(full,{size:stat.size,mtime:stat.mtimeMs,ctime:stat.ctimeMs,hash});
      }
      files[relative]={...details,hash};
    }
    async function walk(dir) {
      let entries;
      try{entries=await fs.readdir(dir,{withFileTypes:true});}catch(error){unreadable(dir,error);return;}
      const skip = skipIn(entries);
      for (const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!skip(entry.name)) await walk(full); continue; }
        let stat;
        try{stat=await fs.lstat(full);}catch(error){unreadable(full,error);continue;}
        await record(full,stat);
      }
    }
    if(!scope)await walk(root);
    else for(const relative of scope){
      let full=root,missing=false;
      const parts=relative.split('/');
      for(let i=0;i<parts.length;i++){
        full=path.join(full,parts[i]);
        const stat=await fs.lstat(full).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
        if(!stat){missing=true;break;}
        if(i<parts.length-1&&(!stat.isDirectory()||stat.isSymbolicLink()))throw issue(409,'Assigned path crosses a link or non-folder: '+relative);
      }
      if(missing)continue;
      const stat=await fs.lstat(full);
      if(stat.isDirectory())await walk(full);else await record(full,stat);
    }
    const revision=sha(JSON.stringify(Object.keys(files).sort().map(f=>[f,files[f].hash,files[f].type,files[f].mode,
      files[f].hash?null:[files[f].size,files[f].mtime,files[f].ctime,files[f].link]])));
    return {root, folder:root, files:{...files}, skipped, only:scope, revision};
  }

  const manifestFile = task => path.join(manifests, task + '.json');

  // Before a task: record the project as it is now.
  async function begin(job, folder, projectId, options = {}) {
    // A retry must not replace the original scoped baseline with the task's edited contents.
    const prior=await baseline(job.id);
    if(prior?.only){
      const next=normalizeAssignedPaths(options.only||prior.only).map(p=>p.toLowerCase()).sort();
      if(await fs.realpath(folder)!==prior.root||JSON.stringify(next)!==JSON.stringify(prior.only.map(p=>p.toLowerCase()).sort()))
        throw issue(409,'The project or assigned paths changed after the starting snapshot. Start a new task.');
      // Retry records against the original manifest, but must block Undo and participate in
      // restart recovery until this attempt finishes as well.
      store.beginSnapshot(job.id, job.session, projectId, folder);
      store.saveCoverage?.(job.id, {at: Date.now(), files: Object.keys(prior.files).length, skipped: prior.skipped.length,
        examples: prior.skipped.slice(0, 12), limit: limits.fileSize, only:prior.only});
      return prior;
    }
    store.beginSnapshot(job.id, job.session, projectId, folder);
    const before = await scan(folder, options);
    await fs.mkdir(manifests, {recursive: true});
    const temp=manifestFile(job.id)+'.tmp';
    await fs.writeFile(temp, JSON.stringify(before));
    await fs.rename(temp,manifestFile(job.id));
    // Shown on the task card while it runs: which files this restore point can't put back.
    store.saveCoverage?.(job.id, {at: Date.now(), files: Object.keys(before.files).length, skipped: before.skipped.length,
      examples: before.skipped.slice(0, 12), limit: limits.fileSize, only:before.only});
    return before;
  }

  async function baseline(task){
    try{return JSON.parse(await fs.readFile(manifestFile(task),'utf8'));}
    catch(e){if(e.code==='ENOENT')return null;throw e;}
  }
  async function capture(folder,options={}){return scan(folder,{...options,fresh:true});}
  async function readObject(hash){
    if(hash==null)return null;
    if(!/^[a-f0-9]{64}$/.test(hash))throw issue(400,'Invalid saved content hash.');
    return fs.readFile(objectPath(hash));
  }
  async function changes(task){
    const before=await baseline(task);
    if(!before)throw issue(404,'The starting snapshot is missing.');
    return snapshotChanges(before,await capture(before.folder,{only:before.only}));
  }

  // After a task: compare with the recorded state, keep copies of the new contents, and save the changes.
  async function finish(task) {
    try {
      const saved = JSON.parse(await fs.readFile(manifestFile(task), 'utf8'));
      const after = await scan(saved.folder,{only:saved.only,fresh:!!saved.only});
      const changes=snapshotChanges(saved,after), skipped=new Set([...(saved.skipped||[]),...after.skipped]);
      store.saveSnapshot(task, {state: 'ready', changes:changes.slice(0,2000),
        skipped: [...skipped].filter(f => changes.some(c => c.path === f)).slice(0,200)});
      if(!saved.only)await fs.rm(manifestFile(task), {force: true});
    } catch {
      store.saveSnapshot(task, {state: 'failed', changes: []});
    }
    clean().catch(() => {});
  }

  // Restore points whose task ended while Relay was closed are completed on the next start.
  async function recover() {
    for (const {task} of store.unfinishedSnapshots()) await finish(task).catch(() => {});
  }

  // All attempts of one durable task, combined: each file's state before the first attempt and after the last.
  function combined(task) {
    const chain = store.snapshotChain(task).filter(s => s.state === 'ready');
    const files = new Map();
    for (const snap of chain) for (const c of snap.changes) {
      const prior = files.get(c.path);
      const existed = prior ? prior.existed : c.existed;
      files.set(c.path, prior ? {...c, before: prior.before, beforeMode:prior.beforeMode, existed, restorable: prior.restorable && c.restorable,
        status: !existed ? (c.exists ? 'added' : 'gone') : c.exists ? 'modified' : 'deleted'} : {...c});
    }
    const list = [...files.values()].filter(c => c.status !== 'gone' && (c.before !== c.after ||
      (c.beforeMode!=null&&c.afterMode!=null&&c.beforeMode!==c.afterMode) || !c.restorable)).sort((x, y) => x.path.localeCompare(y.path));
    const taking = store.snapshotChain(task).some(s => s.state === 'taking');
    return {tasks: chain.map(s => s.task), folder: chain.at(-1)?.folder, changes: list, undone: chain.length && chain.every(s => s.undone) ? chain.at(-1).undone : null, taking,
      partial: chain.some(s => s.partial), skipped: chain.flatMap(s => s.skipped || []), coverage: store.snapshotChain(task).map(s => s.coverage).filter(Boolean).at(-1) || null};
  }

  async function currentHash(root, file) {
    const target = path.join(root, file);
    if (!inside(root, target)) return undefined;
    if(!(await safeParents(root,file)))return undefined;
    const stat = await fs.lstat(target).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if (!stat) return null;
    if (!stat.isFile()) return undefined;
    return sha(await fs.readFile(target));
  }
  async function safeParents(root,file){
    let dir=root;
    for(const part of file.split('/').slice(0,-1)){
      dir=path.join(dir,part);
      const stat=await fs.lstat(dir).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
      if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()))return false;
    }
    return true;
  }

  // Where each changed file stands on disk now, worked out from its contents rather than stored flags:
  // "after" (the task's version), "before" (restored), "edited" (changed since, or deleted/created since),
  // "other" (no longer a regular file) or "uncovered" (too large to have a saved copy).
  async function states(info, root) {
    const out = {};
    for (const c of info.changes) {
      if (!c.restorable) { out[c.path] = 'uncovered'; continue; }
      const now = await currentHash(root, c.path);
      const mode=now==null?null:(await fs.lstat(path.join(root,c.path))).mode&0o777;
      const matches=side=>now===c[side]&&(now==null||c[side+'Mode']==null||mode===c[side+'Mode']);
      out[c.path] = now === undefined ? 'other' : matches('after') ? 'after' : matches('before') ? 'before' : 'edited';
    }
    return out;
  }
  async function fileStates(task) {
    const info = combined(task);
    if (!info.changes.length || info.taking) return {};
    const root = await fs.realpath(info.folder).catch(() => null);
    return root ? states(info, root) : {};
  }
  // The task-level flag follows the files: undone when every restorable file is back to "before",
  // partially restored when only some are.
  function settle(info, now) {
    const list = info.changes.filter(c => c.restorable).map(c => now[c.path]);
    const all = list.length && list.every(s => s === 'before'), some = list.some(s => s === 'before');
    store.markUndone(info.tasks, all ? Date.now() : null, !all && some);
    return all ? 'undone' : some ? 'partial' : 'applied';
  }

  // Put files back to their state before the task (undo) or after it (redo); with file, just that one.
  // Files already in the wanted state are left alone. Files edited since are reported as conflicts
  // first; with force they are overwritten too.
  async function restore(task, {redo = false, force = false, file: only = null} = {}) {
    const info = combined(task);
    if (info.taking) throw issue(409, 'This task is still recording its changes. Try again in a moment.');
    if (!info.changes.length) throw issue(409, 'This task didn’t change any project files.');
    const root = await fs.realpath(info.folder);
    const target = c => redo ? c.after : c.before;
    let work = info.changes.filter(c => c.restorable);
    if (only != null) {
      const one = info.changes.find(c => c.path === only);
      if (!one) throw issue(404, 'This task didn’t change that file.');
      if (!one.restorable) throw issue(409, 'Relay has no saved copy of ' + one.path + ' (snapshot limit or unsupported file type), so it can’t be restored.');
      work = [one];
    }
    const before = await states({changes: work}, root);
    const wanted = redo ? 'after' : 'before';
    work = work.filter(c => before[c.path] !== wanted);
    if (!work.length) throw issue(409, only != null ? (redo ? 'That file already has the task’s version.' : 'That file is already back to how it was before the task.') : redo ? 'There is nothing to redo.' : 'These changes were already undone.');
    const conflicts = work.filter(c => ['edited', 'other'].includes(before[c.path]))
      .map(c => ({path: c.path, reason: before[c.path] === 'other' ? 'not a regular file' : c.after == null || c.before == null ? 'created or deleted since' : 'edited since'}));
    for (const c of work) if (target(c) && !(await has(target(c)))) throw issue(409, 'The saved copy of ' + c.path + ' is missing, so these changes can’t be restored.');
    if (conflicts.length && !force) throw issue(409, conflicts.length + ' file' + (conflicts.length > 1 ? 's were' : ' was') + ' changed after this task.', {conflicts});
    const done = [];
    for (const c of work) {
      const file = path.join(root, c.path);
      if (!inside(root, file) || before[c.path] === 'other'||!(await safeParents(root,c.path))) continue;
      // Recheck immediately before writing, so an edit since the initial conflict check is preserved.
      const now=(await states({changes:[c]},root))[c.path];
      if(!force&&now!==(redo?'before':'after')){conflicts.push({path:c.path,reason:'changed during restore'});continue;}
      const want = target(c);
      if (want == null) await fs.rm(file, {force: true});
      else {
        await fs.mkdir(path.dirname(file), {recursive: true});
        // Never write through a link that leads outside the project.
        const parent = await fs.realpath(path.dirname(file));
        if (!inside(root, path.join(parent, path.basename(file)))) continue;
        await fs.copyFile(objectPath(want), file);
        const mode=redo?c.afterMode:c.beforeMode;
        if(mode!=null)await fs.chmod(file,mode);
      }
      cache.delete(file);
      done.push(c.path);
    }
    const result = settle(info, await states(info, root));
    return {restored: done.length, skipped: only != null ? [] : info.changes.filter(c => !c.restorable).map(c => c.path), conflicts, state: result,
      warning: only != null && result === 'partial' ? 'Only this file was restored. Other files from the same task still have the task’s changes, so they may no longer fit together.' : null};
  }

  // Serve one side of a change for the diff view.
  async function content(task, file, side, res) {
    const change = combined(task).changes.find(c => c.path === file);
    const hash = change?.[side === 'before' ? 'before' : 'after'];
    if (!hash || !(await has(hash))) throw issue(404, 'That version isn’t available.');
    const buffer = await fs.readFile(objectPath(hash));
    const types = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp'};
    const type = change.kind === 'image' ? types[path.extname(file).toLowerCase()] || 'application/octet-stream'
      : buffer.subarray(0, 8192).includes(0) ? 'application/octet-stream' : 'text/plain; charset=utf-8';
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'");
    res.writeHead(200, {'Content-Type': type, 'Content-Length': buffer.length,
      'Content-Disposition': type === 'application/octet-stream' ? 'attachment' : 'inline'});
    res.end(buffer);
  }

  // Delete stored copies no restore point uses any more (at most once an hour). Copies of files that are
  // simply unchanged are recreated by the next task's scan when needed.
  let cleaned = 0;
  async function clean() {
    if (Date.now() - cleaned < 3600000) return;
    cleaned = Date.now();
    const used = new Set(store.pruneSnapshots());
    const pending = await fs.readdir(manifests).catch(() => []);
    for (const name of pending) {
      const match=/^(\d+)\.json$/.exec(name);
      if(!match)continue;
      if(!store.snapshotOf(Number(match[1]))){
        await fs.rm(path.join(manifests,name),{force:true});
        continue;
      }
      try { for (const f of Object.values(JSON.parse(await fs.readFile(path.join(manifests, name), 'utf8')).files)) if (f.hash) used.add(f.hash); } catch {}
    }
    // Copies of the current project files are kept so the next task does not have to copy them again.
    for (const entry of cache.values()) used.add(entry.hash);
    const week = Date.now() - 7 * 86400000;
    for (const dir of await fs.readdir(objects).catch(() => [])) {
      for (const name of await fs.readdir(path.join(objects, dir)).catch(() => [])) {
        if (used.has(name)) continue;
        const file = path.join(objects, dir, name);
        const stat = await fs.stat(file).catch(() => null);
        if (stat && stat.mtimeMs < week) await fs.rm(file, {force: true});
      }
    }
  }

  return {scan, capture, baseline, changes, readObject, begin, finish, recover, combined, restore, content, clean, fileStates, has, objectPath};
}
