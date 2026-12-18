import test from 'node:test';
import assert from 'node:assert/strict';
import {advance,destination,floors,route} from '../public/roof-navigation.js';

const goals=['free','desk','break','seat','bed','front'];
for(const [index,floor] of floors.entries()){
  test((index?'Conservatory':'Office')+' resolves all paired station changes with the cat moving',()=>{
    for(const i of goals)for(const j of goals)for(const k of goals)for(const l of goals){
      const cat={id:'cat'},team=[{id:'codex'},{id:'claude'}],group=[...team,cat];
      advance(cat,floor,'catHome',0);
      const start=[destination('codex',i),destination('claude',j)];
      const end=[destination('codex',k),destination('claude',l)];
      team.forEach((a,n)=>advance(a,floor,start[n],0));
      for(let tick=0;tick<350;tick++){
        team.forEach((a,n)=>advance(a,floor,end[n],50,group));
        advance(cat,floor,tick<55?'catEnd':'catHome',50,team);
        const [a,b]=team;
        assert.ok(Math.hypot(a.x-b.x,(a.y-b.y)*1.6)>80);
        if(team.every((a,n)=>a.at===end[n]))break;
      }
      assert.deepEqual(team.map(a=>a.at),end,start+' to '+end);
    }
  });
  test('Cat faces its movement on both legs in room '+index,()=>{
    const a={id:'cat'};
    advance(a,floor,'catHome',0);
    for(const goal of ['catEnd','catHome']){
      for(let n=0;n<150&&a.at!==goal;n++){
        const x=a.x;
        advance(a,floor,goal,50);
        if(x!==a.x)assert.equal(a.left,a.x<x);
      }
      assert.equal(a.at,goal);
    }
  });
}
test('Office paths use stairs and approach chairs from the aisle',()=>{
  const path=route(floors[0],'rightDesk','rightBed');
  assert.equal(path[0],'rightPull');
  assert.ok(path.includes('down'));
  assert.ok(route(floors[0],'leftDesk','leftBreak').includes('step'));
  assert.equal(route(floors[0],'leftDesk','leftBed',new Set(['down'])),null);
});
