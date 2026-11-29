// 1.127.2 The Projects list comes without the cards' histories; a card's history is read when the card opens and kept
// until the card changes. The card looks as it did: the count beside History, the rows under it, the recent notes in a
// Start conversation briefing. Runs against browser.mjs. The page repaints the card by itself too (a 30 s tick, focus).
// A repaint reads a history only when the card changed and the read has not succeeded yet, so reads are counted
// exactly where every read succeeds and with >= where the fixture is failing them.
import assert from 'node:assert/strict';
import { clickControl } from './ui-controls.mjs';
export async function runBoardHistoryRegressions({browser,base,settings,board,reads,fails}) {
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const was=settings.projects;settings.projects=true;
 const A='warehouse-stock-report',B='supplier-inventory-import',C='camera-ordering-review';
 const readsOf=id=>reads.filter(x=>x===id).length;
 const rows=()=>page.$$eval('.project-history li .det',els=>els.map(e=>e.textContent));
 const count=()=>page.$eval('.project-history .summary-meta',e=>Number(e.textContent));
 const settle=async want=>{for(let i=0;i<100;i++){if(await want())return true;await new Promise(r=>setTimeout(r,50));}return false;};
 const refresh=()=>page.evaluate(async()=>{await loadBoard(true);paintProjectsView();});
 const historyOpen=()=>page.$eval('.project-history',e=>e.open);
 const toggleHistory=()=>page.$eval('.project-history summary',e=>e.click());
 const historyToast=()=>page.$eval('#toast',e=>e.classList.contains('show')&&e.textContent.startsWith('The history could not load.'));
 const note=(id,text)=>board.act({action:'note',project:id,text},{actor:'cli'}); // an agent, from outside this page
 try{
  console.log('Projects: a card\'s history is read when the card opens');
  await page.setViewport({width:1440,height:900});
  await page.goto(base+'/');await page.evaluate(()=>fetch('/api/board/reset',{method:'POST'}));reads.splice(0);
  await page.goto(base+'/#/projects');await page.waitForSelector('.project-item');
  const list=await page.evaluate(()=>boardSnap.projects.map(p=>['history' in p,p.historyCount]));
  assert.ok(list.length>=4&&list.every(([has,n])=>!has&&n>=1),'the list carries each history\'s length and not the history');
  assert.deepEqual(reads,[],'and no history is read for the list');

  await clickControl(page,`.project-item a[data-project="${A}"]`);await page.waitForSelector('.project-card');
  const stored=board.get(A).history.length;
  assert.equal(await count(),stored,'the count beside History is there with the card');
  assert.ok(await settle(async()=>(await rows()).length===stored),'the rows follow');
  assert.equal(readsOf(A),1,'in one read');
  assert.match((await rows())[0],/^reminder set \(you\)/,'newest first, as before');
  assert.equal(await historyOpen(),false,'History starts closed');

  // The list read again, unchanged or not: the kept history is shown and nothing is read.
  await refresh();await refresh();
  assert.equal((await rows()).length,stored);assert.equal(readsOf(A),1,'a repaint of an unchanged card reads nothing');

  // Rows that land while History is open and a box is being typed in replace the rows and nothing else.
  await toggleHistory();await page.waitForFunction(()=>document.querySelector('.project-history').open);
  await page.type('[data-note-add] input','half a note');
  note(A,'Aisle 4 recount booked for Monday.');
  await page.evaluate(async id=>{await loadBoard(true);showProjectHistory(projectById(id),document.querySelector('#projects-main'));},A);
  assert.ok(await settle(async()=>(await rows())[0]?.includes('Aisle 4 recount booked for Monday.')),'the new row, with one more read');
  assert.match((await rows())[0],/^note \(agent\) · Aisle 4 recount/);
  assert.equal(await historyOpen(),true,'History stays open');
  assert.equal(await page.$eval('[data-note-add] input',e=>e.value),'half a note','and the box keeps its text');
  assert.equal(readsOf(A),2);
  await page.$eval('[data-note-add] input',e=>{e.value='';e.blur();});
  await refresh();
  assert.equal(await count(),stored+1,'the new count comes with the list');assert.equal((await rows()).length,stored+1);
  assert.equal(readsOf(A),2,'the repaint that follows reads nothing');

  // A change made here is answered with the card and its history: no read.
  await page.type('[data-note-add] input','Counted by hand on Monday.');await page.keyboard.press('Enter');
  assert.ok(await settle(async()=>(await rows())[0]?.includes('Counted by hand on Monday.')));
  assert.equal(await count(),stored+2);
  await page.$eval('[data-note-add] input',e=>e.blur());await refresh();await refresh();
  assert.equal((await rows()).length,stored+2);assert.equal(readsOf(A),2,'a change made on the card needs no read, then or on the next repaint');

  // A history answer that left before a change made here arrives after it: the newer history is kept.
  fails.slow=400;note(A,'Friday delivery excluded from the ledger.');
  await refresh();assert.ok(await settle(()=>readsOf(A)===3)); // the read is on its way, slowly
  await page.type('[data-note-add] input','Adjustment posted.');await page.keyboard.press('Enter');
  assert.ok(await settle(async()=>(await rows())[0]?.includes('Adjustment posted.')));
  await new Promise(r=>setTimeout(r,600));fails.slow=0;
  await page.$eval('[data-note-add] input',e=>e.blur());await refresh();
  assert.match((await rows())[0],/Adjustment posted\./,'the late answer did not put the older history back');
  assert.equal((await rows()).length,stored+4);assert.equal(readsOf(A),3);

  // A read that fails leaves the rows it had, quietly; opening History tries again and says so when that fails too.
  fails.n=1e9;note(A,'Delivery note found in the office.');
  await refresh();
  assert.ok(await settle(()=>readsOf(A)>=4));
  assert.equal(await count(),stored+5);assert.equal((await rows()).length,stored+4,'the rows are one change behind');
  await new Promise(r=>setTimeout(r,300));
  assert.equal(await page.$eval('#toast',e=>e.classList.contains('show')&&/history/i.test(e.textContent)),false,'a closed History says nothing');
  const before=readsOf(A);
  await toggleHistory();await page.waitForFunction(()=>document.querySelector('.project-history').open);
  assert.ok(await settle(historyToast),'opening it says the history could not load');
  assert.ok(readsOf(A)>before,'after trying again');
  fails.n=0;
  if(await historyOpen())await toggleHistory();
  await toggleHistory();await page.waitForFunction(()=>document.querySelector('.project-history').open);
  assert.ok(await settle(async()=>(await rows())[0]?.includes('Delivery note found in the office.')),'opening it again reads it');
  assert.equal((await rows()).length,stored+5);

  // Start a conversation from the list, for a card never opened: the briefing waits for the history and quotes the note.
  note(B,'Litware sent the corrected feed.');
  await page.goto(base+'/#/projects');await page.waitForSelector('.project-item');await refresh();
  assert.equal(readsOf(B),0);
  await clickControl(page,`[data-project-more="${B}"]`);await page.waitForSelector('.sheet [data-start]');
  await clickControl(page,'.sheet [data-start]');await page.waitForSelector('#first');
  const brief=await page.$eval('#first',e=>e.value);
  assert.match(brief,/^Pick up the project "Supplier inventory import" where it left off\./);
  assert.match(brief,/\nRecent notes:\n- .*: Litware sent the corrected feed\./);
  assert.equal(readsOf(B),1);
  // Leaving while that read is on its way: nothing starts, and the page stays where the user went.
  note(C,'Vendor promised the quote by Thursday.');
  await page.goto(base+'/#/projects');await page.waitForSelector('.project-item');await refresh();
  fails.slow=500;
  await clickControl(page,`[data-project-more="${C}"]`);await page.waitForSelector('.sheet [data-start]');
  await clickControl(page,'.sheet [data-start]');assert.ok(await settle(()=>readsOf(C)===1));
  await page.evaluate(()=>{location.hash='#/projects/scheduled';});
  await new Promise(r=>setTimeout(r,900));fails.slow=0;
  assert.equal(await page.evaluate(()=>location.hash),'#/projects/scheduled','a start that was left is dropped');
  assert.equal(await page.$('#first'),null);

  // A server older than this one ignores history=0 and sends every card with its history: shown, and nothing is read.
  fails.old=true;reads.splice(0);
  await page.goto(base+'/#/projects/'+C);await page.waitForSelector('.project-card');
  const n=board.get(C).history.length;
  assert.equal(await page.evaluate(id=>Array.isArray(projectById(id).history),C),true);
  assert.equal(await count(),n);assert.equal((await rows()).length,n);assert.match((await rows())[0],/Vendor promised the quote by Thursday\./);
  await refresh();
  await clickControl(page,'.project-card [data-start]');await page.waitForSelector('#first');
  assert.match(await page.$eval('#first',e=>e.value),/\nRecent notes:\n- .*: Vendor promised the quote by Thursday\./);
  assert.deepEqual(reads,[],'no history read against an older server');
  assert.deepEqual(errors,[]);
 } finally {
  Object.assign(fails,{n:0,old:false,slow:0});settings.projects=was;
  await page.evaluate(()=>fetch('/api/board/reset',{method:'POST'})).catch(()=>{});
  await context.close();
 }
}
