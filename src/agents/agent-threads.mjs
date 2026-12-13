// Codex thread resume (Settings → codexThreadResume, off by default). A session's Codex turns continue one
// saved Codex thread instead of starting fresh, so earlier turns are not re-sent at the full input rate.
// See docs/AGENT-THREADS.md. This module holds the parts that do not touch the database or the CLI:
// the configuration key, the file fingerprint and its comparison, the briefing text, and thread size.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

// Why a turn started a new thread instead of continuing one.
export const freshReasons = {
  config: 'the project folder, access level, model or sandbox changed',
  size: 'its earlier session had grown too large',
  reset: 'you reset its context',
  'resume-failed': 'its earlier session could not be resumed',
  compacted: 'its earlier session was compacted, which summarises earlier detail in a form Relay cannot inspect',
};
// A thread is retired before its context reaches this many tokens, or this share of the model's window.
export const contextLimit = 150000;
export const windowShare = 0.6;
// Used only when Relay cannot read the thread's size: retire it after this many turns.
export const turnLimit = 20;

// What a thread depends on. Any change starts a fresh thread: a resumed thread remembers the access it had.
export function configKey({folder, access, model, sandbox}) {
  const where = path.resolve(String(folder || ''));
  return JSON.stringify([process.platform === 'win32' ? where.toLowerCase() : where, access, model || '', sandbox || '']);
}

// The cursor saved after a successful turn: the agent's own message (everything before it that was done went
// into the prompt) plus earlier messages that were still running then, which have not been seen yet.
export function unseen(messages, cursor, open = []) {
  const waiting = new Set(open);
  return messages.filter(m => m.id > cursor || waiting.has(m.id));
}

/* ---------- File fingerprint ---------- */
const run = (file, args, cwd) => new Promise(resolve => execFile(file, args, {cwd, windowsHide: true, timeout: 20000, maxBuffer: 64 << 20, encoding: 'utf8'},
  (error, stdout) => resolve(error ? null : stdout)));
async function gitFiles(folder) {
  const out = await run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], folder);
  return out == null ? null : [...new Set(out.split('\0').filter(Boolean))].sort();
}
const skipDirs = new Set(['node_modules', '__pycache__']);
async function walkFiles(folder, max) {
  const found = [];
  const visit = async rel => {
    if (found.length > max) return;
    let entries;
    try { entries = await readdir(path.join(folder, rel), {withFileTypes: true}); } catch { return; }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const e of entries) {
      if (found.length > max) return;
      if (e.name.startsWith('.')) continue;
      const child = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (!skipDirs.has(e.name)) await visit(child); }
      else if (e.isFile()) found.push(child);
    }
  };
  await visit('');
  return found;
}
// Size, modification time and (for files up to hashLimit, within hashBudget in total) a content hash of each
// project file. Git projects list tracked and untracked-but-not-ignored files; others are walked, skipping
// dot folders and node_modules. Above maxFiles the fingerprint is marked incomplete.
export async function fileFingerprint(folder, {maxFiles = 5000, hashLimit = 1 << 20, hashBudget = 64 << 20} = {}) {
  let list = await gitFiles(folder);
  if (!list) list = await walkFiles(folder, maxFiles);
  let complete = true;
  if (list.length > maxFiles) { complete = false; list = list.slice(0, maxFiles); }
  const files = {};
  let hashed = 0;
  for (const rel of list) {
    const file = path.join(folder, rel);
    try {
      const info = await stat(file);
      if (!info.isFile()) continue;
      let hash = null;
      if (info.size <= hashLimit && hashed + info.size <= hashBudget) {
        hash = createHash('sha1').update(await readFile(file)).digest('base64').slice(0, 16);
        hashed += info.size;
      }
      files[rel.replace(/\\/g, '/')] = [info.size, Math.round(info.mtimeMs), hash];
    } catch {}
  }
  return {files, complete, taken: Date.now()};
}
// Files added, changed or deleted between two fingerprints. Content hashes decide when both sides have one;
// otherwise size and modification time do.
export function fileChanges(before, after) {
  if (!before?.files || !after?.files) return null;
  const added = [], changed = [], deleted = [];
  for (const [file, [size, mtime, hash]] of Object.entries(after.files)) {
    const old = before.files[file];
    if (!old) added.push(file);
    else if (old[0] !== size || (old[2] && hash ? old[2] !== hash : old[1] !== mtime)) changed.push(file);
  }
  for (const file of Object.keys(before.files)) if (!after.files[file]) deleted.push(file);
  return {added, changed, deleted, complete: !!before.complete && !!after.complete};
}
// The briefing lines for a resumed turn. The list guides re-reading; it does not guarantee the agent's
// memory of a file is current.
export function changeBriefing(changes, limit = 60) {
  if (!changes) return ['Relay has no record of the project files from the end of your last turn, so it cannot list what changed since. Re-read any file before relying on what you remember about it.'];
  const all = [...changes.added.map(f => '- added: ' + f), ...changes.changed.map(f => '- changed: ' + f), ...changes.deleted.map(f => '- deleted: ' + f)];
  const partial = changes.complete ? [] : ['This list may be incomplete: the project has more files than Relay compares. Re-read whatever you rely on.'];
  if (!all.length) return [(changes.complete ? 'No project files changed on disk since your last turn ended.' : 'Relay found no changed files since your last turn ended among those it compares.') + ' Your memory of the files still describes the state at the end of your last turn; re-read before editing.', ...partial];
  return ['Project files that changed on disk since your last turn ended (by your partner, the user or commands). Re-read these before relying on what you remember about them:',
    ...all.slice(0, limit), ...(all.length > limit ? ['- and ' + (all.length - limit) + ' more'] : []), ...partial];
}

/* ---------- Usage ---------- */
// After a resume, Codex reports running totals for the whole thread (checked against its saved usage records
// in docs/cache-benchmark). A turn's own usage is the difference from the totals when the turn started.
export function usageDelta(total, base) {
  // Totals below the starting point mean the CLI reported this run's own usage instead: use it as it is.
  if (base && ['input', 'read', 'write', 'output'].some(key => (total?.[key] ?? 0) < (base[key] ?? 0))) return total;
  const minus = key => Math.max(0, (total?.[key] ?? 0) - (base?.[key] ?? 0));
  return {...total, input: minus('input'), read: minus('read'), write: minus('write'), output: minus('output')};
}

/* ---------- Thread size ---------- */
export const codexHome = () => process.env.CODEX_HOME?.trim() || path.join(process.env.USERPROFILE || process.env.HOME || '', '.codex');
const rollouts = new Map();
async function findRollout(home, thread) {
  const known = rollouts.get(thread);
  if (known) return known;
  const root = path.join(home, 'sessions');
  const names = async dir => { try { return (await readdir(dir)).sort().reverse(); } catch { return []; } };
  for (const y of await names(root)) for (const m of await names(path.join(root, y))) for (const d of await names(path.join(root, y, m))) {
    const hit = (await names(path.join(root, y, m, d))).find(f => f.endsWith('-' + thread + '.jsonl'));
    if (hit) { const file = path.join(root, y, m, d, hit); rollouts.set(thread, file); return file; }
  }
  return null;
}
// The context size of the thread's last model call, from Codex's saved session file (its last token_count
// record: last_token_usage.input_tokens and model_context_window). Null when it cannot be read; the format
// is Codex's own and may change.
export async function threadContext(thread, home = codexHome()) {
  if (!/^[0-9a-f-]{8,64}$/i.test(String(thread || ''))) return null;
  try {
    const file = await findRollout(home, thread);
    if (!file) return null;
    const handle = await open(file, 'r');
    try {
      const {size} = await handle.stat();
      const length = Math.min(size, 1 << 20);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').split('\n').filter(l => l.includes('"token_count"')).reverse();
      for (const line of lines) {
        try {
          const record = JSON.parse(line), info = record?.payload?.info ?? record?.info;
          const tokens = info?.last_token_usage?.input_tokens;
          if (Number.isFinite(tokens)) return {tokens, window: Number.isFinite(info.model_context_window) ? info.model_context_window : null};
        } catch {}
      }
      return null;
    } finally { await handle.close(); }
  } catch { return null; }
}
// Codex compacts a session near its context limit: it keeps the user's messages verbatim and replaces the rest
// (its replies, tool output, files read) with opaque encrypted state Relay cannot check. Its session file then
// holds a top-level "compacted" record or a response item of type "compaction". As a precaution, a thread that
// compacted is retired and the next turn starts fresh from Relay's saved conversation (within its prompt budget).
// The session file's current size: a turn checks only what was written after this point.
export async function threadLogSize(thread, home = codexHome()) {
  if (!/^[0-9a-f-]{8,64}$/i.test(String(thread || ''))) return null;
  try { const file = await findRollout(home, thread); return file ? (await stat(file)).size : 0; } catch { return null; }
}
const compactionRecord = line => {
  if (!line.includes('compact')) return false;
  try { const r = JSON.parse(line); return r?.type === 'compacted' || r?.payload?.type === 'compaction' || r?.payload?.type === 'context_compacted'; } catch { return false; }
};
// Whether the thread's session file gained a compaction record after byte offset `from`. Read in chunks, so a
// long turn's file is never loaded whole; a record that straddles two chunks is kept until its line ends.
export async function compactedSince(thread, from = 0, home = codexHome()) {
  if (!/^[0-9a-f-]{8,64}$/i.test(String(thread || ''))) return false;
  let handle;
  try {
    const file = await findRollout(home, thread);
    if (!file) return false;
    handle = await open(file, 'r');
    const {size} = await handle.stat();
    let at = Math.max(0, Math.min(Number(from) || 0, size)), rest = '';
    const buffer = Buffer.alloc(1 << 20);
    while (at < size) {
      const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, size - at), at);
      if (!bytesRead) break;
      at += bytesRead;
      const lines = (rest + buffer.toString('utf8', 0, bytesRead)).split('\n');
      rest = lines.pop();
      if (lines.some(compactionRecord)) return true;
    }
    return compactionRecord(rest);
  } catch { return false; } finally { await handle?.close().catch(() => {}); }
}
// Whether a thread should be retired before its next turn.
export function tooLarge(row) {
  if (!row) return false;
  if (Number.isFinite(row.context_tokens)) {
    const limit = Number.isFinite(row.context_window) ? Math.min(contextLimit, row.context_window * windowShare) : contextLimit;
    return row.context_tokens >= limit;
  }
  return row.turns >= turnLimit;
}
