import fs from 'node:fs';
import path from 'node:path';

const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
]);

// Keep the browser on the same release as its worker while agents edit this project.
export function loadAssets(directory) {
  const assets = new Map();
  for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
    const type = types.get(path.extname(entry.name));
    if (!entry.isFile() || !type) continue;
    const url = entry.name === 'index.html' ? '/' : '/' + entry.name;
    assets.set(url, {type, data: fs.readFileSync(path.join(directory, entry.name))});
  }
  return assets;
}
