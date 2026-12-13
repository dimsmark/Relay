// Crisp, keyboard-accessible controls shared by the 3D room and its flat fallback.
import {restReason,restLabel,effectiveLimit,limitLabel,limitCovers} from './studio-limits.js';
import {stageName} from './studio-running.js';
import {agentContextHTML} from './agent-context.js';

const elapsedText = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
// onFeature(taskId): show this running task in the room. onOpenTask(row): open it (Relay only; the
// embedded widget is view-only and passes no handler).
export function createStudioHUD(host, {people, onPick, onStage, onQueue, onAttention, onSettings, onLimitAction, onFeature, onOpenTask} = {}) {
  let input = {}, signature = '', runningKey = '';
  const button = (label, cls, action) => {
    const el = document.createElement('button'); el.type = 'button'; el.className = cls;
    el.textContent = label; el.onclick = action; host.append(el); return el;
  };
  const board = button('Stages', 'studio-board-toggle', () => {
    panel.hidden = !panel.hidden; board.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden && runningPanel) { runningPanel.hidden = true; runningToggle.setAttribute('aria-expanded', 'false'); }
  });
  board.setAttribute('aria-expanded', 'false'); board.setAttribute('aria-controls', 'studio-board-panel');
  const panel = document.createElement('section'); panel.id = 'studio-board-panel';
  panel.className = 'studio-board-panel'; panel.hidden = true; panel.setAttribute('aria-label', 'Task stages'); host.append(panel);
  // Every running task in this project: agent, stage, time and helper agents. Choosing a row
  // features that task in the room until it finishes or another row is chosen.
  const runningToggle = button('Running · 0', 'studio-running-toggle', () => {
    runningPanel.hidden = !runningPanel.hidden; runningToggle.setAttribute('aria-expanded', String(!runningPanel.hidden));
    if (!runningPanel.hidden) { panel.hidden = true; board.setAttribute('aria-expanded', 'false'); }
  });
  runningToggle.hidden = true; runningToggle.setAttribute('aria-expanded', 'false'); runningToggle.setAttribute('aria-controls', 'studio-running-panel');
  const runningPanel = document.createElement('section'); runningPanel.id = 'studio-running-panel';
  runningPanel.className = 'studio-board-panel studio-running-panel'; runningPanel.hidden = true; runningPanel.setAttribute('aria-label', 'Running tasks'); host.append(runningPanel);
  const queue = button('Tray · 0', 'studio-tray-label', () => onQueue?.());
  const handoff = document.createElement('span'); handoff.className = 'studio-handoff'; handoff.hidden = true; host.append(handoff);
  const info = document.createElement('div'); info.className = 'studio-offline'; info.hidden = true; host.append(info);
  const tags = {};
  let selectedRoom='workshop', overviewAvailable=false;
  host.dataset.room=selectedRoom;
  const roomButtons=[...document.querySelectorAll('[data-room]')].filter(el=>el.tagName==='BUTTON');
  const restInfo=document.createElement('div');restInfo.className='studio-rest-info';restInfo.hidden=true;host.append(restInfo);
  const restTitle=document.createElement('strong');restTitle.textContent='Rest room';
  const restText=document.createElement('span');restInfo.append(restTitle,restText);
  const roomNames={all:'All rooms',workshop:'Workshop',lounge:'Lounge',rest:'Rest room',gallery:'Art room',library:'Library'};
  const switchRoom=button('Rest room','studio-room-switch',()=>{
    const names=[...(overviewAvailable?['all']:[]),'workshop',...(host.dataset.render==='flat'?[]:['lounge','gallery','library']),'rest'];
    selectRoom(names[(names.indexOf(selectedRoom)+1)%names.length]);
  });
  function setRoomView(name,wide=overviewAvailable){
    overviewAvailable=wide;selectedRoom=name;host.dataset.room=name;
    switchRoom.textContent=roomNames[name]+' ›';switchRoom.title='Switch studio room';
    for(const b of roomButtons){
      b.setAttribute('aria-pressed',String(b.dataset.room===name));
      b.hidden=b.dataset.room==='all'&&!wide||['lounge','gallery','library'].includes(b.dataset.room)&&host.dataset.render==='flat';
    }
    restInfo.hidden=name!=='rest';
  }
  function selectRoom(name){setRoomView(name);host.dispatchEvent(new CustomEvent('studio-room',{detail:name}));}
  roomButtons.forEach(b=>b.onclick=()=>selectRoom(b.dataset.room));
  for (const [id, p] of Object.entries(people)) {
    const actor = host.querySelector('.actor[data-agent="' + id + '"]'), tag = actor?.querySelector('.tag');
    if (!tag) continue;
    tag.replaceChildren(document.createTextNode(p.name));
    const status = document.createElement('small'); status.className = 'studio-status'; tag.append(status);
    tags[id] = {actor, tag, status};
    tag.onclick = () => pick(id);
  }
  function pick(id) {
    delete info.dataset.contextSession;
    const limit=effectiveLimit(input,id)||input.limits?.[id];
    if (limit && input.active?.agent!==id && input.agents?.[id]!==false) {
      info.replaceChildren();info.hidden=false;
      const heading=document.createElement('strong');heading.textContent=people[id].name+' · '+limitLabel(limit,Date.now()+(input.skew||0));
      const text=document.createElement('p');text.textContent=limit.manualWakeAt?'Allowance marked available by you. Relay will confirm availability when a run succeeds. Other waiting sessions need a manual resume.':limit.resetAt?'Reset expected '+new Date(limit.resetAt).toLocaleString()+'. That is the provider’s estimate; Relay only knows it has reset when a run succeeds. Work waits for you to retry, resume or hand it over.':'The provider did not give Relay an exact reset time. Retry when your allowance is available; a successful run clears this status.';
      const detail=document.createElement('p');detail.textContent=limit.reason||'';
      // A limit on another model than the one Relay launches next does not stop new work.
      if(!limitCovers(limit,input.models?.[id]))detail.textContent=(detail.textContent?detail.textContent+' ':'')+'Relay now launches '+people[id].name+' on '+input.models[id]+', so new work can still run. Tasks started on '+limit.model+' can switch with Retry with model.';
      const make=(label,action)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>{info.hidden=true;action();};return b;};
      const options=[];
      // The embedded widget is view-only and passes no handler, so these appear only in Relay itself.
      if(onLimitAction&&!limit.accountQuota){
        if(!limit.manualWakeAt){options.push(make('Wake up',()=>onLimitAction(id,'wake')));if(input.wakeRetry?.includes(id))options.push(make('Wake and retry',()=>onLimitAction(id,'wake-retry')));}
        options.push(make('Hand to another agent',()=>onLimitAction(id,'switch')));
        if(limit.resetAt&&!limit.alerted)options.push(make(limit.alert?'Cancel reset alert':'Alert me at reset',()=>onLimitAction(id,limit.alert?'alert-off':'alert')));
      }
      const activity=make('Open activity',()=>onPick?.(id));
      const close=document.createElement('button');close.type='button';close.textContent='Close';close.onclick=()=>{info.hidden=true;};
      info.append(heading,text,detail,...options,activity,close);appendContext(id);close.focus();return;
    }
    if (restReason(input,id) === 'offline') {
      info.replaceChildren(); info.hidden = false;
      const text = document.createElement('p');
      text.textContent = people[id].name + ' is offline. Relay could not find its command. Install its CLI and make sure it is on PATH, then restart Relay.';
      const settings = document.createElement('button'); settings.type = 'button'; settings.textContent = 'Open Settings'; settings.onclick = () => { info.hidden = true; onSettings?.(); };
      const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Close'; close.onclick = () => { info.hidden = true; };
      info.append(text, settings, close);appendContext(id); close.focus(); return;
    }
    if(id==='codex'&&input.agentContext){
      info.replaceChildren();info.hidden=false;appendContext(id);
      const activity=document.createElement('button');activity.type='button';activity.textContent='Open activity';activity.onclick=()=>{info.hidden=true;onPick?.(id);};
      const close=document.createElement('button');close.type='button';close.textContent='Close';close.onclick=()=>{info.hidden=true;};
      info.append(activity,close);close.focus();return;
    }
    if (input.attention?.agent === id) { onAttention?.(); return; }
    onPick?.(id);
  }
  function appendContext(id){
    if(id!=='codex'||!input.agentContext)return;
    info.dataset.contextSession=input.agentContext.session;
    const holder=document.createElement('div');holder.className='studio-agent-context';holder.innerHTML=agentContextHTML(input.agentContext);info.append(holder);
  }
  const escape = e => { if (e.key === 'Escape') { panel.hidden = info.hidden = runningPanel.hidden = true; board.setAttribute('aria-expanded', 'false'); runningToggle.setAttribute('aria-expanded', 'false'); } };
  function renderRunning() {
    const list = input.running || [];
    runningToggle.hidden = !list.length;
    runningToggle.textContent = 'Running · ' + list.length;
    runningToggle.title = list.length ? list.length + ' running task' + (list.length === 1 ? '' : 's') + ' · choose which one the room shows' : '';
    if (!list.length) { runningPanel.hidden = true; runningToggle.setAttribute('aria-expanded', 'false'); }
    const key = JSON.stringify([input.featured, list.map(r => [r.id, r.project, r.agent, r.mode, r.step, r.phase, r.helpers, r.started, r.stepStarted])]);
    if (key === runningKey) return;
    runningKey = key; runningPanel.replaceChildren();
    const heading = document.createElement('strong'); heading.textContent = 'Running now'; runningPanel.append(heading);
    const hint = document.createElement('p'); hint.className = 'studio-running-hint';
    hint.textContent = list.length > 1 ? 'The room shows one task’s stages. Choose a task to show it.' : 'The room shows this task.';
    runningPanel.append(hint);
    for (const r of list) {
      const row = document.createElement('div'); row.className = 'studio-running-row';
      const pickRow = document.createElement('button'); pickRow.type = 'button';
      pickRow.className = 'studio-note' + (r.id === input.featured ? ' running' : '');
      pickRow.style.setProperty('--agent', people[r.agent]?.color || '#ccc');
      pickRow.setAttribute('aria-pressed', String(r.id === input.featured));
      const title = document.createElement('b'); title.textContent = r.project || 'Project';
      const detail = document.createElement('span'); detail.className = 'studio-running-detail';
      detail.dataset.since = String(r.stepStarted || r.started || '');
      detail.dataset.text = (people[r.agent]?.name || r.agent) + ' · ' + stageName(r);
      detail.dataset.helpers = r.helpers ? ' · +' + r.helpers + ' helper' + (r.helpers === 1 ? '' : 's') : '';
      pickRow.append(title, detail);
      pickRow.onclick = () => { onFeature?.(r.id); };
      row.append(pickRow);
      if (onOpenTask) {
        const open = document.createElement('button'); open.type = 'button'; open.className = 'studio-running-open'; open.textContent = 'Open';
        open.setAttribute('aria-label', 'Open the running task in ' + (r.project || 'its project'));
        open.onclick = () => { runningPanel.hidden = true; runningToggle.setAttribute('aria-expanded', 'false'); onOpenTask(r); };
        row.append(open);
      }
      runningPanel.append(row);
    }
  }
  host.addEventListener('keydown', escape);
  function tick() {
    const now=Date.now()+(input.skew||0);
    const sleepers=Object.keys(people).filter(id=>restReason(input,id,now));
    const count=document.querySelector('#sleepCount');if(count)count.textContent=sleepers.length?'· '+sleepers.length+' asleep':'';
    restText.textContent=sleepers.length?sleepers.map(id=>people[id].name+': '+(restReason(input,id,now)==='offline'?'Offline':restLabel(input,id,now))).join(' · '):'Beds are ready. Agents rest here when offline or out of provider allowance.';
    for (const el of runningPanel.querySelectorAll('.studio-running-detail')) {
      const since = Number(el.dataset.since), text = el.dataset.text + (since ? ' · ' + elapsedText(now - since) : '') + el.dataset.helpers;
      if (el.textContent !== text) el.textContent = text;
    }
    for (const [id, {actor, tag, status}] of Object.entries(tags)) {
      const active = input.active?.agent === id || !!input.active?.lanes?.some(l => l.agent === id && l.state === 'running'), attention = input.attention?.agent === id;
      // Running tasks per agent in this project: ×2 when one agent works on two tasks at once.
      const load = input.busy?.[id] || 0, times = load > 1 ? ' · ×' + load : '';
      let label = input.agents?.[id] === false ? 'Offline · asleep' : 'Idle';
      if (active) {
        // Build together: each agent's own lane phase and start time.
        const lane = input.active.lanes?.find(l => l.agent === id && l.state === 'running');
        const seconds = Math.max(0, Math.floor((Date.now() + (input.skew || 0) - ((lane?.started) || input.active.stepStarted || input.active.started || Date.now())) / 1000));
        label = ((lane ? lane.phase : input.active.phase) || input.stages?.[input.active.step]?.stage || 'Working') + ' · ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + times;
      } else if (load > 0 && restReason(input,id,now)!=='offline') label = load > 1 ? 'Other tasks ×' + load : 'Other task';
      else if (restReason(input,id,now)==='offline') label='Offline';
      else if (restReason(input,id,now)==='limit') label=restLabel(input,id,now);
      else if (attention) label = input.attention.label || 'Waiting for you';
      else if (input.active && input.discussing) label = 'Listening';
      else if (restLabel(input,id,now)) label=restLabel(input,id,now);
      else if (input.limits?.[id]) label='Idle · '+limitLabel(input.limits[id],now);
      if (status.textContent !== label) status.textContent = label;
      actor.classList.toggle('needs-you', attention&&!sleepers.includes(id));
      tag.title = people[id].name + ' · ' + label + (input.activity?.[id]?.file ? '\nLast recorded file: ' + input.activity[id].file : '');
    }
  }
  function update(value) {
    input = value || {}; renderRunning(); tick();
    if(info.dataset.contextSession){
      if(info.dataset.contextSession!==input.agentContext?.session){info.hidden=true;delete info.dataset.contextSession;}
      else{const holder=info.querySelector('.studio-agent-context'),html=agentContextHTML(input.agentContext);if(holder&&holder.innerHTML!==html){const focused=holder.contains(document.activeElement);holder.innerHTML=html;if(focused)holder.querySelector('button')?.focus();}}
    }
    const stages = input.stages || [], key = JSON.stringify(stages.map(s => [s.stage, s.agent, s.status, s.message?.id, s.when]));
    if (key !== signature) {
      signature = key; panel.replaceChildren();
      const heading = document.createElement('strong'); heading.textContent = stages.length ? 'Task stages' : 'No task in this session'; panel.append(heading);
      for (const s of stages) {
        const row = document.createElement('button'); row.type = 'button'; row.className = 'studio-note ' + s.status;
        row.style.setProperty('--agent', people[s.agent]?.color || '#ccc');
        const label = s.stage + ' · ' + (people[s.agent]?.name || s.agent) + ' · ' + (s.when && s.status === 'waiting' ? 'if needed' : s.status);
        row.textContent = label; row.title = label + (s.status === 'skipped' && s.message?.detail ? '\n' + s.message.detail : ''); row.disabled = !s.message || s.message.state === 'skipped';
        row.onclick = () => { panel.hidden = true; board.setAttribute('aria-expanded', 'false'); onStage?.(s.message.id); }; panel.append(row);
      }
    }
    const done = stages.filter(s => ['done', 'skipped'].includes(s.status)).length;
    board.textContent = stages.length ? 'Stages · ' + done + '/' + stages.length : 'Stages';
    queue.textContent = 'Tray · ' + (input.waiting?.length || 0); queue.disabled = !input.waiting?.length;
    queue.title = input.waiting?.length ? input.waiting.length + ' queued messages · open queue' : 'No queued messages';
  }
  function reset(){
    input={};signature=runningKey='';
    panel.hidden=info.hidden=runningPanel.hidden=true;
    board.setAttribute('aria-expanded','false');runningToggle.setAttribute('aria-expanded','false');
    panel.replaceChildren();runningPanel.replaceChildren();info.replaceChildren();
    setRoomView('workshop',false);update({});
  }
  return {update, reset, tick, pick, board, queue, handoff, setRoomView, selectStage(index) {const s=input.stages?.[index];if(s?.message && s.message.state!=='skipped')onStage?.(s.message.id);else if(panel.hidden)board.click();}, dispose() { host.removeEventListener('keydown', escape); for (const el of [board, panel, runningToggle, runningPanel, queue, handoff, info, restInfo, switchRoom]) el.remove(); }};
}
