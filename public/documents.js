/* Documents (1.30): the library of files that came out of the work, inside Pocket Code. Off until Settings → Features
   it on (window.pocketFeatures.documents). Views: the library (#/documents) and one document
   (#/documents/<id>); both open like a session (tab, beside a conversation, full-screen on the phone) and, since
   1.31, in a window of their own (?solo=1); a document also opens in the device's own viewer or downloads. HTML
   renders in a sandboxed frame: the server's policy denies it cookies, storage and the API; scripts in a dashboard
   still run. */
const documentsOn=()=>Boolean(window.pocketFeatures?.documents);
let docsSnap=null,docsAt=0,docsLoading=null,docView=null,docFilterProject='',docFilterVis='',docFilterKind='',docQuery='',railDocQuery='';
// 1.45: select mode in the library (null when off, else the picked ids) and whether the Trash group is open.
let docPicked=null,docTrashOpen=false;
// Clean up: a file a newer one replaces is folded under it; the Older versions chip (or a search) shows them.
let docShowOlder=false;
// 1.32: the library is a grid of previews on a wide screen (remembered per browser), a list on a phone.
// A split pane is a narrow frame on a desktop, not a phone, so it keeps the grid (with smaller cards).
const gridOn=()=>(PANE||matchMedia('(min-width: 700px)').matches)&&readLocal('pc-documents-layout','grid')==='grid';
const docById=id=>docsSnap?.documents.find(d=>d.id===id)||docsSnap?.trash.find(d=>d.id===id)||null;
async function loadDocs(force){
 if(!force&&docsSnap&&Date.now()-docsAt<4000)return docsSnap;
 if(docsLoading)return docsLoading;
 docsLoading=apiList('/documents',{signal:AbortSignal.timeout(8000)}).then(s=>{docsSnap=s;docsAt=Date.now();return s;}).finally(()=>{docsLoading=null;});
 return docsLoading;
}
function mergeDoc(d){
 if(!docsSnap)return;
 docsSnap.documents=docsSnap.documents.filter(x=>x.id!==d.id);docsSnap.trash=docsSnap.trash.filter(x=>x.id!==d.id);
 (d.trashedAt?docsSnap.trash:docsSnap.documents).unshift(d);
 docsSnap.documents.sort((a,b)=>Date.parse(b.added)-Date.parse(a.added));
}
// 1.118 (PC-05): a new link's token goes back to the caller (the share sheet shows it once), never into the snapshot.
async function docAct(id,body,done){
 try{const d=await api('/documents/'+encodeURIComponent(id),{method:'POST',body:JSON.stringify(body)});const {token,...kept}=d;mergeDoc(kept);if(done)toast(done);paintDocumentsView();paintRailDocuments();if(typeof paintProjectsView==='function')paintProjectsView();return d;}
 catch(e){toast(e.message||'Could not update the file');return null;}
}
// 1.45: several files at once (trash, restore, delete) and Empty trash; owner only on the server.
async function docBulk(path,body,said){
 try{
  const r=await api(path,{method:'POST',body:JSON.stringify(body)});
  const gone=new Set(body.action==='delete'||!body.action?r.done.map(x=>x.id??x):[]);
  if(docsSnap){if(gone.size){docsSnap.trash=docsSnap.trash.filter(x=>!gone.has(x.id));docsSnap.documents=docsSnap.documents.filter(x=>!gone.has(x.id));}else r.done.forEach(mergeDoc);}
  toast(r.failed.length?`${said(r.done.length)}. ${r.failed.length} could not: ${r.failed[0].error}`:said(r.done.length));
  paintDocumentsView();paintRailDocuments();if(typeof paintProjectsView==='function')paintProjectsView();return r;
 }catch(e){toast(e.message||'Could not update the files');return null;}
}
const nFiles=n=>n===1?'1 file':n+' files';
const KIND_WORD={html:'HTML',pdf:'PDF',md:'MD',txt:'TXT',image:'IMG',table:'CSV',json:'JSON',office:'DOC',video:'MP4'};
// Library filter groups: a handful of chips, not one per extension.
const KIND_GROUP={html:'html',pdf:'pdf',image:'image',md:'text',txt:'text',table:'data',json:'data',office:'other',video:'other'};
const KIND_GROUPS=[['html','HTML reports'],['pdf','PDFs'],['image','Images'],['text','Markdown and text'],['data','CSV and JSON'],['other','Office and video']];
const visWord={private:'Private',link:'Link',public:'Public'};
const visLong={private:'Private',link:'Anyone with the link',public:'Public'};
const docRawUrl=(d,download)=>'/api/documents/'+encodeURIComponent(d.id)+'/raw'+(download?'?download=1':'');
// 1.118 (PC-05): a public file's address is in its record. A link's address never is: the server keeps a hash of it, and
// (Copy link) the token sealed, which it opens for the signed-in owner on request.
const docShareUrl=d=>d.visibility==='public'&&d.url?location.origin+d.url:'';
// Copy link: a link Pocket kept (share.kept) can be copied again. Its address is not in the snapshot; the owner's page asks
// the server for it when Copy link is pressed. A link made before links were kept has no Copy link.
const docCanCopy=d=>Boolean(docShareUrl(d))||(d.visibility==='link'&&d.share?.kept===true);
async function docLinkToken(id,quiet){
 try{return (await api('/documents/'+encodeURIComponent(id)+'/link',{method:'POST',body:'{}'})).token||null;}
 catch(e){if(!quiet)toast(e.message||'Could not get the link');return null;}
}
// If the browser refuses the clipboard after the request (some do), the share sheet opens with the address to copy by hand.
async function docCopyLink(d,btn){
 const pub=docShareUrl(d);if(pub)return copyLink(pub,btn);
 const token=await docLinkToken(d.id);if(!token)return false;
 if(await copyLink(location.origin+'/share/'+token,btn,true))return true;
 shareSheet(d.id,token);return false;
}
const docAppUrl=d=>location.origin+'/#/documents/'+d.id; // the in-app address: needs the Pocket login
const fmtSize=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?Math.round(n/1024)+' KB':n+' B';
const docViewTitle=id=>id==='documents'?'Files':docById(id.slice(10))?.title||'File';
const docProjectName=d=>d.project?(typeof projectById==='function'&&projectById(d.project)?.name)||d.project:'';
const docSessionName=d=>d.session?(typeof sessionName==='function'?sessionName(d.session):d.session):'';
const docWhere=d=>[...new Set([docProjectName(d),docSessionName(d)].filter(Boolean))].join(' · ');
// Search covers the title, file name, project, session, kind and visibility words.
const docSearchText=d=>[d.title,d.file,docWhere(d),KIND_WORD[d.kind],d.kind,visLong[d.visibility]].join(' ').toLowerCase();
async function copyLink(url,btn,quiet){
 try{
  if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(url);
  else{const ta=document.createElement('textarea');ta.value=url;document.body.append(ta);ta.select();document.execCommand('copy');ta.remove();}
  if(btn&&btn.isConnected){const was=btn.innerHTML;btn.innerHTML=IC.tick+(btn.classList.contains('chip')?'Copied':'');btn.classList.add('ok');setTimeout(()=>{if(btn.isConnected){btn.innerHTML=was;btn.classList.remove('ok');}},1400);}
  toast('Link copied');return true;
 }catch{if(!quiet)toast('Copy failed');return false;}
}

/* ---------- the two views ---------- */
async function renderDocuments(view){
 Voice.onLeave?.();
 docView=view;if(typeof boardView!=='undefined')boardView=null;
 const kind=view==='documents'?'list':'doc';
 const col=`<header class="bar">
   ${PANE?`<button class="icon" id="pane-main" aria-label="Make this the main view">${IC.swap}</button>`:SOLO?'':`<button class="icon" id="back" aria-label="Back">${IC.back}</button><button class="icon desk" id="railtog" aria-label="Show or hide the conversation list">${IC.panel}</button>`}
   <h1><span class="one" id="dtitle">${esc(docViewTitle(view))}</span><span class="tag" id="dtag">${kind==='list'?'From your conversations':'File'}</span></h1>
   ${kind==='doc'?`<button class="icon" id="dmore" aria-label="File options">${IC.more}</button>`:''}
   ${SOLO?'':`<button class="icon" id="dwin" aria-label="Open in a new window" title="Open in a new window">${IC.external}</button>`}
   ${PANE||SOLO?'':`<button class="icon desk" id="splitb" aria-label="Split view">${IC.columns}</button>`}
   ${PANE?`<button class="icon" id="pane-close" aria-label="Close this pane">${IC.x}</button>`:''}
  </header>
  <main class="scroll documents-view" id="documents-main" data-kind="${kind}" tabindex="-1"><p class="sheet-help documents-loading">Loading files…</p></main>`;
 app.innerHTML=withShell(col);
 wireShell();
 if(PANE){$('#pane-main').onclick=()=>paneSay('main',{view});$('#pane-close').onclick=()=>paneSay('close');}
 else if(!SOLO){bindViewBack($('#back'), view);$('#splitb').onclick=chooseBeside;}
 $('#dmore')?.addEventListener('click',()=>documentOptions(view.slice(10)));
 $('#dwin')?.addEventListener('click',()=>openInWindow(view));
 const tog=$('#railtog');if(tog)tog.onclick=()=>{localStorage.setItem('pc-rail',railOpen()?'closed':'open');route();};
 try{await Promise.all([loadDocs(true),typeof refreshSessions==='function'?refreshSessions().catch(()=>{}):null,typeof projectsOn==='function'&&projectsOn()&&typeof loadBoard==='function'?loadBoard().catch(()=>{}):null]);}
 catch(e){if(docView!==view)return;const main=$('#documents-main');if(!main)return;if(docsSnap)paintDocumentsView();showLibraryError(main,e,'Files',()=>renderDocuments(view),Boolean(docsSnap));restoreViewPosition(view);return;}
 if(docView!==view)return;
 if(kind==='doc'&&!docById(view.slice(10))){$('#documents-main').innerHTML='<p class="sheet-help">That file does not exist. It may have been removed on another device.</p>';return;}
 if(PANE)paneSay('route',{id:view,title:docViewTitle(view)});else if(SOLO)document.title=docViewTitle(view)+' · '+appName();else rememberOpenView(view,docViewTitle(view));
 paintDocumentsView();
 restoreViewPosition(view);
}
function paintDocumentsView(){
 const main=$('#documents-main');if(!main||!docsSnap||!docView)return;
 const typing=main.contains(document.activeElement)&&document.activeElement.matches('input')?document.activeElement:null;
 if(typing&&typing.id==='doc-query')return;
 if(main.dataset.kind==='list'){const a=document.activeElement,key=main.contains(a)?(a.dataset?.pick?`[data-pick="${CSS.escape(a.dataset.pick)}"]`:a.id?'#'+CSS.escape(a.id):''):'',scroll=main.scrollTop;main.innerHTML=libraryHTML();bindLibrary(main);main.scrollTop=scroll;if(key)main.querySelector(key)?.focus({preventScroll:true});}
 else{const d=docById(docView.slice(10));if(!d)return;
  // The 30 s poll repaints an open file too. Rebuilding its iframe reloads the page and scrolls the reader back to
  // the top, so only the toolbar is redrawn unless what the body shows (file, size, kind) actually changed.
  const key=[d.id,d.file,d.kind,d.size,d.inline,d.missing].join('|'),tools=main.querySelector('.doc-tools');
  if(tools&&main.dataset.body===key){tools.outerHTML=docToolsHTML(d);bindDocTools(main,d);}
  else{main.innerHTML=documentHTML(d);main.dataset.body=key;bindDocument(main,d);}const t=$('#dtitle');if(t)t.textContent=d.title;const g=$('#dtag');if(g)g.textContent=[KIND_WORD[d.kind],fmtSize(d.size),visWord[d.visibility],docProjectName(d)].filter(Boolean).join(' · ');}
 if(typeof paintOpenSessions==='function')paintOpenSessions();
}
// opt.pick (the library in select mode): the row is a label for its checkbox, with no links or options.
const docMarks=d=>(d.older?`<span aria-hidden="true">·</span><span class="doc-mark">${d.older===1?'1 older version':d.older+' older versions'}</span>`:'')+(d.replacedBy?'<span aria-hidden="true">·</span><span class="doc-mark">older version</span>':'')+(d.working?'<span aria-hidden="true">·</span><span class="doc-mark">working file</span>':'');
const docPickBox=d=>`<input type="checkbox" class="doc-pick-box" data-pick="${esc(d.id)}" ${docPicked?.has(d.id)?'checked':''}>`;
function docRowHTML(d,opt){
 const where=docWhere(d),url=docCanCopy(d),pick=opt?.pick===true,on=pick&&docPicked.has(d.id);
 if(pick)return `<div class="session-item document-item doc-pickable ${on?'picked':''}" data-item="${esc(d.id)}">
  <label class="row">${docPickBox(d)}<span class="body"><span class="title"><span class="doc-kind">${KIND_WORD[d.kind]||'FILE'}</span>${esc(d.title)}${d.missing?' <span class="due-label">(file missing)</span>':''}</span>
   <span class="meta">${esc(where||d.file)}</span>
   <span class="session-status"><span class="doc-vis vis-${esc(d.visibility)}">${visWord[d.visibility]}</span><span>${esc(rel(Date.parse(d.added)))}</span>${docMarks(d)}</span></span></label></div>`;
 return `<div class="session-item document-item ${docView==='documents/'+d.id?'cur':''}" data-item="${esc(d.id)}">
  <a class="row" href="${viewHref('documents/'+d.id)}" data-document="${esc(d.id)}"><span class="body"><span class="title"><span class="doc-kind">${KIND_WORD[d.kind]||'FILE'}</span>${esc(d.title)}${d.missing?' <span class="due-label">(file missing)</span>':''}</span>
   <span class="meta">${esc(where||d.file)}</span>
   <span class="session-status"><span class="doc-vis vis-${esc(d.visibility)}">${visWord[d.visibility]}</span><span>${esc(rel(Date.parse(d.added)))}</span>${d.addedBy==='session'||d.session?'<span aria-hidden="true">·</span><span>from a conversation</span>':''}${docMarks(d)}</span></span></a>
  ${url?`<button class="session-more icon" data-copy-link="${esc(d.id)}" aria-label="Copy the ${d.visibility==='link'?'share':'public'} link for ${esc(d.title)}" title="Copy link">${IC.link}</button>`:''}
  <button class="session-more icon" data-document-more="${esc(d.id)}" aria-label="Options for ${esc(d.title)}">${IC.more}</button></div>`;
}
function docCardHTML(d,opt){
 const where=docWhere(d),url=docCanCopy(d),pic=Boolean(docsSnap.thumbs?.[d.kind])&&!d.missing,pick=opt?.pick===true;
 if(pick)return `<div class="doc-card doc-pickable ${docPicked.has(d.id)?'picked':''}" data-item="${esc(d.id)}">
  <label class="doc-card-link"><span class="doc-thumb" data-kind="${esc(d.kind)}">${pic?`<img src="/api/documents/${esc(d.id)}/thumb" alt="" loading="lazy" decoding="async">`:''}<span class="doc-thumb-kind"><span class="doc-kind">${KIND_WORD[d.kind]||'FILE'}</span></span><span class="doc-card-pick">${docPickBox(d)}</span></span>
   <span class="doc-card-body"><span class="doc-card-title">${esc(d.title)}${d.missing?' <span class="due-label">(file missing)</span>':''}</span><span class="doc-card-meta">${esc(where||d.file)}</span>
   <span class="session-status"><span class="doc-vis vis-${esc(d.visibility)}">${visWord[d.visibility]}</span><span>${esc(rel(Date.parse(d.added)))}</span>${docMarks(d)}</span></span></label></div>`;
 return `<div class="doc-card ${docView==='documents/'+d.id?'cur':''}" data-item="${esc(d.id)}">
  <a class="doc-card-link" href="${viewHref('documents/'+d.id)}" data-document="${esc(d.id)}"><span class="doc-thumb" data-kind="${esc(d.kind)}">${pic?`<img src="/api/documents/${esc(d.id)}/thumb" alt="" loading="lazy" decoding="async">`:''}<span class="doc-thumb-kind"><span class="doc-kind">${KIND_WORD[d.kind]||'FILE'}</span></span></span>
   <span class="doc-card-body"><span class="doc-card-title">${esc(d.title)}${d.missing?' <span class="due-label">(file missing)</span>':''}</span><span class="doc-card-meta">${esc(where||d.file)}</span>
   <span class="session-status"><span class="doc-vis vis-${esc(d.visibility)}">${visWord[d.visibility]}</span><span>${esc(rel(Date.parse(d.added)))}</span>${docMarks(d)}</span></span></a>
  <span class="doc-card-actions">${url?`<button class="session-more icon" data-copy-link="${esc(d.id)}" aria-label="Copy the ${d.visibility==='link'?'share':'public'} link for ${esc(d.title)}" title="Copy link">${IC.link}</button>`:''}<button class="session-more icon" data-document-more="${esc(d.id)}" aria-label="Options for ${esc(d.title)}">${IC.more}</button></span></div>`;
}
const docShownRows=()=>{const q=docQuery.trim().toLowerCase();return docsSnap.documents.filter(d=>(docShowOlder||q||!d.replacedBy)&&(!docFilterProject||d.project===docFilterProject)&&(!docFilterVis||d.visibility===docFilterVis)&&(!docFilterKind||KIND_GROUP[d.kind]===docFilterKind)&&(!q||docSearchText(d).includes(q)));};
// The selection is only ever files that are shown: a filter or search drops the rest, so Remove never reaches a file out of sight.
function docKeepShownPicks(rows){if(!docPicked)return;const shown=new Set(rows.map(d=>d.id));for(const id of docPicked)if(!shown.has(id))docPicked.delete(id);}
function docSelectBarHTML(rows){
 const n=docPicked.size,all=rows.length&&rows.every(d=>docPicked.has(d.id));
 return `<div class="doc-selectbar" role="group" aria-label="Selected files"><span class="doc-selectcount" role="status">${n?nFiles(n)+' selected':'Select files to remove'}</span>
  <span class="doc-selectactions">${rows.length?`<button class="chip" id="doc-pick-all">${all?'Clear':`Select all ${rows.length}`}</button>`:''}<button class="chip" id="doc-pick-remove" ${n?'':'disabled'}>${IC.x}Remove${n?' '+n:''}</button></span></div>`;
}
function docTrashHTML(){
 const t=docsSnap.trash;if(!t.length)return '';
 return `<details class="session-group document-group settings-details doc-trash" ${docTrashOpen?'open':''}><summary><h2>Trash <span>${t.length}</span></h2></summary>
  <div class="doc-trash-head"><p class="sheet-help">Removed files stay here for ${docsSnap.limits?.trashDays||30} days, then are deleted. Delete forever frees the space now.</p><button class="chip doc-danger" id="doc-empty-trash">Empty trash</button></div>
  ${t.map(d=>`<div class="session-item document-item" data-item="${esc(d.id)}"><span class="row"><span class="body"><span class="title"><span class="doc-kind">${KIND_WORD[d.kind]||'FILE'}</span>${esc(d.title)}</span><span class="meta">Removed ${esc(rel(Date.parse(d.trashedAt)))} · ${esc(fmtSize(d.size))}</span></span></span><button class="chip doc-restore" data-restore="${esc(d.id)}">Restore</button><button class="session-more icon" data-document-more="${esc(d.id)}" aria-label="Options for ${esc(d.title)} in the trash">${IC.more}</button></div>`).join('')}</details>`;
}
/* ---------- 1.118 (PC-04): an agent's share or publish waits for the owner ---------- */
// The Vault's request card, for a file: who asks, the file, the exact change, where the file came from, and Allow or Deny. The
// server makes exactly that change on Allow, once, and only if the file and its sharing are still what this card shows.
const docRequests=()=>docsSnap?.requests||[];
const docWhenLong=iso=>new Date(iso).toLocaleString('en-US',{dateStyle:'medium',timeStyle:'short'});
function docRequestChange(r){
 const c=r.change||{},until=c.expiresAt?'expires '+docWhenLong(c.expiresAt):'with no expiry';
 if(c.to==='public')return 'Make public at '+location.origin+(r.url||'');
 if(c.reshare)return `Replace its share link (the old one stops working), ${until}`;
 if(c.extend)return `Keep its share link open longer, ${c.expiresAt?'until '+docWhenLong(c.expiresAt):'with no expiry'}`;
 return `Create a share link, ${until}`;
}
function docRequestHTML(r,where='main'){
 const hid=`dr-${where}-${r.id}`,title=r.session?(r.sessionTitle||(typeof sessionName==='function'?sessionName(r.session):'')||''):'';
 const who=r.session?(title?`The agent in “${title}”`:'An agent'):'A terminal or code-server',change=docRequestChange(r);
 return `<section class="vault-request" data-doc-request="${esc(r.id)}" aria-labelledby="${esc(hid)}">
  <h3 id="${esc(hid)}" tabindex="-1"><span class="vault-request-who">${esc(who)}</span> wants to ${r.change?.to==='public'?'publish':'share'} <span class="vault-name">${esc(r.title)}</span></h3>
  <code class="vault-cmd vault-cmd-whole">${esc(change)}</code>
  <p class="vault-request-where"><span class="vault-path">${esc(typeof projShort==='function'?projShort(r.path):r.path)}</span><span aria-hidden="true">·</span><span>${esc(KIND_WORD[r.kind]||'File')} · ${esc(fmtSize(r.size))}</span><span aria-hidden="true">·</span><span>Asked ${esc(rel(Date.parse(r.created)))}</span></p>
  <div class="approval-actions vault-request-actions"><button class="vault-answer vault-deny" data-doc-answer="deny">Deny</button><button class="vault-answer vault-allow" data-doc-answer="allow">Allow</button></div>
 </section>`;
}
function docRequestsHTML(){
 const reqs=docRequests();if(!reqs.length)return '';
 return `<section class="session-group project-group vault-requests" id="doc-requests"><h2 tabindex="-1">Requests <span>${reqs.length} waiting</span></h2><p class="sheet-help vault-requests-help">An agent wants to share a file. Nothing is shared until you allow it, and Allow makes only the change shown, once.</p>${reqs.map(r=>docRequestHTML(r)).join('')}</section>`;
}
function bindDocRequests(root){
 root.querySelectorAll('[data-doc-request]').forEach(card=>card.querySelectorAll('[data-doc-answer]').forEach(b=>b.onclick=async()=>{
  const r=docRequests().find(x=>x.id===card.dataset.docRequest);if(!r)return;
  card.querySelectorAll('button').forEach(x=>x.disabled=true);
  const decision=b.dataset.docAnswer;
  try{await api('/documents/requests/'+encodeURIComponent(r.id)+'/answer',{method:'POST',body:JSON.stringify({decision})});toast(decision==='allow'?(r.change?.to==='public'?'Allowed. Published ':'Allowed. Shared ')+r.title:'Denied. '+r.title+' was not shared');}
  catch(e){
   // 1.124.5: answered elsewhere (the notification's Allow, another device): say what was done, not an error.
   if(e.code==='request_answered'){await loadDocs(true).catch(()=>{});const a=(docsSnap?.answered||[]).find(x=>x.id===r.id);
    toast(a?.decision==='allow'?`Already allowed. ${r.change?.to==='public'?'Published':'Shared'} ${r.title}.`:a?.decision==='deny'?`Already denied. ${r.title} was not shared.`:a?`Already answered. ${r.title} was not shared.`:'Already being answered.');}
   else toast(e.message||'Could not answer the request');
  }
  loadDocs(true).then(()=>{paintDocumentsView();paintRailDocuments();}).catch(()=>{if(card.isConnected)card.querySelectorAll('button').forEach(x=>x.disabled=false);});
 }));
}
function libraryHTML(){
 const q=docQuery.trim().toLowerCase(),all=docsSnap.documents;
 const rows=docShownRows();docKeepShownPicks(rows);
 const pick=Boolean(docPicked),opt={pick};
 const projects=typeof boardSnap!=='undefined'&&boardSnap?boardSnap.projects:[];
 const count=v=>all.filter(d=>d.visibility===v).length;
 const chip=(v,label,n)=>`<button class="chip" data-vis="${v}" aria-pressed="${docFilterVis===v}">${label} <span>${n}</span></button>`;
 const filtered=docFilterProject||docFilterVis||docFilterKind||q,older=all.filter(d=>d.replacedBy).length,cleanN=(docsSnap.cleanup?.count||0)+(docsSnap.cleanup?.shared||0);
 const cleanSays=cleanN?`${cleanN===1?'1 file looks':cleanN+' files look'} finished with${docsSnap.cleanup.shared?', '+docsSnap.cleanup.shared+' of them shared':''}`:'';
 const heading=docFilterProject?projects.find(p=>p.id===docFilterProject)?.name||'Project':docFilterVis?visLong[docFilterVis]:docFilterKind?KIND_GROUPS.find(g=>g[0]===docFilterKind)[1]:q?'Matching':'All';
 const grid=gridOn();
 return keptAsideHTML(docsSnap.keptAside)+`<div class="session-home-head"><h2>Files</h2><span class="project-head-actions"><span class="doc-layout" role="group" aria-label="Layout"><button class="icon" data-layout="list" aria-pressed="${!grid}" aria-label="List" title="List">${IC.list}</button><button class="icon" data-layout="grid" aria-pressed="${grid}" aria-label="Grid with previews" title="Grid with previews">${IC.grid}</button></span>${all.length||pick?`<button class="chip" id="doc-select" aria-pressed="${pick}">${pick?IC.tick+'Done':IC.task+'Select'}</button>`:''}${all.length&&!pick?`<button class="chip" id="doc-cleanup" ${cleanN?`title="${esc(cleanSays)}" aria-label="Clean up: ${esc(cleanSays)}"`:''}>${IC.sweep}Clean up${cleanN?` <span class="chip-count">${cleanN}</span>`:''}</button>`:''}${pick?'':`<button class="chip" id="doc-upload">${IC.up}Upload</button>`}${pick?'':'<input type="file" id="doc-file" multiple hidden>'}</span></div>
  ${pick?'':docRequestsHTML()}
  <div class="documents-tools"><div class="session-search">${IC.search}<input type="search" id="doc-query" placeholder="Search files" aria-label="Search files by title, file name, project or conversation" value="${esc(docQuery)}" autocomplete="off"></div>
   ${projects.length?`<label class="voice-field doc-project-filter">Project<select id="doc-project"><option value="">All projects</option>${projects.map(p=>`<option value="${esc(p.id)}" ${docFilterProject===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label>`:''}
   <label class="voice-field doc-kind-filter">Kind<select id="doc-kind"><option value="">All kinds</option>${KIND_GROUPS.map(([v,label])=>`<option value="${v}" ${docFilterKind===v?'selected':''}>${label}</option>`).join('')}</select></label></div>
  <div class="doc-filters" role="group" aria-label="Show files by visibility">${chip('','All',all.length)}${chip('private','Private',count('private'))}${chip('link','Link',count('link'))}${chip('public','Public',count('public'))}${older?`<button class="chip" id="doc-older" aria-pressed="${docShowOlder}" title="Files a newer version replaced">Older versions <span>${older}</span></button>`:''}${filtered?'<button class="chip" id="doc-clear">Clear</button>':''}</div>
  ${rows.length?`<section class="session-group document-group"><h2>${esc(heading)} <span>${rows.length}${rows.length!==all.length-(docShowOlder||q?0:older)?' of '+all.length:''}</span></h2>${grid?`<div class="doc-grid">${rows.map(d=>docCardHTML(d,opt)).join('')}</div>`:rows.map(d=>docRowHTML(d,opt)).join('')}</section>`
   :`<p class="sheet-help project-empty">${filtered?'No files match.':'No files yet. Upload one, keep a result from a conversation\'s Results panel, or let an agent keep one with <code>pocket-docs add</code>. Files placed in the library\'s folder on the server appear here too.'}</p>`}
  ${pick?docSelectBarHTML(rows):''}
  ${docTrashHTML()}`;
}
function bindDocRows(root){
 root.querySelectorAll('[data-document-more]').forEach(b=>b.onclick=()=>documentOptions(b.dataset.documentMore));
 root.querySelectorAll('[data-copy-link]').forEach(b=>b.onclick=()=>{const d=docById(b.dataset.copyLink);if(d)docCopyLink(d,b);});
 root.querySelectorAll('a[data-document]').forEach(a=>a.onclick=e=>{const id='documents/'+a.dataset.document;openViewPreferred(id,'pc-documents-open',e,isWide()&&docView!==id);});
}
function bindLibrary(main){
 bindKeptAside(main,docsSnap,paintDocumentsView); // 1.124.5
 main.querySelector('#doc-query').oninput=e=>{docQuery=e.target.value;paintDocumentsViewSoon();};
 main.querySelector('#doc-project')?.addEventListener('change',e=>{docFilterProject=e.target.value;paintDocumentsView();});
 main.querySelector('#doc-kind').onchange=e=>{docFilterKind=e.target.value;paintDocumentsView();};
 main.querySelectorAll('[data-vis]').forEach(b=>b.onclick=()=>{docFilterVis=b.dataset.vis;paintDocumentsView();});
 main.querySelector('#doc-clear')?.addEventListener('click',()=>{docFilterProject='';docFilterVis='';docFilterKind='';docQuery='';paintDocumentsView();main.querySelector('#doc-query')?.focus({preventScroll:true});});
 main.querySelectorAll('[data-layout]').forEach(b=>b.onclick=()=>{writeLocal('pc-documents-layout',b.dataset.layout);paintDocumentsView();});
 main.querySelectorAll('.doc-thumb img').forEach(img=>{const shown=()=>img.parentElement?.classList.add('loaded');img.onload=shown;img.onerror=()=>img.remove();if(img.complete&&img.naturalWidth)shown();});
 main.querySelector('#doc-upload')?.addEventListener('click',()=>main.querySelector('#doc-file').click());
 main.querySelector('#doc-file')?.addEventListener('change',e=>uploadDocuments([...e.target.files]));
 main.querySelectorAll('[data-restore]').forEach(b=>b.onclick=()=>docAct(b.dataset.restore,{action:'restore'},'Restored'));
 main.querySelector('#doc-older')?.addEventListener('click',()=>{docShowOlder=!docShowOlder;paintDocumentsView();main.querySelector('#doc-older')?.focus({preventScroll:true});});
 main.querySelector('#doc-cleanup')?.addEventListener('click',()=>cleanupSheet());
 main.querySelector('#doc-select')?.addEventListener('click',()=>{docPicked=docPicked?null:new Set();paintDocumentsView();main.querySelector('#doc-select')?.focus({preventScroll:true});});
 main.querySelectorAll('[data-pick]').forEach(b=>b.onchange=()=>{if(!docPicked)return;b.checked?docPicked.add(b.dataset.pick):docPicked.delete(b.dataset.pick);b.closest('.doc-pickable')?.classList.toggle('picked',b.checked);updateSelectBar(main);});
 bindSelectBar(main);
 const trash=main.querySelector('.doc-trash');if(trash)trash.ontoggle=()=>{docTrashOpen=trash.open;};
 main.querySelector('#doc-empty-trash')?.addEventListener('click',()=>{const n=docsSnap.trash.length;confirmSheet(`Delete ${nFiles(n)} forever?`,`Everything in the trash is deleted from the server now, with its previews, and the space is freed. This cannot be undone.`,`Delete ${nFiles(n)} forever`,()=>docBulk('/documents/trash/empty',{},k=>`Deleted ${nFiles(k)} forever`));});
 bindDocRows(main);
 bindDocRequests(main);
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&docPicked&&!document.querySelector('.sheet')&&$('#documents-main')?.dataset.kind==='list'){docPicked=null;paintDocumentsView();$('#doc-select')?.focus({preventScroll:true});}});
// A tick changes the bar in place, so its status line is announced and focus stays on the checkbox.
function updateSelectBar(main){
 const rows=docShownRows(),n=docPicked.size,all=rows.length&&rows.every(d=>docPicked.has(d.id));
 const c=main.querySelector('.doc-selectcount');if(c)c.textContent=n?nFiles(n)+' selected':'Select files to remove';
 const pa=main.querySelector('#doc-pick-all');if(pa)pa.textContent=all?'Clear':`Select all ${rows.length}`;
 const rm=main.querySelector('#doc-pick-remove');if(rm){rm.disabled=!n;rm.innerHTML=IC.x+'Remove'+(n?' '+n:'');}
}
function bindSelectBar(main){
 main.querySelector('#doc-pick-all')?.addEventListener('click',()=>{const rows=docShownRows(),all=rows.every(d=>docPicked.has(d.id));rows.forEach(d=>all?docPicked.delete(d.id):docPicked.add(d.id));paintDocumentsView();main.querySelector('#doc-pick-all')?.focus({preventScroll:true});});
 main.querySelector('#doc-pick-remove')?.addEventListener('click',()=>{const ids=[...docPicked];if(!ids.length)return;
  confirmSheet(`Remove ${nFiles(ids.length)}?`,`${ids.length===1?'It moves':'They move'} to the trash for ${docsSnap?.limits?.trashDays||30} days and any share or public link stops working. Restore from the library's Trash, or delete there to free the space now.`,`Remove ${nFiles(ids.length)}`,async()=>{const r=await docBulk('/documents/bulk',{action:'trash',ids},k=>`Moved ${nFiles(k)} to the trash`);if(r){docPicked=null;paintDocumentsView();}});});
}
let docPaintT=null;
function paintDocumentsViewSoon(){clearTimeout(docPaintT);docPaintT=setTimeout(()=>{const main=$('#documents-main');if(!main||main.dataset.kind!=='list')return;const q=document.activeElement;const pos=q?.selectionStart;const scroll=main.scrollTop;main.innerHTML=libraryHTML();bindLibrary(main);main.scrollTop=scroll;const input=main.querySelector('#doc-query');if(input&&q?.id==='doc-query'){input.focus({preventScroll:true});try{input.setSelectionRange(pos,pos);}catch{}}},150);}
async function uploadDocuments(files){
 let added=0;
 for(const f of files){
  try{const r=await fetch('/api/documents',{method:'POST',headers:{'x-filename':f.name,'content-type':'application/octet-stream',...(docFilterProject?{'x-project':docFilterProject}:{})},body:f});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||r.statusText);mergeDoc(j);added++;}
  catch(e){toast(`${f.name}: ${e.message||'upload failed'}`);}
 }
 if(added){toast(added===1?'File added':added+' files added');paintDocumentsView();}
}
function docToolsHTML(d){
 const raw=docRawUrl(d),dl=docRawUrl(d,true),url=docCanCopy(d);
 return `<div class="doc-tools"><a class="chip" href="${esc(raw)}" target="_blank" rel="noopener noreferrer">${IC.globe}Open in your viewer</a><a class="chip" href="${esc(dl)}" download="${esc(d.file)}">${IC.down}Download</a><button class="chip ${d.visibility!=='private'?'set':''}" data-share>${IC.share}${d.visibility==='private'?'Share':visWord[d.visibility]+' · Share'}</button>${url?`<button class="chip" data-copy-link="${esc(d.id)}">${IC.link}Copy link</button>`:''}${typeof projectsOn==='function'&&projectsOn()?`<button class="chip" data-project>${IC.folder}${d.project?esc(docProjectName(d)):'Project'}</button>`:''}${d.session?`<a class="chip" href="#/chat/${esc(d.session)}">${IC.term}Conversation</a>`:''}</div>`;
}
function documentHTML(d){
 const raw=docRawUrl(d);
 let body;
 if(d.missing)body='<p class="sheet-help">This file is missing from the library\'s folder on the server.</p>';
 else if(!d.inline)body=`<p class="sheet-help doc-note">${d.kind==='office'?'Office files open in your own viewer.':d.kind==='video'?'Video opens in your own viewer.':'This file is too large to show here.'} Use Open in your viewer or Download.</p>${d.kind==='video'?`<video class="doc-media" controls preload="none" src="${esc(raw)}"></video>`:''}`;
 else if(d.kind==='html')body=`<iframe class="doc-frame" src="${esc(raw)}" sandbox="allow-scripts allow-popups allow-downloads allow-forms" title="${esc(d.title)}" referrerpolicy="no-referrer"></iframe>`;
 else if(d.kind==='pdf')body=`<iframe class="doc-frame" src="${esc(raw)}" title="${esc(d.title)}" referrerpolicy="no-referrer"></iframe>`;
 else if(d.kind==='image')body=`<div class="doc-media-wrap"><img class="doc-media" src="${esc(raw)}" alt="${esc(d.title)}"></div>`;
 else body=`<div class="doc-text" data-doc-text="${esc(d.kind)}"><p class="sheet-help">Loading…</p></div>`;
 return docToolsHTML(d)+body;
}
function bindDocTools(main,d){
 main.querySelector('[data-share]').onclick=()=>shareSheet(d.id);
 main.querySelector('[data-copy-link]')?.addEventListener('click',e=>docCopyLink(d,e.currentTarget));
 main.querySelector('[data-project]')?.addEventListener('click',()=>docProjectSheet(d.id));
}
function bindDocument(main,d){
 bindDocTools(main,d);
 const text=main.querySelector('[data-doc-text]');
 if(text)fetch(docRawUrl(d),{credentials:'same-origin'}).then(r=>r.ok?r.text():Promise.reject(new Error(r.statusText))).then(src=>{if(!text.isConnected)return;
  if(d.kind==='md')text.innerHTML=`<div class="m-asst doc-md">${md(src)}</div>`;
  else if(d.kind==='table')text.innerHTML=tableHTML(src,d.file.endsWith('.tsv')?'\t':',');
  else text.innerHTML=`<pre class="doc-pre">${esc(d.kind==='json'?prettyJson(src):src)}</pre>`;
 }).catch(e=>{if(text.isConnected)text.innerHTML=`<p class="sheet-help">Could not load the file: ${esc(e.message)}</p>`;});
}
const prettyJson=s=>{try{return JSON.stringify(JSON.parse(s),null,2);}catch{return s;}};
// A small CSV/TSV reader: quoted fields with doubled quotes; the first row is the header. Capped at 2,000 rows.
function tableHTML(src,sep){
 const rows=[];let row=[],field='',q=false;
 for(let i=0;i<src.length&&rows.length<2001;i++){const c=src[i];
  if(q){if(c==='"'){if(src[i+1]==='"'){field+='"';i++;}else q=false;}else field+=c;}
  else if(c==='"')q=true;else if(c===sep){row.push(field);field='';}else if(c==='\n'){row.push(field.replace(/\r$/,''));rows.push(row);row=[];field='';}else field+=c;}
 if(field||row.length){row.push(field);rows.push(row);}
 const [head,...body]=rows.filter(r=>r.length>1||r[0]);
 if(!head)return '<p class="sheet-help">Empty table.</p>';
 return `<div class="doc-table-wrap"><table class="doc-table"><thead><tr>${head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body.slice(0,2000).map(r=>`<tr>${head.map((_,i)=>`<td>${esc(r[i]??'')}</td>`).join('')}</tr>`).join('')}</tbody></table>${body.length>2000?'<p class="sheet-help">Showing the first 2,000 rows.</p>':''}</div>`;
}
/* ---------- sheets ---------- */
function documentOptions(id){
 const d=docById(id);if(!d)return;
 const here=docView==='documents/'+id,url=docCanCopy(d),shared=d.visibility!=='private';
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet document-options';
 sh.innerHTML=`<h2>File options</h2><p class="sheet-name">${esc(d.title)}</p><p class="sheet-help">${esc([KIND_WORD[d.kind],fmtSize(d.size),d.file].join(' · '))}</p>
  ${d.trashedAt?`<button class="opt" data-restore>${IC.up}<span>Restore<span class="sub">Back to the library; links stay off until you share it again</span></span></button><button class="opt doc-danger" data-destroy>${IC.x}<span>Delete forever<span class="sub">Deletes the file and its preview from the server now</span></span></button>`:
  optGroup('Open',[
   here?'':`<button class="opt" data-open>${IC.doc}<span>Open<span class="sub">${PANE?'In this pane':SOLO?'In this window':'As a tab, like a conversation'}</span></span></button>`,
   !here&&(PANE?typeof paneSay==='function':!SOLO&&isWide()&&typeof openBeside==='function')?`<button class="opt" data-beside>${IC.columns}<span>Open beside<span class="sub">${PANE?'In a new pane to the left of this one':'In a pane next to the current view'}</span></span></button>`:'',
   `<button class="opt" data-window>${IC.external}<span>Open in a new window<span class="sub">A browser tab or app window of its own</span></span></button>`,
   `<a class="opt" href="${esc(docRawUrl(d))}" target="_blank" rel="noopener noreferrer">${IC.globe}<span>Open in your viewer<span class="sub">The file itself, in the app your device uses for it</span></span></a>`,
   `<a class="opt" href="${esc(docRawUrl(d,true))}" download="${esc(d.file)}">${IC.down}<span>Download</span></a>`])
  +optGroup('Share',[
   url?`<button class="opt" data-copy-link>${IC.link}<span>Copy link<span class="sub">${d.visibility==='link'?'The unguessable address':'The public address'}</span></span></button>`:'',
   `<button class="opt" data-share>${IC.share}<span>${shared?'Sharing: '+esc(visLong[d.visibility]):'Share'}<span class="sub">${shared?'Change who can open it, set an expiry, or make it private':'Private now. Make a link, or give it a public address'}</span></span></button>`])
  +optGroup('Organize',[
   typeof projectsOn==='function'&&projectsOn()?`<button class="opt" data-project>${IC.folder}<span>${d.project?'Project: '+esc(docProjectName(d)):'Add to a project'}</span></button>`:'',
   `<button class="opt" data-rename>${IC.pen}<span>Rename</span></button>`,
   `<button class="opt" data-replaces>${IC.doc}<span>${d.replaces&&docById(d.replaces)&&!docById(d.replaces).trashedAt?'Replaces: '+esc(docById(d.replaces).title):'Newer version of…'}<span class="sub">${d.replacedBy?'A newer file replaces this one: '+esc(docById(d.replacedBy)?.title||''):'Pick the older file this one replaces; it folds under this one'}</span></span></button>`,
   `<button class="opt" data-working>${IC.task}<span>${d.working?'Working file: on':'Mark as a working file'}<span class="sub">${d.working?'Clean up suggests it once a later file is kept from the same work. Tap to turn off':'A still, a test or a draft made on the way to something else'}</span></span></button>`,
   `<button class="opt" data-trash>${IC.x}<span>Remove<span class="sub">To the trash for ${docsSnap?.limits?.trashDays||30} days; links stop working</span></span></button>`])}`;
 const close=()=>closeCurrentSheet?.();
 sh.querySelector('[data-open]')?.addEventListener('click',()=>{close();location.hash=viewHref('documents/'+id);});
 sh.querySelector('[data-beside]')?.addEventListener('click',()=>{close();if(PANE)paneSay('beside',{id:'documents/'+id});else openBeside('documents/'+id);});
 sh.querySelector('[data-window]')?.addEventListener('click',()=>{close();openInWindow('documents/'+id);});
 sh.querySelector('[data-restore]')?.addEventListener('click',()=>{close();docAct(id,{action:'restore'},'Restored');});
 sh.querySelector('[data-destroy]')?.addEventListener('click',()=>{close();confirmSheet('Delete this file forever?','It is deleted from the server now, with its preview, and the space is freed. This cannot be undone.','Delete forever',async()=>{const r=await docBulk('/documents/bulk',{action:'delete',ids:[id]},()=>'Deleted forever');if(r?.done.length&&docView==='documents/'+id)location.hash=viewHref('documents');});});
 sh.querySelector('[data-copy-link]')?.addEventListener('click',()=>{close();docCopyLink(d);});
 sh.querySelector('[data-share]')?.addEventListener('click',()=>{close();shareSheet(id);});
 sh.querySelector('[data-project]')?.addEventListener('click',()=>{close();docProjectSheet(id);});
 sh.querySelector('[data-rename]')?.addEventListener('click',()=>{close();textSheet('Rename file',d.title,200,title=>docAct(id,{title},'Renamed'));});
 sh.querySelector('[data-replaces]')?.addEventListener('click',()=>{close();docReplacesSheet(id);});
 sh.querySelector('[data-working]')?.addEventListener('click',()=>{close();docAct(id,{working:!d.working},d.working?'No longer a working file':'Marked as a working file');});
 sh.querySelector('[data-trash]')?.addEventListener('click',()=>{close();confirmSheet('Remove this file?',`It moves to the trash for ${docsSnap?.limits?.trashDays||30} days and any share or public link stops working. Restore it from the library's Trash.`,'Remove',async()=>{const r=await docAct(id,{action:'trash'},'Moved to the trash');if(r&&docView==='documents/'+id)location.hash=viewHref('documents');});});
 mountSheet(scrim,sh);
}
// 1.118 (PC-05): `fresh` is the token of a link this device has just made, or (Copy link, 1.124.10) of a kept link the server
// has just handed the owner: its address is shown with Copy. A link Pocket did not keep (made before links were kept) shows
// only that it is open and when it expires, with Make a new link (the old one stops) and Revoke link. `asked` says the kept
// address was already asked for, so the sheet does not ask again.
// 1.124.5: a change in the sheet repaints the file's tools and opens the sheet again, so the button that opened it is
// gone. `again` says so: the new sheet returns focus to the file's current Share button (or its row's options), and
// `focus` names the control inside the new sheet to land on.
const shareOpener=id=>document.querySelector('main [data-share]')||[...document.querySelectorAll(`[data-item="${CSS.escape(id)}"] button`)].at(-1)||undefined;
function shareSheet(id,fresh,{again=false,focus='',asked=false}={}){
 const d=docById(id);if(!d)return;
 if(d.visibility==='link'&&!fresh&&!asked&&d.share?.kept){docLinkToken(id,true).then(t=>shareSheet(id,t,{again,focus,asked:true}));return;}
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet share-sheet';
 const link=d.visibility==='link',made=link&&fresh?location.origin+'/share/'+fresh:'';
 const url=link?made:docShareUrl(d)||docAppUrl(d);
 const expires=d.share?.expiresAt?new Date(d.share.expiresAt).toLocaleString('en-US',{dateStyle:'medium',timeStyle:'short'}):'';
 const until=expires?'Expires '+expires+'.':'No expiry.';
 const note=d.visibility==='private'?'This address opens the file in Pocket Code after signing in. Choose Anyone with the link or Public to give it to someone else.'
  :link?(made?(d.share?.kept?`${until} Anyone who has this address can open the file. You can copy it again here later. A new link stops this one working.`
    :`${until} Copy it now: Pocket keeps only a fingerprint of the link, so it can’t show it again. A new link stops this one working.`)
   :d.share?.kept?`A link to this file is open. ${until} Its address could not be loaded just now; close this and try again.`
   :`A link to this file is open. ${until} Pocket keeps only a fingerprint of it, so it can’t show the address again. If you no longer have it, make a new link; the old one stops working.`)
  :'A fixed address by file name. Anyone who has it can open the file.';
 sh.innerHTML=`<h2>Share</h2><p class="sheet-name">${esc(d.title)}</p>
  <div role="radiogroup" aria-label="Who can open it">
  <button class="opt ${d.visibility==='private'?'sel':''}" role="radio" aria-checked="${d.visibility==='private'}" data-v="private"><span class="dot"></span><span>Private<span class="sub">Only after signing in to Pocket Code</span></span></button>
  <button class="opt ${link?'sel':''}" role="radio" aria-checked="${link}" data-v="link"><span class="dot"></span><span>Anyone with the link<span class="sub">An unguessable address; you can set an expiry or make a new link</span></span></button>
  <button class="opt ${d.visibility==='public'?'sel':''}" role="radio" aria-checked="${d.visibility==='public'}" data-v="public"><span class="dot"></span><span>Public<span class="sub">At a fixed address by file name, for anyone</span></span></button>
  </div>
  ${url?`<div class="share-url"><input readonly value="${esc(url)}" aria-label="${d.visibility==='private'?'Address in Pocket Code':'Share URL'}" id="share-url"><button class="chip" data-copy-share>${IC.copy}Copy</button></div>`:''}
  ${link?`<div class="share-controls"><label class="voice-field">Expires<select id="share-expiry"><option value="">Never</option><option value="7">In 7 days</option><option value="30">In 30 days</option></select></label><button class="chip" data-reshare>${IC.link}Make a new link</button><button class="chip" data-revoke>${IC.x}Revoke link</button></div>`:''}
  <p class="sheet-help share-note" role="status">${esc(note)}</p>`;
 const close=()=>closeCurrentSheet?.();
 bindRadioGroup(sh.querySelector('[role="radiogroup"]'));
 sh.querySelectorAll('[data-v]').forEach(b=>b.onclick=async()=>{if(b.dataset.v===d.visibility)return;close();const r=await docAct(id,{visibility:b.dataset.v},b.dataset.v==='private'?'Private now; links no longer work':b.dataset.v==='link'?'Link made':'Public now');if(r&&r.visibility!=='private')shareSheet(id,r.token,{again:true});else shareOpener(id)?.focus();});
 const input=sh.querySelector('#share-url');if(input){input.onfocus=()=>input.select();sh.querySelector('[data-copy-share]').onclick=e=>copyLink(url,e.currentTarget);}
 const expiry=sh.querySelector('#share-expiry');if(expiry){expiry.value=d.share?.expiresAt?(Math.abs(Date.parse(d.share.expiresAt)-Date.now()-7*86400000)<86400000?'7':'30'):'';expiry.onchange=async()=>{close();await docAct(id,{expiresAt:expiry.value?new Date(Date.now()+Number(expiry.value)*86400000).toISOString():null},'Expiry set');shareSheet(id,fresh,{again:true,focus:'#share-expiry'});};}
 sh.querySelector('[data-reshare]')?.addEventListener('click',async()=>{close();const r=await docAct(id,{action:'reshare'},'New link made; the old one no longer works');if(r)shareSheet(id,r.token,{again:true});else shareOpener(id)?.focus();});
 sh.querySelector('[data-revoke]')?.addEventListener('click',async()=>{close();await docAct(id,{visibility:'private'},'Link revoked; it no longer works');shareOpener(id)?.focus();});
 if(again){mountSheet(scrim,sh,shareOpener(id));if(focus)sh.querySelector(focus)?.focus();}else mountSheet(scrim,sh);
}
function docProjectSheet(id){
 const d=docById(id);if(!d||typeof boardSnap==='undefined')return;
 const go=()=>{const rows=[['','No project','Keep it unattached'],...boardSnap.projects.filter(p=>p.status!=='done').map(p=>[p.id,p.name,p.next||p.summary||''])];
  if(d.project)rows.splice(1,0,['__open','Open the project '+(projectById(d.project)?.name||d.project),'']);
  sheet('Project for this file',rows,d.project||'',v=>{if(v==='__open')return void(location.hash=viewHref('projects/'+d.project));if(v===(d.project||''))return;docAct(id,{project:v},v?'Added to '+(projectById(v)?.name||v):'Removed from the project');});};
 if(boardSnap)go();else loadBoard().then(go).catch(()=>toast('Projects could not load.'));
}
// The older file this one replaces: the same kind, newest first, the same conversation's files ahead of the rest.
function docReplacesSheet(id){
 const d=docById(id);if(!d||!docsSnap)return;
 const others=docsSnap.documents.filter(x=>x.id!==id&&x.kind===d.kind).sort((a,b)=>(Number(Boolean(d.session)&&b.session===d.session)-Number(Boolean(d.session)&&a.session===d.session))||Date.parse(b.added)-Date.parse(a.added));
 const rows=[['','Nothing','It is not a newer version of another file'],...others.map(x=>[x.id,x.title,[docWhere(x),rel(Date.parse(x.added))].filter(Boolean).join(' · ')])];
 sheet('This file replaces',rows,d.replaces||'',async v=>{if(v===(d.replaces||''))return;if(await docAct(id,{replaces:v},v?'Stacked over the older version':'No longer a newer version'))loadDocs(true).then(()=>{paintDocumentsView();paintRailDocuments();}).catch(()=>{});},{search:others.length>8?'files':'',note:'The older file folds under this one in the library, and Clean up offers to remove it.'});
}
/* ---------- Clean up: what could go, by reason; the owner unticks what to keep and the rest moves to the trash ---------- */
const CLEAN_REASONS={replaced:['Replaced by a newer version','A newer file was kept as its replacement.'],version:['Older versions, by their titles','The same title with a lower version number, or the same title kept earlier.'],working:['Working files with a later result','Stills, tests and drafts, with a later file kept from the same work.'],expired:['Automatic reports past their days','Kept for a set number of days, which have passed.'],unused:['Not opened or changed lately','Nothing else says these are finished with, so none is ticked.'],shared:['Shared, and look finished with','A reason above fits these, but each has a link or a public address, so none is ticked. Ticking one ends its sharing: the link stops working for good when the file moves to the trash.']};
const CLEAN_WHY={replaced:'Replaced by a newer version',version:'An older version by its title',working:'A working file with a later result',expired:'An automatic report past its days'};
const CLEAN_DAYS=[[0,'Off'],[3,'3 days'],[7,'7 days'],[30,'30 days'],[90,'90 days']];
// A shared file a reason fits is put to the owner in a group of its own, never ticked for them: removing it ends its link,
// and that is theirs to choose. The shared files only "not opened lately" fits are counted and left out, since a shared
// file sitting unopened is what sharing looks like.
// A private file with a share request waiting for the owner's answer is left out the same way, until they have answered.
const cleanupShared=held=>held.filter(f=>f.reason!=='unused'&&f.visibility!=='private');
function cleanupHeldHTML(held){
 const asked=held.filter(f=>f.visibility==='private').length,quiet=held.length-asked-cleanupShared(held).length;
 return (quiet?`<p class="sheet-help cleanup-held">Left out: ${nFiles(quiet)} you have shared and not opened lately. Make a file private first if you want it removed.</p>`:'')
  +(asked?`<p class="sheet-help cleanup-held">Left out: ${nFiles(asked)} with a share request waiting for your answer.</p>`:'');
}
async function cleanupSheet(){
 const scrim=document.createElement('div');scrim.className='scrim';const sh=document.createElement('div');sh.className='sheet cleanup-sheet';
 let days=Number(readLocal('pc-documents-cleanup-days',0))||0,snap=null,picked=new Set();
 sh.innerHTML=`<h2>Clean up files</h2><p class="sheet-help">Files that look finished with. Untick any you want to keep; the rest move to the trash, where they stay for ${docsSnap?.limits?.trashDays||30} days. A file you have shared is never ticked for you.</p>
  <label class="voice-field cleanup-days">Also list files not opened in<select id="cleanup-days">${CLEAN_DAYS.map(([v,l])=>`<option value="${v}" ${v===days?'selected':''}>${l}</option>`).join('')}</select></label>
  <div id="cleanup-body"><p class="sheet-help" role="status">Looking…</p></div>
  <div class="doc-selectbar cleanup-bar" role="group" aria-label="Files to remove"><span class="doc-selectcount" role="status"></span><span class="doc-selectactions"><button class="chip" id="cleanup-go" disabled>${IC.x}Move to the trash</button></span></div>`;
 const body=sh.querySelector('#cleanup-body'),go=sh.querySelector('#cleanup-go'),count=sh.querySelector('.doc-selectcount');
 const all=()=>snap?snap.groups.flatMap(g=>g.files):[];
 const bar=()=>{const rows=all().filter(f=>picked.has(f.id)),size=rows.reduce((a,f)=>a+f.size,0),links=rows.filter(f=>f.visibility!=='private').length;count.textContent=rows.length?`${nFiles(rows.length)} ticked · ${fmtSize(size)}${links?` · ${links} shared`:''}`:all().length?'Tick the files to remove':'';go.disabled=!rows.length;go.classList.toggle('doc-danger',links>0);go.innerHTML=IC.x+(rows.length?`${links?`Unshare ${links} and move`:'Move'} ${rows.length} to the trash`:'Move to the trash');
  sh.querySelectorAll('[data-clean-group]').forEach(b=>{const g=snap.groups.find(x=>x.reason===b.dataset.cleanGroup),n=g.files.filter(f=>picked.has(f.id)).length;b.checked=n===g.files.length;b.indeterminate=n>0&&n<g.files.length;});};
 const why=f=>f.visibility!=='private'?`${visLong[f.visibility]} · ${CLEAN_WHY[f.reason]||''}${f.byTitle?' ('+f.byTitle+')':''}`:f.reason==='unused'?'Last used '+rel(Date.parse(f.last)):f.reason==='expired'?'Kept until '+new Date(f.keepUntil).toLocaleDateString('en-US',{dateStyle:'medium'}):f.byTitle?'Newer: '+f.byTitle:'';
 const paint=()=>{
  body.innerHTML=(snap.groups.length?'':`<p class="sheet-help project-empty">Nothing to clean up${days?'':'. Choose a number of days above to list files you have not opened'}.</p>`)+snap.groups.map(g=>`<section class="cleanup-group"><h3><label><input type="checkbox" class="doc-pick-box" data-clean-group="${esc(g.reason)}"><span class="cleanup-head"><span>${esc(CLEAN_REASONS[g.reason]?.[0]||g.reason)}</span> <span class="cleanup-n">${g.files.length} · ${esc(fmtSize(g.files.reduce((a,f)=>a+f.size,0)))}</span></span></label></h3><p class="sheet-help">${esc(CLEAN_REASONS[g.reason]?.[1]||'')}</p>
   ${g.files.map(f=>`<label class="cleanup-row"><input type="checkbox" class="doc-pick-box" data-clean="${esc(f.id)}" ${picked.has(f.id)?'checked':''}><span class="body"><span class="title"><span class="doc-kind">${KIND_WORD[f.kind]||'FILE'}</span>${esc(f.title)}</span><span class="meta">${esc([fmtSize(f.size),'added '+rel(Date.parse(f.added)),why(f)].filter(Boolean).join(' · '))}</span></span></label>`).join('')}</section>`).join('')
   +cleanupHeldHTML(snap.held);
  body.querySelectorAll('[data-clean]').forEach(b=>b.onchange=()=>{b.checked?picked.add(b.dataset.clean):picked.delete(b.dataset.clean);bar();});
  body.querySelectorAll('[data-clean-group]').forEach(b=>b.onchange=()=>{snap.groups.find(g=>g.reason===b.dataset.cleanGroup).files.forEach(f=>b.checked?picked.add(f.id):picked.delete(f.id));body.querySelectorAll('[data-clean]').forEach(x=>{x.checked=picked.has(x.dataset.clean);});bar();});
  bar();
 };
 // Every reason but "not opened lately" starts ticked; a change of days keeps what the owner has already unticked.
 const load=async()=>{
  const before=new Set(all().map(f=>f.id)),was=picked;
  try{snap=await api('/documents/cleanup?days='+days);}catch(e){snap=null;picked=new Set();body.innerHTML=`<p class="sheet-help" role="alert">The list could not load${e.message?': '+esc(e.message):''}. Close this and open Clean up again.</p>`;bar();return;} // nothing stays ticked behind a list that is not shown
  const shared=cleanupShared(snap.held);if(shared.length)snap.groups.push({reason:'shared',files:shared});
  picked=new Set(all().filter(f=>before.has(f.id)?was.has(f.id):f.reason!=='unused'&&f.visibility==='private'&&!shared.includes(f)).map(f=>f.id));
  if(sh.isConnected)paint();
 };
 sh.querySelector('#cleanup-days').onchange=e=>{days=Number(e.target.value)||0;writeLocal('pc-documents-cleanup-days',days);load();};
 // Shared files among the ticked are asked about once more, by name: a link that stops cannot be brought back.
 go.onclick=()=>{const rows=all().filter(f=>picked.has(f.id)),ids=rows.map(f=>f.id),links=rows.filter(f=>f.visibility!=='private');if(!ids.length)return;
  const run=async()=>{go.disabled=true;const r=await docBulk('/documents/bulk',{action:'trash',ids},k=>`Moved ${nFiles(k)} to the trash`);
   if(!r){if(go.isConnected)go.disabled=false;return;}
   if(sh.isConnected)closeCurrentSheet?.();loadDocs(true).then(()=>{paintDocumentsView();paintRailDocuments();}).catch(()=>{});};
  if(!links.length)return run();
  confirmSheet(`Unshare and remove ${nFiles(links.length)}?`,`${links.map(f=>f.title).join('; ')}. ${links.length===1?'Its link stops':'Their links stop'} working at once and cannot be brought back; a restored file comes back private. ${ids.length>links.length?`${nFiles(ids.length-links.length)} that ${ids.length-links.length===1?'is':'are'} not shared ${ids.length-links.length===1?'moves':'move'} to the trash with ${links.length===1?'it':'them'}.`:''}`,`Unshare and move ${ids.length} to the trash`,run);};
 mountSheet(scrim,sh);
 load();
}
/* ---------- from a session: Keep as document ---------- */
async function keepResult(sessionId,target,button){
 if(button)button.disabled=true;
 try{
  const project=typeof boardSnap!=='undefined'&&boardSnap?boardSnap.projects.find(p=>p.status!=='done'&&p.sessions.includes(sessionId))?.id||'':'';
  const d=await api('/documents/keep',{method:'POST',body:JSON.stringify({session:sessionId,path:target,project})});
  mergeDoc(d);toast('Kept in Files: '+d.title);
  if(button){button.textContent='Kept · Open';button.disabled=false;delete button.dataset.keep;button.dataset.kept=d.id;button.onclick=()=>{closeCurrentSheet?.();location.hash=viewHref('documents/'+d.id);};}
 }catch(e){toast(e.message||'Could not keep the file');if(button)button.disabled=false;}
}
const keepableResult=r=>r.kind==='file'&&/\.(html?|pdf|md|txt|png|jpe?g|gif|webp|csv|tsv|json|docx|xlsx|pptx|mp4)$/i.test(r.target);
/* ---------- project card section, rail, home ---------- */
function projectDocumentsHTML(projectId){
 if(!documentsOn())return '';
 const rows=docsSnap?docsSnap.documents.filter(d=>d.project===projectId):null;
 return `<section class="project-documents"><h2>Files <span>${rows?rows.length||'':''}</span></h2>
  ${!rows?'<p class="project-empty">Loading…</p>':rows.length?rows.slice(0,8).map(d=>`<div class="session-item linked-session document-item" data-item="${esc(d.id)}"><a class="row" href="${viewHref('documents/'+d.id)}" data-document="${esc(d.id)}"><span class="body"><span class="title"><span class="doc-kind">${KIND_WORD[d.kind]||'FILE'}</span>${esc(d.title)}</span><span class="meta">${esc(rel(Date.parse(d.added)))} · ${visWord[d.visibility]}</span></span></a><button class="session-more icon" data-document-more="${esc(d.id)}" aria-label="Options for ${esc(d.title)}">${IC.more}</button></div>`).join('')+(rows.length>8?`<a class="rail-done-link" href="${viewHref('documents')}" data-project-docs="${esc(projectId)}">All ${rows.length} files</a>`:'')
  :'<p class="project-empty">No files yet. Keep one from a conversation\'s Results, or an agent keeps one with <code>pocket-docs add --project '+esc(projectId)+'</code>.</p>'}</section>`;
}
function bindProjectDocuments(main,projectId){
 if(!documentsOn())return;
 bindDocRows(main.querySelector('.project-documents')||main);
 main.querySelectorAll('[data-project-docs]').forEach(a=>a.onclick=()=>{docFilterProject=a.dataset.projectDocs;});
 if(!docsSnap||Date.now()-docsAt>4000)loadDocs(true).then(()=>{if(typeof paintProjectsView==='function')paintProjectsView();}).catch(()=>{}); // a card's files catch up with the library, not only on first load
}
function railDocumentsHTML(){
 if(!docsSnap)return '<p class="sheet-help">Loading files…</p>';
 const q=railDocQuery.trim().toLowerCase();
 const rows=docRailRows(q);
 return `<div class="rail-projects rail-documents"><div class="rail-project-actions"><button class="chip" id="rail-doc-upload">${IC.up}Upload</button><span class="rail-open-library"><button class="chip desk" data-open-library="beside" aria-label="Open the file library in split view" title="Open the file library in split view">${IC.columns}Split</button><a class="chip" href="${viewHref('documents')}" data-open-library="tab" aria-label="Open the file library in a tab" title="Open the file library in a tab">${IC.tab}Tab</a></span><input type="file" id="rail-doc-file" multiple hidden></div>
  <div class="session-search rail-doc-search">${IC.search}<input type="search" id="rail-doc-query" placeholder="Search files" aria-label="Search files" value="${esc(railDocQuery)}" autocomplete="off"></div>
  ${docRequests().length?`<section class="vault-requests" aria-label="Requests waiting">${docRequests().map(r=>docRequestHTML(r,'rail')).join('')}</section>`:''}
  <div id="rail-doc-list">${railDocListHTML(rows,q)}</div></div>`;
}
// 1.35: the library opens where the button says, not where a setting decides: a tab here, or a pane in split view.
function openLibrary(where){
 if(where==='beside'&&!PANE&&!SOLO&&isWide()&&typeof openBeside==='function'){
  if(currentView()==='documents')return toast('The file library is already open.');
  return openBeside('documents');
 }
 location.hash=viewHref('documents');
}
const docRailRows=q=>(q?docsSnap.documents.filter(d=>docSearchText(d).includes(q)):docsSnap.documents.filter(d=>!d.replacedBy)).slice(0,q?40:20);
const railDocListHTML=(rows,q)=>rows.length?rows.map(docRowHTML).join(''):`<p class="sheet-help">${q?'No files match.':'No files yet.'}</p>`;
function paintRailDocuments(){
 const el=document.getElementById('rail');if(!el||railView()!=='documents')return;
 const typing=document.activeElement?.id==='rail-doc-query';
 if(typing){const list=el.querySelector('#rail-doc-list');if(list){const q=railDocQuery.trim().toLowerCase();list.innerHTML=railDocListHTML(docRailRows(q),q);bindDocRows(list);}return;}
 el.innerHTML=railDocumentsHTML();
 el.querySelector('#rail-doc-upload')?.addEventListener('click',()=>el.querySelector('#rail-doc-file').click());
 el.querySelector('#rail-doc-file')?.addEventListener('change',e=>uploadDocuments([...e.target.files]).then(paintRailDocuments));
 el.querySelectorAll('[data-open-library]').forEach(b=>b.onclick=e=>{if(b.dataset.openLibrary==='beside'||plainClick(e)){e.preventDefault();openLibrary(b.dataset.openLibrary);}});
 el.querySelector('#rail-doc-query')?.addEventListener('input',e=>{railDocQuery=e.target.value;clearTimeout(docPaintT);docPaintT=setTimeout(paintRailDocuments,120);});
 bindDocRows(el);bindDocRequests(el);
 if(!docsSnap||Date.now()-docsAt>4000)loadDocs(true).then(paintRailDocuments).catch(()=>{const r=document.getElementById('rail');if(!docsSnap&&r&&railView()==='documents')r.innerHTML='<p class="sheet-help">Documents could not load.</p>';});
}
matchMedia('(min-width: 700px)').addEventListener('change',()=>{if(docView==='documents')paintDocumentsView();}); // a window dragged across the grid's width repaints
function docsTick(){if(!documentsOn()||document.visibilityState!=='visible'||!(docView||railView()==='documents'||boardView?.startsWith('projects/')))return;loadDocs(true).then(()=>{paintDocumentsView();paintRailDocuments();if(boardView?.startsWith('projects/')&&typeof paintProjectsView==='function')paintProjectsView();}).catch(()=>{});}
setInterval(docsTick,30000);onListsStale(docsTick);
