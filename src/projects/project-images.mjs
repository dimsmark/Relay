import {open, realpath} from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';

const imageTypes = new Map(Object.entries({
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.gif':'image/gif', '.webp':'image/webp', '.avif':'image/avif',
}));
const missing = () => Object.assign(new Error('Project image unavailable.'), {status:404});
function inside(root, file) {
  const relative = path.relative(root, file);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
function matches(type, header) {
  if (type === 'image/png') return header.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
  if (type === 'image/jpeg') return header[0] === 255 && header[1] === 216 && header[2] === 255;
  if (type === 'image/gif') return ['GIF87a','GIF89a'].includes(header.toString('ascii',0,6));
  if (type === 'image/webp') return header.toString('ascii',0,4) === 'RIFF' && header.toString('ascii',8,12) === 'WEBP';
  return header.toString('ascii',4,8) === 'ftyp' && ['avif','avis'].includes(header.toString('ascii',8,12));
}

export async function serveProjectImage(folder, source, res) {
  if (!source || source.length > 4096 || /^[\\/]{2}/.test(source) ||
      /[:\x00-\x1f]/.test(source.replace(/^[a-z]:[\\/]/i,''))) throw missing();
  const type = imageTypes.get(path.extname(source).toLowerCase());
  const candidate = path.resolve(folder, source);
  if (!type || !inside(folder,candidate)) throw missing();
  let file;
  try {
    const [root, target] = await Promise.all([realpath(folder), realpath(candidate)]);
    if (!inside(root,target)) throw missing();
    file = await open(target,'r');
    const stat = await file.stat();
    if (!stat.isFile()) throw missing();
    const header = Buffer.alloc(32);
    const {bytesRead} = await file.read(header,0,header.length,0);
    if (!matches(type,header.subarray(0,bytesRead))) throw missing();
    res.writeHead(200, {'Content-Type':type, 'Content-Length':stat.size});
    await pipeline(file.createReadStream({start:0,autoClose:false}),res);
  } catch {
    if (!res.headersSent) throw missing();
    res.destroy();
  } finally {
    await file?.close();
  }
}
