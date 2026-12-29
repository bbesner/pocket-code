import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {once} from 'node:events';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHmac} from 'node:crypto';
test('CLI updater routes require browser authentication, reject cross-site writes, and refuse arbitrary install versions',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-updates-http-')),repo=path.resolve(import.meta.dirname,'..'),secret='test-only-signing',exp=String(Date.now()+3600000);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(POCKET|VAPID|CODEX|CLAUDE)_/.test(k)));
 const child=spawn(process.execPath,['server.mjs'],{cwd:repo,env:{...env,PORT:'0',POCKET_ENV_FILE:'',POCKET_PASSWORD:'test-only',POCKET_SECRET:secret,POCKET_SKILLS:'0',POCKET_AUTO_TITLES:'0',POCKET_CODEX:'0',POCKET_DOCUMENTS_DIR:path.join(dir,'documents'),POCKET_DATA_DIR:dir,POCKET_SESSION_ROOT:path.join(dir,'sessions'),CLAUDE_BIN:path.join(repo,'test/fake-claude.mjs')},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
 t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit');}fs.rmSync(dir,{recursive:true,force:true});});
 for(let i=0;i<200&&!output.includes('listening on');i++)await new Promise(r=>setTimeout(r,30));
 const port=output.match(/listening on 127\.0\.0\.1:(\d+)/)?.[1];assert.ok(port,output);const base='http://127.0.0.1:'+port+'/api/cli-updates';
 const headers={cookie:'pc_auth='+exp+'.'+createHmac('sha256',secret).update(exp).digest('hex'),'content-type':'application/json'};
 assert.equal((await fetch(base)).status,401);
 assert.equal((await fetch(base,{headers:{authorization:'Bearer '+fs.readFileSync(path.join(dir,'cli-token'),'utf8').trim()}})).status,401);
 assert.equal((await fetch(base+'/upgrade',{method:'POST',headers:{...headers,origin:'https://outside.test'},body:'{}'})).status,403);
 assert.equal((await fetch(base+'/switch',{method:'POST',headers:{...headers,origin:'https://outside.test'},body:'{}'})).status,403);
 assert.equal((await fetch(base+'/upgrade',{method:'POST',headers:{...headers,'content-type':'text/plain'},body:'{}'})).status,415);
 assert.equal((await fetch(base+'/upgrade',{method:'POST',headers,body:JSON.stringify({selections:[{key:'claude',version:'1.2.3; echo nope'}]})})).status,409);
 const s=await(await fetch(base,{headers})).json();assert.equal(s.hour,4);assert.equal(s.providers[0].canUpgrade,false);assert.equal(s.job,null);assert.equal(fs.existsSync(path.join(dir,'cli-runtimes','state.json')),false,'no automatic install or network check for custom runtime');
});

test('selected binaries survive restart; existing Claude and Codex processes are adopted and change only on the next turn',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-update-lifecycle-')),repo=path.resolve(import.meta.dirname,'..'),secret='lifecycle-signing',exp=String(Date.now()+3600000);
 const headers={cookie:'pc_auth='+exp+'.'+createHmac('sha256',secret).update(exp).digest('hex'),'content-type':'application/json'};
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(POCKET|VAPID|CODEX|CLAUDE)_/.test(k)));
 const runtime=path.join(dir,'data','cli-runtimes'),bin=path.join(dir,'.npm-global','bin');fs.mkdirSync(runtime,{recursive:true});fs.mkdirSync(bin,{recursive:true});
 for(const key of ['claude','codex']){fs.symlinkSync(path.join(repo,'test','fake-'+key+'.mjs'),path.join(bin,key));fs.copyFileSync(path.join(repo,'test','fake-'+key+'.mjs'),path.join(runtime,key+'.mjs'));fs.chmodSync(path.join(runtime,key+'.mjs'),0o700);}
 let child,base;
 const stop=async()=>{if(child?.exitCode===null){child.kill();await once(child,'exit');}};
 const boot=async()=>{let output='';child=spawn(process.execPath,['server.mjs'],{cwd:repo,env:{...env,HOME:dir,PORT:'0',POCKET_ENV_FILE:'',POCKET_PASSWORD:'test-only',POCKET_SECRET:secret,POCKET_SKILLS:'0',POCKET_AUTO_TITLES:'0',POCKET_CLI_UPDATES:'0',POCKET_DOCUMENTS_DIR:path.join(dir,'documents'),POCKET_DATA_DIR:path.join(dir,'data'),POCKET_SESSION_ROOT:path.join(dir,'sessions'),POCKET_TEST_CALLS:path.join(dir,'calls')},stdio:['ignore','pipe','pipe']});child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);for(let i=0;i<200&&!output.includes('listening on');i++)await new Promise(r=>setTimeout(r,30));const port=output.match(/listening on 127\.0\.0\.1:(\d+)/)?.[1];assert.ok(port,output);base='http://127.0.0.1:'+port;};
 const call=async(p,body)=>{const r=await fetch(base+'/api'+p,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});assert.ok(r.ok,await r.clone().text());return r.json();};
 const idle=async()=>{for(let i=0;i<200;i++){if((await call('/health')).active===0)return;await new Promise(r=>setTimeout(r,30));}assert.fail('not idle');};
 const metas=key=>{const folder=path.join(dir,'data',key==='claude'?'turnlogs':'turnlogs-codex');return fs.readdirSync(folder).filter(f=>f.endsWith(key==='claude'?'.runner.json':'.session.json')).map(f=>JSON.parse(fs.readFileSync(path.join(folder,f),'utf8')));};
 t.after(async()=>{await stop();for(const key of ['claude','codex']){try{for(const m of metas(key))for(const pid of [m.pid,m.keeperPid]){try{process.kill(-pid,'SIGKILL');}catch{}}}catch{}}fs.rmSync(dir,{recursive:true,force:true});});
 await boot();const sessions={};
 for(const key of ['claude','codex']){sessions[key]=(await call('/new',{cwd:dir,provider:key,text:'first message',clientMessageId:crypto.randomUUID()})).id;await idle();}
 const previous=Object.fromEntries(['claude','codex'].map(k=>[k,metas(k)[0]]));
 await call('/session/'+sessions.claude+'/message',{text:'__HANG__ working',clientMessageId:crypto.randomUUID()});
 await stop();
 fs.writeFileSync(path.join(runtime,'state.json'),JSON.stringify({providers:Object.fromEntries(['claude','codex'].map(key=>[key,{active:{bin:path.join(runtime,key+'.mjs'),version:'2.0.0'}}])),job:null}));
 await boot();
 for(const key of ['claude','codex']){
  assert.equal(metas(key)[0].pid,previous[key].pid,'restart must adopt the old process');
  const provider=(await call('/cli-updates')).providers.find(p=>p.key===key);
  assert.equal(provider.olderSessions,1);
  assert.equal(provider.older[0].id,sessions[key]);assert.equal(provider.older[0].busy,key==='claude');
  if(key==='claude'){
   assert.equal((await fetch(base+'/api/cli-updates/switch',{method:'POST',headers,body:JSON.stringify({key,id:sessions[key],interrupt:false})})).status,409,'idle action refuses a running turn');
   assert.equal((await fetch(base+'/api/cli-updates/switch',{method:'POST',headers,body:JSON.stringify({key,id:sessions[key],interrupt:true})})).status,202,'explicit stop interrupts only the selected turn');
   await idle();
  }else assert.equal((await fetch(base+'/api/cli-updates/switch',{method:'POST',headers,body:JSON.stringify({key,id:sessions[key],interrupt:false})})).status,202,'an explicit switch can release an idle process');
  for(let i=0;i<100&&metas(key).some(m=>m.pid===previous[key].pid);i++)await new Promise(r=>setTimeout(r,30));
  assert.equal((await call('/cli-updates')).providers.find(p=>p.key===key).olderSessions,0);
  await call('/session/'+sessions[key]+'/message',{text:'second message',clientMessageId:crypto.randomUUID()});await idle();
  const current=metas(key).find(m=>m.cliBin===path.join(runtime,key+'.mjs'));assert.ok(current,key+' wrote the selected binary to process metadata');assert.notEqual(current.pid,previous[key].pid,'next turn uses a new process');assert.equal(current.cliBin,path.join(runtime,key+'.mjs'));
 }
});

// 1.180: Pocket Code chosen with the CLIs, or asked for while a reply runs, waits instead of being refused; Cancel takes it
// back. The server runs from a stand-in checkout (links to this one's files beside a .git that only names a commit), the
// release (99.0.0) does not exist and the update is cancelled before it could start, so nothing can be installed anywhere.
test('1.180: a Pocket Code update asked for while a reply runs waits and says for how many, and Cancel takes it back',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-updates-wait-')),repo=path.resolve(import.meta.dirname,'..'),secret='test-only-signing',exp=String(Date.now()+3600000);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(POCKET|VAPID|CODEX|CLAUDE)_/.test(k)));
 fs.mkdirSync(path.join(dir,'cli-runtimes'),{recursive:true});
 fs.writeFileSync(path.join(dir,'cli-runtimes','state.json'),JSON.stringify({providers:{},job:null,pocket:{latest:'99.0.0',checkedAt:Date.now()}}));
 const app=path.join(dir,'app');fs.mkdirSync(path.join(app,'.git'),{recursive:true});fs.writeFileSync(path.join(app,'.git','HEAD'),'a'.repeat(40)+'\n');
 for(const f of fs.readdirSync(repo))if(f!=='.git')fs.symlinkSync(path.join(repo,f),path.join(app,f));
 const child=spawn(process.execPath,['--preserve-symlinks','--preserve-symlinks-main','server.mjs'],{cwd:app,env:{...env,pm_id:'7',PORT:'0',POCKET_ENV_FILE:'',POCKET_SELF_UPDATE:'1',POCKET_PASSWORD:'test-only',POCKET_SECRET:secret,POCKET_SKILLS:'0',POCKET_AUTO_TITLES:'0',POCKET_CODEX:'0',POCKET_DOCUMENTS_DIR:path.join(dir,'documents'),POCKET_DATA_DIR:dir,POCKET_SESSION_ROOT:path.join(dir,'sessions'),POCKET_TEST_CALLS:path.join(dir,'calls'),CLAUDE_BIN:path.join(repo,'test/fake-claude.mjs')},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
 const post=(p,body,extra={})=>fetch(base+p,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
 let base,headers;
 t.after(async()=>{try{await post('/pocket/cancel',{});}catch{}if(child.exitCode===null){child.kill();await once(child,'exit');}
  try{for(const f of fs.readdirSync(path.join(dir,'turnlogs')).filter(f=>f.endsWith('.runner.json'))){const m=JSON.parse(fs.readFileSync(path.join(dir,'turnlogs',f),'utf8'));for(const pid of [m.pid,m.keeperPid]){try{process.kill(-pid,'SIGKILL');}catch{}}}}catch{}
  fs.rmSync(dir,{recursive:true,force:true});});
 for(let i=0;i<200&&!output.includes('listening on');i++)await new Promise(r=>setTimeout(r,30));
 const port=output.match(/listening on 127\.0\.0\.1:(\d+)/)?.[1];assert.ok(port,output);base='http://127.0.0.1:'+port+'/api/cli-updates';
 headers={cookie:'pc_auth='+exp+'.'+createHmac('sha256',secret).update(exp).digest('hex'),'content-type':'application/json'};
 const view=async()=>(await(await fetch(base,{headers})).json()).pocket;
 let pk=await view();assert.equal(pk.available,true);assert.equal(pk.latest,'99.0.0');assert.deepEqual([pk.self.enabled,pk.self.pending,pk.self.stopped],[true,null,null]);
 // Cancel is the owner's, like every other update action.
 assert.equal((await post('/pocket/cancel',{},{origin:'https://outside.test'})).status,403);
 assert.equal((await fetch(base+'/pocket/cancel',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
 // A release other than the one found is refused before any CLI is touched; a restore never takes Pocket Code with it.
 for(const body of [{selections:[{key:'claude',version:'1.2.3'}],pocket:'98.0.0'},{selections:[{key:'claude',version:'1.2.3'}],pocket:'99.0.0',rollback:true}]){
  const r=await post('/upgrade',body);assert.equal(r.status,409);assert.match((await r.json()).error,/No newer Pocket Code release/);}
 // A CLI selection that cannot be installed refuses the whole request, and Pocket Code is not left waiting.
 const bad=await post('/upgrade',{selections:[{key:'claude',version:'1.2.3'}],pocket:'99.0.0'});assert.equal(bad.status,409);
 assert.equal((await view()).self.pending,null,'nothing waits after a refused request');
 // 1.187.2: an ordinary running Claude turn is adoptable across a restart (restartBlocking: 0), so it does not block the update.
 const made=await fetch('http://127.0.0.1:'+port+'/api/new',{method:'POST',headers,body:JSON.stringify({cwd:dir,provider:'claude',text:'__HANG__ working',clientMessageId:crypto.randomUUID()})});assert.ok(made.ok,await made.clone().text());
 const health=async()=>(await fetch('http://127.0.0.1:'+port+'/api/health',{headers})).json();
 for(let i=0;i<200&&!(await health()).busy;i++)await new Promise(r=>setTimeout(r,30));
 let h=await health();assert.equal(h.active,1,output.slice(-800));assert.equal(h.busy,1);assert.equal(h.restartBlocking,0,'ordinary Claude turns survive restart and do not block self-update');
 // A Claude turn waiting on an unanswered native approval DOES block a restart (restart would decline it).
 const appTurn=await fetch('http://127.0.0.1:'+port+'/api/new',{method:'POST',headers,body:JSON.stringify({cwd:dir,provider:'claude',approvalMode:'review',text:'__APPROVAL__ check',clientMessageId:crypto.randomUUID()})});assert.ok(appTurn.ok,await appTurn.clone().text());
 const appId=(await appTurn.json()).id;
 for(let i=0;i<200&&!(await health()).restartBlocking;i++)await new Promise(r=>setTimeout(r,30));
 h=await health();assert.equal(h.active,2);assert.equal(h.busy,2);assert.equal(h.restartBlocking,1,'only the turn with a pending native approval counts as restartBlocking');
 const refused=await post('/pocket',{version:'99.0.0'});assert.equal(refused.status,409,'without wait it is refused when a restart-blocking reply runs');assert.match((await refused.json()).error,/Replies are running/);
 const waited=await post('/pocket',{version:'99.0.0',wait:true});assert.equal(waited.status,202,await waited.clone().text());
 const self=(await waited.json()).pocket.self;assert.equal(self.pending.to,'99.0.0');assert.equal(self.pending.waitingFor,'replies');assert.equal(self.pending.busy,1);assert.equal(self.job,null,'nothing started');
 assert.equal((await post('/pocket',{version:'99.0.0',wait:true})).status,409,'one waiting update at a time');
 const blocked=await post('/upgrade',{selections:[{key:'claude',version:'1.2.3'}]});assert.equal(blocked.status,409);assert.match((await blocked.json()).error,/waiting to update/);
 await new Promise(r=>setTimeout(r,3500)); // a tick of the timer: still waiting, still nothing started
 pk=await view();assert.equal(pk.self.pending?.waitingFor,'replies',JSON.stringify(pk.self)+output.slice(-800));assert.equal(pk.self.job,null);
 const cancelled=await post('/pocket/cancel',{});assert.equal(cancelled.status,200);
 const after=(await cancelled.json()).pocket.self;assert.equal(after.pending,null);assert.equal(after.stopped,null);assert.equal(after.job,null);
 assert.equal(fs.existsSync(path.join(dir,'pocket-self-update.json')),false,'no update was started');
 // Answering the pending approval drops restartBlocking back to 0 even while the other Claude turn keeps running.
 const reqs=(await(await fetch(`http://127.0.0.1:${port}/api/session/${appId}/approvals`,{headers})).json()).requests;
 assert.equal(reqs.length,1);
 const ans=await fetch(`http://127.0.0.1:${port}/api/session/${appId}/approvals/${reqs[0].id}/decision`,{method:'POST',headers,body:JSON.stringify({decision:'allow'})});assert.ok(ans.ok,await ans.clone().text());
 for(let i=0;i<200&&(await health()).restartBlocking!==0;i++)await new Promise(r=>setTimeout(r,30));
 h=await health();assert.equal(h.restartBlocking,0,'answering the approval clears restartBlocking');assert.ok(h.active>=1,'Claude turn(s) still running');
 for(let i=0;i<200&&(await health()).active>1;i++)await new Promise(r=>setTimeout(r,30));
 // A side chat that is answering also counts as restartBlocking (restart ends side chats).
 const side=await fetch(`http://127.0.0.1:${port}/api/session/${appId}/side`,{method:'POST',headers,body:JSON.stringify({text:'__SIDEHANG__ side check'})});assert.equal(side.status,202,await side.clone().text());
 const sideId=(await side.json()).side;
 for(let i=0;i<200&&!(await health()).restartBlocking;i++)await new Promise(r=>setTimeout(r,30));
 h=await health();assert.equal(h.restartBlocking,1,'answering side chat blocks restart');assert.equal(h.active,1);assert.equal(h.busy,2);
 const refusedSide=await post('/pocket',{version:'99.0.0'});assert.equal(refusedSide.status,409);assert.match((await refusedSide.json()).error,/Replies are running/);
 await fetch(`http://127.0.0.1:${port}/api/side/${sideId}/stop`,{method:'POST',headers,body:'{}'});
 for(let i=0;i<200&&(await health()).restartBlocking!==0;i++)await new Promise(r=>setTimeout(r,30));
 assert.equal((await health()).restartBlocking,0);
});
