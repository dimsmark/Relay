import {esc,markdown} from './markdown.js';

// Independent drafts and an explicit Send: a quote never enters the main composer.
export function createSideChats({api,project,session,onError,onSent,onSource}) {
  const onPhone=document.documentElement.dataset.profile==='phone';
  const dialog=document.createElement('dialog');dialog.className='side-chat-dialog';dialog.setAttribute('aria-label','Side chats');document.body.append(dialog);
  let thread=null,context='',origin='',generation=0,busy=false,timer=null,pendingQuote=null,attempt=null;
  const key=()=>`relay.side-draft.${context}.${origin}.${thread?.id||'new'}`;
  const read=()=>{try{return JSON.parse(localStorage.getItem(key())||'{}');}catch{return {};}};
  const save=()=>{const input=dialog.querySelector('[name=text]');if(!input)return;try{localStorage.setItem(key(),JSON.stringify({text:input.value,agent:dialog.querySelector('[name=agent]').value,quote:pendingQuote,attempt}));}catch{}};
  const valid=g=>g===generation&&context===project()&&origin===session()&&dialog.open;
  const status=text=>{const el=dialog.querySelector('[data-status]');if(el)el.textContent=text;};
  const requestKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
  function frame() {
    dialog.innerHTML='<div class="sectionhead"><h2>Side chats</h2><button class="iconbtn" data-close aria-label="Close side chats">✕</button></div><p class="muted small">A separate read-only conversation with one agent. Sending may use your provider allowance.</p><div class="side-chat-layout"><nav aria-label="Side conversations"><button class="button" data-new>New side chat</button><div data-threads></div></nav><section><h3 data-title>New side chat</h3><div class="side-chat-messages" aria-live="polite" data-messages></div><div data-quote></div><form data-send><label>Ask<select name="agent"><option value="codex">Codex</option><option value="claude">Claude Code</option></select></label><label>Message<textarea name="text" required maxlength="20000" rows="4" placeholder="Ask a separate question…"></textarea></label><div class="workspace-actions"><button class="button" type="button" data-save-draft>Save draft</button><button class="button primary" type="submit">Send in side chat</button></div></form><p role="status" data-status></p></section></div>';
    restoreDraft();
  }
  function restoreDraft() {const draft=read();attempt=draft.attempt||null;dialog.querySelector('[name=text]').value=draft.text??(onPhone?'':thread?.draft)??'';dialog.querySelector('[name=agent]').value=draft.agent||thread?.agent||'codex';pendingQuote=pendingQuote||draft.quote||thread?.quote||null;showQuote();}
  function showQuote(){dialog.querySelector('[data-quote]').innerHTML=pendingQuote?'<div class="quotecard"><b>Quoted source</b><blockquote>'+esc(pendingQuote.text)+'</blockquote>'+(pendingQuote.state&&pendingQuote.state!=='same'?'<p>Source '+esc(pendingQuote.state)+'. This saved quote is unchanged.</p>':'')+(pendingQuote.message?'<button type="button" class="linkbtn" data-source="'+Number(pendingQuote.message)+'">Open source message</button>':'')+(!thread?'<button type="button" class="linkbtn" data-remove-quote>Remove quote</button>':'')+'</div>':'';}
  async function list(g) {try{const data=await api('side-chats?session='+encodeURIComponent(origin));if(!valid(g))return;dialog.querySelector('[data-threads]').innerHTML=(data.chats||[]).map(c=>'<button class="side-chat-thread" data-thread="'+esc(c.id)+'"'+(String(c.id)===String(thread?.id)?' aria-current="true"':'')+'>'+esc(c.title||'Untitled side chat')+'</button>').join('')||'<p class="muted small">No side chats yet.</p>';}catch(e){if(valid(g))status(e.message);}}
  function messages(data) {
    const box=dialog.querySelector('[data-messages]'),atEnd=box.scrollHeight-box.scrollTop-box.clientHeight<60;
    const html=(data.messages||[]).map(m=>'<article><b>'+esc(m.author||'agent')+'</b><span class="muted small"> '+esc(m.state||'')+'</span><div class="md">'+markdown(m.text||'')+'</div></article>').join('');
    if(box.innerHTML!==html){box.innerHTML=html;if(atEnd)box.scrollTop=box.scrollHeight;}
  }
  async function poll(g) {if(!valid(g)||!thread)return;try{const data=await api('session?id='+encodeURIComponent(thread.id));if(valid(g))messages(data);}catch(e){if(valid(g))status(e.message);}}
  async function choose(chat) {
    save();const g=++generation;thread={id:chat};pendingQuote=null;frame();
    try{const data=await api('side-chats?session='+encodeURIComponent(origin));if(!valid(g))return;thread=data.chats.find(c=>c.id===chat);if(!thread)throw Error('This side chat is no longer available.');dialog.querySelector('[data-title]').textContent=thread.title||'Side chat';restoreDraft();await poll(g);list(g);}
    catch(e){if(valid(g))status(e.message);}
  }
  function close(){if(busy)return;save();generation++;clearInterval(timer);dialog.close();}
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  dialog.addEventListener('input',save);
  dialog.addEventListener('click',async e=>{
    if(e.target.closest('[data-close]')){close();return;}
    if(busy)return;
    if(e.target.closest('[data-source]')){const mid=Number(e.target.closest('[data-source]').dataset.source);close();onSource(mid);return;}
    if(e.target.closest('[data-remove-quote]')){pendingQuote=null;showQuote();save();return;}
    if(e.target.closest('[data-new]')){save();thread=null;pendingQuote=null;generation++;frame();list(generation);return;}
    const b=e.target.closest('[data-thread]');if(b){choose(b.dataset.thread);return;}
    if(e.target.closest('[data-save-draft]')){
      save();if(!thread||onPhone){status('Draft saved on this browser.');return;}
      const g=generation;try{await api('side-chats',{action:'draft',chat:thread.id,draft:dialog.querySelector('[name=text]').value});if(valid(g))status('Draft saved.');}catch(e){if(valid(g))status(e.message);}
    }
  });
  dialog.addEventListener('submit',async e=>{
    if(!e.target.matches('[data-send]'))return;e.preventDefault();if(busy||!valid(generation))return;
    const text=dialog.querySelector('[name=text]').value.trim();if(!text)return;
    const g=generation,agent=dialog.querySelector('[name=agent]').value,oldKey=key();save();busy=true;
    for(const c of dialog.querySelectorAll('button,textarea,select'))c.disabled=true;
    status('Sending in the side chat…');
    try{
      if(!thread){const data=await api('side-chats',{action:'create',session:origin,title:text.slice(0,100),agent,quote:pendingQuote});if(!valid(g))return;thread=data.chat;dialog.querySelector('[data-title]').textContent=thread.title;}
      if(!valid(g))return;
      if(attempt?.chat!==thread.id||attempt?.text!==text||attempt?.agent!==agent)attempt={chat:thread.id,text,agent,key:requestKey()};
      save();
      await api('side-chats',{action:'ask',chat:thread.id,text,agent,requestKey:attempt.key});
      if(!valid(g))return;
      try{localStorage.removeItem(oldKey);}catch{}
      dialog.querySelector('[name=text]').value='';attempt=null;pendingQuote=thread.quote||null;showQuote();save();status('Sent. The main conversation draft is unchanged.');await poll(g);await list(g);onSent();
    }catch(e){if(valid(g))status(e.message);}
    finally{busy=false;if(valid(g))for(const c of dialog.querySelectorAll('button,textarea,select'))c.disabled=false;}
  });
  return {open(quote=null){if(busy)return;if(dialog.open)save();clearInterval(timer);context=project();origin=session();thread=null;pendingQuote=quote;generation++;frame();if(!dialog.open)dialog.showModal();list(generation);if(quote)save();timer=setInterval(()=>poll(generation),2000);dialog.querySelector('[name=text]').focus();},reset(){save();generation++;clearInterval(timer);dialog.close();thread=null;}};
}
