// 1.78 Side chat in the browser: the dock on a wide window, the sheet on a phone, /btw, the shortcut, a reopen that
// replays the side chat, side chat on Codex too, and (1.79) Branch: hover text that tells the two apart, the sheet, the
// cross-links and the Branch of … line. Runs against browser.mjs's scripted side chat and branch fixtures.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
export async function runSideChatRegressions({browser,base,rows,out,side,conversations}) {
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const kept=new Map([...conversations].map(([k,v])=>[k,v.length])); // the note tests add messages; the suites after this one get the fixtures back
 const id=rows.find(r=>r.state.kind==='finished').id,cx=rows.find(r=>r.provider==='codex').id,running=rows.find(r=>r.state.kind==='running'&&r.provider==='claude').id;
 const scan=async(name,sel='.side-sheet')=>{const s=await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});await s.evaluate(e=>e.remove());const r=await page.evaluate(sel=>axe.run(sel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','best-practice']}}),sel);assert.deepEqual(r.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],name);await page.screenshot({path:path.join(out,'side-chat-'+name+'.png')});};
 const answers=()=>page.$$eval('.side-msgs .m-asst:not(.live)',es=>es.map(e=>e.textContent.trim()));
 const open=async(width,hash)=>{await page.setViewport({width,height:width<900?844:900});await page.goto(base+'/?side='+width+'#/chat/'+hash);await page.waitForSelector('#msgs .m-asst');};
 try{
  console.log('Side chat: dock at 1440');
  await open(1440,id);
  const mainBefore=await page.$$eval('#msgs > *',es=>es.length);
  // 1.78.2: on a desktop the button sits with Add task and Add project; the header icon is for phones.
  assert.equal(await page.$eval('#sideb',e=>e.getClientRects().length),0,'no header icon on a desktop');
  assert.equal(await page.$eval('#side-open',e=>[e.textContent.trim(),e.getAttribute('aria-pressed')].join('|')),'Side chat|false');
  await page.click('#side-open');await page.waitForSelector('.workspace-dock.side-sheet');
  assert.equal(await page.$eval('#side-open',e=>e.getAttribute('aria-pressed')),'true','pressed while the side chat is open');
  assert.equal(await page.$eval('.dock-tabs [data-dock=side]',e=>e.getAttribute('aria-pressed')),'true','the dock names the side chat');
  assert.equal(await page.$eval('.side-empty',e=>!e.hidden),true,'an empty side chat says what it is for');
  assert.equal(await page.evaluate(()=>document.activeElement.matches('.side-compose textarea')),true,'focus goes to the question box');
  await page.type('.side-compose textarea','Why reorder the cameras?');await page.keyboard.press('Enter');
  await page.waitForFunction(()=>/Side answer: Why reorder the cameras\?/.test(document.querySelector('.side-msgs')?.textContent||''));
  await page.waitForFunction(()=>/\$0\.25 so far/.test(document.querySelector('.side-status').textContent));
  assert.equal(side.posts.at(-1).path,'/api/session/'+id+'/side');assert.equal(side.posts.at(-1).side,undefined,'the first question starts a side chat');
  assert.equal(await page.$eval('.side-compose textarea',e=>e.value),'','the box clears');
  assert.equal(await page.$$eval('#msgs > *',es=>es.length),mainBefore,'nothing is added to the conversation');
  await page.type('.side-compose textarea','And the recorder?');await page.click('.side-send');
  await page.waitForFunction(()=>document.querySelectorAll('.side-msgs .m-asst:not(.live)').length===2);
  assert.equal(side.posts.at(-1).side,side.id,'a follow-up goes to the same side chat');
  assert.match(await page.$eval('.side-status',e=>e.textContent),/Opus 5\.5 · \$0\.50 so far/);
  await scan('dock-1440');
  console.log('Side chat: shortcut closes and reopens with the history');
  await page.keyboard.down('Control');await page.keyboard.press(';');await page.keyboard.up('Control');
  await page.waitForFunction(()=>!document.querySelector('.side-sheet'));
  await page.waitForFunction(()=>document.querySelector('#side-open').getAttribute('aria-pressed')==='false');
  await page.keyboard.down('Control');await page.keyboard.press(';');await page.keyboard.up('Control');
  await page.waitForFunction(()=>document.querySelectorAll('.side-msgs .m-asst:not(.live)').length===2);
  assert.deepEqual(await answers(),['Side answer: Why reorder the cameras?','Side answer: And the recorder?']);
  console.log('Side chat: a reload replays it from the server');
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.workspace-dock.side-sheet .side-msgs .m-asst:not(.live)').length===2);
  console.log('Side chat: New side chat clears it');
  await page.click('[data-side-new]');await page.waitForFunction(()=>!document.querySelector('.side-msgs').children.length);
  assert.equal(side.live,false,'the old side chat is ended on the server');
  assert.equal(await page.$eval('.side-empty',e=>!e.hidden),true);
  await page.click('.dock-tabs [data-close-dock]');

  console.log('Side chat: sheet at 390 from Conversation options, and /btw');
  await open(390,id);
  assert.ok(await page.$eval('#sideb',e=>e.getClientRects().length)>0,'a phone keeps the header icon');
  assert.equal(await page.$eval('#side-open',e=>e.getClientRects().length),0,'and no button in the scrolling chip row');
  assert.equal(await page.$eval('#branch-open',e=>e.getClientRects().length),0,'no Branch chip on a phone either');
  await page.click('#chatmore');await page.waitForSelector('#so-branch');
  const rows=await page.$$eval('#so-side .sub,#so-branch .sub',es=>es.map(e=>e.textContent));
  assert.deepEqual(rows,['Ask a quick question about this conversation. Nothing is saved and nothing changes.','Start a new saved conversation that carries on from here and can do work. This one stays as it is.'],'the menu says how they differ');
  await page.click('#so-side');await page.waitForSelector('.sheet.side-sheet');
  const box=await page.$eval('.sheet.side-sheet',e=>{const r=e.getBoundingClientRect();return {h:r.height,w:r.width};});
  assert.ok(box.h>=844-30&&box.w===390,'a phone gets a full-height sheet: '+JSON.stringify(box));
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.side-sheet'));
  await page.type('#box','/btw what changed?');await page.click('#send');
  await page.waitForFunction(()=>/Side answer: what changed\?/.test(document.querySelector('.side-msgs')?.textContent||''));
  assert.equal(side.posts.at(-1).text,'what changed?');assert.equal(await page.$eval('#box',e=>e.value),'','the message box clears');
  assert.equal(conversations.get(id).some(m=>/what changed/.test(m.text||'')),false,'/btw never reaches the conversation');
  await scan('sheet-390');
  await page.keyboard.press('Escape');

  console.log('Side chat and Branch: hover text tells them apart; Branch sheet; cross-links; Branch of');
  await page.setViewport({width:1440,height:900});await open(1440,id);
  const tipOf=async sel=>{await page.hover(sel);await page.waitForFunction(()=>!document.getElementById('tip').hidden);const t=await page.$eval('#tip',e=>e.textContent);await page.mouse.move(5,5);await page.waitForFunction(()=>document.getElementById('tip').hidden);return t;};
  assert.equal(await tipOf('#side-open'),'Side chat (Ctrl+;): Ask a quick question about this conversation. Nothing is saved and nothing changes.');
  assert.equal(await tipOf('#branch-open'),'Branch: Start a new saved conversation that carries on from here and can do work. This one stays as it is.');
  await page.click('#branch-open');await page.waitForSelector('.branch-sheet');
  assert.match(await page.$eval('.branch-sheet',e=>e.textContent),/carries on from here[\s\S]*Only want to ask something\?/);
  await page.type('#branch-text','Is the count right?');await page.click('[data-branch-side]');
  await page.waitForSelector('.workspace-dock.side-sheet');
  const asked=side.posts.length;
  await page.waitForFunction(()=>document.querySelector('.side-compose textarea').value==='Is the count right?');
  assert.equal(side.posts.length,asked,'moved over, not sent: you press Ask');
  await page.click('[data-side-branch]');await page.waitForSelector('.branch-sheet');
  assert.equal(await page.$eval('#branch-text',e=>e.value),'Is the count right?','and back to Branch');
  await scan('branch-1440','.branch-sheet');
  await page.$eval('#branch-text',e=>e.value='');await page.type('#branch-text','Write the export script');
  await page.click('[data-branch-start]');
  const child='55555555-5555-4555-8555-555555555555';
  await page.waitForFunction(c=>location.hash==='#/chat/'+c,{},child);
  assert.equal(side.branchPosts.at(-1).parent,id);assert.equal(side.branchPosts.at(-1).text,'Write the export script');assert.ok(side.branchPosts.at(-1).clientMessageId);
  await page.waitForSelector('#lineage:not([hidden])');
  assert.equal(await page.$eval('#lineage',e=>e.textContent),'Branch of '+side.lineage[child].branchOf.title);
  await page.click('#lineage a');await page.waitForFunction(i=>location.hash==='#/chat/'+i,{},id);
  await page.waitForFunction(()=>/Branch: Write the export script/.test(document.querySelector('#lineage:not([hidden])')?.textContent||''));

  console.log('Side chat and Branch: offered on Codex too');
  await page.goto(base+'/?side=cx#/chat/'+cx);await page.waitForSelector('#chatmore');
  assert.ok(await page.$eval('#side-open',e=>!e.hidden)&&await page.$eval('#branch-open',e=>!e.hidden),'both on a Codex conversation');
  // 1.79.1: /btw is offered on Codex too, picking it types /btw (not a skill line), and it asks the side chat.
  await page.type('#box','/bt');await page.waitForSelector('#slash:not([hidden]) [data-n="btw"]');
  await page.click('#slash [data-n="btw"]');
  assert.equal(await page.$eval('#box',e=>e.value),'/btw ','picking it types /btw');
  await page.type('#box','what is left on Codex?');await page.click('#send');
  await page.waitForFunction(()=>/what is left on Codex\?/.test(document.querySelector('.side-msgs')?.textContent||''));
  assert.equal(side.posts.at(-1).path,'/api/session/'+cx+'/side');assert.equal(side.posts.at(-1).text,'what is left on Codex?');

  // ---------- 1.127: a note for the conversation ----------
  console.log('Side chat note: a drafted note is a card; nothing is sent until its button is pressed');
  const DRAFT='Use the staging database for this run, not production.';
  const card=(sel='.side-note')=>page.$eval(sel,e=>({head:e.querySelector('.side-note-head').textContent.trim(),text:e.querySelector('.side-note-text').textContent,
    buttons:[...e.querySelectorAll('.side-note-actions button')].filter(b=>!b.hidden).map(b=>b.textContent),status:e.querySelector('.side-note-status').hidden?'':e.querySelector('.side-note-status').textContent.trim(),sent:e.classList.contains('sent')}));
  const press=(label,sel='.side-note')=>page.evaluate((label,sel)=>{const b=[...document.querySelectorAll(sel+' .side-note-actions button')].find(b=>!b.hidden&&b.textContent===label);if(!b)throw Error('no button '+label);b.click();},label,sel);
  const openSide=async()=>{if(!await page.$('.side-sheet'))await page.click(await page.$eval('#side-open',e=>e.getClientRects().length>0)?'#side-open':'#sideb');await page.waitForSelector('.side-sheet .side-compose textarea');};
  const shot=async name=>{for(const theme of ['dark','light']){await page.evaluate(t=>{document.documentElement.dataset.theme=t;},theme);await page.screenshot({path:path.join(out,`side-note-${name}-${theme}.png`)});}await page.evaluate(()=>{delete document.documentElement.dataset.theme;});};
  await open(1440,id);await openSide();
  if(await page.$eval('[data-side-new]',e=>!e.hidden)){await page.click('[data-side-new]');await page.waitForFunction(()=>!document.querySelector('.side-msgs').children.length);}
  const convBefore=conversations.get(id).length,sentBefore=side.notes.length;
  await page.type('.side-compose textarea','Please draft a note about the database');await page.keyboard.press('Enter');
  await page.waitForSelector('.side-msgs .side-note');
  assert.deepEqual(await card(),{head:'Note for the conversation',text:DRAFT,buttons:['Send and start a reply','Edit'],status:'',sent:false},'an idle conversation: one way to send');
  assert.doesNotMatch(await page.$eval('.side-msgs',e=>[...e.querySelectorAll('.m-asst')].map(x=>x.textContent).join(' ')),/```|staging database/,'the note is a card, not text in the answer');
  assert.equal(await page.$eval('.side-note',e=>e.getAttribute('role')+'|'+e.getAttribute('aria-label')),'group|Note for the conversation: '+DRAFT,'the card is named by its note');
  assert.equal(side.notes.length,sentBefore,'drafting sends nothing');assert.equal(conversations.get(id).length,convBefore);
  await shot('idle-1440');

  console.log('Side chat note: Edit, then send; the conversation shows it as sent from the side chat');
  await press('Edit');
  assert.equal(await page.evaluate(()=>document.activeElement.matches('.side-note textarea')&&document.activeElement.value),DRAFT,'Edit opens the note for typing, with the keyboard in it');
  assert.deepEqual((await card()).buttons,['Send and start a reply']);
  await page.type('.side-note textarea',' Thanks.');
  await press('Send and start a reply');await page.waitForSelector('.side-note.sent');
  const first=side.notes.at(-1);
  assert.deepEqual([first.id,first.how,first.note,first.text,first.side],[id,'start','n1',DRAFT+' Thanks.',side.id]);assert.match(first.clientMessageId,/^[a-zA-Z0-9-]{16,80}$/);
  let c=await card();assert.equal(c.text,DRAFT+' Thanks.');assert.deepEqual(c.buttons,[]);assert.match(c.status,/^Sent\. The conversation started a reply\./);
  assert.equal(await page.$eval('.side-note',e=>e.getAttribute('aria-label')),'Note for the conversation, sent');
  assert.equal(await page.$('.side-note textarea'),null);
  await page.waitForSelector('#msgs .m-user.from-side');
  assert.equal(await page.$eval('#msgs .m-user.from-side',e=>e.textContent),DRAFT+' Thanks.','the bubble holds what was written');
  assert.equal(await page.$eval('#msgs .m-user.from-side',e=>getComputedStyle(e,'::before').content),'"Sent from the side chat"','and says where it came from');
  assert.equal(conversations.get(id).length,convBefore+1);

  console.log('Side chat note: write one yourself; empty, discard, a conversation that changed under the button, a secret');
  await page.click('[data-side-write]');await page.waitForSelector('.side-own .side-note textarea');
  assert.equal(await page.evaluate(()=>document.activeElement.matches('.side-own .side-note textarea')),true);
  const own='.side-own .side-note';
  assert.deepEqual((await card(own)).buttons,['Send and start a reply','Discard']);
  assert.equal(await page.$eval(own,e=>e.getAttribute('aria-label')),'Your note for the conversation');
  await press('Send and start a reply',own);
  assert.equal((await card(own)).status,'Write the note first.');
  await press('Discard',own);await page.waitForFunction(()=>!document.querySelector('.side-own .side-note'));
  assert.equal(await page.evaluate(()=>document.activeElement.matches('[data-side-write]')),true,'focus returns to Write a note');
  await page.click('[data-side-write]');await page.type(own+' textarea','Also update the changelog.');
  side.noteWorking=true; // the conversation started a reply after the card was drawn
  const tries=side.notes.length;
  await press('Send and start a reply',own);
  await page.waitForFunction(sel=>/Choose again/.test(document.querySelector(sel+' .side-note-status').textContent),{},own);
  c=await card(own);assert.deepEqual(c.buttons,['Send now','After this reply','Discard']);assert.equal(c.status,'The conversation started working. Choose again.');assert.equal(c.sent,false);
  assert.equal(side.notes.length,tries+1);assert.equal(await page.$eval(own+' textarea',e=>e.value),'Also update the changelog.','what was typed is kept');
  await press('After this reply',own);
  await page.waitForFunction(()=>document.querySelectorAll('.side-msgs .side-note.sent').length===2);
  assert.equal(await page.$('.side-own .side-note'),null,'a sent note joins the side chat\'s messages');
  const second=side.notes.at(-1);assert.deepEqual([second.how,second.text],['after','Also update the changelog.']);assert.match(second.note,/^own-/);
  assert.notEqual(second.clientMessageId,side.notes.at(-2).clientMessageId,'another button is another delivery');
  assert.match(await page.$$eval('.side-msgs .side-note.sent .side-note-status',es=>es.at(-1).textContent.trim()),/^Queued\. It goes after the current reply\./);
  side.noteWorking=null;
  await page.click('[data-side-write]');await page.type(own+' textarea','Use sk-proj-abcDEF1234567890abcdefXYZ for the run');
  await page.focus(own+' .side-note-actions .primary');await page.keyboard.press('Enter');
  await page.waitForFunction(sel=>/looks like a secret/.test(document.querySelector(sel+' .side-note-status').textContent),{},own);
  assert.equal(await page.evaluate(sel=>document.activeElement.closest(sel+' .side-note-actions')!==null&&document.activeElement.textContent,own),'Send and start a reply','a refusal leaves the keyboard on the card');
  assert.equal((await card(own)).sent,false);assert.equal(conversations.get(id).some(m=>/sk-proj/.test(m.text||'')),false,'a secret is not sent');
  await shot('states-1440');
  await scan('note-1440');
  await press('Discard',own);

  console.log('Side chat note: a reload draws sent notes as sent');
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.workspace-dock.side-sheet .side-msgs .side-note.sent').length===2);
  assert.equal(await page.$('.side-note .side-note-actions'),null,'no way to send them twice');
  await page.click('.dock-tabs [data-close-dock]');

  console.log('Side chat note: a working conversation at 344 offers Send now and After this reply');
  await open(344,running);await openSide();
  // the scripted side chat is one for every conversation, so the notes sent above are replayed here as sent
  const fresh='.side-msgs .side-note:not(.sent)';
  await page.type('.side-compose textarea','Please draft a note for it');await page.click('.side-send'); // Enter is a new line on a phone
  await page.waitForSelector(fresh);
  assert.deepEqual((await card(fresh)).buttons,['Send now','After this reply','Edit']);
  const fit=await page.evaluate(sel=>{const sh=document.querySelector('.side-sheet'),cardEl=document.querySelector(sel),r=cardEl.getBoundingClientRect();
    return {right:r.right,left:r.left,vw:innerWidth,overflow:sh.scrollWidth-sh.clientWidth,page:document.documentElement.scrollWidth-innerWidth,
      small:[...sh.querySelectorAll('.side-note button, .side-foot button')].filter(b=>!b.hidden&&b.getClientRects().length).map(b=>{const x=b.getBoundingClientRect();return {t:b.textContent,h:Math.round(x.height),right:Math.round(x.right)};}).filter(b=>b.h<44||b.right>innerWidth)};},fresh);
  assert.ok(fit.left>=0&&fit.right<=fit.vw&&fit.overflow<=0&&fit.page<=0,'the card fits a 344 px phone: '+JSON.stringify(fit));
  assert.deepEqual(fit.small,[],'every button is at least 44 px tall and on the screen');
  await shot('working-344');
  await scan('note-344');
  await press('Send now',fresh);await page.waitForFunction(sel=>!document.querySelector(sel),{},fresh);
  assert.match(await page.$$eval('.side-msgs .side-note.sent .side-note-status',es=>es.at(-1).textContent.trim()),/^Sent\. It reads this at its next step\./);
  assert.deepEqual([side.notes.at(-1).how,side.notes.at(-1).id],['now',running]);

  console.log('Side chat note: a card whose side chat is gone from the server cannot send; New side chat keeps a note you are writing');
  await page.type('.side-compose textarea','Please draft a note once more');await page.click('.side-send');
  await page.waitForSelector(fresh);
  side.noteGone=true; // Pocket restarted: the server no longer knows the side chat that drafted this
  const goneTries=side.notes.length,goneConv=conversations.get(running).length;
  await page.focus(fresh+' .side-note-actions .primary');await page.keyboard.press('Enter');
  await page.waitForFunction(sel=>/was not sent/.test(document.querySelector(sel+' .side-note-status').textContent),{},fresh);
  c=await card(fresh);assert.deepEqual(c.buttons,['Copy to a new note']);assert.equal(c.text,DRAFT);assert.equal(c.sent,false);
  assert.match(c.status,/^This note was not sent\. Its side chat is no longer on this Pocket/);
  assert.equal(side.notes.length,goneTries+1);assert.equal(side.notes.at(-1).side,side.id,'the card names the side chat that drafted it');
  assert.equal(conversations.get(running).length,goneConv,'nothing reached the conversation');
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Copy to a new note','the keyboard is on the way forward');
  const copy=await page.$eval(fresh+' [data-note-copy]',b=>{const r=b.getBoundingClientRect();return {h:Math.round(r.height),right:Math.round(r.right),vw:innerWidth};});
  assert.ok(copy.h>=44&&copy.right<=copy.vw,JSON.stringify(copy));
  await shot('gone-344');
  side.noteGone=false;
  await press('Copy to a new note',fresh);await page.waitForSelector(own+' textarea');
  assert.equal(await page.$(fresh),null,'the old card is gone');assert.equal(await page.$eval(own+' textarea',e=>e.value),DRAFT,'its words are in a note of your own');
  await page.click('[data-side-new]');await page.waitForFunction(()=>!document.querySelector('.side-msgs').children.length);
  assert.equal(await page.$eval(own+' textarea',e=>e.value),DRAFT,'New side chat does not take a note you are writing');
  await page.keyboard.press('Escape');

  // ---------- 1.181.2: what is being typed outlives the page being drawn again ----------
  console.log('Side chat: coming back to the window, or a full redraw, keeps the docked panel, its text, cursor and note');
  const BOX='.side-compose textarea';
  const settled=async()=>{await page.waitForSelector('#msgs .m-asst');await page.waitForFunction(()=>tb?.key===chatId&&document.querySelector('#box'));await new Promise(r=>setTimeout(r,150));};
  const comeBack=()=>page.evaluate(()=>{for(const state of ['hidden','visible']){Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>state});document.dispatchEvent(new Event('visibilitychange'));}});
  const state=()=>page.evaluate(()=>{const b=document.querySelector('.side-compose textarea');return {panels:document.querySelectorAll('.side-sheet').length,same:document.querySelector('.side-sheet')===window.__side,value:b?.value,at:b?.selectionStart,focused:document.activeElement===b};});
  const freshSide=async()=>{await openSide();if(await page.$eval('[data-side-new]',e=>!e.hidden)){await page.click('[data-side-new]');await page.waitForFunction(()=>!document.querySelector('.side-msgs').children.length);}await page.evaluate(()=>{window.__side=document.querySelector('.side-sheet');});};
  await open(1440,id);await freshSide();
  await page.type(BOX,'first half');
  for(const [name,redraw] of [['come back to the window',comeBack],['full redraw',()=>page.evaluate(()=>{renderChat(chatId);})]]){
   await redraw();
   assert.equal(await page.$$eval('.workspace-dock.side-sheet',es=>es.length),1,name+': the panel never leaves the screen');
   await settled();
   assert.deepEqual(await state(),{panels:1,same:true,value:'first half',at:10,focused:true},name);
  }
  await page.$eval(BOX,e=>e.setSelectionRange(5,5));await comeBack();await settled();await page.keyboard.type(',');
  assert.equal((await state()).value,'first, half','the cursor is where it was');
  await page.focus('#box');await comeBack();await settled();
  assert.equal((await state()).focused,false,'the side chat does not take the keyboard when it did not have it');
  await page.click('[data-side-write]');await page.type(own+' textarea','A note I am writing');await comeBack();await settled();
  assert.equal(await page.$eval(own+' textarea',e=>e.value+'|'+(document.activeElement===e)),'A note I am writing|true');
  const n0=side.posts.length;
  await page.click('.side-send');await page.waitForFunction(()=>/Side answer: first, half/.test(document.querySelector('.side-msgs').textContent));
  assert.equal(side.posts.length,n0+1,'and Ask still asks');
  await comeBack();await settled();
  await page.type(BOX,'after coming back');await page.keyboard.press('Enter');
  await page.waitForFunction(()=>/Side answer: after coming back/.test(document.querySelector('.side-msgs').textContent),{});
  assert.equal((await answers()).length,2,'the stream carries on in the same panel');

  console.log('Side chat: another conversation and back, or a closed panel, keeps the text for the conversation it was typed in');
  await page.type(BOX,'for this one');
  await page.evaluate(h=>{location.hash='#/chat/'+h;},cx);await page.waitForFunction(h=>chatId===h&&tb?.key===h&&document.querySelector('.side-compose textarea')?.value==='',{},cx);
  await page.evaluate(h=>{location.hash='#/chat/'+h;},id);await page.waitForFunction(h=>chatId===h&&document.querySelector('.side-compose textarea')?.value==='for this one',{},id);
  assert.equal(await page.$eval(own+' textarea',e=>e.value),'A note I am writing');
  await press('Discard',own);
  await page.click('.dock-tabs [data-close-dock]');await page.click('#side-open');
  assert.equal((await state()).value,'for this one');
  await page.$eval(BOX,e=>{e.value='';});
  await page.click('.dock-tabs [data-close-dock]');await page.click('#side-open');assert.equal((await state()).value,'','an emptied box stays empty');

  console.log('Side chat: Ask says what it is doing: nothing typed, sending, typing on while it sends, refused');
  const toastText=()=>page.$eval('#toast',e=>e.classList.contains('show')?e.textContent:'');
  const status=()=>page.$eval('.side-status',e=>e.textContent);
  await page.click('.side-send');assert.equal(await toastText(),'Type a question first.');assert.equal((await state()).focused,true);
  await page.evaluate(()=>{const f=window.fetch;window.__realFetch=f;window.fetch=(u,o)=>String(u).endsWith('/side')&&o?.method==='POST'?new Promise(r=>{window.__go=fail=>r(fail?new Response(JSON.stringify({error:'Too many side chats are open.'}),{status:429,headers:{'content-type':'application/json'}}):f(u,o));}):f(u,o);});
  let n1=side.posts.length;
  await page.type(BOX,'slow one');await page.keyboard.press('Enter');
  assert.equal(await status(),'Sending…');assert.equal(await page.$eval('.side-send',e=>e.disabled),true);
  await page.keyboard.press('Enter');await page.keyboard.type(' and the next');
  await page.evaluate(()=>window.__go());await page.waitForFunction(()=>/Side answer: slow one/.test(document.querySelector('.side-msgs').textContent));
  assert.equal(side.posts.length,n1+1,'Enter twice asks once');assert.equal((await state()).value,'and the next','what was typed meanwhile stays');
  await page.waitForFunction(()=>document.querySelector('.side-send').textContent==='Ask'&&!document.querySelector('.side-send').disabled);
  await page.click('.side-send');await page.focus('#box');await page.evaluate(()=>window.__go(true));
  await page.waitForFunction(()=>!document.querySelector('.side-send').disabled);
  assert.equal(await toastText(),'Too many side chats are open.');assert.deepEqual([(await state()).value,(await state()).focused],['and the next',false],'a refusal keeps the question and leaves the keyboard alone');
  await page.evaluate(()=>{window.fetch=window.__realFetch;});

  console.log('Side chat: Pocket restarts while it answers: the button goes back to Ask');
  const push=side.push;side.push=()=>{}; // the answer never comes
  await page.click('.side-send');await page.waitForFunction(()=>document.querySelector('.side-send').textContent==='Stop');
  side.push=push;side.id='gone';side.live=false;for(const r of side.subs)r.end();
  await page.waitForFunction(()=>document.querySelector('.side-send').textContent==='Ask',{timeout:8000});
  assert.match(await page.$eval('.side-msgs',e=>e.textContent),/This side chat has ended\. Your next question starts a new one\.$/);
  await page.type(BOX,'is it back?');await page.keyboard.press('Enter');
  await page.waitForFunction(()=>/Side answer: is it back\?/.test(document.querySelector('.side-msgs').textContent));
  await page.click('.dock-tabs [data-close-dock]');

  console.log('Side chat: on a phone the text survives Settings opening over the sheet');
  await open(390,id);await openSide();await page.type(BOX,'typed on a phone');
  await page.evaluate(()=>settingsSheet());await page.waitForFunction(()=>!document.querySelector('.side-sheet'));
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.sheet'));
  await openSide();assert.equal((await state()).value,'typed on a phone');
  await page.keyboard.press('Escape');

  assert.deepEqual(errors,[]);
 } finally { for(const [k,n] of kept)conversations.get(k).length=n;side.noteWorking=null;side.noteGone=false;await context.close(); }
}
