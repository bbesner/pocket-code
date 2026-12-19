/* Projects (1.29): the tracked-project board inside Pocket Code. Off until Settings → Features turns it on
   (window.pocketFeatures.projects, from /api/me). Views: the list (#/projects), one card (#/projects/<id>)
   and Scheduled (#/projects/scheduled). A view opens like a session: as a tab, beside a conversation, or
   full-screen on the phone. Data comes from /api/board; every change goes through /api/board/act and the
   returned card replaces the local one, so a stale edit shows the current card instead of overwriting it. */
const viewHref=id=>'#/'+id; // isViewId, tabHref: workspace.js
const projectsOn=()=>Boolean(window.pocketFeatures?.projects);
// 1.60: Assistant mode (a per-instance switch) and the app's name that follows it.
const assistantMode=()=>Boolean(window.pocketFeatures?.assistantMode);
const appName=()=>assistantMode()?'Pocket Assistant':'Pocket Code';
let boardSnap=null,boardAt=0,boardLoading=null,boardView=null;
// A working directory can serve several conversations. Only a card's explicit links count.
const sessionProjects=new Map();
const linkedProject=id=>projectsOn()?sessionProjects.get(id):null;
function refreshSessionProjects(){
 sessionProjects.clear();
 for(const project of boardSnap.projects){
  for(const id of project.sessions){
   const first=sessionProjects.get(id);
   if(!first||(first.status==='done'&&project.status!=='done'))sessionProjects.set(id,project);
  }
 }
 paintSessionResults();
 paintChatProject();
}
const projectById=id=>boardSnap?.projects.find(p=>p.id===id)||null;
async function loadBoard(force){
 if(!force&&boardSnap&&Date.now()-boardAt<4000)return boardSnap;
 if(boardLoading)return boardLoading;
 boardLoading=apiList('/board?history=0',{signal:AbortSignal.timeout(8000)}).then(s=>{boardSnap=s;boardAt=Date.now();refreshSessionProjects();return s;}).finally(()=>{boardLoading=null;});
 return boardLoading;
}
// 1.127.2: the list comes without the cards' histories (three quarters of its size) and names each one's length in
// historyCount. A card's history is read when the card opens and kept until the card changes; the card /board/act answers
// with still carries its own, and so does every card from a server older than this.
const historyKept=new Map(); // project id -> {key, revision, updated, history}
const historyLoading=new Map(); // project id -> {key, promise}
const historyKey=p=>p.revision+'|'+p.updated; // every change to a card moves both
const keepHistory=p=>{if(Array.isArray(p?.history))historyKept.set(p.id,{key:historyKey(p),revision:p.revision,updated:p.updated,history:p.history});};
const historyNewer=(a,b)=>(Date.parse(a.updated)-Date.parse(b.updated)||a.revision-b.revision)>0; // by time of change, then by revision
const historyOf=p=>p.history||historyKept.get(p.id)?.history||null; // the kept one can be a change behind until the read lands
const historyCurrent=p=>Array.isArray(p.history)||historyKept.get(p.id)?.key===historyKey(p);
function loadHistory(p){
 if(historyCurrent(p))return Promise.resolve(historyOf(p));
 const key=historyKey(p),going=historyLoading.get(p.id);
 if(going?.key===key)return going.promise;
 const promise=api('/board/history?project='+encodeURIComponent(p.id),{signal:AbortSignal.timeout(8000)})
  .then(r=>{ // an answer that left before a change made here must not replace the history that change came back with
   const kept=historyKept.get(p.id);if(!(kept&&historyNewer(kept,r)))keepHistory(r.history&&{id:p.id,revision:r.revision,updated:r.updated,history:r.history});
   return historyOf(p);})
  .finally(()=>{if(historyLoading.get(p.id)?.promise===promise)historyLoading.delete(p.id);});
 historyLoading.set(p.id,{key,promise});
 return promise;
}
function mergeProject(p){
 keepHistory(p);
 if(!boardSnap)return;const i=boardSnap.projects.findIndex(x=>x.id===p.id);
 if(i<0)boardSnap.projects.push(p);else boardSnap.projects[i]=p;
 const now=Date.now();
 boardSnap.scheduled=boardSnap.projects.flatMap(q=>q.reminders.map(r=>({...r,due:Date.parse(r.dueAt)<=now,project:q.id,projectName:q.name,projectStatus:q.status,taskText:r.task?q.tasks.find(t=>t.id===r.task)?.text||'':''}))).sort((a,b)=>Date.parse(a.dueAt)-Date.parse(b.dueAt));
 boardSnap.dueCount=boardSnap.scheduled.filter(r=>r.due).length;
 refreshSessionProjects();
}
// onStale (1.124.2): called with the current card when the server refuses a stale revision, so an open sheet can take it on.
// onError (1.124.5): called with any other refusal; a sheet that shows the reason itself returns true and there is no toast.
const boardAddQueue=new Map(); // project id -> the step or note being added; the next one waits for it (1.124.5)
async function boardAct(body,done,onStale,onError){
 try{const r=await api('/board/act',{method:'POST',body:JSON.stringify(body)});mergeProject(r.project);if(done)toast(done);paintProjectsView();paintProjectBadges();if(typeof repaintDue==='function')repaintDue();
  if(typeof boardChangedChatMode==='function')boardChangedChatMode(body,r.project); // 1.106: the open conversation's chip follows a link, unlink or switch
  return r.project;}
 catch(e){const cur=e.body?.project;if(e.status===409&&cur){mergeProject(cur);paintProjectsView();if(onStale?.(cur)===true)return null;}else if(onError?.(e)===true)return null;toast(e.message||'Could not update the project');return null;}
}
const boardDueCount=()=>boardSnap?.dueCount||0;
// 1.50: while Tasks is on, the Tasks list is where reminders are listed and counted; Scheduled stays for installs without it.
const dueListView=()=>typeof tasksOn==='function'&&tasksOn()?'tasks':'projects/scheduled';
// Quick times for a reminder or a task (1.50 shared): this device's zone; sent to the server as exact instants.
function quickPicks(){
 const at=(days,hour)=>{const d=new Date();d.setDate(d.getDate()+days);d.setHours(hour,0,0,0);return d;};
 const nextMonday=()=>at(((8-new Date().getDay())%7)||7,9);
 // 1.124.5: on a Monday "Next Monday" and "In a week" are the same morning; the later of two equal picks is left out
 return [['tomorrow','Tomorrow morning',at(1,9)],['three','In three days',at(3,9)],['monday','Next Monday',nextMonday()],['week','In a week',at(7,9)]].filter((p,i,a)=>a.findIndex(q=>+q[2]===+p[2])===i);
}
const viewTitle=id=>id.startsWith('new/')?(typeof openSessions!=='undefined'&&openSessions.find(t=>t.id===id)?.title)||'New conversation':id.startsWith('agents/')?agentViewTitle(id.slice(7)):id==='agents'?'Agents':id==='vault'?'Vault':id==='tasks'?'Tasks':id==='coordination'?'Coordination':id==='tracked'?'Tracked emails':id.startsWith('link/')?(typeof linkViewTitle==='function'?linkViewTitle(id):'Link'):id.startsWith('documents')?(typeof docViewTitle==='function'?docViewTitle(id):'Files'):id==='projects'?'Projects':id==='projects/scheduled'?'Scheduled':projectById(id.slice(9))?.name||'Project';
const fmtDue=iso=>{const d=new Date(iso),now=new Date();const sameYear=d.getFullYear()===now.getFullYear();return d.toLocaleDateString('en-US',{month:'short',day:'numeric',...(sameYear?{}:{year:'numeric'})})+' '+d.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});};
const fmtStamp=iso=>rel(Date.parse(iso));
const statusWord={active:'Active',waiting:'Waiting',done:'Done'};

/* ---------- the three views ---------- */
async function renderProjects(view){
 Voice.onLeave?.();
 boardView=view;if(typeof docView!=='undefined')docView=null;
 const kind=view==='projects'?'list':view==='projects/scheduled'?'scheduled':'card';
 const col=`<header class="bar">
   ${PANE?`<button class="icon" id="pane-main" aria-label="Make this the main view">${IC.swap}</button>`:SOLO?'':`<button class="icon" id="back" aria-label="Back">${IC.back}</button><button class="icon desk" id="railtog" aria-label="Show or hide the conversation list">${IC.panel}</button>`}
   <h1><span class="one" id="ptitle">${esc(viewTitle(view))}</span><span class="tag" id="ptag">${kind==='list'?'Tracked work':kind==='scheduled'?'Reminders, due first':'Project'}</span></h1>
   ${kind==='card'?`<button class="icon" id="pmore" aria-label="Project options">${IC.more}</button>`:''}
   ${SOLO?'':`<button class="icon" id="pwin" aria-label="Open in a new window" title="Open in a new window">${IC.external}</button>`}
   ${PANE||SOLO?'':`<button class="icon desk" id="splitb" aria-label="Split view">${IC.columns}</button>`}
   ${PANE?`<button class="icon" id="pane-close" aria-label="Close this pane">${IC.x}</button>`:''}
  </header>
  <main class="scroll projects-view" id="projects-main" data-kind="${kind}" tabindex="-1"><p class="sheet-help projects-loading">Loading projects…</p></main>`;
 app.innerHTML=withShell(col);
 wireShell();
 if(PANE){$('#pane-main').onclick=()=>paneSay('main',{view});$('#pane-close').onclick=()=>paneSay('close');}
 else if(!SOLO){bindViewBack($('#back'), view);$('#splitb').onclick=chooseBeside;}
 $('#pmore')?.addEventListener('click',()=>projectOptions(view.slice(9)));
 $('#pwin')?.addEventListener('click',()=>openInWindow(view));
 const tog=$('#railtog');if(tog)tog.onclick=()=>{localStorage.setItem('pc-rail',railOpen()?'closed':'open');route();};
 try{await Promise.all([loadBoard(true),typeof refreshSessions==='function'?refreshSessions().catch(()=>{}):null]);} // session names and marks for the linked list
 catch(e){if(boardView!==view)return;const main=$('#projects-main');if(!main)return;if(boardSnap)paintProjectsView();showLibraryError(main,e,'Projects',()=>renderProjects(view),Boolean(boardSnap));restoreViewPosition(view);return;}
 if(boardView!==view)return;
 if(kind==='card'&&!projectById(view.slice(9))){$('#projects-main').innerHTML='<p class="sheet-help">That project does not exist. It may have been removed on another device.</p>';return;}
 if(PANE)paneSay('route',{id:view,title:viewTitle(view)});else if(SOLO)document.title=viewTitle(view)+' · '+appName();else rememberOpenView(view,viewTitle(view)); // a pane's or a solo window's view is not a tab of the outer window
 paintProjectsView();
 restoreViewPosition(view);
}
function paintProjectsView(){
 const main=$('#projects-main');if(!main||!boardSnap||!boardView)return;
 const kind=main.dataset.kind;
 // Never repaint under a typing user; an emptied form (just submitted) repaints and keeps its focus for the next entry.
 const typing=main.contains(document.activeElement)&&document.activeElement.matches('input,textarea')?document.activeElement:null;
 if(typing&&typing.value)return;
 const refocus=typing?(typing.closest('[data-task-add]')?'[data-task-add] input':typing.closest('[data-note-add]')?'[data-note-add] input':null):null;
 if(kind==='list')main.innerHTML=projectListHTML();
 else if(kind==='scheduled')main.innerHTML=scheduledHTML();
 else{const p=projectById(boardView.slice(9));if(!p)return;main.innerHTML=projectCardHTML(p);const t=$('#ptitle');if(t)t.textContent=p.name;const g=$('#ptag');if(g)g.textContent=statusWord[p.status]+(p.directory?' · '+projShort(p.directory):'');}
 bindProjectsView(main);
 bindKeptAside(main,boardSnap,paintProjectsView); // 1.124.5: a list kept aside is named until dismissed
 if(refocus)main.querySelector(refocus)?.focus({preventScroll:true});
 paintProjectBadges();
 if(typeof paintOpenSessions==='function')paintOpenSessions();
}
const sessionMarkHTML=id=>{const st=typeof tabState==='function'?tabState(id):null;return st?`<span class="tab-state ${st.kind==='running'?'ember':st.kind==='background'?'ember dim':'tab-'+st.kind}" role="img" aria-label="${esc(st.label)}"></span>`:'';};
const sessionName=id=>(typeof allSessions!=='undefined'&&allSessions.find(s=>s.id===id)?.title)||(typeof openSessions!=='undefined'&&openSessions.find(s=>s.id===id)?.title)||'Conversation '+id.replace(/^cx:/,'').slice(0,8);
function projectRowHTML(p){
 const due=p.dueCount?`<span class="due-label">${p.dueCount===1?'Reminder due':p.dueCount+' reminders due'}</span>`:p.reminders[0]?`<span>Reminder ${esc(fmtDue(p.reminders[0].dueAt))}</span>`:'';
 const steps=p.openTasks?`<span>${p.openTasks} open step${p.openTasks===1?'':'s'}</span>`:'';
 const marks=p.sessions.map(sessionMarkHTML).join('');
 return `<div class="session-item project-item ${boardView==='projects/'+p.id?'cur':''}" data-item="${esc(p.id)}">
  <a class="row" href="${viewHref('projects/'+p.id)}" data-project="${esc(p.id)}"><span class="body"><span class="title">${esc(p.name)}</span>
   <span class="meta">${esc(p.next||p.summary||(p.status==='waiting'&&p.waitingFor?'Waiting for '+p.waitingFor:'No next step yet'))}</span>
   <span class="session-status">${marks?`<span class="project-marks">${marks}</span>`:''}${[due,steps].filter(Boolean).join('<span aria-hidden="true">·</span>')}</span></span></a>
  <button class="session-more icon" data-project-more="${esc(p.id)}" aria-label="Options for ${esc(p.name)}">${IC.more}</button></div>`;
}
function projectListHTML(){
 const groups=[['active','Active'],['waiting','Waiting'],['done','Done']].map(([k,label])=>[k,label,boardSnap.projects.filter(p=>p.status===k)]);
 const due=boardDueCount();
 const body=groups.map(([k,label,rows])=>!rows.length?'':k==='done'
  ?`<details class="session-group project-group settings-details"><summary><h2>${label} <span>${rows.length}</span></h2></summary>${rows.map(projectRowHTML).join('')}</details>`
  :`<section class="session-group project-group"><h2>${label} <span>${rows.length}</span></h2>${rows.map(projectRowHTML).join('')}</section>`).join('');
 return keptAsideHTML(boardSnap.keptAside)+`<div class="session-home-head"><h2>Projects</h2><span class="project-head-actions"><a class="chip ${due?'due':''}" href="${viewHref(dueListView())}" data-view-link>${dueListView()==='tasks'?'Reminders':'Scheduled'}${due?' · '+due+' due':''}</a><button class="chip" id="pj-track">Track a project</button></span></div>
  ${boardSnap.projects.length?body:`<p class="sheet-help project-empty">No tracked projects yet. Track one here, or from a conversation's options, when there is work you want to keep a card for. Agents can keep a card current with <code>pocket-board</code>.</p>`}`;
}
function scheduledHTML(){
 const rows=boardSnap.scheduled;
 return `<div class="session-home-head"><h2>Scheduled</h2><a class="chip" href="${viewHref('projects')}" data-view-link>All projects</a></div>
  <p class="sheet-help">Every open reminder across your projects, due first. Only reminders Pocket Code itself keeps appear here${boardSnap.push?.enabled?'; each is sent to your devices once when it comes due':''}${boardSnap.email?', by email':''}${boardSnap.hook?', and to this server\'s reminder hook':''}.</p>
  ${rows.length?rows.map(r=>`<div class="session-item reminder-item ${r.due?'due':''}" data-item="${esc(r.id)}">
   <a class="row" href="${viewHref('projects/'+r.project)}" data-project="${esc(r.project)}"><span class="body"><span class="title">${esc(r.label)}</span><span class="meta">${esc(r.projectName)}${r.taskText&&r.taskText!==r.label?' · '+esc(r.taskText):''}</span>
    <span class="session-status">${r.due?'<span class="due-label">Due</span>':''}<span>${esc(fmtDue(r.dueAt))}</span></span></span></a>
   <button class="session-more icon" data-reminder-more="${esc(r.project)}/${esc(r.id)}" aria-label="Options for reminder ${esc(r.label)}">${IC.more}</button></div>`).join('')
  :'<p class="sheet-help project-empty">No open reminders. Set one from a project card with Remind me.</p>'}`;
}
function projectCardHTML(p){
 const done=p.status==='done',tasksDone=p.tasks.filter(t=>t.done).length;
 const field=(label,text,empty)=>`<section class="project-field"><h2>${label}</h2>${text?`<p>${esc(text)}</p>`:`<p class="project-empty">${empty}</p>`}</section>`;
 return `<article class="project-card">
  <div class="project-head"><span class="project-status status-${p.status}">${statusWord[p.status]}</span><span class="project-meta">Updated ${esc(fmtStamp(p.updated))} · Verified ${esc(fmtStamp(p.verified))}${p.enrollment==='suggested'?' · Suggested by an agent':''}</span></div>
  ${field('Where we left off',p.summary,'No summary yet.')}
  ${field('Next',p.next,'No next step recorded.')}
  ${p.waitingFor||p.status==='waiting'?field('Waiting for',p.waitingFor,'Nothing recorded.'):''}
  ${p.directory||p.link?`<section class="project-field project-links">${p.directory?`<span class="ledger"><span class="name">Directory</span><span class="det">${esc(projShort(p.directory))}</span></span>`:''}${p.link?`<a class="ledger" href="${esc(p.link)}" target="_blank" rel="noopener noreferrer"><span class="name">Link</span><span class="det">${esc(p.link.replace(/^https?:\/\//,''))}</span></a>`:''}</section>`:''}
  ${projectModeHTML(p,field)}
  <section class="project-tasks"><h2>Steps <span>${p.tasks.length?`${tasksDone} of ${p.tasks.length} done`:''}</span></h2>
   ${p.tasks.length?`<ul class="task-list">${p.tasks.map(t=>{const rem=p.reminders.find(r=>r.task===t.id);return `<li class="task-row ${t.done?'completed':''}"><label class="task-label"><input type="checkbox" data-task="${esc(t.id)}" ${t.done?'checked':''} ${done?'disabled':''}><span>${esc(t.text)}${t.check?`<small class="task-pass">Passes when: ${esc(t.check)}</small>`:''}</span></label>${rem?`<small class="task-meta ${rem.due?'due-label':''}">${rem.due?'Due':'Reminder'} ${esc(fmtDue(rem.dueAt))}</small>`:''}${done?'':`<button class="icon task-more" data-task-more="${esc(t.id)}" aria-label="Options for step ${esc(t.text)}">${IC.more}</button>`}</li>`;}).join('')}</ul>`:''}
   ${done?'':`<form class="task-add" data-task-add><input name="text" maxlength="300" required placeholder="Add a remaining step" aria-label="New step" autocomplete="off"><button class="chip" type="submit">Add</button></form>`}</section>
  ${p.reminders.length?`<section class="project-reminders"><h2>Reminders</h2>${p.reminders.map(r=>`<div class="reminder ${r.due?'due':''}" data-reminder="${esc(r.id)}"><p class="reminder-title">${esc(r.label)}</p><p class="${r.due?'due-label':'project-meta'}">${r.due?'Due · ':''}${esc(fmtDue(r.dueAt))}${r.task?' · on a step':''}</p><div class="reminder-actions"><button class="chip" data-remind-later="${esc(r.id)}">Remind later</button><button class="chip" data-dismiss="${esc(r.id)}">Dismiss</button>${r.due&&p.status==='waiting'?'<button class="chip set" data-resume>Resume project</button>':''}</div></div>`).join('')}</section>`:''}
  <section class="project-sessions"><h2>Conversations <span>${p.sessions.length||''}</span></h2>
   ${p.sessions.length?p.sessions.map(id=>`<div class="session-item linked-session" data-item="${esc(id)}"><a class="row" href="#/chat/${esc(id)}"><span class="body"><span class="title">${sessionMarkHTML(id)}${esc(sessionName(id))}</span><span class="meta">${id.startsWith('cx:')?'Codex':'Claude'}${typeof tabState==='function'&&tabState(id)?' · '+esc(tabState(id).label):''}</span></span></a><button class="session-more icon" data-session-more="${esc(id)}" aria-label="Options for ${esc(sessionName(id))}">${IC.more}</button></div>`).join('')
   :'<p class="project-empty">No conversations linked. From a conversation\'s toolbar or options, choose Add project.</p>'}</section>
  ${typeof projectDocumentsHTML==='function'?projectDocumentsHTML(p.id):''}
  <section class="project-notes"><form class="task-add" data-note-add><input name="text" maxlength="600" required placeholder="Add a note" aria-label="New note" autocomplete="off"><button class="chip" type="submit">Note</button></form></section>
  <details class="settings-details project-history"><summary>History<span class="summary-meta">${p.history?p.history.length:p.historyCount??''}</span></summary><ul>${historyRowsHTML(historyOf(p))}</ul></details>
  <div class="project-actions">${done?'<button class="chip set" data-resume>Resume project</button>':`<button class="chip set" data-start>Start conversation</button><button class="chip" data-edit>Edit</button><button class="chip" data-remind>Remind me</button><button class="chip" data-finish>Finish project</button>`}</div>
 </article>`;
}
/* 1.106: Conductor mode. A switch on the card: while on, a conversation started in, handed off within or linked to the project runs the newest top model as
   the lead. The board snapshot's `conductor` names the lead per agent (null where this server offers none), so with neither
   the switch says why it cannot turn on. Done when and Works in show when set, or as "Not set." while the mode is on.
   1.106.1: Assistant mode never runs Conductor mode (the server ignores it there), so the switch and Works in are not shown;
   Done when and a step's check stay, because they help any project. */
const conductorLeads=()=>boardSnap?.conductor||{claude:null,codex:null};
const conductorOffered=()=>{const c=conductorLeads();return Boolean(c.claude||c.codex);};
const CONDUCTOR_LINE='Conversations in this project start with the top model as lead. It plans, hands the work to cheaper models and checks the results.';
/* 1.107: what Conductor mode is and when to use it, beside every control that chooses it. An info button: mouse hover or
   keyboard focus shows the text as a tooltip (tips.js, data-tip); a tap or click opens the same text in place, so it works
   on a phone. The button and its text share a [data-conductor-host] wrapper. */
const CONDUCTOR_ABOUT=[['',"The top model (Fable or GPT Astra) leads. It plans the work, hands each piece to cheaper models and checks the results against the project's Done when and step checks. It stops only for a decision from you."],
 ['Use it for','big, multi-step work you want carried a long way on its own: a feature, a migration, a release.'],
 ['Skip it for','a quick fix or a question. A lead costs more on small work, because it re-reads everything it checks.']];
const conductorInfoHTML=()=>`<button type="button" class="icon info-tip" data-conductor-info aria-label="About Conductor mode" aria-expanded="false" data-tip="${esc(CONDUCTOR_ABOUT.map(([b,x])=>(b?b+' ':'')+x).join('\n\n'))}">${IC.info}</button>`;
const conductorAboutHTML=()=>`<div class="conductor-about" hidden>${CONDUCTOR_ABOUT.map(([b,x])=>`<p>${b?`<strong>${b}</strong> `:''}${esc(x)}</p>`).join('')}</div>`;
document.addEventListener('click',e=>{
 const b=e.target.closest?.('[data-conductor-info]');if(!b)return;
 e.preventDefault();const about=b.closest('[data-conductor-host]')?.querySelector('.conductor-about');if(!about)return;
 about.hidden=!about.hidden;b.setAttribute('aria-expanded',String(!about.hidden));
});
// What a start from a Conductor project carries to New: the mode, each agent's lead, Solo's model and the effort.
const conductorStartFields=p=>p.mode==='conductor'&&!assistantMode()?{mode:'conductor',conductor:{...conductorLeads()},solo:{...(boardSnap?.conductorStart?.solo||{})},effort:{...(boardSnap?.conductorStart?.effort||{})}}:{};
// The lead a start from this card gets on the agent New will pick (the last conversation's, else the one last used); null where none.
function startLeadFor(p){const last=p.sessions[p.sessions.length-1];let eng='claude';try{eng=last?window.PocketEngines.providerOf(last):localStorage.getItem('pc-provider')||'claude';}catch{}return conductorLeads()[eng]||null;}
const CONDUCTOR_NONE='Needs a top model (Fable or GPT Astra) offered on this server.';
function projectModeHTML(p,field){
 const on=p.mode==='conductor',works=Array.isArray(p.worksIn)?p.worksIn:[];
 if(assistantMode())return p.doneWhen?field('Done when',p.doneWhen,'Not set.'):'';
 const locked=p.status==='done'||(!on&&!conductorOffered());
 const place=x=>/^https?:\/\//i.test(x)?`<a class="ledger" href="${esc(x)}" target="_blank" rel="noopener noreferrer"><span class="det">${esc(x.replace(/^https?:\/\//i,''))}</span></a>`:`<span class="ledger"><span class="det">${esc(projShort(x))}</span></span>`;
 return `<section class="project-field project-mode" data-conductor-host><div class="mode-row"><button type="button" class="opt" data-mode aria-pressed="${on}"${locked?' aria-disabled="true"':''}><span class="dot${on?' on':''}"></span><span>Conductor mode<span class="sub">${conductorOffered()?CONDUCTOR_LINE:CONDUCTOR_NONE}</span></span></button>${conductorInfoHTML()}</div>${conductorAboutHTML()}</section>
  ${p.doneWhen||on?field('Done when',p.doneWhen,'Not set.'):''}
  ${works.length||on?`<section class="project-field project-works"><h2>Works in</h2>${works.length?`<div class="project-links">${works.map(place).join('')}</div>`:'<p class="project-empty">Not set.</p>'}</section>`:''}`;
}
const historyRowsHTML=rows=>(rows||[]).slice().reverse().map(h=>`<li><span class="ledger"><span class="name">${esc(fmtDue(h.at))}</span><span class="det">${esc(historyLine(h))}</span></span></li>`).join('');
// The open card's history, read once the card is painted. Only the rows are replaced when it lands: the card is not
// repainted, so a box being typed in and an open History stay as they are. Opening History while the read has failed
// tries again and says so if it fails again.
function showProjectHistory(p,main,say){
 if(historyCurrent(p))return;
 loadHistory(p).then(()=>{
  const box=main.isConnected&&boardView==='projects/'+p.id?main.querySelector('.project-history ul'):null;
  if(box)box.innerHTML=historyRowsHTML(historyOf(projectById(p.id)||p));
 },e=>{if(say&&e.message!=='login'&&main.isConnected&&boardView==='projects/'+p.id)toast('The history could not load. '+(e.message||''));});
}
function historyLine(h){
 const who=h.actor==='cli'?'agent':h.actor==='import'?'import':'you';
 let d=h.detail;try{const o=JSON.parse(d);if(o&&typeof o==='object')d=Object.entries(o).map(([k,v])=>`${k}: ${typeof v==='string'?v:JSON.stringify(v)}`).join('; ');}catch{}
 return `${h.action.replace(/-/g,' ')} (${who})${d?' · '+d:''}`;
}
function bindProjectsView(main){
 main.querySelector('#pj-track')?.addEventListener('click',()=>projectEditor(null));
 main.querySelectorAll('[data-project-more]').forEach(b=>b.onclick=()=>projectOptions(b.dataset.projectMore));
 main.querySelectorAll('[data-reminder-more]').forEach(b=>b.onclick=()=>{const [project,id]=b.dataset.reminderMore.split('/');reminderOptions(project,id);});
 main.querySelectorAll('a[data-project]').forEach(a=>a.onclick=e=>{const id='projects/'+a.dataset.project;openViewPreferred(id,'pc-projects-open',e,isWide()&&boardView!==id);});
 const id=boardView?.startsWith('projects/')&&boardView!=='projects/scheduled'?boardView.slice(9):null;if(!id)return;
 const p=projectById(id);if(!p)return;
 const act=(body,msg)=>boardAct({...body,project:id,expected_revision:p.revision},msg);
 showProjectHistory(p,main);
 main.querySelector('.project-history')?.addEventListener('toggle',e=>{if(e.currentTarget.open)showProjectHistory(p,main,true);});
 main.querySelectorAll('[data-task]').forEach(cb=>cb.onchange=async()=>{cb.disabled=true;if(!await act({action:'task-update',task:cb.dataset.task,done:cb.checked},cb.checked?'Step done':'Step reopened'))cb.checked=!cb.checked;cb.disabled=false;});
 main.querySelectorAll('[data-task-more]').forEach(b=>b.onclick=()=>taskOptions(id,b.dataset.taskMore));
 // 1.124.2: a step or a note only adds to the card, so it goes with the current revision (the card is not repainted while
 // its box has text, so p can be older). A refusal repaints the card first: the text goes back into the new box, not the old one.
 const add=(sel,action,msg)=>main.querySelector(sel)?.addEventListener('submit',e=>{e.preventDefault();const input=e.target.elements.text;const text=input.value.trim();if(!text)return;input.value='';
  // 1.124.5: a second step entered before the first one's answer went with the revision the first was about to change,
  // and was refused as "changed since you loaded it" (the owner's own step). It now waits for the one before it.
  const run=(boardAddQueue.get(id)||Promise.resolve()).then(()=>boardAct({action,text,project:id,expected_revision:(projectById(id)||p).revision},msg));
  const tail=run.catch(()=>null);boardAddQueue.set(id,tail);tail.then(()=>{if(boardAddQueue.get(id)===tail)boardAddQueue.delete(id);});
  tail.then(ok=>{const box=main.querySelector(sel+' input')||input;if(!ok&&!box.value)box.value=text;});});
 add('[data-task-add]','task-add','Step added');
 add('[data-note-add]','note','Note added');
 main.querySelectorAll('[data-remind-later]').forEach(b=>b.onclick=()=>reminderSheet(id,p.reminders.find(r=>r.id===b.dataset.remindLater)?.task||null));
 main.querySelectorAll('[data-dismiss]').forEach(b=>b.onclick=()=>confirmSheet('Dismiss this reminder?','Dismissing stops it. The project and its steps stay as they are.','Dismiss reminder',()=>act({action:'reminder-dismiss',reminder:b.dataset.dismiss},'Reminder dismissed')));
 main.querySelectorAll('[data-resume]').forEach(b=>b.onclick=()=>act({action:'update',status:'active'},'Project resumed'));
 main.querySelector('[data-mode]')?.addEventListener('click',async e=>{
  const b=e.currentTarget;if(b.disabled)return;
  if(b.getAttribute('aria-disabled')==='true')return toast(p.status==='done'?'This project is finished. Resume it first.':'Conductor mode '+CONDUCTOR_NONE.replace(/^N/,'n'));
  const on=p.mode!=='conductor';b.disabled=true;
  await act({action:'update',mode:on?'conductor':'off'},on?'Conductor mode on':'Conductor mode off');b.disabled=false;
 });
 main.querySelector('[data-start]')?.addEventListener('click',()=>startProject(p));
 main.querySelector('[data-edit]')?.addEventListener('click',()=>projectEditor(p));
 main.querySelector('[data-remind]')?.addEventListener('click',()=>reminderSheet(id,null));
 main.querySelector('[data-finish]')?.addEventListener('click',()=>confirmSheet('Finish this project?','It moves to Done and its reminders stop. Unchecked steps stay in its history; Resume brings it back without them.','Finish project',()=>act({action:'update',status:'done'},'Project finished')));
 main.querySelectorAll('[data-session-more]').forEach(b=>b.onclick=()=>linkedSessionOptions(id,b.dataset.sessionMore));
 if(typeof bindProjectDocuments==='function')bindProjectDocuments(main,id);
}
/* ---------- sheets ---------- */
function confirmSheet(title,help,yes,onYes){
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 sh.innerHTML=`<h2>${esc(title)}</h2><p class="sheet-help">${esc(help)}</p><button class="opt" data-yes>${IC.tick}<span>${esc(yes)}</span></button><button class="opt" data-no>${IC.x}<span>Keep it as it is</span></button>`;
 sh.querySelector('[data-yes]').onclick=()=>{closeCurrentSheet?.();onYes();};sh.querySelector('[data-no]').onclick=()=>closeCurrentSheet?.();
 mountSheet(scrim,sh);
}
function projectOptions(id){
 const p=projectById(id);if(!p)return;
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 const here=boardView==='projects/'+id;
 // 1.106.1: Conductor mode from here too (Developer mode), and Start says how it will start
 const conducting=p.mode==='conductor'&&!assistantMode(),modeOpt=!assistantMode()&&p.status!=='done'&&(conducting||conductorOffered()),lead=conducting?startLeadFor(p):null;
 sh.innerHTML=`<h2>Project options</h2><p class="sheet-name">${esc(p.name)}</p>
  ${optGroup('Open',[
   here?'':`<button class="opt" data-open>${IC.folder}<span>Open<span class="sub">${PANE?'In this pane':SOLO?'In this window':'As a tab, like a conversation'}</span></span></button>`,
   !here&&(PANE?typeof paneSay==='function':!SOLO&&isWide()&&typeof openBeside==='function')?`<button class="opt" data-beside>${IC.columns}<span>Open beside<span class="sub">${PANE?'In a new pane to the left of this one':'In a pane next to the current view'}</span></span></button>`:'',
   `<button class="opt" data-window>${IC.external}<span>Open in a new window<span class="sub">A browser tab or app window of its own</span></span></button>`])}
  ${p.status==='done'?'':optGroup('Work on it',[`<button class="opt" data-start>${IC.plus}<span>Start a conversation<span class="sub">${lead?esc('Conductor: '+lead+' leads. Briefed on where the project stands, linked to it'):'A new conversation briefed on where the project stands, linked to it'}</span></span></button>`,
   modeOpt?`<div data-conductor-host><div class="mode-row"><button class="opt" data-mode>${IC.model}<span>${conducting?'Turn off Conductor mode':'Turn on Conductor mode'}<span class="sub">${conducting?'Conversations here go back to your usual model at their next reply':esc('New conversations here start with '+(startLeadFor(p)||'the top model')+' as lead, handing the work to cheaper models')}</span></span></button>${conductorInfoHTML()}</div>${conductorAboutHTML()}</div>`:''])}
  ${optGroup('Project',[p.status==='done'?`<button class="opt" data-resume>${IC.up}<span>Resume project<span class="sub">Back to Active, without its old reminders</span></span></button>`:`<button class="opt" data-edit>${IC.pen}<span>Edit<span class="sub">Name, summary, next step, waiting for, done when, ${assistantMode()?'':'works in, '}directory, link</span></span></button>
  <button class="opt" data-remind>${IC.hourglass}<span>Remind me<span class="sub">A reminder for the project, sent once when due</span></span></button>
  ${p.status==='waiting'?`<button class="opt" data-active>${IC.tick}<span>Mark active<span class="sub">No longer waiting on anyone</span></span></button>`:`<button class="opt" data-waiting>${IC.hourglass}<span>Mark waiting<span class="sub">Waiting on someone or something; say who in Edit</span></span></button>`}
  <button class="opt" data-finish>${IC.tick}<span>Finish project<span class="sub">Moves it to Done and stops its reminders</span></span></button>`])}`;
 const close=()=>closeCurrentSheet?.();
 const act=(body,msg)=>boardAct({...body,project:id,expected_revision:p.revision},msg);
 sh.querySelector('[data-open]')?.addEventListener('click',()=>{close();location.hash=viewHref('projects/'+id);});
 sh.querySelector('[data-beside]')?.addEventListener('click',()=>{close();if(PANE)paneSay('beside',{id:'projects/'+id});else openBeside('projects/'+id);});
 sh.querySelector('[data-window]')?.addEventListener('click',()=>{close();openInWindow('projects/'+id);});
 sh.querySelector('[data-start]')?.addEventListener('click',()=>{close();startProject(p);});
 sh.querySelector('[data-mode]')?.addEventListener('click',()=>{close();act({action:'update',mode:conducting?'off':'conductor'},conducting?'Conductor mode off':'Conductor mode on');});
 sh.querySelector('[data-edit]')?.addEventListener('click',()=>{close();projectEditor(p);});
 sh.querySelector('[data-remind]')?.addEventListener('click',()=>{close();reminderSheet(id,null);});
 sh.querySelector('[data-active]')?.addEventListener('click',()=>{close();act({action:'update',status:'active'},'Project active');});
 sh.querySelector('[data-waiting]')?.addEventListener('click',()=>{close();act({action:'update',status:'waiting'},'Project waiting');});
 sh.querySelector('[data-resume]')?.addEventListener('click',()=>{close();act({action:'update',status:'active'},'Project resumed');});
 sh.querySelector('[data-finish]')?.addEventListener('click',()=>{close();confirmSheet('Finish this project?','It moves to Done and its reminders stop. Unchecked steps stay in its history.','Finish project',()=>act({action:'update',status:'done'},'Project finished'));});
 mountSheet(scrim,sh);
}
// Start session (1.49): a New session in the project's directory whose first message briefs the agent on the card (where
// it left off, the next step, open steps, recent notes, reminders, earlier sessions), ready to send. The new session is
// linked to the project when it starts (pc-new-start carries the id to /api/new), so the card lists it.
// The line that tells the agent which card the conversation is linked to and how to keep it current. It closes a card's
// briefing, and New adds it to the first message of a project made with Start a project (1.107).
const projectNote=id=>`(Pocket project ${id}; this conversation is linked to it. When the work reaches a stopping point, keep the card current: pocket-board update -p ${id} --summary "…" --next "…", pocket-board task done <step> -p ${id}, pocket-board note "…" -p ${id}. Record what finished means with pocket-board update -p ${id} --done-when "…", and a step with its check with pocket-board task add "…" --check "…" -p ${id}.)`;
function projectBriefing(p){
 const open=p.tasks.filter(t=>!t.done),shown=open.slice(0,20),notes=(historyOf(p)||[]).filter(h=>h.action==='note').slice(-3),sessions=p.sessions.slice(-3);
 const lines=[`Pick up the project "${p.name}" where it left off.`,''];
 if(p.summary)lines.push('Where we left off: '+p.summary);
 if(p.next)lines.push('Next step: '+p.next);
 if(p.waitingFor)lines.push('Waiting for: '+p.waitingFor);
 if(p.doneWhen)lines.push('Done when: '+p.doneWhen); // 1.106
 if(p.worksIn?.length&&!assistantMode())lines.push('Works in: '+p.worksIn.join(', '));
 if(open.length)lines.push('',`Remaining steps (${p.tasks.length-open.length} of ${p.tasks.length} done):`,...shown.map(t=>`- ${t.text} (step ${t.id}${t.check?'; passes when: '+t.check:''})`),...(open.length>shown.length?[`- and ${open.length-shown.length} more on the card`]:[]));
 if(notes.length)lines.push('','Recent notes:',...notes.map(h=>`- ${fmtDue(h.at)}: ${h.detail}`));
 if(p.reminders.length)lines.push('','Reminders:',...p.reminders.map(r=>`- ${r.label} (${r.due?'due ':''}${fmtDue(r.dueAt)})`));
 if(p.link)lines.push('','Link: '+p.link);
 if(sessions.length)lines.push('','Earlier conversations on this project, newest last:',...sessions.map(id=>`- ${sessionName(id)} (${window.PocketEngines.label(window.PocketEngines.providerOf(id))} conversation ${id})`));
 lines.push('',projectNote(p.id));
 return lines.join('\n');
}
// The briefing quotes the card's recent notes, so a card whose history is not here yet (started from the list) waits for it;
// a failed read starts the conversation without the notes rather than not at all. Nothing starts if the user went
// somewhere else, or was signed out, while it waited.
function startProject(p){
 if(historyCurrent(p))return startProjectNow(p);
 const from=location.hash;
 return loadHistory(p).then(()=>true,e=>e.message!=='login').then(go=>{if(go&&location.hash===from)startProjectNow(p);});
}
function startProjectNow(p){
 saveBriefing(projectBriefing(p));
 // 1.106: a Conductor project's start carries the mode and the lead per agent, so New offers Conductor or Solo without a fetch.
 writeLocal(newStartKeyOf(NEW_BASE),{project:p.id,projectName:p.name,cwd:p.directory||'',...(p.mode==='conductor'?conductorStartFields({mode:'conductor'}):{})});
 const last=p.sessions[p.sessions.length-1];
 try{if(p.directory)localStorage.setItem('pc-lastproj',p.directory);if(last)localStorage.setItem('pc-provider',window.PocketEngines.providerOf(last));}catch{}
 showNew();
}
function reminderOptions(project,id){
 const p=projectById(project),r=p?.reminders.find(x=>x.id===id);if(!r)return;
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 sh.innerHTML=`<h2>Reminder</h2><p class="sheet-name">${esc(r.label)}</p><p class="sheet-help">${esc(p.name)} · ${esc(fmtDue(r.dueAt))}</p>
  <button class="opt" data-open>${IC.folder}<span>Open project</span></button>
  <button class="opt" data-later>${IC.hourglass}<span>Remind later<span class="sub">Pick a new time; this reminder is replaced</span></span></button>
  <button class="opt" data-dismiss>${IC.x}<span>Dismiss<span class="sub">Stops this reminder. The project stays open</span></span></button>`;
 const close=()=>closeCurrentSheet?.();
 sh.querySelector('[data-open]').onclick=()=>{close();location.hash=viewHref('projects/'+project);};
 sh.querySelector('[data-later]').onclick=()=>{close();reminderSheet(project,r.task||null);};
 sh.querySelector('[data-dismiss]').onclick=()=>{close();boardAct({action:'reminder-dismiss',project,expected_revision:p.revision,reminder:id},'Reminder dismissed');};
 mountSheet(scrim,sh);
}
function taskOptions(project,taskId){
 const p=projectById(project),t=p?.tasks.find(x=>x.id===taskId);if(!t)return;
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 sh.innerHTML=`<h2>Step</h2><p class="sheet-name">${esc(t.text)}</p>
  <button class="opt" data-remind>${IC.hourglass}<span>Remind me about this step</span></button>
  <button class="opt" data-edit>${IC.pen}<span>Edit the text<span class="sub">The step and what it passes when</span></span></button>`;
 const close=()=>closeCurrentSheet?.();
 sh.querySelector('[data-remind]').onclick=()=>{close();reminderSheet(project,taskId);};
 // 1.124.3: after a refused Save, the current revision, so the next Save is the owner's overwrite (as Edit project, 1.124.2)
 sh.querySelector('[data-edit]').onclick=()=>{close();let revision=p.revision;stepSheet(t,({text,check})=>boardAct({action:'task-update',project,expected_revision:revision,task:taskId,text,...(check!==(t.check||'')?{check}:{})},'Step updated',cur=>{revision=cur.revision;}));};
 mountSheet(scrim,sh);
}
function linkedSessionOptions(project,sessionId){
 const p=projectById(project);if(!p)return;
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 sh.innerHTML=`<h2>Linked conversation</h2><p class="sheet-name">${esc(sessionName(sessionId))}</p>
  <button class="opt" data-open>${IC.folder}<span>Open conversation</span></button>
  ${(PANE?typeof paneSay==='function':!SOLO&&isWide()&&typeof openBeside==='function')?`<button class="opt" data-beside>${IC.columns}<span>Open beside<span class="sub">${PANE?'In a new pane to the left of this card':'Show it next to this card'}</span></span></button>`:''}
  <button class="opt" data-unlink>${IC.x}<span>Unlink from this project<span class="sub">The conversation and its history are untouched</span></span></button>`;
 const close=()=>closeCurrentSheet?.();
 sh.querySelector('[data-open]').onclick=()=>{close();location.hash='#/chat/'+sessionId;};
 sh.querySelector('[data-beside]')?.addEventListener('click',()=>{close();if(PANE)paneSay('beside',{id:sessionId});else openBeside(sessionId);});
 sh.querySelector('[data-unlink]').onclick=()=>{close();boardAct({action:'unlink-session',project,expected_revision:p.revision,session:sessionId},'Conversation unlinked');};
 mountSheet(scrim,sh);
}
function textSheet(title,value,max,onSave){
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 sh.innerHTML=`<h2>${esc(title)}</h2><form class="project-form"><label class="voice-field">Text<input name="text" maxlength="${max}" required value="${esc(value)}"></label><button class="primary" type="submit">Save</button></form>`;
 sh.querySelector('form').onsubmit=e=>{e.preventDefault();const text=e.target.elements.text.value.trim();if(!text)return;closeCurrentSheet?.();onSave(text);};
 mountSheet(scrim,sh);
}
// 1.106: a step's text and its pass/fail check ("Passes when"), which may be left empty.
function stepSheet(t,onSave){
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 sh.innerHTML=`<h2>Edit step</h2><form class="project-form"><label class="voice-field">Text<input name="text" maxlength="300" required value="${esc(t.text)}" autocomplete="off"></label>
  <div class="voice-field"><label for="step-check">Passes when</label><input id="step-check" name="check" maxlength="300" value="${esc(t.check||'')}" autocomplete="off" aria-describedby="step-check-help"><p class="title-note" id="step-check-help">A check that shows this step is done. Optional.</p></div>
  <button class="primary" type="submit">Save</button></form>`;
 // 1.124.3: the sheet closes once the step is saved; a refusal leaves it open with what was typed.
 sh.querySelector('form').onsubmit=async e=>{e.preventDefault();const text=e.target.elements.text.value.trim();if(!text)return;if(await onSave({text,check:e.target.elements.check.value.trim()})&&sh.isConnected)closeCurrentSheet?.();};
 mountSheet(scrim,sh);
}
// Track (p = null) or edit a project. The directory defaults to the session's workspace when tracking from a session.
function projectEditor(p,{directory='',session=null,onDone}={}){
 let revision=p?.revision; // 1.124.2: after a refused Save, the current revision, so the next Save is the owner's overwrite and not the same refusal
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet project-editor';
 const v=k=>esc(p?.[k]??'');
 sh.innerHTML=`<h2>${p?'Edit project':'Track a project'}</h2>
  ${p?'':'<p class="sheet-help">A card for work you want to keep track of: where you left off, the next step, remaining steps and reminders. Conversations can be linked to it.</p>'}
  <form class="project-form">
   <p class="project-stale" data-stale role="status" hidden></p>
   <label class="voice-field">Name<input name="name" maxlength="120" required value="${v('name')}" autocomplete="off"></label>
   <label class="voice-field">Where we left off<textarea name="summary" maxlength="600" rows="3">${v('summary')}</textarea></label>
   <label class="voice-field">Next step<textarea name="next" maxlength="600" rows="2">${v('next')}</textarea></label>
   ${p?`<label class="voice-field">Waiting for<input name="waitingFor" maxlength="600" value="${v('waitingFor')}" placeholder="Who or what, if the project is waiting"></label>
   <div class="voice-field"><label for="pe-done">Done when</label><textarea id="pe-done" name="doneWhen" maxlength="600" rows="3" aria-describedby="pe-done-help">${v('doneWhen')}</textarea><p class="title-note" id="pe-done-help">What finished looks like, as something that can be checked.</p></div>
   ${assistantMode()?'':`<div class="voice-field"><label for="pe-works">Works in</label><textarea id="pe-works" name="worksIn" maxlength="4000" rows="3" spellcheck="false" autocapitalize="off" placeholder="One per line" aria-describedby="pe-works-help">${esc((p.worksIn||[]).join('\n'))}</textarea><p class="title-note" id="pe-works-help">Folders and web addresses the lead may change without asking. The project's directory is always included.</p></div>`}`:''}
   <label class="voice-field">Directory<input name="directory" maxlength="1024" value="${p?v('directory'):esc(directory)}" placeholder="/full/path, so agents working there find this card"></label>
   <label class="voice-field">Link<input name="link" maxlength="1024" type="url" value="${v('link')}" placeholder="https://"></label>
   <p class="vault-form-error" data-error role="alert"></p>
   <button class="primary" type="submit">${p?'Save changes':'Track project'}</button>
  </form>`;
 // 1.124.5: a card that changed elsewhere while this sheet was open. The refused Save used to leave every field as it
 // was, so the second Save wrote the old values back over the other change. Now each field the other side changed and
 // the owner had not touched takes the new value; a field both changed keeps the owner's words, and the sheet says which.
 const FIELDS=[['name','Name'],['summary','Where we left off'],['next','Next step'],['waitingFor','Waiting for'],['doneWhen','Done when'],['worksIn','Works in'],['directory','Directory'],['link','Link']];
 const shown=(card,k)=>k==='worksIn'?(card?.worksIn||[]).join('\n'):String(card?.[k]??'');
 let base=p;
 const takeCurrent=cur=>{
  const form=sh.querySelector('form'),took=[],kept=[];
  for(const [k,label] of FIELDS){const el=form.elements[k];if(!el||shown(cur,k)===shown(base,k))continue;
   if(el.value.trim()===shown(base,k).trim()){el.value=shown(cur,k);took.push(label);}else if(el.value.trim()!==shown(cur,k).trim())kept.push(label);}
  base=cur;revision=cur.revision;
  const note=form.querySelector('[data-stale]');
  note.textContent=`This project changed while you were editing.${took.length?` Now showing the new ${took.join(', ')}.`:''}${kept.length?` Your ${kept.join(', ')} ${kept.length>1?'are':'is'} kept; saving replaces the other change there.`:''} Check the form, then save again.`;
  note.hidden=false;note.scrollIntoView({block:'nearest'});return true; // the sheet says it, so no toast repeats it (as Edit task)
 };
 const refusal=e=>{
  const form=sh.querySelector('form'),line=form.querySelector('[data-error]'),msg=e.message||'Could not save the project';
  const field=/director/i.test(msg)?'directory':/place|works in/i.test(msg)?'worksIn':/link|address/i.test(msg)?'link':/name/i.test(msg)?'name':'';
  line.textContent=msg;const el=field&&form.elements[field];
  if(el){el.setAttribute('aria-invalid','true');el.focus();el.addEventListener('input',()=>{el.removeAttribute('aria-invalid');line.textContent='';},{once:true});}
  return true;
 };
 sh.querySelector('form').onsubmit=async e=>{
  e.preventDefault();const f=Object.fromEntries(new FormData(e.target));const btn=e.target.querySelector('button');btn.disabled=true;
  e.target.querySelector('[data-error]').textContent='';e.target.querySelectorAll('[aria-invalid]').forEach(el=>el.removeAttribute('aria-invalid'));
  if(p&&'worksIn' in f)f.worksIn=String(f.worksIn||'').split('\n').map(x=>x.trim()).filter(Boolean); // 1.106: one place per line
  const body=p?{action:'update',project:p.id,expected_revision:revision,...f}:{action:'track',...f,requested:true,...(session?{session}:{})};
  const out=await boardAct(body,p?'Project updated':'Project tracked',takeCurrent,refusal);
  btn.disabled=false;if(!out)return;closeCurrentSheet?.();
  if(onDone)onDone(out);else if(!p)location.hash=viewHref('projects/'+out.id);
 };
 mountSheet(scrim,sh);
}
// 1.107: Start a project, from New conversation. A name (New offers the message's first line), Conductor mode (Developer
// mode only, off unless switched on) and, if wanted, Done when. The card is made at once with the workspace as its
// directory; New then links the conversation it starts to it.
function startProjectSheet({name='',directory='',onDone}={}){
 if(!boardSnap)return loadBoard(true).then(()=>startProjectSheet({name,directory,onDone})).catch(e=>toast(e.status===404?'Projects is off. '+turnOnHint():e.message));
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet project-editor';
 const offered=conductorOffered();
 sh.innerHTML=`<h2>Start a project</h2>
  <p class="sheet-help sheet-note">A card that keeps where this work stands: the next step, remaining steps and reminders. The conversation you start here is linked to it, and its first message tells the agent so.</p>
  <form class="project-form">
   <label class="voice-field">Name<input name="name" maxlength="120" required value="${esc(name)}" autocomplete="off"></label>
   ${assistantMode()?'':`<div class="project-mode" data-conductor-host><div class="mode-row"><button type="button" class="opt" data-mode aria-pressed="false"${offered?'':' aria-disabled="true"'}><span class="dot"></span><span>Conductor mode<span class="sub">${offered?CONDUCTOR_LINE:CONDUCTOR_NONE}</span></span></button>${conductorInfoHTML()}</div>${conductorAboutHTML()}</div>`}
   <div class="voice-field"><label for="sp-done">Done when</label><textarea id="sp-done" name="doneWhen" maxlength="600" rows="2" aria-describedby="sp-done-help"></textarea><p class="title-note" id="sp-done-help">Optional. What finished looks like, as something that can be checked.</p></div>
   <button class="primary" type="submit">Create project</button>
  </form>`;
 const sw=sh.querySelector('[data-mode]');
 if(sw)sw.onclick=()=>{
  if(sw.getAttribute('aria-disabled')==='true')return toast('Conductor mode '+CONDUCTOR_NONE.replace(/^N/,'n'));
  const on=sw.getAttribute('aria-pressed')!=='true';sw.setAttribute('aria-pressed',String(on));sw.querySelector('.dot').classList.toggle('on',on);
 };
 sh.querySelector('form').onsubmit=async e=>{
  e.preventDefault();const f=Object.fromEntries(new FormData(e.target));const btn=e.target.querySelector('button.primary');btn.disabled=true;
  const out=await boardAct({action:'track',name:f.name,doneWhen:f.doneWhen||'',directory,requested:true,...(sw?.getAttribute('aria-pressed')==='true'?{mode:'conductor'}:{})},'Project created');
  btn.disabled=false;if(!out)return;closeCurrentSheet?.();onDone?.(out);
 };
 mountSheet(scrim,sh);
}
// A reminder for the project (task = null) or one step. Quick picks are in this device's time zone; the
// time goes to the server as an exact instant, so the install's zone never changes it.
function reminderSheet(project,task){
 const p=projectById(project);if(!p)return;
 const picks=quickPicks();
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet';
 const t=task?p.tasks.find(x=>x.id===task):null;
 sh.innerHTML=`<h2>Remind me</h2><p class="sheet-name">${esc(t?t.text:p.name)}</p>
  ${picks.map(([k,label,d])=>`<button class="opt" data-pick="${k}"><span class="dot"></span><span>${label}<span class="sub">${esc(fmtDue(d.toISOString()))}</span></span></button>`).join('')}
  <form class="project-form reminder-form"><label class="voice-field">Another time<input type="datetime-local" name="when" required></label><label class="voice-field">Says<input name="text" maxlength="600" placeholder="${esc(t?t.text:'Revisit '+p.name)}" autocomplete="off"></label><button class="primary" type="submit">Set reminder</button></form>`;
 // 1.124.3: a reminder only adds to the card, so it goes with the current revision, and the sheet closes once it is set: a
 // refusal leaves it open with what was typed, and the next try carries the revision the refusal brought.
 const send=async(d,text)=>{if(await boardAct({action:'remind',project,expected_revision:(projectById(project)||p).revision,at:d.toISOString(),task:task||undefined,text:text||''},'Reminder set for '+fmtDue(d.toISOString()))&&sh.isConnected)closeCurrentSheet?.();};
 sh.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>send(picks.find(x=>x[0]===b.dataset.pick)[2],sh.querySelector('[name=text]').value.trim()));
 sh.querySelector('form').onsubmit=e=>{e.preventDefault();const d=new Date(e.target.elements.when.value);if(Number.isNaN(d.getTime()))return toast('Pick a date and time.');if(d.getTime()<Date.now()-60000)return toast('That time has passed.');send(d,e.target.elements.text.value.trim());};
 mountSheet(scrim,sh);
}
// From a session's options: track a new project around this session, or add it to an existing one.
function addSessionToProject(s){
 if(!boardSnap)return loadBoard(true).then(()=>addSessionToProject(s)).catch(e=>toast(e.status===404?'Projects is off. '+turnOnHint():e.message));
 const open=boardSnap.projects.filter(p=>p.status!=='done'&&!p.sessions.includes(s.id));
 const rows=[['__new','Track a new project','A card around this conversation; its workspace becomes the directory'],...open.map(p=>[p.id,p.name,p.next||p.summary||statusWord[p.status]])];
 sheet('Project for this conversation',rows,null,v=>{
  if(v==='__new')return projectEditor(null,{directory:s.cwd||'',session:s.id});
  const p=projectById(v);boardAct({action:'link-session',project:v,expected_revision:p.revision,session:s.id},'Added to '+p.name);
 });
}
// The conversation's Project chip (1.29; in the message toolbar since 1.35): the linked project's name, opening its
// card the way this browser opens projects, or Add project. A running turn's working row shows it as a folder icon.
// Hidden while the feature is off.
let chatSessionRow=null;
function paintChatProject(s){
 if(s)chatSessionRow=s;
 const linked=linkedProject(chatId);
 const header=$('#chat-project-link');
 if(header){
  header.hidden=!linked;
  if(linked){
   const view='projects/'+linked.id;
   header.href=viewHref(view);
   header.querySelector('.project-name').textContent=linked.name;
   header.title='Open project: '+linked.name;
   header.onclick=e=>{openViewPreferred(view,'pc-projects-open',e,isWide());};
  }
 }
 const b=$('#project-open');
 if((header||b)&&projectsOn()&&chatId&&!boardSnap)loadBoard().catch(()=>{});
 if(!b)return;
 if(!projectsOn()||!chatId){b.hidden=true;return;}
 b.hidden=false;
 b.innerHTML=b.classList.contains('icon')?IC.folder:IC.folder+'<span>'+esc(linked?linked.name:'Add project')+'</span>';b.setAttribute('aria-label',linked?'Open project: '+linked.name:'Add a project for this conversation');b.title=linked?'Open the project '+linked.name:'Track this conversation as a project, or add it to one';
 b.classList.toggle('linked',Boolean(linked));
 b.onclick=()=>{
  const row=chatSessionRow||allSessions.find(r=>r.id===chatId)||{id:chatId,title:chatTitle,cwd:''};
  if(!linked)return addSessionToProject(row);
  const pref=readLocal('pc-projects-open','tab');
  if(pref==='window')openInWindow('projects/'+linked.id);else if(pref==='beside'&&!PANE&&!SOLO&&isWide()&&typeof openBeside==='function')openBeside('projects/'+linked.id);else location.hash=viewHref('projects/'+linked.id);
 };
}
/* ---------- tabs, rail, home and badges ---------- */
function rememberOpenView(id,title){
 if(typeof openSessions==='undefined')return;
 rememberTab(id,title);paintOpenSessions();
}
const viewTabState=id=>{if(id==='vault')return typeof vaultTabState==='function'?vaultTabState():null;if(id==='tasks')return typeof taskTabState==='function'?taskTabState():null;if(id==='agents'||id.startsWith('agents/')||id.startsWith('new/')||id==='coordination'||id==='tracked'||id.startsWith('documents')||id.startsWith('link/')||id.startsWith('inbox'))return null;if(!boardSnap)return null;const p=id==='projects'||id==='projects/scheduled'?null:projectById(id.slice(9));if(!p&&dueListView()==='tasks')return null;const due=p?p.dueCount:boardDueCount();return due?{kind:'due',label:due===1?'A reminder is due':due+' reminders are due'}:null;};
function railProjectsHTML(){
 if(!boardSnap)return '<p class="sheet-help">Loading projects…</p>';
 const due=boardDueCount(),rows=boardSnap.projects.filter(p=>p.status!=='done');
 return `<div class="rail-projects rail-board"><div class="rail-project-actions"><a class="chip ${due?'due':''}" href="${viewHref(dueListView())}" data-view-link>${dueListView()==='tasks'?'Reminders':'Scheduled'}${due?' · '+due:''}</a><button class="chip" id="rail-track">Track</button><a class="chip" href="${viewHref('projects')}" data-view-link>All</a></div>
  ${rows.length?rows.map(projectRowHTML).join(''):'<p class="sheet-help">No active projects. Track one to keep a card for it.</p>'}
  ${boardSnap.projects.some(p=>p.status==='done')?`<a class="rail-done-link" href="${viewHref('projects')}" data-view-link>${boardSnap.projects.filter(p=>p.status==='done').length} finished</a>`:''}</div>`;
}
let railProjectsPainted='';
function paintRailProjects(){
 const el=document.getElementById('rail');if(!el||railView()!=='projects')return;
 const html=railProjectsHTML();
 if(html!==railProjectsPainted||!el.querySelector('.rail-board')){ // 1.50: a refresh that changes nothing leaves the rows (and a tap on one) alone. 1.77.3: .rail-board, not .rail-projects: the Tasks, Vault and Inbox lists share that class for their styling, so after Tasks the old test found the task list and left it there. Reported by the owner.
  railProjectsPainted=html;el.innerHTML=html;
  el.querySelector('#rail-track')?.addEventListener('click',()=>projectEditor(null));
  el.querySelectorAll('[data-project-more]').forEach(b=>b.onclick=()=>projectOptions(b.dataset.projectMore));
  el.querySelectorAll('a[data-project]').forEach(a=>a.onclick=e=>{const id='projects/'+a.dataset.project;openViewPreferred(id,'pc-projects-open',e,Boolean(chatId)&&boardView!==id);});
 }
 if(!boardSnap||Date.now()-boardAt>4000)loadBoard(true).then(()=>{paintRailProjects();paintProjectBadges();}).catch(()=>{const r=document.getElementById('rail');if(!boardSnap&&r&&railView()==='projects')r.innerHTML='<p class="sheet-help">Projects could not load.</p>';});else paintProjectBadges();
}
function paintProjectBadges(){
 const due=dueListView()==='tasks'?0:boardDueCount(); // 1.50: with Tasks on, its badge carries the reminders; the project cards and their tabs still mark their own
 paintChatProject();
 document.querySelectorAll('[data-projects-badge]').forEach(el=>{el.textContent=due?String(due):'';el.hidden=!due;});
 document.querySelectorAll('[data-projects-home]').forEach(el=>{el.textContent='Projects'+(due?' · '+due+' due':'');el.classList.toggle('due',due>0);});
 if(typeof paintTaskBadges==='function'&&dueListView()==='tasks')paintTaskBadges();else if(typeof paintAppBadge==='function')paintAppBadge();
}
// Keep the due counts and an open view fresh without a reload; the list poll is cheap and private.
function projectsTick(){if(!projectsOn()||document.visibilityState!=='visible'||!(boardView||railView()==='projects'||document.querySelector('[data-projects-home],[data-projects-badge],#chat-project-link')||(typeof taskView!=='undefined'&&taskView)||railView()==='tasks'))return;loadBoard(true).then(()=>{paintProjectsView();paintRailProjects();paintProjectBadges();if(typeof repaintDue==='function')repaintDue();if(typeof paintOpenSessions==='function')paintOpenSessions();}).catch(()=>{});}
setInterval(projectsTick,30000);onListsStale(projectsTick);
