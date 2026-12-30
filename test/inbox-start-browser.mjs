// 1.190 The Inbox entry's sheet says what the mail asks and starts the conversation itself.
// The row shows the watcher's own summary (ask) and the story's deadline. The sheet leads with the summary and the
// suggested next step, takes an instruction, offers the agent's models and the effort, and Start sends the same request
// New conversation sends: once, with the start link's id, and kept in the draft's outbox until the server answers.
// More options opens the draft with the instruction and the picks carried over.
// Runs against browser.mjs's fixtures. POCKET_INBOX_START_ONLY=1 runs these checks alone.
// POCKET_DESIGN_DETECT=<path to the impeccable launcher>: its detector reads each scanned view as rendered, through
// the test browser's DevTools port, and the findings are written beside the screenshots.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const NEW_ID='66666666-6666-4666-8666-666666666666'; // the fixture's id for a conversation /api/new starts
const BRIEF='Elmstead: Robin asks that nobody be dispatched. Reach Jordan before 9 a.m.'; // the fixture's briefing for any start link
const ASK='Dana at Harbor HOA sent the revised gate proposal at $18,400 and asks whether the install can start the week of January 11. The board votes Thursday and wants a yes or no before then.';
const NEXT='Check the install calendar for the week of January 11, then reply to Dana with a yes or a counter date.';
const NOTE='Draft a reply to Dana: yes to the week of January 11, crew arrives Monday at 8.';
export async function runInboxStartRegressions({browser,base,rows,out,settings,received,inboxStore,conversations,failNextNew}) {
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const until=async(fn,what,tries=120)=>{for(let i=0;i<tries&&!await fn();i++)await new Promise(r=>setTimeout(r,50));assert.ok(await fn(),what);};
 const settle=()=>page.waitForFunction(()=>[...document.querySelectorAll('.sheet')].every(e=>e.getAnimations({subtree:true}).every(a=>a.playState==='finished')));
 const detect=async name=>{ // the page as it stands: never navigated or resized by the detector
  if(!process.env.POCKET_DESIGN_DETECT)return;
  const port=new URL(browser.wsEndpoint()).port,mark=new URL(page.url()).search.slice(1);
  const got=await new Promise(done=>execFile(process.env.POCKET_DESIGN_DETECT,['detect','--cdp',port,'--target',mark,'--json'],{cwd:path.resolve(import.meta.dirname,'..'),maxBuffer:1<<26,timeout:120000},(err,stdout,stderr)=>done({code:err?err.code:0,stdout,stderr})));
  fs.writeFileSync(path.join(out,'inbox-start-design-'+name+'.json'),got.stdout||JSON.stringify({error:got.stderr,code:got.code}));
 };
 const scan=async(name,sel='.sheet')=>{await settle();const s=await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});await s.evaluate(e=>e.remove());
  const r=await page.evaluate(sel=>axe.run(sel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','best-practice']}}),sel);
  assert.deepEqual(r.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],name);await page.screenshot({path:path.join(out,'inbox-start-'+name+'.png')});await detect(name);};
 const theme=async mode=>{await page.evaluate(m=>PocketTheme.setPreference(m),mode);await page.waitForFunction(m=>(document.documentElement.dataset.theme==='light')===(m==='light'),{},mode);};
 let visit=0;const openInbox=async width=>{await page.setViewport({width,height:width<900?844:900});await page.goto(base+'/?start='+width+'-'+(++visit)+'#/inbox');await page.waitForSelector('.inbox-view .inbox-item');};
 const openSheet=async id=>{await page.click(`.inbox-view [data-item="${id}"] .row[data-inbox-open]`);await page.waitForSelector('.inbox-sheet');await settle();};
 const closeSheet=async()=>{await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.inbox-sheet'));};
 const forget=()=>{for(let i=rows.length-1;i>=0;i--)if(rows[i].id===NEW_ID)rows.splice(i,1);conversations.delete(NEW_ID);}; // the fixture gives every started conversation one id
 const sheet=()=>page.$eval('.inbox-sheet',s=>{const q=x=>s.querySelector(x),m=q('[data-model]'),e=q('[data-effort]'),b=q('.inbox-start');
  return {ask:q('.inbox-ask')?.textContent||'',next:q('.inbox-next')?.textContent||'',due:q('.task-facts .due-label')?.textContent||'',start:b?!b.hidden:null,button:q('[data-start]')?.textContent||'',
   groups:m?[...m.querySelectorAll('optgroup')].map(g=>g.label):[],model:m?.value||'',models:m?[...m.options].map(o=>o.value):[],effort:e?.value||'',efforts:e?[...e.options].map(o=>o.value):[],effortShown:e?!e.closest('label').hidden:false,
   note:q('[data-note]')?.value??null,full:q('details.inbox-full')?{open:q('details.inbox-full').open,html:q('details.inbox-full .inbox-body').innerHTML}:null,body:Boolean(q(':scope > .task-summary.inbox-body')),go:Boolean(q('[data-go]')),
   opts:[...s.querySelectorAll('.opt:not([hidden])')].map(o=>o.querySelector('span').firstChild.textContent)};});
 const prevInbox=settings.inbox,prevGuard=settings.secretGuard;
 try{
  settings.inbox=true;
  await fetch(base+'/api/inbox/reset');inboxStore.entries.length=0;
  const soon=new Date(Date.now()+2*86400000);soon.setHours(17,0,0,0);
  const add=(o)=>inboxStore.add({kind:'alert',source:'inbox-monitor',...o},{actor:'cli'});
  const old=add({title:'Birchwood alarm timer tests',text:'Ten missed tests since October 13. The panel logged no signal on each. [Latest](msg:19f0aa01b2c3d4f4)',story:'birchwood-late-alarm-test',url:'/#/start/0123456789d2'});
  const had=add({title:'Elmstead dispatch conflict',text:'Robin says the visit was supposed to be last night. [Call transcript](msg:19f0aa01b2c3d4f1)',ask:'Robin at Elmstead says the visit was meant for last night and asks that nobody be sent this morning, while the 8:03 notice has Jordan on the way.',next:'Call Jordan before 9 and confirm with Robin which visit stands.',story:'elmstead-dispatch',url:'/#/start/0123456789d3'});
  inboxStore.linkStart('0123456789d3',rows.find(r=>r.state.kind==='finished').id);
  const a=add({priority:'high',title:'Harbor HOA: gate proposal needs an answer',text:'Dana sent the revised proposal for the north gate: $18,400 with the keypad upgrade, and asks whether the install can start the week of January 11. [Dana](msg:19f0aa01b2c3d4a1)\n\nThe board votes Thursday and wants a yes or no before then. The earlier quote was $16,900 without the keypad.',ask:ASK,next:NEXT,due:soon.toISOString(),story:'harbor-hoa-gate-proposal',url:'/#/start/0123456789d1',gmail:'https://mail.google.com/mail/u/0/#all/19f0aa01b2c3d4a1'});
  assert.deepEqual([a.ask,a.next,Boolean(a.due),old.ask],[ASK,NEXT,true,''],'the store keeps what the watcher sent, and an entry from before has none');

  console.log('Inbox start: the row says what the mail asks and when it is due');
  await openInbox(1280);await theme('dark');
  const rowOf=id=>page.$eval(`.inbox-view [data-item="${id}"]`,r=>({text:r.querySelector('.inbox-text')?.textContent||'',due:r.querySelector('.session-status .due-label')?.textContent||''}));
  assert.deepEqual(await rowOf(a.id),{text:ASK,due:'Due '+soon.toLocaleDateString('en-US',{month:'short',day:'numeric'})});
  assert.deepEqual(await rowOf(old.id),{text:'Ten missed tests since October 13.',due:''},'an entry without a summary keeps its first sentence');
  await scan('list-1280','#inbox-main');

  console.log('Inbox start: the sheet leads with the summary and the next step, then the start');
  await openSheet(a.id);
  let s=await sheet();
  assert.equal(s.ask,ASK);assert.equal(s.next,'Suggested next step'+NEXT);assert.match(s.due,/^Due \w{3}, \w{3} \d{1,2}, 5:00\sPM$/u);
  assert.deepEqual([s.start,s.button,s.note,s.go,s.body],[true,'Start conversation','',false,false]);
  assert.deepEqual(s.groups,['Claude Code','Codex'],'the agents this server offers');
  assert.equal(s.model,'claude|default','the link names Claude, and New is on its default');
  assert.ok(s.models.includes('claude|claude-opus-5-5[1m]')&&s.models.includes('codex|gpt-6-astra'));
  assert.deepEqual([s.effortShown,s.effort,s.efforts.includes('ultra')],[true,'default',false]);
  assert.equal(s.full.open,false,'the whole alert waits behind Full alert');assert.match(s.full.html,/<a href="https:\/\/mail\.google\.com\/mail\/u\/0\/#all\/19f0aa01b2c3d4a1"/);
  assert.deepEqual(s.opts,['Open in Gmail','Resolved','Not useful','Dismiss']);
  assert.equal(await page.evaluate(()=>document.activeElement?.matches('.sheet-close')),true,'the instruction box waits for a tap, so a phone keeps its keyboard down');
  await scan('sheet-1280');
  await theme('light');await scan('sheet-1280-light');await theme('dark');

  console.log('Inbox start: the model list follows the agent, the effort list follows the model, and both stay with the entry');
  await page.type('.inbox-sheet [data-note]',NOTE);
  await page.select('.inbox-sheet [data-model]','codex|gpt-6-sol');
  assert.ok((await sheet()).efforts.includes('ultra'),'GPT-6 Sol takes Ultra');
  await page.select('.inbox-sheet [data-effort]','ultra');
  await page.select('.inbox-sheet [data-model]','codex|gpt-6-astra');
  s=await sheet();assert.deepEqual([s.efforts.includes('ultra'),s.effort],[false,'default'],'a level the model does not take goes back to Default');
  await page.select('.inbox-sheet [data-effort]','high');
  await openInbox(1280);await openSheet(a.id);
  s=await sheet();assert.deepEqual([s.note,s.model,s.effort],[NOTE,'codex|gpt-6-astra','high'],'reopened: the instruction and the picks are as they were left');
  await scan('sheet-filled-1280');

  console.log('Inbox start: Start sends one request with the briefing, the instruction and the picks, and opens the conversation');
  let n=received.length;
  await page.$eval('.inbox-sheet [data-start]',b=>{b.click();b.click();}); // a double tap
  await page.waitForFunction(id=>location.hash==='#/chat/'+id,{},NEW_ID);
  await new Promise(r=>setTimeout(r,300));
  const sent=received.slice(n).filter(b=>b.start==='0123456789d1');
  assert.equal(sent.length,1,'one tap or two, one request');
  const b=sent[0];
  assert.deepEqual([b.provider,b.model,b.effort,b.cwd,b.executionMode,b.approvalMode,typeof b.clientMessageId],['codex','gpt-6-astra','high','/workspaces/warehouse','work','review','string']);
  assert.ok(b.text.startsWith(BRIEF+'\n\nMy instruction, typed when I started this conversation:\n'+NOTE+'\n\n'),'the briefing, then the instruction');
  assert.match(b.text,/Keep that check short.*then carry out the instruction in the same reply\./);assert.match(b.text,/approves nothing by itself/);
  assert.deepEqual(await page.evaluate(()=>['pc-outbox-new-s-0123456789d1','pc-inbox-carry-0123456789d1','pc-draft-new-s-0123456789d1'].map(k=>localStorage.getItem(k))),[null,null,null],'nothing of the start is left behind');
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('pc-recent-picks'))[0]),{provider:'codex',model:'gpt-6-astra',effort:'high'},'the setup is in Recent');
  assert.equal(inboxStore.get(a.id).sessions.at(-1).id,NEW_ID,'the entry shows the conversation');

  console.log('Inbox start: with a conversation already, the sheet leads with it and another start is one tap further');
  await openInbox(1280);await openSheet(had.id);
  s=await sheet();
  assert.deepEqual(s.opts.slice(0,3),['Open the conversation','New conversation, hand-off from the last one','Start another conversation']);
  assert.deepEqual([s.start,s.button],[false,'Start another conversation']);
  assert.equal(await page.$eval('.inbox-sheet [data-another]',x=>x.getAttribute('aria-expanded')+'|'+x.getAttribute('aria-controls')),'false|inbox-start');
  await page.click('.inbox-sheet [data-another]');
  s=await sheet();assert.equal(s.start,true);assert.ok(!s.opts.includes('Start another conversation'));
  assert.equal(await page.evaluate(()=>document.activeElement?.matches('.inbox-sheet [data-note]')),true,'the instruction box has focus');
  await scan('sheet-another-1280');
  await closeSheet();

  console.log('Inbox start: an entry from before the summary shows its text, and More options carries the instruction and the picks to the draft');
  await openSheet(old.id);
  s=await sheet();assert.deepEqual([s.ask,s.next,s.full,s.body,s.start,s.model],['','',null,true,true,'claude|default']);
  await page.type('.inbox-sheet [data-note]','Find out which panel it is.');
  await page.select('.inbox-sheet [data-model]','claude|claude-opus-5-5[1m]');await page.select('.inbox-sheet [data-effort]','low');
  n=received.length;
  await page.click('.inbox-sheet [data-more]');
  await page.waitForFunction(()=>location.hash==='#/new/0123456789d2'&&/Find out which panel it is\./.test(document.querySelector('#first')?.value||''));
  assert.ok((await page.$eval('#first',e=>e.value)).startsWith(BRIEF+'\n\nMy instruction, typed when I started this conversation:\nFind out which panel it is.'));
  await page.waitForFunction(()=>/Opus 5\.5/.test(document.querySelector('#c-model')?.textContent||'')&&/Low/.test(document.querySelector('#c-model')?.textContent||''));
  assert.equal(received.length,n,'More options starts nothing');
  assert.equal(await page.evaluate(()=>localStorage.getItem('pc-inbox-carry-0123456789d2')),null,'taken once');
  await page.evaluate(()=>{for(const k of Object.keys(localStorage))if(/new-s-0123456789d2/.test(k))localStorage.removeItem(k);});

  console.log('Inbox start: a start the server did not confirm waits in the draft, and Retry sends the same request');
  forget();
  const lost=add({title:'Cedar Court: camera 4 offline',text:'Camera 4 at the Cedar Court gate has been offline since 6:12.',ask:'Camera 4 at the Cedar Court gate has been offline since 6:12 and nobody has acknowledged it.',next:'Check the switch port, then tell the property manager.',story:'cedar-court-camera-4',url:'/#/start/0123456789d4'});
  await openInbox(1280);await openSheet(lost.id);
  n=received.length;failNextNew(true);
  await page.click('.inbox-sheet [data-start]');
  await page.waitForFunction(()=>location.hash==='#/new/0123456789d4'&&Boolean(document.querySelector('#retry-new')));
  const first=received.slice(n).find(x=>x.start==='0123456789d4');assert.ok(first,'the request reached the server');
  failNextNew(false);
  await page.click('#retry-new');await page.waitForFunction(id=>location.hash==='#/chat/'+id,{},NEW_ID);
  const again=received.slice(n).filter(x=>x.start==='0123456789d4');
  assert.ok(again.length>=2&&again.every(x=>x.clientMessageId===first.clientMessageId&&x.text===first.text),'the retry is the same request, so it cannot start twice');
  assert.equal(inboxStore.get(lost.id).sessions.length,1);

  console.log('Inbox start: an instruction that looks like a secret is held in the draft, not sent');
  forget();settings.secretGuard=true;
  const held=add({title:'Vendor portal login',text:'The vendor asks us to sign in to the new portal.',ask:'The vendor asks us to sign in to the new portal this week.',story:'vendor-portal',url:'/#/start/0123456789d5'});
  await openInbox(1280);await openSheet(held.id);
  await page.type('.inbox-sheet [data-note]','Use the token '+['ghp','aB12cD34eF56gH78iJ90kL12mN34oP56qR78'].join('_')+' to sign in.');
  n=received.length;
  await page.click('.inbox-sheet [data-start]');
  await page.waitForFunction(()=>location.hash==='#/new/0123456789d5'&&/sign in\./.test(document.querySelector('#first')?.value||''));
  assert.equal(inboxStore.get(held.id).sessions?.length||0,0,'nothing started');
  assert.equal(await page.evaluate(()=>localStorage.getItem('pc-outbox-new-s-0123456789d5')),null,'a refusal leaves nothing to retry');
  await page.evaluate(()=>{for(const k of Object.keys(localStorage))if(/new-s-0123456789d5/.test(k))localStorage.removeItem(k);});
  settings.secretGuard=prevGuard;

  console.log('Inbox start: a phone fits it with 44px targets');
  const phone=add({priority:'high',title:'Harbor HOA: board wants the start date',text:'Dana asks for the start date in writing before Thursday. [Dana](msg:19f0aa01b2c3d4a2)',ask:'Dana asks for the install start date in writing before the board votes on Thursday.',next:'Send Dana the start date once the crew is confirmed.',due:soon.toISOString(),story:'harbor-hoa-start-date',url:'/#/start/0123456789d6',gmail:'https://mail.google.com/mail/u/0/#all/19f0aa01b2c3d4a2'});
  await openInbox(390);await scan('list-390','#inbox-main');
  await openSheet(phone.id);
  const fit=await page.$eval('.inbox-sheet',e=>{const r=e.getBoundingClientRect(),tall=x=>x.getBoundingClientRect().height>=44;
   return {inside:r.left>=0&&r.right<=innerWidth&&e.scrollWidth<=e.clientWidth,targets:[...e.querySelectorAll('.inbox-start textarea, .inbox-start select, .inbox-start button, .inbox-full summary')].every(tall),
    startWide:e.querySelector('[data-start]').getBoundingClientRect().width>e.querySelector('[data-more]').getBoundingClientRect().width,startSeen:e.querySelector('[data-start]').getBoundingClientRect().bottom<=innerHeight};});
  assert.deepEqual(fit,{inside:true,targets:true,startWide:true,startSeen:true},'inside the phone width, 44px targets, Start the wider control and on screen without scrolling');
  await scan('sheet-390');
  await page.click('.inbox-sheet details.inbox-full summary');await page.$eval('.inbox-sheet details.inbox-full',d=>d.scrollIntoView({block:'end'}));await scan('sheet-full-390');
  await theme('light');await page.$eval('.inbox-sheet',e=>{e.scrollTop=0;});await scan('sheet-390-light');await theme('dark');
  assert.deepEqual(errors,[]);
 }finally{settings.inbox=prevInbox;settings.secretGuard=prevGuard;failNextNew(false);forget();await fetch(base+'/api/inbox/reset').catch(()=>{});await context.close();}
}
