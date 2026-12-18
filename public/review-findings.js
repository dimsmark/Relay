// Only explicitly classified, actionable blockers can schedule automatic repair work.
// Classification is the reviewer's judgement; this validates evidence and handoff shape,
// not whether a reported defect is real.
export function reviewFindings(value) {
  if (!value || !Array.isArray(value.findings)) return {error:'Expected a findings array.'};
  const findings=[];
  for (const item of value.findings) {
    if (!item || !['defect','unmet-requirement','suggestion'].includes(item.kind)) return {error:'Each finding needs a supported kind.'};
    const fields=item.kind==='suggestion'?['issue']:['issue','evidence','impact','fix','check'];
    if(fields.some(key=>typeof item[key]!=='string'||!item[key].trim()))return {error:'Blocking findings need an issue, evidence, impact, fix and check.'};
    findings.push(Object.fromEntries(['kind',...fields].map(key=>[key,item[key].trim()])));
  }
  return {findings};
}

export function parseReviewFindings(text) {
  let fence=null, body=[], blocks=[];
  for(const line of String(text||'').split(/\r?\n/)) {
    const delimiter=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(!fence) {
      if(delimiter) {fence={char:delimiter[1][0],length:delimiter[1].length,review:delimiter[2].trim()==='relay-review'};body=[];}
    } else if(delimiter&&delimiter[1][0]===fence.char&&delimiter[1].length>=fence.length&&!delimiter[2].trim()) {
      if(fence.review)blocks.push(body.join('\n'));
      fence=null;
    } else body.push(line);
  }
  if(fence?.review)return {error:'The review findings block is unfinished.'};
  if(!blocks.length)return {missing:true,findings:[]};
  if(blocks.length!==1)return {error:'Expected one consolidated review findings block.'};
  try{return reviewFindings(JSON.parse(blocks[0]));}catch{return {error:'The review findings block is not valid JSON.'};}
}
