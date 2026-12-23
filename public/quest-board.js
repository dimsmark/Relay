import {esc} from './markdown.js';
import {quotaCovers,quotaUncertain} from './studio-limits.js';

export function createBoard({api,store,sendQueued,center,onPhone,openSession,switchProject,answer,feature,focus,notify,layout}){
  const el=id=>document.getElementById(id);
  const root=el('quests'),stage=el('stage'),toggle=el('questToggle'),split=el('questResize');
  const wide=matchMedia('(min-width:1150px)'),book=el('questHistory');
  let state,id,request,offset,before,pending,rows=[],enabled=store.get('relay.board')!=='off';
  const medals=[[1,'★','First star'],[5,'☾','Moon'],[20,'♛','Crown']];
  const plansKey=()=> 'relay.plans.'+state.project.id;
  function plans(){
    try{return JSON.parse(store.get(plansKey())||'[]');}catch{return [];}
  }
  function save(items){
    store.set(plansKey(),JSON.stringify(items));
    if(store.get(plansKey())!==JSON.stringify(items))notify('Could not save local to-dos.');
    draw();
  }
  el('questAdd').onclick=()=>{
    if(!id)return notify('Start a session first to attach a to-do.');
    el('questPlan').hidden=false;el('questText').focus();
  };
  el('questCancel').onclick=()=>{el('questPlan').hidden=true;el('questPlan').reset();};
  el('questPlan').onsubmit=e=>{
    e.preventDefault();
    const summary=el('questText').value.trim();
    if(!summary||!id)return;
    save([...plans(),{summary,session:id,project:state.project.id,state:'planned',key:crypto.randomUUID()}]);
    el('questCancel').click();
  };
  const replace=(node,html)=>{if(node._markup!==html){node.innerHTML=html;node._markup=html;}};
  const options=list=>list.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name||x.title)+'</option>').join('');
  function go(row){
    if(row.project!==state.project.id)return switchProject(row.project,row.session);
    if(row.state==='running')feature(row.id);
    if(row.session!==id){pending=row;openSession(row.session);}
    else if(row.state==='approval')el('permissionRequests').scrollIntoView({block:'nearest'});
    else if(row.state==='asking'&&request)answer();
    else el('prompt').focus();
  }
  function card(row,index){
    const run=state.blockers.find(r=>r.task===row.id);
    const name=state.projects.find(p=>p.id===row.project)?.name||'';
    const status=run?.phase||({waiting_limit:'Limit reached',asking:'Question',planned:'Local to-do',done:'Done'})[row.state]||row.state;
    const progress=row.total?' · '+row.done+'/'+row.total+' session items':'';
    return '<article class="questCard'+(row.session===id?' current':'')+'"><button data-row="'+index+'"><small>'+
      esc(name+' / '+row.title)+'</small><b>'+esc(row.summary||row.title)+'</b><span>'+
      esc([run?.agent||row.mode,status].filter(Boolean).join(' · ')+progress)+'</span>'+
      (row.total?'<progress max="'+row.total+'" value="'+row.done+'"></progress>':'')+'</button>'+
      (row.state==='queued'?'<button type="button" data-send-now="'+row.id+'" data-project="'+esc(row.project)+'">Send now</button>':'')+
      (row.key?'<button data-finish="'+index+'">✓ Done</button>':'')+'</article>';
  }
  el('questLanes').onclick=e=>{
    const button=e.target.closest('button');if(!button)return;
    if(button.dataset.sendNow)return sendQueued(button,Number(button.dataset.sendNow),button.dataset.project);
    if(button.dataset.finish!=null)return save(plans().filter(p=>p.key!==rows[button.dataset.finish].key));
    go(rows[button.dataset.row]);
  };
  function draw(){
    if(!state?.quests||onPhone)return;
    toggle.hidden=!wide.matches;
    const active=enabled&&wide.matches&&!document.body.classList.contains('studio-focus');
    const changed=root.hidden===active;
    root.hidden=split.hidden=!active;
    toggle.setAttribute('aria-pressed',String(active));
    el('studio').classList.toggle('quest-mode',active);
    if(active&&stage.parentNode===center)el('questStage').append(stage);
    if(!active&&stage.parentNode!==center)center.prepend(stage);
    if(changed)layout(active);
    if(!active)return;
    replace(el('questProject'),options(state.projects)+'<option value="add">+ Add project…</option>');
    el('questProject').value=state.project.id;
    replace(el('questSession'),'<option value="">New session</option>'+options(state.sessions));
    el('questSession').value=id||'';
    const {completed,cards}=state.quests;
    el('questBook').textContent='History · '+completed;
    replace(trophy,medals.filter(([n])=>completed>=n).map(([,symbol,title])=>'<span title="'+title+'">'+symbol+'</span>').join(''));
    for(const actor of stage.querySelectorAll('.actor')){
      const agent=actor.dataset.agent;
      const model=state.settings[agent+'Model']||'';
      const uncertain=quotaUncertain({accountQuotas:state.accountQuotas,models:{[agent]:model}},agent,Date.now()+offset);
      actor.classList.toggle('quest-tired',!uncertain&&!!state.accountQuotas?.[agent]?.limits?.some(w=>w.usedPercent>=80&&quotaCovers(w,model)));
    }
    rows=cards.filter(r=>el('questScope').value==='all'||r.project===state.project.id)
      .sort((a,b)=>(a.finished||0)-(b.finished||0))
      .map(r=>state.quests.approvals?.includes(r.id)?{...r,state:'approval'}:r);
    for(const plan of plans()){
      const session=state.sessions.find(s=>s.id===plan.session);
      if(session)rows.push({...plan,title:session.title});
    }
    const groups=[[],[],[],[]];
    rows.forEach((r,i)=>groups[{running:1,planned:2,queued:2,done:3}[r.state]??0].push(card(r,i)));
    groups[3].reverse();// newest result first
    replace(el('questLanes'),groups.map((items,i)=>'<section><h3>'+['◆  Needs you','●  Running','◷  Up next','✓  Done'][i]+' <span>'+items.length+'</span></h3>'+
      (items.join('')||'<p>'+['All caught up','No active tasks','Queue is clear','Nothing new to review'][i]+'</p>')+'</section>').join(''));
  }
  const trophy=document.createElement('div');trophy.className='questTrophy';el('scene').append(trophy);
  function mode(value){enabled=value;store.set('relay.board',value?'on':'off');draw();}
  toggle.onclick=()=>{const enter=root.hidden;if(enter)focus(false);mode(enter);};
  el('chatFocus').addEventListener('click',()=>mode(false));
  el('studioFocus').addEventListener('click',draw);
  wide.addEventListener('change',draw);
  el('questScope').onchange=draw;
  el('questNew').onclick=()=>el('new').click();
  el('questSession').onchange=e=>e.target.value?openSession(e.target.value):el('new').click();
  el('questProject').onchange=e=>{
    el('projectPicker').value=e.target.value;
    el('projectPicker').dispatchEvent(new Event('change'));
    e.target.value=state.project.id;
  };
  function resize(value){
    const width=Math.min(55,Math.max(30,value));
    el('studio').style.setProperty('--quest-chat',width+'%');
    split.setAttribute('aria-valuenow',width);store.set('relay.chatWidth',String(width));
  }
  resize(Number(store.get('relay.chatWidth'))||38);
  split.onpointerdown=e=>split.setPointerCapture(e.pointerId);
  split.onpointermove=e=>{
    if(!split.hasPointerCapture(e.pointerId))return;
    const rect=el('studio').getBoundingClientRect();resize(100*(rect.right-e.clientX)/rect.width);
  };
  split.onkeydown=e=>{
    if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();resize(Number(split.getAttribute('aria-valuenow'))+(e.key==='ArrowLeft'?2:-2));}
  };
  async function history(){
    const more=el('questOlder');more.disabled=true;
    try{
      const items=await api('quest-history?before='+before);
      const list=book.querySelector('div');
      for(const item of items){
        const button=document.createElement('button');
        button.textContent=new Date(item.finished).toLocaleDateString()+' · '+item.title+' — '+item.summary;
        button.onclick=()=>{book.close();go(item);};list.append(button);before=item.id;
      }
      more.hidden=items.length<50;
    }catch(e){notify(e.message);}finally{more.disabled=false;}
  }
  el('questOlder').onclick=history;
  el('questBook').onclick=()=>{
    if(el('questOlder').disabled)return;
    before=0;book.querySelector('div').replaceChildren();
    book.querySelector('p').textContent=state.project.name+' · '+state.quests.completed+' completed tasks · Studio rewards '+medals.map(([n,s])=>s+' at '+n).join(' / ');
    book.showModal();history();
  };
  return {
    update(snapshot,session,req,skew){
      if(session!==id)el('questCancel').click();
      state=snapshot;id=session;request=req;offset=skew;draw();
      if(pending?.session===id){
        if(pending.state==='asking'&&request){pending=null;answer();}
        else if(pending.state==='approval'&&!el('permissionRequests').hidden){pending=null;el('permissionRequests').scrollIntoView({block:'nearest'});}
      }
    },
    pick(agent){
      if(root.hidden)return false;
      if(request?.agent===agent){answer();return true;}
      const run=state.blockers.find(r=>r.project===state.project.id&&r.agent===agent);
      if(run&&run.session!==id){go({...run,id:run.task,state:'running'});return true;}
      return false;
    }
  };
}
