// Follow the visible Settings category or session-setup disclosure before using a
// control. Existing behavior tests exercise the same controls through the new UI.
export async function clickControl(page, selector, options) {
 const section=await page.$eval(selector,e=>{
  const inFoldedRow = !e.getClientRects().length && e.closest('.phone-conversation');
  const disclosure = inFoldedRow && (e.closest('#tbar') ? '#composer-toggle' : e.closest('.chat-statebar') || e.id==='findb' ? '#header-toggle' : null);
  return {disclosure,chip:Boolean(e.closest('#tbar')),category:e.closest('[data-settings-panel]')?.dataset.settingsPanel,setup:Boolean(e.closest('#new-setup')&&!e.closest('summary')&&!e.closest('#new-setup').open)};
 }).catch(()=>null);
 if (section?.disclosure && await page.$(section.disclosure+'[aria-expanded="false"]')) await page.click(section.disclosure);
 if(section?.category){
  const hidden=await page.$eval(`[data-settings-panel="${section.category}"]`,e=>e.hidden);
  if(hidden)await openSettingsPage(page,section.category);
 }
 if(section?.setup)await page.click('#choose-workspace');
 if(section?.chip)await standsStill(page,selector);
 return clickAttached(page,selector,options);
}

// The chips under the message box fill in as their answers arrive (the project's name, the voice button), and each one
// moves those after it. Since 1.164.1 a conversation is on the page before they are all in, so a click measured just
// then lands beside its chip. Wait until the chip has kept its place for 150 ms; after 3 s click anyway.
async function standsStill(page, selector) {
 await page.evaluate(async selector=>{
  const place=()=>{const e=document.querySelector(selector);if(!e)return null;const r=e.getBoundingClientRect();return [r.left,r.top,r.width].join();};
  let was=place(),since=performance.now();const end=since+3000;
  while(was!==null&&performance.now()<end&&performance.now()-since<150){
   await new Promise(r=>setTimeout(r,25));const now=place();if(now!==was){was=now;since=performance.now();}
  }
 },selector).catch(()=>{});
}

// A click finds the element, then scrolls to it, then measures it, then clicks. The session list repaints its filter
// buttons and rows on every refresh (the 5-second poll, a seen marker, a stream event), and a repaint after the find
// fails the click though an identical control is on the page: before the scroll with "Node is detached from document"
// (the 1.160.1 release check, the Attention filter), after it with "Node is either not clickable or not an Element"
// (the same check on main an hour later: a removed node has no box to measure). Puppeteer raises both before any mouse
// event, so clicking the control that replaced it cannot click twice. The second message is also what a hidden control
// gets, so it is retried only when the node that was tried has left the page. Any other failure is the test's to
// report, and so is a control that keeps being replaced.
const BEFORE_THE_MOUSE=/detached from document|not clickable or not an Element/i;
export async function clickAttached(page, selector, options, tries=3) {
 for(let n=1;;n++){
  const handle=await page.$(selector);
  if(!handle)throw new Error(`No element found for selector: ${selector}`);
  try{return await handle.click(options);}
  catch(e){
   const replaced=BEFORE_THE_MOUSE.test(String(e?.message))&&!(await handle.evaluate(el=>el.isConnected).catch(()=>false));
   if(n>=tries||!replaced)throw e;
   await page.waitForSelector(selector);
  }
  finally{await handle.dispose().catch(()=>{});}
 }
}

// Screenshot one element without resizing the page. Puppeteer captures an element "beyond the viewport" by default,
// and for that Chrome resizes the page for a moment (to 1x1 here) and back. Every media query flips with it, and the
// app answers: below 1280 px a docked Results panel becomes a sheet over the page (workspace.js), and it stays a
// sheet when the width comes back, so the next click lands on its scrim (the Files "Split" step, 1.119). An element
// that fits in the viewport is captured inside it, and the page must not see a resize; a taller one keeps the old way.
export async function elementShot(handle, options={}) {
 const fits=await handle.evaluate(e=>{const r=e.getBoundingClientRect();return r.width<=innerWidth&&r.height<=innerHeight;});
 if(!fits)return handle.screenshot(options);
 await handle.evaluate(()=>{window.__shotResizes=0;if(!window.__shotWatch){window.__shotWatch=true;addEventListener('resize',()=>{window.__shotResizes++;});}});
 const shot=await handle.screenshot({...options,captureBeyondViewport:false});
 const resizes=await handle.evaluate(()=>window.__shotResizes);
 if(resizes)throw new Error(`the element screenshot resized the page ${resizes} time(s)`);
 return shot;
}

// 1.124.9: open a Settings page from wherever the sheet is: back to the index, then the page (a feature page through
// Features, by its ›).
export async function openSettingsPage(page, key) {
 const parent=await page.$eval(`[data-settings-panel="${key}"]`,e=>e.dataset.settingsParent||'');
 if(!await page.$eval(`[data-settings-panel="${key}"]`,e=>e.hidden))return;
 while(!await page.$eval('.settings-index',e=>!e.hidden))await page.click('#settings-back');
 if(parent){await page.click(`.settings-index [data-settings-category="${parent}"]`);await page.waitForSelector(`[data-settings-panel="${parent}"]:not([hidden])`);}
 await page.click(`[data-settings-panel] [data-settings-category="${key}"], .settings-index [data-settings-category="${key}"]`);
 await page.waitForSelector(`[data-settings-panel="${key}"]:not([hidden])`);
}

// 1.124.9: a Settings row moved between pages, so a test names the row and is taken to the page that holds it (the
// first match outside the unplaced rows), the way a person would get there. Opens Settings first if it is closed.
export async function showSetting(page, selector, { category = '' } = {}) {
 if(!await page.$('.settings-sheet'))await page.evaluate(c=>settingsSheet(c?{category:c}:undefined),category);
 await page.waitForFunction(s=>[...document.querySelectorAll(s)].some(e=>!e.closest('.settings-unplaced')),{},selector);
 const key=await page.$$eval(selector,es=>es.find(e=>!e.closest('.settings-unplaced'))?.closest('[data-settings-panel]')?.dataset.settingsPanel||'');
 if(key)await openSettingsPage(page,key);
 return page.waitForFunction(s=>[...document.querySelectorAll(s)].some(e=>!e.closest('.settings-unplaced')&&e.getClientRects().length),{},selector);
}
