// 1.160 How did we get here?: the whole-conversation digest, the labelled reply, what the card may send, and the
// /explain endpoint. Fake CLIs only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHmac,randomUUID} from 'node:crypto';
import {awayDigest,explainDigest,explainAsk,parseExplain,runClaude,HELPER_EFFORT} from '../titles.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const repo=path.resolve(import.meta.dirname,'..');
const cleanEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(POCKET|VAPID|CODEX)_/.test(k)));

test('the digest covers the whole conversation and hands over the latest reply in full',()=>{
  const msgs=[{role:'user',text:'Move the docs site to S3'},{role:'assistant',blocks:[{t:'tool',name:'Bash',detail:'aws s3 sync'},{t:'text',text:'Copied 3,114 files.'}]},
    {role:'user',text:'Now switch DNS'},{role:'assistant',blocks:[{t:'text',text:'DNS is switched.  The old install is still running.'},{t:'text',text:'Should I delete it?'},{t:'choices',options:['Delete it','Keep it two weeks']}]}];
  const d=explainDigest(msgs);
  assert.equal(d.digest,awayDigest(msgs).digest,'a short conversation reads the same as the catch-up digest');
  assert.equal(d.latest,'DNS is switched. The old install is still running. Should I delete it?');
  assert.deepEqual(d.stats,{assistant:2,tools:1,chars:d.stats.chars});
  assert.equal(explainDigest([{role:'user',text:'Hi'}]).latest,'');assert.equal(explainDigest([]).stats.assistant,0);
});

test('a long conversation keeps its opening, its recent part, and what the owner said and was asked in between',()=>{
  const filler=n=>({role:'assistant',blocks:[{t:'text',text:'Step '+n+' '+'x'.repeat(560)}]});
  const msgs=[{role:'user',text:'OPENING request'},...Array.from({length:12},(_,i)=>filler('early'+i)),
    {role:'user',text:'MIDDLE change of plan'},{role:'assistant',blocks:[{t:'text',text:'Noted.'},{t:'choices',options:['Path A','Path B']}]},{role:'user',text:'Path B'},
    ...Array.from({length:30},(_,i)=>filler('late'+i)),{role:'user',text:'RECENT question'},{role:'assistant',blocks:[{t:'text',text:'Final answer.'}]}];
  const {digest}=explainDigest(msgs);
  assert.ok(digest.length<12100,'bounded: '+digest.length);
  assert.ok(digest.startsWith('Owner: OPENING request'));assert.ok(digest.endsWith('Agent: Final answer.'));
  assert.match(digest,/\n…\nOwner: MIDDLE change of plan\nAgent asked the owner to choose: Path A \/ Path B\nOwner: Path B\n…\n/,'the turns in the road survive the cut');
  assert.ok(!digest.includes('Step early11')&&digest.includes('Step late29'),'routine middle steps go, the recent ones stay');
  assert.ok(!digest.includes('Agent: Noted.'),'only the owner\'s lines and the questions are kept from the middle');
});

test('the card may send a question, up to six options or questions, each clipped to one line',()=>{
  assert.deepEqual(explainAsk({question:' Shall I\ndeploy? ',options:['A','',7,'B\n\nC'],questions:'nope'}),{question:'Shall I deploy?',options:['A','7','B C'],questions:[]});
  assert.equal(explainAsk({options:Array.from({length:9},(_,i)=>'o'+i)}).options.length,6);
  assert.equal(explainAsk({options:['x'.repeat(500)]}).options[0].length,200);
  assert.deepEqual(explainAsk(null),{question:'',options:[],questions:[]});
});

test('the reply is read by its labels; anything unlabelled joins the story; numbers outside the card are dropped',()=>{
  assert.deepEqual(parseExplain('STORY: You asked to move the docs.\n- **STORY:** It copied 3,114 files.\nWHY: Deleting cannot be undone.\nOPTION 1: Removes the old install now.\nOption 2 - Keeps it as a fallback.\nOPTION 3: Not on the card.\nOPTION 1: A repeat.',{options:2}),
    {story:['You asked to move the docs.','It copied 3,114 files.'],why:'Deleting cannot be undone.',options:[{i:0,text:'Removes the old install now.'},{i:1,text:'Keeps it as a fallback.'}],questions:[]});
  assert.deepEqual(parseExplain('QUESTION 2: The key type decides what the portal can charge.\nWHY: Only you know.',{questions:2}),{story:[],why:'Only you know.',options:[],questions:[{i:1,text:'The key type decides what the portal can charge.'}]});
  assert.deepEqual(parseExplain('## Recap\n1. First this happened\n2. Then `that`\nOption A was tried earlier.').story,['Recap','First this happened','Then that','Option A was tried earlier.'],'a model that ignores the format still gives a recap');
  assert.equal(parseExplain('a\nb\nc\nd\ne\nf\ng').story.length,5);
  assert.equal(parseExplain("Sorry, I can't help with that"),null);assert.equal(parseExplain(''),null);
  assert.equal(parseExplain('OPTION 1: Only an option line.',{options:1}),null,'no story and no reason is not a recap');
  assert.ok(parseExplain('STORY: '+'word '.repeat(100)).story[0].length<=258);
});

// 1.160.1: Haiku 5.5 thinks whatever "alwaysThinkingEnabled": false says; the effort level is what it follows.
test('every helper call asks the CLI for low effort, over a level the server\'s own environment sets',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-effort-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bin=path.join(dir,'cli');
  fs.writeFileSync(bin,'#!/usr/bin/env node\nprocess.stdin.resume();process.stdin.on("end",()=>console.log(JSON.stringify({result:"effort="+(process.env.CLAUDE_CODE_EFFORT_LEVEL||"unset")+" keep="+process.env.KEEP_ME,modelUsage:{"claude-haiku-5-5":{}}})));\n',{mode:0o755});
  assert.equal(HELPER_EFFORT,'low');
  assert.deepEqual(await runClaude(bin,'hello',{system:'s',env:{...cleanEnv(),KEEP_ME:'yes'}}),{text:'effort=low keep=yes',model:'claude-haiku-5-5'});
  assert.equal((await runClaude(bin,'hello',{system:'s',env:{...cleanEnv(),KEEP_ME:'yes',CLAUDE_CODE_EFFORT_LEVEL:'xhigh'}})).text,'effort=low keep=yes');
});

test('HTTP: /explain recaps the whole conversation with the card\'s decision, caches it, and needs the owner',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-explain-'));const port=18694;let logs='';
  const secret=randomUUID(),exp=Date.now()+3600000;
  const headers={'content-type':'application/json',cookie:'pc_auth='+exp+'.'+createHmac('sha256',secret).update(String(exp)).digest('hex')};
  const ws=path.join(dir,'sessions','test-workspace');fs.mkdirSync(ws,{recursive:true});
  const base=Date.now()-3600000,at=m=>new Date(base+m*60000).toISOString();
  const write=(id,lines)=>fs.writeFileSync(path.join(ws,id+'.jsonl'),lines.map(([o,m])=>JSON.stringify({...o,cwd:repo,sessionId:id,timestamp:at(m)})).join('\n')+'\n');
  const id=randomUUID(),empty=randomUUID(),refused=randomUUID();
  write(id,[[{type:'user',message:{role:'user',content:'Move the docs site to S3'}},0],
    [{type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:'a',name:'Bash',input:{command:'aws s3 sync'}},{type:'text',text:'Copied 3,114 files.'}]}},1],
    [{type:'user',message:{role:'user',content:'Now switch DNS'}},10],
    [{type:'assistant',message:{role:'assistant',content:[{type:'text',text:'DNS is switched. Should I delete the old install?'}]}},12]]);
  write(empty,[[{type:'user',message:{role:'user',content:'Hello'}},0]]);
  write(refused,[[{type:'user',message:{role:'user',content:'__EXPLAINFAIL__ do it'}},0],[{type:'assistant',message:{role:'assistant',content:[{type:'text',text:'Which one?'}]}},1]]);
  const child=spawn(process.execPath,['server.mjs'],{cwd:repo,env:{...cleanEnv(),POCKET_SKILLS:'0',PORT:String(port),POCKET_ENV_FILE:'',POCKET_AUTO_TITLES:'0',POCKET_PASSWORD:'test-only',POCKET_SECRET:secret,
    POCKET_SESSION_ROOT:path.join(dir,'sessions'),POCKET_DATA_DIR:path.join(dir,'data'),POCKET_DOCUMENTS_DIR:path.join(dir,'documents'),POCKET_TEST_CALLS:path.join(dir,'calls'),
    CLAUDE_BIN:path.join(repo,'test/fake-claude.mjs'),CODEX_BIN:path.join(repo,'test/fake-codex.mjs')},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',b=>{logs+=b});child.stderr.on('data',b=>{logs+=b});
  t.after(async()=>{if(child.exitCode===null){const e=new Promise(r=>child.once('exit',r));child.kill();await e;}fs.rmSync(dir,{recursive:true,force:true});});
  for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{if((await fetch(`http://127.0.0.1:${port}/api/health`)).ok)break;}catch{} await sleep(30);}
  const call=async(p,body)=>{const r=await fetch(`http://127.0.0.1:${port}/api${p}`,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};};
  const calls=()=>fs.existsSync(path.join(dir,'calls.explain'))?fs.readFileSync(path.join(dir,'calls.explain'),'utf8').trim().split('\n').filter(Boolean):[];
  const ask={options:['Delete it','Keep it two weeks']};

  const r=await call(`/session/${id}/explain`,ask);
  assert.equal(r.status,200,logs);assert.equal(r.body.provider,'claude');assert.equal(r.body.model,'claude-haiku-test');
  assert.deepEqual(r.body.recap,{story:['You asked: Move the docs site to S3','The agent worked through it.'],why:'It needs your decision before going on.',
    options:[{i:0,text:'About Delete it.'},{i:1,text:'About Keep it two weeks.'}],questions:[]},'the option the card does not have is dropped');
  assert.equal(calls().length,1);
  assert.deepEqual([...new Set(fs.readFileSync(path.join(dir,'calls.helper-effort'),'utf8').trim().split('\n'))],['low'],'1.160.1: the server\'s helper calls ask for low effort');
  assert.match(calls()[0],/^Owner: Move the docs site to S3 \| Tools: Bash \(last: Bash aws s3 sync\) \| Agent: Copied 3,114 files\. \| Owner: Now switch DNS \| Agent: DNS is switched\./,'the whole conversation, not a span of it');
  assert.match(calls()[0],/ \|\| The agent's latest reply: DNS is switched\. Should I delete the old install\? \| Option 1: Delete it \| Option 2: Keep it two weeks$/);
  assert.deepEqual((await call(`/session/${id}/explain`,ask)).body,r.body);assert.equal(calls().length,1,'cached');
  // Another card on the same conversation is another recap.
  const q=await call(`/session/${id}/explain`,{questions:['Which key type?','Rotate when?']});
  assert.deepEqual(q.body.recap.questions,[{i:0,text:'About Which key type?.'},{i:1,text:'About Rotate when?.'}]);assert.deepEqual(q.body.recap.options,[]);assert.equal(calls().length,2);
  // The catch-up setting is about arriving; a tap still gets its recap.
  assert.equal((await call('/settings',{awaySummaries:false})).body.titles.awaySummaries,false);
  assert.ok((await call(`/session/${id}/explain`,{question:'What should it be called?'})).body.recap.story.length);
  // Nothing to recap, a refusal, a bad id, and no sign-in.
  assert.equal((await call(`/session/${empty}/explain`,ask)).body.reason,'short');
  assert.deepEqual((await call(`/session/${refused}/explain`,ask)).body,{recap:null,reason:'failed'});
  assert.equal((await call(`/session/${randomUUID()}/explain`,ask)).status,404);
  assert.equal((await call('/session/not%20an%20id/explain',ask)).status,400);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/session/${id}/explain`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
  // Codex as the helper model.
  assert.equal((await call('/settings',{titleProvider:'codex'})).body.titles.helper,'codex');
  assert.deepEqual((await call(`/session/${id}/explain`,ask)).body.recap.story,['Codex recap: Owner: Move the docs site to S3']);
});
