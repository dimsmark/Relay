import {open, realpath, mkdir, writeFile, rm, stat as statFile} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {randomBytes} from 'node:crypto';

// Read-only access to files inside a project folder, and saving user attachments into it.
// Every path is resolved inside the project's real location: no escaping the folder, no links
// leading outside it, and only regular files.

export const attachmentFolder = 'relay-attachments';
export const attachmentLimit = 25 * 1024 * 1024;
export const maxAttachments = 10;
const textPreviewLimit = 2 * 1024 * 1024;

const imageTypes = {
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp',
  '.avif':'image/avif', '.bmp':'image/bmp', '.ico':'image/x-icon', '.svg':'image/svg+xml',
};
const mediaTypes = {
  '.mp4':'video/mp4', '.webm':'video/webm', '.mov':'video/quicktime', '.ogv':'video/ogg',
  '.mp3':'audio/mpeg', '.wav':'audio/wav', '.ogg':'audio/ogg', '.m4a':'audio/mp4', '.flac':'audio/flac',
};
const textExtensions = new Set(('txt md markdown json jsonl csv tsv log ini cfg conf toml yaml yml xml html htm css scss less js mjs cjs jsx ts tsx ' +
  'py rb go rs java kt c h cpp hpp cs php sh bash ps1 bat cmd sql lua gd gdshader shader glsl hlsl vue svelte env gitignore ' +
  'editorconfig lock tscn tres godot cfg properties gradle swift dart r m tex srt vtt').split(' ').map(e => '.' + e));
// Files Windows runs on double-click are not accepted as attachments.
const blockedUploads = new Set('exe dll bat cmd com msi msix msp scr pif lnk hta vbs vbe jse wsf wsh reg cpl jar appx'.split(' ').map(e => '.' + e));

const notFound = () => Object.assign(new Error('That file is not available in this project.'), {status:404});
const bad = message => Object.assign(new Error(message), {status:400});

export function inside(root, file) {
  const relative = path.relative(root, file);
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

// Agents write paths like "src/app.js:42", "src/app.js#L42" or "file:///D:/x/y.png".
export function cleanPath(source) {
  let value = String(source ?? '').trim().replace(/^<|>$/g, '');
  if (/^file:\/\/\/?/i.test(value)) { try { value = decodeURIComponent(value.replace(/^file:\/\/\/?/i, '')); } catch {} }
  return value.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/(\.[a-z0-9]{1,10}):\d+(?::\d+)?(?:-\d+)?$/i, '$1');
}

function unsafe(source) {
  return !source || source.length > 4096 || /^[\\/]{2}/.test(source) || /[\x00-\x1f]/.test(source) ||
    /:/.test(source.replace(/^[a-z]:[\\/]/i, ''));
}

export function kindOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (imageTypes[ext]) return 'image';
  if (mediaTypes[ext]) return mediaTypes[ext].startsWith('video') ? 'video' : 'audio';
  if (textExtensions.has(ext) || /^(readme|license|makefile|dockerfile|\.[\w-]+rc)$/i.test(path.basename(file))) return 'text';
  return 'other';
}

// Resolve a path the agent or user gave to an open regular file inside the project.
async function resolve(folder, source) {
  const cleaned = cleanPath(source);
  if (unsafe(cleaned)) throw notFound();
  const candidate = path.resolve(folder, cleaned);
  let file;
  try {
    // Compare real locations, so links cannot lead outside and short or differently cased names still match.
    const [root, target] = await Promise.all([realpath(folder), realpath(candidate)]);
    if (!inside(root, target)) throw notFound();
    file = await open(target, 'r');
    const stat = await file.stat();
    if (!stat.isFile()) throw notFound();
    return {file, stat, target, relative: path.relative(root, target).split(path.sep).join('/')};
  } catch {
    await file?.close();
    throw notFound();
  }
}

// Text files are recognised by extension, or by having no NUL bytes in their first 8 KB.
async function sniffKind(file, target, size) {
  const kind = kindOf(target);
  if (kind !== 'other' || size === 0) return kind === 'other' && size === 0 ? 'text' : kind;
  const header = Buffer.alloc(Math.min(8192, size));
  const {bytesRead} = await file.read(header, 0, header.length, 0);
  const sample = header.subarray(0, bytesRead);
  if (sample.includes(0)) return 'other';
  try { new TextDecoder('utf-8', {fatal:true}).decode(sample.subarray(0, Math.max(0, bytesRead - 4))); return 'text'; } catch { return 'other'; }
}

export async function fileInfo(folder, source) {
  const {file, stat, target, relative} = await resolve(folder, source);
  try {
    return {path: relative, name: path.basename(target), size: stat.size, modified: stat.mtimeMs,
      kind: await sniffKind(file, target, stat.size), previewLimit: textPreviewLimit};
  } finally { await file.close(); }
}

// Batch existence check for paths shown in replies; answers with the paths that are real project files.
export async function existing(folder, sources) {
  const found = [];
  await Promise.all(sources.slice(0, 200).map(async source => {
    try { const {file} = await resolve(folder, source); await file.close(); found.push(source); } catch {}
  }));
  return found;
}

const contentDisposition = (kind, name) =>
  kind + "; filename=\"" + name.replace(/[^\x20-\x7e]|["\\]/g, '_') + "\"; filename*=UTF-8''" + encodeURIComponent(name);

// Serve one project file. Images, PDFs and media display inline; text is always plain text;
// anything else downloads. SVG and text responses are sandboxed so nothing in them can run.
export async function serveProjectFile(folder, source, res, {download = false} = {}) {
  const {file, stat, target} = await resolve(folder, source);
  try {
    const ext = path.extname(target).toLowerCase();
    const kind = await sniffKind(file, target, stat.size);
    let type = 'application/octet-stream';
    if (kind === 'image') type = imageTypes[ext];
    else if (kind === 'pdf') type = 'application/pdf';
    else if (kind === 'audio' || kind === 'video') type = mediaTypes[ext];
    else if (kind === 'text') type = 'text/plain; charset=utf-8';
    const name = path.basename(target);
    const headers = {'Content-Type': type, 'Content-Length': stat.size};
    if (download || kind === 'other') headers['Content-Disposition'] = contentDisposition('attachment', name);
    else headers['Content-Disposition'] = contentDisposition('inline', name);
    // PDFs open in the viewer's frame; Chrome's PDF viewer does not run inside a sandbox.
    res.setHeader('Content-Security-Policy', kind === 'pdf' ? "frame-ancestors 'self'" : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'self'");
    res.writeHead(200, headers);
    await pipeline(file.createReadStream({start: 0, autoClose: false}), res);
  } catch (error) {
    if (!res.headersSent) throw error.status ? error : notFound();
    res.destroy();
  } finally {
    await file.close();
  }
}

// The original image route: raster images only, checked against their file signature.
const signatures = {
  'image/png': h => h.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/jpeg': h => h[0] === 255 && h[1] === 216 && h[2] === 255,
  'image/gif': h => ['GIF87a', 'GIF89a'].includes(h.toString('ascii', 0, 6)),
  'image/webp': h => h.toString('ascii', 0, 4) === 'RIFF' && h.toString('ascii', 8, 12) === 'WEBP',
  'image/avif': h => h.toString('ascii', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(h.toString('ascii', 8, 12)),
  'image/bmp': h => h.toString('ascii', 0, 2) === 'BM',
  'image/x-icon': h => h.readUInt32BE(0) === 0x00000100,
};
export function signatureMatches(file, header) {
  const type = imageTypes[path.extname(file).toLowerCase()];
  const check = signatures[type];
  return !check || (header.length >= 12 && check(header));
}

/* ---------- Attachments ---------- */

export function safeName(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/')).normalize('NFC');
  const ext = path.extname(base).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
  const stem = base.slice(0, base.length - path.extname(base).length)
    .replace(/[^\p{L}\p{N} ._()-]+/gu, '_').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 80);
  return (stem || 'file') + ext;
}

// Stream an upload into <project>/relay-attachments/<date>/<id>-<name>, enforcing the size limit.
export async function saveAttachment(folder, name, stream, declaredSize) {
  const clean = safeName(name);
  const ext = path.extname(clean);
  if (blockedUploads.has(ext)) throw bad('Relay does not accept ' + ext + ' files as attachments. Zip it or rename it if an agent needs it.');
  if (Number(declaredSize) > attachmentLimit) throw Object.assign(new Error('Attachments can be up to 25 MB each.'), {status:413});
  const root = await realpath(folder);
  const day = new Date().toISOString().slice(0, 10);
  const directory = path.join(root, attachmentFolder, day);
  await mkdir(directory, {recursive: true});
  // Keep attachments out of git without touching the project's own .gitignore.
  await writeFile(path.join(root, attachmentFolder, '.gitignore'), '*\n', {flag: 'wx'}).catch(() => {});
  const realDirectory = await realpath(directory);
  if (!inside(root, realDirectory)) throw bad('The attachments folder points outside the project.');
  const target = path.join(realDirectory, randomBytes(4).toString('hex') + '-' + clean);
  let size = 0;
  const out = createWriteStream(target, {flags: 'wx'});
  try {
    await pipeline(stream, async function* (source) {
      for await (const chunk of source) {
        size += chunk.length;
        if (size > attachmentLimit) throw Object.assign(new Error('Attachments can be up to 25 MB each.'), {status:413});
        yield chunk;
      }
    }, out);
    if (!size) throw bad('That file is empty.');
    const header = Buffer.alloc(32);
    const handle = await open(target, 'r');
    try { await handle.read(header, 0, 32, 0); } finally { await handle.close(); }
    if (!signatureMatches(target, header)) throw bad('That file’s contents don’t match its ' + ext + ' extension.');
  } catch (error) {
    out.destroy();
    await rm(target, {force: true});
    throw error.status ? error : bad('The upload did not complete.');
  }
  return {path: path.relative(root, target).split(path.sep).join('/'), name: clean, size, kind: kindOf(target)};
}

// Attachment paths sent with a message must be existing files Relay saved in this project.
export async function checkAttachments(folder, list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > maxAttachments) throw bad('Attach up to ' + maxAttachments + ' files per message.');
  const out = [];
  for (const entry of list) {
    const value = typeof entry === 'string' ? entry : '';
    if (!value.startsWith(attachmentFolder + '/') || value.length > 400) throw bad('An attachment is no longer available. Remove it and attach it again.');
    try {
      const info = await fileInfo(folder, value);
      if (info.path !== value) throw Error();
      if (!out.some(a => a.path === info.path)) out.push({path: info.path, name: info.name.replace(/^[0-9a-f]{8}-/, ''), size: info.size, kind: info.kind});
    } catch { throw bad('An attachment is no longer available. Remove it and attach it again.'); }
  }
  return out;
}

export async function removeAttachment(folder, value) {
  if (typeof value !== 'string' || !value.startsWith(attachmentFolder + '/')) throw bad('Choose an attachment.');
  const {file, target} = await resolve(folder, value);
  await file.close();
  await rm(target, {force: true});
}

export async function absoluteAttachment(folder, relative) {
  const root = await realpath(folder);
  const target = path.join(root, relative);
  return inside(root, target) && (await statFile(target).catch(() => null))?.isFile() ? target : null;
}
