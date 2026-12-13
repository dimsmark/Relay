// Settings → PhoneBox status widget: the desktop app's on/off switch and live diagnostics.
// Opening the panel reads Relay's own record only; PhoneBox is contacted by "Check now" and by the feed itself.
const ago=at=>{
  const s=Math.max(0,Math.round((Date.now()-at)/1000));
  return s<5?'just now':s<90?s+' s ago':s<5400?Math.round(s/60)+' min ago':new Date(at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
};
// rows: [label, text, level] with level '' | 'good' | 'bad'.
export function phoneboxRows(data){
  const rows=[],check=data.check,feed=data.feed;
  if(!check)rows.push(['PhoneBox on this PC','Not checked yet. Press Check now.','']);
  else if(check.state!=='available')rows.push(['PhoneBox on this PC',check.detail+' Start the PhoneBox agent, then check again.','bad']);
  else{
    rows.push(['PhoneBox on this PC','Answering · version '+check.version+' · checked '+ago(check.at),'good']);
    rows.push(['Phone',check.connected?'Connected'+(check.via?' over '+check.via:''):'Not connected. Open PhoneBox on the phone and pair it.',check.connected?'good':'bad']);
  }
  const sending=data.desktop?data.enabled:true;
  if(data.desktop&&data.blocked)rows.push(['Status from Relay','Turned off by RELAY_PHONEBOX_PUSH=0 in this PC’s environment.','bad']);
  else if(data.desktop&&!data.enabled)rows.push(['Status from Relay','Off. Turn on “Send status to PhoneBox” above.','']);
  else if(!feed)rows.push(['Status from Relay',data.desktop?'On. Waiting for the first send.':'Sent by the Studio viewer. Press Check now to see its last status.','']);
  else if(feed.result==='no-viewer')rows.push(['Status from Relay','The Studio viewer is not running, so nothing is being sent. Run Start Studio Widget.cmd or restart Relay.','bad']);
  else if(feed.result==='not-reported')rows.push(['Status from Relay','The Studio viewer is running but has not reported a send yet. An older viewer does not report: restart Relay to load the current one.','']);
  else if(feed.result==='yielded'){
    // One sender: the browser version's Studio viewer sends a single status covering both Relays.
    const v=feed.viewer;
    rows.push(['Status from Relay','Sent by the Studio viewer, together with the browser version’s status'+(v?.sentAt?' · last delivered '+ago(v.sentAt):''),v&&['failed','no-phonebox'].includes(v.result)?'bad':'good']);
    if(v?.value)rows.push(['Last status',v.value+(v.sub?' · '+v.sub:''),'']);
  }
  else{
    const text={
      sent:'Sent','sent-offline':'Sent (Relay unreachable from the viewer)',unchanged:'Sent, no change since',
      failed:'PhoneBox did not accept the last status; trying again','no-phonebox':'PhoneBox is not answering; Relay keeps looking for it',
    }[feed.result]||feed.result;
    const good=['sent','unchanged'].includes(feed.result), bad=['failed','no-phonebox','sent-offline'].includes(feed.result);
    rows.push(['Status from Relay',text+(feed.sentAt?' · last delivered '+ago(feed.sentAt):''),good?'good':bad?'bad':'']);
    if(feed.value)rows.push(['Last status',feed.value+(feed.sub?' · '+feed.sub:''),'']);
  }
  if(check?.state==='available'&&sending){
    const s=check.sensor;
    const source=s?.state==='lhm'?'LibreHardwareMonitor answers on port '+s.port+'.':s?.state==='other'?'Another program answers on port '+s.port+', not LibreHardwareMonitor.':'LibreHardwareMonitor is not answering on port '+(s?.port||8085)+'.';
    if(check.lhm==='available')rows.push(['Hardware sensors','PhoneBox reads LibreHardwareMonitor.','good']);
    else if(check.lhm==='unavailable')rows.push(['Hardware sensors','PhoneBox reports its sensor source unavailable. '+source+(s?.state==='lhm'?' Set that port in PhoneBox’s sensor settings.':' See the steps below.'),'bad']);
  }
  return rows;
}
export function createPhoneboxSettings({api}){
  const panel=document.querySelector('#phoneboxHelp');
  const toggle=panel.querySelector('#phoneboxFeed'),toggleRow=panel.querySelector('[data-phonebox-toggle]');
  const diag=panel.querySelector('#phoneboxDiag'),result=panel.querySelector('#phoneboxResult'),button=panel.querySelector('#phoneboxCheck');
  let busy=false;
  function render(data){
    toggleRow.hidden=!data.desktop;
    toggle.checked=data.enabled===true;toggle.disabled=data.blocked===true;
    panel.querySelector('[data-phonebox-sender]').textContent=data.desktop
      ?'This app sends the status itself while the switch is on. While the browser version of Relay also runs on this PC, its Studio viewer sends one status for both and shows this app’s projects in the Studio room, marked “Desktop”.'
      :'In the browser version the Studio viewer sends the status whenever Relay runs. It includes Relay Desktop’s tasks while that app’s “Send status to PhoneBox” switch is on.';
    panel.querySelector('[data-phonebox-step]').textContent=data.desktop?'Turn on “Send status to PhoneBox” above.':'Keep Relay and its Studio viewer running.';
    diag.replaceChildren(...phoneboxRows(data).flatMap(([label,text,level])=>{
      const dt=document.createElement('dt'),dd=document.createElement('dd');
      dt.textContent=label;dd.textContent=text;if(level)dd.dataset.level=level;
      return [dt,dd];
    }));
  }
  async function refresh(){
    if(busy)return;
    try{render(await api('phonebox'));}catch(e){result.textContent=e.message;}
  }
  async function act(data,done){
    if(busy)return;
    busy=true;button.disabled=true;result.textContent=data.action==='check'?'Checking…':'';
    try{render(await api('phonebox',data));result.textContent=done;}
    catch(e){result.textContent=e.message;busy=false;await refresh();}
    finally{busy=false;button.disabled=false;}
  }
  button.addEventListener('click',()=>act({action:'check'},'Checked.'));
  toggle.addEventListener('change',async()=>{
    const on=toggle.checked;
    await act({enabled:on},on?'On. The first status goes out within a few seconds.':'Off. PhoneBox drops the last status after about two minutes.');
    // Show whether PhoneBox took the first status.
    if(on)setTimeout(()=>act({action:'check'},'Checked.'),4000);
  });
  panel.addEventListener('toggle',()=>{if(panel.open)refresh();});
  setInterval(()=>{if(document.querySelector('#settings').open&&panel.open&&!document.hidden)refresh();},3000);
  return {refresh};
}
