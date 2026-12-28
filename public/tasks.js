/* Tasks (1.36): to-dos kept beside sessions, projects and files. Off until Settings → Features turns
   it on (window.pocketFeatures.tasks). One view, the list (#/tasks), which opens like a session: as a tab, beside a
   conversation, in a window of its own, or full-screen on the phone. A task is a line of text with an optional due
   time, the session it came from and, when asked for, a briefing on that session; Start opens a New session with the
   task as its first message, ready to send. Data comes from /api/tasks; every change goes through /api/tasks/act.
   1.50: while Projects is on too, the list is the one place for everything with a time: open project reminders sit
   among the dated tasks, due first, each opening its card; the Tasks badge counts both, and the app icon shows it. */
const tasksOn=()=>Boolean(window.pocketFeatures?.tasks);
let tasksSnap=null,tasksAt=0,tasksLoading=null,taskView=null;
const taskById=id=>tasksSnap?.tasks.find(t=>t.id===id)||null;
async function loadTasks(force){
 if(!force&&tasksSnap&&Date.now()-tasksAt<4000)return tasksSnap;
 if(tasksLoading)return tasksLoading;
 tasksLoading=apiList('/tasks',{signal:AbortSignal.timeout(8000)}).then(s=>{if(tasksSnap?.orderPending)s.order=tasksSnap.order;tasksSnap=s;tasksAt=Date.now();return s;}).finally(()=>{tasksLoading=null;});
 return tasksLoading;
}
// Keep the local list in the server's order: open tasks due first then newest, finished ones last.
function mergeTask(t){
 if(!tasksSnap)return;
 tasksSnap.tasks=tasksSnap.tasks.filter(x=>x.id!==t.id);
 if(!t.removed)tasksSnap.tasks.push(t);
 const now=Date.now();
 for(const x of tasksSnap.tasks)x.due=!x.done&&Boolean(x.dueAt)&&Date.parse(x.dueAt)<=now;
 tasksSnap.tasks.sort((a,b)=>a.done!==b.done?(a.done?1:-1):a.done?Date.parse(b.doneAt)-Date.parse(a.doneAt):(a.dueAt&&b.dueAt)?Date.parse(a.dueAt)-Date.parse(b.dueAt):a.dueAt?-1:b.dueAt?1:Date.parse(b.created)-Date.parse(a.created));
 tasksSnap.openCount=tasksSnap.tasks.filter(x=>!x.done).length;tasksSnap.dueCount=tasksSnap.tasks.filter(x=>x.due).length;
}
// onStale (1.124.2): called with the current task when the server refuses a stale revision, so an open sheet can take it on.
// onSimilar (1.155): called with the open tasks that already say this when the server will not add a second one.
async function taskAct(body,done,onStale,onSimilar){
 try{const r=await api('/tasks/act',{method:'POST',body:JSON.stringify(body)});mergeTask(r.task);if(done)toast(done);paintTasksView();paintRailTasks();paintTaskBadges();return r.task;}
 catch(e){const cur=e.body?.task;let told=false;if(e.status===409&&cur){mergeTask(cur);paintTasksView();paintRailTasks();told=onStale?.(cur)===true;}
  else if(e.status===409&&e.body?.code==='similar')told=onSimilar?.(e.body.similar||[])===true;
  if(!told)toast(e.message||'Could not update the task');return null;} // 1.124.5: a sheet that explains the conflict itself says so (true), and the toast is not repeated
}
const taskDueCount=()=>tasksSnap?.dueCount||0;
// 1.50: the project reminders that belong in the list (open ones on projects that are not done), and the combined due count.
const dueReminders=()=>typeof projectsOn==='function'&&projectsOn()&&typeof boardSnap!=='undefined'&&boardSnap?boardSnap.scheduled.filter(r=>r.projectStatus!=='done'):[];
const dueTotal=()=>taskDueCount()+(tasksOn()?dueReminders().filter(r=>r.due).length:0);
const taskViewTitle=()=>'Tasks';
// 1.179 (colleague request): past due. A due item whose day, on this device, is before today. It reads "Past due" in
// --err where one that came due today reads "Due" in --warn, and the Tasks count carries how many as a second, smaller number.
const dayStart=ms=>{const d=new Date(ms);d.setHours(0,0,0,0);return d.getTime();};
const isLate=(x,now=Date.now())=>Boolean(x?.due&&x.dueAt)&&dayStart(Date.parse(x.dueAt))<dayStart(now);
const lateTotal=()=>tasksSnap?tasksSnap.tasks.filter(x=>isLate(x)).length+(tasksOn()?dueReminders().filter(r=>isLate(r)).length:0):0;
const dueLead=x=>x.due?(isLate(x)?'Past due ':'Due '):'';
const dueClass=x=>x.due?(isLate(x)?'due-label late':'due-label'):'';
const dueWordsHTML=(due,late)=>`${due} due${late?` <span class="late-count">(${late} past due)</span>`:''}`;
const taskWhen=t=>t.dueAt?dueLead(t)+fmtDue(t.dueAt):'';
// The app icon's count (1.50): due tasks and reminders together, on browsers that support it, unless this device turned it off.
const iconBadgeOn=()=>readLocal('pc-icon-badge',true)!==false;
function paintAppBadge(){
 if(!('setAppBadge' in navigator))return;
 const n=iconBadgeOn()?(tasksOn()?dueTotal():typeof boardDueCount==='function'&&typeof projectsOn==='function'&&projectsOn()?boardDueCount():0):0;
 try{(n>0?navigator.setAppBadge(n):navigator.clearAppBadge())?.catch?.(()=>{});}catch{}
}

/* ---------- the list view ---------- */
async function renderTasks(view){
 taskView=view;if(typeof boardView!=='undefined')boardView=null;if(typeof docView!=='undefined')docView=null;
 const col=`<header class="bar">
   ${PANE?`<button class="icon" id="pane-main" aria-label="Make this the main view">${IC.swap}</button>`:SOLO?'':`<button class="icon" id="back" aria-label="Back">${IC.back}</button><button class="icon desk" id="railtog" aria-label="Show or hide the conversation list">${IC.panel}</button>`}
   <h1><span class="one" id="ktitle">Tasks</span><span class="tag" id="ktag">To do, due first</span></h1>
   ${SOLO?'':`<button class="icon" id="kwin" aria-label="Open in a new window" title="Open in a new window">${IC.external}</button>`}
   ${PANE||SOLO?'':`<button class="icon desk" id="splitb" aria-label="Split view">${IC.columns}</button>`}
   ${PANE?`<button class="icon" id="pane-close" aria-label="Close this pane">${IC.x}</button>`:''}
  </header>
  <main class="scroll projects-view tasks-view" id="tasks-main" tabindex="-1"><p class="sheet-help projects-loading">Loading tasks…</p></main>`;
 app.innerHTML=withShell(col);
 wireShell();
 if(PANE){$('#pane-main').onclick=()=>paneSay('main',{view});$('#pane-close').onclick=()=>paneSay('close');}
 else if(!SOLO){bindViewBack($('#back'),view);$('#splitb').onclick=chooseBeside;}
 $('#kwin')?.addEventListener('click',()=>openInWindow(view));
 const tog=$('#railtog');if(tog)tog.onclick=()=>{localStorage.setItem('pc-rail',railOpen()?'closed':'open');route();};
 try{await Promise.all([loadTasks(true),typeof refreshSessions==='function'?refreshSessions().catch(()=>{}):null,typeof projectsOn==='function'&&projectsOn()&&typeof loadBoard==='function'?loadBoard().catch(()=>{}):null]);} // session names for the rows; the board for its reminders (1.50)
 catch(e){if(taskView!==view)return;const main=$('#tasks-main');if(!main)return;if(tasksSnap)paintTasksView();showLibraryError(main,e,'Tasks',()=>renderTasks(view),Boolean(tasksSnap));restoreViewPosition(view);return;}
 if(taskView!==view)return;
 if(PANE)paneSay('route',{id:view,title:'Tasks'});else if(SOLO)document.title='Tasks · '+appName();else rememberOpenView(view,'Tasks');
 paintTasksView();paintRailTasks(); // the rail too: its counts and reminders came with this load
 restoreViewPosition(view);
}
const tasksPainted=new WeakMap(); // 1.119: the list's HTML as last written
function paintTasksView(){
 const main=$('#tasks-main');if(!main||!tasksSnap||!taskView)return;
 const html=taskListHTML();
 const tag=$('#ktag');if(tag)tag.textContent=taskOrderTag(); // 1.125: the header names the order
 if(tasksPainted.get(main)!==html||main.querySelector('button:disabled')){ // 1.119: a refresh that changes nothing leaves the rows alone
  ListTools.keepFocus(main,()=>{main.innerHTML=html;});tasksPainted.set(main,html);
  bindTaskBody(main);
  bindKeptAside(main,tasksSnap,paintTasksView); // 1.124.5
  bindTaskKinds(main);
  main.querySelector('#tk-add')?.addEventListener('click',()=>taskEditor(null));
  ListTools.bindSearch(main.querySelector('#tk-query'),v=>{ // 1.125: repaint the list under the box, not the box
   taskQuery=v;const list=main.querySelector('#tk-list');if(!list)return;
   list.innerHTML=taskBodyHTML();bindTaskBody(list);tasksPainted.set(main,taskListHTML());
  });
  const order=main.querySelector('#tk-order');if(order)order.onchange=()=>setTaskOrder(order.value);
 }
 paintTaskBadges();
 if(typeof paintOpenSessions==='function')paintOpenSessions();
}
// ws (1.125): the search words, marked in the row's text and its conversation.
function taskRowHTML(t,ws=[]){
 const where=t.session?ListTools.mark(t.sessionTitle||sessionName(t.session),ws):'';
 const facts=[t.dueAt?`<span class="${dueClass(t)}">${esc(taskWhen(t))}</span>`:'',kindsMixed()&&taskKind()==='all'?`<span>${kindName(t)}</span>`:'',where?`<span>${where}</span>`:'',t.summary?'<span>With context</span>':''].filter(Boolean).join('<span aria-hidden="true">·</span>');
 return `<div class="session-item task-item ${t.done?'finished':''} ${t.due?'due':''}${isLate(t)?' late':''}" data-item="${esc(t.id)}">
  <button class="task-check" data-task-check="${esc(t.id)}" aria-label="${t.done?'Reopen':'Mark done'}: ${esc(t.text)}" aria-pressed="${t.done}">${t.done?IC.tick:IC.task}</button>
  <button class="row" data-task-open="${esc(t.id)}"><span class="body"><span class="title">${ListTools.mark(t.text,ws)}</span>${facts?`<span class="session-status">${facts}</span>`:''}</span></button>
  <button class="session-more icon" data-task-more="${esc(t.id)}" aria-label="Options for ${esc(t.text)}">${IC.more}</button></div>`;
}
// A project reminder in the list (1.50): the hourglass opens its options (Remind later, Dismiss), the row opens the card.
function reminderRowHTML(r,ws=[]){
 const facts=[`<span class="${dueClass(r)}">${dueLead(r)}${esc(fmtDue(r.dueAt))}</span>`,`<span>${ListTools.mark(r.projectName,ws)}</span>`,r.taskText&&r.taskText!==r.label?`<span>${ListTools.mark(r.taskText,ws)}</span>`:''].filter(Boolean).join('<span aria-hidden="true">·</span>');
 return `<div class="session-item task-item reminder-item ${r.due?'due':''}${isLate(r)?' late':''}" data-item="${esc(r.id)}">
  <button class="task-check" data-reminder-more="${esc(r.project)}/${esc(r.id)}" aria-label="Reminder options: ${esc(r.label)}">${IC.hourglass}</button>
  <a class="row" href="${viewHref('projects/'+r.project)}" data-reminder-open="${esc(r.project)}"><span class="body"><span class="title">${ListTools.mark(r.label,ws)}</span><span class="session-status">${facts}</span></span></a>
  <button class="session-more icon" data-reminder-more="${esc(r.project)}/${esc(r.id)}" aria-label="Options for reminder ${esc(r.label)}">${IC.more}</button></div>`;
}

/* ---------- order and search (1.125, Damon's request; listtools.js) ---------- */
// [value, label, what it does, the words in the header after "To do, "]. The first is the default.
const TASK_ORDERS=[['due','Due first','Dated tasks and reminders soonest first, then undated ones, newest first','due first'],
 ['new','Newest added','The task added most recently first','newest first'],['old','Oldest added','The oldest task first','oldest first'],
 ['name','A–Z','By the task’s text','A–Z'],['workspace','Workspace','Grouped by workspace, due first in each','by workspace']];
const taskOrder=()=>TASK_ORDERS.some(([v])=>v===tasksSnap?.order)?tasksSnap.order:'due';
const taskOrderTag=()=>'To do, '+TASK_ORDERS.find(([v])=>v===taskOrder())[3];
/* ---------- Reminders and Pocket sessions (1.186) ---------- */
// A task is a Pocket session (the owner opens a conversation to get it done) or a Reminder (they do it themselves). The
// filter shows once the list has both. The choice is this device's; badges and the app icon keep counting everything due.
const TASK_KINDS=[['all','All'],['reminder','Reminders'],['session','Pocket sessions']];
const kindName=t=>t.kind==='session'?'Pocket session':'Reminder';
const otherKind=t=>t.kind==='session'?'reminder':'session';
const kindsMixed=()=>['reminder','session'].every(k=>tasksSnap?.tasks.some(t=>t.kind===k));
const taskKind=()=>{const v=kindsMixed()?readLocal('pc-task-kind','all'):'all';return TASK_KINDS.some(([k])=>k===v)?v:'all';};
const ofKind=(t,k=taskKind())=>k==='all'||t.kind===k;
const kindReminders=(k=taskKind())=>k==='session'?[]:dueReminders(); // a project's reminders are reminders
const noKindTasks=()=>`No ${taskKind()==='session'?'Pocket sessions':'reminders'} to do.`;
const kindDue=()=>[...tasksSnap.tasks.filter(t=>ofKind(t)),...kindReminders()].filter(x=>x.due);
function setTaskKind(k){writeLocal('pc-task-kind',k);paintTasksView();paintRailTasks();}
const taskKindsHTML=prefix=>!kindsMixed()?'':`<div class="doc-filters task-kinds" role="group" aria-label="Show tasks">${TASK_KINDS.map(([k,l])=>`<button class="chip" id="${prefix}-${k}" data-task-kind="${k}" aria-pressed="${k===taskKind()}">${l} <span>${tasksSnap.tasks.filter(t=>!t.done&&ofKind(t,k)).length+kindReminders(k).length}</span></button>`).join('')}</div>`;
const bindTaskKinds=root=>root.querySelectorAll('[data-task-kind]').forEach(b=>b.onclick=()=>setTaskKind(b.dataset.taskKind));
let taskQuery='',railTaskQuery=''; // the full page's search and the rail's, each its own
async function setTaskOrder(v){
 if(!tasksSnap||!TASK_ORDERS.some(([o])=>o===v))return;
 const was=tasksSnap.order;tasksSnap.order=v;tasksSnap.orderPending=true;paintTasksView();paintRailTasks(); // a refresh while it saves keeps it
 const ok=await ListTools.saveOrder('tasksOrder',v);if(tasksSnap){tasksSnap.orderPending=false;if(!ok){tasksSnap.order=was;paintTasksView();paintRailTasks();}}
}
// What a search looks through: a task's text, its context, its conversation and its workspace; a reminder's name, project and step.
const taskSearchText=t=>[t.text,t.summary||'',t.session?t.sessionTitle||sessionName(t.session):'',t.directory?projName(t.directory):''].join(' ').toLowerCase();
const reminderSearchText=r=>[r.label,r.projectName||'',r.taskText||''].join(' ').toLowerCase();
const byDue=(a,b)=>(a.dueAt&&b.dueAt)?Date.parse(a.dueAt)-Date.parse(b.dueAt):a.dueAt?-1:b.dueAt?1:Date.parse(b.created)-Date.parse(a.created);
const byText=(a,b)=>a.localeCompare(b,undefined,{sensitivity:'base',numeric:true});
// To do in the chosen order, as groups: [{head, due, rows}] (head '' for an unheaded run). Due first keeps 1.50's one
// timeline of tasks and project reminders; the other orders sort the tasks and gather reminders, which have no "added"
// date, in a Project reminders group after them, soonest first.
function todoGroups(ws=[]){
 const open=tasksSnap.tasks.filter(t=>!t.done&&ofKind(t)&&(!ws.length||ListTools.matches(taskSearchText(t),ws)));
 const rems=kindReminders().filter(r=>!ws.length||ListTools.matches(reminderSearchText(r),ws));
 const row=t=>taskRowHTML(t,ws),o=taskOrder();
 if(o==='due'){
  const dated=open.filter(t=>t.dueAt).map(t=>({at:Date.parse(t.dueAt),html:row(t)})),rs=rems.map(r=>({at:Date.parse(r.dueAt),html:reminderRowHTML(r,ws)}));
  const rows=[...dated,...rs].sort((a,b)=>a.at-b.at).map(x=>x.html).concat(open.filter(t=>!t.dueAt).sort(byDue).map(row));
  return rows.length?[{head:'',due:0,late:0,rows}]:[];
 }
 const remGroup=rems.length?[{head:'Project reminders',due:rems.filter(r=>r.due).length,late:rems.filter(r=>isLate(r)).length,rows:rems.slice().sort((a,b)=>Date.parse(a.dueAt)-Date.parse(b.dueAt)).map(r=>reminderRowHTML(r,ws))}]:[];
 if(o==='workspace'){
  const by=new Map();for(const t of open){const k=t.directory?projName(t.directory):'';if(!by.has(k))by.set(k,[]);by.get(k).push(t);}
  const keys=[...by.keys()].sort((a,b)=>!a?1:!b?-1:byText(a,b)); // No workspace last
  return keys.map(k=>({head:k||'No workspace',due:by.get(k).filter(t=>t.due).length,late:by.get(k).filter(t=>isLate(t)).length,rows:by.get(k).sort(byDue).map(row)})).concat(remGroup);
 }
 const cmp=o==='new'?(a,b)=>Date.parse(b.created)-Date.parse(a.created):o==='old'?(a,b)=>Date.parse(a.created)-Date.parse(b.created):(a,b)=>byText(a.text,b.text);
 return (open.length?[{head:'',due:0,late:0,rows:open.sort(cmp).map(row)}]:[]).concat(remGroup);
}
const groupHeadHTML=g=>g.head?`<h3 class="list-group-head">${esc(g.head)} <span>${g.rows.length}${g.due?` · ${dueWordsHTML(g.due,g.late)}`:''}</span></h3>`:'';
const groupsHTML=groups=>groups.map(g=>groupHeadHTML(g)+g.rows.join('')).join('');
const doneMatches=ws=>tasksSnap.tasks.filter(t=>t.done&&ofKind(t)&&(!ws.length||ListTools.matches(taskSearchText(t),ws)));
// Open tasks and project reminders in one order (kept for callers from before 1.125): the rows of every group.
function openRows(){return todoGroups().flatMap(g=>g.rows);}
// The page's list under its toolbar; a search repaints only this, so typing never rebuilds the box under the cursor.
function taskBodyHTML(){
 const ws=ListTools.words(taskQuery),groups=todoGroups(ws),count=groups.reduce((n,g)=>n+g.rows.length,0),done=doneMatches(ws),dueNow=kindDue(),due=dueNow.length;
 const withProjects=typeof projectsOn==='function'&&projectsOn();
 const checkbacks=ws.length||taskKind()!=='all'?'':(typeof CheckBacks!=='undefined'?CheckBacks.tasksHTML(tasksSnap):'')+(typeof JobKeys!=='undefined'?JobKeys.tasksHTML(tasksSnap):''); // 1.119: read-only, between the to-dos and Done (1.124: then the Jobs group); not while searching
 if(ws.length&&!count&&!done.length)return `<p class="sheet-help project-empty" role="status">No tasks match “${esc(taskQuery.trim())}”.</p>`;
 const any=count||done.length||tasksSnap.tasks.length||dueReminders().length;
 if(!any)return `<p class="sheet-help project-empty">No tasks yet. Add one here, from a conversation's Add task chip, or by telling an agent "create a task to …". A task can carry a date and the context of the conversation it came from, and Start opens a new conversation with it.${withProjects?' Project reminders appear here too, when a project has one.':''}</p>${checkbacks}`;
 return `${count?`<section class="session-group project-group"><h2>To do <span>${count}${!ws.length&&due?` · ${dueWordsHTML(due,dueNow.filter(x=>isLate(x)).length)}`:''}</span></h2>${groupsHTML(groups)}</section>`:ws.length?'':taskKind()!=='all'?`<p class="sheet-help project-empty">${noKindTasks()}</p>`:'<p class="sheet-help project-empty">Nothing to do. Add a task here, or from a conversation with Add task.</p>'}
  ${checkbacks}${done.length?`<details class="session-group project-group settings-details"${ws.length?' open':''}><summary><h2>Done <span>${done.length}</span></h2></summary>${done.map(t=>taskRowHTML(t,ws)).join('')}</details>`:''}`;
}
function taskListHTML(){
 const has=tasksSnap.tasks.length||dueReminders().length;
 return (specialistsOn()?'<p><a href="#/agents">Agents</a></p>':'')+keptAsideHTML(tasksSnap.keptAside)+`<div class="session-home-head"><h2>Tasks</h2><span class="project-head-actions"><button class="chip" id="tk-add">${IC.plus}Add task</button></span></div>
  ${has?`<div class="documents-tools list-tools">${ListTools.searchHTML({id:'tk-query',label:'Search tasks by text, context, conversation or workspace',placeholder:'Search tasks',value:taskQuery})}${ListTools.selectHTML({id:'tk-order',choices:TASK_ORDERS,value:taskOrder()})}</div>${taskKindsHTML('tk-kind')}`:''}
  <div id="tk-list">${taskBodyHTML()}</div>`;
}
function bindTaskBody(root){
 bindTaskRows(root);
 if(typeof CheckBacks!=='undefined')CheckBacks.bindTasks(root);
 if(typeof JobKeys!=='undefined')JobKeys.bindTasks(root);
}
function bindTaskRows(root){
 root.querySelectorAll('[data-task-check]').forEach(b=>b.onclick=()=>{const t=taskById(b.dataset.taskCheck);if(t)taskAct({action:'update',task:t.id,expected_revision:t.revision,done:!t.done},t.done?'Task reopened':'Task done');});
 root.querySelectorAll('[data-task-open]').forEach(b=>b.onclick=()=>taskSheet(b.dataset.taskOpen));
 root.querySelectorAll('[data-task-more]').forEach(b=>b.onclick=()=>taskMenu(b.dataset.taskMore));
 root.querySelectorAll('[data-reminder-more]').forEach(b=>b.onclick=()=>{const [project,id]=b.dataset.reminderMore.split('/');if(typeof reminderOptions==='function')reminderOptions(project,id);});
 root.querySelectorAll('a[data-reminder-open]').forEach(a=>a.onclick=e=>{const id='projects/'+a.dataset.reminderOpen;if(typeof openViewPreferred==='function')openViewPreferred(id,'pc-projects-open',e,isWide()&&typeof boardView!=='undefined'&&boardView!==id);});
}
// Repaint whatever shows tasks after the board changed (a reminder set, replaced or dismissed), from projects.js.
function repaintDue(){paintTasksView();paintRailTasks();paintTaskBadges();}

/* ---------- one task: the sheet, options, editor, start ---------- */
function taskSheet(id){
 const t=taskById(id);if(!t)return;
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet task-sheet';
 const facts=[t.dueAt?`<span class="${dueClass(t)}">${esc(taskWhen(t))}</span>`:'<span>No date</span>',`<span>${kindName(t)}</span>`,t.session?`<span>From ${esc(t.sessionTitle||sessionName(t.session))}</span>`:'',t.directory?`<span>${esc(projName(t.directory))}</span>`:'',`<span>Added ${esc(rel(Date.parse(t.created)))}${t.by==='cli'?' by an agent':''}${t.done?' · Done '+esc(rel(Date.parse(t.doneAt))):''}</span>`].filter(Boolean).join('');
 // What this kind calls for comes first: Start for a Pocket session, Mark done for a Reminder, which keeps Start further down.
 const start=t.done?'':`<button class="opt" data-start>${IC.plus}<span>Start<span class="sub">A new conversation with this task as its first message, ready to send</span></span></button>`,
  session=t.session?`<button class="opt" data-session>${IC.term}<span>Open the conversation<span class="sub">${esc(t.sessionTitle||sessionName(t.session))}</span></span></button>`:'',
  finish=`<button class="opt" data-done>${t.done?IC.swap:IC.tick}<span>${t.done?'Reopen':'Mark done'}</span></button>
  ${t.done||!t.dueAt?'':`<button class="opt" data-later>${IC.hourglass}<span>Remind later<span class="sub">Pick a new time; it is announced again then</span></span></button>`}`;
 sh.innerHTML=`<h2>Task</h2><p class="task-text">${esc(t.text)}</p><div class="task-facts">${facts}</div>
  ${t.summary?`<div class="task-summary"><h3>Context</h3>${esc(t.summary)}</div>`:''}
  ${t.kind==='session'?start+session+finish:finish+start+session}
  <button class="opt" data-edit>${IC.pen}<span>Edit<span class="sub">Text, date, type and context</span></span></button>
  <button class="opt" data-kind>${IC.swap}<span>${t.kind==='session'?'Make it a Reminder<span class="sub">You do it yourself, no conversation needed</span>':'Make it a Pocket session<span class="sub">You open a conversation to get it done</span>'}</span></button>
  <button class="opt" data-remove>${IC.x}<span>Remove</span></button>`;
 sh.querySelector('[data-start]')?.addEventListener('click',()=>{closeCurrentSheet?.();startTask(t);});
 sh.querySelector('[data-session]')?.addEventListener('click',()=>{closeCurrentSheet?.();location.hash='#/chat/'+t.session;});
 sh.querySelector('[data-done]').onclick=()=>{closeCurrentSheet?.();taskAct({action:'update',task:t.id,expected_revision:t.revision,done:!t.done},t.done?'Task reopened':'Task done');};
 sh.querySelector('[data-later]')?.addEventListener('click',()=>{closeCurrentSheet?.();taskLaterSheet(t);});
 sh.querySelector('[data-edit]').onclick=()=>{closeCurrentSheet?.();taskEditor(t);};
 sh.querySelector('[data-kind]').onclick=()=>{closeCurrentSheet?.();taskAct({action:'update',task:t.id,expected_revision:t.revision,kind:otherKind(t)},'Now a '+kindName({kind:otherKind(t)}));};
 sh.querySelector('[data-remove]').onclick=()=>{closeCurrentSheet?.();confirmSheet('Remove this task?',t.text,'Remove it',()=>taskAct({action:'remove',task:t.id},'Task removed'));};
 mountSheet(scrim,sh);
}
const taskMenu=taskSheet;
// Remind later (1.50): the same quick picks as a project reminder, in this device's zone; the task keeps its text and context.
function taskLaterSheet(t){
 const picks=typeof quickPicks==='function'?quickPicks():[];
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 sh.innerHTML=`<h2>Remind later</h2><p class="sheet-name">${esc(t.text)}</p>
  ${picks.map(([k,label,d])=>`<button class="opt" data-pick="${k}"><span class="dot"></span><span>${label}<span class="sub">${esc(fmtDue(d.toISOString()))}</span></span></button>`).join('')}
  <form class="project-form reminder-form"><label class="voice-field">Another time<input type="datetime-local" name="when" required></label><button class="primary" type="submit">Set the time</button></form>`;
 const send=d=>{closeCurrentSheet?.();taskAct({action:'update',task:t.id,expected_revision:t.revision,dueAt:d.toISOString()},'Task moved to '+fmtDue(d.toISOString()));};
 sh.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>send(picks.find(x=>x[0]===b.dataset.pick)[2]));
 sh.querySelector('form').onsubmit=e=>{e.preventDefault();const d=new Date(e.target.elements.when.value);if(Number.isNaN(d.getTime()))return toast('Pick a date and time.');if(d.getTime()<Date.now()-60000)return toast('That time has passed.');send(d);};
 mountSheet(scrim,sh);
}
// Start: a New session in the task's workspace with the task as the draft, so one tap of Send begins the work.
function startTask(t){
 const lines=[t.text];
 if(t.summary)lines.push('','Context from the earlier conversation:',t.summary);
 lines.push('',`(Pocket task ${t.id}. When it is finished, mark it done with pocket-tasks done ${t.id}.)`);
 saveBriefing(lines.join('\n'));
 try{localStorage.removeItem(newStartKeyOf(NEW_BASE));if(t.directory)localStorage.setItem('pc-lastproj',t.directory);if(t.session)localStorage.setItem('pc-provider',window.PocketEngines.providerOf(t.session));}catch{}
 showNew();
}
// New task, or edit one. From a session the editor can include a briefing on that session, written by the titles helper.
function taskEditor(t,{session=null,sessionTitle='',directory=''}={}){
 let revision=t?.revision; // 1.124.2: after a refused Save, the current revision, so the next Save is the owner's overwrite and not the same refusal
 // 1.124.5: that second Save sent every field of the sheet, so it put back the old value of a field the other side (an
 // agent, another device) had just changed and the owner had not touched. A refused Save now refills those fields from
 // the current task, keeps the ones the owner edited, and says which is which, as Edit project does.
 let base=t;
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 const local=iso=>{if(!iso)return '';const d=new Date(iso);const p=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;};
 const fromSession=!t&&session;
 sh.innerHTML=`<h2>${t?'Edit task':'New task'}</h2>${fromSession?`<p class="sheet-name">${esc(sessionTitle||'This conversation')}</p>`:''}
  <form class="project-form task-form">
   <p class="project-stale" data-stale role="status" hidden></p>
   ${t?'':'<p class="project-stale" data-similar role="status" hidden></p><div class="task-similar" data-similar-rows hidden></div>'}
   <label class="voice-field">Task<textarea name="text" maxlength="600" rows="2" required placeholder="What needs doing">${esc(t?.text||'')}</textarea></label>
   <div class="task-due-row"><label class="voice-field">Date and time (optional)<input type="datetime-local" name="when" value="${esc(local(t?.dueAt))}"></label><button class="chip" type="button" data-clear-when>No date</button></div>
   <label class="voice-field">Type<select name="kind"><option value="reminder">Reminder: I do it myself</option><option value="session"${(t?t.kind==='session':fromSession||taskKind()==='session')?' selected':''}>Pocket session: I open one to do it</option></select></label>
   ${fromSession?`<button type="button" class="opt" data-summarize aria-pressed="true"><span class="dot on"></span><span>Include a summary of this conversation<span class="sub">A few lines on what this conversation is doing, written by the titles helper, kept with the task</span></span></button><p class="task-writing" role="status" hidden>Writing the summary…</p>`
    :t?`<label class="voice-field">Context<textarea name="summary" maxlength="2000" rows="4" placeholder="What someone picking this up later needs to know">${esc(t.summary||'')}</textarea></label>`:''}
   <button class="primary" type="submit">${t?'Save changes':'Add task'}</button>
  </form>`;
 const form=sh.querySelector('form');
 const TASK_FIELDS=[['text','task'],['when','date'],['kind','type'],['summary','context']],shownOf=(task,k)=>k==='when'?local(task?.dueAt):String(task?.[k]??'');
 const takeCurrent=cur=>{
  const took=[],kept=[];
  for(const [k,label] of TASK_FIELDS){const el=form.elements[k];if(!el||shownOf(cur,k)===shownOf(base,k))continue;
   if(el.value.trim()===shownOf(base,k).trim()){el.value=shownOf(cur,k);took.push(label);}else if(el.value.trim()!==shownOf(cur,k).trim())kept.push(label);}
  base=cur;revision=cur.revision;
  const note=form.querySelector('[data-stale]');
  note.textContent=`This task changed while you were editing.${took.length?` Now showing the new ${took.join(', ')}.`:''}${kept.length?` Your ${kept.join(', ')} ${kept.length>1?'are':'is'} kept; saving replaces the other change there.`:''} Check the form, then save again.`;
  note.hidden=false;note.scrollIntoView({block:'nearest'});return true;
 };
 // 1.155: an open task that already says this. The sheet stays open and names it: the owner opens that task to update it,
 // or adds theirs anyway. Changing the words asks again. `anyway` is the text the owner said to add regardless.
 let anyway=null;
 const submit=form.querySelector('.primary'),likeNote=form.querySelector('[data-similar]'),likeRows=form.querySelector('[data-similar-rows]');
 const clearSimilar=()=>{if(!likeNote||likeNote.hidden)return;anyway=null;likeNote.hidden=true;likeRows.hidden=true;likeRows.innerHTML='';submit.textContent='Add task';};
 const showSimilar=(like,text)=>{
  if(!likeNote||!like.length)return false;
  anyway=text;
  likeNote.textContent=like.length>1?'Open tasks already say this. Open one to update it, or add yours anyway.':'An open task already says this. Open it to update it, or add yours anyway.';
  likeRows.innerHTML=like.map(x=>`<button class="opt" type="button" data-similar-open="${esc(x.id)}">${IC.task}<span>${esc(x.text)}<span class="sub">${esc([taskWhen(x)||'No date',x.session?'From '+(x.sessionTitle||sessionName(x.session)):''].filter(Boolean).join(' · '))}</span></span></button>`).join('');
  for(const b of likeRows.querySelectorAll('[data-similar-open]'))b.onclick=async()=>{const id=b.dataset.similarOpen;closeCurrentSheet?.();try{await loadTasks(true);}catch{}if(taskById(id))taskSheet(id);else toast('That task is no longer on the list.');};
  likeNote.hidden=false;likeRows.hidden=false;submit.textContent='Add anyway';
  likeRows.querySelector('button').focus({preventScroll:true});likeNote.scrollIntoView({block:'nearest'}); // the keyboard lands on the task that is there, not on Add anyway
  return true;
 };
 if(!t)form.elements.text.addEventListener('input',clearSimilar);
 sh.querySelector('[data-clear-when]').onclick=()=>{form.elements.when.value='';};
 const sum=sh.querySelector('[data-summarize]');if(sum)sum.onclick=()=>{const on=sum.getAttribute('aria-pressed')!=='true';sum.setAttribute('aria-pressed',String(on));sum.querySelector('.dot').classList.toggle('on',on);};
 form.onsubmit=async e=>{
  e.preventDefault();
  const text=form.elements.text.value.trim();if(!text)return;
  let dueAt=null;
  if(form.elements.when.value){const d=new Date(form.elements.when.value);if(Number.isNaN(d.getTime()))return toast('Pick a date and time, or clear it.');dueAt=d.toISOString();}
  const btn=form.querySelector('.primary');btn.disabled=true;
  if(!t&&anyway!==text){ // 1.155: asked before a summary is written, so nothing is spent on a task that is already there
   let like=[];try{like=(await api('/tasks/similar',{method:'POST',body:JSON.stringify({text}),signal:AbortSignal.timeout(8000)})).similar||[];}catch{} // no answer: the add itself is still checked
   if(showSimilar(like,text)){btn.disabled=false;return;}
  }
  let summary=t?form.elements.summary?.value.trim()||'':'';
  if(fromSession&&sum?.getAttribute('aria-pressed')==='true'){
   const note=sh.querySelector('.task-writing');note.hidden=false;
   try{const r=await api('/tasks/summary',{method:'POST',body:JSON.stringify({session,text}),signal:AbortSignal.timeout(100000)});summary=r.summary||'';if(!summary)toast(r.reason==='short'?'The conversation is too short to summarize; task added without context.':'No summary could be written; task added without context.');}
   catch{toast('No summary could be written; task added without context.');}
   note.hidden=true;
  }
  const kind=form.elements.kind.value;
  const body=t?{action:'update',task:t.id,expected_revision:revision,text,dueAt,kind,summary}:{action:'add',text,dueAt,kind,summary,...(session?{session,sessionTitle}:{}),directory,...(anyway===text?{allowSimilar:true}:{})};
  const out=await taskAct(body,t?'Task updated':dueAt?'Task added for '+fmtDue(dueAt):'Task added',t?takeCurrent:undefined,t?undefined:like=>showSimilar(like,text));
  btn.disabled=false;if(!out)return;closeCurrentSheet?.();
 };
 mountSheet(scrim,sh);
}
// From a session's toolbar chip or options: a task that remembers this session and can carry its briefing.
function addTaskFromSession(s){
 if(!tasksOn())return;
 taskEditor(null,{session:s.id,sessionTitle:s.title||'',directory:s.cwd||''});
}
// The conversation's Add task control: a chip in the message toolbar, an icon in the working row (1.36).
function paintChatTask(){
 const b=$('#task-open');if(!b)return;
 if(!tasksOn()||!chatId){b.hidden=true;return;}
 b.hidden=false;
 b.innerHTML=b.classList.contains('icon')?IC.task:IC.task+'<span>Add task</span>';
 b.setAttribute('aria-label','Add a task from this conversation');b.title='Add a task: a to-do with an optional date, kept with this conversation';
 b.onclick=()=>addTaskFromSession((typeof chatSessionRow!=='undefined'&&chatSessionRow)||allSessions.find(r=>r.id===chatId)||{id:chatId,title:chatTitle,cwd:''});
}

/* ---------- rail, home chip, badges, tabs ---------- */
// The rail's rows: up to 40 open items in the chosen order; while searching, every match, finished ones after.
function railTaskRowsHTML(){
 const ws=ListTools.words(railTaskQuery),groups=todoGroups(ws);
 if(ws.length){
  const done=doneMatches(ws),open=groupsHTML(groups);
  return open||done.length?open+done.map(t=>taskRowHTML(t,ws)).join(''):`<p class="sheet-help">No tasks match “${esc(railTaskQuery.trim())}”.</p>`;
 }
 let left=40;const shown=[];
 for(const g of groups){if(left<=0)break;const rows=g.rows.slice(0,left);left-=rows.length;shown.push({...g,rows});}
 const done=doneMatches([]).length;
 return (shown.length?groupsHTML(shown):taskKind()!=='all'?`<p class="sheet-help">${noKindTasks()}</p>`:'<p class="sheet-help">Nothing to do. Add a task, or ask an agent to create one.</p>')
  +(done?`<a class="rail-done-link" href="${viewHref('tasks')}" data-view-link>${done} done</a>`:'');
}
function railTaskSummary(){
 const ws=ListTools.words(railTaskQuery);if(!ws.length)return '';
 const n=todoGroups(ws).reduce((k,g)=>k+g.rows.length,0),d=doneMatches(ws).length,total=tasksSnap.tasks.filter(t=>ofKind(t)).length+kindReminders().length;
 return `${n+d} of ${total} match${d?`, ${d} done`:''}`;
}
function railTasksHTML(){
 if(!tasksSnap)return '<p class="sheet-help">Loading tasks…</p>';
 const has=tasksSnap.tasks.length||dueReminders().length;
 return `<div class="rail-projects rail-tasks"><div class="rail-project-actions"><button class="chip" id="rail-task-add">${IC.plus}Add task</button><a class="chip" href="${viewHref('tasks')}" data-view-link>${kindsMixed()?'Full list':'All'}</a></div>
  ${has?`<div class="rail-list-tools" id="rail-filter-controls">${ListTools.searchHTML({id:'rail-task-query',label:'Search tasks',placeholder:'Search tasks',value:railTaskQuery})}${ListTools.sortButtonHTML({id:'rail-task-sort',choices:TASK_ORDERS,value:taskOrder()})}</div>
  ${ListTools.summaryHTML({text:railTaskSummary(),clearId:'rail-task-clear'})}${taskKindsHTML('rail-kind')}`:''}
  <div class="rail-task-rows">${railTaskRowsHTML()}</div></div>`;
}
let railTasksPainted='';
function paintRailTasks(){
 const el=document.getElementById('rail');if(!el||railView()!=='tasks')return;
 const html=railTasksHTML();
 if(html!==railTasksPainted||!el.querySelector('.rail-tasks')){ // 1.50: a refresh that changes nothing leaves the rows alone
  railTasksPainted=html;ListTools.keepFocus(el,()=>{el.innerHTML=html;});
  el.querySelector('#rail-task-add')?.addEventListener('click',()=>taskEditor(null));
  bindTaskRows(el);bindTaskKinds(el);
  // 1.125: search repaints the rows and the count line only; the sort button opens the order sheet.
  const search=v=>{
   railTaskQuery=v;const rows=el.querySelector('.rail-task-rows'),sum=el.querySelector('.list-summary');
   if(rows){rows.innerHTML=railTaskRowsHTML();bindTaskRows(rows);}
   if(sum){const t=railTaskSummary();sum.hidden=!t;sum.querySelector('span').textContent=t;}
   railTasksPainted=railTasksHTML();
  };
  ListTools.bindSearch(el.querySelector('#rail-task-query'),search);
  el.querySelector('#rail-task-clear')?.addEventListener('click',()=>{const q=el.querySelector('#rail-task-query');if(q){q.value='';q.focus();}search('');});
  el.querySelector('#rail-task-sort')?.addEventListener('click',()=>ListTools.pickOrder({title:'Sort tasks',where:'Tasks',choices:TASK_ORDERS,value:taskOrder(),onPick:setTaskOrder}));
  if(typeof paintWorkspaceDensity==='function')paintWorkspaceDensity(); // the Filters toggle folds the search row
 }
 if(!tasksSnap||Date.now()-tasksAt>4000)loadTasks(true).then(()=>{paintRailTasks();paintTaskBadges();}).catch(()=>{const r=document.getElementById('rail');if(!tasksSnap&&r&&railView()==='tasks')r.innerHTML='<p class="sheet-help">Tasks could not load.</p>';});else paintTaskBadges();
}
function paintTaskBadges(){
 const due=dueTotal(); // 1.50: tasks and project reminders together; the Projects segment stops counting while Tasks is on
 paintChatTask();
 const late=due?lateTotal():0,words=due?`Tasks, ${due} due${late?`, ${late} past due`:''}`:'Tasks'; // 1.179: the second, smaller count
 document.querySelectorAll('[data-tasks-badge]').forEach(el=>{
  el.textContent=due?String(due):'';
  const set=el.closest('[data-tasks-badges]'),seg=el.closest('button');(set||el).hidden=!due;
  const l=set?.querySelector('[data-tasks-late]');if(l){l.textContent=late?String(late):'';l.hidden=!late;}
  if(seg){seg.title=words;seg.setAttribute('aria-label',words);} // the counts in words, for a pointer and a screen reader
 });
 document.querySelectorAll('[data-tasks-home]').forEach(el=>{el.innerHTML='Tasks'+(due?' · '+dueWordsHTML(due,late):'');el.classList.toggle('due',due>0);});
 paintAppBadge();
}
const dueWords=n=>n===1?'One item is due':n+' items are due';
const taskTabState=()=>{const due=dueTotal();const late=due?lateTotal():0;return due?{kind:'due',label:(dueReminders().length?dueWords(due):due===1?'A task is due':due+' tasks are due')+(late?`, ${late} past due`:'')}:null;};
function tasksTick(){if(!tasksOn()||document.visibilityState!=='visible'||!(taskView||railView()==='tasks'||document.querySelector('[data-tasks-home],[data-tasks-badge]')))return;loadTasks(true).then(()=>{paintTasksView();paintRailTasks();paintTaskBadges();if(typeof paintOpenSessions==='function')paintOpenSessions();}).catch(()=>{});}
setInterval(tasksTick,30000);onListsStale(tasksTick);
