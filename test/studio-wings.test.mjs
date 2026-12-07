import {test} from 'node:test';
import assert from 'node:assert/strict';
import {roomAt,wingDestination,canMoveAgent} from '../public/studio-wings.js';
import {interpret} from '../public/studio-life.js';

test('manual movement yields to work, questions, limits, disconnection and other sessions',()=>{
  const ready={agents:{codex:true,claude:true}};
  assert.equal(canMoveAgent(ready,interpret(ready),'codex'),true);
  for(const state of [
    {...ready,active:{id:1,mode:'codex',agent:'codex'}},
    {...ready,active:{id:1,mode:'collaborate',lanes:[{agent:'codex',state:'running'}]}},
    {...ready,latest:{id:1,state:'asking'},lastAgent:'codex'},
    {...ready,limits:{codex:{resetAt:Date.now()+60000}}},
    {...ready,stale:true},{...ready,live:false},{...ready,busy:{codex:1}},
    {...ready,running:[{agent:'codex'}]},
    {agents:{codex:false,claude:true}},
  ])assert.equal(canMoveAgent(state,interpret(state),'codex'),false,JSON.stringify(state));
  assert.equal(canMoveAgent({...ready,running:[{agent:'claude'}]},interpret(ready),'codex'),true);
});

test('lower rooms have distinct identities and reject furniture, walls and courtyard destinations',()=>{
  assert.equal(roomAt(-17,2),'lounge');assert.equal(roomAt(-17,22),'gallery');
  assert.equal(roomAt(17,2),'rest');assert.equal(roomAt(17,22),'library');
  assert.deepEqual(wingDestination('gallery',-17,22),[-17,22]);
  assert.deepEqual(wingDestination('library',17,22),[17,22]);
  for(const [id,x,z] of [['gallery',-21,22],['library',21,22],['gallery',0,22],['gallery',-17,3],['library',17,36],['library',NaN,22],['bogus',17,22]])assert.equal(wingDestination(id,x,z),null);
});


test('connected wing thresholds admit the doorway and the extended aisle, never the partition',()=>{
  for(const [id,x] of [['gallery',-17.25],['library',17.25]]){
    assert.deepEqual(wingDestination(id,x,16.3),[x,16.3]);
    assert.equal(wingDestination(id,x+2,16.3),null);
    assert.deepEqual(wingDestination(id,x,33),[x,33]);
    assert.equal(wingDestination(id,x,36),null);
  }
});
