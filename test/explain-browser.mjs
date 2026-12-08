// 1.160 How did we get here? in the browser (the owner, for a colleague: after a long session "you forget how you got
// to where you are" and "why it's asking the questions it's asking"), and Type my own gone from the reply buttons.
// The quiet button on a card that waits on your answer, the recap it opens above the card, and that the card and its
// replies stay as they were. Runs against browser.mjs's fixtures. POCKET_EXPLAIN_ONLY=1 runs these checks alone.
// POCKET_DESIGN_SCANNER: the impeccable detector on each scanned view; its findings are written beside the screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const OPTIONS=['Archive the old install now','Wait two weeks, then archive'];
const ITEMS=[{question:'Which Stripe key type should the portal use?',options:['Restricted key','Full secret key'],rec:0},{question:'When should I rotate the six Kinsta keys?',options:['Tonight','Tomorrow 9 AM'],rec:1}];
const BUTTON='How did we get here?';
export async function runExplainRegressions({browser,base,rows,out,conversations,received,uiModes}) {
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const row=rows.find(r=>r.state.kind==='finished'),id=row.id;
 const saved={state:row.state,seenAt:row.seenAt,mtimeMs:row.mtimeMs,messages:conversations.get(id)};
 const scan=async(name,sel)=>{const s=await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});await s.evaluate(e=>e.remove());const r=await page.evaluate(sel=>axe.run(sel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}),sel);assert.deepEqual(r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(', ')),[],name);
  if(process.env.POCKET_DESIGN_SCANNER){await page.evaluate(()=>{window.__IMPECCABLE_CONFIG__={autoScan:false};});if(!await page.evaluate(()=>Boolean(window.impeccableDetectAsync))){const t=await page.addScriptTag({path:process.env.POCKET_DESIGN_SCANNER});await t.evaluate(e=>e.remove());}fs.writeFileSync(path.join(out,'explain-'+name+'-design.json'),JSON.stringify(await page.evaluate(()=>window.impeccableDetectAsync()),null,1));}
 };
 // A conversation with some road behind it (two messages of yours, steps of work), ending on the card under test.
 const HISTORY=[{role:'user',text:'Move the SCK Docs site off Kinsta to S3 and CloudFront.'},
  {role:'assistant',blocks:[{t:'tool',name:'Bash',detail:'aws s3 sync ./docs s3://sck-docs'},{t:'tool',name:'Bash',detail:'aws cloudfront create-invalidation'},{t:'tool',name:'Read',detail:'sitemap.xml'},{t:'text',text:'All 3,114 files are on S3 and CloudFront serves them. The sitemap lists 2,584 PDFs.'}]},
  {role:'user',text:'Good. Switch DNS and tell Damon.'},
  {role:'assistant',blocks:[{t:'tool',name:'Bash',detail:'dig docs.securitycameraking.com'},{t:'text',text:'DNS points at CloudFront and Damon has the note.'}]}];
 const reply=(block,card,{history=HISTORY}={})=>{
  const at=Date.now();
  conversations.set(id,[...history,{role:'assistant',replyAt:at,blocks:[{t:'text',text:'The old Kinsta install is still running as a fallback and costs $30 a month.'},block]}]);
  row.state={kind:'input',label:'Needs your answer',card:{...card,question:card.question||''},at,confirmed:true};row.seenAt=at+1;row.mtimeMs=at;
  return at;
 };
 const choices=o=>reply({t:'choices',options:OPTIONS,rec:1},{t:'choices',options:OPTIONS,rec:1,question:'Archive the old install?'},o);
 let visit=0;
 const open=async width=>{await page.setViewport({width,height:width<900?844:900});await page.goto(base+'/?explain='+width+'-'+(++visit)+'#/chat/'+id);await page.waitForSelector('#msgs .m-asst');};
 const labels=()=>page.$$eval('[data-choices]:not([hidden]) .choice',bs=>bs.map(b=>b.textContent.trim()));
 const calls=()=>(uiModes.explainCalls||[]).length;
 const recap=()=>page.$eval('.explain-card',c=>({title:c.querySelector('.away-label span').textContent,story:[...c.querySelectorAll('.away-body ul li')].map(l=>l.textContent),heads:[...c.querySelectorAll('.explain-h')].map(h=>h.textContent),why:c.querySelector('.explain-why')?.textContent||'',
  each:[...c.querySelectorAll('.explain-each > div')].map(d=>[d.querySelector('dt').textContent,d.querySelector('dd').textContent]),source:c.querySelector('.away-source')?.textContent||'',aboveCard:c.nextElementSibling?.matches('[data-choices]:not([hidden])')}));
 const ready=()=>page.waitForSelector('.explain-card[data-status="ready"]');
 try{
  delete uiModes.explainCalls;delete uiModes.explain;delete uiModes.explainDelay;
  for(const width of [1440,390]){
   console.log('Reply buttons: no Type my own, and no recap button on one short exchange, at '+width);
   choices({history:[{role:'user',text:'Should the old install go?'}]});await open(width);await page.waitForSelector('[data-choices]:not([hidden]) .choice-rec');
   assert.deepEqual(await labels(),['Archive the old install now','Wait two weeks, then archiveRecommended'],'only the replies');
   assert.equal(await page.$('.choice-own, [data-type-answer]'),null);
   assert.ok(await page.$eval('.choice-x',b=>b.getBoundingClientRect().width>=44),'the X still dismisses');
   await page.type('#box','My own answer');assert.equal(await page.$('[data-choices]:not([hidden])'),null,'typing in the message box still takes over');
   await page.$eval('#box',b=>{b.value='';b.dispatchEvent(new Event('input',{bubbles:true}));});

   console.log('How did we get here?: one quiet button after the replies, not an answer, at '+width);
   const at=choices();await open(width);await page.waitForSelector('[data-choices]:not([hidden]) .choice-explain');
   assert.deepEqual(await labels(),['Archive the old install now','Wait two weeks, then archiveRecommended',BUTTON],'the replies stay, the button comes last');
   assert.deepEqual(await page.$eval('.choice-explain',b=>{const r=b.getBoundingClientRect(),cs=getComputedStyle(b),probe=document.createElement('i');probe.style.color=getComputedStyle(document.documentElement).getPropertyValue('--warn').trim();document.body.append(probe);const warn=getComputedStyle(probe).color;probe.remove();
    return {tall:r.height>=44,inside:r.right<=innerWidth,amber:cs.borderTopColor===warn,reply:b.hasAttribute('data-choice'),expanded:b.getAttribute('aria-expanded'),mark:Boolean(b.querySelector('svg'))};}),
    {tall:true,inside:true,amber:false,reply:false,expanded:'false',mark:true});
   assert.equal(await page.$('.explain-card'),null,'nothing until it is asked for');
   await scan('button-'+width,'[data-choices]:not([hidden])');await page.screenshot({path:path.join(out,'explain-button-'+width+'.png')});

   console.log('How did we get here?: the recap opens above the card, which keeps its replies, at '+width);
   const before=received.length,asked=calls();
   uiModes.explainDelay=400;await page.click('.choice-explain');
   await page.waitForSelector('.explain-card[data-status="loading"]');
   assert.equal(await page.$eval('.explain-card .explain-live',l=>l.getAttribute('aria-live')+'|'+l.textContent),'polite|Reading back through the conversation…');
   await ready();delete uiModes.explainDelay;
   assert.deepEqual(await recap(),{title:'How we got here',story:['You asked to move the SCK Docs site off Kinsta to S3 and CloudFront.','All 3,114 files were copied and DNS now points at CloudFront.','The old Kinsta install is still running as a fallback.'],
    heads:['Why it is asking','What each option does'],why:'Archiving the old install removes the fallback, so it wants your go-ahead.',
    each:[['Archive the old install now','About option 1.'],['Wait two weeks, then archive','About option 2.']],source:'Summary by Haiku 5.5. Read the messages for the details.',aboveCard:true});
   assert.deepEqual(uiModes.explainCalls.at(-1),{id,options:OPTIONS},'the card says what it asks; the recommended tag is not part of it');
   assert.equal(calls(),asked+1);assert.equal(received.length,before,'nothing is sent to the agent');
   assert.deepEqual(await labels(),['Archive the old install now','Wait two weeks, then archiveRecommended',BUTTON]);
   assert.equal(await page.$eval('.choice-explain',b=>b.getAttribute('aria-expanded')),'true');
   assert.ok(await page.$eval('.explain-card',c=>{const r=c.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&c.scrollWidth<=c.clientWidth+1;}),'inside the width');
   const seen=sel=>page.$eval(sel,b=>{const r=b.getBoundingClientRect(),m=document.querySelector('main.scroll').getBoundingClientRect();return r.top>=m.top&&r.bottom<=m.bottom;});
   assert.ok(await seen('.explain-card .away-label'),'the recap starts on screen');
   if(width===1440)assert.ok(await seen('[data-choices]:not([hidden]) .choice-rec'),'with room for both, the replies stay on screen under it');
   await scan('recap-'+width,'#msgs');await page.screenshot({path:path.join(out,'explain-recap-'+width+'.png')});

   console.log('How did we get here?: Hide closes it, the button brings it back without asking again, at '+width);
   await page.click('[data-explain-hide]');await page.waitForSelector('.explain-card',{hidden:true});
   assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('choice-explain')),true,'focus returns to the button');
   assert.equal(await page.$eval('.choice-explain',b=>b.getAttribute('aria-expanded')),'false');
   await page.click('.choice-explain');await ready();assert.equal(calls(),asked+1,'written once');
   await page.click('.choice-explain');await page.waitForSelector('.explain-card',{hidden:true});
   await page.click('.choice-explain');await ready();

   console.log('How did we get here?: the recap stays while you type your own answer, and a reply still sends, at '+width);
   await page.type('#box','Wait');
   assert.equal(await page.$('[data-choices]:not([hidden])'),null,'the replies make way for your words');
   assert.ok(await page.$('.explain-card[data-status="ready"]'),'the recap you are answering from stays');
   await page.$eval('#box',b=>{b.value='';b.dispatchEvent(new Event('input',{bubbles:true}));});
   await page.waitForSelector('[data-choices]:not([hidden]) .choice-explain');
   await page.click('[data-choices]:not([hidden]) .choice[data-choice="'+OPTIONS[1]+'"]');
   for(let i=0;i<80&&received.length===before;i++)await new Promise(r=>setTimeout(r,50));
   assert.equal(received.at(-1).text,OPTIONS[1]);assert.equal(received.at(-1).decisionAt,at);
   await page.waitForFunction(i=>!localStorage.getItem('pc-outbox-'+i),{},id);
  }

  console.log('How did we get here?: a recap that could not be written says so, and the button tries again');
  choices();await open(390);await page.waitForSelector('.choice-explain');
  uiModes.explain='failed';await page.click('.choice-explain');await page.waitForSelector('.explain-card[data-status="failed"]');
  assert.equal(await page.$eval('.explain-card .away-body',b=>b.textContent),'The recap could not be written. Tap How did we get here? to try again.');
  assert.deepEqual(await labels(),['Archive the old install now','Wait two weeks, then archiveRecommended',BUTTON],'the card is untouched');
  await scan('failed','#msgs');
  delete uiModes.explain;await page.click('.choice-explain');await ready();
  uiModes.explain='unavailable';choices();await open(390);await page.waitForSelector('.choice-explain');await page.click('.choice-explain');await page.waitForSelector('.explain-card[data-status="failed"]');
  assert.equal(await page.$eval('.explain-card .away-body',b=>b.textContent),'No recap: no signed-in Claude Code or Codex on this server can write summaries.');
  delete uiModes.explain;

  console.log('How did we get here?: dismissing the card takes its recap with it');
  choices();await open(390);await page.waitForSelector('.choice-explain');await page.click('.choice-explain');await ready();
  await page.click('.choice-x');await page.waitForSelector('.explain-card',{hidden:true});
  assert.equal(await page.$('[data-choices]:not([hidden])'),null);

  for(const width of [1440,390]){
   console.log('How did we get here?: on the questions card, beside Answer the questions, at '+width);
   reply({t:'questions',items:ITEMS},{t:'questions',items:ITEMS});await open(width);await page.waitForSelector('.decision-questions:not([hidden]) .choice-explain');
   assert.deepEqual(await page.$$eval('.decision-questions .qs-actions .choice',bs=>bs.map(b=>b.textContent.trim())),['Answer the questions',BUTTON]);
   await page.click('.choice-explain');await ready();
   const r=await recap();assert.deepEqual(r.heads,['Why it is asking','Why each question matters']);assert.deepEqual(r.each,[[ITEMS[0].question,'About question 1.'],[ITEMS[1].question,'About question 2.']]);
   assert.deepEqual(uiModes.explainCalls.at(-1),{id,questions:ITEMS.map(q=>q.question)});
   await scan('questions-'+width,'#msgs');await page.screenshot({path:path.join(out,'explain-questions-'+width+'.png')});
   await page.click('[data-open-questions]');await page.waitForSelector('.question-sheet .question-form');await page.keyboard.press('Escape');await page.waitForSelector('.question-sheet',{hidden:true});

   console.log('How did we get here?: on the answer card, under its box, at '+width);
   reply({t:'question',text:'What should the new bucket be called?'},{t:'question',question:'What should the new bucket be called?'});await open(width);await page.waitForSelector('.decision-ask:not([hidden]) .choice-explain');
   await page.click('.choice-explain');await ready();
   const a=await recap();assert.deepEqual(a.heads,['Why it is asking']);assert.deepEqual(a.each,[]);
   assert.deepEqual(uiModes.explainCalls.at(-1),{id,question:'What should the new bucket be called?'});
   const before=received.length;
   await page.type('.ask-input','sck-docs-archive');await page.keyboard.press('Enter');
   for(let i=0;i<80&&received.length===before;i++)await new Promise(r=>setTimeout(r,50));
   assert.equal(received.at(-1).text,'sck-docs-archive','the button is not the form\'s Send');
   await page.waitForFunction(i=>!localStorage.getItem('pc-outbox-'+i),{},id);
   if(width===390)await page.screenshot({path:path.join(out,'explain-ask-390.png')});
  }

  console.log('How did we get here?: the dark workbench');
  choices();await open(390);await page.waitForSelector('.choice-explain');
  await page.evaluate(()=>PocketTheme.setPreference('dark'));await page.waitForFunction(()=>document.documentElement.dataset.theme!=='light');
  try{await page.click('.choice-explain');await ready();await scan('recap-dark','#msgs');await page.screenshot({path:path.join(out,'explain-recap-dark-390.png')});}
  finally{await page.evaluate(()=>PocketTheme.setPreference('light'));await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');}

  assert.deepEqual(errors,[]);
 }finally{
  delete uiModes.explain;delete uiModes.explainDelay;
  row.state=saved.state;row.seenAt=saved.seenAt;row.mtimeMs=saved.mtimeMs;conversations.set(id,saved.messages);
  await context.close();
 }
}
