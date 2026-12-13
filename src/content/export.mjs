// Export a conversation as Markdown, or as a .zip with its attachments.
import {crc32} from 'node:zlib';
import fs from 'node:fs/promises';
import path from 'node:path';
import {inside} from '../projects/project-files.mjs';

const names = {user: 'You', codex: 'Codex', claude: 'Claude Code', qwen: 'Qwen'};
const stamp = ms => ms ? new Date(ms).toLocaleString('en-GB', {dateStyle: 'medium', timeStyle: 'short'}) : '';

export function fileName(title) {
  return (String(title || 'conversation').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'conversation');
}

// rename: attachment path → path inside the export (for the zip); otherwise paths stay project-relative.
export function conversationMarkdown({project, session, messages, rename = p => p}) {
  const out = ['# ' + session.title, '', '- Project: ' + project.name + ' (`' + project.folder + '`)',
    '- Exported: ' + stamp(Date.now()), ''];
  for (const m of messages) {
    if (m.state === 'skipped') continue;
    const tags = [m.stage, m.attempt > 1 ? 'attempt ' + m.attempt : '', m.state !== 'done' ? m.state : ''].filter(Boolean);
    out.push('---', '', '## ' + (names[m.author] || m.author) + (tags.length ? ' · ' + tags.join(' · ') : '') + '  ', '*' + stamp(m.created) + '*', '');
    if (m.text) out.push(m.text.trim(), '');
    if (m.attachments?.length) {
      out.push('**Attached:**', '');
      for (const a of m.attachments) out.push((a.kind === 'image' ? '![' + a.name + '](<' + rename(a.path) + '>)' : '- [' + a.name + '](<' + rename(a.path) + '>)'), '');
    }
    if (m.detail && ['error', 'stopped', 'interrupted'].includes(m.state)) out.push('> ' + String(m.detail).split('\n').join('\n> '), '');
    if (m.files?.length) out.push('<details><summary>' + m.files.length + ' file(s) changed</summary>', '', ...m.files.map(f => '- `' + f + '`'), '', '</details>', '');
  }
  return out.join('\n');
}

// A plain (stored, uncompressed) zip archive.
export function zip(entries) {
  const files = [], central = [];
  let offset = 0;
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const {name, data} of entries) {
    const nameBuf = Buffer.from(name, 'utf8'), crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(0x0800, 8); head.writeUInt16LE(0, 10);
    head.writeUInt16LE(time, 12); head.writeUInt16LE(date, 14); head.writeUInt32LE(crc, 16); head.writeUInt32LE(data.length, 20); head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(nameBuf.length, 28); head.writeUInt32LE(offset, 42);
    files.push(local, nameBuf, data);
    central.push(head, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...central, end]);
}

// The conversation plus the files attached to it, up to 200 MB in total.
export async function conversationZip({project, session, messages}) {
  const root = await fs.realpath(project.folder);
  const entries = [], renamed = new Map();
  let total = 0;
  for (const a of messages.flatMap(m => m.attachments || [])) {
    if (renamed.has(a.path)) continue;
    const file = path.join(root, a.path);
    if (!inside(root, file)) continue;
    const data = await fs.readFile(file).catch(() => null);
    if (!data || total + data.length > 200 * 1024 * 1024) continue;
    total += data.length;
    let name = 'attachments/' + path.basename(a.path);
    while (entries.some(e => e.name === name)) name = name.replace(/(\.[^.]*)?$/, '-1$1');
    renamed.set(a.path, name);
    entries.push({name, data});
  }
  const text = conversationMarkdown({project, session, messages, rename: p => renamed.get(p) || p});
  return zip([{name: 'conversation.md', data: Buffer.from(text, 'utf8')}, ...entries]);
}
