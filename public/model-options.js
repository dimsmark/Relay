export const effortLabels={low:'Low',medium:'Medium',high:'High',xhigh:'Extra high',max:'Max',ultra:'Ultra',minimal:'Minimal',none:'None'};
export function cleanModelOptions(value={}){
  const effort=value.effort??'',speed=value.speed??'';
  if(typeof effort!=='string'||(effort&&!Object.hasOwn(effortLabels,effort)))throw Object.assign(Error('Choose a supported reasoning effort.'),{status:400});
  if(!['','standard','fast'].includes(speed))throw Object.assign(Error('Choose default, standard or fast speed.'),{status:400});
  return {effort,speed};
}
export function compatibleOptions(options,model){
  const {effort,speed}=cleanModelOptions(options);
  return {effort:model?.efforts?.includes(effort)?effort:'',speed:speed==='fast'&&!model?.fast?'standard':speed};
}
