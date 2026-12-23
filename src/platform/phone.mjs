import http from 'node:http';
import {networkInterfaces} from 'node:os';
import {BlockList} from 'node:net';
import {createHash,randomBytes} from 'node:crypto';

const rememberSeconds=365*24*60*60;
const digest=value=>createHash('sha256').update(value).digest('hex');
// Notification taps are top-level navigations from another site/app. Lax keeps the pairing
// cookie on those GETs; origin checks and the page token still protect mutations.
const cookie=value=>'relay_phone='+value+'; HttpOnly; SameSite=Lax; Path=/; Max-Age='+rememberSeconds;
const phoneRequests=new WeakSet();
export const isPhoneRequest=req=>phoneRequests.has(req);
const privateAddress=address=>/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address);
export function phoneAdapters(){
  return Object.entries(networkInterfaces()).flatMap(([name,rows])=>rows.filter(n=>n.family==='IPv4'&&!n.internal&&n.cidr&&privateAddress(n.address)).map(n=>({name,address:n.address})));
}
// Fail closed for new host APIs. A paired phone can work in existing projects;
// machine setup, native programs and pairing management remain on loopback.
const phoneReads=new Set(['models','state','studio-instance','messages','image','sessions','session','pair/conflicts','connections','references','reference-file','side-chats','file','file-info','changes','change-content','roadmap','notebook-preview','gallery','preferred-file','search','export','analytics','usage-diagnostics']);
const phoneWrites=new Set(['permissions/answer','attachments','attachments/remove','files-exist','undo','profile','session/archive','session/seen','session/delete','team','todos','notes','preferred','pair/resolve','references','gallery/briefs','gallery/review','side-chats','agent/wake','agent-context/reset','limit-alert','prompts','alert-test','settings','run','send-now','unqueue','recover','decisions','questions','pause','direction','lane/stop','pair/discard','stop']);
export function phoneRouteAllowed(method,pathname){
  if(!pathname.startsWith('/api/'))return method==='GET'&&pathname!=='/phone'&&!pathname.startsWith('/studio-widget');
  return (method==='GET'?phoneReads:method==='POST'?phoneWrites:new Set()).has(pathname.slice(5));
}

const pairingPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Open Relay Studio</title>
<style>html{color-scheme:dark;font:18px system-ui;background:#17151b;color:#efeaf6}main{max-width:24rem;margin:18vh auto;padding:1rem}button{background:#d6bfff;color:#21172d;border:0;border-radius:.6rem;font:inherit;padding:.7rem 1.2rem}p{line-height:1.5}</style>
<main><h1>Relay Studio</h1><p id="message" role="status">On your PC, open Settings → Phone access in Relay. Copy the pairing link or scan its QR code.</p>
<form><label for="key">Pairing link or code</label><br><input id="key" type="text" required autocomplete="off" autocapitalize="none" spellcheck="false" style="box-sizing:border-box;width:100%;font:inherit;padding:.6rem;margin:.4rem 0 1rem"><button type="submit" disabled>Connect</button></form>
</main><script src="/phone/pair.js"></script></html>`;
const pairingScript = `const form=document.querySelector('form'), field=document.querySelector('#key');
const button=document.querySelector('button'), message=document.querySelector('#message');
// Older paired browsers may still have a Strict cookie. Once the navigation has landed,
// a same-origin request can recognize it and refresh it without asking to pair again.
if(location.pathname==='/'&&!location.hash)fetch('/api/studio-instance').then(r=>{if(r.ok)location.reload();}).catch(()=>{});
function readKey(value){const text=value.trim();return text.slice(text.lastIndexOf('#')+1);}
function valid(value){return /^[A-Za-z0-9_-]{32}$/.test(value);}
if(valid(location.hash.slice(1))){field.value=location.hash.slice(1); message.textContent='Connect this browser to Relay on your PC.';}
const update=()=>{button.disabled=!valid(readKey(field.value));};field.oninput=update;update();
form.onsubmit=async e=>{e.preventDefault();const key=readKey(field.value);if(!valid(key))return;button.disabled=true;try{
  const r=await fetch('/phone/pair',{method:'POST',headers:{'X-Relay-Pair':key}});
  if(!r.ok)throw Error('Open the pairing page on your PC again and paste its current link or code here.');
  history.replaceState(null,'','/'+location.search);location.replace('/'+location.search);
}catch(e){update();message.textContent=e.message;}};`;

// Keep the existing loopback server accessible on the desktop while pairing one LAN browser.
export function startPhone(address,port,handle,store){
  const nic=Object.values(networkInterfaces()).flat().find(n=>n.family==='IPv4'&&n.address===address&&!n.internal);
  if(!nic?.cidr || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address))
    throw Error('Choose the private IPv4 address of a local network adapter.');
  const subnet=new BlockList();
  const network=address.split('.').map((octet,i)=>Number(octet)&Number(nic.netmask.split('.')[i])).join('.');
  subnet.addSubnet(network,Number(nic.cidr.split('/')[1]),'ipv4');
  const host=()=>address+':'+listener.address()?.port, origin=()=> 'http://'+host();
  let key=null, expires=0,lastSeen=0;
  function invitation(){
    if(!key||Date.now()>=expires){
      key=randomBytes(24).toString('base64url');
      expires=Date.now()+30*60*1000;
    }
    return origin()+'/phone/connect#'+key;
  }
  const listener=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const reply=(status,type,body='')=>{res.writeHead(status,{'Content-Type':type});res.end(body);};
    if(req.headers.host!==host() || !subnet.check(req.socket.remoteAddress,'ipv4') ||
       (req.headers.origin && req.headers.origin!==origin()))return reply(403,'application/json',JSON.stringify({error:'Access denied.'}));
    const pathname=req.url.split('?')[0];
    if(req.method==='GET'&&pathname==='/phone/connect')return reply(200,'text/html; charset=utf-8',pairingPage);
    if(req.method==='GET'&&pathname==='/phone/pair.js')return reply(200,'text/javascript; charset=utf-8',pairingScript);
    if(req.method==='POST'&&pathname==='/phone/pair'){
      if(req.headers.origin!==origin()||!key||Date.now()>=expires||req.headers['x-relay-pair']!==key)return reply(403,'text/plain','Pairing link unavailable.');
      const session=randomBytes(32).toString('base64url');
      store.rememberPhoneSession(digest(session),Date.now()+rememberSeconds*1000);
      key=null;lastSeen=Date.now();
      res.setHeader('Set-Cookie',cookie(session));
      return reply(204,'text/plain');
    }
    const session=/(?:^|;\s*)relay_phone=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
    if(session){
      const saved=store.phonePairing();
      if(saved?.expires>Date.now() && saved.digest===digest(session)){
        lastSeen=Date.now();phoneRequests.add(req);
        if(!phoneRouteAllowed(req.method,pathname))return reply(403,'application/json',JSON.stringify({error:'This action is available only on the PC.'}));
        if(req.method==='GET'&&pathname==='/'){
          store.rememberPhoneSession(saved.digest,Date.now()+rememberSeconds*1000);
          res.setHeader('Set-Cookie',cookie(session));
        }
        return handle(req,res);
      }
    }
    if(req.method==='GET'&&pathname==='/')return reply(200,'text/html; charset=utf-8',pairingPage);
    return reply(401,'application/json',JSON.stringify({error:'Phone access has expired or was revoked. Pair this browser again from Settings → Phone access on the PC.'}));
  });
  listener.on('error',e=>console.error('Phone access:',e.message));
  listener.invitation=invitation;
  listener.pairingStatus=()=>({expires:key?expires:null,lastSeen});
  listener.forget=()=>{key=null;expires=0;lastSeen=0;store.rememberPhoneSession(null,null);};
  listener.listen(port,address,()=>{
    store.rememberPhoneAddress(address);
    console.log('Phone access: '+origin());
  });
  return listener;
}

// Own a stable LAN port independently of the desktop's ephemeral loopback port.
// Retry after Wi-Fi returns and follow a DHCP change on the selected adapter.
export function createPhoneAccess(store,handle,{legacyAddress,legacyPort}={}){
  let listener=null,error='',busy=false,closed=false;
  let config=store.settings().phoneAccess||{enabled:!!legacyAddress,address:legacyAddress||'',port:legacyPort||4318};
  const save=()=>store.saveSettings({...store.settings(),phoneAccess:config});
  const stop=async()=>{const old=listener;listener=null;if(old){old.closeAllConnections();await new Promise(resolve=>old.close(()=>resolve()));}};
  const status=()=>({enabled:config.enabled===true,listening:!!listener?.listening,address:config.address||'',port:config.port||4318,adapters:phoneAdapters(),error,
    paired:!!(store.phonePairing()?.digest&&store.phonePairing()?.expires>Date.now()),...listener?.pairingStatus(),url:listener?.listening?'http://'+config.address+':'+config.port:null});
  async function connect(){
    const adapters=phoneAdapters();
    const nic=adapters.find(n=>n.address===config.address)||adapters.find(n=>n.name===config.adapter)||(!config.address&&!config.adapter?(adapters.find(n=>/wi-?fi|wireless/i.test(n.name))||adapters[0]):null);
    if(!nic)throw Error('No matching local network is available. Connect the PC to Wi-Fi and select its network in Phone access.');
    const next=startPhone(nic.address,config.port,handle,store);
    try{await new Promise((resolve,reject)=>{next.once('listening',resolve);next.once('error',reject);});}
    catch(e){next.close();throw Error(e.code==='EADDRINUSE'?'This phone port is in use. Choose another port in Phone access.':e.message);}
    listener=next;config={...config,address:nic.address,adapter:nic.name,port:next.address().port};save();error='';
  }
  async function change(data){
    if(busy)throw Object.assign(Error('Phone access is updating. Try again.'),{status:409});
    busy=true;
    try{
      if(data.action==='forget'){listener?.forget();store.rememberPhoneSession(null,null);return status();}
      if(data.action==='invite'){
        if(!listener?.listening)throw Error('Turn on phone access first.');
        const invitation=listener.invitation();return {...status(),invitation};
      }
      if(typeof data.enabled!=='boolean')throw Error('Choose whether phone access is on or off.');
      const port=Number(data.port??config.port);
      if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Choose a phone port between 1024 and 65535.');
      const address=data.address??config.address;
      if(data.enabled&&address&&!phoneAdapters().some(n=>n.address===address))throw Error('Choose an available local network address.');
      await stop();config={enabled:data.enabled,address,adapter:phoneAdapters().find(n=>n.address===address)?.name||config.adapter,port};save();error='';
      if(config.enabled)await connect();
      return status();
    }catch(e){error=e.message;throw Object.assign(e,{status:e.status||400});}finally{busy=false;}
  }
  async function restore(){
    if(closed||busy||!config.enabled)return;
    busy=true;
    try{
      if(listener&&!phoneAdapters().some(n=>n.address===config.address))await stop();
      if(!listener)await connect();
    }catch(e){error=e.message;}finally{busy=false;}
  }
  const timer=setInterval(restore,10000);timer.unref();
  return {status,change,restore,invitation:()=>listener?.invitation(),get listening(){return !!listener?.listening;},get url(){return status().url;},close(){closed=true;clearInterval(timer);return stop();}};
}
