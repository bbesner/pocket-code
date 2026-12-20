/* One real Pocket conversation, independent of the open composer. Only
   explicit, reviewed handoffs write to a different conversation. */
'use strict';
function voiceSidebar(ui) {
  let id=ui.assistantId, busy=false, pending=null, poll, last='', loaded=false;
  let focus='', activity='', syncing=0, sending=false, checking=0, launching=false, closeLaunch;
  const valid=()=>ui.alive() && !document.hidden;
  const blocked=s=>s?.kind==='input' && (s.card?.t!=='choices'||s.questions||s.approvals);
  const get=path=>api(path,{signal:AbortSignal.timeout(20000)});
  const session=key=>get('/session/'+encodeURIComponent(key));
  const post=(path,body)=>api(path,{method:'POST',body:JSON.stringify({
    ...body,clientMessageId:body.clientMessageId || crypto.randomUUID()
  }),signal:AbortSignal.timeout(45000)});
  const answer=m=>m?.role==='assistant' ? (m.blocks||[]).filter(b=>b.t==='text').map(b=>b.text).join('\n').trim() : '';
  function show(text,speak=true) {
    if(!valid())return;
    ui.line('Pocket',text);
    if(speak)ui.say(text);
  }
  function open() {
    if(!valid() || !id)return;
    ui.end();
    location.hash=tabHref(id);
  }
  function review() {
    ui.finished();
    pending=null;
    ui.review();
    ui.status('Review in Pocket Assistant');
    ui.line('Pocket','Open Pocket Assistant to review the request.');
  }
  async function sync() {
    const epoch=++syncing;
    clearTimeout(poll);
    try {
      const d=await get('/voice/assistant');
      if(!valid() || epoch!==syncing)return;
      if(d.id!==id) return ui.end('Pocket Assistant changed. Start voice again.');
      id=d.id;
      ui.history(id);
      if(id && ui.visible(id))return ui.end('Pocket Assistant is already open. Use its waveform.');
      if(blocked(d.state))return review();
      activity=d.active?VoiceText.activity(d.activity):'';
      ui.activity(d.active?d.activity:'');
      if(id && (!loaded || !d.active)) {
        const s=await session(id);
        if(!valid() || epoch!==syncing)return;
        if(s.id!==id)throw Error();
        if(blocked(s.state))return review();
        const rows=s.messages||[];
        if(!loaded) {
          for(const m of rows.slice(-8)){
            if(m.role==='user')ui.line('You',m.text);
            else if(answer(m))ui.line('Pocket',VoiceText.full(answer(m),1150));
          }
          last=answer(rows.at(-1));
        }
        if(!s.active && pending){
          const sent=pending;
          pending=null;
          ui.finished();
          const i=rows.findLastIndex(m=>m.role==='user');
          const response=rows.slice(i+1).map(answer).filter(Boolean).at(-1);
          if(response && sent.texts.includes(rows[i]?.text?.trim())){
            last=response;
            ui.line('Pocket',VoiceText.full(response,1150));
            ui.status('Listening');
            ui.say(response);
          }else show('Open Pocket Assistant to check the reply.');
        }
        d.active=s.active;
      }
      loaded=true;
      busy=!!d.active;
      if(busy) {
        ui.status(activity || 'Waiting for Pocket Assistant');
        poll=setTimeout(sync,1200);
      }else {
        ui.status('Listening');
      }
    }catch{
      if(valid() && epoch===syncing)ui.end('Could not load Pocket Assistant. Check the conversation list.');
    }
  }
  function find(label) {
    const words=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
    const n=label.match(/^(?:tab|session)(?: number)? (\w+)$/i);
    if(n){
      const pos=Number(n[1])||words.indexOf(n[1].toLowerCase());
      if(pos>0){
        const row=orderedOpenSessions()[pos-1];
        return row&&!isViewId(row.id)?row:null;
      }
    }
    const q=ui.normal(label.replace(/^(?:conversation|session) (?:about )?/i,''));
    if(!q)return null;
    const rows=allSessions.filter(r=>r.title && ui.normal(r.title).includes(q));
    return rows.length===1 ? rows[0] : null;
  }
  // Resolve numbers on the device that owns this tab order. Remember the
  // stable conversation ID for discussion, never as a forwarding target.
  function reference(q) {
    const refs=[...q.matchAll(/\b(?:tab(?: session)?|session)(?: number)? (\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g)];
    if(!refs.length)return null;
    const label=refs[0][0].replace('tab session','tab');
    const row=find(label);
    if(!row || row.id===id || refs.length>1)return {error:'Choose one open conversation tab.'};
    const named=q.match(/\b(?:labeled|labelled|titled|named) (.+)$/);
    const title=allSessions.find(s=>s.id===row.id)?.title || row.title;
    if(named && !ui.normal(title||'').includes(named[1]))return {error:'The tab number and name don’t match. Please check the tab.'};
    return {row:{...row,title:title||'Untitled'},label};
  }
  async function inspect(row,read,summary=false) {
    const s=await session(row.id);
    if(!valid()||s.id!==row.id||!ui.ready())return;
    const reply=read && (s.messages||[]).map(answer).filter(Boolean).at(-1);
    if(summary){
      if(ui.privateText(row.title)||ui.privateText(reply||''))return show('Open that conversation to read its details.');
      const state=s.state?.label || (s.active?'Working':'Idle');
      last=row.title+'. '+state+'. '+(reply?'Last reply: '+VoiceText.full(reply,900):'No reply yet.');
      ui.line('Pocket',last);
      ui.inform(row.title+'. '+(reply?VoiceText.reply(reply,Voice.liveLength()):state+'. No reply yet.'));
      return;
    }
    show(row.title+'. '+(read ? (reply ? VoiceText.full(reply,1150) : 'No reply yet.') : s.state?.label || (s.active?'Working.':'Idle.')));
  }
  // The call's starting permissions are a ceiling. A reviewed handoff
  // must also respect the destination's own lower permission setting.
  const relayMode=key=>ui.full && ui.assistantMode(id)==='full' ? nextApprovalMode(getPrefs(key)) : 'review';
  function forward(row,text,label) {
    if(ui.privateText(text)||ui.decision(text)||/^\//.test(text))return show('Open the conversation to send that yourself.');
    // A human click, never a transcription or a generated tool result, confirms the exact target.
    ui.pause();
    const approvalMode=relayMode(row.id);
    let done=false;
    sheet('Send to '+row.title+'?',[
      ['send','Send this message',permissionLabel(approvalMode)+'. A running conversation queues it if supported.'],
      ['cancel','Cancel','Keep it out of the conversation.']
    ],'',async choice=>{
      if(!valid() || done)return;
      done=true;
      if(choice!=='send')return ui.resume();
      if(find(label)?.id!==row.id)return show('The destination changed. Nothing sent. Resume the mic to try again.',false);
      try {
        if(relayMode(row.id)!==approvalMode)return show('Permissions changed. Nothing sent. Resume the mic to try again.',false);
        const r=await post('/session/'+encodeURIComponent(row.id)+'/message',{text,voiceRelay:true,approvalMode});
        if(!valid())return;
        ui.resume();
        show((r.paused?'Saved in the paused queue for ':r.queued||r.afterJobs?'Queued for ':'Sent to ')+row.title+'.');
      } catch(e) {
        if(valid())show('Check '+row.title+' before trying again. '+(e.status?e.message:''),false);
      }
    },{note:text});
  }
  async function confirmLaunch(text, assistant, voiceFocus) {
    if(launching)return;
    launching=true;
    const approvalMode=ui.assistantMode(id);
    const name=assistant?'Pocket Assistant':'a new session';
    ui.acknowledge('To continue, we’ll need to start '+name+'. I’ll load the model, reasoning, and workspace choices for you to confirm.');
    let detach;
    try {
      const [{models}, {projects, locked}]=await Promise.all([get('/codex/models'),get('/projects')]);
      if(!valid() || !ui.ready())return;
      const choices=models.filter(m=>m.efforts?.length);
      if(!choices.length || !projects.length)return show('Session setup is unavailable. Try again when the model and workspace lists are ready.');
      const words=ui.normal(text).split(' ');
      const match=path=>ui.normal(projName(path)).split(' ').filter(w=>w.length>2 && words.includes(w)).length;
      const folders=[...new Set(projects)].map(path=>({path,score:match(path)})).sort((a,b)=>b.score-a.score);
      const caption=value=>value==='xhigh'?'Extra high':value.charAt(0).toUpperCase()+value.slice(1);
      const options=(rows, prompt)=>'<option value="">'+esc(prompt)+'</option>'+
        rows.map(([value,label])=>'<option value="'+esc(value)+'">'+esc(label)+'</option>').join('');
      const scrim=document.createElement('div'); scrim.className='scrim';
      const sh=document.createElement('div'); sh.className='sheet voice-launch-sheet';
      sh.innerHTML=`<h2>Start ${name}</h2><p class="sheet-help sheet-note">${esc(text)}</p>
        <form id="voice-launch">
          <label class="voice-field">Model<select name="model" required>${options(choices.map(m=>[m.id,m.label||m.id]),'Choose a model')}</select></label>
          <label class="voice-field">Reasoning level<select name="effort" required disabled>${options([],'Choose a reasoning level')}</select></label>
          <label class="voice-field">Workspace<select name="workspace" required>${options([
            ...folders.map(({path})=>[path,path]),...(!locked?[['custom','Enter a workspace path']]:[])
          ],'Choose a workspace')}</select></label>
          <label class="voice-field" hidden>Workspace path<input name="cwd" data-no-autofocus spellcheck="false" placeholder="/path/to/workspace" disabled></label>
          <button type="submit" class="primary">Review session</button>
        </form>
        <div id="voice-launch-review" hidden>
          <p class="sheet-help" id="voice-launch-summary"></p>
          <button type="button" class="primary" id="voice-launch-start">Start session</button>
          <button type="button" class="chip" id="voice-launch-back">Back</button>
        </div>`;
      const form=sh.querySelector('form'), {model,effort,workspace,cwd}=form.elements;
      const review=sh.querySelector('#voice-launch-review'), start=sh.querySelector('#voice-launch-start');
      let picks, confirmed=false;
      model.onchange=()=>{
        const choice=choices.find(m=>m.id===model.value);
        effort.innerHTML=options((choice?.efforts||[]).map(e=>[e,caption(e)]),'Choose a reasoning level');
        effort.disabled=!choice;
      };
      workspace.onchange=()=>{
        const custom=workspace.value==='custom';
        cwd.closest('label').hidden=!custom;
        cwd.disabled=!custom;
        cwd.required=custom;
      };
      form.onsubmit=ev=>{
        ev.preventDefault();
        const directory=workspace.value==='custom'?cwd.value.trim():workspace.value;
        if(!directory.startsWith('/')){
          cwd.setCustomValidity('Enter an absolute workspace path.');
          cwd.reportValidity();
          return;
        }
        picks={model:model.value,effort:effort.value,cwd:directory};
        sh.querySelector('#voice-launch-summary').textContent=
          model.selectedOptions[0].text+' · '+caption(picks.effort)+' · '+picks.cwd;
        form.hidden=true;
        review.hidden=false;
        start.focus();
      };
      cwd.oninput=()=>cwd.setCustomValidity('');
      sh.querySelector('#voice-launch-back').onclick=()=>{
        review.hidden=true;
        form.hidden=false;
        model.focus();
      };
      const closed=new Promise(resolve=>{
        closeLaunch=detach=mountSheet(scrim,sh,document.activeElement,()=>resolve(confirmed?picks:null));
        start.onclick=()=>{
          if(!valid() || confirmed || !picks)return;
          confirmed=true;
          detach();
        };
      });
      ui.pauseLaunch();
      const selected=await closed;
      closeLaunch=null;
      if(!valid())return;
      ui.resume();
      if(!selected)return;
      if(ui.assistantMode(id)!==approvalMode || (approvalMode==='full')!==ui.full)
        return ui.end('Permissions changed. Start voice again.');
      if(assistant){
        await deliver(text,voiceFocus,selected);
      }else{
        ui.acknowledge('I’ll start the session with those choices.');
        const r=await post('/new',{...selected,text,provider:'codex',voiceLaunch:true,approvalMode,confirmStart:true});
        if(valid() && r.id){ui.end();location.hash=tabHref(r.id);}
      }
    }catch(e){
      if(valid())show(e.status?e.message:detach?'Check the conversation list before trying again.':'Could not load the session choices.');
    }finally{launching=false;}
  }
  // Handle conversation checks even while a reply is pending. Match the
  // whole utterance so that a real request after a greeting is never lost.
  function quick(text) {
    const q=ui.normal(text).replace(/^(?:(?:ok|okay|so|yeah|well|hey|pocket|um|uh) )+/,'');
    const heard=/^(?:can you (?:still )?hear me(?: (?:now|right now))?|are you (?:there|listening)|hello|hi)$/;
    if(heard.test(q) || /^(?:good (?:morning|afternoon|evening) )?(?:i m testing to see )?(?:how is this working )?can you hear me$/.test(q))return 'Yes, I can hear you.';
    if(/^(?:what (?:are you doing|s happening|s the status)|(?:are you )?still (?:there|working|checking)|any (?:updates?|progress)|how s it going)(?: now| on that)?$/.test(q))
      return busy||pending ? activity || 'I’m still working on your last request.' : 'I’m ready for your next request.';
    const missed=/^why (?:didn t you|did you not) (?:respond|answer)(?: when i asked a question)?$/;
    if(missed.test(q))return busy||pending?'Pocket Assistant is still working on your last request.':
      'I received this message. Say “Read the last reply” to hear the last answer.';
    const request=q.replace(/(?: can you hear me(?: now)?| why didn t you (?:respond|answer)(?: when i asked a question)?)+$/,'')
      .replace(/^(?:(?:please|i d like to know if you can|(?:could|would|can) you|tell me) )+/,'');
    const list=/^(?:what(?: s| is) running|(?:list|show)(?: my)? running (?:sessions|conversations)|(?:what|which|how many) (?:sessions|conversations) (?:(?:do )?i have running|are (?:currently )?running))(?: (?:here|in pocket(?: code)?|right now|now))*$/;
    const side=/^(?:(?:we have|i have|there s) (?:a|an) (?:side|other|second) (?:session|conversation)(?: that s)? running(?: right now)? (?:can you )?(?:tell me )?what it(?: s| is) doing|what(?: s| is) (?:the |my )?(?:other|side|second|running) (?:session|conversation) doing(?: right now)?)$/;
    const needs=/^(?:(?:what(?: s| is)|(?:is there )?anything|(?:any|which|what) (?:sessions|conversations)(?: (?:are|that are))?) (?:currently )?(?:waiting|pending) (?:on|for) me|(?:what needs my attention|what needs me|anything need me|does anything need me))(?: (?:here|in (?:this session|pocket(?: code)?)|right now|now))*$/;
    const both=/^(?:(?:what s the status|what is the status|what the status is) of (?:any )?(?:other )?(?:sessions?|conversations?) (?:that (?:is|are) )?|what(?: s| is) |which (?:sessions|conversations) are )(?:currently )?running (?:or|and) waiting (?:on|for) me(?: (?:right )?now)?$/;
    const other=side.test(request);
    const combined=both.test(request);
    const running=combined||other||list.test(request), waiting=combined||needs.test(request);
    if(running||waiting)return {running,waiting,other,current:request.includes('in this session'),heard:q.includes('can you hear me')};
    return '';
  }
  async function checkConversations(query) {
    const check=++checking;
    ui.acknowledge((query.heard?'Yes, I can hear you. ':'')+'I’ll check the current session status.');
    try {
      const d=await api('/voice/conversations',
        {cache:'no-store',signal:AbortSignal.timeout(8000)});
      if(!valid() || check!==checking)return;
      if(!Array.isArray(d.sessions))throw Error();
      const rows=d.sessions.filter(s=>!isViewId(s.id) && (query.current?s.id===id:s.id!==id));
      const unattended=rows.filter(s=>s.activity==='unattended');
      const conversations=rows.filter(s=>s.activity==='running');
      const waiting=rows.filter(s=>s.activity==='input');
      const title=s=>ui.privateText(s.title||'')?'Private conversation':(s.title||'Untitled').slice(0,120);
      const names=list=>list.slice(0,5).map(title).join('. ')+(list.length>5?'. The rest are in the conversation list':'');
      const lines=[];
      if(query.running){
        if(conversations.length) {
          lines.push(conversations.length+' other '+(conversations.length===1?'conversation is':'conversations are')+' running. '+names(conversations)+'.');
          if(query.other && conversations.length===1){
            const row=conversations[0], tab=orderedOpenSessions().findIndex(s=>s.id===row.id)+1;
            if(row.wait && !ui.privateText(row.wait))lines.push(row.wait+'.');
            if(tab)lines.push('Say “Read tab '+tab+'” to hear the last reply.');
          }
        }else lines.push('No other conversations are running.');
        if(unattended.length)lines.push('Separately, '+unattended.length+' unattended '+(unattended.length===1?'run is':'runs are')+' active. '+names(unattended)+'.');
      }
      if(query.waiting){
        if(!waiting.length)lines.push(query.current?'Nothing in Pocket Assistant needs your input.':'No other conversations need your input.');
        else if(query.current)lines.push('Pocket Assistant needs your input. Open the conversation to review it.');
        else lines.push(waiting.length+' '+(waiting.length===1?'conversation needs':'conversations need')+' your input. '+names(waiting)+'.');
      }
      if(d.partial)lines.unshift('Part of the conversation list is unavailable.');
      const reply=lines.join(' ');
      ui.line('Pocket',reply);
      ui.inform(reply);
    }catch{
      if(valid() && check===checking)show('I couldn’t confirm the current session status. Try again in a moment.');
    }
  }
  async function send(text) {
    if(!valid()||!text||!ui.ready())return;
    if(ui.decision(text)||ui.privateText(text)||/^\//.test(text))return show('Use the controls in the conversation for that.');
    const local=quick(text);
    if(local){
      ui.line('You',text);
      if(typeof local==='string') {
        ui.line('Pocket',local);
        ui.inform(local);
      }else await checkConversations(local);
      return;
    }
    if(!loaded)return show('Still opening Pocket Assistant. Please repeat that in a moment.');
    if(id && ui.visible(id))return ui.end('Use the waveform in Pocket Assistant.');
    ui.line('You',text);
    const request=text.replace(/^(?:(?:could|would|can) you )?(?:please )?/i,'').trim();
    const launch=request.match(/^(?:(?:okay|ok|so|please|go ahead and|let[’']s)[, ]+)*(?:start|create|open|launch|kick off) (?:a )?new (?:work )?(?:session|conversation)\b[,. ]*(.*)$/i);
    if(launch){
      const task=launch[1].replace(/^(?:to|for|and)\s+/i,'').trim();
      if(!task || /^[?!.]+$/.test(task))return show('What should the new session work on? Say “Start a new session to” and describe the work.');
      return confirmLaunch(task,false);
    }
    const switchTo=request.match(/^(?:open (?:conversation|session) |switch (?:over )?to )(.+?)[.?!]*$/i);
    if(switchTo){
      const match=find(switchTo[1].replace(/^about /i,''));
      if(!match||match.id===id)return show('Choose a unique conversation from the list.');
      location.hash=tabHref(match.id);
      return;
    }
    const relay=request.match(/^(?:ask|tell|message|send to) (?!me\b)((?:tab|session)(?: number)? \w+|.+?)(?:[,.:] +| to |: )(.+)$/i);
    const inspectCmd=request.match(/^(?:read(?: the last reply (?:in|from)|(?= (?:tab|session) )) |(?:check |what(?: is|’s|'s) )?(?:the )?status (?:of |for )?)(.+?)[.?!]*$/i);
    if(relay||inspectCmd){
      const row=find((relay||inspectCmd)[1].trim());
      if(!row||row.id===id)return show('Use one open tab number or a unique conversation name.');
      if(relay)return forward(row,relay[2].trim(),relay[1].trim());
      focus=row.id;
      ui.acknowledge('I’ll check that conversation.');
      try {await inspect(row,/^read/i.test(request));}catch{show('Could not read that conversation.');}
      return;
    }
    const q=ui.normal(text);
    const ref=reference(q);
    if(ref?.error)return show(ref.error);
    if(ref){
      // A short status/recap or a correction needs no agent round trip.
      const topic=q.replace(/^(?:(?:okay|ok|so|yeah|no|well|please) )+/,'');
      const recap=/^(?:(?:i d like to talk about|let s talk about|we re looking (?:in pocket code )?at) )?(?:the )?(?:tab(?: session)?|session)(?: number)? \w+(?: project)?(?: (?:labeled|labelled|titled|named) .+| (?:can you )?(?:tell me )?where (?:we stand|we are|we left off)(?: on that)?)?$/.test(topic) ||
        /^(?:can you (?:tell me )?)?(?:where (?:do we stand|are we|did we leave off|we stand)|what s (?:happening|going on|the latest)|catch me up|give me an update) (?:on|in|with) (?:the )?(?:tab(?: session)?|session)(?: number)? \w+(?: project)?$/.test(topic);
      if(recap){
        focus=ref.row.id;
        ui.acknowledge('I’ll check that conversation.');
        try {await inspect(ref.row,true,true);}catch{show('Could not read that conversation.');}
        return;
      }
    }
    if(focus && !orderedOpenSessions().some(r=>r.id===focus))focus='';
    if(sending || (busy && !pending))return show('Pocket Assistant is busy. You can still check or message a tab.');
    if(pending && pending.focus!==(ref?.row.id || focus))
      return show('I’m still working on the first request. Wait for it to finish before discussing another tab.');
    if(ref)focus=ref.row.id;
    if(!id)return confirmLaunch(text,true,focus);
    return deliver(text,focus);
  }
  async function deliver(text,voiceFocus,selected) {
    const approvalMode=ui.assistantMode(id);
    if((approvalMode==='full')!==ui.full)return ui.end('Permissions changed. Start voice again.');
    const parent=pending, clientMessageId=crypto.randomUUID();
    sending=busy=true;
    clearTimeout(poll);
    ++syncing;
    ui.status('Waiting for Pocket Assistant');
    if(!parent)ui.started();
    try {
      const r=await post(id?'/session/'+encodeURIComponent(id)+'/message':'/new',
        {text,voiceSidebar:true,approvalMode,clientMessageId,...(!id?{...selected,provider:'codex',confirmStart:true}:{}),
         ...(parent?{voiceParent:parent.id}:voiceFocus?{voiceFocus}:{})});
      if(!valid())return;
      if(!id)id=r.id;
      if(!id || (parent && !r.steered))throw Error();
      ui.history(id);
      pending=parent || {id:clientMessageId,texts:[],focus:voiceFocus};
      pending.texts.push(text);
      if(parent && ui.ready())ui.inform('Got it. I’ll include that.');
      poll=setTimeout(sync,650);
    } catch(e) {
      if(!valid())return;
      if(parent && e.status===409){
        show('That follow-up didn’t go through. I’ll check the original request.');
        poll=setTimeout(sync,100);
      }else ui.end(e.status?e.message:'Delivery uncertain. Check Pocket Assistant before repeating.');
    } finally {sending=false;}
  }
  return {sync,send,open,read:()=>last,close:()=>{clearTimeout(poll);closeLaunch?.();}};
}
