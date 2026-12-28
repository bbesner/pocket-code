// 1.182: Settings → Agents → Default model and effort. A choice saved there outranks POCKET_<AGENT>_MODEL / _EFFORT,
// one field at a time, without a restart, and going back leaves the server's values in charge. Fake CLIs only.
// 1.184: Antigravity too, whose models come from the signed-in plan, each with its own levels or none.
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
  assert.deepEqual(r.body.agentDefaults,{claude:{model:'claude-sonnet-5-5',effort:null},codex:{model:null,effort:null},antigravity:{model:null,effort:null}});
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
  assert.deepEqual(r.body.agentDefaults,{claude:{model:'claude-sonnet-5-5',effort:'low'},codex:{model:'gpt-6-astra',effort:'high'},antigravity:{model:null,effort:null}},'Claude\'s saved defaults are untouched');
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
  assert.deepEqual(r.body.agentDefaults,{claude:{model:null,effort:'max'},codex:{model:null,effort:'low'},antigravity:{model:null,effort:null}});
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

// ---------- Antigravity (1.184) ----------
async function agyServer(t,env={}){
  const store=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-agent-defaults-agy-')),signedOut=path.join(store,'signed-out'),unlisted=path.join(store,'unlisted');
  const s=await server(t,{...ENV,POCKET_AGY_ENABLE:'1',POCKET_AGY_CMD:path.join(repo,'test/fake-agy.mjs'),FAKE_AGY_STORE:path.join(store,'agy'),FAKE_AGY_SIGNED_OUT:signedOut,FAKE_AGY_UNLISTED:unlisted,...env});
  t.after(()=>fs.rmSync(store,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const idle=id=>s.until(async()=>(await s.call('/session/'+encodeURIComponent(id))).body?.active===false,15000);
  const ranOn=id=>{const {model,effort}=JSON.parse(fs.readFileSync(path.join(store,'agy',`session-${id.slice(4)}.json`),'utf8')).ranOn;return [model,effort];};
  const run=async(body={})=>{const r=await s.call('/new',{cwd:repo,provider:'antigravity',text:'hello __NOASK__',clientMessageId:randomUUID(),...body});assert.equal(r.status,202,JSON.stringify(r.body));assert.ok(await idle(r.body.id));return {id:r.body.id,ran:ranOn(r.body.id)};};
  const again=async(id,body={})=>{const r=await s.call(`/session/${encodeURIComponent(id)}/message`,{text:'again __NOASK__',clientMessageId:randomUUID(),...body});assert.equal(r.status,202,JSON.stringify(r.body));assert.ok(await idle(id));return ranOn(id);};
  const picks=async()=>(await s.call('/settings')).body.defaultPicks.antigravity;
  return {...s,signedOut,unlisted,run,again,picks,menu:async fresh=>(await s.call('/antigravity/models'+(fresh?'?fresh=1':''))).body};
}

test('Antigravity: the plan\'s models with their levels, and a saved default runs from the next reply and after a restart',async t=>{
  const s=await agyServer(t);
  const d=await s.picks();
  assert.deepEqual([d.enabled,d.signedIn,d.saved,d.runs,d.server],[true,true,{model:null,effort:null},'gemini-4-neon',{model:null,label:'Gemini 4 Neon',effort:null}]);
  assert.deepEqual(d.models.map(m=>[m.id,m.label,m.efforts,m.defaultEffort]),[['gemini-4-neon','Gemini 4 Neon',['low','medium','high','xhigh'],'medium'],['gemini-3.8-flash','Gemini 3.8 Flash',['low','medium','high'],'low'],['claude-opus-5-5','Claude Opus 5.5',[],null]]);
  let m=await s.menu();assert.deepEqual([m.defaultModel,m.defaultEffort,m.pocketDefault],['gemini-4-neon',null,false]);
  const first=await s.run();assert.deepEqual(first.ran,['gemini-4-neon','medium'],'nothing saved: the CLI\'s own model and level');
  let r=await s.save({antigravity:{model:'gemini-3.8-flash',effort:'high'}});assert.equal(r.status,200,JSON.stringify(r.body));
  assert.deepEqual(r.body.agentDefaults,{claude:{model:null,effort:null},codex:{model:null,effort:null},antigravity:{model:'gemini-3.8-flash',effort:'high'}});
  assert.equal(r.body.defaultPicks.antigravity.runs,'gemini-3.8-flash');
  assert.match(s.logs(),/default model and effort: .* antigravity=gemini-3\.8-flash\/high \(settings\)/);
  m=await s.menu();assert.deepEqual([m.defaultModel,m.defaultEffort,m.pocketDefault],['gemini-3.8-flash','high',true]);
  assert.deepEqual((await s.run()).ran,['gemini-3.8-flash','high']);
  assert.deepEqual(await s.again(first.id),['gemini-3.8-flash','high'],'a conversation left on Default follows from its next reply');
  // A pick wins; the saved effort applies to a picked model that has it, and is left out for one that has none.
  assert.deepEqual((await s.run({model:'gemini-4-neon',effort:'xhigh'})).ran,['gemini-4-neon','xhigh']);
  assert.deepEqual((await s.run({model:'gemini-4-neon'})).ran,['gemini-4-neon','high']);
  assert.deepEqual((await s.run({model:'claude-opus-5-5'})).ran,['claude-opus-5-5',null]);
  await s.stop();await s.start();
  assert.deepEqual((await s.picks()).saved,{model:'gemini-3.8-flash',effort:'high'},'kept across a restart');
  assert.deepEqual((await s.run()).ran,['gemini-3.8-flash','high']);
  r=await s.save({antigravity:{model:null,effort:null}});assert.equal(r.body.agentDefaults,null);
  assert.deepEqual((await s.run()).ran,['gemini-4-neon','medium'],'back to Antigravity\'s own');
});

test('Antigravity: a new default model without the saved level clears it, and a choice the plan does not offer is refused',async t=>{
  const s=await agyServer(t);await s.picks();
  const saved=async patch=>{const r=await s.save({antigravity:patch});assert.equal(r.status,200,JSON.stringify(r.body));return r.body.defaultPicks.antigravity.saved;};
  assert.deepEqual(await saved({effort:'xhigh'}),{model:null,effort:'xhigh'},'checked against the model Default runs');
  assert.deepEqual(await saved({model:'gemini-4-neon'}),{model:'gemini-4-neon',effort:'xhigh'},'a model with that level keeps it');
  assert.deepEqual(await saved({model:'gemini-3.8-flash'}),{model:'gemini-3.8-flash',effort:null});
  await saved({effort:'high'});assert.deepEqual(await saved({model:'claude-opus-5-5'}),{model:'claude-opus-5-5',effort:null},'a model with no levels has none saved');
  const bad=async(patch,re)=>{const r=await s.save({antigravity:patch});assert.equal(r.status,400,JSON.stringify(patch));assert.equal(r.body.code,'bad_defaults');assert.match(r.body.error,re);};
  await bad({effort:'high'},/effort the default Antigravity model has/);
  await bad({model:'gemini-3.8-flash',effort:'xhigh'},/effort the default Antigravity model has/);
  await bad({model:'gemini-0-nothing'},/Antigravity model from the list/);
  await bad({model:'../../etc'},/Antigravity model from the list/);
  await bad({temperature:'1'},/Choose a model or an effort/);
  assert.deepEqual((await s.picks()).saved,{model:'claude-opus-5-5',effort:null},'a refused change saves nothing');
});

test('Antigravity: a saved model the plan stops listing falls back, POCKET_AGY_MODEL is the server\'s value, and signed out nothing can be chosen',async t=>{
  const s=await agyServer(t,{POCKET_AGY_MODEL:'gemini-3.8-flash'});
  assert.deepEqual((await s.picks()).server,{model:'gemini-3.8-flash',label:'Gemini 3.8 Flash',effort:null});
  assert.equal((await s.menu()).pocketDefault,true);
  assert.equal((await s.save({antigravity:{model:'claude-opus-5-5'}})).status,200);
  fs.writeFileSync(s.unlisted,'claude-opus-5-5\n');await s.menu(true);
  let d=await s.picks();assert.deepEqual([d.saved.model,d.runs],['claude-opus-5-5','gemini-3.8-flash']);
  assert.equal((await s.menu()).defaultModel,'gemini-3.8-flash');
  assert.deepEqual((await s.run()).ran,['gemini-3.8-flash','low'],'the reply runs instead of failing');
  assert.equal((await s.save({antigravity:{effort:'medium'}})).status,200,'the saved model does not block a change of effort');
  assert.deepEqual((await s.run()).ran,['gemini-3.8-flash','medium']);
  fs.writeFileSync(s.unlisted,'claude-opus-5-5\ngemini-3.8-flash\n');await s.menu(true);
  assert.deepEqual((await s.run()).ran,['gemini-4-neon','medium'],'nor is the server\'s model listed: the CLI\'s own');
  fs.writeFileSync(s.signedOut,'');await s.menu(true);
  d=await s.picks();assert.deepEqual([d.enabled,d.signedIn,d.runs,d.models],[true,false,null,[]]);
  const r=await s.save({antigravity:{model:'gemini-4-neon'}});assert.equal(r.status,400);assert.match(r.body.error,/not signed in/);
  assert.equal((await s.save({antigravity:{model:null,effort:null}})).status,200,'a saved choice can still be cleared');
});

test('Antigravity off: Settings has no choice for it and none can be saved',async t=>{
  const s=await server(t,ENV);
  assert.equal((await s.call('/settings')).body.defaultPicks.antigravity.enabled,false);
  const r=await s.save({antigravity:{model:'gemini-4-neon'}});assert.equal(r.status,400);assert.match(r.body.error,/Antigravity is not set up/);
});
