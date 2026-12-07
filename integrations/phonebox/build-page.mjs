// Builds relay-studio-page.json (PhoneBox: Settings › Pages › Import) from relay-studio.html, so the two never drift.
// Run after editing the HTML:  node integrations/phonebox/build-page.mjs
// test/phonebox-widget.test.mjs fails when the saved file is out of date.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {PUSH_KEY} from './feed.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const pageFile = path.join(here, 'relay-studio-page.json');

export function buildPage() {
  const template = fs.readFileSync(path.join(here, 'relay-studio.html'), 'utf8').replace(/\r\n/g, '\n');
  // This module has no imports or browser side effects. Embed the exact shared renderer
  // as ordinary script so PhoneBox's opaque-origin sandbox needs no module requests.
  const sprites = fs.readFileSync(path.join(here, '../../public/studio-sprites.js'), 'utf8').replace(/\r\n/g, '\n')
    .replace(/^export /gm, '');
  const marker = '/* STUDIO_SPRITES */';
  if (template.split(marker).length !== 2) throw new Error('Expected one Studio sprite insertion marker');
  const html = template.replace(marker, () => sprites);
  // PhoneBox's page file format (version 1), as in its own docs/copilot-cli-page.json. A page is a 12 × 6 grid.
  return {phonebox: 'pages', version: 1, pages: [{title: 'Relay', icon: '🛠️', widgets: [
    {type: 'html', x: 0, y: 0, w: 8, h: 6, options: {html}},
    {type: 'push', x: 8, y: 0, w: 4, h: 6, options: {key: PUSH_KEY, title: 'Relay', style: 'list'}},
  ]}]};
}

export const pageText = () => JSON.stringify(buildPage(), null, 2) + '\n';

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(pageFile, pageText());
  console.log('Wrote ' + path.relative(process.cwd(), pageFile));
}
