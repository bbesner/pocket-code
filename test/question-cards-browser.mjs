// 1.158.0 Questions as cards in the browser (the owner: "it should never be a question somewhere in the text of the
// turn with just a plain text box"). The questions card and its form, the amber reply buttons with Type my own, the
// answer card with its own box, the banner for several questions, and the recommended answer in the live agent form.
// Runs against browser.mjs's fixtures. POCKET_QUESTIONS_ONLY=1 runs these checks alone.
// POCKET_DESIGN_SCANNER: the impeccable detector on each scanned view; its findings are written beside the screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const ITEMS=[
 {question:'Which Stripe key type should the portal use?',options:['Restricted key','Full secret key'],rec:0},
 {question:'When should I rotate the six Kinsta keys?',options:['Tonight','Tomorrow 9 AM','After Damon replies'],rec:1},
 {question:'What should the new webhook be called?',options:[]},
];
export async function runQuestionCardRegressions({browser,base,rows,out,conversations,received,setQuestions,questionAnswers}) {
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const row=rows.find(r=>r.state.kind==='finished'),id=row.id;
 const saved={state:row.state,seenAt:row.seenAt,mtimeMs:row.mtimeMs,messages:conversations.get(id)};
 const scan=async(name,sel)=>{const s=await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});await s.evaluate(e=>e.remove());const r=await page.evaluate(sel=>axe.run(sel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}),sel);assert.deepEqual(r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(', ')),[],'axe '+name);
  if(process.env.POCKET_DESIGN_SCANNER){await page.evaluate(()=>{window.__IMPECCABLE_CONFIG__={autoScan:false};});if(!await page.evaluate(()=>Boolean(window.impeccableDetectAsync))){const t=await page.addScriptTag({path:process.env.POCKET_DESIGN_SCANNER});await t.evaluate(e=>e.remove());}fs.writeFileSync(path.join(out,'questions-design-'+name+'.json'),JSON.stringify(await page.evaluate(()=>window.impeccableDetectAsync({scrollOffscreen:false})),null,1));}
 };
 // The reply as the server hands it over: the text, then the card the reply ended with, stamped with the reply time.
 const reply=(block,card,{long=false}={})=>{
  const at=Date.now();
  const steps=long?Array.from({length:20},(_,i)=>({role:'assistant',blocks:[{t:'text',text:'Step '+(i+1)+': checked the deploy and the logs. Everything came back clean.'}]})):[];
  conversations.set(id,[{role:'user',text:'Merge and deploy the fix.'},...steps,{role:'assistant',replyAt:at,blocks:[{t:'text',text:'The fix is merged and live.'},block]}]);
  row.state={kind:'input',label:'Needs your answer',card:{...card,question:card.question||''},at,confirmed:true};row.seenAt=at+1;row.mtimeMs=at;
  return at;
 };
 let visit=0;
 const open=async width=>{await page.setViewport({width,height:width<900?844:900});await page.goto(base+'/?questions='+width+'-'+(++visit)+'#/chat/'+id);await page.waitForSelector('#msgs .m-asst');};
 const sent=async before=>{for(let i=0;i<80&&received.length===before;i++)await new Promise(r=>setTimeout(r,50));await page.waitForFunction(i=>!localStorage.getItem('pc-outbox-'+i),{},id);return received.at(-1);}; // the answer landed, so no draft is held back
 const amber=sel=>page.$eval(sel,el=>{const probe=document.createElement('i');probe.style.color=getComputedStyle(document.documentElement).getPropertyValue('--warn').trim();document.body.append(probe);const warn=getComputedStyle(probe).color;probe.remove();return getComputedStyle(el).borderTopColor===warn;});
 try{
  for(const width of [1440,390]){
   console.log('Questions card: several questions under the reply, on the amber card, at '+width);
   const at=reply({t:'questions',items:ITEMS},{t:'questions',items:ITEMS});await open(width);
   await page.waitForSelector('.decision-questions:not([hidden])');
   assert.deepEqual(await page.$eval('.decision-questions',c=>({title:c.querySelector('.qs-title').textContent,list:[...c.querySelectorAll('.qs-list li')].map(l=>l.textContent),button:c.querySelector('[data-open-questions]').textContent})),
    {title:'3 questions for you',list:ITEMS.map(q=>q.question),button:'Answer the questions'});
   assert.ok(await amber('.decision-questions'),'the card is on the Needs your answer colour');
   await scan('card-'+width,'.decision-questions');await page.screenshot({path:path.join(out,'questions-card-'+width+'.png')});

   console.log('Questions card: the form, each recommended answer tagged and chosen, a box for your own at '+width);
   await page.click('[data-open-questions]');await page.waitForSelector('.question-sheet .question-form');
   assert.deepEqual(await page.$$eval('.question-sheet fieldset',fs=>fs.map(f=>({q:f.querySelector('legend').textContent,options:[...f.querySelectorAll('.question-option')].map(o=>({text:o.querySelector('span').firstChild.textContent,checked:o.querySelector('input').checked,tag:o.querySelector('.question-rec')?.textContent||''})),own:f.querySelector('.question-custom').firstChild.textContent}))),[
    {q:ITEMS[0].question,options:[{text:'Restricted key',checked:true,tag:'Recommended'},{text:'Full secret key',checked:false,tag:''}],own:'Or write an answer'},
    {q:ITEMS[1].question,options:[{text:'Tonight',checked:false,tag:''},{text:'Tomorrow 9 AM',checked:true,tag:'Recommended'},{text:'After Damon replies',checked:false,tag:''}],own:'Or write an answer'},
    {q:ITEMS[2].question,options:[],own:'Your answer'},
   ]);
   await scan('form-'+width,'.question-sheet');await page.screenshot({path:path.join(out,'questions-form-'+width+'.png')});
   console.log('Questions card: every question needs an answer; your own words replace the pick at '+width);
   const before=received.length;
   await page.click('.question-sheet [type=submit]');
   assert.equal(await page.$eval('.question-sheet .question-error',e=>e.textContent),'Answer each question before sending.');
   assert.equal(await page.evaluate(()=>document.activeElement?.dataset.answer),'2','the empty answer box gets the focus');
   assert.equal(received.length,before,'nothing sent');
   await page.type('[data-answer="2"]','trafficpro-stripe');
   await page.type('[data-answer="1"]','Sunday night');
   assert.equal(await page.$('[name="q1"]:checked'),null,'typing your own answer clears the pick');
   await page.click('.question-sheet [type=submit]');await page.waitForSelector('.question-sheet',{hidden:true});
   const m=await sent(before);
   assert.equal(m.text,'Which Stripe key type should the portal use?\nAnswer: Restricted key\n\nWhen should I rotate the six Kinsta keys?\nAnswer: Sunday night\n\nWhat should the new webhook be called?\nAnswer: trafficpro-stripe');
   assert.equal(m.decisionAt,at,'sent as the answer to this reply');
  }

  console.log('Questions card: scrolled up, the banner names the questions and Answer opens the form');
  reply({t:'questions',items:ITEMS},{t:'questions',items:ITEMS},{long:true});await open(390);await page.waitForSelector('.decision-questions:not([hidden])');
  await page.$eval('main.scroll',s=>{s.scrollTop=0;s.dispatchEvent(new Event('scroll'));});await page.waitForSelector('#decision-open:not([hidden])');
  assert.deepEqual(await page.$eval('#decision-open',b=>[b.querySelector('.wb-title').textContent,b.querySelector('.wb-note').textContent,b.querySelector('.wb-cta').textContent]),['3 questions for you','Answer them in one form.','Answer']);
  await page.click('#decision-open .wb-cta');await page.waitForSelector('.question-sheet .question-form');
  await page.keyboard.press('Escape');await page.waitForSelector('.question-sheet',{hidden:true});

  for(const width of [1440,390]){
   console.log('Reply buttons: amber, the pick filled, and Type my own at '+width);
   const options=['Deploy now','Wait until morning'];
   reply({t:'choices',options,rec:0},{t:'choices',options,rec:0,question:'Shall I deploy now?'});await open(width);
   await page.waitForSelector('[data-choices]:not([hidden]) .choice-rec');
   assert.ok(await amber('[data-choices]:not([hidden])'));assert.ok(await amber('[data-choices]:not([hidden]) .choice[data-choice]:not(.choice-rec)'));
   assert.deepEqual(await page.$$eval('[data-choices]:not([hidden]) .choice',bs=>bs.map(b=>b.textContent)),['Deploy nowRecommended','Wait until morning','Type my own']);
   await scan('choices-'+width,'[data-choices]:not([hidden])');await page.screenshot({path:path.join(out,'questions-choices-'+width+'.png')});
   const before=received.length;
   await page.click('.choice-own');
   assert.equal(await page.evaluate(()=>document.activeElement?.id),'box','Type my own goes to the message box');
   await new Promise(r=>setTimeout(r,200));assert.equal(received.length,before,'and sends nothing');
  }

  for(const width of [1440,390]){
   console.log('Answer card: a question only your words answer has its own box at '+width);
   const at=reply({t:'question',text:'What should the new webhook be called?'},{t:'question',question:'What should the new webhook be called?'});await open(width);
   await page.waitForSelector('.decision-ask:not([hidden])');
   assert.deepEqual(await page.$eval('.decision-ask',c=>({label:c.querySelector('label').textContent,q:c.querySelector('.ask-q').textContent,send:c.querySelector('[type=submit]').textContent,named:c.querySelector('.ask-input').getAttribute('aria-describedby')===c.querySelector('.ask-q').id})),
    {label:'Your answer',q:'What should the new webhook be called?',send:'Send',named:true});
   assert.ok(await amber('.decision-ask'));
   await scan('ask-'+width,'.decision-ask');await page.screenshot({path:path.join(out,'questions-ask-'+width+'.png')});
   const before=received.length;
   await page.click('.decision-ask [type=submit]');await new Promise(r=>setTimeout(r,200));
   assert.equal(received.length,before,'an empty answer sends nothing');
   assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('ask-input')),true);
   await page.type('.ask-input','trafficpro-stripe');await page.keyboard.press('Enter');
   const m=await sent(before);assert.equal(m.text,'trafficpro-stripe');assert.equal(m.decisionAt,at);
  }

  console.log('Question cards: the dark workbench');
  reply({t:'questions',items:ITEMS},{t:'questions',items:ITEMS});await open(390);await page.waitForSelector('.decision-questions:not([hidden])');
  await page.evaluate(()=>PocketTheme.setPreference('dark'));await page.waitForFunction(()=>document.documentElement.dataset.theme!=='light');
  try{
   assert.ok(await amber('.decision-questions'));
   await scan('card-dark','.decision-questions');await page.screenshot({path:path.join(out,'questions-card-dark-390.png')});
   await page.click('[data-open-questions]');await page.waitForSelector('.question-sheet .question-form');
   await scan('form-dark','.question-sheet');await page.screenshot({path:path.join(out,'questions-form-dark-390.png')});
   await page.keyboard.press('Escape');await page.waitForSelector('.question-sheet',{hidden:true});
   const options=['Deploy now','Wait until morning'];
   reply({t:'choices',options,rec:0},{t:'choices',options,rec:0,question:'Shall I deploy now?'});await open(390);await page.waitForSelector('[data-choices]:not([hidden]) .choice-rec');
   await scan('choices-dark','[data-choices]:not([hidden])');await page.screenshot({path:path.join(out,'questions-choices-dark-390.png')});
   reply({t:'question',text:'What should the new webhook be called?'},{t:'question',question:'What should the new webhook be called?'});await open(390);await page.waitForSelector('.decision-ask:not([hidden])');
   await scan('ask-dark','.decision-ask');await page.screenshot({path:path.join(out,'questions-ask-dark-390.png')});
  }finally{await page.evaluate(()=>PocketTheme.setPreference('light'));await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');}

  if(setQuestions){
   console.log('Live agent questions: the recommended answer is tagged and chosen, in the banner and the form');
   const live=rows.find(r=>r.id.startsWith('cx:'))||rows[1];const was=live.state;
   setQuestions([{id:'request-1',blocking:true,questions:[{id:'format',header:'Format',question:'Which format should the report use?',options:[{label:'CSV',description:'For spreadsheets'},{label:'PDF (Recommended)',description:'For reading'}]}]}]);
   live.state={kind:'input',label:'Needs your answer',questions:1};
   try{
    await page.setViewport({width:390,height:844});await page.goto(base+'/?questions=live-'+(++visit)+'#/chat/'+live.id);await page.waitForSelector('#questions-open .wb-act');
    assert.deepEqual(await page.$$eval('#questions-open .wb-act',bs=>bs.map(b=>[b.textContent,b.classList.contains('wb-allow')])),[['CSV',false],['PDF',true]]);
    await page.click('#questions-open .wb-cta');await page.waitForSelector('.question-form');
    assert.deepEqual(await page.$$eval('.question-option',os=>os.map(o=>[o.querySelector('span').firstChild.textContent,o.querySelector('input').checked,o.querySelector('.question-rec')?.textContent||''])),[['CSV',false,''],['PDF',true,'Recommended']]);
    await page.click('.question-form [type=submit]');await page.waitForSelector('.question-sheet',{hidden:true});
    assert.deepEqual(questionAnswers(),{format:['PDF (Recommended)']},'the agent gets its own label back');
   }finally{live.state=was;setQuestions([]);}
  }

  assert.deepEqual(errors,[]);
 } finally {
  row.state=saved.state;row.mtimeMs=saved.mtimeMs;if(saved.seenAt)row.seenAt=saved.seenAt;else delete row.seenAt;conversations.set(id,saved.messages);
  await context.close();
 }
}
