// 1.182: Settings → Agents → Default model and effort. A choice saved there outranks POCKET_<AGENT>_MODEL / _EFFORT,
// one field at a time, without a restart, and going back leaves the server's values in charge. Fake CLIs only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHmac,randomUUID} from 'node:crypto';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const repo=path.resolve(import.meta.dirname,'..');
const cleanEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(POCKET|VAPID|CODEX|ANTHROPIC)_/.test(k)&&k!=='CLAUDE_CONFIG_DIR'));
const CODEX_LIST=[{id:'gpt-6.1-sol',displayName:'GPT-6.1-Sol',supportedReasoningEfforts:['low','medium','high','xhigh','max','ultra']},
  {id:'gpt-6-astra',displayName:'GPT-6-Astra',supportedReasoningEfforts:['low','medium','high']},{id:'gpt-6-sol',displayName:'GPT-6-Sol'}];
const ENV={POCKET_CLAUDE_MODEL:'claude-opus-5-5[1m]',POCKET_CLAUDE_EFFORT:'high',POCKET_CODEX_MODEL:'gpt-6-sol',POCKET_CODEX_EFFORT:'medium',POCKET_CLAUDE_DISCOVERY:'0'};

async function server(t,env){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-agent-defaults-'));let logs='',child,port;
  const secret=randomUUID(),exp=Date.now()+3600000;
  const headers={'content-type':'application/json',cookie:'pc_auth='+exp+'.'+createHmac('sha256',secret).update(String(exp)).digest('hex')};
  fs.mkdirSync(path.join(dir,'sessions'),{recursive:true});fs.mkdirSync(path.join(dir,'policy'));
  const start=async()=>{
    logs='';
    child=spawn(process.execPath,['server.mjs'],{cwd:repo,env:{...cleanEnv(),HOME:dir,POCKET_SKILLS:'0',PORT:'0',POCKET_ENV_FILE:'',POCKET_AUTO_TITLES:'0',POCKET_CLI_UPDATES:'0',POCKET_PASSWORD:'test-only',POCKET_SECRET:secret,
      POCKET_SESSION_ROOT:path.join(dir,'sessions'),POCKET_DATA_DIR:path.join(dir,'data'),POCKET_DOCUMENTS_DIR:path.join(dir,'documents'),POCKET_TEST_CALLS:path.join(dir,'calls'),POCKET_CLAUDE_MANAGED_DIR:path.join(dir,'policy'),
      CLAUDE_BIN:path.join(repo,'test/fake-claude.mjs'),CODEX_BIN:path.join(repo,'test/fake-codex.mjs'),FAKE_CODEX_MODELS:JSON.stringify(CODEX_LIST),...env},stdio:['ignore','pipe','pipe']});
    child.stdout.on('data',b=>{logs+=b});child.stderr.on('data',b=>{logs+=b});
    for(let i=0;i<200&&!/listening on 127\.0\.0\.1:\d+/.test(logs);i++)await sleep(30);
    port=logs.match(/listening on 127\.0\.0\.1:(\d+)/)?.[1];assert.ok(port,logs);
  };
  const stop=async()=>{if(child?.exitCode===null){const e=new Promise(r=>child.once('exit',r));child.kill();await e;}};
  t.after(async()=>{await stop();fs.rmSync(dir,{recursive:true,force:true});});
  await start();
  const call=async(p,body)=>{const r=await fetch(`http://127.0.0.1:${port}/api${p}`,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json().catch(()=>null)};};
  const read=f=>fs.existsSync(path.join(dir,f))?fs.readFileSync(path.join(dir,f),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
  const until=async(fn,ms=6000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return true;await sleep(50);}return false;};
  const save=agentDefaults=>call('/settings',{agentDefaults});
  return {dir,call,read,until,start,stop,save,logs:()=>logs};
}

test('Nothing saved: Settings shows the server\'s defaults and a reply left on Default runs them',async t=>{
  const s=await server(t,ENV);
  const d=(await s.call('/settings')).body.defaultPicks;
  assert.deepEqual(d.claude.saved,{model:null,effort:null});
  assert.deepEqual(d.claude.server,{model:'claude-opus-5-5[1m]',label:'Opus 5.5',effort:'high'});
  assert.deepEqual(d.claude.efforts,['max','xhigh','high','medium','low']);
  assert.equal(d.codex.enabled,true);assert.deepEqual(d.codex.saved,{model:null,effort:null});
  assert.deepEqual(d.codex.server,{model:'gpt-6.1-sol',label:'GPT-6.1-Sol',effort:'medium'},'the server\'s model is named as the version it runs');
  assert.deepEqual(d.codex.models.map(m=>m.id),['gpt-6.1-sol','gpt-6-astra'],'the newest version of each family');
  assert.ok(d.codex.models[0].efforts.includes('ultra'));
  const a=await s.call('/new',{cwd:repo,text:'server default',clientMessageId:randomUUID()});assert.equal(a.status,202);
  assert.ok(await s.until(()=>s.read('calls').length===1));
  assert.deepEqual(s.read('calls').map(c=>[c.model,c.effort]),[['claude-opus-5-5[1m]','high']]);
});

test('A saved default outranks the server\'s, one field at a time, for the next reply and after a restart',async t=>{
  const s=await server(t,ENV);
  let r=await s.save({claude:{model:'claude-sonnet-5-5'}});assert.equal(r.status,200);
  assert.deepEqual(r.body.agentDefaults,{claude:{model:'claude-sonnet-5-5',effort:null},codex:{model:null,effort:null}});
  assert.deepEqual(r.body.defaultPicks.claude.saved,{model:'claude-sonnet-5-5',effort:null});
  let models=(await s.call('/claude/models')).body;
  assert.deepEqual([models.defaultLabel,models.defaultEffort,models.pocketDefault],['Sonnet 5.5','high',true],'the model is chosen here, the effort is still the server\'s');
  const a=await s.call('/new',{cwd:repo,text:'saved model',clientMessageId:randomUUID()});assert.equal(a.status,202);
  assert.ok(await s.until(()=>s.read('calls').length===1));
  assert.ok(await s.until(async()=>!(await s.call(`/session/${a.body.id}`)).body?.active));
  r=await s.save({claude:{effort:'low'}});assert.equal(r.status,200);
  assert.deepEqual(r.body.defaultPicks.claude.saved,{model:'claude-sonnet-5-5',effort:'low'},'saving the effort keeps the saved model');
  // An explicit pick still wins over the default.
  const b=await s.call('/new',{cwd:repo,text:'saved both',clientMessageId:randomUUID()});assert.equal(b.status,202);
  assert.ok(await s.until(()=>s.read('calls').length===2));
  const c=await s.call('/new',{cwd:repo,text:'picked',model:'claude-haiku-5-5',effort:'max',clientMessageId:randomUUID()});assert.equal(c.status,202);
  assert.ok(await s.until(()=>s.read('calls').length===3));
  assert.deepEqual(s.read('calls').map(x=>[x.text,x.model,x.effort]),[['saved model','claude-sonnet-5-5','high'],['saved both','claude-sonnet-5-5','low'],['picked','claude-haiku-5-5','max']]);

  r=await s.save({codex:{model:'gpt-6-astra',effort:'high'}});assert.equal(r.status,200);
  assert.deepEqual(r.body.agentDefaults,{claude:{model:'claude-sonnet-5-5',effort:'low'},codex:{model:'gpt-6-astra',effort:'high'}},'Claude\'s saved defaults are untouched');
  const cx=(await s.call('/codex/models')).body;
  assert.deepEqual([cx.defaultModel,cx.defaultEffort,cx.pocketDefault],['gpt-6-astra','high',true]);
  const x=await s.call('/new',{cwd:repo,provider:'codex',text:'codex default',clientMessageId:randomUUID()});assert.equal(x.status,202);
  assert.ok(await s.until(()=>s.read('calls.codex').length===1));
  assert.deepEqual(s.read('calls.codex').map(k=>[k.model,k.effort]),[['gpt-6-astra','high']]);
  assert.match(s.logs(),/default model and effort: claude=claude-sonnet-5-5\/low codex=gpt-6-astra\/high \(settings\)/);

  await s.stop();await s.start();
  const d=(await s.call('/settings')).body.defaultPicks;
  assert.deepEqual([d.claude.saved,d.codex.saved],[{model:'claude-sonnet-5-5',effort:'low'},{model:'gpt-6-astra',effort:'high'}],'kept across a restart');
  models=(await s.call('/claude/models')).body;assert.deepEqual([models.defaultLabel,models.defaultEffort],['Sonnet 5.5','low']);
});

test('Going back: one field, then everything, returns to the server\'s defaults',async t=>{
  const s=await server(t,ENV);
  assert.equal((await s.save({claude:{model:'claude-haiku-5-5',effort:'max'},codex:{effort:'low'}})).status,200);
  let r=await s.save({claude:{model:null}});assert.equal(r.status,200);
  assert.deepEqual(r.body.agentDefaults,{claude:{model:null,effort:'max'},codex:{model:null,effort:'low'}});
  let models=(await s.call('/claude/models')).body;assert.deepEqual([models.defaultLabel,models.defaultEffort],['Opus 5.5','max']);
  r=await s.save(null);assert.equal(r.status,200);assert.equal(r.body.agentDefaults,null);
  models=(await s.call('/claude/models')).body;assert.deepEqual([models.defaultLabel,models.defaultEffort],['Opus 5.5','high']);
  const cx=(await s.call('/codex/models')).body;assert.deepEqual([cx.defaultModel,cx.defaultEffort],['gpt-6.1-sol','medium']);
  r=await s.save({claude:{effort:'low'}});assert.equal(r.status,200);
  r=await s.save({claude:{effort:null}});assert.equal(r.body.agentDefaults,null,'clearing the last saved field leaves nothing saved');
});

test('A choice that cannot run is refused and nothing is saved',async t=>{
  const s=await server(t,ENV);
  await s.call('/settings'); // Codex lists its models
  const bad=async(patch,re)=>{const r=await s.save(patch);assert.equal(r.status,400,JSON.stringify(patch));assert.equal(r.body.code,'bad_defaults');if(re)assert.match(r.body.error,re);};
  await bad({claude:{model:'claude-nonexistent-9'}},/Claude model the picker offers/);
  await bad({claude:{effort:'extreme'}},/effort from the list/);
  await bad({claude:{effort:'ultra'}},/effort from the list/);
  await bad({codex:{model:'gpt-0-nothing'}},/Codex model from the list/);
  await bad({codex:{model:'../../etc'}},/Codex model from the list/);
  await bad({codex:{effort:'extreme'}},/effort from the list/);
  await bad({codex:{model:'gpt-6-astra',effort:'ultra'}},/Ultra is only for a model that offers it/);
  await bad({gemini:{model:'x'}});await bad({claude:{temperature:'1'}});await bad({claude:'claude-sonnet-5-5'});await bad([]);await bad('claude');await bad({claude:{model:7}});await bad({claude:{model:''}});
  assert.equal((await s.call('/settings')).body.agentDefaults,null,'nothing was saved by a refused change');
  // A refused field leaves the rest of the same save unsaved too.
  const mixed=await s.call('/settings',{agentDefaults:{claude:{effort:'extreme'}},remindAhead:24});
  assert.equal(mixed.status,400);assert.equal((await s.call('/settings')).body.remindAhead,0);
  assert.equal((await s.save({codex:{model:'gpt-6.1-sol',effort:'ultra'}})).status,200,'Ultra is accepted with a model that offers it');
  await bad({codex:{model:'gpt-6-astra'}},/Ultra is only/);
  // A model the picker does not offer cannot be the default.
  assert.equal((await s.call('/settings',{offeredClaudeModels:['claude-sonnet-5-5','claude-opus-5-5[1m]']})).status,200);
  await bad({claude:{model:'claude-haiku-5-5'}},/Claude model the picker offers/);
});

test('A saved Claude default that is no longer offered falls back to the server\'s model',async t=>{
  const s=await server(t,ENV);
  assert.equal((await s.save({claude:{model:'claude-haiku-5-5'}})).status,200);
  assert.equal((await s.call('/claude/models')).body.defaultLabel,'Haiku 5.5');
  assert.equal((await s.call('/settings',{offeredClaudeModels:['claude-sonnet-5-5','claude-opus-5-5[1m]']})).status,200);
  assert.equal((await s.call('/claude/models')).body.defaultLabel,'Opus 5.5');
  const a=await s.call('/new',{cwd:repo,text:'fallback',clientMessageId:randomUUID()});assert.equal(a.status,202);
  assert.ok(await s.until(()=>s.read('calls').length===1));
  assert.deepEqual(s.read('calls').map(c=>c.model),['claude-opus-5-5[1m]']);
});

test('No server defaults and Codex off: the agent\'s own setting, and Codex cannot be given one',async t=>{
  const s=await server(t,{POCKET_CODEX:'0',POCKET_CLAUDE_DISCOVERY:'0'});
  const d=(await s.call('/settings')).body.defaultPicks;
  assert.deepEqual(d.claude.server,{model:null,label:'CLI default',effort:null});
  assert.equal(d.codex.enabled,false);assert.deepEqual(d.codex.models,[]);
  const r=await s.save({codex:{model:'gpt-6.1-sol'}});assert.equal(r.status,400);assert.match(r.body.error,/Codex is not set up/);
  assert.equal((await s.save({claude:{model:'claude-opus-5-5[1m]',effort:'medium'}})).status,200);
  const models=(await s.call('/claude/models')).body;assert.deepEqual([models.defaultLabel,models.defaultEffort,models.pocketDefault],['Opus 5.5','medium',true]);
});
