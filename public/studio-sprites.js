// Shared pixel portraits for the Studio and the self-contained PhoneBox widget.
export const people={
  codex:{name:'Codex',role:'Design & ideas',color:'#b7a1f6',base:'#7770c5',light:'#d4c9ff',dark:'#474067'},
  claude:{name:'Claude Code',role:'Implementation',color:'#f3ab81',base:'#f0915f',light:'#ffe6b8',dark:'#8a4738'}
};
const shapes={
  codex:[
   '      11111       ','     12222211     ','   11233332221    ','  1233333333321   ',' 123333333332221  ',' 122111111111221  ','12114444444411221 ','12144554455441221 ','12144554455441221 ',' 211444444441121  ','  1221111111221   ','   11222222211    ','    133333331     ','  1122333322211   ',' 122123223321221  ',' 122123223321221  ','  1112222222111   ','    122112221     '],
  claude:[
   '   11       11    ','   131     131    ','   13211111231    ','   12233333221    ','  1223333333221   ','  12233333332221  ',' 122233333333221  ',' 122144444444121  ','  12145544554121  ','  12145544554121  ','   124433334421   ','    1221111221    ','     16666661     ','  1116633336611   ',' 122123366332221  ',' 122122666622221  ','  1112222222111   ','    122212221     ']
};
const ink='#262237';
export function drawPerson(canvas,id,time=0,walking=false,working=false,pose='stand'){
  canvas.width=22;canvas.height=24;
  const g=canvas.getContext('2d');g.imageSmoothingEnabled=false;
  const p=people[id],colors=[null,ink,p.base,p.light,'#35344b',id==='claude'?'#fff1cc':'#b6f8e7','#ab6755'];
  const step=Math.floor(time/(walking?155:610))%2, bob=(walking?step:working?step:0)+(['sit','sleep'].includes(pose)?2:0);
  const rect=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(x,y,w,h);};
  rect(3,21,15,2,'#140f1fb0');
  for(let leg=0;leg<2;leg++){
    const x=leg?12:6,y=18+(walking&&step===leg?1:0);
    if(pose==='sit'||pose==='sleep'){rect(x,18,6,2,ink);rect(x+3,19,3,2,p.dark);rect(x+3,21,4,1,ink);}
    else {rect(x,y,4,4,ink);rect(x+1,y,2,2,p.dark);rect(x-1,y+3,5,1,ink);}
  }
  shapes[id].forEach((row,y)=>[...row].forEach((c,x)=>{if(c!==' ')rect(x+1,y+bob+1,1,1,colors[c]);}));
  if(working){
    rect(6,8+bob,9,4,p.base);rect(6,8+bob,9,1,p.light);rect(6,12+bob,9,1,p.dark);
    rect(5,15+bob,3,2,p.light);rect(14,15+bob,3,2,p.base);
  }else if(Math.floor(time/220)%21===20){
    rect(8,9+bob,2,1,colors[4]);rect(13,9+bob,2,1,colors[4]);
  }
  if(pose==='sleep'){rect(7,9,3,2,p.base);rect(12,9,3,2,p.base);rect(7,10,3,1,ink);rect(12,10,3,1,ink);}
  if(pose==='wave'){rect(17,8,3,8,ink);rect(18,7,2,7,p.light);rect(17,5,3,3,p.light);}
  if(pose==='read'){rect(5,14,6,5,'#e9dcba');rect(11,14,6,5,'#b7a1f6');rect(10,14,1,5,ink);}
  if(pose==='water'){rect(14,14,5,4,'#8fd4b7');rect(18,13,3,1,'#8fd4b7');rect(20,15+step,1,2,'#91cfff');}
  if(pose==='coffee'){rect(14,13,4,4,'#fff0cf');rect(18,14,2,2,p.light);rect(15,10-step,1,2,'#d9ccbd');}
}
