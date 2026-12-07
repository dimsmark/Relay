import http from 'node:http';
import {networkInterfaces} from 'node:os';
import {BlockList} from 'node:net';
import {createHash,randomBytes} from 'node:crypto';

const rememberSeconds=365*24*60*60;
const digest=value=>createHash('sha256').update(value).digest('hex');
const cookie=value=>'relay_phone='+value+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+rememberSeconds;

const pairingPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Open Relay Studio</title>
<style>html{color-scheme:dark;font:18px system-ui;background:#17151b;color:#efeaf6}main{max-width:24rem;margin:18vh auto;padding:1rem}button{background:#d6bfff;color:#21172d;border:0;border-radius:.6rem;font:inherit;padding:.7rem 1.2rem}p{line-height:1.5}</style>
<main><h1>Relay Studio</h1><p id="message" role="status">On your PC, open Relay’s pairing page at 127.0.0.1:4317/phone. Copy the link or code from there.</p>
<form><label for="key">Pairing link or code</label><br><input id="key" type="text" required autocomplete="off" autocapitalize="none" spellcheck="false" style="box-sizing:border-box;width:100%;font:inherit;padding:.6rem;margin:.4rem 0 1rem"><button type="submit" disabled>Open workspace</button></form>
</main><script src="/phone/pair.js"></script></html>`;
const pairingScript = `const form=document.querySelector('form'), field=document.querySelector('#key');
const button=document.querySelector('button'), message=document.querySelector('#message');
function readKey(value){const text=value.trim();return text.slice(text.lastIndexOf('#')+1);}
function valid(value){return /^[A-Za-z0-9_-]{32}$/.test(value);}
if(valid(location.hash.slice(1))){field.value=location.hash.slice(1); message.textContent='Connect this browser to Relay on your PC.';}
const update=()=>{button.disabled=!valid(readKey(field.value));};field.oninput=update;update();
form.onsubmit=async e=>{e.preventDefault();const key=readKey(field.value);if(!valid(key))return;button.disabled=true;try{
  const r=await fetch('/phone/pair',{method:'POST',headers:{'X-Relay-Pair':key}});
  if(!r.ok)throw Error('Open the pairing page on your PC again and paste its current link or code here.');
  location.replace('/'+location.search);
}catch(e){update();message.textContent=e.message;}};`;

// Keep the existing loopback server accessible on the desktop while pairing one LAN browser.
export function startPhone(address,port,handle,store){
  const nic=Object.values(networkInterfaces()).flat().find(n=>n.family==='IPv4'&&n.address===address&&!n.internal);
  if(!nic?.cidr || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address))
    throw Error('Choose the private IPv4 address of a local network adapter.');
  const subnet=new BlockList();
  const network=address.split('.').map((octet,i)=>Number(octet)&Number(nic.netmask.split('.')[i])).join('.');
  subnet.addSubnet(network,Number(nic.cidr.split('/')[1]),'ipv4');
  const host=address+':'+port, origin='http://'+host;
  let key=null, expires=0;
  function invitation(){
    if(!key||Date.now()>=expires){
      key=randomBytes(24).toString('base64url');
      expires=Date.now()+30*60*1000;
    }
    return origin+'/#'+key;
  }
  const listener=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const reply=(status,type,body='')=>{res.writeHead(status,{'Content-Type':type});res.end(body);};
    if(req.headers.host!==host || !subnet.check(req.socket.remoteAddress,'ipv4') ||
       (req.headers.origin && req.headers.origin!==origin))return reply(403,'text/plain','Access denied.');
    const pathname=req.url.split('?')[0];
    if(req.method==='POST'&&pathname==='/phone/pair'){
      if(req.headers.origin!==origin||!key||Date.now()>expires||req.headers['x-relay-pair']!==key)return reply(403,'text/plain','Pairing link unavailable.');
      const session=randomBytes(32).toString('base64url');
      store.rememberPhoneSession(digest(session),Date.now()+rememberSeconds*1000);
      key=null;
      res.setHeader('Set-Cookie',cookie(session));
      return reply(204,'text/plain');
    }
    const session=/(?:^|;\s*)relay_phone=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
    if(session){
      const saved=store.phonePairing();
      if(saved?.expires>Date.now() && saved.digest===digest(session)){
        if(req.method==='GET'&&pathname==='/'){
          store.rememberPhoneSession(saved.digest,Date.now()+rememberSeconds*1000);
          res.setHeader('Set-Cookie',cookie(session));
        }
        return handle(req,res);
      }
    }
    if(req.method==='GET'&&pathname==='/')return reply(200,'text/html; charset=utf-8',pairingPage.replace('127.0.0.1:4317/phone','127.0.0.1:'+port+'/phone'));
    if(req.method==='GET'&&pathname==='/phone/pair.js')return reply(200,'text/javascript; charset=utf-8',pairingScript);
    return reply(403,'text/plain','Pair this phone from the PC.');
  });
  listener.on('error',e=>console.error('Phone access:',e.message));
  listener.invitation=invitation;
  listener.listen(port,address,()=>{
    store.rememberPhoneAddress(address);
    console.log('Phone access: '+origin+' (desktop pairing page: http://127.0.0.1:'+port+'/phone)');
  });
  return listener;
}
