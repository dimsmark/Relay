import test from 'node:test';
import assert from 'node:assert/strict';
import {makeQuote,addQuote,readQuotes,quoteText,quoteLimits} from '../public/quotes.js';

test('a quote keeps the selected text exactly, including inner line breaks and spacing',()=>{
  const q=makeQuote({text:'\n  - Keep  the staff\n\n  - Review it  \n',message:8,author:'codex',stage:'Plan'});
  assert.equal(q.text,'  - Keep  the staff\n\n  - Review it');
  assert.deepEqual([q.message,q.author,q.stage,q.cut],[8,'codex','Plan',false]);
  assert.equal(makeQuote({text:'   \n '}),null);
  const long=makeQuote({text:'x'.repeat(quoteLimits.text+5),message:1});
  assert.equal(long.text.length,quoteLimits.text);assert.equal(long.cut,true);
});

test('the same passage is not added twice and the list is bounded',()=>{
  let list=[];
  list=addQuote(list,makeQuote({text:'a',message:1}));
  list=addQuote(list,makeQuote({text:'a',message:1}));
  assert.equal(list.length,1);
  list=addQuote(list,makeQuote({text:'a',message:2}));
  assert.equal(list.length,2,'same words from another message are a different quote');
  for(let i=0;i<10;i++)list=addQuote(list,makeQuote({text:'n'+i,message:3}));
  assert.equal(list.length,quoteLimits.count);assert.equal(list.at(-1).text,'n9');
  assert.deepEqual(addQuote(list,null),list);
});

test('stored quotes survive a reload and junk is ignored',()=>{
  const list=[makeQuote({text:'keep',message:4,author:'claude',stage:'Build'})];
  assert.deepEqual(readQuotes(JSON.stringify(list)),list);
  assert.deepEqual(readQuotes('not json'),[]);
  assert.deepEqual(readQuotes('{"a":1}'),[]);
  assert.deepEqual(readQuotes(JSON.stringify([null,{text:''},{text:'ok'}])).map(q=>q.text),['ok']);
});

test('agents receive each quote as a block quote with its source, ahead of the reply',()=>{
  const text=quoteText([makeQuote({text:'line one\n\nline three',message:8,author:'codex',stage:'Plan'})],a=>({codex:'Codex'}[a]))+'Why?';
  assert.equal(text,'> line one\n>\n> line three\n— Codex · Plan · message #8\n\nWhy?');
  assert.equal(quoteText([]),'');
  assert.match(quoteText([{...makeQuote({text:'x',message:1}),cut:true}]),/> x\n> …\n— message #1/);
});
