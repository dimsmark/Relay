// Foot positions in the 2172 x 724 artwork. Only connected aisles are walkable.
// Third coordinate is floor elevation, used to pace the two flights of stairs.
const office={
  top:[393,365,2],step:[418,403,1],landing:[443,448],
  west:[544,458],stairs:[545,521],down:[541,568,-1],lounge:[544,604,-2],
  sofa:[492,588,-2],cushion:[326,601,-2],leftBed:[244,592,-2],rightBed:[394,532,-2],
  leftFree:[643,496],leftFront:[699,532],leftBreak:[309,348,2],
  leftAisle:[658,412],nw:[767,355],back:[1080,339],ne:[1415,349],
  east:[1522,404],rightFree:[1565,495],rightBreak:[1686,399],rightFront:[1499,527],
  sw:[803,567],leftPull:[887,587],leftDesk:[891,520],leftSeat:[990,635],
  se:[1416,568],rightPull:[1327,590],rightDesk:[1320,521],rightSeat:[1202,646],
  south:[1101,670],catHome:[628,658,-2],mat:[529,680,-2],rug:[426,684,-2],catEnd:[350,667,-2]
};
const officeLanes=[
  'leftBreak top step landing west stairs down lounge sofa cushion leftBed','sofa rightBed',
  'west leftAisle nw back ne east rightBreak','west leftFree leftFront sw leftPull leftSeat south rightSeat rightPull se rightFront rightFree east',
  'leftAisle leftFree','east rightFront','leftPull leftDesk','rightPull rightDesk',
  'catHome mat rug catEnd'
];
const garden={
  leftBreak:[306,316,2],top:[411,322,2],step:[442,354,1],landing:[485,393],
  leftBed:[548,454],leftFree:[698,495],leftFront:[775,534],leftDesk:[896,498],
  west:[726,394],nw:[861,328],ne:[1330,328],east:[1480,389],
  rightBed:[1624,464],rightBreak:[1764,375],rightFree:[1492,498],rightFront:[1401,539],rightDesk:[1270,498],
  sw:[875,566],leftSeat:[982,588],rightSeat:[1204,588],se:[1300,566],
  catHome:[1234,655],rug:[1088,686],catEnd:[901,644]
};
const gardenLanes=[
  'leftBreak top step landing leftBed leftFree leftFront sw leftSeat rightSeat se rightFront rightFree rightBed rightBreak',
  'landing west nw ne east rightBreak','west leftFree','east rightFree','sw leftDesk','se rightDesk','catHome rug catEnd'
];
const distance=(a,b)=>Math.hypot(a[0]-b[0],(a[1]-b[1])*1.6);
function graph(nodes,lanes){
  const edges=Object.fromEntries(Object.keys(nodes).map(k=>[k,[]]));
  for(const line of lanes){
    const keys=line.split(' ');
    for(let i=1;i<keys.length;i++){
      const a=keys[i-1],b=keys[i];
      edges[a].push(b);edges[b].push(a);
    }
  }
  return {nodes,edges};
}

export const floors=[graph(office,officeLanes),graph(garden,gardenLanes)];
export function destination(id,goal){
  return (id==='codex'?'left':'right')+goal[0].toUpperCase()+goal.slice(1);
}
// Dijkstra on the aisle network. An occupied approach or reserved lane is
// unavailable until its owner clears it. Never fall back to a straight line.
export function route(floor,start,end,blocked=new Set()){
  const {nodes,edges}=floor,open=new Set([start]),cost={[start]:0},prev={};
  while(open.size){
    const a=[...open].reduce((p,q)=>cost[p]<cost[q]?p:q);
    if(a===end){
      const path=[];
      for(let k=end;k!==start;k=prev[k])path.unshift(k);
      return path;
    }
    open.delete(a);
    for(const b of edges[a]){
      if(blocked.has(b))continue;
      const next=cost[a]+distance(nodes[a],nodes[b]);
      if(next>=(cost[b]??Infinity))continue;
      cost[b]=next;prev[b]=a;open.add(b);
    }
  }
  return null;
}
export function advance(a,floor,target,dt,others=[],snap=false){
  const {nodes}=floor;
  if(snap||a.floor!==floor){
    a.floor=floor;a.at=target;a.next=null;a.path=[];a.stride=0;
    [a.x,a.y,a.level=0]=nodes[target];
    a.left=a.id==='claude';a.walking=false;
    return;
  }
  const blocked=new Set();
  for(const other of others){
    if(other===a||other.floor!==floor)continue;
    for(const key of [other.at,other.next].filter(Boolean)){
      for(const k in nodes)if(distance(nodes[k],nodes[key])<96)blocked.add(k);
    }
  }
  // Finish the current edge before changing direction on a new task.
  if(!a.next&&a.at!==target){
    const path=route(floor,a.at,target,blocked);
    a.next=path?.[0];
    a.path=path||[target];
  }
  a.walking=!!a.next;
  if(!a.walking){if(a.at===target)a.path=[];return;}
  const [x,y,z=0]=nodes[a.next],dx=x-a.x,dy=y-a.y;
  const d=distance([a.x,a.y],nodes[a.next]),stairs=z!==a.level;
  const f=Math.min(1,dt*(stairs?.16:a.id==='cat'?.105:.29)/Math.max(.001,d));
  if(Math.abs(dx)>.1)a.left=dx<0;
  a.away=dy<-Math.abs(dx)*.42;
  a.stride+=d*f;a.x+=dx*f;a.y+=dy*f;a.level+=(z-a.level)*f;
  if(f===1){
    a.at=a.next;a.next=null;a.level=z;a.path.shift();
    a.walking=a.at!==target;
  }
}
