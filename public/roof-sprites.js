// Native pixel grid. Each articulated part moves in whole pixels.
function pixels(c,w,h,left){
  if(c.width!==w||c.height!==h){c.width=w;c.height=h;}
  const g=c.getContext('2d');g.setTransform(left?-1:1,0,0,1,left?w:0,0);
  g.clearRect(0,0,w,h);
  const r=(x,y,w,h,color)=>{g.fillStyle=color;g.fillRect(x,y,w,h);};
  function box(x,y,w,h,radius,color){
    for(let i=0;i<h;i++){
      const v=Math.max(0,radius-1-Math.min(i,h-1-i));
      const inset=radius-Math.round(Math.sqrt(radius*radius-v*v));
      r(x+inset,y+i,w-2*inset,1,color);
    }
  }
  return {r,box};
}
const ink='#1b1129';
export function robot(a,t,pose){
  const orange=a.id==='claude',sleep=pose==='sleep',sit=pose==='sit',walk=a.walking;
  const back=walk?a.away:sit&&a.working;
  const {r,box}=pixels(a.canvas,52,62,walk?a.left:orange);
  const [dark,mid,base,lit,shine,led]=orange?
    ['#79343c','#cc5732','#ff943e','#ffd17c','#fff2be','#fff5b3']:
    ['#463467','#7161ab','#aa96ef','#d3caff','#fff7ff','#99ffd9'];
  function shell(x,y,w,h,k){
    box(x,y,w,h,k,ink);box(x+2,y+2,w-4,h-4,k-2,dark);
    box(x+2,y+2,w-5,h-6,k-2,mid);box(x+3,y+2,w-7,h-8,k-2,base);
    r(x+k,y+2,w-2*k,2,lit);r(x+k+1,y+2,4,1,shine);
  }
  const phase=walk?Math.sin(a.stride/16):0;
  const bob=walk?Math.round(Math.abs(phase)*2):t%3600<1450?1:0;
  const y=(sit?5:sleep?7:0)-bob;
  box(4,56,44,6,4,'#170f2a80');box(11,57,30,4,2,'#1b0e23aa');
  for(let i=0;i<2;i++){
    const p=i?-phase:phase,x=12+i*15+Math.round(p*5),lift=Math.round(Math.max(0,p)*4);
    r(x,44,11,12,dark);
    shell(x-1,48-lift,15,12,4);
    r(x+3,55-lift,9,1,mid);
  }
  shell(8,33+y,13,17,5);shell(13,30+y,26,21,6);
  box(21,36+y,13,9,3,dark);r(23,38+y,9,5,lit);
  r(25,39+y,5,2,shine);
  if(back)for(let i=0;i<3;i++)r(23,37+y+i*2,9,1,ink);
  const head=y+(sleep?4:0);
  if(orange)for(const x of [8,34]){
    for(let j=0;j<14;j++){
      r(x+4-Math.floor(j/3),head+j,4+j,1,ink);
      if(j>2)r(x+6-Math.floor(j/3),head+j,j,1,j>6?mid:lit);
    }
  }
  shell(5,6+head,42,30,11);
  r(14,10+head,9,1,shine);r(10,12+head,4,1,lit);
  if(!back){
    box(14,13+head,32,20,7,ink);box(16,15+head,28,15,5,'#302539');
    r(21,15+head,17,1,'#584358');
    for(const x of [22,36]){
      const blink=sleep||(t+Number(orange)*900)%4100>3950;
      r(x,head+(blink?25:20),4,blink?1:6,led);
      if(!blink)r(x,20+head,3,1,shine);
    }
  }else{
    r(12,27+head,29,1,mid);r(20,29+head,10,1,lit);
    for(let j=0;j<4;j++)r(20+3*j,20+head,1,4,dark);
  }
  shell(2,17+head,11,14,5);r(5,21+head,3,6,mid);
  if(!orange){r(8,13+head,2,5,lit);r(12,8+head,3,3,shine);}
  const arm=pose==='wave'?22+Math.round(3*Math.sin(t/140)):a.working&&!walk?32+Math.floor(t/150)%2*2:37+Math.round(phase*4);
  shell(34,arm+y,12,13,5);
}
export function tabby(a,t,pose){
  const {r,box}=pixels(a.canvas,44,30,a.left);
  const coat='#eb8940',shadow='#a34c2f',cream='#ffe5b3',stripe='#b95728';
  const sleep=pose==='sleep',sit=pose==='sit'||pose==='pet';
  const y=sleep?6:sit?-2:0;
  box(3,26,39,4,3,'#1f102780');
  for(let i=0;i<10;i++){
    const x=10-i,y0=18-(sleep?0:i)+Math.round(2*Math.sin(t/400+i*.2));
    box(x,y0,6,6,2,ink);r(x+1,y0+1,4,4,i>7?cream:i%4?coat:shadow);
  }
  for(let i=0;i<4;i++){
    const step=a.walking?Math.sin(a.stride/9+i*2.7):0;
    const x=10+i*6+Math.round(step*3),lift=Math.round(Math.max(0,step)*4);
    r(x,19-lift,6,10,ink);r(x+1,19-lift,4,8,i%2?coat:shadow);r(x+1,26-lift,4,2,cream);
  }
  box(6,11+y,29,14,6,ink);box(7,12+y,27,11,5,coat);
  for(let i=0;i<4;i++)r(12+i*4,12+y,2,4+i%2*2,stripe);
  const h=sleep?13:sit?2:6;
  for(const x of [24,36]){
    r(x,h,5,7,ink);r(x+1,h+2,3,4,coat);
  }
  box(22,h+3,21,14,5,ink);box(23,h+4,19,12,4,coat);
  box(27,h+10,14,6,3,cream);r(32,h+4,2,4,stripe);
  for(const x of [29,38])r(x,h+9,2,sleep||pose==='pet'?1:3,ink);
  r(34,h+12,2,1,shadow);r(20,h+12,6,1,cream);
}
