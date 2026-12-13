// Desktop UI state belongs to the data folder, not an ephemeral HTTP origin.
import fs from 'node:fs';
import path from 'node:path';
export const persistentKey = key => typeof key === 'string' && /^relay\.[^\x00-\x1f]{1,1024}$/.test(key) && key !== 'relay.studio.sound.owner';
export function openDesktopState(directory) {
  const file=path.join(directory,'desktop-ui-state.json');
  let entries=Object.create(null);
  try { entries=JSON.parse(fs.readFileSync(file,'utf8')); }
  catch(error) { if(error.code!=='ENOENT')throw Error('Desktop draft storage could not be read. Keep desktop-ui-state.json for recovery.'); }
  const validate=changes=>{
    if(!changes||Array.isArray(changes)||typeof changes!=='object')throw Error('Invalid desktop state.');
    for(const [key,value] of Object.entries(changes))
      if(!persistentKey(key)||(value!==null&&(typeof value!=='string'||Buffer.byteLength(value)>110000)))throw Error('Invalid desktop state entry.');
  };
  validate(entries);
  return {
    read:()=>({...entries}),
    save(changes) {
      validate(changes);
      const next={...entries,...changes}, bytes=JSON.stringify(next);
      if(Buffer.byteLength(bytes)>8*1024*1024)throw Error('Desktop draft storage is full.');
      // Write + fsync + rename: an interrupted write leaves the last complete file intact.
      const temp=file+'.tmp', fd=fs.openSync(temp,'w');
      try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
      fs.renameSync(temp,file);entries=next;
    },
  };
}
