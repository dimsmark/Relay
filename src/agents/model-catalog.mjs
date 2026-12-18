// Provider initialization only: no prompt, model turn, or credentials returned to the UI.
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {command} from './agent-setup.mjs';
import {effortLabels} from '../../public/model-options.js';
const valid=s=>typeof s==='string'&&s.length<=180&&/^[a-zA-Z0-9][a-zA-Z0-9_./:\[\]-]*$/.test(s);
const levels=rows=>(rows||[]).filter(s=>Object.hasOwn(effortLabels,s));
export function normalizeModels(agent,rows){
  return (Array.isArray(rows)?rows:[]).slice(0,200).map(m=>agent==='codex'?{
    id:m.model??m.slug,name:m.displayName??m.display_name,description:m.description,
    more:m.hidden??m.visibility==='hide',efforts:levels(m.supportedReasoningEfforts?.map(e=>e.reasoningEffort)??m.supported_reasoning_levels?.map(e=>e.effort)),
    defaultEffort:m.defaultReasoningEffort??m.default_reasoning_level,fast:(m.additionalSpeedTiers??m.additional_speed_tiers??[]).includes('fast'),
  }:{id:m.value,name:m.displayName,description:m.description,more:!!m.overflow,efforts:levels(m.supportedEffortLevels),
    // Older clients can still advertise the retired Opus 4.x fast tier.
    fast:!!m.supportsFastMode&&!/^claude-opus-4/.test(m.resolvedModel??m.value),
  }).filter(m=>valid(m.id)&&m.id!=='default'&&(agent!=='codex'||!m.more||/^gpt-\d/.test(m.id)))
    .map(m=>({...m,name:String(m.name||m.id).slice(0,120),description:String(m.description||'').slice(0,400)}));
}
export function probeModels(agent,{bin=command(agent),launch=spawn,timeout=12000}={}){
  if(!bin)return Promise.reject(Error('Provider not installed'));
  return new Promise((resolve,reject)=>{
    const args=agent==='codex'?['app-server']:['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--no-session-persistence'];
    const child=launch(bin.file,[...bin.args,...args],{windowsHide:true,stdio:'pipe',cwd:os.homedir()});
    let done=false,buffer='',bytes=0,rows=[];
    const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);child.stdin.destroy();child.kill();error?reject(error):resolve(value);};
    const timer=setTimeout(()=>finish(Error('Model discovery timed out')),timeout);
    const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
    child.on('error',()=>finish(Error('Provider could not start')));
    child.on('exit',()=>finish(Error('Provider discovery ended')));
    child.stdin.on('error',()=>finish(Error('Provider discovery ended')));
    child.stderr.resume();
    child.stdout.on('data',chunk=>{
      bytes+=chunk.length;if(bytes>4*1024*1024)return finish(Error('Model discovery response too large'));
      buffer+=chunk;let at;
      while(!done&&(at=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,at);buffer=buffer.slice(at+1);let e;try{e=JSON.parse(line);}catch{continue;}
        if(agent==='claude'&&e.type==='control_response'&&e.response?.request_id==='relay-models'){
          const models=e.response?.response?.models;
          finish(Array.isArray(models)?null:Error('No model catalog'),models);
        }
        if(agent==='codex'&&e.id===1){
          if(e.error)return finish(Error('Provider initialization failed'));
          send({method:'initialized'});send({id:2,method:'model/list',params:{includeHidden:true}});
        }
        if(agent==='codex'&&e.id===2){
          if(!Array.isArray(e.result?.data))return finish(Error('No model catalog'));
          rows.push(...e.result.data);
          if(e.result.nextCursor&&rows.length<200)send({id:2,method:'model/list',params:{includeHidden:true,cursor:e.result.nextCursor}});
          else finish(null,rows);
        }
      }
    });
    send(agent==='codex'?{id:1,method:'initialize',params:{clientInfo:{name:'relay',version:'0.2.12'}}}
      :{type:'control_request',request_id:'relay-models',request:{subtype:'initialize'}});
  });
}
const cache=new Map();
export async function modelCatalog(agent){
  if(!['codex','claude'].includes(agent))throw Object.assign(Error('Unknown agent'),{status:400});
  const key=agent+':'+command(agent)?.path,old=cache.get(key);
  if(old&&Date.now()-old.time<300000)return old.promise;
  const promise=(async()=>{
    try{return {models:normalizeModels(agent,await probeModels(agent)),source:'provider',notice:'Reported by your installed provider. Account access still applies.'};}
    catch{
      if(agent==='codex')try{
        const saved=JSON.parse(await fs.readFile(path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'models_cache.json'),'utf8'));
        return {models:normalizeModels(agent,saved.models),source:'cache',notice:'Saved Codex catalog; it may be outdated. Custom model IDs are still available.'};
      }catch{}
      return {models:[],source:'unavailable',notice:'Could not load the provider catalog. Keep your current model or enter a custom model ID.'};
    }
  })();
  cache.set(key,{time:Date.now(),promise});return promise;
}
