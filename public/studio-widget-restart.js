// Keep restart available even when the scene fails to initialize.
const restartButton=document.querySelector('#restartViewer');
const loadedInstance=document.querySelector('meta[name="studio-instance"]').content;
// Over Wi-Fi the viewer is view-only: restarting is only possible from this PC.
if(document.querySelector('meta[name="studio-lan"]')?.content==='1')restartButton.hidden=true;

restartButton.onclick=async()=>{
  if(restartButton.disabled)return;
  restartButton.disabled=true;
  restartButton.textContent='Restarting…';
  try{
    // The old process may release the connection just after accepting the request.
    const reply=await fetch('restart',{
      method:'POST',headers:{'X-Viewer-Instance':loadedInstance},signal:AbortSignal.timeout(3000)
    }).catch(()=>null);
    if(reply && !reply.ok && reply.status!==409)throw Error('The viewer rejected the restart.');
    const until=Date.now()+20000;
    while(Date.now()<until){
      await new Promise(resolve=>setTimeout(resolve,400));
      try{
        const health=await fetch('health',{cache:'no-store',signal:AbortSignal.timeout(1500)});
        const current=health.ok && await health.json();
        if(current.instance && current.instance!==loadedInstance){location.reload();return;}
      }catch{/* The replacement is still starting. */}
    }
    throw Error('The viewer has not reconnected. Try Restart viewer again.');
  }catch(error){
    const notice=document.querySelector('#notice');
    notice.textContent=error.message;notice.hidden=false;
    restartButton.disabled=false;restartButton.textContent='Restart viewer';
  }
};
