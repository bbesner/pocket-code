// Project mode (conductor), 1.106: the card's switch and its disabled state, Done when and Works in, a step's "Passes when",
// the Conductor/Solo start on New, the conversation's chip and sheet, the model sheet's Default and note, the handoff offer
// size and the handoff card's project line. Nothing beyond the switch shows for a project with the mode off or a
// conversation without projectMode. Runs inside test/browser.mjs (or alone with POCKET_PROJECT_MODE_ONLY=1) on its fixtures.
// Screenshots go to `out`, plus /tmp/project-mode-shots when POCKET_PROJECT_MODE_SHOTS names a folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {clickControl} from './ui-controls.mjs';
import {modelPanel} from './model-panel.mjs';

const LINE='Conversations in this project start with the top model as lead. It plans, hands the work to cheaper models and checks the results.';
const NONE='Needs a top model (Fable or GPT Astra) offered on this server.';
const NOTE='Changing the model restarts the lead without its reasoning. A handoff carries the work over cleanly.';
const WAREHOUSE='warehouse-stock-report',SUPPLIER='supplier-inventory-import';

export async function runProjectModeRegressions({browser,base,rows,out,repo,settings,modes,boardActs,conversations}){
 const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 const shots=process.env.POCKET_PROJECT_MODE_SHOTS;if(shots)fs.mkdirSync(shots,{recursive:true});
 // POCKET_PROJECT_MODE_DOM=<dir>: each shot also saves the rendered page as static HTML (scripts out, app.css inline), for a detector URL scan.
 const dom=process.env.POCKET_PROJECT_MODE_DOM;if(dom)fs.mkdirSync(dom,{recursive:true});
 const css=fs.readFileSync(path.join(repo,'public/app.css'),'utf8');
 const saveDom=async name=>{if(!dom)return;const html=await page.evaluate(()=>{const d=document.documentElement.cloneNode(true);d.querySelectorAll('script,link[rel=stylesheet],link[rel=manifest]').forEach(e=>e.remove());return '<!doctype html>'+d.outerHTML;});fs.writeFileSync(path.join(dom,name+'.html'),html.replace('</head>','<style>'+css+'</style></head>'));};
 const shot=async (name,top)=>{if(top)await page.evaluate(()=>{const m=document.getElementById('projects-main');if(m)m.scrollTop=0;document.querySelectorAll('#toast').forEach(t=>t.hidden=true);});await page.screenshot({path:path.join(out,'project-mode-'+name+'.png')});if(shots)await page.screenshot({path:path.join(shots,name+'.png')});await saveDom(name);};
 const axe=async sel=>{const s=await page.addScriptTag({path:path.join(repo,'node_modules/axe-core/axe.min.js')});await s.evaluate(e=>e.remove());
  const r=await page.evaluate(sel=>axe.run(sel,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','best-practice']}}),sel);
  assert.deepEqual(r.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[],'axe '+sel);};
 const noOverflow=async label=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no sideways scroll: '+label);
 const view=async(width)=>page.setViewport({width,height:width<900?844:900,isMobile:width<700,hasTouch:width<700});
 const reset=()=>page.evaluate(()=>fetch('/api/board/reset',{method:'POST'}));
 const lastAct=()=>boardActs.at(-1);
 const closeSheet=async()=>{await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.scrim'));};
 const card=async id=>{await page.goto(base+'/?pm='+Math.random().toString(36).slice(2)+'#/projects/'+id);await page.waitForSelector('.project-card [data-mode]');};
 const sections=()=>page.$$eval('.project-card .project-field h2',e=>e.map(h=>h.textContent.trim()));
 const prev={projects:settings.projects,handoffAt:settings.handoffAt,assistantMode:settings.assistantMode,conductor:modes.conductor,conductorStart:modes.conductorStart,projectMode:modes.projectMode,handoffs:modes.handoffs};
 settings.projects=true;modes.conductor={claude:'Fable 5.1',codex:'GPT-6 Astra'};
 const fourth=rows.find(r=>r.state.kind==='finished').id,idle=rows.find(r=>r.state.kind==='idle').id;
 let savedFourth=null;
 try{
  await page.goto(base+'/#/all');await page.waitForSelector('[data-id]');await reset();

  console.log('Linked project in the conversation list and running conversation');
  await view(1440);
  const running=rows.find(r=>r.state.kind==='running').id;
  const railLabel=id=>`#rail [data-id="${id}"] .session-project`;
  const projectLink='#chat-project-link';
  await page.goto(base+'/#/chat/'+running);
  await page.waitForSelector(railLabel(running),{visible:true});
  assert.match(await page.$eval(railLabel(running),el=>el.textContent),/Project · Warehouse stock report/);
  assert.equal(await page.$(railLabel(fourth)),null,'a shared workspace alone has no project flag');
  await page.waitForSelector(projectLink,{visible:true});
  assert.equal(await page.$eval(projectLink,el=>el.hash),'#/projects/'+WAREHOUSE);
  await shot('linked-conversation-1440');
  await view(390);await noOverflow('phone with a linked project');
  await clickControl(page,'#header-toggle');
  await page.waitForSelector(projectLink,{visible:true});
  await axe(projectLink);await shot('linked-conversation-390');
  await clickControl(page,projectLink);await page.waitForSelector('.project-card');
  assert.equal(new URL(page.url()).hash,'#/projects/'+WAREHOUSE);
  settings.projects=false;
  await page.goto(base+'/?projects=off#/chat/'+running);
  await page.waitForSelector('#ctitle');
  assert.equal(await page.$eval(projectLink,el=>el.hidden),true);
  assert.equal(await page.$('.row .session-project'),null);
  settings.projects=true;
  await page.evaluate(()=>localStorage.removeItem('pc-header-collapsed'));

  console.log('Project mode: the switch on a card with the mode off, and nothing else');
  await view(1440);await card(WAREHOUSE);
  assert.deepEqual(await page.$eval('[data-mode]',b=>({pressed:b.getAttribute('aria-pressed'),disabled:b.getAttribute('aria-disabled'),text:b.textContent.replace(/\s+/g,' ').trim()})),{pressed:'false',disabled:null,text:'Conductor mode'+LINE});
  assert.ok(!(await sections()).some(h=>/Done when|Works in/.test(h)),'mode off: no Done when or Works in');
  assert.equal(await page.$('.task-pass'),null,'no step checks yet');
  await axe('.project-card');await shot('card-off-1440',true);

  console.log('Project mode: toggling sends update with mode and the card revision');
  const rev=await page.evaluate(id=>projectById(id).revision,WAREHOUSE);
  await clickControl(page,'[data-mode]');await page.waitForFunction(()=>document.querySelector('[data-mode]')?.getAttribute('aria-pressed')==='true');
  assert.deepEqual(lastAct(),{action:'update',mode:'conductor',project:WAREHOUSE,expected_revision:rev});
  assert.deepEqual(await sections(),['Where we left off','Next','Done when','Works in']);
  assert.deepEqual(await page.$$eval('.project-card .project-field .project-empty',e=>e.map(x=>x.textContent)).then(x=>x.filter(t=>t==='Not set.')).then(x=>x.length),2,'unset Done when and Works in read Not set.');

  console.log('Project mode: Edit saves Done when and Works in');
  await clickControl(page,'.project-actions [data-edit]');await page.waitForSelector('.project-editor #pe-done');
  assert.equal(await page.$eval('#pe-done-help',e=>e.textContent),'What finished looks like, as something that can be checked.');
  assert.equal(await page.$eval('#pe-works-help',e=>e.textContent),"Folders and web addresses the lead may change without asking. The project's directory is always included.");
  assert.equal(await page.$eval('#pe-done',e=>e.maxLength),600);
  await page.type('#pe-done','Aisle 4 matches the stock ledger and the adjustment is posted.');
  await page.type('#pe-works','/workspaces/warehouse-tools\n\n  https://staging.example.test/stock  \n');
  await axe('.project-editor');await shot('edit-form-1440');
  await clickControl(page,'.project-editor button.primary');await page.waitForFunction(()=>!document.querySelector('.project-editor'));
  const saved=lastAct();assert.equal(saved.action,'update');assert.equal(saved.doneWhen,'Aisle 4 matches the stock ledger and the adjustment is posted.');
  assert.deepEqual(saved.worksIn,['/workspaces/warehouse-tools','https://staging.example.test/stock'],'one place per line, trimmed, blanks dropped');
  await page.waitForFunction(()=>document.querySelectorAll('.project-works .ledger').length===2);
  assert.match(await page.$eval('.project-card',e=>e.textContent),/Aisle 4 matches the stock ledger and the adjustment is posted\./);
  assert.equal(await page.$eval('.project-works a.ledger',a=>a.getAttribute('href')),'https://staging.example.test/stock');

  console.log('Project mode: a step\'s Passes when shows and saves');
  const step=await page.evaluate(id=>projectById(id).tasks.find(t=>!t.done).id,WAREHOUSE);
  await clickControl(page,`[data-task-more="${step}"]`);await page.waitForSelector('.sheet [data-edit]');await clickControl(page,'.sheet [data-edit]');
  await page.waitForSelector('#step-check');await page.type('#step-check','The recount sheet totals match the stock ledger');
  await axe('.sheet');await clickControl(page,'.sheet button.primary');
  await page.waitForSelector('.task-pass');
  assert.deepEqual((({action,task,check,text})=>({action,task,check,text}))(lastAct()),{action:'task-update',task:step,check:'The recount sheet totals match the stock ledger',text:'Recount aisle 4 excluding Friday delivery'});
  assert.equal(await page.$eval('.task-pass',e=>e.textContent),'Passes when: The recount sheet totals match the stock ledger');
  assert.match(await page.evaluate(id=>projectBriefing(projectById(id)),WAREHOUSE),/Done when: Aisle 4 matches the stock ledger[^\n]*\nWorks in: \/workspaces\/warehouse-tools, https:\/\/staging\.example\.test\/stock[\s\S]*- Recount aisle 4 excluding Friday delivery \(step [a-z0-9]+; passes when: The recount sheet totals match the stock ledger\)[\s\S]*--done-when[\s\S]*task add "…" --check/);
  await axe('.project-card');await noOverflow('card on 1440');await shot('card-on-1440',true);

  console.log('Project mode: the card at 360, 390 and 768');
  for(const w of [360,390,768]){await view(w);await card(WAREHOUSE);await page.waitForSelector('.task-pass');await noOverflow('card '+w);await axe('.project-card');
   assert.ok((await page.$eval('[data-mode]',b=>b.getBoundingClientRect().height))>=44,'44px switch at '+w);
   if(w===390){await shot('card-on-390',true);await clickControl(page,'.project-actions [data-edit]');await page.waitForSelector('.project-editor #pe-done');await noOverflow('edit 390');await shot('edit-form-390');await closeSheet();}}

  console.log('Project mode: no top model on the server turns the switch off, with the reason');
  modes.conductor={claude:null,codex:null};await view(1440);await card(SUPPLIER);
  assert.deepEqual(await page.$eval('[data-mode]',b=>({pressed:b.getAttribute('aria-pressed'),disabled:b.getAttribute('aria-disabled'),sub:b.querySelector('.sub').textContent})),{pressed:'false',disabled:'true',sub:NONE});
  const n=boardActs.length;await clickControl(page,'[data-mode]');await page.waitForFunction(()=>/needs a top model/.test(document.querySelector('#toast')?.textContent||''));
  assert.equal(boardActs.length,n,'nothing is sent');assert.ok(!(await sections()).some(h=>/Done when|Works in/.test(h)));
  await axe('.project-card');await shot('card-disabled-1440',true);
  await view(390);await card(SUPPLIER);await shot('card-disabled-390',true);await view(1440);
  modes.conductor={claude:'Fable 5.1',codex:'GPT-6 Astra'};

  console.log('Project mode: Start conversation on a Conductor project offers Conductor (default) and Solo');
  let started=null;await page.setRequestInterception(true);
  const onRequest=r=>{if(r.url().endsWith('/api/new')&&r.method()==='POST'){started=JSON.parse(r.postData());r.respond({status:202,contentType:'application/json',body:JSON.stringify({id:fourth})});}else r.continue();};
  page.on('request',onRequest);
  // A model and effort left picked on New from an earlier start: the Conductor start must not send them.
  const sticky=await page.evaluate(()=>{const m=MODELS.filter(x=>x[0]!=='default').at(-1)[0];localStorage.setItem('pc-prefs-new',JSON.stringify({model:m,effort:'medium'}));return {model:m,effort:'medium'};});
  await card(WAREHOUSE);await clickControl(page,'.project-actions [data-start]');await page.waitForSelector('#new-start-mode:not([hidden])');
  await page.waitForFunction(()=>tb?.prefs.model==='default'&&tb.prefs.effort==='default');
  assert.deepEqual(await page.evaluate(()=>(({model,effort})=>({model,effort}))(JSON.parse(localStorage.getItem('pc-prefs-new')))),sticky,'Default here is not saved over the picks');
  assert.match(await page.$eval('#task-context',e=>e.textContent),/Start Conductor · Fable 5\.1 leads/);
  // 1.106.1: the start shows as a chip beside the project chip, and Model and Effort name what it runs (the owner saw his
  // server default, Opus 5.5, here and took the start for an ordinary one).
  assert.equal(await page.$eval('#new-mode',e=>e.hidden?'hidden':e.textContent),'Conductor');
  assert.equal(await page.evaluate(()=>document.getElementById('new-project').nextElementSibling.id),'new-mode','beside the project chip');
  assert.match(await page.$eval('#c-model',e=>e.textContent),/Fable 5\.1/,'New: Default names the lead');
  assert.match(await page.$eval('#c-model',e=>e.textContent),/ · High$/,'New: Default effort is High');
  await shot('start-chips-1440');
  await clickControl(page,'#c-model');await page.waitForSelector('.sheet [data-v="default"]');
  assert.equal(await page.$eval('.sheet [data-v="default"] .sub',e=>e.textContent),"Fable 5.1 · this project's lead");
  assert.equal(await page.$eval('.sheet .sheet-note',e=>e.textContent),'Default is the lead. Another model here runs in its place, still as Conductor.');
  assert.match(await page.$eval('.model-sheet .mp-effort-note',e=>e.textContent),/^High · this project's Conductor start\./);await closeSheet();
  await clickControl(page,'#new-mode');await page.waitForSelector('.sheet [data-v="solo"]');
  assert.deepEqual(await page.$$eval('.sheet [data-v]',e=>e.map(o=>[o.dataset.v,o.classList.contains('sel'),o.querySelector('.sub').textContent])),
   [['conductor',true,'Fable 5.1 leads at high effort and hands out the work'],['solo',false,'Opus 5.5 does the work itself. For a small task.']]);
  await axe('.sheet');await shot('start-chip-sheet-1440');
  await clickControl(page,'.sheet [data-v="solo"]');await page.waitForFunction(()=>!document.querySelector('.scrim'));
  assert.equal(await page.$eval('#new-mode',e=>e.textContent),'Solo');
  assert.match(await page.$eval('#c-model',e=>e.textContent),/Opus 5\.5/,'Solo: Default names its model');assert.match(await page.$eval('#c-model',e=>e.textContent),/ · High$/);
  assert.match(await page.$eval('#task-context',e=>e.textContent),/Start Solo/,'the setup summary follows the chip');
  await clickControl(page,'#new-mode');await page.waitForSelector('.sheet [data-v="conductor"]');await clickControl(page,'.sheet [data-v="conductor"]');await page.waitForFunction(()=>!document.querySelector('.scrim'));
  assert.match(await page.$eval('#c-model',e=>e.textContent),/Fable 5\.1/);
  await clickControl(page,'#choose-workspace');await page.waitForSelector('#spick .row',{visible:true});
  assert.deepEqual(await page.$$eval('#spick .row',e=>e.map(r=>[r.dataset.s,r.getAttribute('aria-checked'),r.textContent.replace(/\s+/g,' ').trim()])),
   [['conductor','true','ConductorFable 5.1 leads at high effort and hands out the work'],['solo','false','SoloOne model does the work itself. For a small task.']]);
  await axe('#new-setup');await noOverflow('new 1440');await page.$eval('#new-setup',e=>e.scrollIntoView({block:'start'}));await shot('start-1440');
  console.log('Project mode: Codex names its own lead; an agent without one starts as usual');
  await modelPanel(page).agent('codex');assert.match(await page.$eval('#spick-lead',e=>e.textContent),/^GPT-6 Astra leads/);
  assert.match(await page.$eval('#c-model',e=>e.textContent),/GPT-6 Astra/,'Codex: Default names its lead');
  // New reads the card's mode and the leads again from the board, so the server's answer (no Codex lead) wins over the tap.
  modes.conductor={claude:'Fable 5.1',codex:null};
  await page.evaluate(()=>route());await page.waitForSelector('#new-start-mode:not([hidden])');await page.waitForFunction(()=>document.getElementById('spick').hidden);
  modes.conductor={claude:'Fable 5.1',codex:'GPT-6 Astra'};
  assert.equal(await page.$eval('#spick',e=>e.hidden),true);
  assert.equal(await page.$eval('#new-start-none',e=>e.textContent),'Codex has no top model on this server, so this conversation starts as usual.');
  assert.equal(await page.$eval('#new-mode',e=>e.hidden),true,'no start chip where the start does not apply');
  assert.doesNotMatch(await page.$eval('#c-model',e=>e.textContent),/Astra/,'and Default is the usual one');
  assert.doesNotMatch(await page.$eval('#task-context',e=>e.textContent),/Start/);
  await clickControl(page,'#choose-workspace');
  const offered=await modelPanel(page).agents();await modelPanel(page).close();
  if(offered.includes('acp')){await modelPanel(page).agent('acp');
   assert.equal(await page.$eval('#new-start-none',e=>e.textContent),'OpenRouter conversations start as usual. Conductor mode runs on Claude Code and Codex.','the engine reports projectMode false');}
  await modelPanel(page).agent('claude');
  console.log('Project mode: Solo is sent as projectStart');
  await clickControl(page,'#spick [data-s="solo"]');assert.equal(await page.$eval('#spick [data-s="solo"]',e=>e.getAttribute('aria-checked')),'true');
  assert.match(await page.$eval('#task-context',e=>e.textContent),/Start Solo/);
  await clickControl(page,'#start');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.equal(started.projectStart,'solo');assert.equal(started.project,WAREHOUSE);assert.equal(started.provider,'claude');
  assert.equal(started.model,undefined,'the sticky model is not sent');assert.equal(started.effort,undefined,'the sticky effort is not sent');
  // The saved effort stays underneath. (The Claude model was dropped earlier by the visit to Codex, which has always reset
  // a pick the other agent cannot run.)
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('pc-prefs-new')).effort),sticky.effort,'the saved effort stays underneath');
  console.log('Project mode: a model and effort picked on that screen are sent');
  await card(WAREHOUSE);await clickControl(page,'.project-actions [data-start]');await page.waitForSelector('#new-start-mode:not([hidden])');
  await page.waitForFunction(()=>tb?.prefs.model==='default');
  const mp=modelPanel(page);await mp.open();
  const picked=await page.$eval('.model-sheet .mp-models [data-v]:not([data-v="default"])',e=>e.dataset.v);await mp.model(picked);
  await mp.effort('high');
  started=null;await clickControl(page,'#start');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.equal(started.model,picked);assert.equal(started.effort,'high');assert.equal(started.projectStart,'conductor');

  console.log('Project mode: the Start control at 390, and removing the link removes it');
  await view(390);await card(WAREHOUSE);await clickControl(page,'.project-actions [data-start]');await page.waitForSelector('#new-start-mode:not([hidden])');
  await clickControl(page,'#choose-workspace');await page.waitForSelector('#spick .row',{visible:true});
  assert.equal(await page.$eval('#spick [data-s="conductor"]',e=>e.getAttribute('aria-checked')),'true','each start defaults to Conductor');
  await noOverflow('new 390');await axe('#new-setup');await page.$eval('#new-setup',e=>e.scrollIntoView({block:'start'}));await shot('start-390');
  await clickControl(page,'#new-project');await page.waitForSelector('.sheet [data-yes]');await clickControl(page,'.sheet [data-yes]');
  await page.waitForFunction(()=>document.querySelector('#new-start-mode').hidden);assert.doesNotMatch(await page.$eval('#task-context',e=>e.textContent),/Start/);
  console.log('Project mode: a project with the mode off gets no Start control');
  await view(1440);await card(SUPPLIER);await clickControl(page,'.project-actions [data-start]');await page.waitForSelector('#new-project:not([hidden])');
  assert.equal(await page.$eval('#new-start-mode',e=>e.hidden),true);
  assert.equal(await page.$eval('#new-mode',e=>e.hidden),true);
  await page.evaluate(()=>{localStorage.removeItem('pc-new-start');});
  page.off('request',onRequest);await page.setRequestInterception(false);

  console.log('Project mode: the project options sheet says how Start begins and switches the mode (1.106.1)');
  const options=async()=>{await page.goto(base+'/?pm='+Math.random().toString(36).slice(2)+'#/projects');await page.waitForSelector(`[data-project-more="${WAREHOUSE}"]`);
   await clickControl(page,`[data-project-more="${WAREHOUSE}"]`);await page.waitForSelector('.sheet [data-start]');
   return page.$$eval('.sheet [data-start],.sheet [data-mode]',e=>e.map(b=>[b.firstElementChild.nextElementSibling.firstChild.textContent,b.querySelector('.sub').textContent]));};
  assert.deepEqual(await options(),[['Start a conversation','Conductor: Fable 5.1 leads. Briefed on where the project stands, linked to it'],
   ['Turn off Conductor mode','Conversations here go back to your usual model at their next reply']]);
  await axe('.sheet');await shot('options-1440');
  await clickControl(page,'.sheet [data-mode]');await page.waitForFunction(()=>!document.querySelector('.scrim'));
  await page.waitForFunction(p=>projectById(p)?.mode!=='conductor',{},WAREHOUSE);assert.deepEqual([lastAct().action,lastAct().mode],['update','off']);
  assert.deepEqual(await options(),[['Start a conversation','A new conversation briefed on where the project stands, linked to it'],
   ['Turn on Conductor mode','New conversations here start with Fable 5.1 as lead, handing the work to cheaper models']]);
  await clickControl(page,'.sheet [data-mode]');await page.waitForFunction(()=>!document.querySelector('.scrim'));
  await page.waitForFunction(p=>projectById(p)?.mode==='conductor',{},WAREHOUSE);assert.deepEqual([lastAct().action,lastAct().mode],['update','conductor']);
  await clickControl(page,`[data-project-more="${WAREHOUSE}"]`);await page.waitForSelector('.sheet [data-start]');await clickControl(page,'.sheet [data-start]');
  await page.waitForSelector('#new-mode:not([hidden])');assert.match(await page.$eval('#c-model',e=>e.textContent),/Fable 5\.1/,'Start from the sheet is a Conductor start');
  await page.evaluate(()=>{localStorage.removeItem('pc-new-start');});

  // 1.107.1 (owner request): the sidebar's Projects list is there on New too. Start from its ⋯ while New was open set the hash New
  // already had, nothing re-rendered, and the screen stayed a plain New with no project, no Conductor and no briefing.
  console.log('Project mode: Start from the sidebar while New is open');
  await page.evaluate(()=>{['pc-new-start','pc-draft-new','pc-new-briefing-new'].forEach(k=>localStorage.removeItem(k));localStorage.setItem('pc-rail-view',JSON.stringify('projects'));localStorage.setItem('pc-rail','"open"');});
  await page.goto(base+'/?pm=railnew#/new');await page.waitForSelector(`#rail [data-project-more="${WAREHOUSE}"]`);
  assert.equal(await page.$eval('#new-project',e=>e.hidden),true);assert.equal(await page.$eval('#first',e=>e.value),'');
  await clickControl(page,`#rail [data-project-more="${WAREHOUSE}"]`);await page.waitForSelector('.sheet [data-start]');await clickControl(page,'.sheet [data-start]');
  await page.waitForSelector('#new-project:not([hidden])');await page.waitForSelector('#new-mode:not([hidden])');
  assert.match(await page.$eval('#first',e=>e.value),/Remaining steps|Earlier conversations|pocket-board/,'the briefing is in the box');
  assert.match(await page.$eval('#c-model',e=>e.textContent),/Fable 5\.1/,'and the lead is the model');
  await page.evaluate(()=>{['pc-new-start','pc-draft-new','pc-new-briefing-new'].forEach(k=>localStorage.removeItem(k));localStorage.setItem('pc-rail-view',JSON.stringify('sessions'));});

  console.log('Project mode: a start the server could not link says so');
  modes.projectLinkError='This project already has 50 conversations. Unlink one first.';
  try{
   await card(WAREHOUSE);await clickControl(page,'.project-actions [data-start]');await page.waitForSelector('#new-start-mode:not([hidden])');
   await clickControl(page,'#start');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
   await page.waitForFunction(()=>/^Started, but not linked to /.test(document.querySelector('#toast')?.textContent||''));
   assert.match(await page.$eval('#toast',e=>e.textContent),/Started, but not linked to Warehouse stock report: This project already has 50 conversations\. Unlink one first\./);
  }finally{delete modes.projectLinkError;}

  console.log('Project mode: the conversation chip, its sheet, the model sheet and the handoff offer size');
  settings.handoffAt=0;
  // Earlier suites may leave this conversation ending on a sent message (no offer then); give it a finished reply here.
  savedFourth=conversations.get(fourth);conversations.set(fourth,[{role:'user',text:'Count the stock.'},{role:'assistant',blocks:[{t:'text',text:'Counted. The report is ready.'}]}]);
  modes.projectMode={[fourth]:{project:{id:WAREHOUSE,name:'Warehouse stock report'},start:'conductor',model:'claude-fable-5-1[1m]',modelLabel:'Fable 5.1',effort:'high',handoffAt:150000}};
  await page.evaluate(([p,s])=>fetch('/api/board/act',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'link-session',project:p,session:s})}),[WAREHOUSE,fourth]);
  await page.goto(base+'/?pm=chat#/chat/'+fourth);await page.waitForSelector('#mode-open:not([hidden])');
  assert.equal(await page.$eval('#mode-open',e=>e.textContent),'Conductor');
  assert.equal(await page.evaluate(()=>{const a=document.getElementById('project-open'),b=document.getElementById('mode-open');return a.nextElementSibling===b;}),true,'beside the project chip');
  assert.match(await page.$eval('#c-model',e=>e.textContent),/Fable 5\.1/,'Default names the lead');
  await page.waitForSelector('.handoff-offer');
  await shot('chip-1440');
  await clickControl(page,'#mode-open');await page.waitForSelector('.sheet .sheet-help');
  assert.deepEqual(await page.$eval('.sheet',s=>[s.querySelector('h2').textContent,s.querySelector('.sheet-name').textContent,s.querySelector('.sheet-help').textContent]),
   ['Conductor','Warehouse stock report','Fable 5.1 leads this conversation at high effort. It plans the work, hands each piece to a cheaper model and checks what comes back.']);
  await axe('.sheet');await shot('chip-sheet-1440');await closeSheet();
  await clickControl(page,'#c-model');await page.waitForSelector('.sheet [data-v="default"]');
  assert.equal(await page.$eval('.sheet [data-v="default"] .sub',e=>e.textContent),"Fable 5.1 · this project's lead");
  assert.equal(await page.$eval('.sheet .sheet-note',e=>e.textContent),NOTE);
  await axe('.sheet');await shot('model-sheet-1440');await closeSheet();
  await view(390);await page.goto(base+'/?pm=chat390#/chat/'+fourth);await page.waitForSelector('#mode-open:not([hidden])');await noOverflow('chat 390');
  await page.$eval('#mode-open',e=>e.scrollIntoView({inline:'center',block:'nearest'}));await shot('chip-390');
  await clickControl(page,'#mode-open');await page.waitForSelector('.sheet .sheet-help');await shot('chip-sheet-390');await closeSheet();
  await view(1440);

  console.log('Project mode: Solo names its model, and has no note');
  modes.projectMode[fourth]={...modes.projectMode[fourth],start:'solo',model:'claude-opus-5-5[1m]',modelLabel:'Opus 5.5'};
  await page.goto(base+'/?pm=solo#/chat/'+fourth);await page.waitForSelector('#mode-open:not([hidden])');
  assert.equal(await page.$eval('#mode-open',e=>e.textContent),'Solo');
  await clickControl(page,'#c-model');await page.waitForSelector('.sheet [data-v="default"]');
  assert.equal(await page.$eval('.sheet [data-v="default"] .sub',e=>e.textContent),"Opus 5.5 · this project's Solo model");
  assert.equal(await page.$('.sheet .sheet-note'),null);await closeSheet();

  console.log('Project mode: no projectMode, no chip, the usual Default, no offer below the server\'s size');
  modes.projectMode={};await page.goto(base+'/?pm=none#/chat/'+fourth);await page.waitForSelector('#c-model');await page.waitForFunction(()=>document.getElementById('ctx-ring')?.dataset.tip?.includes('tokens'));
  assert.equal(await page.$eval('#mode-open',e=>e.hidden),true);
  assert.equal(await page.$('.handoff-offer'),null,'the server offers none here (handoffAt 0)');
  await clickControl(page,'#c-model');await page.waitForSelector('.sheet [data-v="default"]');
  assert.doesNotMatch(await page.$eval('.sheet [data-v="default"] .sub',e=>e.textContent),/this project/);assert.equal(await page.$('.sheet .sheet-note'),null);await closeSheet();

  console.log('Project mode: linking or unlinking from the conversation repaints the chip, Default and the offer');
  await page.evaluate(([p,s])=>fetch('/api/board/act',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'unlink-session',project:p,session:s})}),[WAREHOUSE,fourth]);
  await page.goto(base+'/?pm=link#/chat/'+fourth);await page.waitForFunction(()=>/Add project/.test(document.getElementById('project-open')?.textContent||''));
  assert.equal(await page.$eval('#mode-open',e=>e.hidden),true);
  modes.projectMode={[fourth]:{project:{id:WAREHOUSE,name:'Warehouse stock report'},start:'conductor',model:'claude-fable-5-1[1m]',modelLabel:'Fable 5.1',effort:'high',handoffAt:150000}}; // what the server reports once linked
  await clickControl(page,'#project-open');await page.waitForSelector(`.sheet [data-v="${WAREHOUSE}"]`);await clickControl(page,`.sheet [data-v="${WAREHOUSE}"]`);
  await page.waitForSelector('#mode-open:not([hidden])');
  await page.waitForSelector(projectLink,{visible:true});
  assert.equal(await page.$eval(projectLink,el=>el.hash),'#/projects/'+WAREHOUSE);
  assert.match(await page.$eval('#c-model',e=>e.textContent),/Fable 5\.1/,'Default names the lead without a reload');
  await page.waitForSelector('.handoff-offer');
  modes.projectMode={};
  await page.evaluate(([p,s])=>boardAct({action:'unlink-session',project:p,expected_revision:projectById(p).revision,session:s}),[WAREHOUSE,fourth]);
  await page.waitForFunction(()=>document.getElementById('mode-open').hidden&&!document.querySelector('.handoff-offer'));

  await page.waitForSelector(projectLink,{hidden:true});
  assert.equal(await page.$(railLabel(fourth)),null);

  console.log('Project mode: Assistant mode shows no switch, no Works in and no Start choice (1.106.1)');
  settings.assistantMode=true;
  await page.evaluate(p=>fetch('/api/board/act',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'update',project:p,mode:'conductor',doneWhen:'Aisle 4 reconciles.',worksIn:['/workspaces/warehouse']})}),WAREHOUSE);
  await page.goto(base+'/?pm=asst#/projects/'+WAREHOUSE);await page.waitForSelector('.project-card .project-field h2');
  assert.equal(await page.$('.project-card [data-mode]'),null,'Assistant mode: no Conductor switch');
  assert.deepEqual((await sections()).filter(h=>/Done when|Works in/.test(h)),['Done when'],'Assistant mode: Done when stays, Works in goes');
  await clickControl(page,'.project-actions [data-edit]');await page.waitForSelector('.project-editor #pe-done');
  assert.equal(await page.$('#pe-works'),null,'Assistant mode: no Works in field in Edit');
  await clickControl(page,'.project-editor button.primary');await page.waitForFunction(()=>!document.querySelector('.project-editor'));
  assert.equal('worksIn' in lastAct(),false,'saving Edit leaves the hidden Works in list alone');
  await page.goto(base+'/?pm=asst2#/projects/'+WAREHOUSE);await page.waitForSelector('.project-actions [data-start]');
  await clickControl(page,'.project-actions [data-start]');await page.waitForSelector('#new-project:not([hidden])');
  assert.equal(await page.$eval('#new-start-mode',e=>e.hidden),true,'Assistant mode: no Conductor or Solo choice on New');
  assert.equal(await page.$eval('#new-mode',e=>e.hidden),true,'Assistant mode: no start chip');
  await page.goto(base+'/?pm=asst3#/projects');await page.waitForSelector(`[data-project-more="${WAREHOUSE}"]`);
  await clickControl(page,`[data-project-more="${WAREHOUSE}"]`);await page.waitForSelector('.sheet [data-start]');
  assert.equal(await page.$('.sheet [data-mode]'),null,'Assistant mode: no Conductor option in the sheet');
  assert.equal(await page.$eval('.sheet [data-start] .sub',e=>e.textContent),'A new conversation briefed on where the project stands, linked to it');
  assert.doesNotMatch(await page.$eval('.sheet [data-edit] .sub',e=>e.textContent),/works in/);await closeSheet();
  await page.evaluate(()=>{localStorage.removeItem('pc-new-start');});
  settings.assistantMode=false;await reset();

  console.log('Project mode: the info button explains Conductor wherever it is chosen (1.107)');
  const ABOUT=/^The top model \(Fable or GPT Astra\) leads\..*Use it for big, multi-step work.*Skip it for a quick fix or a question\..*re-reads everything it checks\.$/s;
  // The info button in `host`: a sibling of the control (never inside it), closed at first; a click opens the text in place.
  // Returns a function that closes it again.
  const about=async host=>{
   const state=()=>page.$eval(host,h=>{const b=h.querySelector('[data-conductor-info]'),x=h.querySelector('.conductor-about');return {inOpt:Boolean(b.closest('.opt')),expanded:b.getAttribute('aria-expanded'),hidden:x.hidden,text:x.textContent.replace(/\s+/g,' ').trim(),tip:b.dataset.tip,label:b.getAttribute('aria-label')};});
   const s0=await state();assert.deepEqual([s0.inOpt,s0.expanded,s0.hidden,s0.label],[false,'false',true,'About Conductor mode'],host);
   assert.match(s0.tip,ABOUT,host+' tooltip');assert.match(s0.text,ABOUT,host+' text');
   await clickControl(page,host+' [data-conductor-info]');const s1=await state();assert.deepEqual([s1.expanded,s1.hidden],['true',false],host+' opens');
   return async()=>{await clickControl(page,host+' [data-conductor-info]');const s2=await state();assert.deepEqual([s2.expanded,s2.hidden],['false',true],host+' closes');};
  };
  const setMode=mode=>page.evaluate(([p,mode])=>fetch('/api/board/act',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'update',project:p,mode})}),[WAREHOUSE,mode]);
  await reset();await view(1440);await card(WAREHOUSE);
  let acts=boardActs.length,shut=await about('.project-card .project-mode');
  assert.equal(boardActs.length,acts,'the info button does not flip the switch');
  await axe('.project-card');await shot('info-card-1440',true);await shut();
  await page.mouse.move(5,5);await page.hover('.project-card [data-conductor-info]');
  await page.waitForFunction(()=>{const tip=document.getElementById('tip');return tip&&!tip.hidden&&tip.classList.contains('wide');});
  assert.match(await page.$eval('#tip',e=>e.textContent),ABOUT,'hover shows the same text');await shot('info-tip-1440');
  await page.mouse.move(5,5);await page.waitForFunction(()=>document.getElementById('tip').hidden);
  await options();acts=boardActs.length;shut=await about('.sheet [data-conductor-host]');
  assert.equal(boardActs.length,acts,'in the options sheet it neither switches the mode');assert.ok(await page.$('.scrim'),'nor closes the sheet');
  await axe('.sheet');await shot('info-options-1440');await shut();await closeSheet();
  await setMode('conductor');await card(WAREHOUSE);await clickControl(page,'.project-actions [data-start]');await page.waitForSelector('#new-mode:not([hidden])');
  await clickControl(page,'#new-mode');await page.waitForSelector('.sheet [data-v="solo"]');
  shut=await about('.sheet .sheet-about');await axe('.sheet');await shot('info-start-sheet-1440');
  await clickControl(page,'.sheet [data-v="solo"]');await page.waitForFunction(()=>!document.querySelector('.scrim'));
  assert.equal(await page.$eval('#new-mode',e=>e.textContent),'Solo','the choice still picks with the text open');
  await clickControl(page,'#choose-workspace');await page.waitForSelector('#spick .row',{visible:true});
  shut=await about('#new-start-mode');await axe('#new-setup');await shut();
  await page.evaluate(()=>{localStorage.removeItem('pc-new-start');});
  await view(390);await card(WAREHOUSE);shut=await about('.project-card .project-mode');await noOverflow('info card 390');await shot('info-card-390',true);await shut();

  console.log('Project mode: Start a project on New makes the card and links the conversation (1.107)');
  const MESSAGE='Rebuild the stock report export\nKeep the aisle totals.';
  const write=text=>page.$eval('#first',(e,text)=>{e.value=text;e.dispatchEvent(new Event('input',{bubbles:true}));},text);
  const openNew=async()=>{await page.evaluate(()=>{localStorage.removeItem('pc-new-start');localStorage.removeItem('pc-prefs-new');});
   await page.goto(base+'/?pm='+Math.random().toString(36).slice(2)+'#/new');await page.waitForSelector('#first');};
  const pending=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('pc-new-start')||'null'));
  await reset();await view(1440);started=null;await page.setRequestInterception(true);page.on('request',onRequest);
  await openNew();await page.waitForSelector('#new-track:not([hidden])');
  assert.equal(await page.$eval('#new-track',e=>e.textContent.trim()),'Start a project');assert.notEqual(await page.$eval('#new-track',e=>e.offsetParent),null);
  assert.deepEqual(await page.evaluate(()=>[document.getElementById('new-project').hidden,document.getElementById('new-mode').hidden,document.getElementById('new-actions').hidden]),[true,true,false]);
  await write(MESSAGE);await shot('new-track-1440');
  await clickControl(page,'#new-track');await page.waitForSelector('.project-editor input[name="name"]');
  assert.equal(await page.$eval('.project-editor h2',e=>e.textContent),'Start a project');
  assert.equal(await page.$eval('.project-editor input[name="name"]',e=>e.value),'Rebuild the stock report export','the name starts as the first line of the message');
  assert.deepEqual(await page.$eval('.project-editor [data-mode]',b=>[b.getAttribute('aria-pressed'),b.getAttribute('aria-disabled'),b.querySelector('.sub').textContent]),['false',null,LINE],'Conductor is off until switched on');
  assert.equal(await page.$eval('#sp-done',e=>e.value),'');assert.equal(await page.$eval('#sp-done-help',e=>e.textContent),'Optional. What finished looks like, as something that can be checked.');
  assert.equal(await page.$('.project-editor textarea[name="summary"]'),null,'no second prompt box');
  shut=await about('.project-editor .project-mode');await axe('.sheet');await shot('start-project-1440');await shut();
  await clickControl(page,'.project-editor [data-mode]');assert.equal(await page.$eval('.project-editor [data-mode]',b=>b.getAttribute('aria-pressed')),'true');
  await page.type('#sp-done','The export matches the aisle totals.');
  acts=boardActs.length;await clickControl(page,'.project-editor button.primary');await page.waitForFunction(()=>!document.querySelector('.scrim'));
  assert.equal(boardActs.length,acts+1);
  {const {directory,...act}=lastAct();assert.deepEqual(act,{action:'track',name:'Rebuild the stock report export',doneWhen:'The export matches the aisle totals.',requested:true,mode:'conductor'});
   assert.match(directory,/^\/workspaces\//,'the workspace is the card\'s directory');}
  await page.waitForSelector('#new-mode:not([hidden])');
  assert.deepEqual(await page.evaluate(()=>[document.getElementById('new-project').textContent.trim(),document.getElementById('new-mode').textContent,document.getElementById('new-track').offsetParent===null,document.getElementById('first').value]),
   ['Rebuild the stock report export','Conductor',true,MESSAGE],'back on New with both chips and the message still in the box');
  assert.match(await page.$eval('#c-model',e=>e.textContent),/Fable 5\.1/,'the model chip names the lead');
  let made=await pending();assert.deepEqual([made.projectName,made.mode,made.note],['Rebuild the stock report export','conductor',true]);
  assert.equal(await page.evaluate(id=>projectById(id)?.mode,made.project),'conductor','the card is on the board in Conductor mode');
  await noOverflow('new with a made project 1440');await shot('new-made-1440');
  await clickControl(page,'#start');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.deepEqual([started.project,started.projectStart],[made.project,'conductor']);
  assert.ok(started.text.startsWith(MESSAGE+'\n\n(Pocket project '+made.project+'; this conversation is linked to it.'),'the first message tells the agent which card it is: '+started.text.slice(0,120));

  console.log('Project mode: Start a project without Conductor, and removing the link');
  await openNew();await page.waitForSelector('#new-track:not([hidden])');await clickControl(page,'#new-track');await page.waitForSelector('.project-editor input[name="name"]');
  assert.equal(await page.$eval('.project-editor input[name="name"]',e=>e.value),'','no message yet, no name offered');
  acts=boardActs.length;await clickControl(page,'.project-editor button.primary');assert.equal(boardActs.length,acts,'a name is required');assert.ok(await page.$('.project-editor'));
  await page.type('.project-editor input[name="name"]','Supplier follow-up');await clickControl(page,'.project-editor button.primary');await page.waitForFunction(()=>!document.querySelector('.scrim'));
  assert.equal('mode' in lastAct(),false,'the switch left off sends no mode');assert.equal(lastAct().doneWhen,'');
  await page.waitForSelector('#new-project:not([hidden])');assert.equal(await page.$eval('#new-mode',e=>e.hidden),true,'no Conductor chip');
  made=await pending();await write('Ask the supplier for the March count.');started=null;
  await clickControl(page,'#start');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.deepEqual([started.project,started.projectStart],[made.project,undefined]);assert.match(started.text,/^Ask the supplier for the March count\.\n\n\(Pocket project /);
  await openNew();await page.waitForSelector('#new-track:not([hidden])');await write('Check the returns shelf.');
  await clickControl(page,'#new-track');await page.waitForSelector('.project-editor input[name="name"]');await clickControl(page,'.project-editor button.primary');await page.waitForSelector('#new-project:not([hidden])');
  await clickControl(page,'#new-project');await page.waitForSelector('.sheet [data-yes]');
  assert.match(await page.$eval('.sheet',e=>e.textContent),/will not be linked to Check the returns shelf\. The project stays in Projects\./);
  await clickControl(page,'.sheet [data-yes]');await page.waitForSelector('#new-track:not([hidden])');assert.equal(await page.$eval('#new-project',e=>e.hidden),true);
  started=null;await clickControl(page,'#start');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.deepEqual([started.project,started.text],[undefined,'Check the returns shelf.'],'unlinked: no project and no note');

  console.log('Project mode: Start a project with no top model, in Assistant mode, with Projects off, and at 390');
  modes.conductor={claude:null,codex:null};
  await openNew();await page.waitForSelector('#new-track:not([hidden])');await clickControl(page,'#new-track');await page.waitForSelector('.project-editor [data-mode]');
  assert.deepEqual(await page.$eval('.project-editor [data-mode]',b=>[b.getAttribute('aria-disabled'),b.querySelector('.sub').textContent]),['true',NONE]);
  await clickControl(page,'.project-editor [data-mode]');assert.equal(await page.$eval('.project-editor [data-mode]',b=>b.getAttribute('aria-pressed')),'false','it cannot be switched on');
  await axe('.sheet');await closeSheet();modes.conductor={claude:'Fable 5.1',codex:'GPT-6 Astra'};
  settings.assistantMode=true;
  await openNew();await page.waitForSelector('#new-track:not([hidden])');await clickControl(page,'#new-track');await page.waitForSelector('.project-editor input[name="name"]');
  assert.deepEqual([await page.$('.project-editor [data-mode]'),await page.$('.project-editor [data-conductor-info]')],[null,null],'Assistant mode: the window has no Conductor switch');
  await page.type('.project-editor input[name="name"]','Garden plan');await clickControl(page,'.project-editor button.primary');await page.waitForSelector('#new-project:not([hidden])');
  assert.equal('mode' in lastAct(),false);assert.equal(await page.$eval('#new-mode',e=>e.hidden),true);
  settings.assistantMode=false;settings.projects=false;
  await openNew();assert.deepEqual(await page.evaluate(()=>[document.getElementById('new-track').offsetParent,document.getElementById('new-actions').offsetParent]),[null,null],'Projects off: no Start a project');
  settings.projects=true;
  await view(390);await openNew();await page.waitForSelector('#new-track:not([hidden])');await write(MESSAGE);await noOverflow('new 390 with Start a project');await shot('new-track-390');
  await clickControl(page,'#new-track');await page.waitForSelector('.project-editor input[name="name"]');shut=await about('.project-editor .project-mode');
  await noOverflow('start a project 390');await axe('.sheet');await shot('start-project-390');await shut();await closeSheet();

  console.log('Project mode: the handoff card names the project and offers Conductor or Solo (1.107)');
  await reset();await view(1440);await page.goto(base+'/?pm=handoff0#/all');await page.waitForSelector('[data-id]');await setMode('conductor');
  const hid='f00d000000a6';modes.handoffs={...(modes.handoffs||{}),[hid]:{project:WAREHOUSE,projectName:'Warehouse stock report',projectStart:'conductor'}};
  const convo=conversations.get(idle);convo.push({role:'assistant',blocks:[{t:'text',text:'Ready for a fresh start.\n\n'+base+'/#/start/'+hid}]});
  const HAND=`[data-handoff="${hid}"]`;
  const handoff=async()=>{await page.goto(base+'/?pm='+Math.random().toString(36).slice(2)+'#/chat/'+idle);await page.waitForSelector(HAND+' [data-handoff-mode]');};
  await handoff();
  assert.equal(await page.$eval(HAND+' .handoff-meta',e=>e.textContent),'warehouse · Claude');
  assert.deepEqual(await page.$eval(HAND+' [data-handoff-approval]',e=>[e.textContent,e.getAttribute('aria-label')]),
   ['Review actions','Permissions for the new conversation: Review actions. Change']);
  assert.deepEqual(await page.$eval(HAND+' .handoff-project',e=>[e.querySelector('span').textContent,e.querySelector('button').textContent,e.querySelector('button').getAttribute('aria-label')]),
   ['Continues in Warehouse stock report','Conductor','Conductor: how the new conversation starts. Change']);
  await page.$eval(HAND,e=>e.scrollIntoView({block:'center'}));await axe(HAND);await shot('handoff-1440');
  // Permissions chip on the handoff card toggles Review actions / Full access and sends approvalModeExplicit on Start
  await clickControl(page,HAND+' [data-handoff-approval]');await page.waitForSelector('.sheet [data-v="full"]');
  await clickControl(page,'.sheet [data-v="full"]');await page.waitForFunction(h=>document.querySelector(h+' [data-handoff-approval]')?.textContent==='Full access',{},HAND);
  await page.waitForFunction(()=>document.activeElement?.matches('[data-handoff-approval]'));
  started=null;await clickControl(page,HAND+' [data-handoff-start]');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.deepEqual([started.start,started.approvalMode,started.approvalModeExplicit],[hid,'full',true],'explicit permissions pick on the card carries to /new');
  await handoff();
  const pickSolo=async()=>{await clickControl(page,HAND+' [data-handoff-mode]');await page.waitForSelector('.sheet [data-v="solo"]');
   assert.deepEqual(await page.$$eval('.sheet [data-v]',e=>e.map(o=>[o.dataset.v,o.classList.contains('sel'),o.querySelector('.sub').textContent])),
    [['conductor',true,'Fable 5.1 leads at high effort and hands out the work'],['solo',false,'Opus 5.5 does the work itself. For a small task.']]);};
  await pickSolo();shut=await about('.sheet .sheet-about');await axe('.sheet');await shot('handoff-sheet-1440');await shut();
  await clickControl(page,'.sheet [data-v="solo"]');await page.waitForFunction(h=>document.querySelector(h+' [data-handoff-mode]')?.textContent==='Solo',{},HAND);
  await page.waitForFunction(()=>document.activeElement?.matches('[data-handoff-mode]'));
  // Review first carries the project and the start chosen on the card to New; the link is the handoff's, so it is not removable there
  await clickControl(page,HAND+' a[href="#/start/'+hid+'"]');await page.waitForSelector('#new-mode:not([hidden])');
  assert.deepEqual(await page.evaluate(()=>[document.getElementById('new-project').textContent.trim(),document.getElementById('new-mode').textContent,document.getElementById('new-track').offsetParent===null]),['Warehouse stock report','Solo',true]);
  await clickControl(page,'#new-project');await page.waitForFunction(()=>/^This handoff continues in Warehouse stock report\./.test(document.querySelector('#toast')?.textContent||''));
  assert.equal(await page.$('.scrim'),null,'no Remove the link for a handoff');
  await clickControl(page,'#new-mode');await page.waitForSelector('.sheet [data-v="conductor"]');await clickControl(page,'.sheet [data-v="conductor"]');await page.waitForFunction(()=>!document.querySelector('.scrim'));
  started=null;await clickControl(page,'#start');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.deepEqual([started.start,started.project,started.projectStart],[hid,WAREHOUSE,'conductor']);assert.doesNotMatch(started.text,/Pocket project/,'a handoff carries its own briefing');
  // Start on the card sends the start chosen there
  await handoff();await pickSolo();await clickControl(page,'.sheet [data-v="solo"]');await page.waitForFunction(h=>document.querySelector(h+' [data-handoff-mode]')?.textContent==='Solo',{},HAND);
  started=null;await clickControl(page,HAND+' [data-handoff-start]');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.deepEqual([started.start,started.projectStart],[hid,'solo']);
  await handoff();started=null;await clickControl(page,HAND+' [data-handoff-start]');await page.waitForFunction(()=>location.hash.startsWith('#/chat/'));
  assert.deepEqual([started.start,started.projectStart],[hid,'conductor'],'untouched, the handoff starts as it was written');
  await view(390);await handoff();await page.$eval(HAND,e=>e.scrollIntoView({block:'center'}));await noOverflow('handoff 390');await shot('handoff-390');
  page.off('request',onRequest);await page.setRequestInterception(false);
  await page.evaluate(()=>{localStorage.removeItem('pc-new-start');});
  convo.pop();delete modes.handoffs[hid];
  assert.deepEqual(errors,[]);
 }finally{
  if(savedFourth)conversations.set(fourth,savedFourth);
  Object.assign(settings,{projects:prev.projects,handoffAt:prev.handoffAt,assistantMode:prev.assistantMode});Object.assign(modes,{conductor:prev.conductor,conductorStart:prev.conductorStart,projectMode:prev.projectMode,handoffs:prev.handoffs});
  await page.evaluate(()=>fetch('/api/board/reset',{method:'POST'})).catch(()=>{});await context.close();
 }
}
