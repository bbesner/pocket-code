/* Updates: a quiet persistent notice, then an explicit review. CLIs upgrade from here. Pocket Code is announced only
   where the person who runs the server installs it; where the owner installs it (1.123) it is chosen with the CLIs and
   goes last (1.180). Operate; existing Pocket tokens. */
let cliUpdateState=null, cliUpdatePolling=false;
const listNames=a=>a.length>1?a.slice(0,-1).join(', ')+' and '+a.at(-1):a[0]||'';
const replies=n=>`${n} repl${n===1?'y':'ies'}`;
// 1.180: one amber mark for anything in Updates that still needs the owner. Always words, never colour alone.
const updateBadge=(on,text='Update available')=>on?` <span class="update-badge">${text}</span>`:'';
const cliUpdateNotice=document.createElement('button');
cliUpdateNotice.type='button';cliUpdateNotice.className='cli-update-notice';cliUpdateNotice.hidden=true;
cliUpdateNotice.onclick=()=>openCliUpdates();
function paintCliUpdateNotice(){
  const s=cliUpdateState, available=s?.providers?.filter(p=>p.available)||[];
  const older=s?.providers?.reduce((n,p)=>n+(p.olderSessions||0),0)||0;
  const failed=s?.job&&['failed','interrupted'].includes(s.job.phase);
  let acknowledged='';try{acknowledged=localStorage.getItem('pc-cli-update-seen')||'';}catch{}
  const completed=s?.job?.phase==='complete'&&s.job.id!==acknowledged;
  const chromeDevices=s?.chrome?.devices.filter(d=>d.available)||[];
  const chromeOnly=chromeDevices.length && !s?.pocket?.available && !available.length;
  const chromeWhere=chromeDevices.length===1?chromeDevices[0].name:chromeDevices.length+' browsers';
  const names=[...(s?.pocket?.available?['Pocket Code']:[]),...available.map(p=>p.name),...(chromeDevices.length?['Pocket for Chrome']:[])];
  const listed=listNames(names);
  // 1.180: a Pocket Code update that is waiting, running, or that stopped while it waited, is said here too.
  const self=s?.pocket?.self;
  const pocketNow=self?.job?.running?'Pocket Code is updating. View progress':self?.pending?'Pocket Code is waiting to update. View progress':self?.stopped?'Pocket Code was not updated. View details':'';
  const text=completed?'CLI upgrade complete. View results':s?.job?.running?'CLI upgrade in progress. View progress':failed?'CLI upgrade needs attention. View details':pocketNow?pocketNow:older?`${older} conversation${older===1?'':'s'} still using an older CLI. Review`:chromeOnly?`Pocket for Chrome update available on ${chromeWhere}. Review`:names.length?`${listed} update${names.length>1?'s':''} available. Review`:'';
  cliUpdateNotice.classList.toggle('routine-update', !failed && !s?.job?.running && !pocketNow);
  cliUpdateNotice.textContent=text;cliUpdateNotice.hidden=!text;
  if(text&&!cliUpdateNotice.isConnected&&app?.isConnected)app.prepend(cliUpdateNotice);
}
new MutationObserver(paintCliUpdateNotice).observe(app,{childList:true});
async function pollCliUpdates(){
  if(cliUpdatePolling||document.visibilityState==='hidden')return;
  cliUpdatePolling=true;
  try{const r=await fetch('/api/cli-updates',{cache:'no-store',signal:AbortSignal.timeout(10000)});if(r.status===401){cliUpdateState=null;paintCliUpdateNotice();return;}if(r.ok){const s=await r.json();if(Array.isArray(s.providers)){cliUpdateState=s;paintCliUpdateNotice();}}}catch{}finally{cliUpdatePolling=false;}
}
setTimeout(pollCliUpdates,5000);setInterval(pollCliUpdates,60000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')pollCliUpdates();});
// 1.123: one line for a Pocket Code update this install runs on itself.
function pocketPhase(j,installed){
  const to=j.to||'the release';
  const t={queued:'Preparing the update…',checking:'Checking the Pocket Code folder…','backing-up':'Backing up Pocket’s data…',installing:`Installing ${to}…`,waiting:`${to} is installed. Waiting for ${j.busy?replies(j.busy):'replies'} to finish before Pocket restarts.`,restarting:'Restarting Pocket. This page reconnects by itself.','rolling-back':`${to} did not start. Going back to ${j.from}…`,
    complete:installed===j.to?`Updated to ${to}.`:`Updated to ${to}. Reload Pocket to use it.`,failed:j.error||'The update did not finish.',interrupted:j.error||'The update stopped without finishing.'};
  return t[j.phase]||j.phase;
}
// 1.180: the update's own steps while it runs, the current one marked. They are the script's phases, not an estimate.
const POCKET_STEPS=[['Check',['queued','checking']],['Back up',['backing-up']],['Install',['installing']],['Restart',['waiting','restarting']]];
function pocketSteps(j){
  const at=POCKET_STEPS.findIndex(([,phases])=>phases.includes(j.phase));
  if(!j.running||at<0)return '';
  return `<ol class="update-steps" aria-label="Update steps">${POCKET_STEPS.map(([name],i)=>i<at?`<li class="done">${IC.tick}<span>${name}</span><span class="vh"> done</span></li>`
    :i===at?`<li class="now" aria-current="step"><span class="ember${j.phase==='waiting'?' dim':''}"></span><span>${name}</span></li>`:`<li><span>${name}</span></li>`).join('')}</ol>`;
}
// 1.180: what is still to do, for the line that stays above the buttons. Nothing is claimed after a check that failed.
function updatesLeft(s){
  const self=s.pocket?.self,inJob=new Set(s.job?.running?(s.job.selections||[]).map(x=>x.key):[]);
  const names=s.providers.filter(p=>p.available&&!inJob.has(p.key)).map(p=>p.name);
  if(s.pocket?.available&&!self?.job?.running&&!self?.pending)names.push(self?.enabled?'Pocket Code':'Pocket Code (installed from the server)');
  const chrome=s.chrome?.devices?.filter(d=>d.available)||[];
  if(chrome.length)names.push('Pocket for Chrome');
  const older=s.providers.reduce((n,p)=>n+(p.olderSessions||0),0),out=[];
  if(names.length)out.push(`Still to update: ${listNames(names)}.`);
  if(older)out.push(`${older} conversation${older===1?' is':'s are'} still on an earlier CLI.`);
  const working=s.job?.running||self?.job?.running||self?.pending||s.checking;
  const done=!out.length&&!working&&!!s.checkedAt&&!s.checkError&&!s.pocket?.error&&(s.enabled||s.pocket?.enabled);
  return {text:done?'Nothing left to do. Everything here is up to date.':out.join(' '),done};
}
// 1.164: the last check can be older than the version installed since, so an earlier release is never shown as available.
// 1.181: what the last checks found, in one place for the sheet and for About & updates.
const updateNames=s=>[...(s?.pocket?.available?[`Pocket Code ${s.pocket.latest}`]:[]),...(s?.providers||[]).filter(p=>p.available).map(p=>`${p.name} ${p.latest}`),
  ...(s?.chrome?.devices?.some(d=>d.available)?['Pocket for Chrome']:[])];
const lastUpdateCheck=s=>Math.max(s?.checkedAt||0,s?.pocket?.checkedAt||0)||null;
const updateSchedule=s=>{const daily=`daily at 4:00 a.m. (${s.timeZone})`,every=`every ${s.pocketHours||2} hours`;
  return s.pocket?.enabled&&s.enabled?`Checks for Pocket Code ${every}, and for the CLIs ${daily}.`:s.pocket?.enabled?`Checks for Pocket Code ${every}.`:s.enabled?`Checks for the CLIs ${daily}.`:'Update checks are disabled on this server.';};
const versionsLine=p=>{const past=p.installed&&p.latest&&p.latest.localeCompare(p.installed,'en',{numeric:true})<0;
  return `<p>Installed: <b>${esc(p.installed||'Unavailable')}</b>${past?'':` · Available: <b>${esc(p.latest||'Not checked')}</b>`}</p>`;};
let pocketRestart=false;
async function openCliUpdates(){
  const scrim=document.createElement('div');scrim.className='scrim';
  const sh=document.createElement('div');sh.className='sheet cli-updates-sheet';
  sh.innerHTML='<h2>Updates</h2><p class="sheet-help" id="cli-schedule">Loading update status…</p><div id="pocket-update-row"></div><div id="chrome-update-row"></div><div id="cli-update-rows"></div><p id="cli-job" role="status" aria-live="polite"></p><p class="title-note">Upgrades run on the server. You can close Pocket while they finish. Current conversations keep their version until they can safely reopen.</p><p class="title-note">Pocket checks that the CLI starts and connects correctly before switching. These checks do not cover every feature.</p><p class="title-note" id="cli-update-error" role="alert"></p><div class="cli-update-actions"><p id="cli-left" role="status" aria-live="polite"></p><button class="primary" id="cli-upgrade" disabled hidden>Upgrade selected</button><button class="chip" id="cli-check">Check now</button><button class="chip" id="cli-later">Later</button></div>';
  mountSheet(scrim,sh);
  const renderChrome = chromeUpdateView(sh.querySelector('#chrome-update-row'));
  let state=null,selection=new Set(),signature='',busy=false,fetching=false,pocketChosen=true,pocketOffer=false,pocketHtml=null;
  const lockable='[data-cli-rollback],[data-cli-select],[data-cli-switch],#pocket-select';
  const selected=()=>state?.providers.filter(p=>selection.has(p.key)&&p.available&&p.canUpgrade)||[];
  const pocketPick=()=>pocketOffer&&pocketChosen;
  const buttons=()=>{
    // 1.164: Upgrade selected is not the way to update Chrome. 1.180: it covers the CLIs and, where the owner installs it,
    // Pocket Code. With neither to install it is not shown.
    sh.querySelector('#cli-upgrade').hidden=!state?.job?.running&&!state?.providers.some(p=>p.available&&p.canUpgrade)&&!pocketOffer;
    sh.querySelector('#cli-upgrade').disabled=busy||state?.job?.running||state?.checking||!(selected().length||pocketPick());sh.querySelector('#cli-check').disabled=busy||state?.job?.running||state?.checking||(state?.enabled===false&&!state?.pocket?.enabled);};
  const render=s=>{
    state=s;cliUpdateState=s;if(s.job?.phase==='complete'){try{localStorage.setItem('pc-cli-update-seen',s.job.id);}catch{}}paintCliUpdateNotice();
    const stamp=lastUpdateCheck(s)?new Date(lastUpdateCheck(s)).toLocaleString(): 'Not checked yet';
    sh.querySelector('#cli-schedule').textContent=updateSchedule(s)+(s.enabled?' CLIs install only when you choose Upgrade.':' CLI update checks are disabled on this server.')+' Last check: '+stamp+'.';
    renderChrome(s.chrome,!s.pocket?.available&&!s.providers.some(p=>p.available));
    const pk=s.pocket,self=pk?.self,pj=self?.job,own=!!self?.enabled,pend=self?.pending;
    pocketRestart=!!pj?.running; // the daemon goes away during the update; a failed poll then is expected, not an error
    // 1.123: with POCKET_SELF_UPDATE=1 the owner installs the release here; otherwise the operator does, as before.
    // 1.180: it is a checkbox like the CLIs', installed by Upgrade selected. While it waits for a CLI upgrade or for
    // replies the row says what it waits for and offers Cancel; while it runs the row shows the steps.
    pocketOffer=!!(pk?.available&&own&&self.available&&!pj?.running&&!pend);
    const waitText=!pend?'':pend.waitingFor==='replies'&&pend.busy?`Waiting for ${replies(pend.busy)} to finish before Pocket Code can update.`
      :pend.waitingFor==='cli'?'Waiting for the CLI upgrade to finish. Pocket Code updates after it.':'Starting the update…';
    const pocketAction=!pk?.available?'<span class="title-note">No newer release found.</span>'
      :pocketOffer?`<label class="cli-update-choice"><input type="checkbox" id="pocket-select" ${pocketChosen?'checked':''}> Update to ${esc(pk.latest)}</label>`
      :pend?'<button class="chip" id="pocket-cancel">Cancel update</button>'
      :own?'':`<a class="chip" href="${esc(pk.guide)}" target="_blank" rel="noopener noreferrer">How to update</a>`;
    const html=pk?.enabled?`<section class="cli-update-row" aria-labelledby="cli-name-pocket">
        <h3 id="cli-name-pocket">Pocket Code${updateBadge(pk.available&&!pj?.running&&!pend)}</h3>
        <p class="title-note">${own?'Runs Pocket itself. You install its updates here: Pocket backs up its data, installs the release and restarts. Conversations reconnect in about a minute.':'Runs Pocket itself. Whoever manages this server installs its updates; Pocket only lets you know.'}</p>
        ${versionsLine(pk)}
        ${pk.error?`<p class="title-note">${esc(pk.error)}</p>`:''}
        ${own&&self.reason?`<p class="title-note">${esc(self.reason)}</p>`:''}
        ${pj?pocketSteps(pj):''}
        ${pj?`<p class="${pj.running?'update-now':'title-note'}" id="pocket-self-status" role="status">${esc(pocketPhase(pj,pk.installed))}</p>`:''}
        ${pend?`<p class="update-now" id="pocket-wait" role="status">${esc(waitText)}</p>`:''}
        ${!pend&&!pj?.running&&self?.stopped?`<p class="title-note" id="pocket-stopped" role="status">${esc(self.stopped.error)}</p>`:''}
        <div class="cli-update-actions"><a class="chip" href="${esc(pk.notes)}" target="_blank" rel="noopener noreferrer">Pocket Code release notes</a>${pocketAction}</div></section>`:'';
    // Painted only when it changes, so the two-second refresh does not take the checkbox's focus or restart the ember.
    if(html!==pocketHtml){
      pocketHtml=html;sh.querySelector('#pocket-update-row').innerHTML=html;
      const pick=sh.querySelector('#pocket-select');
      if(pick)pick.onchange=()=>{pocketChosen=pick.checked;buttons();};
      const stop=sh.querySelector('#pocket-cancel');
      if(stop)stop.onclick=()=>act('/cli-updates/pocket/cancel',{});
    }
    // The amber mark comes off a CLI while Pocket is installing it, so the rows are drawn again when an upgrade starts or ends.
    const inJob=s.job?.running?(s.job.selections||[]).map(x=>x.key):[];
    const sig=JSON.stringify([s.providers,inJob]);
    if(sig!==signature){
      const first=!signature;signature=sig;
      if(first||!selection.size)selection=new Set(s.providers.filter(p=>p.available&&p.canUpgrade).map(p=>p.key));
      sh.querySelector('#cli-update-rows').innerHTML=s.providers.map(p=>`<section class="cli-update-row" aria-labelledby="cli-name-${p.key}">
        <h3 id="cli-name-${p.key}">${esc(p.name)}${updateBadge(p.available&&!inJob.includes(p.key))}</h3>
        <p class="title-note">${p.key==='antigravity'?(p.canUpgrade?'Upgrades only Pocket’s copy of Antigravity.':'Runs Antigravity conversations in Pocket.'):p.key==='claude'?'Runs Claude conversations in Pocket.':'Runs Codex conversations in Pocket.'}</p>
        ${versionsLine(p)}
        ${p.error?`<p class="title-note">${esc(p.error)}</p>`:''}
        ${p.olderSessions?`<p class="title-note">${p.olderSessions} conversation${p.olderSessions===1?'':'s'} on the earlier CLI. Idle ones switch on their next turn. Restarting Pocket keeps those processes.</p><div class="cli-older-list">${(p.older||[]).map(o=>`<div class="cli-older-session"><div><b>${esc(o.title)}</b><span class="cli-older-meta">${updateBadge(true,'Restart pending')}<span class="title-note">${o.busy?(o.background?'Background work running':'Working now'):'Idle'}${o.version?' · '+esc(o.version):''}</span></span></div><button class="chip set" data-cli-switch="${esc(o.id)}" data-cli-key="${p.key}" data-cli-interrupt="${o.busy?'true':'false'}">${o.busy?'Stop work & switch':'Switch now'}</button></div>`).join('')}</div>`:''}
        <div class="cli-update-actions"><a class="chip" href="${esc(p.notes)}" target="_blank" rel="noopener noreferrer">${esc(p.name)} release notes</a>
        ${p.available&&p.canUpgrade?`<label class="cli-update-choice"><input type="checkbox" data-cli-select="${p.key}" ${selection.has(p.key)?'checked':''}> Upgrade to ${esc(p.latest)}</label>`:!p.canUpgrade?'<span class="title-note">Managed outside Pocket or unavailable on this server.</span>':'<span class="title-note">No newer release found.</span>'}
        ${p.previous&&p.canUpgrade?`<button class="chip" data-cli-rollback="${p.key}">Restore ${esc(p.previous)}</button>`:''}</div></section>`).join('');
      sh.querySelectorAll('[data-cli-select]').forEach(el=>el.onchange=()=>{el.checked?selection.add(el.dataset.cliSelect):selection.delete(el.dataset.cliSelect);buttons();});
      sh.querySelectorAll('[data-cli-rollback]').forEach(el=>el.onclick=async()=>{
        const p=state.providers.find(p=>p.key===el.dataset.cliRollback);
        if(!confirm(`Restore ${p.name} ${p.previous}? Pocket will test it before switching new conversations.`))return;
        await act('/cli-updates/upgrade',{selections:[{key:p.key,version:p.previous}],rollback:true});
      });
      sh.querySelectorAll('[data-cli-switch]').forEach(el=>el.onclick=async()=>{
        const o=state.providers.find(p=>p.key===el.dataset.cliKey)?.older?.find(o=>o.id===el.dataset.cliSwitch);
        if(!o)return refresh();
        if(o.busy&&!confirm(`Stop the work in “${o.title}” now? Its current reply may be incomplete. The next turn will use the updated CLI.`))return;
        await act('/cli-updates/switch',{key:o.key,id:o.id,interrupt:o.busy});
        await refresh();
      });
    }
    const j=s.job,labels={queued:'Preparing upgrade…',installing:'Downloading and installing…',testing:'Testing CLI compatibility…',activated:'Version selected. Finishing…',complete:'Upgrade complete. New processes use the selected versions.',failed:'Upgrade failed.',interrupted:'Upgrade interrupted.'};
    sh.querySelector('#cli-job').textContent=(j?labels[j.phase]||j.phase:'')+(j?.results?.length?' Completed: '+j.results.map(r=>`${s.providers.find(p=>p.key===r.key)?.name||r.key} ${r.version}`).join(', ')+'.':'')+(j?.error?' '+j.error:'');
    sh.querySelector('#cli-update-error').textContent=s.checkError||'';
    sh.querySelectorAll(lockable).forEach(el=>el.disabled=busy||!!j?.running||!!s.checking);
    const left=updatesLeft(s),leftEl=sh.querySelector('#cli-left');
    if(leftEl.textContent!==left.text)leftEl.textContent=left.text;
    leftEl.classList.toggle('done',left.done);
    buttons();
  };
  async function refresh(){if(fetching||busy||!sh.isConnected)return;fetching=true;try{const s=await api('/cli-updates',{signal:AbortSignal.timeout(10000)});if(sh.isConnected)render(s);}catch(e){if(sh.isConnected&&e.message!=='login')sh.querySelector('#cli-update-error').textContent=pocketRestart?'':'Could not load updates. Use Check now to retry.';}finally{fetching=false;}}
  // 1.124.3: a POST answers with the plain snapshot: the older conversations and Pocket's self-update come only with GET.
  // They are kept from the view on screen until the next refresh, so Update and Switch now do not vanish for a moment.
  const withView=s=>({...s,chrome:'chrome' in s?s.chrome:state?.chrome,pocket:s.pocket&&state?.pocket&&!('self' in s.pocket)?{...s.pocket,self:state.pocket.self}:s.pocket,
    providers:s.providers.map(p=>{const o=state?.providers.find(x=>x.key===p.key);return o&&'older' in o&&!('older' in p)?{...p,older:o.older,olderSessions:o.olderSessions}:p;})});
  async function act(url,body){busy=true;sh.querySelectorAll(lockable).forEach(el=>el.disabled=true);buttons();sh.querySelector('#cli-update-error').textContent='';
    try{const s=await api(url,{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(url==='/cli-updates/check'?105000:60000)});if(sh.isConnected){if(Array.isArray(s.providers))render(withView(s));else sh.querySelector('#cli-job').textContent=s.message||'';}}catch(e){if(sh.isConnected)sh.querySelector('#cli-update-error').textContent=e.message;}finally{busy=false;if(state){sh.querySelectorAll(lockable).forEach(el=>el.disabled=!!state.job?.running||!!state.checking);}buttons();}}
  sh.querySelector('#cli-check').onclick=()=>act('/cli-updates/check',{});
  // 1.180: one press installs everything ticked. Pocket Code restarts Pocket, so it is confirmed, and it goes last.
  sh.querySelector('#cli-upgrade').onclick=async()=>{
    const clis=selected(),pk=state?.pocket,withPocket=pocketPick();
    const after=`Pocket backs up its data, installs the release and restarts. Open conversations reconnect in about a minute; if the new version does not start, Pocket goes back to ${pk?.installed}.`;
    if(withPocket&&!confirm(clis.length?`Upgrade ${listNames(clis.map(p=>p.name))}, then update Pocket Code to ${pk.latest}? Pocket Code goes last, once the CLIs are done and no reply is running. ${after}`
      :`Update Pocket Code to ${pk.latest}? If a reply is running, Pocket waits for it to finish first. ${after}`))return;
    if(clis.length)await act('/cli-updates/upgrade',{selections:clis.map(p=>({key:p.key,version:p.latest})),...(withPocket?{pocket:pk.latest}:{})});
    else if(withPocket)await act('/cli-updates/pocket',{version:pk.latest,wait:true});
  };
  sh.querySelector('#cli-later').onclick=()=>closeCurrentSheet?.();
  await refresh();
  const timer=setInterval(()=>{if(!sh.isConnected){clearInterval(timer);return;}refresh();},2000);
}
