// A separate, read-only origin for embedded studio widgets. Never proxies Relay's API.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';
import {randomUUID,randomBytes,timingSafeEqual} from 'node:crypto';
import {loadAssets} from './src/core/assets.mjs';
import {widgetState,mergeSnapshots,pickProject,combinedView,advertisedDesktop,DEFAULT_ADVERTISE_FILE,DESKTOP_PREFIX} from './src/platform/studio-state.mjs';
import {projectCache,projectWidgetState} from './public/studio-project.js';
import {phoneboxFeed,DEFAULT_URL as PHONEBOX_URL} from './integrations/phonebox/push.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
if(process.argv.includes('--background')) {
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url)],{cwd:root,detached:true,windowsHide:true,stdio:'ignore'});
  child.unref();
} else {
  const port=Number(process.env.STUDIO_WIDGET_PORT||4318), relay='http://127.0.0.1:'+(process.env.RELAY_PORT||4317);
  const assets=loadAssets(path.join(root,'public'));
  const instance=randomUUID();
  const page=assets.get('/studio-widget.html');
  const template=page.data.toString().replace('__STUDIO_INSTANCE__',instance);
  page.data=Buffer.from(template.replace('__STUDIO_LAN__',''));
  const allowed=new Set(['studio-widget.html','studio-sprites.js','studio-widget.js','studio-widget.css','style.css','studio.js','studio3d.js','studio-life.js','studio-hud.js','studio-limits.js','agent-context.js','markdown.js','review-findings.js','studio-room.js','studio-rest-room.js','studio-lounge.js','studio-ambient.js','studio-wings.js','studio-audio.js','studio-controls.js','studio-helpers.js','studio.png','three.module.js','three.core.js','routes.js','studio-running.js','studio-project.js','icon.svg'].map(x=>'/'+x));
  const ids=['codex','claude'];
  allowed.add('/studio-widget-restart.js');
  allowed.add('/agent-quotas.js');
  // Two sources: the browser Relay that started this viewer, and the desktop app while it advertises itself
  // (Settings → "Send status to PhoneBox" there; studio-state.mjs). Only the real viewer reads the shared file; a
  // test copy on another port reads one only when RELAY_STUDIO_ADVERTISE names it.
  const advertiseFile=process.env.RELAY_STUDIO_DESKTOP==='1'?null:process.env.RELAY_STUDIO_ADVERTISE||(port===4318?DEFAULT_ADVERTISE_FILE:null);
  const failure=status=>Object.assign(Error(status===404?'Project not found':'Waiting for Relay'),{status});
  let desktopSeen=null;// {boot, url, at}: the desktop app this viewer last read
  const browserRelay=projectCache(async project=>{
    const r=await fetch(relay+'/api/state'+(project===null?'':'?project='+encodeURIComponent(project)),{signal:AbortSignal.timeout(5000)});
    if(!r.ok)throw failure(r.status===404?404:503);
    return r.json();
  });
  // null while no desktop app is advertised or it does not answer as the advertised one.
  const desktopRelay=projectCache(async project=>{
    const ad=advertiseFile&&advertisedDesktop(advertiseFile);
    if(!ad)return null;
    let r;
    try{r=await fetch(ad.url+'/api/state'+(project===null?'':'?project='+encodeURIComponent(project)),{signal:AbortSignal.timeout(3000)});}catch{return null;}
    if(r.status===404&&project!==null)throw failure(404);
    if(!r.ok)return null;
    const s=await r.json().catch(()=>null);
    if(s?.app!=='Relay'||s.appProfile!=='desktop'||s.boot!==ad.boot)return null;
    desktopSeen={boot:ad.boot,url:ad.url,at:Date.now()};
    return s;
  });
  const desktopFresh=()=>desktopSeen&&Date.now()-desktopSeen.at<10000?desktopSeen:null;
  const both=()=>Promise.all([browserRelay(null).catch(()=>null),desktopRelay(null).catch(()=>null)]);
  // The shape is shared with the desktop app's own PhoneBox feed (studio-state.mjs).
  async function state(){
    const [a,d]=await both();
    if(!a&&!d)throw Error('Relay unavailable');
    return widgetState(mergeSnapshots(a,d),instance,ids);
  }
  // project: null (none chosen: the busiest, see pickProject), a browser Relay project id, or "desktop:<id>".
  const projectState=async project=>{
    const [a,d]=await both();
    const target=project===null?pickProject(a,d,ids):project.startsWith(DESKTOP_PREFIX)?{desktop:true,id:project.slice(DESKTOP_PREFIX.length)}:{desktop:false,id:project};
    if(!target)throw failure(503);
    const s=await (target.desktop?desktopRelay:browserRelay)(target.id);
    if(!s)throw failure(503);// the desktop app is closed or its switch is off
    if(s.project?.id!==target.id)throw failure(404);
    return combinedView(projectWidgetState(s,instance),{desktop:target.desktop,a:target.desktop?a:s,d:target.desktop?s:d},ids);
  };
  async function sendProjectState(req,res){
    try{
      const params=new URL(req.url,'http://localhost').searchParams;
      // Preserve the legacy aggregate endpoint for native/older consumers. Full Studio pages
      // explicitly request scope=project until their default project ID has been resolved.
      const scoped=params.has('project')||params.get('scope')==='project';
      const value=await (scoped?projectState(params.get('project')):state());
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));
    }catch(error){res.writeHead(error.status||503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error.status===404?'Project not found':'Waiting for Relay'}));}
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    // Only this isolated viewer is embeddable; Relay's workspace policy stays unchanged.
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors *; base-uri 'none'; form-action 'none'");
    if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)){res.writeHead(403);res.end();return;}
    const name=new URL(req.url,'http://127.0.0.1:'+port).pathname;
    if(req.method==='POST'&&name==='/restart'){
      if(req.headers.origin!=='http://'+req.headers.host){res.writeHead(403);res.end();return;}
      if(req.headers['x-viewer-instance']!==instance){res.writeHead(409);res.end();return;}
      res.once('finish',()=>restartViewer(process.env.RELAY_WIDGET_BOOT));
      res.writeHead(202);res.end();return;
    }
    if(req.method!=='GET'){res.writeHead(405);res.end();return;}
    if(name==='/health'){res.setHeader('Content-Type','application/json');// sender/desktop: the desktop app stops its own PhoneBox feed while this viewer sends and reads it.
      res.end(JSON.stringify({app:'Relay studio widget',instance,phonebox:feed?.last||null,sender:!!feed,desktop:desktopFresh()?.boot||null}));return;}
    if(name==='/state'){
      return sendProjectState(req,res);
    }
    const file=name==='/'?'/studio-widget.html':name;
    const asset=allowed.has(file)&&assets.get(file);
    if(!asset){res.writeHead(404);res.end('Not found');return;}
    res.setHeader('Content-Type',asset.type);res.end(asset.data);
  });
  // PhoneBox uses USB. Forward only the view-only port, and restore it after reconnects.
  const exec=promisify(execFile);
  async function connectUSB(){
    try{
      const r=await fetch('http://127.0.0.1:8765/api/info',{signal:AbortSignal.timeout(2000)});
      if(!r.ok)return;
      const info=await r.json();
      if(!info.connected||info.via!=='USB'||!info.adb||!fs.existsSync(info.adb))return;
      const options={windowsHide:true,timeout:5000};
      const {stdout}=await exec(info.adb,['devices'],options);
      const devices=stdout.split(/\r?\n/).map(line=>/^(\S+)\s+device$/.exec(line.trim())?.[1]).filter(Boolean);
      if(devices.length!==1)return;
      await exec(info.adb,['-s',devices[0],'reverse','tcp:'+port,'tcp:'+port],options);
    }catch{/* Retry when PhoneBox or USB returns. */}
  }
  // An existing viewer owns this port across Relay downtime. Once a new Relay is ready,
  // relinquish the port and launch the current viewer code, including its asset snapshot.
  let replacing=false;
  function restartViewer(boot){
    if(process.env.RELAY_STUDIO_DESKTOP==='1')return;
    if(replacing)return;
    replacing=true;
    const env={...process.env};
    if(boot)env.RELAY_WIDGET_BOOT=boot;
    server.close(()=>{
      const child=spawn(process.execPath,[fileURLToPath(import.meta.url)],{cwd:root,detached:true,windowsHide:true,stdio:'ignore',env});
      child.unref();
    });
    server.closeAllConnections();
    if(lanServer){lanServer.close();lanServer.closeAllConnections();}
  }
  async function watchRelay(){
    if(process.env.RELAY_STUDIO_DESKTOP==='1')return;
    if(replacing)return;
    try{
      const r=await fetch(relay+'/api/studio-instance',{signal:AbortSignal.timeout(2500)});
      const boot=r.ok&&(await r.json()).boot;
      if(boot && boot!==process.env.RELAY_WIDGET_BOOT){
        restartViewer(boot);
        return;
      }
    }catch{/* Keep the viewer available while Relay is restarting. */}
    setTimeout(watchRelay,2000).unref();
  }
  // PhoneBox's native widget (integrations/phonebox): push a small status to PhoneBox's own webhook on this PC, which
  // PhoneBox delivers to the phone over its USB or Wi-Fi link. Only the viewer on the default port does this, so a
  // test copy on another port never writes to the real PhoneBox unless RELAY_PHONEBOX_URL names one.
  // RELAY_PHONEBOX_PUSH=0 turns it off.
  let feed=null;
  function startPhoneBoxFeed(){
    if(process.env.RELAY_PHONEBOX_PUSH==='0')return;
    const url=process.env.RELAY_PHONEBOX_URL||(port===4318?PHONEBOX_URL:null);
    if(!url)return;
    // If the desktop app's own feed delivered after this one last sent (it had not noticed this viewer yet), send again.
    const sentElsewhere=async()=>{
      const d=desktopFresh();
      if(!d)return null;
      const r=await fetch(d.url+'/api/phonebox',{signal:AbortSignal.timeout(1500)});
      return r.ok?(await r.json()).feed?.sentAt??null:null;
    };
    try{feed=phoneboxFeed({url,read:state,sentElsewhere});}catch(e){console.error('PhoneBox feed: '+e.message);return;}
    const loop=async()=>{if(replacing)return;try{await feed.tick();}catch{}setTimeout(loop,3000).unref();};
    loop();
  }
  // Wi-Fi settings: RELAY_STUDIO_LAN=1 turns it on for any port; otherwise only the default viewer (4318) reads
  // "enabled": true from studio-lan.json in Relay's data folder. RELAY_STUDIO_LAN=0 always wins. The key is made once
  // and kept in that file (outside the project), so the phone's address survives restarts.
  function lanSettings(){
    const flag=process.env.RELAY_STUDIO_LAN;
    if(flag==='0')return null;
    const dir=process.env.RELAY_DATA_DIR||path.join(root,'.relay'), file=path.join(dir,'studio-lan.json');
    let saved={};
    try{saved=JSON.parse(fs.readFileSync(file,'utf8'))||{};}catch{/* Not set up yet. */}
    if(!(flag==='1'||(port===4318&&saved.enabled===true)))return null;
    let key=typeof saved.key==='string'&&/^[A-Za-z0-9_-]{32,128}$/.test(saved.key)?saved.key:null;
    if(!key){
      key=randomBytes(24).toString('base64url');
      try{
        fs.mkdirSync(dir,{recursive:true});
        const temp=file+'.'+process.pid+'.tmp';
        fs.writeFileSync(temp,JSON.stringify({...saved,key},null,2)+'\n',{mode:0o600});
        fs.renameSync(temp,file);
      }catch(e){console.error('Studio Wi-Fi access: could not save the key: '+e.message);return null;}
    }
    const lanPort=Number(process.env.RELAY_STUDIO_LAN_PORT||saved.port||4319);
    const host=process.env.RELAY_STUDIO_LAN_HOST||saved.host||wifiAddress();
    if(!host||!privateAddress(host)){console.error('Studio Wi-Fi access: no private network address found; set "host" in '+file);return null;}
    if(!Number.isInteger(lanPort)||lanPort<1024||lanPort>65535||lanPort===port){console.error('Studio Wi-Fi access: bad port '+lanPort);return null;}
    return {key,host,port:lanPort,file};
  }
  // Wi-Fi access (opt-in, off by default): a second listener on this PC's private network address, so a phone on
  // the same Wi-Fi can open the full Studio without USB. Every request must carry the secret key as the first path
  // segment (http://<address>:<port>/<key>/); without it the answer is a bare 403. It serves only the allowed viewer
  // files, /state and /health. /restart and everything else stay on the loopback listener above.
  const lan=lanSettings();
  let lanServer=null;
  function startLan(){
    if(!lan)return;
    const prefix='/'+lan.key+'/', expectedHost=lan.host+':'+lan.port;
    const lanPage={type:page.type,data:Buffer.from(template.replace('__STUDIO_LAN__','1'))};
    // style.css names its flat-room picture by an absolute path, which would drop the key; make it relative.
    const style=assets.get('/style.css');
    const lanStyle=style&&{type:style.type,data:Buffer.from(style.data.toString().replaceAll("url('/studio.png')","url('studio.png')"))};
    lanServer=http.createServer(async(req,res)=>{
      res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors *; base-uri 'none'; form-action 'none'");
      const deny=code=>{res.writeHead(code);res.end();};
      if(!privateAddress(req.socket.remoteAddress)||req.headers.host!==expectedHost)return deny(403);
      let name;
      try{name=new URL(req.url,'http://'+expectedHost).pathname;}catch{return deny(400);}
      if(!keyMatches(name.split('/')[1]||'',lan.key))return deny(403);
      if(req.method!=='GET')return deny(403);// No restart or any other action over Wi-Fi.
      if(name==='/'+lan.key){res.writeHead(302,{Location:prefix+new URL(req.url,'http://localhost').search});res.end();return;}
      const rest='/'+name.slice(prefix.length);
      if(rest==='/health'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({app:'Relay studio widget',instance}));return;}
      if(rest==='/state'){
        return sendProjectState(req,res);
      }
      const file=rest==='/'?'/studio-widget.html':rest;
      const asset=file==='/studio-widget.html'?lanPage:file==='/style.css'?lanStyle:allowed.has(file)?assets.get(file):null;
      if(!asset)return deny(404);
      res.setHeader('Content-Type',asset.type);res.end(asset.data);
    });
    lanServer.on('error',e=>console.error('Studio Wi-Fi access: '+e.message));
    lanServer.listen(lan.port,lan.host,()=>console.log('Relay studio widget on Wi-Fi: http://'+expectedHost+'/<key>/ (key in '+lan.file+')'));
  }
  server.on('error',e=>{if(e.code!=='EADDRINUSE'){console.error(e.message);process.exitCode=1;}});
  server.listen(port,'127.0.0.1',()=>{
    console.log('Relay studio widget: http://127.0.0.1:'+port+'/');
    watchRelay();
    if(port===4318){const reconnect=async()=>{if(replacing)return;await connectUSB();setTimeout(reconnect,15000).unref();};reconnect();}
    startPhoneBoxFeed();
    startLan();
  });
}

// Private (RFC 1918), link-local or loopback IPv4 only. Public addresses are never served or bound.
function privateAddress(address){
  const ip=String(address||'').replace(/^::ffff:/,'');
  const m=/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if(!m)return false;
  const [a,b]=[Number(m[1]),Number(m[2])];
  return a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===169&&b===254);
}
// This PC's address on the local network: the first non-internal private IPv4, preferring 192.168.x.x.
function wifiAddress(){
  const all=Object.values(os.networkInterfaces()).flat().filter(n=>n&&n.family==='IPv4'&&!n.internal&&privateAddress(n.address)&&!n.address.startsWith('169.254.'));
  return (all.find(n=>n.address.startsWith('192.168.'))||all[0])?.address||null;
}
function keyMatches(given,key){
  const a=Buffer.from(given), b=Buffer.from(key);
  return a.length===b.length&&timingSafeEqual(a,b);
}
