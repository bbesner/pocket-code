/* Tracked emails: which emails sent from Gmail in Chrome were opened, and when. On only while Connected browsers and
   Settings → Features → Connected browsers → Track emails I send are both on (window.pocketFeatures.track), and never in
   Assistant mode. One view (#/tracked), which opens like Coordination: as a tab, beside a conversation, in a window of its
   own, or full-screen on the phone. Pocket for Chrome puts the tracking picture in the email and registers it; this view
   only reads the list and removes an entry.
   Server contract: GET /api/tracked?filter=all|opened|unopened → { on, base, clean, items, counts: { all, opened,
   unopened } }, an item { id, mailbox, subject, to: [{ name, address }], sentAt, state, thread, clean, repliedAt,
   opens: [{ at, via, quiet? }], openCount, firstOpenAt, lastOpenAt }. POST /api/tracked/:id/delete → { ok }. */
const trackOn=()=>Boolean(window.pocketFeatures?.track)&&!(typeof assistantMode==='function'&&assistantMode());
let trackedSnap=null,trackedView=null,trackedPainted='',trackedFilter='all',trackedError=null;
const trackedOpen=new Set(); // the rows shown expanded, by id; kept across repaints and filter changes

const TRACKED_VIA={gmail:'Gmail',apple:'Apple Mail (may be automatic)',outlook:'Outlook',other:'Other mail app'};
const TRACKED_FILTERS=[['all','All'],['opened','Opened'],['unopened','Not opened']];
const TRACKED_DOT='<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/></svg>';
const TRACKED_CHEV='<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const trackedValid=at=>Number.isFinite(Date.parse(at||''));
// The app's own time words: "2:30 PM" today, "Nov 22, 9:00 AM" another day (CheckBacks.when, as the bridge page uses).
const trackedWhen=at=>!trackedValid(at)?'':typeof CheckBacks!=='undefined'?CheckBacks.when(at):new Date(at).toLocaleString();
const trackedClock=at=>trackedValid(at)?new Date(at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'';
const trackedFull=at=>trackedValid(at)?new Date(at).toLocaleString([],{weekday:'long',year:'numeric',month:'long',day:'numeric',hour:'numeric',minute:'2-digit'}):'';
const trackedTime=(at,words)=>`<time datetime="${esc(at)}" title="${esc(trackedFull(at))}">${esc(words)}</time>`;
function trackedDay(at){
 if(!trackedValid(at))return 'Earlier';
 const d=new Date(at),t=new Date(),y=new Date(t);y.setDate(t.getDate()-1);
 if(d.toDateString()===t.toDateString())return 'Today';
 if(d.toDateString()===y.toDateString())return 'Yesterday';
 return d.toLocaleDateString([],{weekday:'long',month:'long',day:'numeric',...(d.getFullYear()!==t.getFullYear()?{year:'numeric'}:{})});
}
const trackedPerson=p=>String(p?.name||p?.address||'').trim();
// "Ana Ruiz", "Ana Ruiz, Ben Ode", "Ana Ruiz, Ben Ode and 3 more"
function trackedTo(to){
 const names=(Array.isArray(to)?to:[]).map(trackedPerson).filter(Boolean);
 if(!names.length)return 'No recipient';
 return names.length<=2?names.join(', '):`${names[0]}, ${names[1]} and ${names.length-2} more`;
}
const trackedTimes=n=>n===1?'once':n+' times';
const trackedSent=it=>it.sentAt||it.createdAt||'';
const trackedGmail=it=>`https://mail.google.com/mail/u/?authuser=${encodeURIComponent(it.mailbox||'')}#all/${encodeURIComponent(it.thread)}`;

function trackedOpensHTML(it){
 const opens=(Array.isArray(it.opens)?it.opens:[]).filter(o=>trackedValid(o.at)).slice().sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
 if(!opens.length)return '<p class="tracked-line">No opens yet.</p>';
 const n=Number(it.openCount)||opens.length;
 return `<ol class="tracked-opens" aria-label="Opens, newest first">${opens.map(o=>`<li>${trackedTime(o.at,trackedWhen(o.at))}<span aria-hidden="true">·</span><span>${esc(TRACKED_VIA[o.via]||TRACKED_VIA.other)}</span>${o.quiet?'<span aria-hidden="true">·</span><span>after their reply</span>':''}</li>`).join('')}</ol>
  ${n>opens.length?`<p class="tracked-line">Showing the latest ${opens.length} of ${n} opens.</p>`:''}`;
}
// The Sent copy, only when there is something to say about it.
function trackedCleanLine(it){
 const c=it.clean;
 if(c&&c.ok)return 'Your Sent copy has no tracking picture, so opening it yourself is not counted.';
 if(c&&!c.ok)return `The tracking picture is still in your Sent copy${c.why?` (${c.why})`:''}. Opening it on a phone or another computer counts as an open.`;
 if(trackedSnap?.clean&&trackedValid(it.sentAt)&&Date.now()-Date.parse(it.sentAt)<24*3600000)return 'Removing the tracking picture from your Sent copy.';
 return '';
}
function trackedRowHTML(it){
 const n=Number(it.openCount)||0,open=trackedOpen.has(it.id),to=trackedTo(it.to),subject=String(it.subject||'').trim()||'(no subject)',sent=trackedSent(it);
 const facts=[sent?`<span>Sent ${trackedTime(sent,trackedClock(sent))}</span>`:'',
  n?`<span class="tracked-seen">Opened ${trackedTimes(n)}${trackedValid(it.lastOpenAt)?` · last ${trackedTime(it.lastOpenAt,trackedWhen(it.lastOpenAt))}`:''}</span>`:'<span>Not opened yet</span>',
  trackedValid(it.repliedAt)?`<span>Replied ${trackedTime(it.repliedAt,trackedWhen(it.repliedAt))}</span>`:''].filter(Boolean).join('<span aria-hidden="true">·</span>');
 const clean=open?trackedCleanLine(it):'',more='tracked-more-'+esc(it.id);
 return `<div class="session-item task-item tracked-item${n?' opened':''}" data-tracked="${esc(it.id)}">
  <span class="task-check tracked-mark" aria-hidden="true">${TRACKED_DOT}</span>
  <button class="row" data-tracked-toggle="${esc(it.id)}" aria-expanded="${open}" aria-controls="${more}"><span class="body"><span class="title">${esc(to)}</span><span class="tracked-subject">${esc(subject)}</span><span class="session-status">${facts}</span></span><span class="tracked-chev">${TRACKED_CHEV}</span></button>
  <div class="tracked-more" id="${more}"${open?'':' hidden'}>${open?`${trackedOpensHTML(it)}${clean?`<p class="tracked-line">${esc(clean)}</p>`:''}
   <div class="tracked-actions">${it.thread?`<a class="chip" href="${esc(trackedGmail(it))}" target="_blank" rel="noopener noreferrer">${IC.external}Open in Gmail</a>`:''}<button type="button" class="chip" data-tracked-remove="${esc(it.id)}" aria-label="Remove the email to ${esc(to)}: ${esc(subject)}">${IC.x}Remove</button></div>`:''}</div>
 </div>`;
}
// What the top of the view says when tracking is not counting anything. Shown above whatever the list still holds.
function trackedStateHTML(){
 const s=trackedSnap;
 const where=typeof featuresLocked==='function'&&featuresLocked()?'Ask the person who runs this install to turn it on.':'Turn on Track emails I send in Settings → Features → Connected browsers.';
 const settings=typeof featuresLocked==='function'&&featuresLocked()?'':'<button class="chip" data-tracked-settings>Open Settings</button>';
 if(!s.on)return `<div class="library-error" role="status"><p>Email tracking is off, so nothing you send is tracked. ${esc(where)}</p>${settings}</div>`;
 if(!s.base)return `<div class="library-error" role="status"><p>Email tracking is on, but the tracking pictures have no address yet, so nothing is tracked. Set Address for tracking pictures in Settings → Features → Connected browsers.</p>${settings}</div>`;
 return '';
}
function trackedHTML(){
 const s=trackedSnap,items=Array.isArray(s.items)?s.items:[],counts=s.counts||{};
 const chip=(k,label)=>`<button class="chip" data-tracked-filter="${k}" aria-pressed="${trackedFilter===k}">${label} <span>${Number(counts[k])||0}</span></button>`;
 const groups=[];let day='';
 for(const it of items){const d=trackedDay(trackedSent(it));if(d!==day){day=d;groups.push({day:d,rows:[]});}groups[groups.length-1].rows.push(trackedRowHTML(it));}
 const all=Number(counts.all)||0;
 const empty=all===0?(s.on?'Nothing tracked yet. Tracked emails appear here after you send one from Gmail in Chrome with Pocket for Chrome.':'Nothing tracked.')
  :trackedFilter==='opened'?'None of your tracked emails has been opened yet.':trackedFilter==='unopened'?'Every tracked email has been opened.':'Nothing tracked.';
 return `${trackedStateHTML()}${all?`<div class="doc-filters tracked-filters" role="group" aria-label="Show tracked emails">${TRACKED_FILTERS.map(([k,l])=>chip(k,l)).join('')}</div>`:''}
  ${groups.length?groups.map(g=>`<section class="session-group project-group"><h2>${esc(g.day)} <span>${g.rows.length}</span></h2>${g.rows.join('')}</section>`).join(''):!s.on&&!all?'':`<p class="sheet-help project-empty">${esc(empty)}</p>`}
  ${all?'<p class="sheet-help tracked-foot">An open means a mail program loaded the tracking picture. Some load it by themselves and some never do, so an open is a good sign, not proof.</p>':''}`;
}
function paintTracked(){
 const main=$('#tracked-main');if(!main||!trackedSnap||!trackedView)return;
 const html=trackedHTML();if(html===trackedPainted)return;
 const a=document.activeElement,keep=a&&main.contains(a)?(a.dataset.trackedToggle?`[data-tracked-toggle="${CSS.escape(a.dataset.trackedToggle)}"]`:a.dataset.trackedFilter?`[data-tracked-filter="${a.dataset.trackedFilter}"]`:a.dataset.trackedRemove?`[data-tracked-remove="${CSS.escape(a.dataset.trackedRemove)}"]`:''):'';
 main.innerHTML=html;trackedPainted=html;
 main.querySelectorAll('[data-tracked-filter]').forEach(b=>b.onclick=()=>{if(trackedFilter===b.dataset.trackedFilter)return;trackedFilter=b.dataset.trackedFilter;refreshTracked(true);});
 main.querySelectorAll('[data-tracked-toggle]').forEach(b=>b.onclick=()=>{const id=b.dataset.trackedToggle;if(trackedOpen.has(id))trackedOpen.delete(id);else trackedOpen.add(id);paintTracked();});
 main.querySelectorAll('[data-tracked-remove]').forEach(b=>b.onclick=()=>trackedRemove(b.dataset.trackedRemove));
 main.querySelector('[data-tracked-settings]')?.addEventListener('click',()=>settingsSheet({category:'f-bridge'}));
 if(keep){const el=main.querySelector(keep);if(el)el.focus({preventScroll:true});}
}
async function loadTracked(){
 const s=await apiList('/tracked?filter='+encodeURIComponent(trackedFilter),{signal:AbortSignal.timeout(8000)});
 trackedSnap={on:Boolean(s.on),base:String(s.base||''),clean:Boolean(s.clean),items:Array.isArray(s.items)?s.items:[],counts:s.counts||{}};
 return trackedSnap;
}
// A filter tap shows its list at once when it loads; a failed read keeps the last list and says so in a toast.
async function refreshTracked(announce){
 try{await loadTracked();trackedError=null;}
 catch(e){if(e.message==='login')return;if(announce)toast(e.message||'Could not load tracked emails');return;}
 paintTracked();
}
function trackedRemove(id){
 const it=trackedSnap?.items.find(x=>x.id===id);if(!it)return;
 const to=trackedTo(it.to);
 confirmSheet(`Remove the email to ${to}?`,'It leaves this list and later opens are not counted. The email itself stays in Gmail.','Remove',async()=>{
  try{await api(`/tracked/${encodeURIComponent(id)}/delete`,{method:'POST',body:'{}'});trackedOpen.delete(id);toast(`Removed the email to ${to}.`);}
  catch(e){if(e.message==='login')return;toast(e.message||'Could not remove it');}
  await refreshTracked(false);
  ($('#tracked-main [data-tracked-toggle]')||$('#tracked-main'))?.focus({preventScroll:true});
 });
}
async function renderTracked(view){
 Voice.onLeave?.();
 trackedView=view;trackedPainted='';if(typeof boardView!=='undefined')boardView=null;if(typeof docView!=='undefined')docView=null;
 const col=`<header class="bar">
   ${PANE?`<button class="icon" id="pane-main" aria-label="Make this the main view">${IC.swap}</button>`:SOLO?'':`<button class="icon" id="back" aria-label="Back">${IC.back}</button><button class="icon desk" id="railtog" aria-label="Show or hide the conversation list">${IC.panel}</button>`}
   <h1><span class="one" id="ktitle">Tracked emails</span><span class="tag" id="ktag">Who opened what you sent</span></h1>
   ${SOLO?'':`<button class="icon" id="kwin" aria-label="Open in a new window" title="Open in a new window">${IC.external}</button>`}
   ${PANE||SOLO?'':`<button class="icon desk" id="splitb" aria-label="Split view">${IC.columns}</button>`}
   ${PANE?`<button class="icon" id="pane-close" aria-label="Close this pane">${IC.x}</button>`:''}
  </header>
  <main class="scroll projects-view tracked-view" id="tracked-main" tabindex="-1"><p class="sheet-help projects-loading">Loading tracked emails…</p></main>`;
 app.innerHTML=withShell(col);
 wireShell();
 if(PANE){$('#pane-main').onclick=()=>paneSay('main',{view});$('#pane-close').onclick=()=>paneSay('close');}
 else if(!SOLO){bindViewBack($('#back'),view);$('#splitb').onclick=chooseBeside;}
 $('#kwin')?.addEventListener('click',()=>openInWindow(view));
 const tog=$('#railtog');if(tog)tog.onclick=()=>{localStorage.setItem('pc-rail',railOpen()?'closed':'open');route();};
 try{await loadTracked();trackedError=null;}
 catch(e){
  if(trackedView!==view||e.message==='login')return;const main=$('#tracked-main');if(!main)return;trackedError=e;
  if(trackedSnap){trackedPainted='';paintTracked();}else main.replaceChildren();
  const panel=document.createElement('div');panel.className='library-error';panel.setAttribute('role','status');
  panel.innerHTML=`<p>${esc('Tracked emails could not load. '+(trackedSnap?'Showing the last loaded list. ':'')+(e.message||'Try again.'))}</p><button class="chip" data-tracked-retry>Retry</button>`;
  main.prepend(panel);panel.querySelector('[data-tracked-retry]').onclick=()=>renderTracked(view);
  return;
 }
 if(trackedView!==view)return;
 if(PANE)paneSay('route',{id:view,title:'Tracked emails'});else if(SOLO)document.title='Tracked emails · '+appName();else rememberOpenView(view,'Tracked emails');
 paintTracked();
 restoreViewPosition(view);
}
// Opens arrive while the view is open, so it keeps up. The list is tagged (304 while unchanged) and repaints only when its words change.
setInterval(()=>{if(trackedView&&!trackedError&&document.visibilityState==='visible')refreshTracked(false);},15000);
