// 1.36 tasks: the store's rules, the /api/tasks routes (cookie and loopback token), due announcements through the hook, and the CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {createHmac,randomUUID} from 'node:crypto';
import {TaskStore,LIMITS,taskInstructions} from '../tasks.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const repo=path.resolve(import.meta.dirname,'..');
const cleanEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(POCKET|VAPID|CODEX)_/.test(k)));
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'pocket-tasks-'));
const S1='11111111-1111-4111-8111-111111111111';
process.env.POCKET_TZ='America/New_York'; // the store reads the install zone per call; CI runs in UTC

test('TaskStore: adding, ordering, due, done, editing, stale edits, removal and persistence',()=>{
  const dir=tmp(),file=path.join(dir,'tasks.json');let clock=Date.parse('2026-10-10T12:00:00Z');
  const s=new TaskStore(file,{now:()=>clock});
  const plain=s.act({action:'add',text:'  Read the   firmware notes '});
  assert.equal(plain.text,'Read the firmware notes');assert.equal(plain.dueAt,null);assert.equal(plain.done,false);assert.equal(plain.due,false);assert.equal(plain.revision,1);assert.equal(plain.by,'ui');
  clock+=1000;const later=s.act({action:'add',text:'Chase the quote',dueAt:'2026-10-13T09:00',session:S1,sessionTitle:'Camera review',directory:'/w/cams/',summary:'Quotes collected.\nWaiting on the revised price.'},{actor:'cli'});
  assert.equal(later.dueAt,'2026-10-13T13:00:00Z','a time without an offset is the install zone');assert.equal(later.directory,'/w/cams');assert.equal(later.by,'cli');assert.deepEqual([later.session,later.sessionTitle],[S1,'Camera review']);
  clock+=1000;const past=s.act({action:'add',text:'Send the recount',dueAt:'2026-10-10T08:00:00Z',session:'cx:22222222-2222-4222-8222-222222222222'});
  assert.equal(past.due,true,'already due');
  clock+=1000;const newest=s.act({action:'add',text:'Book the forklift'});
  assert.throws(()=>s.act({action:'add',text:'  '}),/some text/);assert.throws(()=>s.act({action:'add',text:'x',dueAt:'tomorrow'}),/time like/);assert.throws(()=>s.act({action:'add',text:'x',session:'../etc'}),/session id/);assert.throws(()=>s.act({action:'add',text:'x',directory:'rel'}),/full path/);
  let snap=s.snapshot();
  assert.deepEqual(snap.tasks.map(t=>t.text),['Send the recount','Chase the quote','Book the forklift','Read the firmware notes'],'dated first (soonest first), then undated newest first');
  assert.equal(snap.openCount,4);assert.equal(snap.dueCount,1);
  assert.throws(()=>s.act({action:'update',task:plain.id,expected_revision:5,text:'x'}),e=>e.status===409&&e.task.revision===1,'a stale edit is refused with the current task');
  assert.throws(()=>s.act({action:'update',task:plain.id}),/Nothing to change/);assert.throws(()=>s.act({action:'update',task:'nope',done:true}),e=>e.status===404);assert.throws(()=>s.act({action:'explode',task:plain.id}),/Unknown action/);
  clock+=60000;const done=s.act({action:'update',task:past.id,expected_revision:1,done:true});
  assert.equal(done.done,true);assert.equal(done.doneAt,'2026-10-10T12:01:03Z');assert.equal(done.due,false,'a finished task is never due');assert.equal(done.revision,2);
  snap=s.snapshot();assert.equal(snap.tasks.at(-1).text,'Send the recount','finished tasks come last');assert.equal(snap.dueCount,0);
  const back=s.act({action:'update',task:past.id,done:false});assert.equal(back.done,false);assert.equal(back.doneAt,null);
  const edited=s.act({action:'update',task:plain.id,text:'Read the Lumacam firmware notes',dueAt:'2026-10-11T09:00:00Z',summary:'Context'});
  assert.deepEqual([edited.text,edited.dueAt,edited.summary],['Read the Lumacam firmware notes','2026-10-11T09:00:00Z','Context']);
  assert.equal(s.act({action:'update',task:plain.id,dueAt:null}).dueAt,null,'the date can be cleared');
  assert.equal(s.act({action:'update',task:plain.id,session:null}).session,null);
  const gone=s.act({action:'remove',task:newest.id});assert.equal(gone.removed,true);assert.throws(()=>s.get(newest.id),e=>e.status===404);
  const again=new TaskStore(file,{now:()=>clock});assert.equal(again.tasks.length,3);assert.equal(again.get(plain.id).revision,s.get(plain.id).revision,'persisted');
  assert.equal((fs.statSync(file).mode&0o777),0o600);
  assert.equal(s.act({action:'add',text:'x'.repeat(2000)}).text.length,LIMITS.text);
  assert.match(taskInstructions('/srv/pocket/scripts/pocket-tasks.mjs',S1),/node \/srv\/pocket\/scripts\/pocket-tasks\.mjs add "<text>" --session 11111111-1111-4111-8111-111111111111/);
  assert.match(taskInstructions('/srv/pocket/scripts/pocket-tasks.mjs',null),/skills\/pocket-tasks\/SKILL\.md/);
  // 1.37: offer once at a follow-up point, as a suggested-reply button when Pocket shows them; file an accepted offer with context.
  const offered=taskInstructions('/srv/pocket/scripts/pocket-tasks.mjs',S1);
  assert.match(offered,/offer it once as a suggested reply: one option in the `choices` block/);
  assert.match(offered,/Never create one the user did not ask for or accept/);
  assert.match(offered,/--summary "…"/);assert.match(offered,/always for an accepted offer/);assert.match(offered,/only for a date or time the user named or agreed/);
  assert.match(offered,/do not repeat an offer the user passed on/);assert.match(offered,/Pocket adds the session's title and workspace/);
  const noButtons=taskInstructions('/srv/pocket/scripts/pocket-tasks.mjs',S1,{choices:false});
  assert.doesNotMatch(noButtons,/choices/,'no button wording when suggested replies are off');assert.match(noButtons,/offer it once in one short line/);
  assert.match(taskInstructions('/srv/pocket/scripts/pocket-tasks.mjs',null),/add "<text>" --dir "<working directory>"/,'without a session the agent passes its directory');
  fs.rmSync(dir,{recursive:true,force:true});
});

test('TaskStore (1.186): a task is a session or a reminder, and the kind changes nothing else',()=>{
  const dir=tmp(),file=path.join(dir,'tasks.json');
  const old=(id,more)=>({id,text:'From before kinds '+id,createdAt:'2026-10-10T12:00:00Z',...more});
  fs.writeFileSync(file,JSON.stringify({tasks:[old('00000000000a',{session:S1}),old('00000000000b',{directory:'/srv/shop'}),old('00000000000c',{personal:true}),old('00000000000d',{kind:'other'})]}));
  const s=new TaskStore(file,{now:()=>Date.parse('2026-10-10T12:00:00Z')});
  assert.deepEqual(['a','b','c','d'].map(k=>s.get('00000000000'+k).kind),['session','session','reminder','reminder'],'one from a conversation or a folder is a session');
  assert.equal('personal' in s.get('00000000000c'),false,"1.185's label is dropped");
  const add=more=>s.act({action:'add',allowSimilar:true,text:'Chase the quote',...more});
  assert.deepEqual([add({}),add({session:S1}),add({directory:'/srv/shop'}),add({session:S1,kind:'reminder'}),add({kind:'session'})].map(t=>t.kind),['reminder','session','session','reminder','session'],'the usual kind, unless one is named');
  assert.throws(()=>add({kind:'personal'}),e=>e.status===400);
  const call=s.act({action:'add',text:'Call the bank',dueAt:'2026-10-10T11:00:00Z'});assert.equal(call.due,true);
  const moved=s.act({action:'update',task:call.id,expected_revision:1,kind:'session'});
  assert.deepEqual([moved.kind,moved.revision,moved.text,moved.due],['session',2,'Call the bank',true],'the kind alone is a change');
  assert.throws(()=>s.act({action:'update',task:call.id,expected_revision:1,kind:'reminder'}),e=>e.status===409,'and a stale one is refused');
  assert.throws(()=>s.act({action:'update',task:call.id,kind:''}),e=>e.status===400);
  assert.equal(s.act({action:'update',task:call.id,text:'Call the bank and the broker'}).kind,'session','another edit keeps it');
  assert.equal(new TaskStore(file).get(call.id).kind,'session','persisted');
  assert.deepEqual(s.due().map(t=>t.task),[call.id],'either kind is announced');
  assert.match(taskInstructions('/srv/pocket/scripts/pocket-tasks.mjs',S1),/--kind session\|reminder/);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('TaskStore: a dated task is announced once, again after a new time, and never once done',()=>{
  const dir=tmp(),file=path.join(dir,'tasks.json');let clock=Date.parse('2026-10-10T12:00:00Z');
  const s=new TaskStore(file,{now:()=>clock});
  const a=s.act({action:'add',text:'Past',dueAt:'2026-10-10T11:00:00Z'}),b=s.act({action:'add',text:'Future',dueAt:'2026-10-10T13:00:00Z'});s.act({action:'add',text:'Undated'});
  let due=s.due();assert.deepEqual(due.map(t=>t.text),['Past']);
  s.markNotified(a.id);assert.equal(s.due().length,0,'announced once');assert.equal(s.snapshot().dueCount,1,'but still due in the list');
  assert.equal(new TaskStore(file,{now:()=>clock}).due().length,0,'the announcement survives a restart');
  clock=Date.parse('2026-10-10T13:30:00Z');assert.deepEqual(s.due().map(t=>t.text),['Future']);
  s.act({action:'update',task:a.id,dueAt:'2026-10-10T13:15:00Z'});assert.deepEqual(s.due().map(t=>t.text).sort(),['Future','Past'],'a new time is announced again');
  s.act({action:'update',task:a.id,done:true});s.act({action:'update',task:b.id,done:true});assert.equal(s.due().length,0);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('TaskStore: the day-before notice (1.50) goes once to tasks set at least a day ahead, and never to one set later than that',()=>{
  const dir=tmp(),file=path.join(dir,'tasks.json');let clock=Date.parse('2026-10-10T12:00:00Z');const DAY=86400000;
  const s=new TaskStore(file,{now:()=>clock});
  const far=s.act({action:'add',text:'Set well ahead',dueAt:'2026-10-13T12:00:00Z'});
  clock=Date.parse('2026-10-12T11:00:00Z');const late=s.act({action:'add',text:'Set a day before',dueAt:'2026-10-13T10:00:00Z'});s.act({action:'add',text:'Undated'});
  assert.deepEqual(s.dueAhead(DAY).map(t=>t.text),[],'nothing within a day yet');
  clock=Date.parse('2026-10-12T12:30:00Z');
  assert.deepEqual(s.dueAhead(DAY).map(t=>t.text),['Set well ahead'],'within a day of its time, set more than a day ahead; the late one is skipped');
  s.markAheadNotified(far.id);assert.equal(s.dueAhead(DAY).length,0,'once');assert.equal(new TaskStore(file,{now:()=>clock}).dueAhead(DAY).length,0,'persisted');
  assert.equal(s.due().length,0,'not due yet');
  s.act({action:'update',task:far.id,dueAt:'2026-10-13T12:00:00Z'});assert.deepEqual(s.dueAhead(DAY).map(t=>t.text),[],'a time set less than a day ahead gets no notice, even on a task made long ago');
  clock=Date.parse('2026-10-12T13:00:00Z');s.act({action:'update',task:far.id,dueAt:'2026-10-13T14:00:00Z'});assert.equal(s.dueAhead(DAY).length,0);
  clock=Date.parse('2026-10-12T14:30:00Z');assert.deepEqual(s.dueAhead(DAY).map(t=>t.text),['Set well ahead'],'a new time set a day ahead earns a new notice');
  s.act({action:'update',task:far.id,done:true});assert.equal(s.dueAhead(DAY).length,0,'never once done');
  clock=Date.parse('2026-10-13T10:30:00Z');assert.deepEqual(s.due().map(t=>t.text),['Set a day before'],'the late one is still announced when due');assert.equal(s.dueAhead(DAY).length,0,'and gets no notice once due');
  void late;fs.rmSync(dir,{recursive:true,force:true});
});

test('HTTP: tasks are off until Settings turns them on, the loopback token serves the CLI, a due task fires the hook once, agents are told, and the CLI works',async t=>{
  const dir=tmp();let port=18971;
  const secret=randomUUID(),exp=Date.now()+3600000;
  const cookie=exp+'.'+createHmac('sha256',secret).update(String(exp)).digest('hex');
  const headers={'content-type':'application/json',cookie:'pc_auth='+cookie};
  const hookLog=path.join(dir,'hook.log'),hookEnv=path.join(dir,'hook-env.json'),hook=path.join(dir,'hook.mjs');
  // 1.37.1: the hook also records which of the daemon's secrets it can see (none) and that it still has a normal environment.
  fs.writeFileSync(hook,`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(hookEnv)},JSON.stringify({password:'POCKET_PASSWORD' in process.env,secret:'POCKET_SECRET' in process.env,vapid:'VAPID_PRIVATE' in process.env,path:Boolean(process.env.PATH),port:process.env.PORT||null}));let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>fs.appendFileSync(${JSON.stringify(hookLog)},d+'\\n'));`);
  fs.mkdirSync(path.join(dir,'sessions'),{recursive:true});fs.mkdirSync(path.join(dir,'data'),{recursive:true});
  let child,logs='';
  const start=async()=>{
   child=spawn(process.execPath,['server.mjs'],{cwd:repo,env:{...cleanEnv(),PORT:String(port),POCKET_ENV_FILE:'',POCKET_AUTO_TITLES:'0',POCKET_PASSWORD:'test-only',POCKET_SECRET:secret,POCKET_CODEX:'0',POCKET_VOICE:'off',POCKET_MEMSTEM:'0',POCKET_SKILLS:'0',POCKET_SESSION_ROOT:path.join(dir,'sessions'),POCKET_DATA_DIR:path.join(dir,'data'),POCKET_TEST_CALLS:path.join(dir,'calls'),CLAUDE_BIN:path.join(repo,'test/fake-claude.mjs'),POCKET_REMINDER_HOOK:`${process.execPath} ${hook}`,POCKET_REMINDER_CHECK_MS:'300',POCKET_TZ:'America/New_York'},stdio:['ignore','pipe','pipe']});
   child.stdout.on('data',b=>{logs+=b});child.stderr.on('data',b=>{logs+=b});
   for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{const r=await fetch(`http://127.0.0.1:${port}/api/health`);if(r.ok)return;}catch{} await sleep(30)}
   if(child.exitCode!==null&&/EADDRINUSE/.test(logs)&&(start.tries=(start.tries||0)+1)<4){port+=41;logs='';return start();}
   throw Error('Test server failed: '+logs);
  };
  const stop=async()=>{if(child&&child.exitCode===null){const exit=new Promise(r=>child.once('exit',r));child.kill();await exit;}};
  t.after(async()=>{await stop();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});});
  const call=async(p,body,h=headers,method)=>{const r=await fetch(`http://127.0.0.1:${port}/api${p}`,{method:method||(body?'POST':'GET'),headers:h,body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json().catch(()=>({}))};};
  await start();
  const token=fs.readFileSync(path.join(dir,'data','cli-token'),'utf8').trim();
  const bearer={'content-type':'application/json',authorization:'Bearer '+token};
  assert.equal((await call('/tasks')).status,404,'off by default');assert.equal((await call('/tasks')).body.code,'tasks_off');
  assert.equal((await call('/tasks',null,{})).status,401,'and never reachable signed out');
  assert.equal((await call('/me')).body.features.tasks,false);
  const calls=()=>fs.existsSync(path.join(dir,'calls'))?fs.readFileSync(path.join(dir,'calls'),'utf8').trim().split('\n').map(JSON.parse):[];
  fs.mkdirSync(path.join(dir,'sessions','test-workspace'),{recursive:true});
  assert.equal((await call('/new',{cwd:repo,text:'Before',provider:'claude',clientMessageId:randomUUID()})).status,202);
  for(let i=0;i<50&&calls().length<1;i++)await sleep(50);
  assert.equal(calls().at(-1).tasks,false,'no tasks line while the feature is off');
  assert.equal((await call('/settings',{tasks:true})).body.tasks,true);assert.equal((await call('/me')).body.features.tasks,true);
  assert.equal((await call('/new',{cwd:repo,text:'After',provider:'claude',clientMessageId:randomUUID()})).status,202);
  for(let i=0;i<50&&calls().length<2;i++)await sleep(50);
  assert.equal(calls().at(-1).tasks,true,'the agent is told how to keep tasks once Tasks is on');
  let snap=await call('/tasks');assert.equal(snap.status,200);assert.deepEqual(snap.body.tasks,[]);assert.equal(snap.body.hook,true);
  assert.equal((await call('/tasks',null,bearer)).status,200,'the loopback token reads the list');
  assert.equal((await call('/tasks',null,{...bearer,'cf-connecting-ip':'203.0.113.5'})).status,401,'a request through the tunnel cannot use the token');
  assert.equal((await call('/sessions',null,bearer)).status,401,'the token opens nothing else');
  const made=await call('/tasks/act',{action:'add',text:'Send the recount',dueAt:'2027-07-04T09:00',session:S1});
  assert.equal(made.status,200);assert.equal(made.body.task.by,'ui');assert.equal(made.body.task.dueAt,'2027-07-04T13:00:00Z','server-side time zone');
  const viaCli=await call('/tasks/act',{action:'add',text:'From an agent',summary:'Context here'},bearer);assert.equal(viaCli.body.task.by,'cli');
  // 1.37: an agent's task from a session gets that session's title and workspace, as the Add task button does.
  const sid=calls().at(-1).id;
  const hasTranscript=d=>fs.readdirSync(d,{withFileTypes:true}).some(e=>e.isDirectory()?hasTranscript(path.join(d,e.name)):e.name===sid+'.jsonl');
  for(let i=0;i<60&&!hasTranscript(path.join(dir,'sessions'));i++)await sleep(50);
  const fromSession=await call('/tasks/act',{action:'add',text:'Offered and accepted',session:sid,summary:'Where the work stands.'},bearer);
  assert.equal(fromSession.status,200);assert.equal(fromSession.body.task.directory,repo,'the session workspace is filled in');
  assert.ok(fromSession.body.task.sessionTitle,'the session title is filled in');assert.equal(fromSession.body.task.summary,'Where the work stands.');
  const given=await call('/tasks/act',{action:'add',text:'Own folder',session:sid,directory:'/srv/elsewhere',sessionTitle:'Named'},bearer);
  assert.equal(given.body.task.directory,'/srv/elsewhere','an explicit directory wins');assert.equal(given.body.task.sessionTitle,'Named');
  for(const x of [fromSession,given])assert.equal((await call('/tasks/act',{action:'remove',task:x.body.task.id})).status,200);
  const stale=await call('/tasks/act',{action:'update',task:made.body.task.id,expected_revision:9,text:'x'});assert.equal(stale.status,409);assert.equal(stale.body.task.revision,1,'the 409 carries the current task');
  assert.equal((await call('/tasks/act',{action:'nope',task:made.body.task.id})).status,400);
  assert.equal((await call('/tasks/summary',{session:'bad'})).status,400);
  assert.equal((await call('/tasks/summary',{session:S1})).status,404,'a briefing needs a session that exists');
  // A task already due is announced once: the hook gets it as JSON with kind "task", the list still shows it due, and it is not sent again.
  const due=await call('/tasks/act',{action:'add',text:'Overdue',dueAt:new Date(Date.now()-60000).toISOString()});assert.equal(due.status,200);
  for(let i=0;i<40&&!fs.existsSync(hookLog);i++)await sleep(100);
  await sleep(700);
  const lines=fs.readFileSync(hookLog,'utf8').trim().split('\n');assert.equal(lines.length,1,'announced once');
  const seen=JSON.parse(fs.readFileSync(hookEnv,'utf8'));
  assert.deepEqual({password:seen.password,secret:seen.secret,vapid:seen.vapid},{password:false,secret:false,vapid:false},'the hook never sees the daemon secrets');
  assert.equal(seen.path,true,'the hook keeps a normal environment');assert.equal(seen.port,String(port));
  const payload=JSON.parse(lines[0]);assert.equal(payload.kind,'task');assert.equal(payload.text,'Overdue');assert.equal(payload.url,'/#/tasks');
  snap=await call('/tasks');assert.equal(snap.body.dueCount,1);assert.equal(snap.body.tasks[0].text,'Overdue');assert.equal(snap.body.tasks[0].due,true);
  assert.match(logs,/task due task=[0-9a-f]{12} push=off hook=yes/);
  // The CLI: add, list, show, done, edit, remove, and a clear message when the feature is off.
  const cli=args=>new Promise(r=>execFile(process.execPath,[path.join(repo,'scripts/pocket-tasks.mjs'),...args],{cwd:dir,env:{...cleanEnv(),PORT:String(port),POCKET_ENV_FILE:'',POCKET_DATA_DIR:path.join(dir,'data')}},(e,stdout,stderr)=>r({code:e?e.code:0,stdout,stderr})));
  let out=await cli(['add','Call Litware about aisle 4','--due','2099-12-01T09:00','--session',S1,'--summary','Counting aisle 4.\nFourteen units short.']);
  assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/^\[ \] Call Litware about aisle 4  \([0-9a-f]{12}\)  session  due /);assert.match(out.stdout,/Session: 1111/);assert.match(out.stdout,/Context: Counting aisle 4\.\n\s+Fourteen units short\./);assert.match(out.stdout,/by an agent/);
  const id=/\(([0-9a-f]{12})\)/.exec(out.stdout)[1];
  out=await cli(['list']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/^\[ \] Overdue .*DUE/m);assert.match(out.stdout,/Call Litware/);assert.doesNotMatch(out.stdout,/^\[x\]/m);
  out=await cli(['list','--json']);assert.equal(JSON.parse(out.stdout).length,4);
  out=await cli(['edit',id,'--clear-due','--text','Call Litware']);assert.match(out.stdout,/^\[ \] Call Litware  \(/);assert.doesNotMatch(out.stdout,/due /);
  out=await cli(['done',id]);assert.match(out.stdout,/^\[x\] Call Litware/);assert.match(out.stdout,/finished/);
  out=await cli(['list','--all']);assert.match(out.stdout,/\[x\] Call Litware/);
  out=await cli(['show',id,'--json']);assert.equal(JSON.parse(out.stdout).done,true);
  out=await cli(['remove',id]);assert.match(out.stdout,/^Removed: Call Litware/);
  out=await cli(['show',id]);assert.equal(out.code,5);
  out=await cli(['add']);assert.equal(out.code,1);assert.match(out.stderr,/needs the task text/);
  // 1.186: --kind on add, list and edit; without it a task with no session or folder is a reminder.
  out=await cli(['add','Renew the passport']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/^\[ \] Renew the passport  \([0-9a-f]{12}\)  reminder/);
  const pid=/\(([0-9a-f]{12})\)/.exec(out.stdout)[1];
  out=await cli(['edit',pid,'--kind','session']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/\)  session/);
  out=await cli(['list','--kind','session']);assert.match(out.stdout,/Renew the passport/);
  out=await cli(['list','--kind','reminder']);assert.doesNotMatch(out.stdout,/Renew the passport/);
  out=await cli(['edit',pid,'--kind','personal']);assert.equal(out.code,1);assert.match(out.stderr,/session or reminder/);
  await cli(['remove',pid]);
  out=await cli(['add','Prepare the quote','--kind','session','--json']);assert.equal(JSON.parse(out.stdout).kind,'session');await cli(['remove',JSON.parse(out.stdout).id]);
  // 1.81 (#186): a relative --dir is resolved against the current directory instead of being refused.
  out=await cli(['add','Relative folder','--dir','sessions','--json']);assert.equal(out.code,0,out.stderr);assert.equal(JSON.parse(out.stdout).directory,path.join(dir,'sessions'));
  await cli(['remove',JSON.parse(out.stdout).id]);
  // 1.81 (#178): once the owner's browser reports a zone, the CLI prints in it and an offsetless --due is read in it too, so the
  // printed time passed back is the same time. The daemon's POCKET_TZ is America/New_York, six hours behind Berlin.
  assert.equal((await call('/timezone',{tz:'Europe/Berlin'})).status,200); // 1.118: a POST, no longer GET /api/me?tz=
  out=await cli(['add','Zone check','--due','2027-03-10T09:00']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/due Mar 10, 2027, 9:00\s?AM GMT\+1/);
  const zid=/\(([0-9a-f]{12})\)/.exec(out.stdout)[1];assert.equal(JSON.parse((await cli(['show',zid,'--json'])).stdout).dueAt,'2027-03-10T08:00:00Z');
  out=await cli(['edit',zid,'--due','2027-03-10T09:00-05:00']);assert.match(out.stdout,/due Mar 10, 2027, 3:00\s?PM GMT\+1/,'an explicit offset is taken as written');
  await cli(['remove',zid]);
  // 1.155: an open task is not added a second time. The app is stopped for the same sentence and may add anyway; an agent is
  // also shown related ones, updates the open task with --add, or says --new. Only the browser's send may join a task.
  const dock=(await call('/tasks/act',{action:'add',text:'Call Northwind about the dock 7 camera order'})).body.task;
  let dup=await call('/tasks/act',{action:'add',text:'Call Northwind about dock 7 camera order'});
  assert.equal(dup.status,409);assert.deepEqual([dup.body.code,dup.body.error,dup.body.similar.length,dup.body.similar[0].id,dup.body.similar[0].match],['similar','A task like this is already open.',1,dock.id,'same']);
  let like=await call('/tasks/similar',{text:'Call Northwind about dock 7 camera order'});assert.equal(like.status,200);assert.deepEqual(like.body.similar.map(x=>[x.id,x.match]),[[dock.id,'same']]);
  const paid=(await call('/tasks/act',{action:'add',text:'Check invoice INV-2041 was paid'})).body.task;
  like=await call('/tasks/similar',{text:'Check invoice INV-2042 was paid'});assert.deepEqual(like.body.similar,[],'the app is not shown tasks that are only related');
  like=await call('/tasks/similar',{text:'Check invoice INV-2042 was paid'},bearer);assert.deepEqual(like.body.similar.map(x=>[x.id,x.match]),[[paid.id,'related']],'an agent is');
  assert.equal((await call('/tasks/similar',{text:'x'},{})).status,401);
  const sneak=await call('/tasks/act',{action:'add',text:'Order the conduit',join:dock.id,joinNote:'Slipped in',page:'https://a.example/x'},bearer);
  assert.equal(sneak.status,200);assert.deepEqual([sneak.body.task.text,sneak.body.task.page,sneak.body.task.joined],['Order the conduit','',undefined],'join, joinNote and page are not taken from a request');
  assert.equal((await call('/tasks')).body.tasks.find(x=>x.id===dock.id).summary,'');
  out=await cli(['add','Call Northwind about dock 7 camera order','--session',S1]);
  assert.equal(out.code,6);assert.equal(out.stdout,'');assert.match(out.stderr,/^Not added: an open task already covers this\.\n  \[ \] Call Northwind about the dock 7 camera order  \(/);
  assert.ok(out.stderr.includes(`pocket-tasks edit ${dock.id} --add "what is new"`));assert.match(out.stderr,/repeat the command with --new\.$/m);
  out=await cli(['add','Check invoice INV-2042 was paid']);assert.equal(out.code,6);assert.match(out.stderr,/^Not added: these open tasks look related\.\n  \[ \] Check invoice INV-2041 was paid/);assert.match(out.stderr,/edit <id> --add/);
  out=await cli(['edit',dock.id,'--add','Northwind moved the order to Friday.','--due','2099-12-05T09:00']);
  assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/Context: Added \d{4}-\d\d-\d\d: Northwind moved the order to Friday\./);assert.match(out.stdout,/due Dec 5, 2099/);
  out=await cli(['add','Check invoice INV-2042 was paid','--new','--json']);assert.equal(out.code,0,out.stderr);assert.equal(JSON.parse(out.stdout).text,'Check invoice INV-2042 was paid');
  dup=await call('/tasks/act',{action:'add',text:'Call Northwind about dock 7 camera order',allowSimilar:true});assert.equal(dup.status,200,'the app adds it once the owner says so');
  assert.equal((await call('/settings',{tasks:false})).body.tasks,false);
  out=await cli(['list']);assert.equal(out.code,3);assert.match(out.stderr,/Settings → Features/);
  assert.equal((await call('/tasks')).status,404);
});

// 1.73.6: a change is computed on a copy, written, then installed; a check that fails after an earlier field, or a write that fails, leaves the list as it was.
test('TaskStore (1.73.6): a failed check or write leaves the list as it was',()=>{
  const dir=tmp(),file=path.join(dir,'tasks.json');let failNext=false;const write=(f,data)=>{if(failNext){failNext=false;throw Object.assign(new Error('ENOSPC: no space left on device'),{code:'ENOSPC'});}fs.writeFileSync(f,JSON.stringify(data));};
  const s=new TaskStore(file,{write});
  const t=s.act({action:'add',text:'original'},{actor:'cli'});
  assert.throws(()=>s.act({action:'update',task:t.id,text:'changed',dueAt:'not a time'}),/Use a time like/);
  assert.equal(s.get(t.id).text,'original');assert.equal(s.get(t.id).revision,1);assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).tasks[0].text,'original');
  failNext=true;assert.throws(()=>s.act({action:'add',text:'second'}),/ENOSPC/);
  assert.equal(s.tasks.length,1,'memory is not ahead of disk');assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).tasks.length,1);
  failNext=true;assert.throws(()=>s.act({action:'update',task:t.id,done:true}),/ENOSPC/);assert.equal(s.get(t.id).done,false);assert.equal(s.get(t.id).revision,1);
  failNext=true;assert.throws(()=>s.act({action:'remove',task:t.id}),/ENOSPC/);assert.equal(s.tasks.length,1);
  failNext=true;assert.throws(()=>s.markNotified(t.id),/ENOSPC/);assert.equal(s.get(t.id).notifiedAt,null);
  s.act({action:'update',task:t.id,text:'edited'});assert.equal(new TaskStore(file).get(t.id).text,'edited','a good change is written and installed');
  fs.rmSync(dir,{recursive:true,force:true});
});

test('TaskStore (1.124.2): a tasks.json that does not parse is kept aside and logged, and the next change does not replace it',()=>{
  const dir=tmp(),file=path.join(dir,'tasks.json');
  const a=new TaskStore(file);for(let i=0;i<3;i++)a.act({action:'add',text:'task '+i});
  const torn=fs.readFileSync(file,'utf8').slice(0,20);fs.writeFileSync(file,torn);
  const said=[],b=new TaskStore(file,{now:()=>Date.parse('2026-11-23T10:15:30Z'),log:m=>said.push(m)});
  assert.equal(b.tasks.length,0);
  const kept=path.join(dir,'tasks.json.corrupt-20261123-101530');
  assert.equal(fs.readFileSync(kept,'utf8'),torn,'kept as it was');assert.ok(said.length===1&&said[0].includes(kept),said.join('\n'));
  b.act({action:'add',text:'x'});
  assert.equal(fs.readFileSync(kept,'utf8'),torn,'the next change leaves the kept copy alone');assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).tasks.length,1);
  fs.rmSync(dir,{recursive:true,force:true});
});