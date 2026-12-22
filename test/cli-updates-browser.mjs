import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
export async function runCliUpdateRegressions({browser,base,out}){
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 let state,posts=[],offline=false;
 const reset=()=>{state={enabled:true,timeZone:'America/New_York',hour:4,checkedAt:Date.now(),checking:false,job:null,pocket:{key:'pocket',name:'Pocket Code',enabled:true,installed:'1.107.1',latest:'1.108.0',available:true,notes:'https://github.com/bbesner/pocket-code/releases/tag/v1.108.0',guide:'https://github.com/bbesner/pocket-code/blob/main/docs/operations.md#upgrade-an-existing-installation'},providers:[{key:'claude',name:'Claude Code',installed:'2.0.0',latest:'2.1.0',available:true,canUpgrade:true,notes:'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md'},{key:'codex',name:'Codex',installed:'0.150.0',latest:'0.151.0',available:true,canUpgrade:true,notes:'https://github.com/openai/codex/releases'}]};posts=[];};reset();
 await page.setRequestInterception(true);
 page.on('request',req=>{const url=new URL(req.url());if(!url.pathname.startsWith('/api/cli-updates'))return req.continue();
  if(offline)return req.respond({status:503,contentType:'application/json',body:'{"error":"Update status unavailable"}'});
  let body={};
  if(req.method()==='POST'){body=JSON.parse(req.postData());posts.push(body);
   if(url.pathname.endsWith('/upgrade')){state.job={id:'job-one',running:true,phase:'testing',results:[],selections:body.selections};if(body.pocket)state.pocket.self.pending={to:body.pocket,waitingFor:'cli',busy:0,since:Date.now()};}
   if(url.pathname.endsWith('/pocket'))state.pocket.self.job={id:'self-one',running:true,phase:'restarting',from:state.pocket.installed,to:state.pocket.latest};
   if(url.pathname.endsWith('/pocket/cancel'))state.pocket.self.pending=null;}
  // 1.124.3: a POST answers as server.mjs does. Check now and Upgrade return the plain snapshot, without the older
  // conversations or Pocket's self-update (only GET adds those); /pocket adds self; /switch answers with a message.
  const {self,...pocket}=state.pocket||{},reply=url.pathname.endsWith('/switch')?{stopping:false,message:'Old process closing. The next turn will use the updated CLI.'}
   :{...state,pocket:state.pocket&&{...pocket,...(url.pathname.endsWith('/pocket')||url.pathname.endsWith('/pocket/cancel')||body.pocket?{self}:{})},providers:state.providers.map(({older,olderSessions,...p})=>p)};
  return req.respond({status:req.method()==='POST'?202:200,contentType:'application/json',body:JSON.stringify(req.method()==='POST'?reply:state)});
 });
 try{
  for(const width of [390,1440]){
   reset();await page.setViewport({width,height:900,isMobile:width<700,hasTouch:width<700});await page.goto(base);await page.waitForSelector('[data-id]');
   await page.evaluate(()=>pollCliUpdates());await page.waitForSelector('.cli-update-notice:not([hidden])');assert.equal(posts.length,0,'discovery must never upgrade');
   assert.equal(await page.$eval('.cli-update-notice',e=>e.textContent),'Pocket Code, Claude Code and Codex updates available. Review');
   await page.click('.cli-update-notice');await page.waitForSelector('#cli-upgrade:not([disabled])');await new Promise(r=>setTimeout(r,350));
   assert.match(await page.$eval('#pocket-update-row',e=>e.textContent),/Installed: 1\.107\.1 · Available: 1\.108\.0/);
   assert.equal(await page.$eval('#pocket-update-row a[href*="operations.md"]',e=>e.textContent),'How to update');
   assert.equal(await page.$('#pocket-update-row input,#pocket-update-row button'),null,'Pocket Code is announced, not installed from the sheet');
   assert.match(await page.$eval('#cli-schedule',e=>e.textContent),/^Checks for Pocket Code every 2 hours, and for the CLIs daily at 4:00 a.m. \(America\/New_York\)\./);
   assert.equal(await page.$$eval('[data-cli-select]:checked',es=>es.length),2);
   // 1.180: every row with something newer carries the same amber mark, in words, and the line above the buttons says what is left.
   assert.deepEqual(await page.$$eval('.cli-update-row h3',es=>es.map(e=>e.textContent)),['Pocket Code Update available','Claude Code Update available','Codex Update available']);
   assert.equal(await page.$eval('#cli-left',e=>e.textContent),'Still to update: Claude Code, Codex and Pocket Code (installed from the server).');
   assert.equal(await page.$eval('#cli-left',e=>e.classList.contains('done')),false);
   await page.screenshot({path:path.join(out,`cli-updates-${width}.png`)});
   await page.addScriptTag({path:path.resolve('node_modules/axe-core/axe.min.js')});
   const axe=await page.evaluate(async()=>axe.run('.cli-updates-sheet',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}));assert.deepEqual(axe.violations.map(x=>({id:x.id,nodes:x.nodes.map(n=>n.target)})),[]);
   await page.screenshot({path:path.join(out,`cli-updates-${width}.png`)});
   if(process.env.POCKET_DESIGN_SCANNER){await page.evaluate(()=>{window.__IMPECCABLE_CONFIG__={autoScan:false};});await page.addScriptTag({path:process.env.POCKET_DESIGN_SCANNER});fs.writeFileSync(path.join(out,`cli-updates-design-${width}.json`),JSON.stringify(await page.evaluate(()=>window.impeccableDetectAsync({scrollOffscreen:false})),null,2));}
   assert.ok(await page.$eval('.cli-updates-sheet',e=>e.getBoundingClientRect().width)<=width,'sheet fits');
   await page.$eval('[data-cli-select="codex"]',e=>e.scrollIntoView({block:'center'}));await page.click('[data-cli-select="codex"]');await page.click('#cli-upgrade');await page.waitForFunction(()=>document.querySelector('#cli-job').textContent.includes('Testing'));
   assert.deepEqual(posts,[{selections:[{key:'claude',version:'2.1.0'}]}]);assert.equal(await page.$eval('#cli-upgrade',e=>e.disabled),true);
   assert.equal(await page.$eval('#cli-left',e=>e.textContent),'Still to update: Codex and Pocket Code (installed from the server).','the one being installed is no longer counted as left');
   await page.click('#cli-later');await page.reload();await page.waitForSelector('[data-id]');await page.evaluate(()=>pollCliUpdates());await page.click('.cli-update-notice');await page.waitForFunction(()=>document.querySelector('#cli-job').textContent.includes('Testing'));
   state.job={id:'job-one',running:false,phase:'failed',results:[],error:'Compatibility check failed. Previous version retained.'};
   await page.waitForFunction(()=>document.querySelector('#cli-job').textContent.includes('Previous version retained.'));
   await page.keyboard.press('Escape');assert.equal(await page.$('.cli-updates-sheet'),null);
   assert.equal(posts.length,1,'reopening does not repeat installation');
  }
  // Antigravity alone should announce itself, install the displayed version and name it in the result.
  for(const width of [390,1440]){
   reset();state.pocket.available=false;state.providers.forEach(p=>p.available=false);
   const agy={key:'antigravity',name:'Antigravity CLI',installed:'1.5.20',latest:'1.5.30',available:true,canUpgrade:true,notes:'https://antigravity.google/docs/changelog/'};
   state.providers.push(agy);
   await page.setViewport({width,height:900,isMobile:width<700,hasTouch:width<700});await page.goto(base);await page.waitForSelector('[data-id]');
   await page.evaluate(()=>pollCliUpdates());await page.waitForSelector('.cli-update-notice:not([hidden])');
   assert.equal(await page.$eval('.cli-update-notice',e=>e.textContent),'Antigravity CLI update available. Review');
   await page.click('.cli-update-notice');await page.waitForSelector('[data-cli-select="antigravity"]:checked');
   const row='#cli-name-antigravity';
   await new Promise(r=>setTimeout(r,350));
   await page.$eval(row,e=>e.scrollIntoView({block:'center'}));
   assert.match(await page.$eval(row,e=>e.parentElement.textContent),/Installed: 1.5.20 · Available: 1.5.30/);
   await page.addScriptTag({path:path.resolve('node_modules/axe-core/axe.min.js')});
   const axe=await page.evaluate(async()=>axe.run('.cli-updates-sheet',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}));
   assert.deepEqual(axe.violations.map(x=>x.nodes.map(n=>n.failureSummary+" "+n.target)),[]);
   await page.screenshot({path:path.join(out,`cli-agy-${width}.png`)});
   await page.click('#cli-upgrade');await page.waitForFunction(()=>document.querySelector('#cli-job').textContent.includes('Testing'));
   assert.deepEqual(posts,[{selections:[{key:agy.key,version:agy.latest}]}]);
   state.job={id:'done-'+width,phase:'complete',results:[{key:agy.key,version:agy.latest}]};
   agy.previous=agy.installed;agy.installed=agy.latest;agy.available=false;
   await page.waitForSelector('[data-cli-rollback="antigravity"]');
   assert.match(await page.$eval('#cli-job',e=>e.textContent),/Completed: Antigravity CLI 1.5.30/);
   await page.keyboard.press('Escape');
  }
  // A failed first load still has a working retry. An explicit check populates selection.
  offline=true;await page.evaluate(()=>openCliUpdates());await page.waitForFunction(()=>document.querySelector('#cli-update-error').textContent.includes('Could not load'));
  assert.equal(await page.$eval('#cli-check',e=>e.disabled),false);offline=false;reset();await page.click('#cli-check');await page.waitForSelector('#cli-upgrade:not([disabled])');
  // The success notice is visible after a closed-browser completion and read only once.
  await page.keyboard.press('Escape');state.providers.forEach(p=>{p.installed=p.latest;p.available=false;});state.job={id:'success-job',running:false,phase:'complete',results:[{key:'claude',version:'2.1.0'}]};
  await page.evaluate(()=>pollCliUpdates());assert.match(await page.$eval('.cli-update-notice',e=>e.textContent),/complete/);await page.click('.cli-update-notice');await page.waitForFunction(()=>document.querySelector('#cli-job').textContent.includes('Upgrade complete'));
  await page.keyboard.press('Escape');state.job=null;
  // Pocket Code alone: the notice still appears, and goes once the server runs the release.
  await page.evaluate(()=>pollCliUpdates());assert.equal(await page.$eval('.cli-update-notice',e=>e.textContent),'Pocket Code update available. Review');
  state.pocket={...state.pocket,installed:'1.108.0',available:false};await page.evaluate(()=>pollCliUpdates());assert.equal(await page.$eval('.cli-update-notice',e=>e.hidden),true);
  state.providers[0].olderSessions=1;state.providers[0].older=[{key:'claude',id:'12345678-1234-1234-1234-123456789abc',title:'Review invoices',busy:false,version:'2.0.0'}];
  state.providers[1].olderSessions=1;state.providers[1].older=[{key:'codex',id:'cx:12345678-1234-1234-1234-123456789abd',title:'Build report',busy:true,version:'0.150.0'}];
  await page.evaluate(()=>pollCliUpdates());await page.waitForFunction(()=>document.querySelector('.cli-update-notice')?.textContent.includes('2 conversations'));
  await page.click('.cli-update-notice');await page.waitForSelector('[data-cli-switch]');
  assert.equal(await page.$$eval('[data-cli-switch]',es=>es.length),2);
  assert.deepEqual(await page.$$eval('.cli-older-session .update-badge',es=>es.map(e=>e.textContent)),['Restart pending','Restart pending']);
  assert.equal(await page.$$eval('[data-cli-switch].set',es=>es.length),2,'the switch buttons are outlined, not plain');
  assert.equal(await page.$eval('#cli-left',e=>e.textContent),'2 conversations are still on an earlier CLI.');
  assert.match(await page.$eval('.cli-updates-sheet',e=>e.textContent),/Restarting Pocket keeps those processes/);
  assert.match(await page.$eval('[data-cli-interrupt="true"]',e=>e.textContent),/Stop work & switch/);
  await page.setViewport({width:390,height:900,isMobile:false,hasTouch:false});
  await new Promise(r=>setTimeout(r,350)); // let the sheet's entrance finish before contrast is measured
  assert.ok(await page.$eval('.cli-updates-sheet',e=>e.getBoundingClientRect().width)<=390);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'older session actions fit the phone');
  await page.addScriptTag({path:path.resolve('node_modules/axe-core/axe.min.js')});
  const olderAxe=await page.evaluate(async()=>axe.run('.cli-updates-sheet',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}));
  assert.deepEqual(olderAxe.violations.map(x=>({id:x.id,nodes:x.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})),[]);
  await page.screenshot({path:path.join(out,'cli-updates-older-390.png')});
  if(process.env.POCKET_DESIGN_SCANNER){await page.addScriptTag({path:process.env.POCKET_DESIGN_SCANNER});fs.writeFileSync(path.join(out,'cli-updates-older-design-390.json'),JSON.stringify(await page.evaluate(()=>window.impeccableDetectAsync({scrollOffscreen:false})),null,2));}
  await page.$eval('[data-cli-interrupt="false"]',e=>e.scrollIntoView({block:'center'}));
  // The click handler posts asynchronously; wait for the request so a slow runner cannot read the earlier check's {}.
  const switched=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/api/cli-updates/switch'),{timeout:10000});
  await page.click('[data-cli-interrupt="false"]');await switched;
  assert.deepEqual(posts.at(-1),{key:'claude',id:state.providers[0].older[0].id,interrupt:false});
  // 1.123: an install whose owner opted in (POCKET_SELF_UPDATE=1) updates Pocket Code from the sheet.
  await page.keyboard.press('Escape');reset();state.providers.forEach(p=>{p.installed=p.latest;p.available=false;});
  state.pocket.self={enabled:true,available:true,reason:null,job:null};
  await page.evaluate(()=>pollCliUpdates());await page.click('.cli-update-notice');await page.waitForSelector('#pocket-select');
  assert.equal(await page.$eval('#pocket-select',e=>e.parentElement.textContent.trim()),'Update to 1.108.0');assert.equal(await page.$eval('#pocket-select',e=>e.checked),true);
  assert.equal(await page.$eval('#cli-upgrade',e=>e.hidden||e.disabled),false,'Upgrade selected installs Pocket Code when it is the only thing ticked');
  assert.equal(await page.$eval('#cli-left',e=>e.textContent),'Still to update: Pocket Code.');
  await page.click('#pocket-select');assert.equal(await page.$eval('#cli-upgrade',e=>e.disabled),true,'nothing ticked, nothing to install');await page.click('#pocket-select');
  assert.equal(await page.$('#pocket-update-row a[href*="operations.md"]'),null,'no operator guide when the owner installs it');
  assert.match(await page.$eval('#pocket-update-row',e=>e.textContent),/You install its updates here/);
  let asked='';const onDialog=d=>{asked=d.message();d.accept();};page.on('dialog',onDialog);
  const updated=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/api/cli-updates/pocket'),{timeout:10000});
  await page.click('#cli-upgrade');await updated;page.off('dialog',onDialog);
  assert.match(asked,/^Update Pocket Code to 1\.108\.0\?/);assert.match(asked,/goes back to 1\.107\.1/);assert.deepEqual(posts.at(-1),{version:'1.108.0',wait:true});
  await page.waitForFunction(()=>document.querySelector('#pocket-self-status')?.textContent.includes('Restarting Pocket'));
  assert.equal(await page.$('#pocket-select'),null,'no second update while one runs');
  assert.deepEqual(await page.$$eval('.update-steps li',es=>es.map(e=>e.className+':'+e.textContent)),['done:Check done','done:Back up done','done:Install done','now:Restart']);
  assert.equal(await page.$eval('.update-steps [aria-current="step"]',e=>e.textContent),'Restart');
  assert.equal(await page.$eval('#cli-left',e=>e.textContent),'','what is being installed is not listed as left');
  offline=true;await new Promise(r=>setTimeout(r,2500));
  assert.equal(await page.$eval('#cli-update-error',e=>e.textContent),'','the server going away mid-update is not shown as an error');offline=false;
  state.pocket={...state.pocket,installed:'1.108.0',available:false,self:{...state.pocket.self,job:{id:'self-one',running:false,phase:'complete',from:'1.107.1',to:'1.108.0'}}};
  await page.waitForFunction(()=>document.querySelector('#pocket-self-status')?.textContent==='Updated to 1.108.0.');
  assert.equal(await page.$('.update-steps'),null,'the steps are for an update that is running');
  await page.waitForFunction(()=>document.querySelector('#cli-left').textContent==='Nothing left to do. Everything here is up to date.');
  assert.equal(await page.$eval('#cli-left',e=>e.classList.contains('done')),true);assert.equal(await page.$('.cli-updates-sheet .update-badge:not([hidden])'),null,'no amber mark when nothing is left');
  assert.equal(await page.$eval('#cli-upgrade',e=>e.hidden),true);
  await page.setViewport({width:390,height:900,isMobile:false,hasTouch:false});await new Promise(r=>setTimeout(r,350));
  await page.addScriptTag({path:path.resolve('node_modules/axe-core/axe.min.js')});
  const selfAxe=await page.evaluate(async()=>axe.run('.cli-updates-sheet',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}));
  assert.deepEqual(selfAxe.violations.map(x=>({id:x.id,nodes:x.nodes.map(n=>n.target)})),[]);
  state.pocket={...state.pocket,installed:'1.107.1',available:true,self:{...state.pocket.self,job:{id:'self-two',running:false,phase:'failed',from:'1.107.1',to:'1.108.0',error:'1.108.0 did not start, so Pocket went back to 1.107.1.'}}};
  await page.waitForFunction(()=>document.querySelector('#pocket-self-status')?.textContent.includes('went back to 1.107.1'));
  assert.ok(await page.$('#pocket-select'),'after a failure the owner can try again');
  await page.$eval('#pocket-update-row',e=>e.scrollIntoView({block:'center'}));await page.screenshot({path:path.join(out,'cli-updates-self-390.png')});
  if(process.env.POCKET_DESIGN_SCANNER){await page.addScriptTag({path:process.env.POCKET_DESIGN_SCANNER});fs.writeFileSync(path.join(out,'cli-updates-self-design-390.json'),JSON.stringify(await page.evaluate(()=>window.impeccableDetectAsync({scrollOffscreen:false})),null,2));}
  state.pocket.self={enabled:true,available:false,reason:'Pocket is not running under PM2 here, so it cannot restart itself. Update it from the server.',job:null};
  await page.waitForFunction(()=>document.querySelector('#pocket-update-row').textContent.includes('not running under PM2'));
  assert.equal(await page.$('#pocket-select'),null);
  // 1.124.3: Check now keeps the Update button and the older conversations on screen. The POST answers without them;
  // rendering that reply swapped the button for the operator's How to update and dropped the Switch now list.
  await page.keyboard.press('Escape');reset();state.pocket.self={enabled:true,available:true,reason:null,job:null};
  state.providers[0].olderSessions=1;state.providers[0].older=[{key:'claude',id:'12345678-1234-1234-1234-123456789abc',title:'Review invoices',busy:false,version:'2.0.0'}];
  await page.evaluate(()=>pollCliUpdates());await page.click('.cli-update-notice');await page.waitForSelector('#pocket-select');await page.waitForSelector('[data-cli-switch]');
  await page.evaluate(()=>{window.__cliLost=[];const sh=document.querySelector('.cli-updates-sheet');new MutationObserver(()=>{
   if(!sh.querySelector('#pocket-select'))window.__cliLost.push('Update choice');if(sh.querySelector('#pocket-update-row a[href*="operations.md"]'))window.__cliLost.push('How to update');if(!sh.querySelector('[data-cli-switch]'))window.__cliLost.push('Switch now');}).observe(sh,{subtree:true,childList:true});});
  const checked=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/api/cli-updates/check'),{timeout:10000});
  await page.click('#cli-check');await checked;await page.waitForFunction(()=>!document.querySelector('#cli-check').disabled);await new Promise(r=>setTimeout(r,300));
  assert.deepEqual([...new Set(await page.evaluate(()=>window.__cliLost))],[],'nothing the GET view shows goes missing after Check now');
  assert.equal(await page.$eval('#pocket-select',e=>e.parentElement.textContent.trim()),'Update to 1.108.0');
  await page.keyboard.press('Escape');
  // 1.180: one press installs the CLIs and Pocket Code. Pocket Code goes last and says what it waits for; Cancel takes it back.
  const axeSheet=async label=>{await page.addScriptTag({path:path.resolve('node_modules/axe-core/axe.min.js')});
   const r=await page.evaluate(async()=>axe.run('.cli-updates-sheet',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}));
   assert.deepEqual(r.violations.map(x=>({id:x.id,nodes:x.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})),[],label);};
  const shot=async name=>{for(const theme of ['dark','light']){await page.evaluate(t=>{document.documentElement.dataset.theme=t;},theme);await new Promise(r=>setTimeout(r,120));
    await axeSheet(name+' '+theme);await page.screenshot({path:path.join(out,`cli-updates-${name}-${theme}.png`)});
    // POCKET_DESIGN_SCANNER_BIN (impeccable's launcher): the detector reads the page as it stands, through the browser's own port.
    if(process.env.POCKET_DESIGN_SCANNER_BIN){const scan=spawnSync(process.env.POCKET_DESIGN_SCANNER_BIN,['detect','--cdp',new URL(browser.wsEndpoint()).port,'--target',base,'--json'],{encoding:'utf8'});
     if(scan.error||scan.status===1)throw scan.error||Error(scan.stderr);fs.writeFileSync(path.join(out,`cli-updates-${name}-${theme}-design.json`),scan.stdout);}}};
  const says=(sel,text)=>page.waitForFunction((sel,text)=>document.querySelector(sel)?.textContent===text,{timeout:10000},sel,text);
  const theme0=await page.evaluate(()=>document.documentElement.dataset.theme||'');
  for(const width of [390,1440]){
   reset();state.pocket.self={enabled:true,available:true,reason:null,job:null,pending:null,stopped:null};
   state.chrome={latest:'0.6.2',tag:'v1.164.0',error:'',devices:[{id:'bd-office',name:'Office desktop',installed:'0.6.0',available:true}]};
   state.providers[0].olderSessions=1;state.providers[0].older=[{key:'claude',id:'12345678-1234-1234-1234-123456789abc',title:'Review invoices',busy:false,version:'2.0.0'}];
   await page.setViewport({width,height:900,isMobile:false,hasTouch:false});await page.goto(base);await page.waitForSelector('[data-id]');
   await page.evaluate(()=>pollCliUpdates());await page.waitForSelector('.cli-update-notice:not([hidden])');await page.click('.cli-update-notice');
   await page.waitForSelector('#pocket-select');await page.waitForSelector('#cli-upgrade:not([disabled])');await new Promise(r=>setTimeout(r,350));
   assert.deepEqual(await page.$$eval('.cli-updates-sheet .update-badge:not([hidden])',es=>es.map(e=>e.textContent)),['Update available','Update available','Update available','Restart pending','Update available'],'Pocket Code, Pocket for Chrome, Claude Code, its earlier conversation, Codex');
   assert.equal(await page.$eval('#cli-left',e=>e.textContent),'Still to update: Claude Code, Codex, Pocket Code and Pocket for Chrome. 1 conversation is still on an earlier CLI.');
   // The line and the buttons stay in view however long the sheet is.
   const box=await page.$eval('#cli-left',e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,h:innerHeight};});assert.ok(box.top>0&&box.bottom<box.h,'what is left stays on screen: '+JSON.stringify(box));
   // The marks hold their line and their size next to a long name.
   const badge=await page.$eval('#cli-name-pocket .update-badge',e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return {h:r.height,size:parseFloat(c.fontSize),weight:c.fontWeight};});
   assert.ok(badge.h>=20&&badge.size>=12,'the mark is readable: '+JSON.stringify(badge));
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'nothing runs off the side');
   await shot('all-'+width);
   let asked='';const onAsk=d=>{asked=d.message();d.accept();};page.on('dialog',onAsk);
   const sent=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/api/cli-updates/upgrade'),{timeout:10000});
   await page.click('#cli-upgrade');await sent;page.off('dialog',onAsk);
   assert.match(asked,/^Upgrade Claude Code and Codex, then update Pocket Code to 1\.108\.0\? Pocket Code goes last, once the CLIs are done and no reply is running\./);assert.match(asked,/goes back to 1\.107\.1/);
   assert.deepEqual(posts.at(-1),{selections:[{key:'claude',version:'2.1.0'},{key:'codex',version:'0.151.0'}],pocket:'1.108.0'});
   await says('#pocket-wait','Waiting for the CLI upgrade to finish. Pocket Code updates after it.');
   assert.equal(await page.$eval('#pocket-cancel',e=>e.textContent),'Cancel update');assert.equal(await page.$('#pocket-select'),null);
   assert.equal(await page.$eval('#cli-upgrade',e=>e.disabled),true);
   await says('#cli-left','Still to update: Pocket for Chrome. 1 conversation is still on an earlier CLI.');
   assert.deepEqual(await page.$$eval('.cli-updates-sheet .update-badge:not([hidden])',es=>es.map(e=>e.textContent)),['Update available','Restart pending'],'only what still needs the owner keeps its mark: Pocket for Chrome and the earlier conversation');
   // The CLIs are done; two replies are still running, so Pocket Code waits and says for how many.
   state.providers.forEach(p=>{p.installed=p.latest;p.available=false;});state.job={id:'job-one',running:false,phase:'complete',results:[{key:'claude',version:'2.1.0'},{key:'codex',version:'0.151.0'}]};
   state.pocket.self.pending={to:'1.108.0',waitingFor:'replies',busy:2,since:Date.now()};
   await says('#pocket-wait','Waiting for 2 replies to finish before Pocket Code can update.');
   assert.equal(await page.$('#cli-name-pocket .update-badge'),null,'an update that is waiting its turn is in hand');
   await page.$eval('#pocket-update-row',e=>e.scrollIntoView({block:'start'}));await shot('waiting-'+width);
   state.pocket.self.pending.busy=1;await says('#pocket-wait','Waiting for 1 reply to finish before Pocket Code can update.');
   // Cancel is one press and puts the choice back.
   const cancelled=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/api/cli-updates/pocket/cancel'),{timeout:10000});
   await page.click('#pocket-cancel');await cancelled;await page.waitForSelector('#pocket-select');
   assert.equal(await page.$('#pocket-wait'),null);assert.equal(await page.$('#pocket-cancel'),null);assert.equal(await page.$eval('#pocket-select',e=>e.checked),true);
   assert.equal(await page.$eval('#cli-name-pocket .update-badge',e=>e.textContent),'Update available','cancelled, so it needs the owner again');
   // Its own steps while it runs: the script's phases, one marked at a time.
   const step=async(phase,extra={})=>{state.pocket.self.job={id:'self-run',running:true,phase,from:'1.107.1',to:'1.108.0',...extra};};
   await step('backing-up');await says('#pocket-self-status','Backing up Pocket’s data…');
   assert.deepEqual(await page.$$eval('.update-steps li',es=>es.map(e=>e.className+':'+e.textContent)),['done:Check done','now:Back up',':Install',':Restart']);
   await step('installing');await says('#pocket-self-status','Installing 1.108.0…');
   assert.equal(await page.$eval('.update-steps [aria-current="step"]',e=>e.textContent),'Install');
   assert.ok(await page.$eval('.update-steps',e=>e.getBoundingClientRect().height)<30,'the four steps fit one line');
   await page.$eval('#pocket-update-row',e=>e.scrollIntoView({block:'start'}));await shot('steps-'+width);
   await step('waiting',{busy:2});await says('#pocket-self-status','1.108.0 is installed. Waiting for 2 replies to finish before Pocket restarts.');
   assert.equal(await page.$eval('.update-steps [aria-current="step"]',e=>e.textContent),'Restart');assert.ok(await page.$('.update-steps .now .ember.dim'),'waiting, not working');
   // An update that gave up waiting says so in the row and offers the choice again.
   state.pocket.self={enabled:true,available:true,reason:null,job:null,pending:null,stopped:{to:'1.108.0',error:'Replies kept running for 30 minutes, so Pocket Code was not updated. It stays on 1.107.1. Update it again when they finish.',at:Date.now()}};
   await says('#pocket-stopped','Replies kept running for 30 minutes, so Pocket Code was not updated. It stays on 1.107.1. Update it again when they finish.');
   assert.ok(await page.$('#pocket-select'));assert.equal(await page.$('.update-steps'),null);
   await page.keyboard.press('Escape');await page.evaluate(()=>pollCliUpdates());
   await page.waitForFunction(()=>document.querySelector('.cli-update-notice')?.textContent==='Pocket Code was not updated. View details');
   state.pocket.self.stopped=null;state.pocket.self.pending={to:'1.108.0',waitingFor:'replies',busy:1,since:Date.now()};state.job=null;
   await page.evaluate(()=>pollCliUpdates());await page.waitForFunction(()=>document.querySelector('.cli-update-notice')?.textContent==='Pocket Code is waiting to update. View progress');
   state.pocket.self.pending=null;state.pocket.self.job={id:'self-run',running:true,phase:'installing',from:'1.107.1',to:'1.108.0'};
   await page.evaluate(()=>pollCliUpdates());await page.waitForFunction(()=>document.querySelector('.cli-update-notice')?.textContent==='Pocket Code is updating. View progress');
  }
  await page.evaluate(t=>{if(t)document.documentElement.dataset.theme=t;else delete document.documentElement.dataset.theme;},theme0);
  assert.deepEqual(errors,[]);console.log('CLI update browser checks passed: review, explicit selection, reconnect, failure, retry, success, accessibility at 390/1440; Pocket Code self-update (choice, confirm, steps, restart, done, failure, unavailable); 1.180 marks, what is left, one press for CLIs and Pocket Code, waiting and Cancel, both themes.');
 }finally{await page.close();}
}
