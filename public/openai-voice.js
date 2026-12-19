/* One optional app-wide voice connection. Speech produces drafts, never worker
   instructions from an assistant event. The normal composer owns every send. */
'use strict';
window.OpenAIVoice = (() => {
  const pref = 'pc-openai-voice';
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
  const sensitive = () => /^#\/vault(?:\/|$)/.test(location.hash) ||
    document.querySelector('#approvals-open:not([hidden]), #questions-open:not([hidden])') ||
    $id('msgs')?.replyState?.kind === 'input';
  const destination = () => JSON.stringify([tb?.provider,tb?.prefs?.model,nextApprovalMode(),$id('cpath')?.value]);
  const confirmSpeech = text => /^(?:pocket[, ]+)?send (?:it|this message)\s*[.:!?]*$/i.test(text.trim());
  const privateText = text => PocketSecrets.scan(text,{mode:'message'}).length > 0;
  const title = () => $id('first') ? 'New · '+name() : target() ? name()+' · '+(chatTitle || 'Conversation') : 'OpenAI voice';
  function status(text) { message = text; paint(); }
  function paint() {
    if (!bar) return;
    Voice.paint();
    const connected = !!call?.id;
    const toggle = $id('oa-toggle');
    toggle.textContent = call ? 'End' : 'Start';
    toggle.setAttribute('aria-label',call ? 'End OpenAI voice' : 'Start OpenAI voice');
    bar.classList.toggle('connected',connected);
    $id('oa-target').textContent = call ? title() : 'OpenAI voice';
    $id('oa-status').textContent = message || (connected ? 'Listening' : call ? 'Connecting…' : 'Use your ChatGPT sign-in');
    $id('oa-mic').hidden = !connected;
    $id('oa-mic').textContent = call?.paused ? 'Resume' : 'Pause';
    $id('oa-review').hidden = !pending;
    $id('oa-draft').textContent = pending?.text || '';
  }
  function mount() {
    if (window.top !== window || !login || !enabled() || bar) return;
    bar = document.createElement('section');
    bar.id = 'oa-voice';
    bar.setAttribute('aria-label','OpenAI voice');
    bar.innerHTML = '<div class="oa-row"><svg class="i" aria-hidden="true" viewBox="0 0 24 24"><path d="M2 10v4M7 6v12M12 2v20M17 7v10M22 10v4"/></svg><div class="oa-copy"><strong id="oa-target"></strong><span role="status" id="oa-status"></span></div><button class="chip" id="oa-mic" hidden>Pause</button><button class="chip" id="oa-toggle">Start</button></div><div id="oa-review" hidden><div id="oa-draft" tabindex="0"></div><div class="oa-row"><button id="oa-cancel" class="chip">Discard</button><button id="oa-edit" class="chip">Edit</button><button id="oa-send" class="chip set">Send</button></div></div>';
    document.body.insertBefore(bar,document.querySelector('.frame'));
    $id('oa-toggle').onclick = () => call ? end() : start();
    $id('oa-mic').onclick = () => pause(!call.paused);
    $id('oa-cancel').onclick = () => { pending = null; status('Listening'); };
    $id('oa-edit').onclick = () => commit(true);
    $id('oa-send').onclick = () => commit(false);
    paint();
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
  function unmount() { end(); bar?.remove(); bar = null; }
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
    if (!call?.id || call.paused || pending || Voice.isMuted() || locked() || sensitive() || !text) return;
    if (privateText(text)) return status('Sensitive text kept on screen');
    const c = call;
    quiet();
    // A spoken confirmation can have its own automatic response. Wait for
    // that muted turn to finish before requesting the worker's readback.
    const deadline = Date.now()+9000;
    function deliver() {
      if (call!==c || c.paused || pending || Voice.isMuted() || locked() || sensitive()) return;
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
    if (call !== c || c.paused || locked() || sensitive() || pending || Voice.isMuted()) return;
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
        if (!pending && !waiting) status('Hearing you…');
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
    pending = {id,text,box:box(),destination:destination(),hash:location.hash,at:Date.now()};
    quiet();
    status(nextApprovalMode() === 'full' || Voice.reviewLive() || text.length > 240 ? 'Review and tap Send' : 'Say “send it” or edit');
    chime();
  }
  async function commit(edit) {
    const p = pending;
    if (!p) return;
    pending = null;
    if (!call?.id || call.paused || locked() || p.hash !== location.hash || p.id !== target() || p.box !== box() || p.destination !== destination() || sensitive() ||
        p.box.value.trim() || loadOutbox(p.id) || tb?.attachments?.length || uploadsInFlight.get(p.id))
      return status('Conversation or draft changed. Nothing sent.');
    if (edit) {
      p.box.value = p.text;
      p.box.dispatchEvent(new Event('input',{bubbles:true}));
      p.box.focus(); status('Edit in the message box'); return;
    }
    waiting = p.id; incoming = '';
    status('Sending to '+name()+'…');
    try {
      const ok = await Voice.sendLive(p.text);
      if (waiting === p.id && (ok === false || loadOutbox(p.id))) { waiting = null; status('Check the message box'); }
      else if (waiting === p.id) status('Waiting for '+name());
    } catch { waiting = null; status('Check delivery in the conversation'); }
  }
  function hear(text) {
    text = text.trim();
    const cmd = text.toLowerCase().replace(/[.,!?]+$/,'').trim();
    if (/^(end voice|stop listening|end call|disconnect voice)$/.test(cmd)) return end();
    if (VoiceText.intent(text) === 'mute') return Voice.setMuted(true);
    if (cmd === 'pause voice') return pause(true);
    if (pending) {
      if (confirmSpeech(text)) {
        if (nextApprovalMode() === 'full' || Voice.reviewLive() || Date.now()-pending.at > 45000 || pending.text.length > 240)
          return status('Review and tap Send');
        return commit(false);
      }
      if (cmd === 'edit') return commit(true);
      if (/^(cancel|discard|never mind)$/.test(cmd)) { pending = null; return inform('Cancelled.'); }
      return status('Draft kept. Send, edit or discard.');
    }
    if (!text || confirmSpeech(text) || /^(sand it|sent it|discard|cancel|never mind)$/.test(cmd)) return;
    quiet();
    if (privateText(text)) return status('Sensitive text withheld. Use the Vault.');
    const ask = text.match(/^ask open\s?ai[,:.?! ]+(.+)/i);
    if (ask) {
      const c=call, epoch=c.epoch;
      status('Asking OpenAI…');
      endpoint({op:'ask',id:c.id,text:ask[1]}).then(({answer}) => {
        if (c===call && c.epoch===epoch && !pending && !locked() && !sensitive()) inform(VoiceText.summary(answer));
      }).catch(e=> { if (c===call) status(e.message); });
      return;
    }
    const create = cmd.match(/^(?:(?:start |open )(?:a )?(?:new )?|new )(claude(?: code)?|codex|open ?router|gemini|antigravity) (?:session|conversation|chat)(?:[.,: ]+(.+))?$/);
    if (create) {
      const provider = {claude:'claude',claudecode:'claude',codex:'codex',openrouter:'acp',gemini:'antigravity',antigravity:'antigravity'}[create[1].replace(' ','')];
      const task = create[2] ? text.slice(create.index+create[0].length-create[2].length) : '';
      if ($id('first')) return pick(provider,task);
      call.pick = {provider,task};
      location.hash = '#/new';
      return;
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
    if (chatId && target()) {
      const kind = VoiceText.intent(text);
      if (kind === 'status') return inform(Voice.liveStatus());
      if (kind === 'read' || kind === 'readAll' || cmd === 'read the last reply') return say(Voice.liveRead());
      if (kind === 'stop' && /^(stop the turn|stop working|stop the session)$/.test(cmd)) { $id('stopb')?.click(); return; }
    }
    prepare(text);
  }
  function pick(provider,task) {
    if (!tb?.agents?.().includes(provider) || assistantMode() || box()?.value.trim() || loadOutbox(target()))
      return inform('Check the draft and select an available agent on screen.');
    tb.pickAgent(provider);
    if (task) return prepare(task);
    inform(name()+' selected. Check the workspace, then say your task.');
  }
  function view() {
    if (call?.pick && $id('first')) { const {provider,task}=call.pick; delete call.pick; pick(provider,task); }
    paint();
  }
  function navigate() {
    pending = null;
    if (call) {
      call.epoch++;
      quiet();
      if (location.hash !== '#/new') delete call.pick;
      if (!call.paused) status('');
    }
  }
  function result(id,ok) {
    if (!call || waiting !== id) return;
    waiting = null;
    if (id !== target() || pending || call.paused) return;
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
  new MutationObserver(pauseForReview).observe(document.body,{childList:true});
  addEventListener('storage',e => { if (e.key === pref) enabled() ? mount() : unmount(); });
  addEventListener('hashchange',()=>{ navigate(); pauseForReview(); });
  addEventListener('pagehide',()=>end());
  document.addEventListener('visibilitychange',()=>{if(document.hidden && call)end();});
  return {enabled,bindSettings,view,end,active:()=>!!call, login(ok){login=ok;if(ok)mount();else unmount();},
    attention(id){if (call && id===target()) setTimeout(pauseForReview,300);},
    assistant(id,text){if(waiting===id && text)incoming=text;},
    carry(from,to){if(waiting===from)waiting=to;},result};
})();
