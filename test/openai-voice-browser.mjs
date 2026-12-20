import assert from 'node:assert/strict';

// Exercise the real router and both composer paths without a microphone,
// a model or any change to the other browser fixtures.
export async function checkOpenAIVoice(browser,base) {
  const context=await browser.createBrowserContext(), p=await context.newPage();
  const errors=[], sent=[];
  p.setDefaultTimeout(8000);
  p.on('pageerror',e=>errors.push(e.message));
  try {
    await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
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
        if(x.op==='reset' && window.holdNextReset){
          window.holdNextReset=false;
          await new Promise(resolve=>{window.finishReset=resolve});
        }
        if(x.op==='say')said.push(x.text);
        if(x.op==='ask')asks.push(x);
        return Response.json({id:'fake',sdp:'test'});
      };
    });
    const id='44444444-4444-4444-8444-444444444444';
    const scanVoice=async label=>{
      if(!process.env.POCKET_VOICE_SCAN)return;
      const {spawnSync}=await import('node:child_process');
      // The home URL is a prefix of every chat URL in this browser.
      const session=await p.createCDPSession();
      const {targetInfo}=await session.send('Target.getTargetInfo');
      await session.detach();
      const result=spawnSync(process.env.POCKET_VOICE_SCAN,['detect','--cdp',new URL(browser.wsEndpoint()).port,'--target',targetInfo.targetId,'--no-advisory'],{encoding:'utf8', timeout:120000});
      console.log(label,result.status,result.stdout,result.stderr);
    };
    // A phone can start the saved assistant directly after a list refresh,
    // before a chat, a composer or a desktop rail has ever been mounted.
    await p.goto(base+'/#/');
    await p.waitForSelector('.session-home');
    assert.equal(await p.$('#oa-assistant'),null,'voice stays opt-in');
    await p.evaluate(()=>localStorage.setItem('pc-openai-voice-context','on'));
    await p.reload();
    const launcher='#oa-list #oa-assistant';
    await p.waitForSelector(launcher,{visible:true});
    await p.tap('[data-filter=attention]');
    await p.waitForSelector('[data-filter=attention][aria-pressed=true]');
    await p.evaluate(()=>PocketTheme.setPreference('dark'));
    assert.ok(await p.$eval(launcher,b=>b.offsetHeight>=44 && b.innerText.includes('Pocket Assistant')));
    assert.equal(await p.$('#box,#first,#oa-rail'),null);
    await scanVoice('Voice list scan');
    if(process.env.POCKET_SCREENSHOTS)await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/voice-list.png'});
    await p.evaluate(()=>{
      const first=window.fetch;
      window.fetch=(url,opt)=>url==='/api/voice/assistant'?Response.json({id:null,active:false}):first(url,opt);
    });
    await p.tap(launcher);
    await p.waitForSelector('.sheet [data-v=review]');
    assert.match(await p.$eval('.sheet',e=>e.textContent),/Talk to Pocket Assistant/);
    assert.equal(await p.evaluate(()=>OpenAIVoice.active()),false);
    await p.tap('.sheet [data-v=review]');
    await p.waitForSelector('#oa-list .sidebar-call.connected',{visible:true});
    assert.equal(await p.$(launcher),null);
    await p.setViewport({width:320,height:640,isMobile:true,hasTouch:true});
    assert.ok(await p.$eval('#oa-list',el=>el.scrollWidth<=el.clientWidth));
    await scanVoice('Voice list call scan');
    if(process.env.POCKET_SCREENSHOTS)await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/voice-list-call.png'});
    await p.evaluate(id=>location.hash='#/chat/'+id,id);
    await p.waitForSelector('#oa-slot .sidebar-call.connected',{visible:true});
    await p.evaluate(()=>location.hash='#/');
    await p.waitForSelector('#oa-list .sidebar-call.connected',{visible:true});
    await p.tap('#oa-toggle');
    await p.waitForSelector(launcher,{visible:true});
    assert.equal(await p.evaluate(()=>writes.length),0);
    await p.evaluate(()=>{
      localStorage.removeItem('pc-openai-voice-context');
      PocketTheme.setPreference('system');
    });
    await p.setViewport({width:390,height:844});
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
    assert.ok(await p.$('#oa-slot #oa-voice.connected'));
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

      const notify=d=>voiceDC.onmessage({data:JSON.stringify(d)});
      notify({type:'output_transcript.added',item:{text:'Done.'}});
      notify({type:'turn.done'});
    });
    assert.equal(await p.$eval('#oa-status',e=>e.textContent),'Read on screen');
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
    await p.waitForFunction(()=>track.enabled);
    // A new composer can render before the old microphone poll is retired.
    // Hold the reset to exercise that interval without relying on network timing.
    await p.evaluate(()=>{window.holdNextReset=true});
    await speak('New Codex session');
    await p.waitForFunction(()=>document.querySelector('#first') && tb.provider==='codex' && !!window.finishReset);
    assert.equal(await p.evaluate(()=>track.enabled),false,'keep the mic off during the switch');
    await p.evaluate(()=>window.finishReset());
    await p.waitForFunction(()=>track.enabled);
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
      document.querySelector('#box')?.closest('.composerwrap')?.querySelector('#oa-voice.connected #oa-toggle'));
    // A follow-up in the Codex chat uses the same URL, options and text
    // as a keyboard message, without calling an audio-only question route.
    await p.waitForFunction(()=>track.enabled);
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
    await p.waitForSelector('#oa-slot #oa-voice.connected #oa-toggle');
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
    for(const mode of ['review','full']){
      await p.click('.sheet [data-v=access]');
      await p.click('.sheet [data-v='+mode+']');
      await p.waitForSelector('.sheet [data-v=talk]');
      assert.equal(await p.evaluate(()=>tb.prefs.approvalMode),mode);
      assert.equal(await p.evaluate(()=>OpenAIVoice.active()),false);
    }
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
    // Each call stays in its own conversation. Exercise the real mic analyser with
    // a synthetic sound, and use a canvas for both consented video sources.
    await p.setViewport({width:1380,height:900});
    await p.evaluate(()=>{
      localStorage.setItem('pc-rail','open');
      localStorage.setItem('pc-voice',JSON.stringify({cues:true,replyLength:'brief'}));
      window.opens=0;window.frameUploads=0;
      const ctx=new AudioContext(), out=ctx.createMediaStreamDestination(), osc=ctx.createOscillator();
      osc.connect(out);osc.start();
      window.track=out.stream.getAudioTracks()[0];
      const picture=()=>{
        const canvas=document.createElement('canvas');
        canvas.width=320; canvas.height=180;
        const pen=canvas.getContext('2d');
        pen.fillStyle='white';pen.fillRect(0,0,320,180);
        pen.fillStyle='black';pen.font='50px sans-serif';pen.fillText('7306',70,100);
        const stream=canvas.captureStream(10);
        window.pic=stream.getVideoTracks()[0];
        return stream;
      };
      navigator.mediaDevices.getUserMedia=async opts=>{
        if (opts.audio) {opens++;await ctx.resume();const stream=out.stream.clone();window.track=stream.getAudioTracks()[0];return stream;}
        const s=picture();pic.getSettings=()=>({facingMode:opts.video.facingMode.ideal});return s;
      };
      navigator.mediaDevices.getDisplayMedia=async()=>picture();
      RTCPeerConnection.prototype.addTransceiver=function(kind,opts) {
        this.tx={currentDirection:opts.direction,sender:{
          replaceTrack:async t=>{window.shared=t;},
          getStats:async()=>new Map([[1,{type:'outbound-rtp',kind,bytesSent:1000}]])}};
        return this.tx;
      };
      RTCPeerConnection.prototype.getTransceivers=function(){return [this.tx];};
      const previous=window.fetch;
      window.fetch=async(url,opt)=>{
        if(url==='/api/upload'){
          if(opt.body.type!=='image/jpeg')throw Error('invalid frame');
          frameUploads++;return Response.json({path:'/fixture/upload.jpg',name:'live-frame.jpg'});
        }
        return previous(url,opt);
      };
      openSessions=[];
      rememberTab('44444444-4444-4444-8444-444444444444','Monthly warehouse summary');
      rememberTab(chatId,'Current chat');
      paintOpenSessions();
    });
    await p.waitForSelector('#oa-rail #oa-assistant');
    await p.waitForSelector('.composer-entry #oa-toggle');
    await p.click('#oa-toggle');
    await p.click('[data-v=video]');
    await p.waitForSelector('#oa-voice.hearing');
    assert.equal(await p.evaluate(()=>window.pic),undefined);
    const count=await p.evaluate(()=>writes.length);
    await speak('Do this other thing.');
    await speak("Pocket, start a draft. Don't send it.");
    await speak('Send it.');
    assert.equal(await p.evaluate(()=>writes.length),count);
    await speak('Pocket, the first half.');
    await p.waitForFunction(()=>document.querySelector('#oa-status').title.includes('first half'));
    assert.equal(await p.evaluate(()=>writes.length),count);
    await p.click('#oa-mic');
    assert.equal(await p.evaluate(()=>track.enabled),false);
    assert.equal(await p.$('#oa-voice.hearing'),null);
    await p.click('#oa-mic');
    await p.waitForFunction(()=>track.enabled);
    await speak('Send it.');
    assert.equal(await p.evaluate(()=>writes.length),count);
    await p.evaluate(id=>clearDraft(id),id);
    await speak('Pocket, session one. Send it.');
    await p.waitForFunction(id=>chatId===id && !!document.querySelector('#box') && track.enabled,{},id);
    await p.waitForFunction(()=>!OpenAIVoice.active());
    assert.equal(await p.evaluate(()=>track.readyState),'ended');
    await p.click('#oa-toggle');
    await p.click('[data-v=video]');
    await p.waitForSelector('#oa-voice.hearing');
    await p.waitForFunction(()=>document.querySelector('#oa-name').textContent.startsWith('1 ·'));
    assert.deepEqual(await p.$$eval('.open-session .tab-number',els=>els.map(e=>e.dataset.number)),['1','2']);
    await p.click('#oa-destination');
    await p.waitForFunction(()=>!track.enabled);
    await p.keyboard.press('Escape');
    await p.waitForFunction(()=>track.enabled);
    await speak('Pocket, can you review');
    await speak('the camera plan? Send it.');
    await p.waitForFunction(n=>writes.length===n+1 && !sendsInFlight.has(chatId),{},count);
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].text),'can you review the camera plan?');
    await p.evaluate(()=>{
      Voice.onAssistant(chatId,{blocks:[{t:'text',text:'There are twelve cameras on this floor. Two are offline.'}]});
      Voice.onTurnEnd(chatId,true);
    });
    await p.waitForFunction(()=>said.at(-1)==='There are twelve cameras on this floor.');
    await p.click('#oa-mic');
    assert.ok(await p.$eval('#oa-skip',b=>!b.hidden),'mic mute does not stop playback');
    await p.click('#oa-skip');
    assert.equal(await p.evaluate(()=>track.enabled),false);
    await p.click('#oa-mic');
    await p.waitForFunction(()=>track.enabled);
    await p.click('#oa-sound');
    assert.equal(await p.evaluate(()=>Voice.speakLive()),false);
    assert.equal(await p.evaluate(()=>track.enabled),true);
    await p.click('#oa-sound');
    assert.equal(await p.$eval('#oa-lines',el=>el.childElementCount),0,'no transcript mirror');
    await p.click('#oa-camera');
    await p.waitForFunction(()=>document.querySelector('#oa-video video').readyState>=2);
    assert.equal(await p.evaluate(()=>shared===pic && !frameUploads),true);
    await p.click('#oa-flip');
    await p.waitForFunction(()=>shared?.getSettings().facingMode==='user' && document.querySelector('video').readyState>=2);
    if (process.env.POCKET_SCREENSHOTS) await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/live-desktop.png'});
    await p.evaluate(()=>setComposer(false));
    await speak('Pocket, look now, read the digits. Send it.');
    await p.waitForFunction(()=>frameUploads===1 && writes.at(-1)[1].attachments?.length===1);
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].attachments[0]),"/fixture/upload.jpg");
    await p.click('#oa-unshare');
    assert.equal(await p.evaluate(()=>pic.readyState),'ended');
    await p.click('#oa-screen');
    await p.waitForFunction(()=>shared && document.querySelector('#oa-video video').readyState>=2);
    await p.setViewport({width:360,height:800});
    await p.waitForSelector('#oa-slot #oa-mic',{visible:true});
    assert.ok(await p.$eval('#oa-voice',el=>el.scrollWidth<=el.clientWidth));
    if (process.env.POCKET_SCREENSHOTS) await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/live-phone.png'});
    await speak("Pocket, we're working on tab two. Send it.");
    await p.waitForFunction(id=>chatId!==id && chatId && track.enabled && pic.readyState==='ended',{},id);
    assert.equal(await p.evaluate(()=>opens),2);
    assert.doesNotMatch(await p.$eval('#oa-lines',e=>e.textContent),/twelve cameras/);
    await p.waitForFunction(()=>!OpenAIVoice.active());
    assert.equal(await p.evaluate(()=>track.readyState),'ended');
    // The independent assistant uses a real, different thread. No draft,
    // provider or readback from the foreground conversation can leak across.
    await p.setViewport({width:1440,height:900});
    await p.evaluate(()=>{
      localStorage.setItem('pc-voice',JSON.stringify({replyLength:'brief'}));
      const first=window.fetch;
      window.assistantId='cx:99999999-9999-4999-8999-999999999999';
      window.assistantMessages=[];
      approvalPolicy={defaultMode:'full',allowFullAccess:true};
      tb.prefs.approvalMode='review'; // The visible chat cannot cap a separate call.
      window.fetch=async(url,opt)=>{
        if(url==='/api/approval-policy')return Response.json({defaultMode:'full',allowFullAccess:true});
        if(url==='/api/codex/models')return Response.json({models:[{id:'gpt-6-astra',label:'GPT-6 Astra',efforts:['medium','high']}]});
        if(url==='/api/projects')return Response.json({projects:['/srv/warehouse','/srv/truck']});

        if(url==='/api/voice/conversations')return window.failVoiceStatus ? Response.json({}, {status:503}) :
          Response.json({sessions:window.freshVoiceRows||[]});
        if(url==='/api/openai-voice'){
          const op=JSON.parse(opt.body);
          if(op.op==='say' && /^I’ll check |^Yes, I can hear you\. I’ll check /.test(op.text)){
            setTimeout(()=>{
              voiceDC.onmessage({data:JSON.stringify({type:'output_transcript.added',item:{text:op.text}})});
              voiceDC.onmessage({data:JSON.stringify({type:'turn.done'})});
            },50);
          }
        }
        if(url==='/api/voice/assistant')return Response.json({id:assistantMessages.length?assistantId:null,active:!!(window.waitingReview || window.workingVoice),activity:window.testActivity,
          state:window.waitingReview?{kind:'input',approvals:1}:undefined});
        if(url==='/api/session/'+encodeURIComponent(assistantId))
          return Response.json({id:assistantId,messages:assistantMessages,active:false});
        if(url==='/api/new'||String(url).endsWith('/message')){
          const b=JSON.parse(opt.body);
          if(b.voiceSidebar){
            writes.push([url,b]);
            assistantMessages.push({role:'user',text:b.text},{role:'assistant',blocks:[{t:'text',text:'Sidebar answer only.'}]});
            return Response.json({id:assistantId,ok:true,steered:!!b.voiceParent},{status:202});
          }
        }
        return first(url,opt);
      };
    });
    await p.waitForSelector('#oa-assistant',{visible:true});
    await p.type('#box','Preserve this draft');
    let baseline=await p.evaluate(()=>writes.length);
    await p.click('#oa-assistant');
    await p.waitForSelector('[data-v=talk]');
    assert.match(await p.$eval('.sheet',e=>e.textContent),/Full access is on/);
    assert.match(await p.$eval('[data-v=access]',e=>e.textContent),/Full access/);
    const settleSheet=()=>p.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
    await settleSheet();
    await scanVoice('Voice start scan');
    if(process.env.POCKET_SCREENSHOTS)await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/access-start.png'});
    await p.click('[data-v=access]');
    await p.click('[data-v=review]');
    await p.waitForSelector('[data-v=talk]');
    assert.match(await p.$eval('[data-v=access]',e=>e.textContent),/Review actions/);
    await p.click('[data-v=access]');
    await p.click('[data-v=full]');
    await p.waitForSelector('[data-v=talk]');
    assert.equal(await p.evaluate(()=>OpenAIVoice.active()),false,'access selection never starts capture');
    assert.equal(await p.evaluate(()=>tb.prefs.approvalMode),'review');
    await p.click('[data-v=talk]');
    await p.waitForSelector('#oa-rail #oa-voice.connected');
    await p.waitForFunction(()=>document.querySelector('#oa-status').textContent==='Hands-free');
    await p.evaluate(()=>{
      window.oldRows=allSessions;
      allSessions=[{id:chatId,title:'Outdated list',state:{kind:'running'}}];
      window.freshVoiceRows=[
        {id:chatId,title:'Warehouse inventory',activity:'running'},
        {id:'scheduled-job',title:'Overnight inventory',activity:'unattended'},
        {id:'approval-needed',title:'Review the quote',activity:'input'}
      ];
      said.length=0;
    });
    await speak('Can you hear me right now?');
    await p.waitForFunction(()=>said.at(-1)==='Yes, I can hear you.');
    await speak("Okay, so we have a side session that's running right now. Can you tell me what it's doing  Can you hear me Why didn't you respond when I asked a question");
    await p.waitForFunction(()=>said.at(-1).includes('Warehouse inventory'));
    assert.equal(await p.evaluate(()=>writes.length),baseline,'session status and mic checks stay local');
    await p.evaluate(()=>{said.length=0;});
    await speak('Can you tell me what sessions I have running here Can you hear me');
    await p.waitForFunction(()=>said.at(-1)?.includes('Warehouse inventory'));
    assert.equal(await p.evaluate(()=>writes.length),baseline);
    await p.evaluate(()=>{said.length=0;});
    await speak('Okay, well, can you tell me what the status is of any other session that is running or waiting on me');
    await p.waitForFunction(()=>said.at(-1)?.includes('Review the quote'));
    const statusReplies=await p.evaluate(()=>said);
    assert.equal(statusReplies[0],'I’ll check the current session status.');
    assert.match(statusReplies.at(-1),/1 other conversation is running. Warehouse inventory. Separately, 1 unattended run is active. Overnight inventory. 1 conversation needs your input. Review the quote./);
    assert.doesNotMatch(statusReplies.at(-1),/Outdated list/);
    assert.equal(await p.evaluate(()=>writes.length),baseline);
    await p.evaluate(()=>{window.failVoiceStatus=true;});
    await speak('How many sessions are currently running in Pocket Code?');
    await p.waitForFunction(()=>said.at(-1)?.includes('couldn’t confirm the current session status'));
    await p.evaluate(()=>{window.failVoiceStatus=false;});
    await p.evaluate(()=>{allSessions=oldRows;});
    await speak('What did we decide about the truck?');
    await p.waitForSelector('#voice-launch',{visible:true});
    assert.equal(await p.$eval('#voice-launch select[name=model]',e=>e.value),'');
    assert.equal(await p.$eval('#voice-launch select[name=workspace] option:nth-child(2)',e=>e.value),'/srv/truck');
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(()=>writes.length),baseline,'cancel leaves the sidebar unsaved');
    await p.waitForFunction(()=>track.enabled);
    await speak('What did we decide about the truck?');
    await p.waitForSelector('#voice-launch',{visible:true});
    await settleSheet();
    await scanVoice('Voice launch scan');
    await p.select('#voice-launch select[name=model]','gpt-6-astra');
    await p.select('#voice-launch select[name=effort]','high');
    await p.select('#voice-launch select[name=workspace]','/srv/truck');
    await p.click('#voice-launch [type=submit]');
    await p.waitForSelector('#voice-launch-start',{visible:true});
    assert.match(await p.$eval('#voice-launch-summary',e=>e.textContent),/GPT-6 Astra · High · \/srv\/truck/);
    assert.equal(await p.evaluate(()=>writes.length),baseline,'review does not start a session');
    await p.click('#voice-launch-start');
    await p.waitForFunction(()=>said.includes('Sidebar answer only.'));
    assert.equal(await p.$eval('#box',b=>b.value),'Preserve this draft');
    assert.equal(await p.evaluate(()=>writes.length),baseline+1);
    assert.equal(await p.evaluate(()=>writes.at(-1)[0]),'/api/new');
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].approvalMode),'full');
    assert.deepEqual(await p.evaluate(()=>{
      const {model,effort,cwd,confirmStart}=writes.at(-1)[1];
      return [model,effort,cwd,confirmStart];
    }),['gpt-6-astra','high','/srv/truck',true]);
    assert.ok(await p.$('.composer-entry #oa-here'));
    assert.doesNotMatch(await p.$eval('#msgs',e=>e.textContent),/the truck|Sidebar answer/);
    await p.click('#oa-expand');
    await p.click('#oa-skip');
    if(process.env.POCKET_SCREENSHOTS)await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/voice-sidebar.png'});
    await scanVoice('Voice sidebar scan');
    await speak('Read tab one.');
    await p.waitForFunction(()=>document.querySelector('#oa-lines').innerText.includes('Monthly warehouse'));
    assert.equal(await p.evaluate(()=>writes.length),baseline+1);
    await p.evaluate(id=>{location.hash='#/chat/'+id},id);
    await p.waitForFunction(id=>chatId===id && !!document.querySelector('#box') && track.enabled,{},id);
    await p.waitForSelector('#oa-rail #oa-voice.connected');
    // Discussion and correction should use the browser's own tab order,
    // even though the agent has no window and the sidebar has its own ID.
    await p.evaluate(()=>{
      window.originalRows=allSessions;
      window.firstTab=orderedOpenSessions()[0].id;
      allSessions=[{id:firstTab,title:'Pocket Code Voice'},...allSessions.filter(s=>s.id!==firstTab)];
      said.length=0;
    });
    await speak('Okay. I’d like to talk about the tab one project. Can you tell me where we stand on that');
    await p.waitForFunction(()=>said.at(-1)?.includes('Pocket Code Voice'));
    await p.evaluate(()=>{said.length=0;});
    await speak('No, we’re looking in Pocket code at session number one, labeled Pocket Code Voice');
    await p.waitForFunction(()=>said.at(-1)?.includes('Pocket Code Voice'));
    assert.equal(await p.evaluate(()=>writes.length),baseline+1);
    await p.evaluate(()=>{allSessions=originalRows;window.workingVoice=true;said.length=0;});
    await speak('Please check our last decision.');
    await p.waitForFunction(n=>writes.length===n+2,{},baseline);
    assert.equal(await p.evaluate(()=>writes.at(-1)[0]==='/api/session/'+encodeURIComponent(assistantId)+'/message'),true);
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].voiceFocus===firstTab),true);
    await p.waitForFunction(()=>said.includes('I’ll check that now.'));
    const finishSpeech=()=>p.evaluate(()=>{
      voiceDC.onmessage({data:JSON.stringify({type:'output_transcript.added',item:{text:said.at(-1)}})});
      voiceDC.onmessage({data:JSON.stringify({type:'turn.done'})});
    });
    await finishSpeech();
    await p.evaluate(()=>{
      window.testActivity='memory';
      window.realNow=Date.now;
      Date.now=()=>realNow()+9000;
    });
    await p.waitForFunction(()=>said.includes('I’m searching MemStem.'));
    await finishSpeech();
    await p.evaluate(()=>{Date.now=()=>realNow()+25000;});
    await p.waitForFunction(()=>said.at(-1)?.includes('still working on that'));
    await speak('Are you still working?');
    await p.waitForFunction(()=>said.filter(t=>t==='I’m searching MemStem.').length===2);
    assert.equal(await p.evaluate(()=>writes.length),baseline+2);
    await speak('Include last week too.');
    await p.waitForFunction(()=>said.includes('Got it. I’ll include that.'));
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].voiceParent===writes.at(-2)[1].clientMessageId),true);
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].approvalMode),'full');
    await p.click('#oa-skip');
    const skipped=await p.evaluate(()=>{Date.now=()=>realNow()+62000;return said.length;});
    await p.waitForFunction(()=>document.querySelector('#oa-status').textContent.includes('seconds'));
    assert.equal(await p.evaluate(()=>said.length),skipped,'skip silences automated updates for this request');
    await p.evaluate(()=>{window.workingVoice=false;window.testActivity='';Date.now=realNow;});
    await p.waitForFunction(()=>said.at(-1)==='Sidebar answer only.');
    baseline++;
    await p.evaluate(id=>setPrefs(id,{...getPrefs(id),approvalMode:'full'}),id);
    await speak('Ask tab one to run only the tests.');
    await p.waitForSelector('[data-v=send]');
    assert.equal(await p.evaluate(()=>writes.length),baseline+2);
    assert.match(await p.$eval('.sheet',el=>el.textContent),/run only the tests/);
    await p.click('[data-v=send]');
    await p.waitForFunction(n=>writes.length===n+3 && track.enabled,{},baseline);
    const handoff=await p.evaluate(()=>writes.at(-1));
    assert.equal(handoff[0],'/api/session/'+id+'/message');
    assert.equal(handoff[1].text,'run only the tests.');
    assert.equal(handoff[1].voiceRelay,true);
    assert.equal(handoff[1].approvalMode,'full');
    await p.evaluate(()=>{const key=orderedOpenSessions()[1].id;setPrefs(key,{...getPrefs(key),approvalMode:'review'});});
    await speak('Tell tab two to check the inventory.');
    await p.waitForSelector('[data-v=send]');
    assert.match(await p.$eval('.sheet',el=>el.textContent),/Review actions/);
    await p.evaluate(()=>{window.oldOpen=openSessions;openSessions=[];});
    await p.click('[data-v=send]');
    await p.waitForFunction(()=>document.querySelector('#oa-lines').innerText.includes('destination changed'));
    assert.equal(await p.evaluate(()=>writes.length),baseline+3);
    await p.evaluate(()=>{openSessions=oldOpen;});
    await p.evaluate(()=>openBeside('cx:22222222-2222-4222-8222-222222222222'));
    const pane=await (await p.waitForSelector('#panes iframe')).contentFrame();
    await pane.waitForSelector('.composer-entry #oa-toggle',{visible:true,timeout:5000});
    assert.equal(await pane.$('#oa-assistant'),null);
    await pane.click('#oa-toggle');
    await pane.click('[data-v=talk]');
    await pane.waitForSelector('#oa-slot #oa-voice.connected',{timeout:5000});
    assert.equal(await p.evaluate(()=>OpenAIVoice.active()),false);
    assert.equal(await p.evaluate(()=>track.readyState),'ended');
    await pane.waitForSelector('#box');
    assert.equal(await pane.$eval('#box',el=>el.value),'Preserve this draft');
    await pane.evaluate(()=>ev.push({seq:++seq,text:'Do not overwrite that.'}));
    await pane.waitForFunction(()=>said.includes('Finish your draft or attachments first.'),{timeout:5000});
    assert.equal(await pane.evaluate(()=>writes.length),0);
    await pane.evaluate(()=>{
      const box=document.querySelector('#box');
      box.value=''; box.dispatchEvent(new Event('input',{bubbles:true}));
      ev.push({seq:++seq,text:'Only in the split.'});
    });
    await pane.waitForFunction(()=>writes.length===1,{timeout:5000});
    assert.equal(await pane.evaluate(()=>writes[0][0]),'/api/session/cx:22222222-2222-4222-8222-222222222222/message');
    assert.equal(await p.evaluate(()=>writes.length),baseline+3);
    await pane.evaluate(()=>{const now=Date.now();Date.now=()=>now+121000;});
    await pane.waitForFunction(()=>!OpenAIVoice.active(),{timeout:5000});
    assert.equal(await pane.evaluate(()=>track.stopped),true);
    await p.evaluate(()=>closePane(splitPanes[0].key));
    // On mobile the same composer menu offers a distinct assistant call.
    await p.setViewport({width:360,height:800});
    await p.waitForSelector('.composer-entry #oa-toggle',{visible:true});
    await p.click('#oa-toggle');
    await p.click('[data-v=sidebar]');
    await p.waitForSelector('[data-v=access]');
    assert.equal(await p.evaluate(()=>getPrefs(assistantId).approvalMode),'full');
    await settleSheet();
    if(process.env.POCKET_SCREENSHOTS)await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/access-phone.png'});
    await p.click('[data-v=access]');
    await p.click('[data-v=review]');
    await p.waitForSelector('[data-v=talk]');
    await p.waitForSelector('[data-v=review]');
    assert.match(await p.$eval('.sheet',e=>e.textContent),/Review actions is on/);
    await p.click('[data-v=review]');
    await p.waitForSelector('.sidebar-call.connected');
    await p.waitForFunction(()=>document.querySelector('#oa-lines').innerText.includes('Sidebar answer only.'));
    await speak('Start a new session to review the warehouse.');
    await p.waitForFunction(()=>document.querySelector('#oa-compose input').value.includes('review the warehouse'));
    await p.click('#oa-compose button');
    await p.waitForSelector('#voice-launch',{visible:true});
    assert.match(await p.$eval('.voice-launch-sheet h2',e=>e.textContent),/Start a new session/);
    assert.ok(await p.$eval('.voice-launch-sheet',el=>el.scrollWidth<=el.clientWidth));
    await p.select('#voice-launch select[name=model]','gpt-6-astra');
    await p.select('#voice-launch select[name=effort]','medium');
    await p.select('#voice-launch select[name=workspace]','/srv/warehouse');
    await p.click('#voice-launch [type=submit]');
    assert.equal(await p.evaluate(()=>writes.length),baseline+3,'a separate session still needs Start');
    await p.click('.voice-launch-sheet .sheet-close');
    await p.waitForFunction(()=>track.enabled);
    await speak('Review before posting.');
    await p.waitForFunction(()=>document.querySelector('#oa-compose input').value==='Review before posting.');
    await speak('Send it');
    assert.equal(await p.evaluate(()=>writes.length),baseline+3);
    assert.equal(await p.$eval('#box',el=>el.value),'');
    assert.ok(await p.$eval('#oa-voice',el=>el.scrollWidth<=el.clientWidth));
    if(process.env.POCKET_SCREENSHOTS)await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/voice-assistant-phone.png'});
    await p.evaluate(()=>{window.waitingReview=true;});
    await p.click('#oa-compose button');
    await p.waitForFunction(n=>writes.length===n+4,{},baseline);
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].voiceSidebar),true);
    assert.equal(await p.evaluate(()=>writes.at(-1)[1].approvalMode),'review');
    await p.waitForFunction(()=>!track.enabled && said.at(-1)?.includes('microphone is paused'));
    await speak('Approve');
    assert.equal(await p.evaluate(()=>writes.length),baseline+4);
    await p.click('#oa-toggle');
    await p.evaluate(()=>settingsSheet({category:'voice'}));
    await p.waitForSelector('#s-voice-mode',{visible:true});
    assert.equal(await p.$('#s-voice-voice,#hfb,#micb,#s-voice-vocab'),null);
    await p.select('#s-voice-mode','open');
    await p.select('#s-voice-wait','3000');
    assert.equal(await p.evaluate(()=>Voice.wait()),3000);
    if (process.env.POCKET_SCREENSHOTS) {
      await p.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
      await p.screenshot({path:process.env.POCKET_SCREENSHOTS+'/live-settings.png'});
    }
    assert.deepEqual(errors,[]);
  } catch (error) {
    console.error('Voice fixture', await p.evaluate(()=>({said:said.slice(-5), lines:document.querySelector('#oa-lines')?.innerText, writes:writes.length})).catch(()=>null));
    throw error;
  } finally { await context.close(); }
}
