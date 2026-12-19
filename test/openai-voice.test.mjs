import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {OpenAIVoice} from '../openai-voice.mjs';

const sdp = 'v=0\r\nm=audio 9 test\r\nm=application 9 test\r\n';
function fixture(t, type='chatgpt', options) {
  const calls = [];
  let client, thread = 0;
  const service = new OpenAIVoice(class {
    constructor(opts) { client = this; Object.assign(this,opts); }
    async init() {}
    close() { this.closed = true; }
    async request(method, params) {
      calls.push([method,params]);
      if (method==='account/read') return {account:{type}};
      if (method==='config/read') return {config:{mcp_servers:{test:{}}}};
      if (method==='thread/start') return {thread:{id:'t'+(++thread)}};
      if (method==='thread/realtime/start') this.onNotify('thread/realtime/sdp',{threadId:params.threadId,sdp:'answer'});
      return {};
    }
  },options);
  t.after(()=>service.close(undefined,true));
  return {service, calls, client:()=>client};
}
test('refuses unrequested video, API billing and access without a session', async t=>{
  const {service,client,calls}=fixture(t,'apiKey');
  await assert.rejects(service.start(sdp+'m=video 9 test'),{status:400});
  await assert.rejects(service.start(sdp),{status:403});
  assert.equal(calls.length,1);
  assert.equal(client().closed,true);
  assert.equal(fs.existsSync(client().cwd),false);
  await assert.rejects(service.handle({op:'listen',after:0}),{status:410});
});
test('only user finals reach the browser and only the speech relay gets interrupted',async t=>{
  const {service,client,calls}=fixture(t);
  const {id,sdp:answer}=await service.handle({op:'start',sdp});
  assert.equal(answer,'answer');
  assert.equal(client().env.OPENAI_API_KEY,undefined);
  const [,cfg]=calls.find(([m])=>m==='thread/start');
  assert.match(calls.find(([m])=>m==='thread/realtime/start')[1].prompt,/neutral General American/);
  assert.equal(cfg.ephemeral,true);
  assert.equal(cfg.sandbox,'read-only');
  assert.equal(cfg.config.mcp_servers.test.enabled,false);
  await assert.rejects(service.start(sdp),{status:409});
  await assert.rejects(service.handle({op:'end',id:'other'}),{status:410});
  await assert.rejects(service.handle({op:'turn/start',id}),{status:400});
  const listen=after=>service.handle({op:'listen',id,after});
  const pending=listen(0);
  await assert.rejects(listen(0),{status:409});
  for(const threadId of ['worker','t1']) client().onNotify('turn/started',{threadId,turn:{id:'test'}});
  assert.deepEqual(calls.filter(([m])=>m==='turn/interrupt'),[['turn/interrupt',{threadId:'t1',turnId:'test'}]]);
  for(const role of ['assistant','user','user']) client().onNotify('thread/realtime/transcript/done',
    {threadId:'t1',role,itemId:'i1',transcript:'Hello'});
  assert.deepEqual(await pending,{events:[{seq:1,text:'Hello'}]});
  assert.deepEqual(await listen(0),{events:[{seq:1,text:'Hello'}]});
  await assert.rejects(listen(2),{status:400});
  await service.handle({op:'say',id,text:'Hi',threadId:'worker'});
  assert.equal(calls.at(-1)[0],'thread/realtime/appendSpeech');
  assert.equal(calls.at(-1)[1].threadId,'t1');
  assert.match(calls.at(-1)[1].text,/neutral General American/);
  assert.match(calls.at(-1)[1].text,/Hi$/);
  // Even a stale browser cannot start a second assistant or send its own
  // context into a separate thread via the audio endpoint.
  await assert.rejects(service.handle({op:'ask',id,text:'Search MemStem',session:'worker'}),{status:400});
  assert.equal(calls.filter(([m])=>m==='thread/start').length,1);
  assert.equal(calls.some(([m])=>m==='turn/start'),false);
  const final=listen(1);
  await service.handle({op:'end',id});
  await assert.rejects(final,{status:410});
  assert.equal(client().closed,true);
});
test('an abandoned call closes and frees the voice slot',async t=>{
  const {service,client}=fixture(t,'chatgpt',{idleMs:10});
  const {id}=await service.start(sdp);
  await sleep(50);
  assert.equal(client().closed,true);
  assert.notEqual((await service.start(sdp)).id,id);
});

test('hands-free resets discard partial speech and late duplicate finals across destinations',async t=>{
  const {service,client}=fixture(t);
  const {id}=await service.start(sdp);
  const notify=(phase,itemId,transcript)=>client().onNotify('thread/realtime/transcript/'+phase,
    {threadId:'t1',role:'user',itemId,transcript});
  notify('done','one','first');
  notify('delta','two','pending');
  assert.deepEqual(await service.handle({op:'reset',id}),{after:1});
  const listen=service.handle({op:'listen',after:1,id});
  notify('done','two','late');
  notify('done','one','duplicate');
  notify('done','three','new question');
  assert.deepEqual(await listen,{events:[{seq:2,text:'new question'}]});
  const pending=service.handle({op:'listen',after:2,id});
  await service.handle({op:'reset',id});
  assert.deepEqual(await pending,{events:[]});
});

test('video requires the explicit test choice and exactly one send-only video channel',async t=>{
  const {service}=fixture(t);
  const offer=sdp+'m=video 9 test\r\na=sendonly\r\n';
  for(const options of [{sdp:offer},{sdp,video:true},{sdp:offer+'m=video 9 test',video:true},
    {sdp:offer.replace('sendonly','sendrecv'),video:true},{sdp,wait:-1}]){
    await assert.rejects(service.handle({op:'start',...options}),{status:400});
  }
  assert.ok((await service.handle({op:'start',sdp:offer,video:true})).id);
});
test('open conversation joins finals, extends on speech and discards unsent words at reset',async t=>{
  const {service,client}=fixture(t);
  const {id}=await service.handle({op:'start',sdp,wait:1500});
  const notify=(phase,itemId,transcript)=>client().onNotify('thread/realtime/transcript/'+phase,
    {threadId:'t1',role:'user',itemId,transcript});
  notify('done','one','Please review');
  notify('delta','two','the');
  await sleep(1600);
  assert.equal(service.call.events.length,0);
  notify('done','two','the camera plan.');
  const final=service.handle({op:'listen',id,after:0});
  await sleep(1600);
  assert.deepEqual(await final,{events:[{seq:1,text:'Please review the camera plan.'}]});
  notify('done','three','never sent');
  await service.handle({op:'reset',id});
  notify('done','four','Mute');
  assert.deepEqual(await service.handle({op:'listen',id,after:1}),{events:[{seq:2,text:'Mute'}]});
});
