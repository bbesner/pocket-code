/* One optional app-wide voice connection. Questions are read-only. Worker
   instructions always go through the selected conversation’s composer. */
'use strict';
window.OpenAIVoice = (() => {
  // Opt in again after the audio-only beta before sharing any Pocket context.
  const pref = 'pc-openai-voice-context';
  const $id = id => document.getElementById(id);
  function enabled() {
    try { return localStorage.getItem(pref) === 'on'; } catch { return false; }
  }
  const endpoint = data => api('/openai-voice', {method:'POST',body:JSON.stringify(data),signal:AbortSignal.timeout(40000)});
  const closeRemote = id => {
    if (id) fetch('/api/openai-voice', {method:'POST',headers:{'Content-Type':'application/json'},
      keepalive:true, body:JSON.stringify({op:'end',id})}).catch(() => {});
  };
  let bar, call, pending, waiting, incoming, message = '', login = false;
  const target = () => $id('first') ? NEW_KEY : $id('box') ? chatId : null;
  const name = () => ENGINE_LABELS[tb?.provider] || tb?.provider || 'Pocket';
  const box = () => $id('first') || $id('box');
  const locked = () => document.querySelector('.login, .login-over, [role="dialog"][aria-modal="true"], body > .scrim');
  // Finished replies with suggested buttons also use kind=input. Allow
  // discussion there, but keep decisions and approvals on screen.
  const suggested = () => {
    const state=$id('msgs')?.replyState;
    return state?.kind==='input' && state.card?.t==='choices' && !state.approvals && !state.questions;
  };
  const sensitive = () => /^#\/vault(?:\/|$)/.test(location.hash) ||
    document.querySelector('#approvals-open:not([hidden]), #questions-open:not([hidden])') ||
    ($id('msgs')?.replyState?.kind === 'input' && !suggested());
  const destination = () => JSON.stringify([tb?.provider,tb?.prefs?.model,nextApprovalMode(),$id('cpath')?.value]);
  const confirmSpeech = text => /^(?:pocket[, ]+)?send (?:it|this message)\s*[.:!?]*$/i.test(text.trim());
  const privateText = text => /\{\{vault:|\b(?:authorization|bearer)\s*[: ]/i.test(text) || PocketSecrets.scan(text,{mode:'message'}).length > 0;
  const exchanges = new Map();
  const channel = () => target() || 'home';
  const micIcon = '<svg class="i" aria-hidden="true" viewBox="0 0 24 24"><path d="M2 10v4M7 6v12M12 2v20M17 7v10M22 10v4"/></svg>';
  function status(text) { message = text; paint(); }
  function dock() {
    if (!bar) return;
    const entry=box()?.closest('.composer-entry');
    const parent=entry || document.body;
    if (bar.parentNode !== parent) parent.insertBefore(bar,entry?.querySelector('.send') || null);
    bar.classList.toggle('floating',!entry);
    bar.hidden = !entry && (!call || sensitive());
  }
  function paint() {
    if (!bar) return;
    dock();
    Voice.paint();
    const connected=!!call?.id;
    const toggle=$id('oa-toggle'), mic=$id('oa-mic');
    const state=message || (connected ? 'Listening' : call ? 'Connecting…' : 'Start OpenAI voice');
    toggle.title=call ? 'End voice' : state;
    toggle.setAttribute('aria-label',call ? 'End OpenAI voice' : 'Start OpenAI voice');
    toggle.setAttribute('aria-pressed',String(!!call));
    toggle.innerHTML=call ? '<svg class="i" aria-hidden="true" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>' : micIcon;
    bar.classList.toggle('connected',connected);
    bar.classList.toggle('paused',!!call?.paused);
    mic.hidden=!connected;
    mic.title=call?.paused ? 'Resume microphone' : 'Pause microphone';
    mic.setAttribute('aria-label',mic.title);
    mic.innerHTML=call?.paused ? '<svg class="i" aria-hidden="true" viewBox="0 0 24 24"><path d="m8 5 11 7-11 7Z"/></svg>' : micIcon;
    $id('oa-status').textContent=state;
    $id('oa-status').title=state;
  }
  function mount() {
    if(window.top!==window || !login || !enabled() || bar) return;
    bar=document.createElement('div');
    bar.id='oa-voice';
    bar.setAttribute('role','group');
    bar.setAttribute('aria-label','OpenAI voice');
    bar.innerHTML='<button type="button" id="oa-mic" hidden></button><span role="status" id="oa-status"></span><button type="button" id="oa-toggle" aria-describedby="oa-status"></button>';
    bar.querySelector('#oa-toggle').onclick=()=>call ? end() : start();
    bar.querySelector('#oa-mic').onclick=()=>pause(!call.paused);
    paint();
  }
  function historyPane() {
    return $id('msgs') || (box() && document.querySelector('main.scroll .task-pane'));
  }
  // These turns live in the page, not the worker transcript. Keep them in
  // the message flow through rerenders without impersonating provider messages.
  function showExchange(row) {
    if (row.key!==channel() || !exchanges.get(row.key)?.includes(row)) return;
    const pane=historyPane();
    if (!pane) return;
    if (!row.node) {
      const el=row.node=document.createElement('section');
      el.className='oa-exchange';
      el.innerHTML='<div class="oa-question"></div><div class="oa-source"></div><div class="oa-answer" role="status"></div>';
      el.querySelector('.oa-question').textContent=row.text;
    }
    const el=row.node;
    el.querySelector('.oa-source').textContent=row.source || 'Pocket voice';
    el.querySelector('.oa-answer').textContent=row.answer || 'Thinking…';
    if (el.parentNode!==pane) pane.append(el);
  }
  function restore() {
    for (const row of exchanges.get(channel())||[]) showExchange(row);
  }
  function exchange(text) {
    const key=channel(), row={key,text};
    const rows=exchanges.get(key)||[];
    rows.push(row);
    if (rows.length>40) rows.shift().node?.remove();
    exchanges.set(key,rows);
    if (exchanges.size>24) {
      const oldest=exchanges.keys().next().value;
      exchanges.delete(oldest); call?.drafts?.delete(oldest);
    }
    showExchange(row); scrollBottom(true);
    return row;
  }
  function respond(row,answer,memory) {
    row.answer=privateText(answer) ? 'Sensitive text withheld.' : answer;
    row.source='Pocket voice'+({found:' · MemStem search',unavailable:' · MemStem unavailable',empty:' · No memory matches',off:' · Memory off'}[memory]||'');
    showExchange(row);
    if(row.key!==channel()) return;
    scrollBottom(false);
    status('Listening');
    if(!historyPane()) toast(row.answer);
    if(Voice.speakLive() && exchanges.get(row.key)?.at(-1)===row) say(VoiceText.summary(row.answer));
  }
  function discuss(text) {
    const c=call, epoch=c.epoch, row=exchange(text);
    const session=$id('box') ? chatId : null;
    let draft;
    if (!session) {
      c.drafts ??= new Map();
      if (!c.drafts.has(row.key)) c.drafts.set(row.key,crypto.randomUUID());
      draft=c.drafts.get(row.key);
    }
    const same=()=>call===c && c.epoch===epoch && !c.paused && channel()===row.key && !locked() && !sensitive();
    status('Thinking…');
    // Never block the audio poll on a slow memory lookup or drop a follow-up.
    const interrupted=()=>{ row.answer='Interrupted.'; showExchange(row); };
    const run=async()=>{
      if(!same()) return interrupted();
      try {
        const {answer,memory}=await endpoint({op:'ask',id:c.id,session,draft,text});
        if(same()) respond(row,answer,memory);
        else interrupted();
      } catch(e) {
        row.answer=e.status===409 ? 'Still answering. Please ask again.' : 'Could not answer. Please try again.';
        if(same()) { showExchange(row); status('Listening'); } else interrupted();
      }
    };
    c.queue=(c.queue||Promise.resolve()).then(run,run);
  }
  function end(reason = '') {
    const old = call;
    call = pending = waiting = incoming = null;
    if (old) {
      clearTimeout(old.timer);
      clearTimeout(old.playback);
      clearTimeout(old.defer);
      clearTimeout(old.fallback);
      if (old.localSpeech) Voice.stopSpeaking();
      old.stream?.getTracks().forEach(track => track.stop());
      old.audio.pause(); old.audio.srcObject = null;
      old.pc?.close();
      closeRemote(old.id);
    }
    status(reason);
    if (reason) toast(reason);
  }
  function unmount() {
    end(); bar?.remove(); bar = null;
    for(const rows of exchanges.values()) for(const row of rows) row.node?.remove();
    exchanges.clear();
  }
  function pause(on) {
    if (!call?.stream) return;
    if (!on && (locked() || sensitive())) return toast('Finish the on-screen review first.');
    call.paused = on;
    call.talking = false;
    if (on) call.pauseEpoch = (call.pauseEpoch || 0) + 1;
    call.epoch++;
    call.stream.getAudioTracks().forEach(t => t.enabled = !on);
    quiet();
    pending = null;
    status(on ? 'Microphone paused' : 'Listening');
  }
  // Live can improvise an answer before the worker has even seen a draft.
  // Keep that track silent by default and open it for requested speech only.
  function quiet() {
    if (!call) return;
    clearTimeout(call.playback);
    clearTimeout(call.defer);
    clearTimeout(call.fallback);
    call.readback = null;
    if (call.localSpeech) { Voice.stopSpeaking(); call.localSpeech = false; }
    if (call.remote) call.remote.enabled = false;
  }
  function say(text) {
    if (!call?.id || call.paused || Voice.isMuted() || locked() || sensitive() || !text) return;
    if (privateText(text)) return status('Sensitive text kept on screen');
    const c = call;
    quiet();
    // A spoken confirmation can have its own automatic response. Wait for
    // that muted turn to finish before requesting the worker's readback.
    const deadline = Date.now()+9000;
    function deliver() {
      if (call!==c || c.paused || Voice.isMuted() || locked() || sensitive()) return;
      if (c.talking && Date.now()<deadline) {
        c.defer = setTimeout(deliver,150);
        return;
      }
      if (c.talking) return localReply(c,text);
      playReply(c,text);
    }
    if (c.events) c.defer = setTimeout(deliver,650);
    else deliver();
  }
  function localReply(c,text) {
    if (call !== c || c.paused || locked() || sensitive() || Voice.isMuted()) return;
    quiet();
    if (!Voice.localAvailable()) return status(text);
    c.localSpeech = true;
    Voice.speak(text.slice(0,1150));
  }
  function playReply(c,text) {
    if (c.remote) c.remote.enabled = true;
    // Live may say only “Done” if it already answered during the muted
    // draft. Keep the worker's actual text available for local readback.
    c.readback = {text,spoken:''};
    c.fallback = setTimeout(()=>localReply(c,text),6500);
    c.playback = setTimeout(()=>{ if(call===c) quiet(); },Math.min(90000,5500+text.length*82));
    endpoint({op:'say',id:c.id,text:text.slice(0,1150)}).catch(e => { if (call === c) end(e.message); });
  }
  function inform(text) { if (privateText(text)) return status('Sensitive text kept on screen'); status(text); say(text); }
  async function start() {
    if (call || locked()) return;
    if (sensitive()) return toast('Finish the on-screen review or leave the Vault first.');
    if (Voice.isMuted()) return toast('Unmute voice in Pocket first.');
    if (Voice.localActive()) return toast('End local voice first.');
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return toast('Open Pocket over HTTPS in a WebRTC browser.');
    const c = call = {audio:new Audio(), epoch:0, seq:0};
    c.audio.autoplay = true;
    status('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});
      if (call !== c) { stream.getTracks().forEach(t => t.stop()); return; }
      c.stream = stream;
      if (locked() || sensitive() || document.hidden) return end();
      const pc = c.pc = new RTCPeerConnection();
      const track = stream.getAudioTracks()[0];
      track.onended = () => { if (call === c) end('Microphone disconnected.'); };
      pc.addTrack(track, stream);
      c.events = pc.createDataChannel('oai-events');
      if (c.events) c.events.onmessage = event => {
        if (call !== c || c.paused || locked() || sensitive()) return;
        let d;
        try { d = JSON.parse(event.data); } catch { return; }
        if (d?.type === 'turn.done') {
          c.talking = false;
          const r = c.readback;
          if (r?.spoken) {
            const short = /^(?:done|ok(?:ay)?|sent|got it|sure|all set|confirmed)[.! ]*$/i.test(r.spoken.trim());
            if ((short && r.text.length > 15) || r.spoken.length < r.text.length/5) localReply(c,r.text);
            else {
              clearTimeout(c.playback);
              c.playback = setTimeout(()=>{ if (call===c) quiet(); },350);
            }
          }
        }
        if (d?.type === 'output_transcript.added') {
          c.talking = true;
          if (c.readback && typeof d.item?.text === 'string') {
            c.readback.spoken += d.item.text;
            clearTimeout(c.fallback);
          }
        }
        if (d?.type !== 'input_transcript.added') return;
        quiet();
        status('Listening…');
      };
      pc.ontrack = e => {
        if (call !== c) return;
        c.remote = e.track;
        c.remote.enabled = false;
        c.audio.srcObject = new MediaStream([e.track]);
        c.audio.play().catch(() => { if (call === c) end('Audio playback blocked. Check browser permissions.'); });
      };
      pc.onconnectionstatechange = () => {
        if (call !== c) return;
        if (pc.connectionState === 'failed') end('Voice disconnected. Tap Start to reconnect.');
        if (pc.connectionState === 'connected') { clearTimeout(c.timer); paint(); }
      };
      await pc.setLocalDescription(await pc.createOffer());
      if (call !== c) return;
      const result = await endpoint({op:'start',sdp:pc.localDescription.sdp});
      if (call !== c) { closeRemote(result.id); return; }
      c.id = result.id;
      c.timer = setTimeout(() => { if (call === c) end('Voice connection timed out.'); },15000);
      await pc.setRemoteDescription({type:'answer',sdp:result.sdp});
      paint();
      while (call === c) {
        const epoch = c.pauseEpoch;
        const {events} = await endpoint({op:'listen',id:c.id,after:c.seq});
        for (const event of events) {
          if (call !== c || event.seq <= c.seq) continue;
          c.seq = event.seq;
          if (c.paused || locked() || sensitive() || c.pauseEpoch !== epoch) continue;
          if (events.length > 1 && confirmSpeech(event.text)) continue;
          await hear(event.text);
        }
      }
    } catch (e) {
      if (call === c) end(e.name === 'NotAllowedError' ? 'Allow microphone access, then tap Start.' :
        e.status ? e.message : 'Voice unavailable. Check your microphone and connection.');
    }
  }

  function prepare(text) {
    if (/^(?:always allow|allow|approve|deny|don['’]t allow|do not allow)\b/i.test(text)) return inform('Use the approval on screen.');
    const id = target();
    if (!id) return inform('Open a conversation or say new Claude session.');
    if (box().value.trim() || loadOutbox(id) || tb?.attachments?.length || uploadsInFlight.get(id))
      return inform('Finish your draft or attachments first.');
    if (privateText(text)) return status('Sensitive text withheld. Use the Vault.');
    const input=box();
    input.value=text;
    input.dispatchEvent(new Event('input',{bubbles:true}));
    pending = {id,text,box:input,tapOnly:suggested(),destination:destination(),hash:location.hash,at:Date.now()};
    input.addEventListener('input',()=>{ if(pending?.box===input) pending=null; },{once:true});
    quiet();
    const tap=pending.tapOnly||nextApprovalMode()==='full'||Voice.reviewLive()||text.length>240;
    status(tap?'Tap Send':'Review');
    toast(tap?'Check the message and tap Send.':'Check the message. Say “Send it” or tap Send.');
    chime();
  }
  function submitted(id,text) {
    if (!call || !pending || pending.id!==id || pending.text!==text) return;
    pending=null;
    waiting=id; incoming='';
    status('Waiting for '+name());
  }
  function confirm() {
    const p=pending;
    if(!p || locked() || sensitive() || p.hash!==location.hash || p.id!==target() ||
       p.box!==box() || p.destination!==destination() || p.box.value!==p.text ||
       loadOutbox(p.id) || tb?.attachments?.length || uploadsInFlight.get(p.id)) {
      pending=null;
      return status('Check draft');
    }
    if(p.tapOnly||suggested()||nextApprovalMode()==='full'||Voice.reviewLive()||Date.now()-p.at>45000||p.text.length>240) {
      toast('Review the message and tap Send.'); return status('Tap Send');
    }
    ($id('send') || $id('start'))?.click();
  }
  function hear(text) {
    text=text.trim();
    const cmd=text.toLowerCase().replace(/[.,!?:]+$/,'').trim();
    if (/^(end voice|stop listening|end call|disconnect voice)$/.test(cmd)) return end();
    if (VoiceText.intent(text)==='mute') return Voice.setMuted(true);
    if (cmd==='pause voice') return pause(true);
    if (confirmSpeech(text)) return pending ? confirm() : status('Listening');
    if (/^(cancel|discard|never mind|edit)$/.test(cmd)) {
      const p=pending;
      pending=null;
      if (p && p.box===box() && p.box.value===p.text) {
        if(cmd==='edit') p.box.focus();
        else { p.box.value=''; p.box.dispatchEvent(new Event('input',{bubbles:true})); }
      }
      return status('Listening');
    }
    if (!text || /^(sand it|sent it)$/.test(cmd)) return;
    quiet();
    if (privateText(text)) { toast('Keep sensitive text in the Vault.'); return status('Listening'); }
    if (/^(?:always allow|allow|approve|deny|don['’]t allow|do not allow)\b/i.test(text))
      return inform('Use the approval on screen.');
    if (/^(?:(?:hey|hello)[ ,]+)?(?:can you hear me|are you there|are you listening|hello|hi)$/.test(cmd))
      return respond(exchange(text),'Yes, I can hear you.');
    const ask = text.match(/^ask open\s?ai[,:.?! ]+(.+)/i);
    if (ask) return discuss(ask[1]);
    const request=text.replace(/^(?:(?:could|would|can) you |I want you to )?(?:please )?/i,'');
    const delegate=request.match(/^(?:ask|tell|have|get) (claude(?: code)?|codex|open ?router|gemini|antigravity)[, :]+(?:to )?(.+)/i);
    if(delegate) {
      const provider=providerFor(delegate[1]);
      const task=briefing(delegate[2]);
      if (target() && tb?.provider===provider) return prepare(task);
      return choose(provider,task);
    }
    const create = request.match(/^(?:(?:start |open )(?:a )?(?:new )?|new )(claude(?: code)?|codex|open ?router|gemini|antigravity) (?:session|conversation|chat)(?:[.,: ]+(.+?))?[.!?]*$/i);
    if (create) {
      const task = create[2] || '';
      return choose(providerFor(create[1]),task);
    }
    if (/^(?:open|switch to) conversation /.test(cmd)) {
      const query = cmd.replace(/^(?:open|switch to) conversation /,'');
      const rows = allSessions.filter(s => s.title?.toLowerCase().includes(query));
      if (rows.length !== 1) return inform('Choose the conversation from the list.');
      location.hash = '#/chat/'+rows[0].id; return;
    }
    if (cmd === 'what is running' || cmd === 'what’s running' || cmd === "what's running") {
      const rows = allSessions.filter(s => s.state?.kind === 'running');
      return inform(rows.length ? rows.length+' running. '+rows.slice(0,3).map(s=>s.title).join('. ') : 'No running conversations in the list.');
    }
    if (chatId && $id('box')) {
      const kind = VoiceText.intent(text);
      if (kind === 'status' && !/^where are/.test(cmd)) return inform(Voice.liveStatus());
      if (kind === 'read' || kind === 'readAll' || cmd === 'read the last reply') return say(Voice.liveRead());
      if (kind === 'stop') return inform('Use Stop in the conversation to stop work.');
    }
    const dictate=text.match(/^(?:dictate|message the agent|send to (?:this conversation|the agent))[,. :]+(.+)/i);
    if(dictate) return prepare(dictate[1]);
    if(call.expect && $id('first')) {
      delete call.expect;
      return prepare(text);
    }
    // Only directives become drafts. Questions and natural follow-ups have
    // no write capabilities and can be answered even with a draft open.
    if (/^(?:(?:please|go ahead and) )?(?:build|create|implement|run|fix|edit|change|deploy|send|review|draft|test|write|update|research|investigate|install|delete|remove|save|schedule|remind|add|make|start|open|commit|publish|check|generate|launch)\b/i.test(request))
      return prepare(text);
    return discuss(text);
  }
  function providerFor(label) {
    return {claude:'claude',claudecode:'claude',codex:'codex',openrouter:'acp',gemini:'antigravity',antigravity:'antigravity'}[label.toLowerCase().replace(' ','')];
  }
  function briefing(task) {
    const last=exchanges.get(channel())?.at(-1);
    if(!last?.source || !/\b(this|that|it|those|them|above|we discussed)\b/i.test(task)) return task;
    return task+'\n\nFor context only, from my voice conversation\n'+last.text+'\n'+last.answer;
  }
  function choose(provider,task) {
    if ($id('first')) return pick(provider,task);
    call.pick={provider,task};
    location.hash='#/new';
  }
  function pick(provider,task) {
    if (!tb?.agents?.().includes(provider) || assistantMode() || box()?.value.trim() || loadOutbox(target()))
      return inform('Check the draft and select an available agent on screen.');
    tb.pickAgent(provider);
    delete call.expect;
    if (task) return prepare(task);
    call.expect=true;
    inform(name()+' selected. Check the workspace, then say your task.');
  }
  function view() {
    dock(); restore();
    if (call?.pick && $id('first') && !call.paused && !sensitive() && !locked()) { const {provider,task}=call.pick; delete call.pick; pick(provider,task); }
    paint();
  }
  function navigate() {
    pending = null;
    for(const rows of exchanges.values()) for(const row of rows) {
      if (!row.node?.isConnected) row.node=null;
    }
    if (call) {
      call.epoch++;
      delete call.expect;
      quiet();
      if (location.hash !== '#/new') delete call.pick;
      if (!call.paused) status('');
      if (/^#\/vault(?:\/|$)/.test(location.hash)) end();
    }
  }
  function result(id,ok) {
    if (!call || waiting !== id) return;
    waiting = null;
    if (id !== target() || call.paused) return;
    status('Listening');
    if (!Voice.speakLive() || sensitive()) return;
    if (!ok) say('Check the conversation. The reply did not finish.');
    else if (incoming) say(name()+' says, '+VoiceText.reply(incoming));
    incoming = '';
  }
  function bindSettings(root) {
    const b = root.querySelector('#s-openai-voice');
    if (!b) return;
    b.onclick = () => {
      localStorage.setItem(pref,enabled() ? 'off' : 'on');
      b.setAttribute('aria-pressed',String(enabled()));
      b.querySelector('.dot').classList.toggle('on',enabled());
      if (enabled()) mount(); else unmount();
    };
  }
  // A dialog can cover the bar. Keep the mic off until the owner resumes.
  function pauseForReview() {
    if (call?.stream && !call.paused && (locked() || sensitive())) pause(true);
  }
  new MutationObserver(()=>{ if(bar && !bar.isConnected) dock(); }).observe(document.getElementById('app')||document.body,{childList:true});
  new MutationObserver(pauseForReview).observe(document.body,{childList:true});
  addEventListener('storage',e => { if (e.key === pref) enabled() ? mount() : unmount(); });
  addEventListener('hashchange',()=>{ navigate(); pauseForReview(); });
  addEventListener('pagehide',()=>end());
  document.addEventListener('visibilitychange',()=>{if(document.hidden && call)end();});
  return {enabled,bindSettings,view,restore,submitted,end,active:()=>!!call, login(ok){login=ok;if(ok)mount();else unmount();},
    attention(id){if (call && id===target()) setTimeout(pauseForReview,300);},
    assistant(id,text){if(waiting===id && text)incoming=text;},
    carry(from,to){
      if(waiting===from) waiting=to;
      call?.drafts?.delete(from);
      const rows=exchanges.get(from);
      if(rows) { exchanges.delete(from); for(const row of rows) row.key=to; exchanges.set(to,rows); }
    },result};
})();
