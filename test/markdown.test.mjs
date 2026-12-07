import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markdown, parseOptions, summary } from '../public/markdown.js';

test('reply images resolve within the selected project and leave code examples literal',()=>{
  const result=markdown('![Room](<art/Room & desk (1).png>) ![Web](https://example.com/view.webp) '+
    '![Unsafe](javascript:alert(1)) '+String.fromCharCode(96)+'![Example](sample.jpg)'+String.fromCharCode(96),'abc');
  assert.match(result,/src="\/api\/file\?project=abc&amp;path=art%2FRoom\+%26\+desk\+%281%29.png"/);
  // Remote images wait for a click (no request to another site until the user asks).
  assert.match(result,/<button type="button" class="remote-image" data-remote="https:\/\/example.com\/view.webp"/);
  assert.ok(!result.includes('src="https://example.com'));
  assert.equal((result.match(/<img /g)||[]).length,1);
  assert.match(result,/<code>!\[Example\]\(sample.jpg\)<\/code>/);
});

test('agent Markdown cannot inject markup or script URLs',()=>{
  const html=markdown('<img src=x onerror=alert(1)> <script>alert(1)</script>\n[click](javascript:alert(1)) [ok](https://a.example/x_y_z) "quote"\n```\n</code></pre><script>x</script>\n```');
  assert.ok(!/<script|<img/i.test(html));
  assert.ok(!html.includes('href="javascript'));
  assert.match(html,/href="https:\/\/a\.example\/x_y_z"/);
  assert.ok(!/href="[^"]*<em>/.test(html));
  const tags=[...html.matchAll(/<\/?([a-z0-9]+)/g)].map(m=>m[1]);
  for(const tag of tags)assert.ok(['p','br','a','pre','code','div','button','strong','em'].includes(tag),tag);
});

test('Markdown renders lists, tables, headings, inline code and bare links',()=>{
  const html=markdown('## Plan\n1. First `step`\n2. **Second**\n\n- a\n  continued\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nSee https://example.com/page.');
  assert.match(html,/<h4>Plan<\/h4>/);
  assert.match(html,/<ol><li>First <code>step<\/code><\/li><li><strong>Second<\/strong><\/li><\/ol>/);
  assert.match(html,/<ul><li>a<br>continued<\/li><\/ul>/);
  assert.match(html,/<th>A<\/th>/);
  assert.match(html,/<a href="https:\/\/example.com\/page"[^>]*>https:\/\/example.com\/page<\/a>\./);
});

test('explore options and summaries are parsed from agent output',()=>{
  assert.deepEqual(parseOptions('Intro\n### Option A: Compact strip\ntext\n### **Option B — Split view**\n## Option c. Tabs'),[
    {key:'A',title:'Compact strip'},{key:'B',title:'Split view'},{key:'C',title:'Tabs'}]);
  assert.equal(summary('## Goal\n\n**Ship it** now'),'Ship it now');
  assert.equal(summary('## Only a heading'),'Only a heading');
  assert.equal(summary('x'.repeat(200),20).length,20);
});
