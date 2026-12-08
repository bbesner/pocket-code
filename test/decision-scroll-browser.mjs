// End-of-reply actions stay in the transcript. Opening a pending decision shows its card, even with a saved reading spot.
// POCKET_DECISION_ONLY=1 runs these checks alone.
// POCKET_DESIGN_SCANNER: the impeccable detector on each scanned view; its findings are written beside the screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const QUESTION='The next move is yours in the consoles. Both are laid out in [the console checklist](https://example.com/checklist).';
const OPTIONS=['The keys are in the Vault, test and swap them','I revoked the six keys, re-test them','Draft a follow-up to the vendor','Add a task for tomorrow 9 AM'];
export async function runDecisionScrollRegressions({browser,base,rows,out,conversations,received}) {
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
 const cardOnScreen=()=>page.$eval('#msgs',m=>{const c=m.querySelector('[data-choices]:not([hidden])');if(!c)return false;const r=c.getBoundingClientRect(),v=m.closest('main.scroll').getBoundingClientRect();return r.bottom>v.top&&r.top<v.bottom;});
 const toTop=()=>page.$eval('main.scroll',s=>{s.scrollTop=0;s.dispatchEvent(new Event('scroll'));});
 try{
  for(const width of [1440,390]){
   console.log('Decision card: open at the pending reply and scroll through history at '+width);
   decide();await open(width);
   assert.ok(await cardOnScreen(), 'the pending card is visible despite an older saved position');
   await toTop();
   assert.equal(await cardOnScreen(), false, 'the card scrolls away with the reply');
   assert.equal(await page.$('.question-banner:not([hidden])'), null, 'scrolling up leaves the header clear');
   await page.screenshot({path:path.join(out,'decision-history-'+width+'.png')});
   await page.$eval('main.scroll', s => { s.scrollTop = s.scrollHeight; });
   assert.ok(await cardOnScreen(), 'scrolling back to the reply reveals its actions');
   await scan('inline-'+width,'[data-choices]:not([hidden])');
  }

  decide();await open(1440);
  const before=received.length;
  await page.click('[data-choices]:not([hidden]) .choice:nth-of-type(2)');
  for(let i=0;i<80&&received.length===before;i++)await new Promise(r=>setTimeout(r,50));
  assert.equal(received.at(-1)?.text,OPTIONS[1]);

  decide({choices:false});await open(1440);
  assert.equal(await page.$eval('main.scroll',s=>s.scrollTop),0,'an already-read reply keeps its saved reading spot');
  assert.deepEqual(errors,[]);
 } finally {
  row.state=saved.state;row.mtimeMs=saved.mtimeMs;if(saved.seenAt)row.seenAt=saved.seenAt;else delete row.seenAt;conversations.set(id,saved.messages);
  await context.close();
 }
}
