// Pairing is managed only from the PC. QR generation stays entirely local.
export function createPhoneSettings({api}){
  const panel=document.querySelector('#phoneAccess'),status=panel.querySelector('[data-phone-status]');
  const address=panel.querySelector('select'),port=panel.querySelector('input[type=number]'),link=panel.querySelector('[data-phone-link]');
  const qr=panel.querySelector('[data-phone-qr]'),inviteBox=panel.querySelector('[data-phone-invitation]');
  let busy=false,invitation=null,initialized=false;
  const enabled=document.documentElement.dataset.profile!=='phone';
  panel.hidden=!enabled;
  function render(data,fields=false){
    if(fields){
      address.replaceChildren(...data.adapters.map(n=>new Option(n.name+' · '+n.address,n.address)));
      if(!data.adapters.length)address.add(new Option('No local network available',''));
      if(data.address&&data.adapters.some(n=>n.address===data.address))address.value=data.address;
      else address.value=(data.adapters.find(n=>/wi-?fi|wireless/i.test(n.name))||data.adapters[0])?.address||'';
      port.value=data.port;initialized=true;
    }
    status.textContent=data.error||(data.enabled?(data.listening?(data.lastSeen&&Date.now()-data.lastSeen<15000?'Phone connected':data.paired?'Phone remembered · waiting for connection':'Ready to pair')+' · '+data.url:'Waiting for Wi-Fi…'):'Phone access is off.');
    panel.querySelector('[data-phone-off]').hidden=!data.enabled;
    panel.querySelector('[data-phone-invite]').hidden=!data.listening;
    panel.querySelector('[data-phone-forget]').hidden=!data.paired;
    panel.querySelector('[data-phone-enable]').textContent=data.enabled?'Apply network settings':'Turn on phone access';
    if(!data.listening||!data.expires||data.expires<Date.now()||invitation&&!invitation.startsWith(data.url+'/')){invitation=null;inviteBox.hidden=true;qr.replaceChildren();link.value='';}
  }
  async function refresh(fields=false){
    if(!enabled||busy)return;
    try{render(await api('phone-access'),fields||!initialized);}catch(e){status.textContent=e.message;}
  }
  async function invite(){
    const data=await api('phone-access',{action:'invite'});render(data);
    invitation=data.invitation;link.value=invitation;
    const {default:qrcode}=await import('./qr-code.js');
    const code=qrcode(0,'M');code.addData(invitation);code.make();
    qr.innerHTML=code.createSvgTag({cellSize:5,margin:20,scalable:true});
    qr.querySelector('svg').setAttribute('aria-label','Scan to pair your phone with Relay');
    qr.querySelector('svg').setAttribute('role','img');
    panel.querySelector('[data-phone-expires]').textContent='Expires at '+new Date(data.expires).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})+'. Using it once invalidates this invitation.';
    inviteBox.hidden=false;
  }
  panel.addEventListener('click',async e=>{
    const button=e.target.closest('button');if(!button||busy)return;
    if(button.hasAttribute('data-phone-copy')){
      try{await navigator.clipboard.writeText(link.value);button.textContent='Copied';}catch{link.focus();link.select();button.textContent='Select and copy link';}return;
    }
    busy=true;for(const b of panel.querySelectorAll('button'))b.disabled=true;
    try{
      if(button.hasAttribute('data-phone-enable')){render(await api('phone-access',{enabled:true,address:address.value,port:Number(port.value)}),true);await invite();}
      if(button.hasAttribute('data-phone-off'))render(await api('phone-access',{enabled:false}),true);
      if(button.hasAttribute('data-phone-forget'))render(await api('phone-access',{action:'forget'}));
      if(button.hasAttribute('data-phone-invite'))await invite();
    }catch(e){status.textContent=e.message;}
    finally{busy=false;for(const b of panel.querySelectorAll('button'))b.disabled=false;}
  });
  panel.addEventListener('toggle',()=>{if(panel.open)refresh(true);});
  setInterval(()=>{if(document.querySelector('#settings').open&&panel.open&&!document.hidden)refresh();},3000);
  return {refresh};
}
