/* Links (1.54): a link in a conversation to one of this Pocket's own things opens the way files do (Settings → Features → Files →
   Open files and links): as a tab, beside the conversation in a split pane, or in a new browser window. A Pocket
   address (#/documents/…, #/projects/…, a session) opens that view; a public link to one of your own files opens
   the file, and a share link opens in a new browser tab (1.160.3); an image or file served by this Pocket shows in a small link view (#/link/<address>). A
   download stays a download, and a link to an outside website is left to the browser, as before (1.54.1: the owner —
   "I really only meant for links that are to our own internal documents"). */
let linkView=null;
const linkLabels=new Map(); // address → the text it was clicked by, for the tab title (this window only)
const LINK_ID_RE=/^link\/([A-Za-z0-9%._~!*'()-]{1,2000})$/;
const linkViewId=url=>'link/'+encodeURIComponent(url);
const linkImageUrl=u=>/\.(png|jpe?g|gif|webp)$/i.test(u.searchParams.get('path')||u.pathname);
// The view only ever shows an address of this Pocket; anything else is not a view.
function linkViewUrl(id){
 const m=LINK_ID_RE.exec(id||'');if(!m)return null;
 let u;try{u=new URL(decodeURIComponent(m[1]),location.origin);}catch{return null;}
 return ['http:','https:'].includes(u.protocol)&&u.origin===location.origin&&!u.username&&!u.password?u:null;
}
function linkViewTitle(id){
 const u=linkViewUrl(id);if(!u)return 'Link';
 const label=linkLabels.get(u.href);if(label)return label;
 const p=u.searchParams.get('path')||'';let name='';try{name=decodeURIComponent((p||u.pathname).split('/').filter(Boolean).pop()||'');}catch{}
 return name||u.hostname;
}
// Shared by Markdown and the click handler. Only name views the router knows.
// Never manufacture a #/link/ iframe, an API path or an action from a fragment.
function pocketRoute(hash){
 if(!hash.startsWith('#/')||hash.includes('#',1))return null;
 const path=hash.slice(2).split('?')[0], query=hash.slice(2+path.length);
 try{
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(decodeURIComponent(hash)))return null;
  if(path.startsWith('chat/')){
   const id=decodeURIComponent(path.slice(5));
   if(/^(?:(?:cx:|agy:)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|acp:ses_[0-9A-Za-z-]{1,64})$/.test(id))return {id,query};
   return /^chat\/draft-[0-9a-f]{24}$/.test(path)&&!query?{direct:true}:null;
  }
 }catch{return null;}
 const focus=vaultFocusOf(hash);
 if(focus)return {focus};
 if(/^agents(?:\/[a-z0-9-]{1,80})?$/.test(path)&&query){
  if(hash.length>4000)return null;
  const args=new URLSearchParams(query);
  if(args.get('assign')==='1')return {draft:{...Object.fromEntries(args),agent:args.get('agent')||path.split('/')[1]}};
  return {direct:true};
 }
 if(isViewId(path)&&!path.startsWith('link/'))return {id:path,query};
 if(!query&&/^(?:|new|all|start\/[0-9a-f]{12})$/.test(path))return {direct:true};
 if(/^settings\/(?:display|conversations|notifications|voice|accounts|agents|features|unattended|usage|help|f-(?:projects|files|tasks|vault|checkbacks|jobs|answers|router|bridge)|jobs\/request\/[\w-]{1,100})$/.test(path))return {direct:true};
 if(/^voice-approval\/[a-f0-9]{32}$/.test(path))return {direct:true};
 if(!query&&/^email-review\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(path))return {browser:true};
 return null;
}
// Open a session or view id the way the setting says. Unlike openViewPreferred, "tab" is done here too: the
// clicked link's own address (an absolute URL with target=_blank) is not the view's route.
function openIdPreferred(id,prefKey,query=''){
 const pref=readLocal(prefKey,'tab'),here=id===chatId||id===currentView();
 if(pref==='window')return openInWindow(id,query);
 if(pref==='beside'&&!here){
  if(PANE&&typeof paneSay==='function')return paneSay('beside',{id,query});
  if(!SOLO&&isWide()&&typeof openBeside==='function')return openBeside(id,undefined,query);
 }
 if(!here||query)location.hash=tabHref(id)+query;
}
// A public link of one of your own files is that file. 1.118 (PC-05): a share link is no longer matched, since the library
// keeps only a hash of its address; it opens as the link it is.
async function resolveSharedLink(u){
 try{const s=await loadDocs();return (s?.documents||[]).find(d=>d.url&&d.url===u.pathname)?.id||null;}catch{return null;}
}
// A plain click on a link in a conversation. Returns true when the click was handled here; false leaves it to
// the browser (the link's own target opens a new tab).
function openLinkPreferred(a,e){
 if(!plainClick(e))return false;
 let u;try{u=new URL(a.href,location.href);}catch{return false;}
 if(!['http:','https:'].includes(u.protocol)||u.origin!==location.origin)return false; // an outside website is the browser's
 if(u.pathname.startsWith('/intake/'))return false; // a Vault intake page refuses to be framed (X-Frame-Options: DENY), so the link view would show it blank: it is the browser's too
 if(['/','/index.html'].includes(u.pathname)&&u.hash.startsWith('#/')){
  const route=pocketRoute(u.hash);
  if(!route||route.browser)return false;
  e.preventDefault();
  if(route.draft&&specialistsOn()){
   openAgentAssignment(route.draft,chatId||route.draft.source,a).catch(error=>toast(error.message));
  }else if(route.focus)openVaultLink(route.focus);
  else if(route.id)openIdPreferred(route.id,route.id.startsWith('projects')?'pc-projects-open':'pc-documents-open',route.query);
  else location.hash=u.hash; // Direct routes, including Start, still require the owner's next step.
  return true;
 }
 if(/^\/api\/session\/[^/]+\/artifact$/.test(u.pathname)&&u.searchParams.get('inline')!=='1'||u.searchParams.get('download')==='1')return false; // a download stays a download (1.61: an inline view of a file opens like any link)
 const pref=readLocal('pc-documents-open','tab');
 if(pref==='window')return false;                                   // the link's own target already opens the browser's window
 // 1.160.3: a share link is the browser's, like an intake link. Its page refuses to be framed (frame-ancestors 'none'),
 // so the link view showed a refused-to-connect page, and it never matches one of your files (the library keeps only a
 // hash of its address). A new tab also shows what the person you send it to will see.
 if(/^\/share\/[^/]+$/.test(u.pathname))return false;
 if(/^\/files\/[^/]+$/.test(u.pathname)&&typeof documentsOn==='function'&&documentsOn()){
  e.preventDefault();
  // A public link to one of your files opens that file; any other refuses to be framed too, so it opens in a new tab.
  resolveSharedLink(u).then(id=>{if(id)openIdPreferred('documents/'+id,'pc-documents-open');else window.open(u.href,'_blank','noopener');});
  return true;
 }
 const id=linkViewId(u.href);if(!LINK_ID_RE.test(id))return false;   // too long an address to be a view
 const label=(a.textContent||'').trim().replace(/\s+/g,' ').slice(0,80);if(label)linkLabels.set(u.href,label);
 e.preventDefault();
 if(pref==='beside'&&id!==currentView()){
  if(PANE&&typeof paneSay==='function')return paneSay('beside',{id}),true;
  if(!SOLO&&isWide()&&typeof openBeside==='function')return openBeside(id),true;
 }
 if(id!==currentView())location.hash=tabHref(id);
 return true;
}
document.addEventListener('click',e=>{
 const a=e.target.closest?.('#msgs a[href], .side-msgs .m-asst a[href], .agent-activity .m-asst a[href], .doc-md a[href], .result-row > a[href]');
 if(!a||e.defaultPrevented||a.closest('.choices, .away-card'))return;
 openLinkPreferred(a,e);
});

/* ---------- the view: an image or file served by this Pocket ---------- */
const linkToolsHTML=u=>`<div class="doc-tools"><a class="chip" href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${IC.globe}Open in browser</a><button class="chip" data-copy-link>${IC.link}Copy link</button></div>`;
function linkBodyHTML(u,title){
 if(linkImageUrl(u))return `<div class="doc-media-wrap"><img class="doc-media" src="${esc(u.href)}" alt="${esc(title)}"></div>`;
 return `<iframe class="doc-frame link-frame" src="${esc(u.href)}" title="${esc(title)}" referrerpolicy="no-referrer" sandbox="allow-scripts allow-popups allow-downloads allow-forms"></iframe>`; // the file viewer's sandbox
}
async function renderLink(view){
 Voice.onLeave?.();
 linkView=view;
 const u=linkViewUrl(view),title=linkViewTitle(view);
 const col=`<header class="bar">
   ${PANE?`<button class="icon" id="pane-main" aria-label="Make this the main view">${IC.swap}</button>`:SOLO?'':`<button class="icon" id="back" aria-label="Back">${IC.back}</button><button class="icon desk" id="railtog" aria-label="Show or hide the conversation list">${IC.panel}</button>`}
   <h1><span class="one" id="ltitle">${esc(title)}</span><span class="tag" id="ltag">${u?'From this Pocket':'Link'}</span></h1>
   ${SOLO?'':`<button class="icon" id="lwin" aria-label="Open in a new window" title="Open in a new window">${IC.external}</button>`}
   ${PANE||SOLO?'':`<button class="icon desk" id="splitb" aria-label="Split view">${IC.columns}</button>`}
   ${PANE?`<button class="icon" id="pane-close" aria-label="Close this pane">${IC.x}</button>`:''}
  </header>
  <main class="scroll documents-view link-view" id="link-main" data-kind="doc" tabindex="-1"></main>`;
 app.innerHTML=withShell(col);
 wireShell();
 if(PANE){$('#pane-main').onclick=()=>paneSay('main',{view});$('#pane-close').onclick=()=>paneSay('close');}
 else if(!SOLO){bindViewBack($('#back'),view);$('#splitb').onclick=chooseBeside;}
 $('#lwin')?.addEventListener('click',()=>openInWindow(view));
 const tog=$('#railtog');if(tog)tog.onclick=()=>{localStorage.setItem('pc-rail',railOpen()?'closed':'open');route();};
 if(typeof refreshSessions==='function')refreshSessions().catch(()=>{}); // the rail's session list
 const main=$('#link-main');
 if(!u){main.innerHTML='<p class="sheet-help doc-note">That link cannot be opened here. Links to outside websites open in your browser.</p>';return;}
 main.innerHTML=linkToolsHTML(u)+linkBodyHTML(u,title);
 main.querySelector('[data-copy-link]').onclick=e=>copyLink(u.href,e.currentTarget);
 if(PANE)paneSay('route',{id:view,title});else if(SOLO)document.title=title+' · '+appName();else rememberOpenView(view,title);
}
