/* Split view (desktop): more sessions beside the main conversation, like editor groups.
   Each pane is a full Pocket Code instance in a same-origin frame (?pane=1), so it keeps
   its own stream, composer, draft and sheets. Panes never move in the DOM once created:
   moving a frame reloads it. */
const SPLIT_MIN=380,SPLIT_MAX_PANES=3,SPLIT_GRIP=5;
let splitRailObserver=null,observedSplitRail=null;
// id null = the pane is on its New session screen until that session starts
const validPane=p=>p&&typeof p.key==='string'&&/^[0-9a-f-]{36}$/.test(p.key)&&(p.id===null||typeof p.id==='string'&&(/^(?:(?:cx:|agy:)?[0-9a-f-]{36}|acp:ses_[0-9A-Za-z-]{1,64})$/.test(p.id)||isViewId(p.id))); // 1.29: a pane may show a project view
let splitPanes=PANE?[]:readLocal('pc-split-panes',[]);
splitPanes=Array.isArray(splitPanes)?splitPanes.filter(validPane).slice(0,SPLIT_MAX_PANES).map(p=>({key:p.key,id:p.id,w:Number.isFinite(p.w)?p.w:null})):[];
const saveSplit=()=>writeLocal('pc-split-panes',splitPanes);
const paneSrc=(key,id)=>'/?pane='+key+(id?tabHref(id):'#/new');
const sessionTitle=id=>!id?'New conversation':isViewId(id)?(typeof viewTitle==='function'?viewTitle(id):'Projects'):allSessions.find(s=>s.id===id)?.title||openSessions.find(s=>s.id===id)?.title||'Conversation';
const railSpace=()=>{const rail=document.querySelector('aside.rail');if(!rail)return 0;const grip=document.getElementById('grip');return Math.round(rail.getBoundingClientRect().width+(grip?.getBoundingClientRect().width||0));};
const dockSpace=()=>Math.round(document.querySelector('.workspace-dock')?.getBoundingClientRect().width||0);
// 1.191: what the split panes show right now, for the on-screen mark on its list row and tab. A pane hidden for lack of
// room, or one still on New conversation, shows nothing to mark.
function besideIds(){
 if(PANE||innerWidth<900)return [];
 return splitPanes.filter(p=>{const section=p.id&&document.getElementById('pane-'+p.key);return section&&!section.hidden;}).map(p=>p.id);
}
// Bring the marks in line without redrawing the list: its rows are toggled in place, and the tab strip repaints only
// when its key changed.
function markOnScreen(){
 if(PANE)return;
 const ids=besideIds();
 for(const button of document.querySelectorAll('.session-item > button.row[data-id]')){
  const row=button.parentElement,on=!row.classList.contains('cur')&&ids.includes(button.dataset.id);
  if(row.classList.contains('beside')===on)continue;
  row.classList.toggle('beside',on);
  if(on)button.setAttribute('aria-current','true');else if(!row.classList.contains('cur'))button.removeAttribute('aria-current');
 }
 if(typeof paintOpenSessions==='function')paintOpenSessions();
}
function splitHasRoom(){return innerWidth>=900 && innerWidth-railSpace()-dockSpace()>=(splitPanes.length+2)*SPLIT_MIN+(splitPanes.length+1)*SPLIT_GRIP;}
// A deep link's query is for the first navigation only, never persisted as part of a pane id.
function paintSplit(openingKey,query=''){
 const host=document.getElementById('panes');if(!host)return;host.setAttribute('role','region');host.setAttribute('aria-label','Side conversations');
 for(const section of [...host.querySelectorAll('.split-pane')])if(!splitPanes.some(p=>p.key===section.dataset.key)){section.previousElementSibling?.remove();section.remove();}
 for(const p of splitPanes){
  let section=host.querySelector(`.split-pane[data-key="${CSS.escape(p.key)}"]`);
  if(!section){
   const grip=document.createElement('div');
   grip.className='pane-grip';grip.setAttribute('role','separator');grip.setAttribute('aria-orientation','vertical');grip.tabIndex=0;
   grip.setAttribute('aria-label','Resize pane');grip.dataset.tip='Drag to resize. Double-click to share space equally.';
   section=document.createElement('section');section.className='split-pane';section.dataset.key=p.key;section.id='pane-'+p.key;
   grip.setAttribute('aria-controls',section.id);grip.setAttribute('aria-valuemin',String(SPLIT_MIN));grip.setAttribute('aria-valuenow',String(SPLIT_MIN));grip.setAttribute('aria-valuemax',String(SPLIT_MIN));
   const frame=document.createElement('iframe');frame.src=paneSrc(p.key,p.id)+(p.key===openingKey?query:'');
   section.append(frame);
   // 1.53.3: a pane opened from another pane sits to its left. Insert before the next pane that already has a
   // frame so the DOM follows splitPanes without moving (and so reloading) any existing frame.
   const next=splitPanes.slice(splitPanes.indexOf(p)+1).map(q=>host.querySelector(`.split-pane[data-key="${CSS.escape(q.key)}"]`)).find(Boolean);
   if(next)next.previousElementSibling.before(grip,section);else host.append(grip,section);
   bindPaneGrip(grip,section);
  }
  section.querySelector('iframe').title='Conversation beside: '+sessionTitle(p.id);
  section.style.flex=p.w?`0 1 ${p.w}px`:'';
 }
 host.hidden=!splitPanes.length;
 document.body.classList.toggle('has-panes',splitPanes.length>0);
 sizeMainForSplit();
}
// The main column holds the rail too; give its conversation the same share as a pane.
function sizeMainForSplit(){
 if(PANE)return;
 const app=document.getElementById('app'),host=document.getElementById('panes');if(!app||!host)return;
 const rail=railSpace(),reserved=rail+dockSpace(),available=innerWidth-reserved;
 const count=innerWidth<900?0:Math.max(0,Math.min(splitPanes.length,Math.floor((available-SPLIT_MIN)/(SPLIT_MIN+SPLIT_GRIP))));
 const sections=[...host.querySelectorAll('.split-pane')];
 sections.forEach((section,i)=>{
  // Hide in place: moving or recreating an iframe would lose its input and stream.
  const hide=i>=count;
  if(hide&&section.contains(document.activeElement))document.querySelector('#splitb,#box,#first')?.focus({preventScroll:true});
  // A hidden iframe can still record even when the page itself is visible.
  if(hide && !section.hidden)section.querySelector('iframe')?.contentWindow?.OpenAIVoice?.end();
  if(section.hidden!==hide)section.hidden=hide;if(section.previousElementSibling.hidden!==hide)section.previousElementSibling.hidden=hide; // 1.117: a pass that changes nothing writes nothing
 });
 if(host.hidden!==(count===0))host.hidden=count===0;
 const basis=count?reserved+'px':'',minW=count?reserved+SPLIT_MIN+'px':'';
 if(app.style.flexBasis!==basis)app.style.flexBasis=basis;if(app.style.minWidth!==minW)app.style.minWidth=minW;
 const max=Math.max(SPLIT_MIN,available-count*SPLIT_GRIP-count*SPLIT_MIN);
 for(const section of sections.slice(0,count)){
  const pane=splitPanes.find(p=>p.key===section.dataset.key);
  section.style.flex=pane?.w?`0 1 ${Math.min(max,Math.max(SPLIT_MIN,pane.w))}px`:'';
 }
 // Layout has settled synchronously after the styles above; expose actual sizes, not saved preferences.
 for(const section of sections.slice(0,count)){
  const grip=section.previousElementSibling;
  grip.setAttribute('aria-valuemin',String(SPLIT_MIN));grip.setAttribute('aria-valuemax',String(max));
  grip.setAttribute('aria-valuenow',String(Math.round(section.getBoundingClientRect().width)));
 }
 const hidden=splitPanes.length-count;
 let notice=document.getElementById('split-notice');
 if(!notice&&hidden&&innerWidth>=900&&document.querySelector('.chatcol')){
  notice=document.createElement('p');notice.id='split-notice';notice.className='split-notice';notice.setAttribute('role','status');
  document.querySelector('.chatcol > header').after(notice);
 }
 if(notice){const off=!hidden||innerWidth<900;if(notice.hidden!==off)notice.hidden=off;const words=hidden?`${hidden} ${hidden===1?'pane is':'panes are'} hidden at this width. Widen the window or hide the conversation list to restore split view.`:'';if(notice.textContent!==words)notice.textContent=words;}
 const railElement=document.querySelector('aside.rail');
 if(railElement!==observedSplitRail){
  splitRailObserver?.disconnect();observedSplitRail=railElement;
  if(railElement){splitRailObserver=new ResizeObserver(sizeMainForSplit);splitRailObserver.observe(railElement);}
 }
 markOnScreen(); // 1.191: a pane opened, closed, hidden or shown changes which rows and tabs are on screen
}
function bindPaneGrip(grip,section){
 const setWidth=w=>{
  const p=splitPanes.find(x=>x.key===section.dataset.key);if(!p)return;
  const count=document.querySelectorAll('#panes .split-pane:not([hidden])').length;
  const max=innerWidth-railSpace()-dockSpace()-count*SPLIT_GRIP-count*SPLIT_MIN;
  p.w=Math.round(Math.max(SPLIT_MIN,Math.min(max,w)));section.style.flex=`0 1 ${p.w}px`;
  saveSplit();sizeMainForSplit();
 };
 grip.onkeydown=e=>{if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();setWidth(section.getBoundingClientRect().width+(e.key==='ArrowLeft'?40:-40));};
 grip.ondblclick=()=>{const p=splitPanes.find(x=>x.key===section.dataset.key);if(p){p.w=null;saveSplit();paintSplit();}};
 grip.onpointerdown=e=>{
  grip.setPointerCapture(e.pointerId);document.body.classList.add('pane-resizing');
  const right=section.getBoundingClientRect().right;
  grip.onpointermove=ev=>setWidth(right-ev.clientX);
  grip.onpointerup=grip.onpointercancel=()=>{grip.onpointermove=grip.onpointerup=grip.onpointercancel=null;document.body.classList.remove('pane-resizing');};
 };
}
// before: the key of an existing pane; the new pane goes to its left (1.53.3, for a view chosen inside that pane).
function openBeside(id,before,query=''){
 if(PANE)return;
 if(id&&id===chatId)return toast('That conversation is already the main conversation.');
 if(splitPanes.some(p=>p.id===id))return toast(id?'That conversation is already open beside.':'A new conversation is already waiting beside. Start it or close it first.');
 if(splitPanes.length>=SPLIT_MAX_PANES)return toast('Split view holds up to four conversations. Close a pane first.');
 if(!splitHasRoom())return toast('Not enough room for another pane. Hide the conversation list, close a pane or widen the window.');
 // a new group shares the width equally, like an editor split
 for(const p of splitPanes)p.w=null;
 const pane={key:crypto.randomUUID(),id,w:null},at=before?splitPanes.findIndex(p=>p.key===before):-1;
 if(at>=0)splitPanes.splice(at,0,pane);else splitPanes.push(pane);
 // openBeside is also an Array.forEach callback. Only a query string may extend the route.
 saveSplit();paintSplit(pane.key,typeof query==='string'&&query.startsWith('?')?query:'');
}
function closePane(key){
 splitPanes=splitPanes.filter(p=>p.key!==key);saveSplit();paintSplit();
 // the pane's own New-session draft, attachments, choices, retry state and project start (1.124.3) go with it
 // 1.124.8: and its briefing, which was left behind
 for(const k of ['pc-draft-','pc-attachments-','pc-prefs-','pc-outbox-','pc-new-start-','pc-new-briefing-'])try{localStorage.removeItem(k+'new-pane-'+key);}catch{}
}
// What a New draft holds that a close would lose: its text, attachments or a start still being delivered ('' when none).
function heldNew(b){try{const d=localStorage.getItem('pc-draft-'+b)||'',a=localStorage.getItem('pc-attachments-'+b)||'[]',o=localStorage.getItem('pc-outbox-'+b);return d.trim()||a!=='[]'||o!=null?[d,a,o].join('\n'):'';}catch{return '';}}
// A New pane's draft, attachments, choices, retry state and project start move to the main window's New (1.124.3).
function moveNewToMain(paneKey){
 for(const [from,to] of [...['pc-draft-','pc-attachments-','pc-prefs-','pc-outbox-','pc-new-briefing-'].map(k=>[k+'new-pane-'+paneKey,k+'new']),[newStartKeyOf('new-pane-'+paneKey),newStartKeyOf('new')]])try{const v=localStorage.getItem(from);if(v!=null)localStorage.setItem(to,v);localStorage.removeItem(from);}catch{}
}
// 1.124.8: X on a New pane keeps what was typed there (the owner's answer to the UI test's question 1). It moves to New
// conversation in the main window, and the toast opens it. When the main window's New holds a different draft of its own,
// one would overwrite the other, so the owner chooses: keep this pane open, or discard what it holds.
function closePaneFromX(p){
 const b='new-pane-'+p.key,beside=p.id?'':heldNew(b);
 if(!beside)return closePane(p.key);
 const mine=heldNew('new');
 if(!mine||mine===beside){
  moveNewToMain(p.key);closePane(p.key);
  if(!chatId&&NEW_KEY===NEW_BASE&&document.getElementById('first'))route(); // main shows New: show the draft it now holds
  return toast('What you typed is kept in New conversation.',{action:'Open',onAction:()=>{location.hash='#/new';}});
 }
 sheet('This pane has text you have not sent',[
  ['keep','Keep the pane open','New conversation already holds a different draft, so this one stays here'],
  ['discard','Discard it and close','The text and attachments in this pane are deleted'],
 ],null,v=>{if(v==='discard')closePane(p.key);});
}
// Close the MAIN conversation (never available inside a pane — panes use pane-close).
// Closing never deletes or hides the session; it only asks the server to end its live
// process, then either promotes the first beside pane into main or goes to New session.
// The first beside pane becomes the main conversation. -> false when there is none, or when it is a New pane that
// would replace the main window's own unsent New (1.124.3).
function promoteFirstPane(){
 if(!splitPanes.length)return false;
 const p=splitPanes[0];
 // 1.124.3: a New pane is not promoted over the main window's own unsent New (a draft, attachments or a start still being
 // delivered) that differs from it; main shows its New and the pane stays beside with its own, so neither is lost.
 if(!p.id){const mine=heldNew('new'),beside=heldNew('new-pane-'+p.key);if(mine&&beside&&mine!==beside)return false;}
 splitPanes=splitPanes.filter(x=>x.key!==p.key);saveSplit();
 // a New-session pane becoming main brings its draft, attachments, choices, retry state and project start (1.124.3)
 if(!p.id)moveNewToMain(p.key);
 location.hash=p.id?tabHref(p.id):'#/new';
 paintSplit();
 return true;
}
async function closeMainPane(){
 if(PANE||!chatId)return;
 const id=chatId;
 const afterRelease=()=>{if(!promoteFirstPane())location.hash='#/new';};
 try{
  await api(`/session/${id}/release`,{method:'POST',body:JSON.stringify({stop:false})});
  afterRelease();
 }catch(e){
  if(e.status!==409)return toast('Could not close: '+(e.message||'error'));
  sheet('A reply is still running',[
   ['keep','Keep it running in the background','Closes this view only; the reply keeps going on the server'],
   ['stop','Stop the reply','Ends it now, then closes this view'],
  ],null,async v=>{
   if(v==='stop'){
    try{await api(`/session/${id}/release`,{method:'POST',body:JSON.stringify({stop:true})});}
    catch(err){toast('Could not stop: '+(err.message||'error'));return;}
   }
   afterRelease();
  });
 }
}
// 1.32.1: a fresh page has no document list yet; fetch it first so the chooser can name documents, not just the library.
function chooseBeside(){
 const pending=documentsOn()||projectsOn();
 const sh=chooseBesideNow(pending);
 const loads=[];
 if(typeof documentsOn==='function'&&documentsOn())loads.push(Promise.resolve(docsLoading).catch(()=>{}).then(()=>loadDocs(true)));
 if(typeof projectsOn==='function'&&projectsOn())loads.push(Promise.resolve(boardLoading).catch(()=>{}).then(()=>loadBoard(true)));
 if(loads.length){
  sh.querySelector('[role=status]').textContent='Loading available views…';let deadline;
  // A slow library must not block New session or the already loaded session list.
  const timedOut=new Promise(resolve=>{deadline=setTimeout(()=>resolve(null),4000);});
  Promise.race([Promise.allSettled(loads),timedOut]).then(results=>{clearTimeout(deadline);if(sh.isConnected){sh.loading=false;sh.loadError=results===null?'Some views are still loading. Reopen to refresh them.':results.some(r=>r.status==='rejected')?'Some views could not load. Close and reopen to try again.':'';sh.paintChoices();}});
 }
}
function chooseBesideNow(loading=false){
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet split-picker';
 sh.innerHTML=`<h2>Open beside</h2><div class="session-search">${IC.search}<input id="split-picker-search" type="search" aria-label="Find a conversation, project or file" placeholder="Find a conversation, project or file" autocomplete="off"></div><p class="sheet-help" role="status"></p><div class="split-choices"></div>`;
 sh.loading=loading;
 const paint=()=>{
  if(sh.loading)return;
  const taken=new Set([chatId,currentView(),...splitPanes.map(p=>p.id)]),seen=new Set(),q=sh.querySelector('input').value.trim().toLowerCase();
  const groups=[['New and libraries',[['new','New conversation','Start a conversation in the new pane']]],['Conversations',[]],['Projects',[]],['Files',[]]];
  for(const s of [...openSessions.slice().reverse(),...allSessions.filter(s=>!isHiddenSession(s))]){
   if(taken.has(s.id)||seen.has(s.id)||isViewId(s.id))continue;seen.add(s.id);const full=allSessions.find(r=>r.id===s.id)||s;
   groups[1][1].push([s.id,full.title||s.title,[projName(full.cwd),window.PocketEngines.label(full.provider),full.state?.label].filter(Boolean).join(' · ')]);
  }
  if(projectsOn()){
   groups[0][1].push(['projects','Projects','All tracked projects'],['projects/scheduled','Scheduled','Reminders, due first']);
   groups[2][1]=(boardSnap?.projects||[]).filter(p=>p.status!=='done').map(p=>['projects/'+p.id,p.name,p.next||p.summary||'Project']);
  }
  if(typeof tasksOn==='function'&&tasksOn())groups[0][1].push(['tasks','Tasks','To-dos, due first']); // 1.36
  if(typeof vaultOn==='function'&&vaultOn())groups[0][1].push(['vault','Vault','Secrets agents use by name']); // 1.39
  if(typeof coordOn==='function'&&coordOn())groups[0][1].push(['coordination','Coordination','What conversations hold, and who is waiting']); // 1.99
  if(documentsOn()){
   groups[0][1].push(['documents','Files','The library of files from the work']);
   const docs=docsSnap?.documents||[],open=openSessions.slice().reverse().filter(t=>t.id.startsWith('documents/')).map(t=>docs.find(d=>d.id===t.id.slice(10))).filter(Boolean);
   groups[3][1]=[...new Map([...open,...docs].map(d=>[d.id,d])).values()].map(d=>['documents/'+d.id,d.title,[KIND_WORD[d.kind],docWhere(d),visWord[d.visibility]].filter(Boolean).join(' · ')]);
  }
  let total=0,shown=0;
  sh.querySelector('.split-choices').innerHTML=groups.map(([label,rows])=>{
   const matches=rows.filter(r=>!taken.has(r[0])&&(!q||r.slice(1).join(' ').toLowerCase().includes(q))),limited=matches.slice(0,q?50:8);total+=matches.length;shown+=limited.length;
   if(!limited.length)return '';return `<section><h3>${label}</h3>${limited.map(([id,title,sub])=>`<button class="opt" data-v="${esc(id)}"><span>${esc(title)}<span class="sub">${esc(sub)}</span></span></button>`).join('')}</section>`;
  }).join('');
  sh.querySelector('[role=status]').textContent=sh.loadError||(!total?'No matching views. Try another name.':shown<total?`${shown} of ${total} views. ${q?'Refine your search to see other matches.':'Recent items first; search for more.'}`:q?`${total} matching view${total===1?'':'s'}`:'');
  sh.querySelectorAll('[data-v]').forEach(b=>b.onclick=()=>{const v=b.dataset.v;closeCurrentSheet?.();openBeside(v==='new'?null:v);});
 };
 sh.paintChoices=paint;sh.querySelector('input').oninput=paint;paint();mountSheet(scrim,sh);return sh;
}

if(PANE){
 document.documentElement.classList.add('in-pane');
 // Let the window around this pane track which session it shows.
 window.paneSay=(type,extra={})=>{if(parent!==window)parent.postMessage({pocketPane:type,...extra},location.origin);};
}else{
 addEventListener('message',e=>{
  if(e.origin!==location.origin||!e.data?.pocketPane)return;
  const frame=[...document.querySelectorAll('#panes iframe')].find(f=>f.contentWindow===e.source);
  const section=frame?.closest('.split-pane'),p=section&&splitPanes.find(x=>x.key===section.dataset.key);if(!p)return;
  const {pocketPane:type,id,title}=e.data;
  if(type==='route'&&typeof id==='string'&&validPane({key:p.key,id})){p.id=id;saveSplit();frame.title='Conversation beside: '+(typeof title==='string'?title:sessionTitle(id));markOnScreen();}
  if(type==='close')closePaneFromX(p);
  // 1.111: the Complete card tapped inside a pane. The pane did the closing (reviewed, process released); here its
  // pane and tab go, and Undo puts the conversation back beside the main one.
  if(type==='done'&&typeof id==='string'&&validPane({key:p.key,id})){
   closePane(p.key);forgetOpenSession(id);
   toast('Conversation closed',{action:'Undo',onAction:()=>openBeside(id)});
  }
  // 1.53.3: a file or project chosen inside a pane (Settings: open beside) gets a pane of its own, to that pane's left.
  if(type==='beside'&&typeof id==='string'&&validPane({key:p.key,id}))openBeside(id,p.key,e.data.query);
  if(type==='main'&&p.id){
   const mainId=chatId||currentView();location.hash=tabHref(p.id);
   if(mainId&&mainId!==p.id){p.id=mainId;saveSplit();frame.title='Conversation beside: '+sessionTitle(mainId);frame.contentWindow.location.hash=tabHref(mainId);markOnScreen();}else closePane(p.key);
  }
 });
 addEventListener('resize',()=>{clearTimeout(window.splitResizeT);window.splitResizeT=setTimeout(sizeMainForSplit,100);});
 // Tabs opened in another window or pane show up here without a reload.
 addEventListener('storage',e=>{if(e.key==='pc-open-sessions'){openSessions=readLocal('pc-open-sessions',[]).filter(s=>s&&typeof s.id==='string');paintOpenSessions();}});
 paintSplit();
}
