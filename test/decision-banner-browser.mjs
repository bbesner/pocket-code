// 1.157.11 The decision banner (the owner: "it says that it needs my answer, but I don't see any questions"). A reply
// that ends with suggested replies puts the conversation in Needs your answer. Opening it lands at the end, where the
// question is, even when a reading spot higher up was saved; while the card is off screen, a banner above the
// conversation repeats the question and a tap moves to the card. Runs against browser.mjs's fixtures.
// POCKET_DECISION_ONLY=1 runs these checks alone.
// POCKET_DESIGN_SCANNER: the impeccable detector on each scanned view; its findings are written beside the screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const QUESTION='The next move is yours in the consoles. Both are laid out in [the console checklist](https://example.com/checklist).';
const OPTIONS=['The keys are in the Vault, test and swap them','I revoked the six keys, re-test them','Draft a follow-up to the vendor','Add a task for tomorrow 9 AM'];
export async function runDecisionBannerRegressions({browser,base,rows,out,conversations,received}) {
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const row=rows.find(r=>r.state.kind==='finished'),id=row.id;
 const saved={state:row.state,seenAt:row.seenAt,mtimeMs:row.mtimeMs,messages:conversations.get(id)};
 const scan=async(name,sel)=>{const s=await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});await s.evaluate(e=>e.remove());const r=await page.evaluate(sel=>axe.run(sel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}),sel);assert.deepEqual(r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(', ')),[],'axe '+name);
  if(process.env.POCKET_DESIGN_SCANNER){await page.evaluate(()=>{window.__IMPECCABLE_CONFIG__={autoScan:false};});if(!await page.evaluate(()=>Boolean(window.impeccableDetectAsync))){const t=await page.addScriptTag({path:process.env.POCKET_DESIGN_SCANNER});await t.evaluate(e=>e.remove());}fs.writeFileSync(path.join(out,'decision-design-'+name+'.json'),JSON.stringify(await page.evaluate(()=>window.impeccableDetectAsync({scrollOffscreen:false})),null,1));}
 };
 // A long turn (a deploy, checks, notes) that ends with a choices block, already seen, so no "New since" card helps.
 const decide=({choices=true}={})=>{
  const at=Date.now();
  const steps=Array.from({length:24},(_,i)=>({role:'assistant',blocks:[{t:'text',text:'Step '+(i+1)+': checked the deploy, the health endpoint and the logs. Everything in this step came back clean, so the next one ran.\n\nThe server answered in under a second and the payment switches were unchanged.'}]}));
  const last={role:'assistant',replyAt:at,blocks:[{t:'text',text:'The fix is merged and live.\n\n'+QUESTION},...(choices?[{t:'choices',options:OPTIONS,rec:0}]:[])]};
  conversations.set(id,[{role:'user',text:'Merge and deploy the fix.'},...steps,last]);
  row.state=choices?{kind:'input',label:'Needs your answer',card:{t:'choices',options:OPTIONS,rec:0,question:QUESTION},at,confirmed:true}:{kind:'finished',label:'Response ready',card:{t:'answer'},at,confirmed:true};
  row.seenAt=at+1;row.mtimeMs=at;
 };
 let visit=0;
 const open=async(width,{reading=true}={})=>{
  await page.setViewport({width,height:width<900?844:900});
  await page.goto(base+'/?decision='+width+'-'+(++visit)+'#/');
  // a reading spot saved at the top of this conversation, as if you had scrolled up in it earlier
  await page.evaluate((i,on)=>{const r=JSON.parse(localStorage.getItem('pc-reading')||'{}');if(on)r[i]={top:0,bottom:false};else delete r[i];localStorage.setItem('pc-reading',JSON.stringify(r));const v=JSON.parse(localStorage.getItem('pc-viewed')||'{}');v[i]=Date.now()+60000;localStorage.setItem('pc-viewed',JSON.stringify(v));},id,reading);
  await page.goto(base+'/?decision='+width+'-'+(++visit)+'#/chat/'+id);await page.waitForSelector('#msgs .m-asst');
  await new Promise(r=>setTimeout(r,400));
 };
 const banner=()=>page.$eval('#decision-open',b=>b.hidden?null:{title:b.querySelector('.wb-title')?.textContent,note:b.querySelector('.wb-note')?.textContent,acts:b.querySelectorAll('.wb-act').length,lines:Math.round(b.querySelector('.wb-title').getBoundingClientRect().height/parseFloat(getComputedStyle(b.querySelector('.wb-title')).lineHeight)),height:Math.round(b.getBoundingClientRect().height),cta:b.querySelector('.wb-cta')?.textContent,inside:b.getBoundingClientRect().right<=innerWidth&&b.getBoundingClientRect().left>=0,tall:[...b.querySelectorAll('button')].every(x=>x.getBoundingClientRect().height>=36)});
 const cardOnScreen=()=>page.$eval('#msgs',m=>{const c=m.querySelector('[data-choices]:not([hidden])');if(!c)return false;const r=c.getBoundingClientRect(),v=m.closest('main.scroll').getBoundingClientRect();return r.bottom>v.top&&r.top<v.bottom;});
 const toTop=()=>page.$eval('main.scroll',s=>{s.scrollTop=0;s.dispatchEvent(new Event('scroll'));});
 try{
  for(const width of [1440,390]){
   console.log('Decision banner: opens at the question, not a saved reading spot, at '+width);
   decide();await open(width);
   assert.ok(await cardOnScreen(),'the suggested replies are on screen when the conversation opens');
   assert.equal(await banner(),null,'no banner while the card itself is in view');

   console.log('Decision banner: scrolled up, the banner repeats the question at '+width);
   await toTop();await page.waitForSelector('#decision-open:not([hidden])');
   const b=await banner();
   assert.ok(b.lines<=2,'the question takes at most two lines');assert.ok(b.height<=(width<600?170:110),'the banner stays compact: '+b.height+'px');
   delete b.lines;delete b.height;
   assert.deepEqual(b,{title:'The next move is yours in the consoles. Both are laid out in the console checklist.',note:'Your reply options are under the latest message.',acts:0,cta:'Show question',inside:true,tall:true});
   await scan('banner-'+width,'#decision-open');
   await page.screenshot({path:path.join(out,'decision-banner-'+width+'.png')});

   console.log('Decision banner: Show question moves to the card and the banner leaves at '+width);
   await page.click('#decision-open .wb-cta');await page.waitForSelector('#decision-open',{hidden:true});
   assert.ok(await cardOnScreen());
   console.log('Decision banner: a tap anywhere on the banner does the same at '+width);
   await toTop();await page.waitForSelector('#decision-open:not([hidden])');
   await page.click('#decision-open .wb-title');await page.waitForSelector('#decision-open',{hidden:true});
   assert.ok(await cardOnScreen());
  }

  console.log('Decision banner: the dark workbench');
  await page.evaluate(()=>PocketTheme.setPreference('dark'));await page.waitForFunction(()=>document.documentElement.dataset.theme!=='light');
  await toTop();await page.waitForSelector('#decision-open:not([hidden])');
  await scan('banner-dark','#decision-open');await page.screenshot({path:path.join(out,'decision-banner-dark-390.png')});
  await page.evaluate(()=>PocketTheme.setPreference('light'));await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');

  console.log('Decision banner: a reply tapped on the card sends it and nothing is left above');
  decide();await open(1440);
  const before=received.length;
  await page.click('[data-choices]:not([hidden]) .choice:nth-of-type(2)');
  for(let i=0;i<80&&received.length===before;i++)await new Promise(r=>setTimeout(r,50));
  assert.equal(received.at(-1)?.text,OPTIONS[1]);
  await toTop();await new Promise(r=>setTimeout(r,200));assert.equal(await banner(),null);

  console.log('Decision banner: typing your own answer takes the banner away with the card');
  decide();await open(1440);await page.type('#box','x');await toTop();
  await new Promise(r=>setTimeout(r,200));assert.equal(await banner(),null);

  console.log('Decision banner: a reply that asks nothing keeps the reading spot and shows no banner');
  decide({choices:false});await open(1440);
  assert.equal(await page.$eval('main.scroll',s=>s.scrollTop),0,'the saved reading spot is kept');
  assert.equal(await banner(),null);

  assert.deepEqual(errors,[]);
 } finally {
  row.state=saved.state;row.mtimeMs=saved.mtimeMs;if(saved.seenAt)row.seenAt=saved.seenAt;else delete row.seenAt;conversations.set(id,saved.messages);
  await context.close();
 }
}
