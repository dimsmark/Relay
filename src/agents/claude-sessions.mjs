import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const issue = (status, message) => Object.assign(new Error(message), {status});
export const claudeProjects = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

// Read bounded head/tail windows, never a screenshot-heavy transcript into memory.
async function metadata(file, stat) {
  const handle = await fs.open(file, 'r');
  const rows = [];
  try {
    for (const offset of [...new Set([0, Math.max(0, stat.size - 65536)])]) {
      const buffer = Buffer.alloc(Math.min(65536, stat.size - offset));
      const {bytesRead} = await handle.read(buffer, 0, buffer.length, offset);
      const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
      if (offset) lines.shift();
      for (const line of lines) { try { rows.push(JSON.parse(line)); } catch {} }
    }
  } finally { await handle.close(); }
  const first = rows.find(r => r.type === 'user' && !r.isMeta && !r.isCompactSummary);
  const content = first?.message?.content;
  const text = typeof content === 'string' ? content : (content || []).filter(p => p.type === 'text').map(p => p.text).join(' ');
  return {folder: rows.find(r => typeof r.cwd === 'string')?.cwd || '',
    title: (rows.findLast(r => r.customTitle)?.customTitle || text || 'Saved Claude session').replace(/\s+/g, ' ').slice(0, 160)};
}

export async function listClaudeSessions({root = claudeProjects(), query = ''} = {}) {
  const directories = await fs.readdir(root, {withFileTypes: true}).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
  const files = [];
  // Only top-level transcripts; subagent logs and symlinks are not selectable.
  for (const directory of directories) {
    if (!directory.isDirectory() || directory.isSymbolicLink()) continue;
    for (const entry of await fs.readdir(path.join(root, directory.name), {withFileTypes: true})) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl') || !uuid.test(entry.name.slice(0, -6))) continue;
      const id = entry.name.slice(0, -6), key = directory.name + '/' + entry.name;
      if (query && !key.toLowerCase().includes(query.toLowerCase())) continue;
      const stat = await fs.stat(path.join(root, key));
      files.push({key, id, location: directory.name, size: stat.size, modified: stat.mtimeMs});
    }
  }
  files.sort((a, b) => b.modified - a.modified);
  const result = [];
  for (const file of files.slice(0, 100)) {
    const meta = await metadata(path.join(root, file.key), {size: file.size}).catch(() => ({folder:'', title:'Saved Claude session'}));
    result.push({...file, ...meta});
  }
  return {sessions:result, total:files.length};
}

export async function copyClaudeSession({key, directory, root = claudeProjects()}) {
  if (typeof key !== 'string' || !/^[^/\\]+\/[0-9a-f-]+\.jsonl$/i.test(key) || key.startsWith('..') || !uuid.test(path.basename(key, '.jsonl')))
    throw issue(400, 'Choose a saved Claude session from the list.');
  const source = path.join(root, key), parent = await fs.lstat(path.dirname(source));
  const stat = await fs.lstat(source);
  if (parent.isSymbolicLink() || stat.isSymbolicLink() || !stat.isFile()) throw issue(400, 'Choose a regular saved session file.');
  const meta = await metadata(source, stat);
  await fs.mkdir(directory, {recursive:true});
  const archive = path.join(directory, randomUUID() + '.jsonl');
  try {
    await fs.copyFile(source, archive, fs.constants.COPYFILE_EXCL);
    const after = await fs.stat(source), copied = await fs.stat(archive);
    if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || copied.size !== stat.size)
      throw issue(409, 'The source session changed while copying. Stop that session and try again.');
    return {sourceId:path.basename(key, '.jsonl'), sourceFolder:meta.folder || path.dirname(key), title:meta.title,
      size:stat.size, modified:stat.mtimeMs, archive};
  } catch (error) { await fs.unlink(archive).catch(() => {}); throw error; }
}
