// 1.191 On screen: the list row and the tab of every conversation showing carry a clay bar, the main conversation's
// and each split pane's. The marks follow a pane as it opens, changes conversation, swaps with the main one, hides for
// lack of room and closes. Runs against browser.mjs's fixtures.
// POCKET_ONSCREEN_ONLY=1 runs these checks alone.
// POCKET_DESIGN_SCANNER: the impeccable detector on each scanned view; its findings are written beside the screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
export async function runOnScreenRegressions({browser,base,rows,out}) {
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const main=rows.find(r=>r.state.kind==='idle').id,second=rows.find(r=>r.state.kind==='finished').id,third=rows.find(r=>r.state.kind==='failed').id;
 const scan=async(name,sel)=>{const s=await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});await s.evaluate(e=>e.remove());const r=await page.evaluate(sel=>axe.run(sel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}),sel);assert.deepEqual(r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(', ')),[],'axe '+name);
  if(process.env.POCKET_DESIGN_SCANNER){await page.evaluate(()=>{window.__IMPECCABLE_CONFIG__={autoScan:false};});if(!await page.evaluate(()=>Boolean(window.impeccableDetectAsync))){const t=await page.addScriptTag({path:process.env.POCKET_DESIGN_SCANNER});await t.evaluate(e=>e.remove());}fs.writeFileSync(path.join(out,'on-screen-design-'+name+'.json'),JSON.stringify(await page.evaluate(()=>window.impeccableDetectAsync({scrollOffscreen:false})),null,1));}
 };
 let visit=0;const open=async(width,chat)=>{await page.setViewport({width,height:width<900?844:900});await page.goto(base+'/?onscreen='+width+'-'+(++visit)+'#/chat/'+chat);await page.waitForSelector('#msgs .m-asst');};
 // What the rail and the tab strip mark: per marked row or tab, its class, what a screen reader is told, and the bar as drawn.
 const marks=()=>page.evaluate(()=>{
  const clay=getComputedStyle(document.documentElement).getPropertyValue('--clay').trim();
  const probe=document.createElement('i');probe.style.color=clay;document.body.append(probe);const clayRgb=getComputedStyle(probe).color;probe.remove();
  const bar=(el,pseudo)=>{const s=getComputedStyle(el,pseudo);return s.content==='none'?null:{w:s.width,h:s.height,clay:s.backgroundColor===clayRgb,still:s.animationName==='none'};};
  const raised=el=>getComputedStyle(el).backgroundColor;
  const rows=[...document.querySelectorAll('.rail .session-item')].filter(r=>r.matches('.cur,.beside')||getComputedStyle(r,'::before').content!=='none')
   .map(r=>({id:r.dataset.item,cls:r.classList.contains('cur')?'cur':r.classList.contains('beside')?'beside':'',current:r.querySelector('button.row').getAttribute('aria-current'),bar:bar(r,'::before'),bg:raised(r)}));
  const tabs=[...document.querySelectorAll('#open-sessions .open-session')].filter(t=>t.matches('.current,.beside')||getComputedStyle(t,'::after').content!=='none')
   .map(t=>({id:t.dataset.tab,cls:t.classList.contains('current')?'current':t.classList.contains('beside')?'beside':'',current:t.querySelector('a').getAttribute('aria-current'),beside:/ · Open beside/.test(t.querySelector('a').title),bar:bar(t,'::after'),bg:raised(t)}));
  return {rows,tabs,plain:raised(document.querySelector('.rail .session-item:not(.cur):not(.beside):not(.agent-session)'))};
 });
 const ROW_BAR={w:'3px',clay:true,still:true},TAB_BAR={h:'2px',clay:true,still:true};
 const rowBar=b=>({w:b?.w,clay:b?.clay,still:b?.still}),tabBar=b=>({h:b?.h,clay:b?.clay,still:b?.still});
 const paneFrame=async()=>(await page.$('#panes iframe')).contentFrame();
 try {
  console.log('On screen: one conversation, its row and its tab carry the clay bar');
  // Open the two other conversations first, so each has a tab; the last one opened is the main conversation.
  await open(1440,second);await open(1440,third);await open(1440,main);
  await page.waitForSelector('.rail .session-item.cur');
  let m=await marks();
  assert.deepEqual(m.rows.map(r=>[r.id,r.cls,r.current]),[[main,'cur','page']]);
  assert.deepEqual(rowBar(m.rows[0].bar),ROW_BAR);
  assert.notEqual(m.rows[0].bg,m.plain,'the raised surface stays under the bar');
  assert.deepEqual(m.tabs.map(t=>[t.id,t.cls,t.current,t.beside]),[[main,'current','page',false]]);
  assert.deepEqual(tabBar(m.tabs[0].bar),TAB_BAR);
  await scan('single-1440','.rail');await scan('single-tabs-1440','#open-sessions');
  await page.screenshot({path:path.join(out,'on-screen-single-1440.png')});

  console.log('On screen: a conversation opened beside is marked on its row and its tab at once');
  await page.evaluate(i=>openBeside(i),second);await page.waitForSelector('#panes iframe');
  await (await paneFrame()).waitForSelector('#msgs .m-asst');
  m=await marks();
  assert.deepEqual(m.rows.map(r=>[r.id,r.cls,r.current]).sort(),[[main,'cur','page'],[second,'beside','true']].sort());
  for(const r of m.rows){assert.deepEqual(rowBar(r.bar),ROW_BAR,r.cls);assert.notEqual(r.bg,m.plain,r.cls);}
  assert.deepEqual(m.tabs.map(t=>[t.id,t.cls,t.current,t.beside]).sort(),[[main,'current','page',false],[second,'beside','true',true]].sort());
  for(const t of m.tabs)assert.deepEqual(tabBar(t.bar),TAB_BAR,t.cls);
  const [cur,bes]=['current','beside'].map(c=>m.tabs.find(t=>t.cls===c));
  assert.notEqual(cur.bg,bes.bg,'only the main area\'s tab is raised');
  await scan('split-1440','.rail');await scan('split-tabs-1440','#open-sessions');
  await page.screenshot({path:path.join(out,'on-screen-split-1440.png')});

  console.log('On screen: the marks survive a refresh of the list');
  await page.evaluate(()=>refreshSessions());await new Promise(r=>setTimeout(r,400));
  m=await marks();
  assert.deepEqual(m.rows.map(r=>[r.id,r.cls]).sort(),[[main,'cur'],[second,'beside']].sort());

  console.log('On screen: the pane moves to another conversation and the mark follows it');
  const pane=await paneFrame();
  // The list refreshes every few seconds and would bring the mark along by itself. This listener runs right after the
  // app's own, in the same dispatch, so it sees whether the mark moved with the pane's route.
  await page.evaluate(i=>{window.onScreenAtRoute=null;addEventListener('message',e=>{if(e.data?.pocketPane==='route'&&e.data.id===i&&window.onScreenAtRoute===null)window.onScreenAtRoute=Boolean(document.querySelector(`.rail .session-item[data-item="${i}"]`)?.classList.contains('beside'));});},third);
  await pane.evaluate(i=>{location.hash='#/chat/'+i;},third);
  await page.waitForFunction(()=>window.onScreenAtRoute!==null);
  assert.equal(await page.evaluate(()=>window.onScreenAtRoute),true,'the mark moves when the pane does, not at the next refresh of the list');
  await page.waitForFunction(i=>document.querySelector(`.rail .session-item[data-item="${i}"]`)?.classList.contains('beside'),{},third);
  m=await marks();
  assert.deepEqual(m.rows.map(r=>[r.id,r.cls,r.current]).sort(),[[main,'cur','page'],[third,'beside','true']].sort());
  assert.deepEqual(m.tabs.map(t=>[t.id,t.cls]).sort(),[[main,'current'],[third,'beside']].sort());
  assert.equal(await page.$eval(`.rail .session-item[data-item="${second}"] button.row`,b=>b.getAttribute('aria-current')),null);

  console.log('On screen: swapping the pane with the main conversation swaps the marks');
  await (await paneFrame()).waitForSelector('#pane-main');
  await (await paneFrame()).click('#pane-main');
  await page.waitForFunction(i=>document.querySelector(`.rail .session-item[data-item="${i}"]`)?.classList.contains('cur'),{},third);
  await page.waitForFunction(i=>document.querySelector(`.rail .session-item[data-item="${i}"]`)?.classList.contains('beside'),{},main);
  m=await marks();
  assert.deepEqual(m.rows.map(r=>[r.id,r.cls,r.current]).sort(),[[third,'cur','page'],[main,'beside','true']].sort());
  assert.deepEqual(m.tabs.map(t=>[t.id,t.cls]).sort(),[[third,'current'],[main,'beside']].sort());

  console.log('On screen: a pane hidden for lack of room is not marked, and is marked again when it returns');
  await page.setViewport({width:1000,height:900});
  await page.waitForFunction(()=>document.querySelector('#panes .split-pane')?.hidden);
  await page.waitForFunction(()=>!document.querySelector('.rail .session-item.beside'));
  m=await marks();
  assert.deepEqual(m.rows.map(r=>[r.id,r.cls]),[[third,'cur']]);assert.deepEqual(m.tabs.map(t=>[t.id,t.cls]),[[third,'current']]);
  await page.setViewport({width:1440,height:900});
  await page.waitForFunction(()=>document.querySelector('.rail .session-item.beside'));
  m=await marks();
  assert.deepEqual(m.rows.map(r=>[r.id,r.cls]).sort(),[[third,'cur'],[main,'beside']].sort());

  console.log('On screen: the dark workbench, then closing the pane takes its mark away');
  await page.evaluate(()=>PocketTheme.setPreference('dark'));await page.waitForFunction(()=>document.documentElement.dataset.theme!=='light');
  m=await marks();
  for(const r of m.rows){assert.deepEqual(rowBar(r.bar),ROW_BAR,'dark '+r.cls);assert.notEqual(r.bg,m.plain,'dark '+r.cls);}
  for(const t of m.tabs)assert.deepEqual(tabBar(t.bar),TAB_BAR,'dark '+t.cls);
  await scan('split-dark-1440','.rail');await scan('split-tabs-dark-1440','#open-sessions');
  await page.screenshot({path:path.join(out,'on-screen-split-dark-1440.png')});
  await page.evaluate(()=>PocketTheme.setPreference('light'));await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await (await paneFrame()).click('#pane-close');
  await page.waitForFunction(()=>!document.querySelector('#panes iframe'));
  m=await marks();
  assert.deepEqual(m.rows.map(r=>[r.id,r.cls,r.current]),[[third,'cur','page']]);
  assert.deepEqual(m.tabs.map(t=>[t.id,t.cls]),[[third,'current']]);
  assert.equal(await page.$eval(`.rail .session-item[data-item="${main}"] button.row`,b=>b.getAttribute('aria-current')),null);

  assert.deepEqual(errors,[]);
 } finally {
  await context.close();
 }
}
