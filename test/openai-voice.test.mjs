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
      if (method==='turn/start') {
        this.onNotify('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:'Eleven.'}});
        this.onNotify('turn/completed',{threadId:params.threadId,turn:{status:'completed'}});
      }
      return {};
    }
  },options);
  t.after(()=>service.close(undefined,true));
  return {service, calls, client:()=>client};
}
test('refuses video, API billing and access without a session', async t=>{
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
  assert.match(calls.at(-1)[1].text,/Hi$/);
  assert.deepEqual(await service.handle({op:'ask',id,text:'7+4?'}),{answer:'Eleven.'});
  assert.equal(calls.find(([m])=>m==='turn/start')[1].threadId,'t2');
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

test('questions use only the selected conversation, fresh threads and bounded follow-ups', async t=>{
  const reads=[];
  const {service,calls}=fixture(t,'chatgpt',{context:async session=>{
    reads.push(session);
    return {current:{running:true},memory:{state:'found'}};
  }});
  const {id}=await service.start(sdp);
  const a='44444444-4444-4444-8444-444444444444', b='cx:'+a;
  const ask=(session,text='Which cameras?',draft)=>service.handle({op:'ask',id,session,text,draft});
  await assert.rejects(ask('../other'),{status:400});
  await assert.rejects(ask(a,'{{vault:test}}'),{status:400});
  assert.deepEqual(reads,[]);
  assert.equal((await ask(a)).memory,'found');
  await ask(b);
  await ask(null,'New draft',a);
  await ask(null,'Different draft',a.replace('4','3'));
  for(let i=0;i<10;i++) await ask(a,'What about '+i+'?');
  const turns=calls.filter(([method])=>method==='turn/start').map(([,params])=>params);
  assert.equal(new Set(turns.map(p=>p.threadId)).size,turns.length);
  const data=turns.map(p=>JSON.parse(p.input[0].text));
  assert.deepEqual(data.slice(0,4).map(d=>d.previousVoiceTurns.length),[0,0,0,0]);
  assert.deepEqual(data[4].previousVoiceTurns,[{question:'Which cameras?',answer:'Eleven.'}]);
  assert.equal(data.at(-1).previousVoiceTurns.length,8);
  assert.equal(data.at(-1).background.current.running,true);
  assert.deepEqual(reads.slice(0,5),[a,b,null,null,a]);
  for(const [,cfg] of calls.filter(([method])=>method==='thread/start')) {
    assert.equal(cfg.ephemeral,true);
    assert.equal(cfg.sandbox,'read-only');
    assert.equal(cfg.config['features.shell_tool'],false);
    assert.equal(cfg.config.mcp_servers.test.enabled,false);
  }
});
