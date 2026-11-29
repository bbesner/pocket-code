// 1.127.1 The lists every view leans on (here Tasks) are asked for again each time a conversation opens. While the
// list is unchanged the server answers 304 and the app parses the text it kept: a fresh object, as before, without the
// download. A change, a server that sends no tag and a refusal all behave as they did. Runs against browser.mjs.
// The page refreshes its lists by itself too (a 30 s tick, focus), so counts are compared with > and never exactly:
// an extra read of an unchanged list is one more 304, and never a download.
import assert from 'node:assert/strict';
export async function runConditionalListRegressions({browser,base,rows,settings,taskStore,listTags}) {
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const tasksBefore=settings.tasks,made=[];settings.tasks=true;Object.assign(listTags,{on:true,full:0,same:0});
 const add=text=>{const t=taskStore.act({action:'add',text},{actor:'ui'});made.push(t.id);return t;};
 const shows=text=>page.waitForFunction(t=>document.querySelector('#tasks-main')?.textContent.includes(t),{},text);
 const settle=async want=>{for(let i=0;i<100&&!want();i++)await new Promise(r=>setTimeout(r,50));};
 const id=rows.find(r=>r.state.kind==='finished'&&r.provider!=='codex').id;
 try{
  console.log('Lists: 304 while unchanged');
  add('Count the returned cameras');
  await page.setViewport({width:1440,height:900});
  await page.goto(base+'/?lists=1#/tasks');await shows('Count the returned cameras');
  assert.ok(listTags.full>=1,'the first read is the whole list');
  let was={...listTags};
  const first=await page.evaluate(async()=>{const s=await loadTasks(true);window.__held=s;return {n:s.tasks.length,now:s.now};});
  assert.ok(first.n>=1&&first.now>0);
  assert.ok(listTags.same>was.same,'asked again, unchanged: 304');assert.equal(listTags.full,was.full,'and nothing was downloaded');
  // A fresh object each time, equal to the last one, with the clock reading the 304 carried.
  was={...listTags};
  const again=await page.evaluate(async()=>{const held=window.__held,s=await loadTasks(true);const flat=o=>JSON.stringify({...o,now:0});
   return {fresh:s!==held&&s.tasks!==held.tasks,equal:flat(s)===flat(held),now:s.now,heldNow:held.now,current:s===tasksSnap};});
  assert.ok(again.fresh,'a new object, not the one held');assert.ok(again.equal,'with the same content');assert.ok(again.current);
  assert.ok(again.now>=again.heldNow,'and the clock reading of this check');
  assert.ok(listTags.same>was.same);assert.equal(listTags.full,was.full);
  // Something the page did to its copy does not outlive the next read, as it never did.
  const restored=await page.evaluate(async()=>{tasksSnap.tasks.length=0;tasksSnap.openCount=0;const s=await loadTasks(true);return {n:s.tasks.length,open:s.openCount};});
  assert.equal(restored.n,first.n);assert.ok(restored.open>=1);

  console.log('Lists: a change is read whole, and shows');
  was={...listTags};add('Call the supplier about the short shipment');
  await page.evaluate(()=>{location.hash='#/';});await page.waitForFunction(()=>!document.querySelector('#tasks-main'));
  await page.evaluate(()=>{tasksAt=0;location.hash='#/tasks';});await shows('Call the supplier about the short shipment');
  assert.ok(listTags.full>was.full,'the changed list came whole');

  console.log('Lists: opening a conversation downloads nothing while unchanged');
  await page.evaluate(()=>loadTasks(true));was={...listTags};
  await page.evaluate(i=>{tasksAt=0;location.hash='#/chat/'+i;},id);await page.waitForSelector('#msgs .m-asst');
  await settle(()=>listTags.same>was.same);
  assert.ok(listTags.same>was.same,'the conversation asked for the list');assert.equal(listTags.full,was.full,'and got 304');
  assert.ok(await page.evaluate(()=>tasksSnap.tasks.some(t=>t.text==='Call the supplier about the short shipment')));

  console.log('Lists: a server that sends no tag, and a refusal');
  listTags.on=false;was={...listTags};
  assert.equal(await page.evaluate(async()=>(await loadTasks(true)).tasks.length),first.n+1,'an untagged answer reads as it always did');
  listTags.on=true;
  await page.evaluate(()=>loadTasks(true));
  assert.ok(listTags.full>was.full,'and its tag is not kept: the next read is whole');
  settings.tasks=false;
  const refused=await page.evaluate(()=>loadTasks(true).then(()=>null,e=>({message:e.message,status:e.status,code:e.code})));
  assert.deepEqual(refused,{message:'Tasks is off. Turn it on in Settings → Features.',status:404,code:'tasks_off'});
  settings.tasks=true;was={...listTags};
  await page.evaluate(()=>loadTasks(true));
  assert.ok(listTags.full>was.full,'after a refusal the list is read whole again');
  assert.deepEqual(errors,[]);
 } finally {
  for(const t of made){try{const now=taskStore.snapshot().tasks.find(x=>x.id===t);if(now)taskStore.act({action:'remove',task:t,revision:now.revision},{actor:'ui'});}catch{}}
  settings.tasks=tasksBefore;listTags.on=false;await context.close();
 }
}
