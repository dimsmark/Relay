import test from 'node:test';
import assert from 'node:assert/strict';
import {parseReviewFindings} from '../public/review-findings.js';
import {markdown,summary} from '../public/markdown.js';

const value={findings:[{kind:'unmet-requirement',issue:'Missing save control',evidence:'The user requested a save control in message 3',impact:'The user cannot save their work',fix:'Add the save control',check:'Save and reopen a document'}]};
const block='```relay-review\n'+JSON.stringify(value)+'\n```';
test('review parser accepts fenced findings but ignores quoted and nested examples',()=>{
  assert.deepEqual(parseReviewFindings(block).findings,value.findings);
  assert(parseReviewFindings(block.replaceAll('```','~~~~')).findings);
  for(const text of [block.split('\n').map(l=>'> '+l).join('\n'),'````markdown\n'+block+'\n````',block.split('\n').map(l=>'    '+l).join('\n')])assert(parseReviewFindings(text).missing);
  for(const text of [block+'\n'+block,block.slice(0,-3),'```relay-review\n{"findings":null}\n```','```relay-review\nno json\n```'])assert(parseReviewFindings(text).error);
});
test('review findings render as readable escaped evidence, not protocol JSON',()=>{
  const html=markdown(block);
  assert.match(html,/Blocking finding: Missing save control/);assert.match(html,/Verification:/);assert.doesNotMatch(html,/"findings"|Copy code/);
  const hostile=markdown(block.replace('Missing save control','<script>alert(1)</script>'));
  assert.doesNotMatch(hostile,/<script>/);assert.match(hostile,/&lt;script&gt;/);
  assert.match(markdown('```relay-review\nmalformed\n```'),/malformed/);
  assert.equal(summary(block),'Missing save control');
  assert.equal(summary(block,10).length,10);
});
