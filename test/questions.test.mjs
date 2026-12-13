// The question wizard (an agent's structured questions to the user) and "Retry with model".
// Everything runs on throwaway databases in the system temp folder with fake agents; no CLI is launched.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {openStore} from '../src/core/storage.mjs';
import {runTask} from '../src/workflows/handoff.mjs';
import {createQueue} from '../src/workflows/queue.mjs';
import {launchArgs} from '../src/agents/agents.mjs';
import {routes} from '../public/routes.js';
import {readQuestions,questionsEnabled} from '../src/workflows/questions.mjs';

const team=routes.team.stages;
const at=name=>team.findIndex(s=>s.stage===name);
const block=(questions,before='I need one decision first.')=>before+'\n\n```relay-questions\n'+JSON.stringify({questions})+'\n```';
const style=[{id:'style',text:'Which art style should the menu use?',type:'choice',options:['Pixel art','Flat vector']}];
const proposal='## Approach\nCompact strip.\n## Steps\n1. Layout';
const challenge='## Review\nChecked public/app.js.\n## Objections\nNone';
const decision='## Chosen approach\nCompact strip.\n## Alternatives considered\nFull redesign.\n## Objections and resolutions\nNone raised.\n## Remaining uncertainty\nNone.\n## Next action\nEdit public/app.js.\n## Acceptance checks\nnpm test passes.';
const verified='## Findings\nNone\n## Checks\nnpm test confirmed.\n## Verdict\nPass';
const smooth={Propose:proposal,Challenge:challenge,Decide:decision,Build:'Built it.',Verify:verified};

function fixture(t,{questions=true,attached=false}={}){
  const dir=mkdtempSync(path.join(os.tmpdir(),'relay-questions-'));
  let db=openStore(dir,dir);
  const project=db.defaultProject.id;
  const enable=on=>db.saveSettings({...db.settings(),askQuestions:on});
  enable(questions);
  let session=null,native=null;
  if(attached){
    session=db.attachClaude(project,{sourceId:randomUUID(),sourceFolder:'old-folder',archive:path.join(dir,'fake.jsonl'),size:10,title:'Saved context'},randomUUID());
    native=db.claudeSession(session).native_id;
  }
  t.after(()=>{db.close();assert.equal(path.dirname(dir),os.tmpdir());rmSync(dir,{force:true,recursive:true});});
  return {project,enable,get db(){return db;},get session(){return session;},
    restart(){db.close();db=openStore(dir,dir);},
    add(text,options={}){
      const result=db.enqueue({requestKey:randomUUID(),projectId:project,sessionId:session??undefined,text,mode:'team',access:'project',settings:db.settings(),...options});
      session??=result.session;return result;
    },
    // answer(call) gets {agent,stage,prompt,model,continuation,job} and returns the agent's reply.
    run(answer){
      const queue=createQueue(db,job=>runTask(db,job,new Proxy({},{get:()=>async call=>{
        if(attached&&call.agent==='claude')call.onSession(native);
        const stages=routes[job.mode].stages;
        return answer({...call,stage:stages[job.step].stage,job});
      }})));
      return queue.drain();
    },
    latest(){return db.tasks(session).at(-1);},
    open(){return db.questionsFor(session).find(q=>q.open);}
  };
}

test('question blocks are read only at the end of a reply, and broken ones say why',()=>{
  const ok=readQuestions(block(style));
  assert.equal(ok.found,true);
  assert.equal(ok.body,'I need one decision first.');
  assert.deepEqual(ok.questions.map(q=>[q.id,q.type,q.required,q.allowOther,q.options.length]),[['style','choice',true,true,2]]);
  assert.equal(readQuestions(block(style)+'\nMore text after it.').found,false);
  assert.match(readQuestions('Text\n```relay-questions\n{not json\n```').problem,/not valid JSON/);
  assert.match(readQuestions(block([{text:'Pick',type:'choice',options:['Only one']}])).problem,/two options/);
  assert.match(readQuestions(block([])).problem,/no "questions"/);
  assert.equal(questionsEnabled({}),false);
  assert.equal(questionsEnabled({askQuestions:true}),true);
});

test('a planning stage asks, keeps a draft across restart, and continues the same stage once without a fresh decision',async t=>{
  const f=fixture(t);
  const {task}=f.add('Restyle the menu');
  const calls=[];
  let asked=false;
  await f.run(call=>{
    calls.push(call);
    if(call.stage==='Propose'&&!asked){asked=true;assert.match(call.prompt,/```relay-questions/);return block(style);}
    return smooth[call.stage]??'?';
  });
  assert.equal(f.latest().state,'asking');
  assert.equal(calls.length,1);
  const req=f.open();
  assert.equal(req.agent,'codex');assert.equal(req.step,at('Propose'));
  // The asking turn keeps its text, marked "asked", with the questions written out.
  const askedMessage=f.db.messages(f.session).find(m=>m.id===req.message);
  assert.equal(askedMessage.state,'asked');
  assert.match(askedMessage.text,/Which art style/);
  // Recovery actions are refused while answers are pending.
  assert.throws(()=>f.db.enqueueRecovery(f.project,task,'retry'),/waiting for your answers/);

  f.db.saveQuestionDraft(f.project,req.request,{answers:{style:{values:['Pixel art'],text:''}},step:1});
  f.restart();
  assert.deepEqual(f.open().draft,{answers:{style:{values:['Pixel art'],text:''}},step:1});

  // Required answers are enforced on send (Skip is the way out; see below).
  assert.throws(()=>f.db.answerQuestions(f.project,req.request,{answers:{}}),/before sending/);
  const sent=f.db.answerQuestions(f.project,req.request,{answers:{style:{values:['Pixel art'],text:''}}});
  const again=f.db.answerQuestions(f.project,req.request,{answers:{style:{values:['Pixel art'],text:''}}});
  assert.equal(again.duplicate,true);assert.equal(again.task,sent.task);
  assert.throws(()=>f.db.answerQuestions(f.project,req.request,{answers:{style:{values:['Flat vector'],text:''}}}),/already answered/);
  assert.throws(()=>f.db.answerQuestions(f.project,req.request,{skip:true}),/already answered/);

  calls.length=0;
  await f.run(call=>{calls.push(call);return smooth[call.stage]??'?';});
  // The same stage continues, then the rest of the task, each once; the answers are not new direction.
  assert.deepEqual(calls.map(c=>c.stage),['Propose','Challenge','Decide','Build','Verify']);
  assert.match(calls[0].prompt,/You asked the user questions at this stage \(Propose\)/);
  assert.match(calls[0].prompt,/Answer: Pixel art/);
  assert.match(calls[0].prompt,/You have already asked the user questions at this stage/);
  assert.doesNotMatch(calls[3].prompt,/added direction after the previous decision/);
  assert.equal(f.latest().state,'done');
  assert.equal(f.db.tasks(f.session).filter(x=>x.kind==='answer').length,1);
  // One user request plus one answer message.
  assert.equal(f.db.messages(f.session).filter(m=>m.author==='user').length,2);
});

test('answers to questions at Build do not reopen the decision, and a second round pauses',async t=>{
  const f=fixture(t);
  f.add('Restyle the menu');
  await f.run(call=>call.stage==='Build'?block(style):smooth[call.stage]);
  assert.equal(f.latest().state,'asking');
  f.db.answerQuestions(f.project,f.open().request,{answers:{style:{values:['Flat vector'],text:''}}});
  const calls=[];
  // Asks again in the same stage: no second form, the task pauses for direction.
  await f.run(call=>{calls.push(call);return call.stage==='Build'?block(style,'Still unsure.'):smooth[call.stage];});
  assert.deepEqual(calls.map(c=>c.stage),['Build']);
  assert.equal(f.latest().state,'paused');
  assert.match(f.latest().note,/asked for more clarification after its question round at Build/);
  assert.equal(f.open(),undefined);
  assert.equal(f.db.questionsFor(f.session).length,1);
});

test('Skip works even when every question is required, and never invents answers',async t=>{
  const f=fixture(t);
  f.add('Restyle the menu');
  await f.run(call=>call.stage==='Propose'?block(style):smooth[call.stage]);
  const req=f.open();
  assert.equal(req.questions[0].required,true);
  const skipped=f.db.answerQuestions(f.project,req.request,{skip:true});
  assert.equal(f.db.answerQuestions(f.project,req.request,{skip:true}).duplicate,true);
  const answer=f.db.messages(f.session).find(m=>m.id===skipped.message);
  assert.match(answer.text,/not answering Codex’s questions/);
  assert.doesNotMatch(answer.text,/Pixel art|Flat vector/);
  const calls=[];
  await f.run(call=>{calls.push(call);return smooth[call.stage];});
  assert.equal(calls[0].stage,'Propose');
  assert.equal(f.latest().state,'done');
});

test('with questions turned off nobody is invited to ask, and a question block pauses instead of asking or failing',async t=>{
  const f=fixture(t,{questions:false});
  f.add('Restyle the menu');
  const calls=[];
  await f.run(call=>{calls.push(call);return call.stage==='Propose'?block(style):smooth[call.stage];});
  assert.doesNotMatch(calls[0].prompt,/relay-questions/);
  assert.equal(calls.length,1);
  assert.equal(f.latest().state,'paused');
  assert.match(f.latest().note,/questions are turned off in Relay/);
  assert.equal(f.open(),undefined);
  // Paused tasks take direction and resume as usual.
  f.db.addDirection(f.project,f.session,f.latest().id,'Use pixel art.');
  f.db.enqueueRecovery(f.project,f.latest().id,'resume');
  calls.length=0;
  await f.run(call=>{calls.push(call);return smooth[call.stage];});
  assert.equal(calls[0].stage,'Propose');
  assert.match(calls[0].prompt,/Use pixel art/);
  assert.equal(f.latest().state,'done');
});

test('a saved Claude session told about questions earlier is told they are off, and its block still pauses',async t=>{
  const f=fixture(t,{attached:true});
  f.add('Restyle the menu',{mode:'claude'});
  await f.run(call=>{assert.match(call.prompt,/```relay-questions/);return 'Answered.';});
  assert.equal(f.db.claudeSession(f.session).protocol,1);
  f.enable(false);
  f.add('Now the settings page',{mode:'claude'});
  const calls=[];
  await f.run(call=>{calls.push(call);return block(style);});
  assert.match(calls[0].prompt,/Relay has turned structured questions off/);
  assert.doesNotMatch(calls[0].prompt,/Question types are/);
  assert.equal(f.latest().state,'paused');
  assert.equal(f.open(),undefined);
});

test('an attached Claude session that asks moves its cursor past the asking turn, and answers reach it once',async t=>{
  const f=fixture(t,{attached:true});
  f.add('Restyle the menu',{mode:'claude'});
  await f.run(()=>block(style));
  const req=f.open(),cursor=f.db.claudeSession(f.session).cursor;
  assert.equal(cursor,req.message);
  f.db.answerQuestions(f.project,req.request,{answers:{style:{values:['Pixel art'],text:''}}});
  const calls=[];
  await f.run(call=>{calls.push(call);return 'Done with pixel art.';});
  assert.equal(calls.length,1);
  assert.equal(calls[0].continuation.cursor,cursor);
  assert.match(calls[0].prompt,/Answer: Pixel art/);
  // The asking turn is not replayed as conversation history; only the recovery note quotes it once.
  assert.equal(calls[0].prompt.split('I need one decision first').length-1,1);
  assert.equal(f.latest().state,'done');
});

test('Retry with model runs the next attempt on the chosen model; plain retry keeps the original',async t=>{
  const f=fixture(t);
  const {task}=f.add('Restyle the menu',{settings:{...f.db.settings(),claudeModel:'fable',codexModel:'chosen-codex'}});
  // Settings change after submission: only new tasks use them.
  f.db.saveSettings({...f.db.settings(),claudeModel:'opus'});
  const limited=()=>Object.assign(Error('Claude usage limit reached'),{providerLimit:{detectedAt:Date.now(),resetAt:null,reason:'limit'}});
  await f.run(call=>{if(call.stage==='Challenge')throw limited();return smooth[call.stage];});
  assert.equal(f.latest().state,'error');
  assert.equal(f.db.providerLimits().claude.model,'fable');

  const plain=f.db.enqueueRecovery(f.project,task,'retry');
  assert.equal(plain.model,undefined);
  const seen=[];
  await f.run(call=>{seen.push([call.stage,call.model]);if(call.stage==='Challenge')throw limited();return smooth[call.stage];});
  assert.deepEqual(seen,[['Challenge','fable']]);

  assert.throws(()=>f.db.enqueueRecovery(f.project,f.latest().id,'retry',null,42),/model name/);
  const switched=f.db.enqueueRecovery(f.project,f.latest().id,'retry',null,'opus');
  assert.deepEqual(switched.model,{agent:'claude',model:'opus'});
  assert.equal(f.latest().claudeModel,'opus');
  assert.equal(f.latest().codexModel,'chosen-codex');
  seen.length=0;
  await f.run(call=>{seen.push([call.stage,call.model]);return smooth[call.stage];});
  // The recovered task keeps the override for later Claude stages; Codex keeps its own model.
  assert.deepEqual(seen,[['Challenge','opus'],['Decide','chosen-codex'],['Build','opus'],['Verify','chosen-codex']]);
  assert.equal(f.latest().state,'done');
  // A successful run clears the recorded limit.
  assert.equal(f.db.providerLimits().claude,undefined);
});

test('an attached Claude session resumes on the new model, and answering can switch model too',async t=>{
  const f=fixture(t,{attached:true});
  f.add('Restyle the menu',{mode:'claude',settings:{...f.db.settings(),claudeModel:'fable'}});
  await f.run(()=>{throw Object.assign(Error('usage limit reached'),{providerLimit:{detectedAt:Date.now(),resetAt:null,reason:'limit'}});});
  assert.equal(f.latest().state,'error');
  f.db.enqueueRecovery(f.project,f.latest().id,'retry',null,'opus');
  const calls=[];
  await f.run(call=>{calls.push(call);return block(style);});
  assert.equal(calls[0].model,'opus');
  const args=launchArgs('claude','project',calls[0].model,[],calls[0].continuation);
  assert.equal(args[args.indexOf('--resume')+1],calls[0].continuation.native_id);
  assert.equal(args[args.indexOf('--model')+1],'opus');
  assert.equal(f.latest().state,'asking');
  // The answer form's model choice applies to the continued turn only through the explicit option.
  const req=f.open();
  f.db.answerQuestions(f.project,req.request,{answers:{style:{values:['Pixel art'],text:''}},model:'sonnet'});
  // A duplicate send with a different model neither launches again nor changes the accepted choice.
  assert.equal(f.db.answerQuestions(f.project,req.request,{answers:{style:{values:['Pixel art'],text:''}},model:'haiku'}).duplicate,true);
  calls.length=0;
  await f.run(call=>{calls.push(call);return 'Done.';});
  assert.deepEqual(calls.map(c=>c.model),['sonnet']);
  assert.equal(f.latest().claudeModel,'sonnet');
});
