/* One real Pocket conversation, independent of the open composer. Only
   explicit, reviewed handoffs write to a different conversation. */
'use strict';
function voiceSidebar(ui) {
  let id=ui.assistantId, busy=false, pending=null, poll, last='', loaded=false;
  let focus='', activity='', syncing=0, sending=false;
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
  // Handle conversation checks even while a reply is pending. Match the
  // whole utterance so that a real request after a greeting is never lost.
  function quick(text) {
    const q=ui.normal(text).replace(/^(?:(?:ok|okay|so|yeah|well|hey|pocket) )+/,'');
    const heard=/^(?:can you (?:still )?hear me(?: (?:now|right now))?|are you (?:there|listening)|hello|hi)$/;
    if(heard.test(q) || /^(?:good (?:morning|afternoon|evening) )?(?:i m testing to see )?(?:how is this working )?can you hear me$/.test(q))return 'Yes, I can hear you.';
    if(/^(?:what (?:are you doing|s happening|s the status)|(?:are you )?still (?:there|working|checking)|any (?:updates?|progress)|how s it going)(?: now| on that)?$/.test(q))
      return busy||pending ? activity || 'I’m still working on your last request.' : 'I’m ready for your next request.';
    const missed=/^why (?:didn t you|did you not) (?:respond|answer)(?: when i asked a question)?$/;
    if(missed.test(q))return busy||pending?'Pocket Assistant is still working on your last request.':
      'I received this message. Say “Read the last reply” to hear the last answer.';
    const request=q.replace(/(?: can you hear me(?: now)?| why didn t you (?:respond|answer)(?: when i asked a question)?)+$/,'')
      .replace(/^(?:please |(?:could|would|can) you (?:please )?(?:tell me )?)/,'');
    const list=/^(?:what(?: s| is) running|(?:list|show)(?: my)? running (?:sessions|conversations)|(?:what|which|how many) (?:sessions|conversations) (?:(?:do )?i have running|are running))(?: (?:here|in pocket(?: code)?|right now|now))*$/;
    const side=/^(?:(?:we have|i have|there s) (?:a|an) (?:side|other|second) (?:session|conversation)(?: that s)? running(?: right now)? (?:can you )?(?:tell me )?what it(?: s| is) doing|what(?: s| is) (?:the |my )?(?:other|side|second|running) (?:session|conversation) doing(?: right now)?)$/;
    const other=side.test(request);
    if(!list.test(request)&&!other)return '';
    const rows=allSessions.filter(s=>s.state?.kind==='running' && s.id!==id && !isViewId(s.id));
    const prefix=q.includes('can you hear me')?'Yes, I can hear you. ':'';
    if(!rows.length)return prefix+'No other running conversations in the list.';
    const names=rows.slice(0,5).map(r=>ui.privateText(r.title||'')?'Private conversation':(r.title||'Untitled').slice(0,120));
    if(other && rows.length===1){
      const tab=orderedOpenSessions().findIndex(s=>s.id===rows[0].id)+1;
      return prefix+'The running session is '+names[0]+'.'+(tab?' Say “Read tab '+tab+'” to hear its last reply.':'');
    }
    return prefix+rows.length+' running. '+names.join('. ')+(other?'. Say which tab to check.':'');
  }
  async function send(text) {
    if(!valid()||!text||!ui.ready())return;
    if(ui.decision(text)||ui.privateText(text)||/^\//.test(text))return show('Use the controls in the conversation for that.');
    const local=quick(text);
    if(local){
      ui.line('You',text);
      ui.line('Pocket',local);
      ui.inform(local);
      return;
    }
    if(!loaded)return show('Still opening Pocket Assistant. Please repeat that in a moment.');
    if(id && ui.visible(id))return ui.end('Use the waveform in Pocket Assistant.');
    ui.line('You',text);
    const request=text.replace(/^(?:(?:could|would|can) you )?(?:please )?/i,'').trim();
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
        try {await inspect(ref.row,true,true);}catch{show('Could not read that conversation.');}
        return;
      }
    }
    if(focus && !orderedOpenSessions().some(r=>r.id===focus))focus='';
    if(sending || (busy && !pending))return show('Pocket Assistant is busy. You can still check or message a tab.');
    if(pending && pending.focus!==(ref?.row.id || focus))
      return show('I’m still working on the first request. Wait for it to finish before discussing another tab.');
    if(ref)focus=ref.row.id;
    const approvalMode=ui.assistantMode(id);
    if((approvalMode==='full')!==ui.full)return ui.end('Permissions changed. Start voice again.');
    const parent=pending, clientMessageId=crypto.randomUUID();
    sending=busy=true;
    clearTimeout(poll);
    ++syncing;
    if(!parent)ui.started();
    ui.status('Waiting for Pocket Assistant');
    try {
      const r=await post(id?'/session/'+encodeURIComponent(id)+'/message':'/new',
        {text,voiceSidebar:true,approvalMode,clientMessageId,...(!id?{provider:'codex'}:{}),
         ...(parent?{voiceParent:parent.id}:focus?{voiceFocus:focus}:{})});
      if(!valid())return;
      if(!id)id=r.id;
      if(!id || (parent && !r.steered))throw Error();
      ui.history(id);
      pending=parent || {id:clientMessageId,texts:[],focus};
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
  return {sync,send,open,read:()=>last,close:()=>clearTimeout(poll)};
}
