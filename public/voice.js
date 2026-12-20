/* Device preferences and reply text for the Live call. */
'use strict';
const Voice = (() => {
  const PREF_KEY = 'pc-voice';
  const lastReply = new Map();
  const lengths = {brief:'Brief (one sentence)',normal:'Normal (about two sentences)',detailed:'Detailed (up to 1,150 characters)'};
  function prefs() {
    let p;
    try { p = JSON.parse(localStorage.getItem(PREF_KEY)); } catch {}
    return {autoEnd:p?.autoEnd!==false,cues:p?.cues===true,wait:[0,1500,3000].includes(p?.wait)?p.wait:1500,review:p?.review===true, speak:p?.speak!==false && !p?.mute,
      replyLength:Object.hasOwn(lengths,p?.replyLength) ? p.replyLength : 'normal'};
  }
  function setPref(k,v) {
    localStorage.setItem(PREF_KEY,JSON.stringify({...prefs(),[k]:v}));
  }
  const replyLength = () => prefs().replyLength;
  function latestStep() {
    const lines = document.querySelectorAll('#msgs .ledger'); const l = lines[lines.length - 1]; if (!l) return '';
    return VoiceText.stepText(l.querySelector('.name')?.textContent, l.querySelector('.det')?.textContent);
  }
  function replyText(id) {
    if (lastReply.get(id)) return lastReply.get(id);
    const all = document.querySelectorAll('#msgs .m-asst:not(.live)'); const m = all[all.length - 1]; if (!m) return '';
    const c = m.cloneNode(true); c.querySelectorAll('.copybtn,.ledgerwrap,.choices,.done-card,.explain-card,pre,table,.todo,.todos').forEach(n => n.remove());
    return (c.innerText || c.textContent || '').trim();
  }
  const replySummary = id => { const t = replyText(id); return t ? VoiceText.reply(t, replyLength() === 'brief' ? 'brief' : 'normal') : ''; }; // a status answer stays short

  function onAssistant(id, msg) {
    const text = (msg?.blocks || []).filter(b => b.t !== 'tool' && b.t !== 'todo' && b.text).map(b => b.text).join('\n\n').trim();
    if (text) lastReply.set(id, text);
    globalThis.OpenAIVoice?.assistant(id, text, msg?.blocks?.find(b=>b.t==='tool')?.name);
  }

  function settingsHTML() {
    const p = prefs();
    const toggle = (id,on,title,sub) => `<button class="opt" id="${id}" aria-pressed="${on}"><span class="dot ${on?'on':''}"></span><span>${title}<span class="sub">${sub}</span></span></button>`;
    return `<details class="settings-details" id="s-voice"><summary>Voice (beta)</summary>
      <div class="voice-settings">
        ${toggle('s-openai-voice',OpenAIVoice.enabled(),'Show GPT-Live 1.2 on this device','Use Pocket Assistant for a separate chat, or the waveform beside Send to talk only in that conversation. OpenAI receives your audio and text for speech.')}
        <p id="s-voice-state" role="status"></p>
        ${toggle('s-voice-speak',p.speak,'Speak replies','Read answers aloud in both call modes. Turn this off to listen for requests and keep answers on screen.')}
        <label class="voice-field">Spoken reply length<select id="s-voice-length">${Object.entries(lengths).map(([v,l])=>`<option value="${v}"${p.replyLength===v?' selected':''}>${l}</option>`).join('')}</select></label>
        <p class="sub">The full answer stays in the conversation. Code and tables stay on screen.</p>
        <label class="voice-field">How you talk hands-free<select id="s-voice-mode"><option value="open">Open conversation</option><option value="cues"${p.cues?' selected':''}>Cue words</option></select></label>
        <p class="sub">Open conversation sends after a pause. With cue words, start with “Pocket” and finish with “send it.” The mic streams in both modes.</p>
        <label class="voice-field" id="s-wait-row"${p.cues?' hidden':''}>Pause before sending<select id="s-voice-wait">${[[0,'Send immediately'],[1500,'1.5 seconds'],[3000,'3 seconds']].map(([v,l])=>`<option value="${v}"${p.wait===v?' selected':''}>${l}</option>`).join('')}</select></label>
        <p class="sub">Mode and pause changes apply on the next call.</p>
        ${toggle('s-voice-review',p.review,'Require a tap in review mode','In Review each message, always tap Send to confirm. Hands-free still sends automatically.')}
        ${toggle('s-voice-autoEnd',p.autoEnd,'Disconnect after two quiet minutes','Work continues. Turn off to stay connected until you end the call or reach its time limit.')}
        <p>Connected time includes waiting. Check Usage for your plan allowance. Settings apply to the next call.</p>
        <p>Say “Stop talking” to skip the current audio or “Stop work” to cancel the task. Tap the mic to mute yourself and tap again to resume.</p>
        <p>Video test sends live images to OpenAI only after you choose a source. Say “Look now” to save and send one frame to your agent.</p>
      </div></details>`;
  }
  function bindSettings(root) {
    OpenAIVoice.bindSettings(root);
    for (const key of ['speak','review','autoEnd']) {
      const el=root.querySelector('#s-voice-'+key);
      el.onclick=()=>{
        const on=!prefs()[key];
        setPref(key,on);
        el.setAttribute('aria-pressed',String(on));
        el.querySelector('.dot').classList.toggle('on',on);
        if (key==='speak') OpenAIVoice.outputChanged();
      };
    }
    root.querySelector('#s-voice-length').onchange=e=>setPref('replyLength',e.target.value);
    root.querySelector('#s-voice-mode').onchange=e=>{
      const cues=e.target.value==='cues';
      setPref('cues',cues);
      root.querySelector('#s-wait-row').hidden=cues;
    };
    root.querySelector('#s-voice-wait').onchange=e=>setPref('wait',Number(e.target.value));
    const status=root.querySelector('#s-voice-state');
    api('/voice/status').then(({openai})=>{
      status.hidden=!!openai;
      if (!openai) status.textContent='Live voice needs Codex and OpenAI voice enabled on this server.';
      root.querySelector('#s-openai-voice').disabled=!openai&&!OpenAIVoice.enabled();
    }).catch(()=>{status.textContent='Could not check voice availability.';});
  }
  return {autoEnd:()=>prefs().autoEnd,cues:()=>prefs().cues, wait:()=>prefs().wait, setSpeak(on){setPref('speak',on);OpenAIVoice.outputChanged();}, settingsHTML, bindSettings, onAssistant,
    onTurnEnd:(id,ok)=>OpenAIVoice.result(id,ok!==false),
    speakLive:()=>prefs().speak, reviewLive:()=>prefs().review, liveLength:replyLength,
    liveRead:(all=false)=>VoiceText.reply(replyText(chatId),all?'detailed':replyLength()) || 'No reply yet.',
    liveStatus:()=>composerWorking ? latestStep() || 'Working on the reply.' : 'Idle. '+replySummary(chatId)};
})();
