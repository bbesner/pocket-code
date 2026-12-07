import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {createHash,createHmac,createECDH,randomBytes,randomUUID} from 'node:crypto';
import webpush from 'web-push';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const repo=path.resolve(import.meta.dirname,'..');
const cleanEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(POCKET|VAPID|CODEX)_/.test(k)));

async function fixture(t,port,env={},seed=()=>{}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-codex-'));
 const secret=randomUUID(),exp=Date.now()+3600000;
 const headers={'content-type':'application/json',cookie:'pc_auth='+exp+'.'+createHmac('sha256',secret).update(String(exp)).digest('hex')};
 let child,logs='';
 const start=async()=>{
  child=spawn(process.execPath,['server.mjs'],{cwd:repo,env:{...cleanEnv(),POCKET_SKILLS:'0',PORT:String(port),POCKET_ENV_FILE:'',POCKET_AUTO_TITLES:process.env.TEST_AUTO_TITLES??'0',POCKET_PASSWORD:'test-only',POCKET_SECRET:secret,POCKET_SESSION_ROOT:path.join(dir,'sessions'),POCKET_DATA_DIR:path.join(dir,'data'),POCKET_DOCUMENTS_DIR:path.join(dir,'files'),POCKET_TEST_CALLS:path.join(dir,'calls'),POCKET_ACP_STORE:path.join(dir,'acp'),CLAUDE_BIN:path.join(repo,'test/fake-claude.mjs'),CODEX_BIN:path.join(repo,'test/fake-codex.mjs'),...env},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',b=>{logs+=b});child.stderr.on('data',b=>{logs+=b});
  for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{const r=await fetch(`http://127.0.0.1:${port}/api/health`);if(r.ok)return;}catch{} await sleep(30)}
  if(child.exitCode!==null&&/EADDRINUSE/.test(logs)&&(start.tries=(start.tries||0)+1)<4){port+=41;logs='';return start();} // the port was taken: move, never talk to a foreign server
  throw Error('Test server failed: '+logs);
 };
 const stop=async()=>{if(child&&child.exitCode===null){const exit=new Promise(r=>child.once('exit',r));child.kill();await exit;}};
 const call=async(p,body,auth=headers)=>{const r=await fetch(`http://127.0.0.1:${port}/api${p}`,{method:body?'POST':'GET',headers:auth,body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json().catch(()=>null)}};
 const calls=()=>{try{return fs.readFileSync(path.join(dir,'calls.codex'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)}catch{return []}};
 const until=async(fn,ms=5000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return true;await sleep(50)}return false;};
 const procs=async()=>(await call('/health')).body.codexProcesses;
 const idle=async id=>!(await call(`/session/${id}`)).body?.active;
 t.after(async()=>{await stop();fs.rmSync(dir,{recursive:true,force:true});});
 fs.mkdirSync(path.join(dir,'sessions'),{recursive:true});
 seed(dir);
 await start();
 const events=(id,signal,extra={})=>fetch(`http://127.0.0.1:${port}/api/session/${id}/events`,{headers:{...headers,...extra},signal}); // a browser with the conversation open
 return {dir,call,calls,until,procs,idle,start,stop,events,logs:()=>logs};
}
const msg=(text,extra={})=>({text,clientMessageId:randomUUID(),...extra});

test('cross-provider models are rejected before dispatch; Codex defaults and explicit selections reach both model fields', async t => {
 const fixtureServer = await fixture(t, 18431, { POCKET_CODEX_MODEL: 'gpt-6-sol' });
 const request = { cwd: repo, provider: 'codex', ...msg('model selection') };
 for (const model of ['claude-opus-5-5[1m]', 'opus', 'sonnet[1m]', 42]) {
  const rejected = await fixtureServer.call('/new', { ...request, model });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /Choose a Codex model/);
 }
 assert.equal(await fixtureServer.procs(), 0);
 assert.equal(fixtureServer.calls().length, 0);
 const created = await fixtureServer.call('/new', { ...request, model: 'default' });
 assert.equal(created.status, 202, 'a rejected request must not reserve the delivery receipt');
 const sessionId = created.body.id;
 assert.ok(await fixtureServer.until(async () => fixtureServer.calls().length === 1 && await fixtureServer.idle(sessionId)));
 for (const mode of ['auto', 'queue', 'steer']) {
  const rejected = await fixtureServer.call(`/session/${sessionId}/message`, msg('wrong model', { model: 'claude-opus-5-5[1m]', mode }));
  assert.equal(rejected.status, 400);
 }
 for (const model of ['gpt-6-sol', 'gpt-6-astra']) {
  const count = fixtureServer.calls().length;
  assert.equal((await fixtureServer.call(`/session/${sessionId}/message`, msg('explicit model', { model }))).status, 202);
  assert.ok(await fixtureServer.until(async () => fixtureServer.calls().length === count + 1 && await fixtureServer.idle(sessionId)));
 }
 assert.deepEqual(fixtureServer.calls().map(call => [call.model, call.collaborationModel]), [
  ['gpt-6-sol', 'gpt-6-sol'], ['gpt-6-sol', 'gpt-6-sol'], ['gpt-6-astra', 'gpt-6-astra'],
 ]);
 for (const model of ['gpt-6-sol', 'gpt-6-astra', 'o3', 'codex-mini-latest']) {
  assert.equal((await fixtureServer.call('/new', { cwd: repo, ...msg('wrong Claude model', { model }) })).status, 400);
  assert.equal((await fixtureServer.call('/session/11111111-1111-4111-8111-111111111111/message', msg('wrong Claude model', { model }))).status, 400);
 }
});

test('a Codex thread keeps one app-server across turns',async t=>{
 const f=await fixture(t,18401);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(id?.startsWith('cx:'));
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 assert.equal(await f.procs(),1,'process stays up after the turn');
 assert.equal((await f.call(`/session/${id}/message`,msg('second'))).status,202);
 assert.ok(await f.until(async()=>f.calls().length===2&&await f.idle(id)));
 assert.equal(new Set(f.calls().map(c=>c.pid)).size,1,'second turn reused the app-server');
 assert.match(f.logs(),/process=reused/);
});

test('Pocket holds the thread until it closes the session; then another app can open it',async t=>{
 const f=await fixture(t,18402);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 // another surface (code-server) tries to open the same thread
 const other=async()=>{const p=spawn(process.execPath,[path.join(repo,'test/fake-codex.mjs')],{env:{...process.env,POCKET_SESSION_ROOT:path.join(f.dir,'sessions'),POCKET_TEST_CALLS:path.join(f.dir,'other')},stdio:['pipe','pipe','ignore']});
  const rl=readline.createInterface({input:p.stdout});const res=new Promise(r=>rl.once('line',l=>r(JSON.parse(l))));
  p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'thread/resume',params:{threadId:id.slice(3)}})+'\n');const out=await res;p.kill();return out;};
 assert.match((await other()).error?.message||'',/active writer/,'locked while Pocket has it open');
 const rel=await f.call(`/session/${id}/release`,{});
 assert.equal(rel.body.released,true);
 assert.ok(await f.until(async()=>await f.procs()===0));
 assert.ok((await other()).result,'free after Pocket closed it');
});

test('idle Codex sessions close; the next message reopens the thread',async t=>{
 const f=await fixture(t,18403,{POCKET_IDLE_CLOSE_MS:'1000'});
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 assert.ok(await f.until(async()=>await f.procs()===0,4000),'closed after the idle time');
 assert.match(f.logs(),/codex session closing .*reason=idle/);
 assert.equal((await f.call(`/session/${id}/message`,msg('again'))).status,202);
 assert.ok(await f.until(async()=>f.calls().length===2&&await f.idle(id)));
 assert.equal(new Set(f.calls().map(c=>c.pid)).size,2);
});

test('1.81: a Codex finished-reply push follows the Claude rules: none while the conversation is open or after Stop',async t=>{
 const vapid=webpush.generateVAPIDKeys();
 const f=await fixture(t,18433,{VAPID_PUBLIC:vapid.publicKey,VAPID_PRIVATE:vapid.privateKey});
 // One device whose push service never answers: the send fails. 1.124.3: a failed send is no longer counted as a device
 // reached, so the line reads 0 devices; it still marks one push tried for the conversation, which is what is counted here.
 const device=createECDH('prime256v1');device.generateKeys();
 fs.mkdirSync(path.join(f.dir,'data'),{recursive:true});
 fs.writeFileSync(path.join(f.dir,'data','push-subs.json'),JSON.stringify([{endpoint:'https://127.0.0.1:9/push',keys:{p256dh:device.getPublicKey('base64url'),auth:randomBytes(16).toString('base64url')}}]));
 const pushes=id=>f.logs().split('\n').filter(l=>l.includes(`push sent (0 devices) session=${id}`)).length;
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 assert.ok(await f.until(()=>pushes(id)===1),'a reply nobody is watching pushes');
 // Open in a browser while the reply finishes: the chime plays there, no push.
 assert.equal((await f.call(`/session/${id}/message`,msg('__SLOW__ watched'))).status,202);
 const open=new AbortController(),stream=await f.events(id,open.signal);
 assert.ok(await f.until(async()=>f.calls().length===2&&await f.idle(id),6000));
 await sleep(500);open.abort();await stream.body?.cancel().catch(()=>{});
 assert.equal(pushes(id),1,'no push while the conversation is open');
 // Stopped by the user: no push.
 assert.equal((await f.call(`/session/${id}/message`,msg('__HANG__ stop me'))).status,202);
 assert.ok(await f.until(()=>f.calls().length===3));await sleep(200);
 assert.equal((await f.call(`/session/${id}/stop`,{})).status,200);
 assert.ok(await f.until(async()=>await f.idle(id),6000));
 await sleep(500);
 assert.equal(pushes(id),1,'no push for a stopped reply');
});

test('a permissions change reopens the app-server; a silent Codex turn is stopped by the stall watchdog',async t=>{
 const f=await fixture(t,18404,{POCKET_STALL_MS:'1200'});
 const id=(await f.call('/new',{cwd:repo,provider:'codex',approvalMode:'review',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 assert.equal((await f.call(`/session/${id}/message`,msg('full access now',{approvalMode:'full'}))).status,202);
 assert.ok(await f.until(async()=>f.calls().length===2&&await f.idle(id)));
 assert.equal(new Set(f.calls().map(c=>c.pid)).size,2,'new process for new permissions');
 assert.equal(await f.procs(),1,'old process closed');
 assert.equal((await f.call(`/session/${id}/message`,msg('__HANG__'))).status,202);
 assert.ok(await f.until(()=>/codex turn STALLED/.test(f.logs()),6000));
 assert.ok(await f.until(async()=>await f.idle(id),6000),'stalled turn ended');
});

test('a Pocket restart reattaches to the Codex process, mid-turn and between turns',async t=>{
 const f=await fixture(t,18405);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('__SLOW__ survive a restart')})).body.id;
 assert.ok(await f.until(()=>f.calls().length===1));
 await f.stop();await f.start();
 assert.match(f.logs(),/adopted codex session thread=.* turn=true/);
 assert.equal(await f.procs(),1,'process adopted');
 assert.ok(await f.until(async()=>await f.idle(id),6000),'in-flight turn finished after the restart');
 assert.equal((await f.call(`/session/${id}/message`,msg('after restart'))).status,202);
 assert.ok(await f.until(async()=>f.calls().length===2&&await f.idle(id)));
 assert.equal(new Set(f.calls().map(c=>c.pid)).size,1,'the restarted server wrote into the same app-server');
 // and once more while idle
 await f.stop();await f.start();
 assert.match(f.logs(),/adopted codex session thread=.* turn=false/);
 assert.equal((await f.call(`/session/${id}/message`,msg('after idle restart'))).status,202);
 assert.ok(await f.until(async()=>f.calls().length===3&&await f.idle(id)));
 assert.equal(new Set(f.calls().map(c=>c.pid)).size,1);
});

const threadCalls=f=>{try{return fs.readFileSync(path.join(f.dir,'calls.threads'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)}catch{return []}};
test('Codex threads get the reply-suggestion instruction unless the Codex config sets its own',async t=>{
 const f=await fixture(t,18661);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 assert.deepEqual(threadCalls(f).map(c=>c.choices),[true]);
 assert.deepEqual(threadCalls(f).map(c=>c.google),[true],'1.68: Codex threads carry the pocket-google line too');
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-codex-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 fs.writeFileSync(path.join(home,'config.toml'),'developer_instructions = "Operator rules"\n');
 const g=await fixture(t,18701,{CODEX_HOME:home});
 const id2=(await g.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await g.until(async()=>g.calls().length===1&&await g.idle(id2)));
 assert.deepEqual(threadCalls(g).map(c=>c.choices),[false],'an operator\'s developer_instructions are never replaced');
});


test('Codex subagent projection survives reconnect and never resumes a child thread',async t=>{
 const f=await fixture(t,18419);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('__AGENTS__ __SLOW__')})).body.id;
 assert.ok(await f.until(()=>f.calls().length===1));
 const running=(await f.call(`/session/${id}/agents`)).body;
 assert.equal(running.running,1);assert.equal(running.total,1);assert.equal(running.agents[0].task,'Check parser failures');
 await f.stop();await f.start();
 assert.ok(await f.until(async()=>await f.idle(id),6000));
 const done=(await f.call(`/session/${id}/agents`)).body;
 assert.equal(done.running,0);assert.equal(done.agents[0].status,'completed');assert.equal(done.agents[0].latest,'Parser checks passed.');
 const connections=fs.readFileSync(path.join(f.dir,'calls.threads'),'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(connections.length,1,'activity reads never start/resume an extra thread');
});

// 1.53.4: the agents poll runs every 5 s for the open conversation; after one walk of the thread it
// asks only for the newest page, and a completion that arrives later still reaches the panel.
test('a repeated Codex agents poll fetches one newest-first page, not the whole thread',async t=>{
 const f=await fixture(t,18841);
 const itemCalls=()=>{try{return fs.readFileSync(path.join(f.dir,'calls.items'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)}catch{return []}};
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('__AGENTS__ __SLOW__')})).body.id;
 assert.ok(await f.until(()=>f.calls().length===1));
 const first=(await f.call(`/session/${id}/agents`)).body;
 assert.equal(first.total,1);
 const walk=itemCalls();
 assert.ok(walk.length>=1&&walk.every(c=>!c.desc),'the first read walks the thread oldest-first');
 await sleep(4100); // the slow fake turn ends at 1.5 s; the route reuses its previous answer for 4 s. No session reads: those walk the thread too.
 const second=(await f.call(`/session/${id}/agents`)).body;
 const later=itemCalls().slice(walk.length);
 assert.deepEqual(later.map(c=>[c.desc,c.limit]),[[true,50]],'the second read asks for one newest-first page');
 assert.equal(second.running,0);assert.equal(second.agents[0].status,'completed');assert.equal(second.agents[0].latest,'Parser checks passed.');
});

// 1.53.5: a Codex conversation opens newest-first in small pages, keeps what it read per thread (memory and
// disk), and never carries an image payload past the parser.
test('a Codex conversation opens newest-first, caches the transcript across restarts and drops image bytes',async t=>{
 const f=await fixture(t,18881);
 const itemCalls=()=>{try{return fs.readFileSync(path.join(f.dir,'calls.items'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)}catch{return []}};
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id,tid=id.slice(3);
 assert.ok(await f.until(()=>f.calls().length===1));await sleep(600); // the fake turn ends at 200 ms; no session read yet, so the first open builds the cache
 const itemsFile=path.join(f.dir,'sessions',tid+'.items.json');
 const img=()=>({turnId:'t1',item:{type:'imageGeneration',id:randomUUID(),prompt:'a diagram',data:'A'.repeat(3*1024*1024)}});
 const items=[{turnId:'t1',item:{type:'userMessage',id:randomUUID(),content:[{type:'text',text:'hello'}]}}];
 for(let i=0;i<125;i++)items.push(i===30||i===90?img():{turnId:'t1',item:{type:'agentMessage',id:randomUUID(),text:'m'+i}});
 items.push({turnId:'t1',item:{type:'agentMessage',id:randomUUID(),text:'latest'}});
 fs.writeFileSync(itemsFile,JSON.stringify(items));
 const before=itemCalls().length;
 const r1=await f.call(`/session/${id}`);
 assert.equal(r1.status,200);
 const texts=m=>m.messages.flatMap(x=>x.role==='user'?[x.text]:x.blocks.filter(b=>b.t==='text').map(b=>b.text));
 assert.equal(texts(r1.body)[0],'hello');assert.ok(texts(r1.body).at(-1).includes('latest'));
 assert.ok(JSON.stringify(r1.body).length<200_000,'no image bytes reach the response');
 const open=itemCalls().slice(before);
 assert.ok(open.length>=4&&open.every(c=>c.desc&&c.limit===40),'the open pages newest-first in 40s: '+JSON.stringify(open));
 const n1=itemCalls().length;
 const r2=await f.call(`/session/${id}`);
 assert.deepEqual(itemCalls().slice(n1).map(c=>[c.desc,c.limit,c.cursor]),[[true,40,null]],'a reopen fetches one newest page');
 assert.equal(texts(r2.body).length,texts(r1.body).length);
 items.push({turnId:'t2',item:{type:'agentMessage',id:randomUUID(),text:'newer'}});fs.writeFileSync(itemsFile,JSON.stringify(items));
 const r3=await f.call(`/session/${id}`);
 assert.ok(texts(r3.body).at(-1).includes('newer'),'news on the newest page is merged');
 await sleep(1300); // the cache file is written a second after a change
 await f.stop();await f.start();
 const n3=itemCalls().length;
 const r4=await f.call(`/session/${id}`);
 assert.deepEqual(itemCalls().slice(n3).map(c=>[c.desc,c.limit,c.cursor]),[[true,40,null]],'after a restart the disk cache needs one newest page');
 assert.deepEqual(texts(r4.body),texts(r3.body));
 assert.ok(fs.existsSync(path.join(f.dir,'data','codex-transcripts',tid+'.json')),'cache file in the data dir');
});

test('a just-sent Codex message shows as pending until the reader has it, and never twice',async t=>{
 const f=await fixture(t,18781);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('setup')})).body.id;
 assert.ok(await f.until(()=>f.idle(id)));
 const users=async()=>(await f.call(`/session/${id}`)).body.messages.filter(m=>m.role==='user');
 for(const text of ['__SLOW__ __LATEUSER__ please check the logs','__SLOW__ __LATEUSER__ __ATTACHNOTE__ what is in this photo']){
  assert.equal((await f.call(`/session/${id}/message`,msg(text))).status,202);
  assert.deepEqual((await users()).at(-1),{role:'user',text,pending:true},'shown right away, marked pending');
  assert.ok(await f.until(async()=>{const x=await users();return x.at(-1).text.startsWith(text)&&!x.at(-1).pending;}),'replaced by the history item once the reader has it');
  assert.equal((await users()).filter(m=>m.text.startsWith(text)).length,1,'never twice, attachment note or not');
  assert.ok(await f.until(()=>f.idle(id)));
  assert.equal((await users()).some(m=>m.pending),false,'nothing pending once the turn ends');
 }
});

// 1.73.3: a line that parses as JSON but is not an object (a real app-server wrote a bare `null`) threw inside the reader's
// timer and took the whole daemon down.
test('a non-object JSON frame from the app-server is ignored; the daemon and the turn carry on',async t=>{
 const s=await fixture(t,19771);
 const made=await s.call('/new',{cwd:repo,provider:'codex',...msg('__NULLFRAME__ hello')});assert.equal(made.status,202);
 assert.ok(await s.until(async()=>s.calls().length===1&&await s.idle(made.body.id)),'the turn finished: '+s.logs().slice(-600));
 assert.equal((await s.call('/health')).status,200,'the daemon is still up');
 assert.doesNotMatch(s.logs(),/drain failed|TypeError/);
});

// 1.73.7: closing a session escalates. Before, a hung app-server that ignored SIGTERM kept running (and kept the thread's
// writer lock) after the close resolved.
test('closing a Codex session kills an app-server that ignores SIGTERM',async t=>{
 const f=await fixture(t,19781,{FAKE_CODEX_STUBBORN:'1'});
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 assert.equal((await f.call(`/session/${id}/release`,{})).body.released,true);
 await sleep(1500);assert.equal(await f.procs(),1,'it ignored SIGTERM');
 assert.ok(await f.until(async()=>await f.procs()===0,9000),'killed after the grace period');
 assert.match(f.logs(),/did not exit after SIGTERM; killing/);
});

// 1.73.7: the session record proves which process it names. Before, a stale record after a reboot made Pocket SIGTERM whatever
// process group now had the recorded pid; the keeper inherited the daemon's secrets; the record was rewritten in place.
const BOOT=(()=>{try{return fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();}catch{return null;}})();
test('adoption signals nothing it cannot prove is its own; the keeper gets the agent environment; the record is replaced whole',{skip:!BOOT&&'needs /proc'},async t=>{
 const f=await fixture(t,19791);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 const logDir=path.join(f.dir,'data','turnlogs-codex'),metaFile=fs.readdirSync(logDir).find(n=>n.endsWith('.session.json'));
 const meta=()=>JSON.parse(fs.readFileSync(path.join(logDir,metaFile),'utf8'));
 const m=meta();assert.equal(m.bootId,BOOT);assert.match(String(m.pidStart),/^\d+$/);assert.match(String(m.keeperStart),/^\d+$/);
 const environ=fs.readFileSync(`/proc/${m.keeperPid}/environ`,'utf8').split('\0');
 assert.ok(!environ.some(e=>/^POCKET_(PASSWORD|SECRET)=/.test(e)),'the keeper does not carry the daemon secrets');
 const metaPath=path.join(logDir,metaFile);const pin=fs.openSync(metaPath,'r');const inode=fs.fstatSync(pin).ino;// hold the fd open across the rewrite so the rename cannot reuse this inode number — a reuse collides and false-fails the notEqual below
 assert.equal((await f.call(`/session/${id}/message`,msg('again'))).status,202);
 assert.ok(await f.until(async()=>f.calls().length===2&&await f.idle(id)));
 assert.notEqual(fs.statSync(metaPath).ino,inode,'rewritten through a temporary file and a rename');fs.closeSync(pin);
 assert.ok(!fs.readdirSync(logDir).some(n=>n.endsWith('.tmp')));
 // Stale records: from another boot, with the wrong start times, and a pre-1.73.7 record written before this boot.
 await f.stop();
 const live=[];const proc=tag=>{const p=spawn('sh',['-c','sleep 30; :',tag],{detached:true,stdio:'ignore'});live.push(p.pid);return p.pid;};
 t.after(()=>{for(const p of live){try{process.kill(-p,'SIGKILL');}catch{}}});
 const plant=(key,extra,old)=>{const file=path.join(logDir,key+'.session.json');fs.writeFileSync(file,JSON.stringify({threadId:'stale-'+key,pid:proc('app-server'),keeperPid:proc('pocket-keeper'),key,approvalMode:'review',cwd:repo,turn:null,...extra}));if(old)fs.utimesSync(file,new Date('2001-01-01'),new Date('2001-01-01'));};
 plant('aaa1',{bootId:'00000000-0000-0000-0000-000000000000'});
 plant('bbb2',{bootId:BOOT,pidStart:'1',keeperStart:'1'});
 plant('ccc3',{},true);
 await sleep(200);await f.start();
 await sleep(800);
 for(const p of live)assert.ok((()=>{try{process.kill(p,0);return true;}catch{return false;}})(),`process ${p} was not signalled`);
 assert.match(f.logs(),/thread=stale-aaa1 \(from an earlier boot; nothing signalled\)/);assert.match(f.logs(),/thread=stale-ccc3 \(from an earlier boot/);
 assert.match(f.logs(),/codex session ended while the server was down thread=stale-bbb2$/m);
 for(const k of ['aaa1','bbb2','ccc3'])assert.equal(fs.existsSync(path.join(logDir,k+'.session.json')),false,'stale records are removed');
 assert.equal(await f.procs(),1,'the real session was still adopted');
});

// 1.73.8: reads of one thread no longer interleave. Two opens at once each walked the thread into the same cache, and two
// agents polls each walked it, so an older walk could replace a newer merge; a hand-corrupted row in the transcript cache
// made the thread unopenable.
test('concurrent opens and agents polls of one Codex thread share the work; a null row in the cache file is dropped',async t=>{
 const f=await fixture(t,19821);
 const itemCalls=()=>{try{return fs.readFileSync(path.join(f.dir,'calls.items'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)}catch{return []}};
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id,tid=id.slice(3);
 assert.ok(await f.until(()=>f.calls().length===1));await sleep(600);
 const items=[{turnId:'t1',item:{type:'userMessage',id:randomUUID(),content:[{type:'text',text:'hello'}]}}];
 for(let i=0;i<125;i++)items.push({turnId:'t1',item:{type:'agentMessage',id:randomUUID(),text:'m'+i}});
 fs.writeFileSync(path.join(f.dir,'sessions',tid+'.items.json'),JSON.stringify(items));
 let n=itemCalls().length;
 const [a,b]=await Promise.all([f.call(`/session/${id}`),f.call(`/session/${id}`)]);
 assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(a.body.messages.length,b.body.messages.length);
 assert.equal(itemCalls().length-n,5,'one walk of four pages, then one newest page for the second open');
 n=itemCalls().length;
 const [x,y]=await Promise.all([f.call(`/session/${id}/agents`),f.call(`/session/${id}/agents`)]);
 assert.equal(x.status,200);assert.equal(y.status,200);
 assert.equal(itemCalls().slice(n).filter(c=>!c.desc&&c.cursor==null).length,1,'one walk for two agents polls');
 await sleep(1300);await f.stop();
 const cache=path.join(f.dir,'data','codex-transcripts',tid+'.json'),o=JSON.parse(fs.readFileSync(cache,'utf8'));
 o.entries.splice(1,0,null);fs.writeFileSync(cache,JSON.stringify(o));
 await f.start();
 const after=await f.call(`/session/${id}`);assert.equal(after.status,200,'opens with a null row in its cache file');assert.equal(after.body.messages.length,a.body.messages.length);
});

// 1.81: the picker offers Ultra only on a model whose supportedReasoningEfforts list it, so /api/codex/models passes the effort names on.
test('/api/codex/models lists each model\'s supported effort names', async t => {
 const effort = e => ({reasoningEffort: e, description: e});
 const f = await fixture(t, 18441, {FAKE_CODEX_MODELS: JSON.stringify([
  {id: 'gpt-fixture-a', model: 'gpt-fixture-a', displayName: 'Fixture A', supportedReasoningEfforts: ['low', 'high', 'max', 'ultra'].map(effort)},
  {id: 'gpt-fixture-b', model: 'gpt-fixture-b', displayName: 'Fixture B', supportedReasoningEfforts: ['low', 'high', 'max'].map(effort)},
  {id: 'gpt-fixture-c', model: 'gpt-fixture-c', displayName: 'Fixture C'}])});
 const r = await f.call('/codex/models');
 assert.equal(r.status, 200);
 assert.deepEqual(r.body.models.map(m => [m.id, m.efforts]), [['gpt-fixture-a', ['low', 'high', 'max', 'ultra']], ['gpt-fixture-b', ['low', 'high', 'max']], ['gpt-fixture-c', undefined]]);
});


test('child thread lifecycle cannot complete the parent or replace its turn id',async t=>{
 const f=await fixture(t,18689);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('__CHILD_LIFECYCLE__ __HANG__')})).body.id;
 assert.ok(await f.until(()=>f.calls().length===1));
 await sleep(150);
 const response=(await f.call(`/session/${id}`)).body;
 assert.equal(response.active,true,'parent stays active after child completion');
 assert.equal(response.state.kind,'running');
 const files=fs.readdirSync(path.join(f.dir,'data','turnlogs-codex')).filter(n=>n.endsWith('.session.json'));
 const meta=JSON.parse(fs.readFileSync(path.join(f.dir,'data','turnlogs-codex',files[0]),'utf8'));
 assert.notEqual(meta.turn.turnId,'child-turn','steering and interrupt still target the parent');
 const agents=(await f.call(`/session/${id}/agents`)).body;
 assert.equal(agents.total,1,'parent-owned subagent activity is still projected');assert.equal(agents.agents[0].status,'completed');
 await f.call(`/session/${id}/stop`,{});
 assert.ok(await f.until(()=>f.idle(id)));
});

// 1.124.3: a browser following a Codex reply numbers what it saw by the turn's events. When the reply ends while the connection
// is down, the reconnect lands in watch mode carrying that number, which was read as an item id: nothing matched, every item
// counted as already seen, and the end of the reply never showed. The browser is told the turn is over and reads it again.
test('a reconnect carrying a turn event number after the Codex reply ended is told the turn is over',async t=>{
 const f=await fixture(t,18883);
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)));
 const ac=new AbortController(),dec=new TextDecoder();let seen='';
 const read=f.events(id,ac.signal,{'last-event-id':'3'}).then(async r=>{const reader=r.body.getReader();for(;;){const {value,done}=await reader.read();if(done)break;seen+=dec.decode(value,{stream:true});}}).catch(()=>{});
 await sleep(3000);ac.abort();await read;
 const data=seen.split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));
 assert.ok(data.some(d=>d.type==='done'),'the browser is told the turn ended: '+JSON.stringify(data));
});

// 1.124.4: a Codex start refused before an app-server was running (here: the pipe directory is refused) answered 500 on the
// message route and the delivery receipt kept it, so Retry same message replayed the failure. It answers 503 not_started, as
// the Claude route does since 1.124.3, and the same message goes through once the cause is gone.
test('a Codex start that never reached the app-server keeps no delivery receipt, so Retry same message sends it',async t=>{
 const pipes=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-pipes-'));t.after(()=>fs.rmSync(pipes,{recursive:true,force:true}));
 const f=await fixture(t,18407,{POCKET_PIPE_DIR:pipes,POCKET_IDLE_CLOSE_MS:'300'});
 const id=(await f.call('/new',{cwd:repo,provider:'codex',...msg('first')})).body.id;
 assert.ok(await f.until(async()=>f.calls().length===1&&await f.idle(id)&&await f.procs()===0,6000),'its app-server closed when idle');
 const codexDir=path.join(pipes,'codex');fs.rmSync(codexDir,{recursive:true,force:true});fs.writeFileSync(codexDir,''); // a file where the pipe directory goes
 const send=msg('send it once it can start');
 const first=await f.call(`/session/${id}/message`,send);
 assert.equal(first.status,503,JSON.stringify(first.body));assert.equal(first.body.code,'not_started');
 assert.equal(f.calls().length,1,'only the first message reached an app-server');
 assert.equal(await f.procs(),0,'no app-server was left running');
 fs.rmSync(codexDir);
 const again=await f.call(`/session/${id}/message`,send);
 assert.equal(again.status,202,'Retry same message starts it: '+JSON.stringify(again.body));
 assert.ok(await f.until(()=>f.calls().some(c=>c.text==='send it once it can start')));
});


test('a watched GitHub check clears when its command finishes inside a still-running Codex reply', async t => {
  const f = await fixture(t, 18439);
  const { body: { id } } = await f.call('/new', { provider:'codex', cwd:repo, ...msg('__WATCH_CHECKS__') });
  const state = async () => (await f.call('/sessions')).body.sessions.find(s => s.id === id)?.state;
  assert.ok(await f.until(async () => (await state())?.label === 'Waiting for GitHub checks'));
  fs.writeFileSync(path.join(f.dir, 'calls.checks-finished'), '');
  assert.ok(await f.until(async () => (await state())?.label === 'Running'));
  await f.call(`/session/${id}/stop`, {});
});

test('voice capability is loopback only and starts or continues work with an explicit model and effort', async t => {
 const key = randomBytes(32).toString('hex');
 const auth = {'content-type':'application/json', authorization:'Bearer '+key};
 const f = await fixture(t, 18488, {
  POCKET_VOICE_KEY_SHA256: createHash('sha256').update(key).digest('hex'),
  POCKET_VOICE_WORKSPACES: JSON.stringify({test: repo}),
  FAKE_CODEX_MODELS: JSON.stringify([{id:'gpt-6-astra', supportedReasoningEfforts:[{reasoningEffort:'high'}]}]),
 });
 const request = {workspace:'test', provider:'codex', model:'gpt-6-astra', effort:'high', ...msg('voice launch')};
 assert.equal((await f.call('/voice/start', request)).status, 404, 'a browser cookie does not confer the capability');
 assert.equal((await f.call('/voice/start', request, {...auth, 'x-forwarded-for':'192.0.2.1'})).status, 404);
 assert.equal((await f.call('/voice/start', {...request, effort:undefined}, auth)).status, 400);
 assert.equal((await f.call('/voice/start', {...request, effort:'low'}, auth)).status, 400);
 assert.equal((await f.call('/voice/start', {...request, workspace:'/etc'}, auth)).status, 403);
 assert.equal((await f.call('/voice/options', undefined, auth)).body.approvalMode, 'review');
 assert.equal((await f.call('/voice/start', {...request, approvalMode:'full'}, auth)).status, 403);
 const created = await f.call('/voice/start', request, auth);
 assert.equal(created.status, 202, JSON.stringify(created.body));
 const id = created.body.id;
 assert.equal((await f.call('/voice/start', request, auth)).body.id, id, 'retry keeps the original session');
 assert.ok(await f.until(async () => f.calls().length === 1 && await f.idle(id)));
 assert.equal(f.calls()[0].model, 'gpt-6-astra');
 assert.equal(f.calls()[0].effort, 'high');
 assert.equal((await f.call('/session/'+id+'/message', msg('ordinary route'), auth)).status, 401);
 const follow = await f.call('/voice/message', {id, model:'gpt-6-astra', effort:'high', ...msg('voice follow-up')}, auth);
 assert.equal(follow.status, 202, JSON.stringify(follow.body));
 assert.ok(await f.until(async () => f.calls().length === 2 && await f.idle(id)));
 const prompt = '__CXREQ__ ' + JSON.stringify({method:'item/tool/requestUserInput',
   params:{questions:[{id:'q', question:'Which site?', options:[{label:'Test', description:'Use the test site'}]}]}});
 const paused = await f.call('/voice/message', {id, model:'gpt-6-astra', effort:'high', ...msg(prompt)}, auth);
 assert.equal(paused.status, 202, JSON.stringify(paused.body));
 let wanted;
 assert.ok(await f.until(async () => {
   wanted = (await f.call('/cli/session/'+id)).body?.questions?.[0];
   return Boolean(wanted);
 }));
 assert.equal(wanted.questions[0].id, 'q');
 assert.equal((await f.call('/voice/answer', {id, request:randomUUID(), answers:{q:['yes']}}, auth)).status, 409);
 assert.equal((await f.call('/voice/message', {id, model:'gpt-6-astra', effort:'high', ...msg('skip the question')}, auth)).status, 409);
 assert.equal((await f.call('/voice/answer', {id, request:wanted.id, answers:{q:['Test']}}, auth)).status, 200);
 assert.ok(await f.until(async () => await f.idle(id)));
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir,'calls.cxapprovals'),'utf8')).result.answers.q.answers, ['Test']);

});

test('voice Full access requires both server settings and preserves the existing mode of follow-ups', async t => {
 const key = randomBytes(32).toString('hex');
 const auth = {'content-type':'application/json', authorization:'Bearer '+key};
 const config = {
  POCKET_VOICE_KEY_SHA256: createHash('sha256').update(key).digest('hex'),
  POCKET_VOICE_WORKSPACES: JSON.stringify({test: repo}),
  POCKET_VOICE_ALLOW_FULL_ACCESS: '1',
  FAKE_CODEX_MODELS: JSON.stringify([{id:'gpt-6-astra', supportedReasoningEfforts:[{reasoningEffort:'high'}]}]),
 };
 const model = {model:'gpt-6-astra', effort:'high'};
 const start = {workspace:'test', provider:'codex', ...model};
 const full = {approvalMode:'full'};
 const blocked = await fixture(t, 18493, {...config, POCKET_ALLOW_FULL_ACCESS:'0'});
 assert.equal((await blocked.call('/voice/options', undefined, auth)).body.approvalMode, 'review');
 assert.equal((await blocked.call('/voice/start', {...start, ...full, ...msg('blocked')}, auth)).status, 403);
 const f = await fixture(t, 18489, config);
 const options = (await f.call('/voice/options', undefined, auth)).body;
 assert.equal(options.approvalMode, 'full');
 for (const [mode, sandbox, policy] of [[full, 'danger-full-access', 'never'], [{}, 'read-only', 'untrusted']]) {
  const count = f.calls().length;
  const created = await f.call('/voice/start', {...start, ...mode, ...msg('voice launch')}, auth);
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  assert.ok(await f.until(async () => f.calls().length >= count + 1 && await f.idle(id)));
  assert.deepEqual([threadCalls(f).at(-1).sandbox, threadCalls(f).at(-1).approvalPolicy], [sandbox, policy]);
  await f.call(`/session/${id}/release`, {});
  const follow = await f.call('/voice/message', {id, ...model, ...full, ...msg('voice follow-up')}, auth);
  assert.equal(follow.status, 202, JSON.stringify(follow.body));
  assert.ok(await f.until(async () => f.calls().length === count + 2 && await f.idle(id)));
  assert.deepEqual([threadCalls(f).at(-1).sandbox, threadCalls(f).at(-1).approvalPolicy], [sandbox, policy]);
 }
 const claude = options.claude[0];
 const launched = await f.call('/voice/start', {...start, provider:'claude', model:claude.id,
  effort:claude.efforts[0], ...full, ...msg('voice launch with Claude')}, auth);
 assert.equal(launched.status, 202, JSON.stringify(launched.body));
 const callsFile = path.join(f.dir, 'calls');
 assert.ok(await f.until(() => fs.existsSync(callsFile) && fs.statSync(callsFile).size > 0));
 const launchedCall = JSON.parse(fs.readFileSync(callsFile, 'utf8').trim().split('\n').at(-1));
 assert.equal(launchedCall.permissionMode, 'bypassPermissions');
});

test('the owner workspace option accepts a real folder outside the voice aliases', async t => {
 const key = randomBytes(32).toString('hex');
 const auth = {'content-type':'application/json', authorization:'Bearer '+key};
 const f = await fixture(t, 18491, {
  POCKET_VOICE_KEY_SHA256: createHash('sha256').update(key).digest('hex'),
  POCKET_VOICE_OWNER_WORKSPACES: '1',
  POCKET_VOICE_ALLOW_FULL_ACCESS: '1',
  FAKE_CODEX_MODELS: JSON.stringify([{id:'gpt-6-astra', supportedReasoningEfforts:[{reasoningEffort:'high'}]}]),
 });
 const options = (await f.call('/voice/options', undefined, auth)).body;
 assert.equal(options.allowWorkspacePaths, true);
 const request = {workspace:f.dir, provider:'codex', model:'gpt-6-astra', effort:'high', approvalMode:'full', ...msg('voice owner workspace')};
 assert.equal((await f.call('/voice/start', request)).status, 404);
 assert.equal((await f.call('/voice/start', {...request, workspace:path.join(f.dir, 'missing')}, auth)).status, 400);
 const launched = await f.call('/voice/start', request, auth);
 assert.equal(launched.status, 202, JSON.stringify(launched.body));
 assert.ok(await f.until(async () => f.calls().length === 1 && await f.idle(launched.body.id)));
 assert.equal(threadCalls(f).at(-1).sandbox, 'danger-full-access');
 await f.call(`/session/${launched.body.id}/release`, {});
 const follow = await f.call('/voice/message', {id:launched.body.id, model:request.model, effort:request.effort, approvalMode:'full', ...msg('owner workspace follow-up')}, auth);
 assert.equal(follow.status, 202, JSON.stringify(follow.body));
});

test('Pocket voice endpoints share a rate limit after authentication', async t => {
 const token = randomBytes(32).toString('hex');
 const f = await fixture(t, 18436, { POCKET_VOICE_KEY_SHA256: createHash('sha256').update(token).digest('hex') });
 const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
 assert.equal((await f.call('/voice/options')).status, 404);
 for (let i = 0; i < 30; i++) assert.equal((await f.call('/voice/options', undefined, auth)).status, 200);
 for (const end of ['start', 'message', 'answer']) {
  const limited = await f.call(`/voice/${end}`, {}, auth);
  assert.equal(limited.status, 429);
  assert.match(limited.body.error, /Too many Pocket voice requests/);
 }
 assert.equal((await f.call('/voice/options')).status, 404);
 assert.equal((await f.call('/health')).status, 200);
 assert.deepEqual(f.calls(), []);
});

test('voice organizer creates an ordinary task and a Conductor card, and prepares scheduled work for approval', async t => {
 const key = randomBytes(32).toString('hex');
 const auth = {'content-type':'application/json', authorization:'Bearer '+key};
 const f = await fixture(t, 18479, {POCKET_SPECIALISTS:'1', POCKET_VOICE_ORGANIZER:'1',
  POCKET_VOICE_KEY_SHA256:createHash('sha256').update(key).digest('hex'), POCKET_VOICE_WORKSPACES:JSON.stringify({test:repo})});
 await f.call('/settings', {tasks:true,projects:true});
 const task = {...msg('Review the fixture'),summary:'Fixture only.',workspace:'test'};
 assert.equal((await f.call('/voice/task',task)).status,404);
 const saved = await f.call('/voice/task',task,auth);
 assert.equal(saved.status,200,JSON.stringify(saved.body));
 assert.equal((await f.call('/voice/task',task,auth)).body.id,saved.body.id);
 const make = {name:'Fixture project',summary:'Fixture only.',next:'Check result',workspace:'test',mode:'conductor',clientMessageId:randomUUID()};
 const project = await f.call('/voice/project',make,auth);
 assert.equal(project.status,200,JSON.stringify(project.body));
 assert.equal(project.body.mode,'conductor');
 assert.equal((await f.call('/voice/project',make,auth)).body.id,project.body.id);
 assert.equal((await f.call('/voice/project',{...make,clientMessageId:randomUUID()},auth)).status,409);
 assert.equal((await f.call('/voice/project',{...make,workspace:'/etc',clientMessageId:randomUUID()},auth)).status,403);
 const roster = await f.call('/voice/agents',undefined,auth);
 assert.ok(roster.body.agents.some(a => a.id === 'sam-seo' && a.name));
 const started = await f.call('/new',{cwd:repo,provider:'codex',...msg('Fixture session')});
 const session = started.body.id;
 assert.ok(await f.until(async()=>await f.idle(session)));
 const spec = {session,agent:'sam-seo',task:'Review the fixture',next:'2030-02-02T09:00:00-05:00',
  timeZone:'America/New_York',cron:'0 9 * * 1',clientMessageId:randomUUID()};
 const proposal = await f.call('/voice/assignment',spec,auth);
 assert.equal(proposal.status,200,JSON.stringify(proposal.body));
 assert.equal(proposal.body.status,'pending_approval');
 assert.equal((await f.call('/voice/assignment',spec,auth)).body.proposal,proposal.body.proposal);
 const approvals = await f.call('/session/'+session+'/pending-approvals');
 assert.ok(JSON.stringify(approvals.body).includes(proposal.body.proposal));
 assert.equal((await f.call('/voice/assignment',{...spec,access:'full',clientMessageId:randomUUID()},auth)).status,403);
});

test('voice project reads return scoped cards, linked agents and bounded pages without mutating the board', async t => {
 const key = randomBytes(32).toString('hex');
 const auth = {authorization:'Bearer '+key};
 const outside = path.dirname(repo);
 const env = {POCKET_SPECIALISTS:'1', POCKET_VOICE_PROJECT_READS:'1',
  POCKET_VOICE_KEY_SHA256:createHash('sha256').update(key).digest('hex'), POCKET_VOICE_WORKSPACES:JSON.stringify({test:repo})};
 const present = '11111111-1111-4111-8111-111111111111', missing = '22222222-2222-4222-8222-222222222222';
 const fakeSecret = ['ghp', 'aB12cD34eF56gH78iJ90kL12mN34oP56qR78'].join('_');
 const seed = dir => {
  const data = path.join(dir,'data'), sessions = path.join(dir,'sessions','fixture');
  fs.mkdirSync(data,{recursive:true});
  fs.mkdirSync(sessions,{recursive:true});
  const at = '2026-12-05T17:00:00Z';
  fs.writeFileSync(path.join(sessions,present+'.jsonl'), JSON.stringify({
   type:'user', sessionId:present, cwd:repo, timestamp:at, message:{role:'user',content:'Fixture conversation'}
  })+'\n');
  fs.writeFileSync(path.join(data,'projects.json'),JSON.stringify({version:1,projects:[
   {id:'planning-assistant-northridge-agent', name:'Planning assistant (Northridge Agent)', status:'waiting', directory:repo,
    revision:7, updated:at, verified:at, sessions:[present,missing], summary:'Review is ready', next:'Ship after review',
    waitingFor:'Owner approval', doneWhen:'Checks pass',
    tasks:[{id:'step-one',text:'Verify search',check:'Exact card returned'},{id:'step-two',text:'Prepare release',done:true}],
    history:[{at,action:'note',detail:'Earlier note'},{at,action:'note',detail:fakeSecret}]},
   {id:'second',name:'Another Northridge Agent',status:'waiting',directory:repo,updated:at},
   {id:'hidden',name:'Hidden Northridge Agent',directory:outside,updated:at},
   {id:'legacy:card',name:'Legacy card',status:'done',updated:at},
  ]}));
  fs.writeFileSync(path.join(data,'specialists.json'),JSON.stringify({version:1,agents:[{
   id:'sam-seo',profile:{id:'sam-seo',name:'Sam'},archived:false,chats:[],
   assignments:[{id:'weekly',source:present,task:'Review the card',repeat:'schedule',hookHash:'private',next:'2030-01-01T09:00:00Z'}]
  }]}));
  fs.writeFileSync(path.join(data,'job-keys.json'),JSON.stringify({version:1,keys:[],proposals:[],runs:[
   {keyId:'sam:weekly',run:'jr-123456789012',conversation:present,startedAt:at,endedAt:at,status:'done',reply:'raw transcript'},
   {keyId:'sam:weekly',run:'jr-111111111111',conversation:missing,startedAt:at,endedAt:at,status:'done'},
   {keyId:'agent:unrelated:assignment',run:'jr-222222222222',conversation:randomUUID(),startedAt:at,endedAt:at,status:'done'},
  ]}));
 };
 const f = await fixture(t,18480,env,seed);
 const get = (route, headers=auth) => f.call('/voice/'+route,undefined,headers);
 assert.equal((await get('projects')).body.code,'projects_off');
 await f.call('/settings',{projects:true});
 for (const headers of [{},{authorization:'Bearer invalid'},{...auth,'x-forwarded-for':'127.0.0.1'}])
  assert.equal((await get('projects',headers)).status,404);
 const original = fs.readFileSync(path.join(f.dir,'data','projects.json'),'utf8');
 const query = 'projects?query=northridge-agent&status=waiting&limit=1';
 const first = (await get(query)).body;
 assert.deepEqual([first.items.length,first.total,first.next_offset],[1,2,1]);
 assert.equal((await get(query+'&offset=1')).body.next_offset,null);
 assert.equal((await get('projects?query=missing')).body.total,0);
 assert.equal((await get('projects?limit=21')).status,400);
 assert.equal((await get('projects?query=a&query=b')).status,400);
 assert.equal((await get('project-card?id=hidden')).status,404);
 assert.equal((await get('project-card?id=legacy%3Acard')).status,404);
 assert.equal((await get('project-card?id=missing')).status,404);
 const card = 'project-card?id=planning-assistant-northridge-agent';
 const overview = (await get(card+'&limit=1')).body;
 assert.equal(overview.project.status,'waiting');
 assert.equal(overview.project.waiting_for,'Owner approval');
 assert.equal(overview.project.done_when,'Checks pass');
 assert.equal(overview.project.revision,7);
 assert.equal(overview.steps.items[0].passes_when,'Exact card returned');
 assert.equal(overview.steps.next_offset,1);
 assert.equal((await get(card+'&section=steps&offset=1')).body.steps.items[0].done,true);
 assert.equal(overview.updates.items[0].detail,'[sensitive text withheld]');
 assert.equal((await get(card+'&section=updates&offset=1')).body.updates.items[0].detail,'Earlier note');
 assert.equal(overview.sessions.total,1);
 assert.equal(overview.sessions.items[0].id,present);
 assert.equal(overview.sessions.items[0].agent,'Sam');
 assert.equal(overview.assignments.items[0].task,'Review the card');
 assert.equal(overview.agent_activity.total,1);
 assert.equal(overview.agent_activity.items[0].status,'done');
 assert.ok(!JSON.stringify(overview).includes('raw transcript'));
 assert.ok(!JSON.stringify(overview).includes('hookHash'));
 assert.equal((await f.call('/voice/project-card',{},auth)).status,404);
 assert.equal(fs.readFileSync(path.join(f.dir,'data','projects.json'),'utf8'),original);

 const owner = await fixture(t,18481,{...env,POCKET_VOICE_OWNER_WORKSPACES:'1'},seed);
 await owner.call('/settings',{projects:true});
 const ownerCard = (await owner.call('/voice/'+card,undefined,auth)).body;
 assert.equal(ownerCard.sessions.total,2);
 assert.equal(ownerCard.sessions.items.find(s=>s.id===missing).available,false);
 assert.equal(ownerCard.agent_activity.total,2);
 assert.equal((await owner.call('/voice/project-card?id=legacy%3Acard',undefined,auth)).body.project.status,'done');
 assert.equal((await owner.call('/voice/project-card?id=legacy%3Acard',undefined,auth)).body.project.link,'/#/projects');
 const locked = await fixture(t,18483,{...env,POCKET_VOICE_OWNER_WORKSPACES:'1',POCKET_LOCK_CWD:'1',POCKET_DEFAULT_CWD:repo},seed);
 await locked.call('/settings',{projects:true});
 assert.equal((await locked.call('/voice/project-card?id=hidden',undefined,auth)).status,404);
 assert.equal((await locked.call('/voice/'+card,undefined,auth)).body.sessions.total,1);
 const disabled = await fixture(t,18482,{...env,POCKET_VOICE_PROJECT_READS:'0'});
 await disabled.call('/settings',{projects:true});
 assert.equal((await disabled.call('/voice/projects',undefined,auth)).status,404);
});

test('owner voice reads only file and Vault projections; exposure waits for the owner and links revoke', async t => {
 const key = randomBytes(32).toString('hex');
 const auth = {'content-type':'application/json',authorization:'Bearer '+key};
 const env = {POCKET_VOICE_OWNER_TOOLS:'1',POCKET_VOICE_OWNER_WORKSPACES:'1',
  POCKET_VOICE_KEY_SHA256:createHash('sha256').update(key).digest('hex'), POCKET_VAULT_KEY:randomBytes(32).toString('base64')};
 const f = await fixture(t,23840,env);
 await f.call('/settings',{documents:true,vault:true});
 fs.writeFileSync(path.join(f.dir,'files','report.md'),'# Fixture report\nFinished.');
 const files = (await f.call('/voice/files?query=fixture',undefined,auth)).body;
 assert.equal(files.total,1);
 const id=files.items[0].id, binding=createHash('sha256').update('fixture chat').digest('hex');
 const file=(opts='')=>f.call('/voice/file?id='+id+opts,undefined,auth);
 const change=(visibility, request=randomUUID())=>f.call('/voice/file-visibility',{id,visibility,binding,clientMessageId:request},auth);
 assert.equal((await file('&preview=true')).body.preview,'# Fixture report\nFinished.');
 assert.equal((await f.call('/voice/files')).status,404);
 const delivery=randomUUID(), pending=(await change('link',delivery)).body;
 assert.equal(pending.status,'pending_owner_approval');
 assert.equal((await change('link',delivery)).body.request,pending.request);
 assert.equal((await file()).body.visibility,'private');
 const query='&request='+pending.request+'&binding=';
 assert.equal((await file(query+binding)).body.decision,'pending');
 assert.equal((await file(query+'f'.repeat(64))).status,403);
 const answer='/documents/requests/'+pending.request+'/answer';
 assert.ok((await f.call(answer,{decision:'allow'},auth)).status >= 400);
 assert.equal((await f.call(answer,{decision:'allow'})).status,200);
 const shared=(await file(query+binding)).body;
 assert.equal(shared.visibility,'link');
 assert.match(shared.share_path,/^\/share\//);
 assert.equal((await file()).body.share_path,undefined);
 assert.equal((await change('private')).body.visibility,'private');
 assert.equal((await file(query+binding)).body.share_path,undefined);
 const publish=(await change('public')).body;
 assert.equal((await f.call('/documents/requests/'+publish.request+'/answer',{decision:'allow'})).status,200);
 assert.equal((await file()).body.public_path,'/files/report.md');
 assert.equal((await f.call('/vault/act',{action:'add',kind:'token',name:'fixture-token',values:{value:'fixture-value-only'},notes:'fixture note'})).status,200);
 const vault=(await f.call('/voice/vault',undefined,auth)).body;
 assert.equal(vault.items[0].name,'fixture-token');
 assert.deepEqual(vault.items[0].fields,['value']);
 assert.ok(!JSON.stringify(vault).includes('fixture-value-only'));
 assert.ok(!JSON.stringify(vault).includes('fixture note'));
 assert.equal((await f.call('/voice/attention',undefined,auth)).body.file_requests,0);
 const locked=await fixture(t,23841,{...env,POCKET_LOCK_CWD:'1'});
 assert.equal((await locked.call('/voice/files',undefined,auth)).status,404);
});

test('owner voice can launch OpenRouter but Antigravity only prepares an owner start',async t=>{
 const key=randomBytes(32).toString('hex'),auth={'content-type':'application/json',authorization:'Bearer '+key};
 const f=await fixture(t,23842,{POCKET_VOICE_OWNER_TOOLS:'1',POCKET_VOICE_OWNER_WORKSPACES:'1',
  POCKET_VOICE_WORKSPACES:JSON.stringify({test:repo}),
  POCKET_VOICE_KEY_SHA256:createHash('sha256').update(key).digest('hex'),POCKET_ACP_ENABLE:'1',
  POCKET_ACP_CMD:process.execPath,POCKET_ACP_ARGS:path.join(repo,'test/fake-acp.mjs'),
  POCKET_AGY_ENABLE:'1',POCKET_AGY_CMD:path.join(repo,'test/fake-acp.mjs')});
 const options=(await f.call('/voice/options',undefined,auth)).body;
 assert.equal(options.antigravity,'owner_start_link');
 const request={...msg('Review a fixture'),workspace:repo};
 assert.equal((await f.call('/voice/attended-start',{...request,workspace:'/etc'},auth)).status,400);
 const draft=await f.call('/voice/attended-start',request,auth);
 assert.equal(draft.body.status,'awaiting_owner_start');
 assert.equal((await f.call('/voice/attended-start',request,auth)).body.start_id,draft.body.start_id);
 const entry=(await f.call('/start/'+draft.body.start_id)).body;
 assert.equal(entry.provider,'antigravity');
 assert.equal(entry.startedSession,undefined);
 const turn={...request,model:options.acp[0].id,effort:'default'};
 assert.equal((await f.call('/voice/start',{...turn,provider:'antigravity'},auth)).status,400);
 const direct=await f.call('/voice/start',{...turn,provider:'acp'},auth);
 assert.equal(direct.status,202,JSON.stringify(direct.body));
 assert.match(direct.body.id,/^acp:/);
 await f.call('/session/'+encodeURIComponent(direct.body.id)+'/stop',{});
});
