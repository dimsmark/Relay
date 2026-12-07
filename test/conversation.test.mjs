import test from 'node:test';
import assert from 'node:assert/strict';
import {messageAgents,handoffs,chooseLayout,placement,bubbleSide} from '../public/conversation.js';

test('split conversation places direct, shared, and delivered messages with their recipients',()=>{
  const byId=new Map([[7,{author:'claude'}]]);
  assert.deepEqual(messageAgents({author:'codex',mode:'team'},byId),['codex']);
  assert.deepEqual(messageAgents({author:'user',mode:'claude'},byId),['claude']);
  assert.deepEqual(messageAgents({author:'user',mode:'team'},byId),['codex','claude']);
  assert.deepEqual(messageAgents({author:'user',mode:'team',receipt:7},byId),['claude']);
  assert.deepEqual(messageAgents({author:'qwen'},byId),['codex','claude']);
});

test('handoff links point to the previous completed agent in the same task',()=>{
  const turns=[
    {id:1,author:'codex',task:1,state:'done'},
    {id:2,author:'claude',task:2,state:'done'},
    {id:3,author:'user',task:1,state:'done'},
    {id:4,author:'claude',task:1,state:'running'},
  ];
  assert.deepEqual([...handoffs(turns)],[[4,turns[0]]]);
});

test('view choice: automatic needs a wide screen, side by side falls back only when unreadable, timeline always wins',()=>{
  assert.deepEqual(chooseLayout('auto',900,1200),{split:true,fallback:false});
  assert.deepEqual(chooseLayout('auto',700,1200),{split:false,fallback:false});
  assert.deepEqual(chooseLayout('split',700,1200),{split:true,fallback:false});
  // 200% zoom on a 1280px screen leaves a ~640px window: still two columns if the chat area fits.
  assert.deepEqual(chooseLayout('split',560,640),{split:true,fallback:false});
  assert.deepEqual(chooseLayout('split',420,480),{split:false,fallback:true});
  assert.deepEqual(chooseLayout('timeline',2000,2400),{split:false,fallback:false});
  assert.deepEqual(chooseLayout('bogus',900,1200),chooseLayout('auto',900,1200));
});

test('automatic layout uses one timeline when the message area is short; an explicit choice keeps its columns',()=>{
  assert.deepEqual(chooseLayout('auto',900,1200,359),{split:false,fallback:false});
  assert.deepEqual(chooseLayout('auto',900,1200,360),{split:true,fallback:false});
  assert.deepEqual(chooseLayout('auto',900,1200),{split:true,fallback:false});
  assert.deepEqual(chooseLayout('split',700,1200,120),{split:true,fallback:false});
  assert.deepEqual(chooseLayout('timeline',2000,2400,900),{split:false,fallback:false});
  // An unmeasured (0) height in a hidden page must not count as short for an explicit choice.
  assert.deepEqual(chooseLayout('split',900,1200,0),{split:true,fallback:false});
});

test('a shared message is shown in full once, in the column of the agent that acts on it first',()=>{
  const byId=new Map([[7,{author:'claude'}]]);
  assert.deepEqual(placement({author:'user',mode:'team'},byId),{primary:'codex',pointers:['claude']});
  assert.deepEqual(placement({author:'user',mode:'review'},byId),{primary:'claude',pointers:['codex']});
  assert.deepEqual(placement({author:'user',mode:'team',receipt:7},byId),{primary:'claude',pointers:[]});
  assert.deepEqual(placement({author:'codex',mode:'team'},byId),{primary:'codex',pointers:[]});
  assert.deepEqual(placement({author:'qwen'},byId),{primary:'codex',pointers:['claude']});
});

test('chat bubbles: one shared list at any size, Codex left, Claude right, user in the middle', () => {
  assert.deepEqual(chooseLayout('bubbles',2000,2400,900),{split:false,fallback:false});
  assert.deepEqual(chooseLayout('bubbles',300,360,200),{split:false,fallback:false});
  assert.equal(bubbleSide('codex'),'left');
  assert.equal(bubbleSide('claude'),'right');
  assert.equal(bubbleSide('user'),'middle');
  assert.equal(bubbleSide('qwen'),'left');
});
