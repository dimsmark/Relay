import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

// The host's Job Object owns this child, just like agent processes.
export function startDesktopStudio({root,dataDir,projects=[],port,boot}){
  const config=path.join(dataDir,'studio-lan.json');
  for(const project of projects){
    if(fs.existsSync(config))break;
    const legacy=path.join(project,'.relay','studio-lan.json');
    if(fs.existsSync(legacy)){
      fs.mkdirSync(dataDir,{recursive:true});
      const saved=JSON.parse(fs.readFileSync(legacy,'utf8'));
      if(saved.enabled===true)fs.copyFileSync(legacy,config,fs.constants.COPYFILE_EXCL);
    }
  }
  const child=spawn(process.execPath,[path.join(root,'studio-widget.mjs')],{
    cwd:root,windowsHide:true,stdio:['ignore','ignore','pipe'],
    env:{...process.env,RELAY_DATA_DIR:dataDir,RELAY_PORT:String(port),RELAY_WIDGET_BOOT:boot,
      RELAY_STUDIO_DESKTOP:'1',RELAY_PHONEBOX_PUSH:'0'}
  });
  child.stderr.on('data',data=>console.error('Studio viewer: '+data.toString().trim()));
  child.on('error',error=>console.error('Studio viewer: '+error.message));
  return ()=>child.kill();
}
