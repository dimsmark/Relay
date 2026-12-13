import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runAgent, buildPrompt } from '../src/agents/agents.mjs';

const folder=mkdtempSync(path.join(tmpdir(),'relay-check-'));
const messages=[{author:'user',state:'done',text:'Connectivity test only. Codex: give Claude a two-word imaginary color name. Claude: repeat the name that Codex gave you. Each reply must be under ten words. No tools or file changes.'}];
let failed=false;
try {
  for(const agent of ['codex','claude']){
    try {
      let measured;
      const result=await runAgent({agent,folder,prompt:buildPrompt(agent,messages,true,false),edits:false,signal:AbortSignal.timeout(100000),onUpdate:()=>{},onUsage:u=>{measured=u;}});
      console.log(agent,JSON.stringify({result,usage:measured}));
      messages.push({author:agent,state:'done',text:result});
      if(!measured)failed=true;
    } catch(e){console.error(agent,e.message);failed=true;}
  }
} finally { rmSync(folder,{recursive:true,force:true}); }
if(failed)process.exitCode=1;
