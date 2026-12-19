import assert from 'node:assert/strict';

// Exercise the real router and both composer paths without a microphone,
// a model or any change to the other browser fixtures.
export async function checkOpenAIVoice(browser,base) {
  const context=await browser.createBrowserContext(), p=await context.newPage();
  const errors=[], sent=[];
  p.setDefaultTimeout(8000);
  p.on('pageerror',e=>errors.push(e.message));
  try {
    await p.setViewport({width:390,height:844});
    await p.evaluateOnNewDocument(()=>{
      window.RTCPeerConnection=class {
        addTrack(){} createDataChannel(){return window.voiceDC={}} createOffer(){return {sdp:'test'}}
        setLocalDescription(d){this.localDescription=d}
        setRemoteDescription(){this.connectionState='connected';this.onconnectionstatechange()}
        close(){}
      };
      window.track={enabled:true,stop(){this.stopped=true}};
      navigator.mediaDevices.getUserMedia=async()=>({getTracks:()=>[track],getAudioTracks:()=>[track]});
      window.asks=[];window.ev=[];window.said=[];window.seq=0;window.writes=[];
      const raw=window.fetch;
      window.fetch=async(url,opt)=>{
        if(url==='/api/voice/status')return Response.json({openai:true,available:false});
        if(url==='/api/new'||String(url).endsWith('/message')){
          writes.push([url,JSON.parse(opt.body)]);
          if (window.queueNext) return Response.json({ok:true,queued:true},{status:202});
          return Response.json({id:url==='/api/new'?'cx:22222222-2222-4222-8222-222222222222':'44444444-4444-4444-8444-444444444444',ok:true},{status:202});
        }
        if(url!=='/api/openai-voice')return raw(url,opt);
        const x=JSON.parse(opt.body);
        if(x.op==='listen'){await new Promise(r=>setTimeout(r,40));return Response.json({events:ev.splice(0)})}
        if(x.op==='say')said.push(x.text);
        if(x.op==='ask')asks.push(x);
        return Response.json({id:'fake',sdp:'test'});
      };
    });
    const id='44444444-4444-4444-8444-444444444444';
    await p.goto(base+'/#/chat/'+id);
    await p.waitForSelector('#box');
    assert.equal(await p.$('#oa-toggle'),null);
    await p.evaluate(()=>{localStorage.setItem('pc-openai-voice','on');OpenAIVoice.login(true)});
    assert.equal(await p.$('#oa-toggle'),null,'the audio-only opt-in cannot share Pocket context');
    await p.evaluate(()=>{localStorage.setItem('pc-openai-voice-context','on');OpenAIVoice.login(true)});
    // The server flags suggested replies as input too. A real approval,
    // native question or unknown input state must still block the mic.
    const setReply=state=>p.evaluate(state=>{document.querySelector('#msgs').replyState=state},state);
    const suggestions={kind:'input',card:{t:'choices'}};
    for (const state of [{kind:'input'},{...suggestions,approvals:1},{...suggestions,questions:1},
      {kind:'input',card:{t:'question'}},{kind:'input',card:{t:'questions'}}]) {
      await setReply(state);
      await p.click('#oa-toggle');
      assert.equal(await p.evaluate(()=>OpenAIVoice.active()),false);
    }
    await setReply(suggestions);
    await p.click('#oa-toggle');
    await p.click('.sheet [data-v="review"]');
    await p.waitForSelector('#oa-voice.connected');
    const speak=async(...texts)=>{
      await p.evaluate(texts=>texts.forEach(text=>ev.push({seq:++seq,text})),texts);
      await p.waitForFunction(()=>!ev.length);
    };
    assert.ok(await p.$('.composer-entry #oa-voice.connected'));
    await speak('Can you hear me?');
    await p.waitForFunction(()=>said.includes('Yes, I can hear you.'));
    assert.equal(await p.$eval('#box',el=>el.value),'');
    await speak('What do you remember about our camera plan?');
    await p.waitForFunction(()=>document.querySelector('#box').value==='What do you remember about our camera plan?');
    assert.equal(await p.evaluate(()=>asks.length),0);
    await speak('Send it');
    assert.equal(await p.evaluate(()=>writes.length),0,'a pending decision requires a tap');
    await setReply({kind:'finished',card:{t:'answer'}});
    await speak('Send it');
    assert.equal(await p.evaluate(()=>writes.length),0,'a draft made during a decision stays tap-only');
    await speak('Discard');
    await p.waitForFunction(()=>!document.querySelector('#box').value);
    await speak('Which skill can search MemStem for the camera plan?', 'Send it');
    await p.waitForFunction(()=>document.querySelector('#box').value==='Which skill can search MemStem for the camera plan?');
    assert.equal(await p.evaluate(()=>writes.length),0);
    await speak('Sand it.');
    await speak('How many are offline?', 'And yesterday?');
    assert.equal(await p.evaluate(()=>asks.length),0);
    assert.equal(await p.$eval('#box',el=>el.value),'Which skill can search MemStem for the camera plan?');
    await speak('Send this message:');
    await p.waitForFunction(()=>writes.length===1);
    await p.evaluate(()=>{
      Voice.onAssistant(chatId,{blocks:[{t:'text',text:'Only this reply.'}]});
      Voice.onTurnEnd(chatId,true);
    });
    await p.waitForFunction(()=>said.includes('Claude says, Only this reply.'));
    await p.evaluate(()=>{
      Voice.localAvailable=()=>true;
      Voice.speak=text=>{window.localReplyTest=text};
      const notify=d=>voiceDC.onmessage({data:JSON.stringify(d)});
      notify({type:'output_transcript.added',item:{text:'Done.'}});
      notify({type:'turn.done'});
    });
    assert.equal(await p.evaluate(()=>window.localReplyTest),'Claude says, Only this reply.');
    await speak('Send it.');
    await p.evaluate(()=>setComposer(true));
    await speak('How many are offline now?');
    await p.waitForFunction(()=>document.querySelector('#box').value==='How many are offline now?');
    assert.equal(await p.evaluate(()=>writes.length),1);
    await speak('Discard');
    await p.evaluate(()=>setComposer(false));
    await speak('Draft to discard');
    await p.waitForFunction(()=>document.querySelector('#box').value==='Draft to discard');
    await p.evaluate(()=>{const el=document.createElement('div');el.className='scrim';document.body.append(el)});
    await p.waitForFunction(()=>!track.enabled);
    await p.evaluate(()=>document.querySelector('.scrim').remove());
    await speak('Send it');
    await p.click('#oa-mic');
    await speak('New Codex session');
    await p.waitForFunction(()=>document.querySelector('#first') && tb.provider==='codex');
    await p.evaluate(()=>localStorage.setItem('pc-voice',JSON.stringify({review:true})));
    await speak('Which cameras are online?');
    await p.waitForFunction(()=>document.querySelector('#first').value==='Which cameras are online?');
    await speak('Send it');
    assert.equal(await p.evaluate(()=>writes.length),1);
    await p.click('#start');
    await p.waitForFunction(()=>writes.length===2);
    sent.push(...await p.evaluate(()=>writes));
    assert.equal(sent[0][0],'/api/session/'+id+'/message');
    assert.equal(sent[0][1].text,'Which skill can search MemStem for the camera plan?');
    assert.equal(sent[1][0],'/api/new');
    assert.equal(sent[1][1].provider,'codex');
    assert.equal(sent[1][1].text,'Which cameras are online?');
    assert.ok(sent[1][1].cwd && sent[1][1].clientMessageId);
    // A write is captured before New receives its response. Wait for the
    // destination composer before clicking the relocated stop control.
    await p.waitForFunction(()=>location.hash.startsWith('#/chat/cx:') &&
      document.querySelector('#box')?.closest('.composer-entry')?.querySelector('#oa-voice.connected #oa-toggle'));
    // A follow-up in the Codex chat uses the same URL, options and text
    // as a keyboard message, without calling an audio-only question route.
    await p.evaluate(()=>localStorage.setItem('pc-voice',JSON.stringify({review:false})));
    await speak('Which ones were offline yesterday?');
    await p.waitForFunction(()=>document.querySelector('#box').value==='Which ones were offline yesterday?');
    await p.click('#send');
    await p.waitForFunction(()=>writes.length===3);
    const follow=await p.evaluate(()=>writes[2]);
    assert.equal(follow[0],'/api/session/cx:22222222-2222-4222-8222-222222222222/message');
    assert.equal(follow[1].text,'Which ones were offline yesterday?');
    assert.ok(follow[1].clientMessageId);
    assert.equal(await p.evaluate(()=>asks.length),0);
    await p.waitForFunction(()=>!sendsInFlight.has(chatId) && !document.querySelector('#box').value);
    await p.evaluate(()=>{window.queueNext=true;setComposer(true)});
    await speak('Check our previous notes too.');
    await p.waitForFunction(()=>document.querySelector('#box').value==='Check our previous notes too.');
    await p.click('#send');
    await p.waitForFunction(()=>document.querySelector('#oa-status').textContent==='Queued');
    await p.evaluate(()=>{
      Voice.onAssistant(chatId,{blocks:[{t:'text',text:'Earlier turn.'}]});
      Voice.onTurnEnd(chatId,true);
    });
    assert.equal(await p.$eval('#oa-status',el=>el.textContent),'Queued');
    assert.equal(await p.evaluate(()=>said.some(s=>s.includes('Earlier turn.'))),false);
    await p.waitForSelector('.composer-entry #oa-voice.connected #oa-toggle');
    await p.click('#oa-toggle');
    await p.waitForFunction(()=>track.stopped);
    assert.equal(await p.evaluate(()=>track.stopped),true);
    assert.equal(await p.evaluate(()=>OpenAIVoice.active()),false);
    // Explicit hands-free calls, even in Full access and with suggestions,
    // route directly to the existing conversation. No Send click or phrase.
    await p.evaluate(()=>{
      window.queueNext=false;
      approvalPolicy.allowFullAccess=true;
      tb.prefs.approvalMode='full';
      localStorage.setItem('pc-voice',JSON.stringify({review:true}));
      setComposer(false);
      window.said=[];
    });
    await setReply(suggestions);
    await p.click('#oa-toggle');
    await p.waitForSelector('.sheet [data-v="talk"]');
    assert.match(await p.$eval('.sheet',el=>el.textContent),/Full access/);
    assert.equal(await p.evaluate(()=>OpenAIVoice.active()),false);
    await p.click('.sheet [data-v="talk"]');
    await p.waitForSelector('#oa-voice.connected.talk');
    const before=await p.evaluate(()=>writes.length);
    const question='What did we decide about the camera plan?';
    await speak(question);
    await p.waitForFunction(n=>writes.length===n+1 && !sendsInFlight.has(chatId),{},before);
    const first=await p.evaluate(()=>writes.at(-1));
    assert.equal(first[0],follow[0]);
    assert.equal(first[1].text,question);
    assert.equal(first[1].approvalMode,'full');
    assert.equal(await p.$eval('#box',el=>el.value),'');
    await p.evaluate(()=>{
      Voice.onAssistant(chatId,{blocks:[{t:'text',text:'The camera plan used twelve cameras.'}]});
      Voice.onTurnEnd(chatId,true);
    });
    await p.waitForFunction(()=>said.includes('The camera plan used twelve cameras.'));
    await speak('The camera plan used twelve cameras.');
    assert.equal(await p.evaluate(()=>writes.length),before+1,'ignore speaker echo');
    await p.evaluate(()=>{
      voiceDC.onmessage({data:JSON.stringify({type:'input_transcript.added'})});
    });
    await speak('Use MemStem to find the original estimate.');
    await p.waitForFunction(n=>writes.length===n+2 && !sendsInFlight.has(chatId),{},before);
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].text),'Use MemStem to find the original estimate.');
    await speak('Approve');
    await speak('Send it');
    await p.type('#box','Keep this typed draft');
    await speak('Another request.');
    assert.equal(await p.$eval('#box',el=>el.value),'Keep this typed draft');
    await p.evaluate(()=>{const box=document.querySelector('#box');box.value='';box.dispatchEvent(new Event('input',{bubbles:true}))});
    await setReply({kind:'input',card:{t:'question'}});
    await speak('Yes');
    await p.evaluate(()=>OpenAIVoice.attention(chatId));
    await p.waitForFunction(()=>!track.enabled);
    await speak('Cancel everything');
    assert.equal(await p.evaluate(()=>writes.length),before+2);
    await setReply({kind:'finished',card:{t:'answer'}});
    await p.click('#oa-mic');
    await p.waitForFunction(()=>track.enabled);
    await speak('New Claude session');
    await p.waitForFunction(()=>document.querySelector('#first') && tb.provider==='claude' && track.enabled);
    await speak('Run the project check skill.');
    await p.waitForFunction(n=>writes.length===n+3,{},before);
    const launched=await p.evaluate(()=>writes.at(-1));
    assert.equal(launched[0],'/api/new');
    assert.equal(launched[1].provider,'claude');
    assert.equal(launched[1].text,'Run the project check skill.');
    await p.waitForFunction(()=>document.querySelector('#box') && track.enabled);
    await speak('End voice');
    await p.waitForFunction(()=>!OpenAIVoice.active());
    assert.equal(await p.evaluate(()=>asks.length),0);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}
