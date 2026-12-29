// 1.123: Pocket Code installs its own release when the owner opted in (POCKET_SELF_UPDATE=1).
// The module's guards, then scripts/pocket-self-update.sh end to end against a real git origin with release tags,
// a stand-in PM2 and a stand-in Pocket that serves release.json and /api/health.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {SelfUpdate} from '../self-update.mjs';
import {freePort} from './free-port.mjs';

const repo=path.resolve(import.meta.dirname,'..');
const tmp=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'self-update-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
const HEAD='a'.repeat(40);

test('1.123: self-update is off unless the owner opted in, and says why an opted-in install cannot use it',t=>{
  const d=tmp(t);
  const off=new SelfUpdate({checkout:d,dataDir:d,env:{pm_id:'3'},port:1});
  assert.deepEqual(off.snapshot(),{enabled:false,available:false,reason:null,job:null,pending:null,stopped:null});
  assert.throws(()=>off.begin({from:'1.0.0',to:'1.1.0',head:HEAD}),/whoever manages this server/);
  const noPm2=new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1'},port:1});
  assert.match(noPm2.snapshot().reason,/not running under PM2/);
  const noGit=new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1',pm_id:'3'},port:1});
  assert.match(noGit.snapshot().reason,/not a git checkout/);
  fs.mkdirSync(path.join(d,'.git'));
  assert.deepEqual(noGit.snapshot(),{enabled:true,available:true,reason:null,job:null,pending:null,stopped:null});
});

test('1.123: begin refuses work in progress, bad versions and running replies, and gives the script no secrets',t=>{
  const d=tmp(t);fs.mkdirSync(path.join(d,'.git'));
  const calls=[];const spawner=(bin,args,opts)=>{calls.push({bin,args,opts});return {on(){},unref(){}};};
  const env={POCKET_SELF_UPDATE:'1',pm_id:'7',PATH:'/usr/bin:/bin',HOME:d,POCKET_PASSWORD:'hunter2',POCKET_SECRET:'s',OPENROUTER_API_KEY:'k'};
  const su=new SelfUpdate({checkout:d,dataDir:d,env,port:3610,spawner,node:'/usr/bin/node',setsid:true});
  assert.throws(()=>su.begin({from:'1.0.0',to:'nope',head:HEAD}),/No newer/);
  assert.throws(()=>su.begin({from:'1.0.0',to:'1.1.0',head:'main'}),/installed checkout/);
  assert.throws(()=>su.begin({from:'1.0.0',to:'1.1.0',head:HEAD,busy:1}),/Replies are running/);
  assert.throws(()=>su.begin({from:'1.0.0',to:'1.1.0',head:HEAD,otherJob:true}),/CLI update/);
  assert.equal(calls.length,0);
  const s=su.begin({from:'1.0.0',to:'1.1.0',head:HEAD});
  assert.equal(s.job.phase,'queued');assert.equal(s.job.running,true);assert.equal(s.job.to,'1.1.0');
  assert.equal(calls.length,1);
  const [c]=calls;
  assert.equal(c.bin,'setsid');assert.deepEqual(c.args.slice(0,2),['-f','bash'],'not a child of the daemon PM2 restarts');
  assert.deepEqual(c.args.slice(3),[d,'1.1.0',HEAD,'7','3610',path.join(d,'pocket-self-update.json'),'/usr/bin/node','bbesner/pocket-code','1.0.0']);
  assert.equal(c.opts.detached,true,'the script must outlive the restart it causes');
  assert.deepEqual(Object.keys(c.opts.env).sort(),['HOME','LANG','PATH']);
  assert.throws(()=>su.begin({from:'1.0.0',to:'1.1.0',head:HEAD}),/already running/);
  assert.match(fs.readFileSync(path.join(d,'pocket-self-update.log'),'utf8'),/update 1\.0\.0 -> 1\.1\.0/);
});

test('1.123: HEAD is read from .git without running git: detached, a loose branch, a packed branch',t=>{
  const d=tmp(t),g=path.join(d,'.git');fs.mkdirSync(path.join(g,'refs','heads'),{recursive:true});
  const su=new SelfUpdate({checkout:d,dataDir:d,env:{},port:1});
  fs.writeFileSync(path.join(g,'HEAD'),HEAD+'\n');assert.equal(su.head(),HEAD);
  fs.writeFileSync(path.join(g,'HEAD'),'ref: refs/heads/main\n');assert.equal(su.head(),'');
  fs.writeFileSync(path.join(g,'packed-refs'),'# pack-refs with: peeled\n'+'c'.repeat(40)+' refs/heads/main\n');assert.equal(su.head(),'c'.repeat(40));
  fs.writeFileSync(path.join(g,'refs','heads','main'),'b'.repeat(40)+'\n');assert.equal(su.head(),'b'.repeat(40),'a loose ref wins over packed-refs');
  fs.writeFileSync(path.join(g,'HEAD'),'ref: refs/heads/../../x\n');assert.equal(su.head(),'');
  // and it agrees with git on a real checkout
  assert.equal(new SelfUpdate({checkout:repo,dataDir:d,env:{},port:1}).head()||'skip',fs.existsSync(path.join(repo,'.git'))&&fs.statSync(path.join(repo,'.git')).isDirectory()?execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim():'skip');
});

test('1.123: a job that went quiet for 20 minutes shows as interrupted, not running forever',t=>{
  const d=tmp(t);let now=1_000_000;
  const su=new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1',pm_id:'1'},port:1,now:()=>now});
  fs.writeFileSync(path.join(d,'pocket-self-update.json'),JSON.stringify({id:'x',from:'1.0.0',to:'1.1.0',phase:'installing',startedAt:now,updatedAt:now}));
  assert.equal(su.job().running,true);
  now+=21*60*1000;
  assert.equal(su.job().running,false);assert.equal(su.job().phase,'interrupted');
});

test('1.124.5: without flock or GNU tar on its PATH (a stock Mac) the Update button is not offered, and the row says what to install',t=>{
  const d=tmp(t),bin=path.join(d,'bin');fs.mkdirSync(path.join(d,'.git'));fs.mkdirSync(bin);
  const tool=(name,out)=>{fs.writeFileSync(path.join(bin,name),`#!/bin/sh\necho '${out}'\n`);fs.chmodSync(path.join(bin,name),0o755);};
  const make=()=>new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1',pm_id:'1',PATH:bin,HOME:d},port:1,spawner:()=>{throw new Error('must not start');}});
  const tail=", so it cannot update itself.";
  assert.equal(make().reason(),`flock and GNU tar are not on Pocket's PATH${tail} Install them (on macOS: brew install flock gnu-tar), or update Pocket from the server.`);
  tool('tar','bsdtar 3.5.3 - libarchive 3.5.3');
  assert.equal(make().reason(),`flock and GNU tar are not on Pocket's PATH${tail} Install them (on macOS: brew install flock gnu-tar), or update Pocket from the server.`,'bsdtar is not GNU tar');
  tool('flock','flock from util-linux 2.39');
  const su=make();
  assert.equal(su.reason(),`GNU tar is not on Pocket's PATH${tail} Install it (on macOS: brew install gnu-tar), or update Pocket from the server.`);
  assert.equal(su.snapshot().available,false);assert.throws(()=>su.begin({from:'1.0.0',to:'1.1.0',head:HEAD}),/GNU tar is not on Pocket's PATH/);
  tool('gtar','tar (GNU tar) 1.35');
  assert.equal(make().reason(),null,'gtar is used before tar, as the script does');
  fs.rmSync(path.join(bin,'flock'));
  assert.equal(make().reason(),`flock is not on Pocket's PATH${tail} Install it (on macOS: brew install flock), or update Pocket from the server.`);
});

test('1.124.5: an update that stopped from installing on says the files may have moved, the packages may be gone, and to run npm ci',t=>{
  const d=tmp(t);let now=1_700_000_000_000;
  const su=new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1',pm_id:'1'},port:1,now:()=>now});
  const stopped=phase=>{fs.writeFileSync(path.join(d,'pocket-self-update.json'),JSON.stringify({id:'x',from:'1.0.0',to:'1.1.0',phase,startedAt:now-22*60*1000,updatedAt:now-21*60*1000}));const j=su.job();assert.equal(j.phase,'interrupted');return j.error;};
  const after=`, probably because the server restarted. Pocket's files may have moved to 1.1.0 and its packages may not be installed, so Pocket may not start after its next restart. On the server, run npm ci in ${d} before Pocket restarts, then check the version shown here.`;
  assert.equal(stopped('installing'),'The update stopped while installing 1.1.0'+after);
  assert.equal(stopped('restarting'),'The update stopped while restarting on 1.1.0'+after);
  assert.equal(stopped('rolling-back'),`The update stopped while going back to 1.0.0, probably because the server restarted. Pocket's files may be on 1.1.0 or 1.0.0 and its packages may not be installed, so Pocket may not start after its next restart. On the server, run npm ci in ${d} before Pocket restarts, then check the version shown here.`);
  for(const phase of ['checking','backing-up'])assert.equal(stopped(phase),'The update stopped without finishing, probably because the server restarted. Check the version shown here before you try again.',phase);
  assert.equal(su.snapshot().job.error,'The update stopped without finishing, probably because the server restarted. Check the version shown here before you try again.','the sheet shows the same');
});

test('1.124.3: a job still beating its lock file is running, however long its step is quiet, and a second press is refused',t=>{
  const d=tmp(t);fs.mkdirSync(path.join(d,'.git'));
  const calls=[];const su=new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1',pm_id:'1',PATH:'/usr/bin:/bin',HOME:d},port:1,spawner:()=>{calls.push(1);return {on(){},unref(){}};}});
  const file=path.join(d,'pocket-self-update.json'),quiet=Date.now()-25*60*1000;
  fs.writeFileSync(file,JSON.stringify({id:'x',from:'1.0.0',to:'1.1.0',phase:'backing-up',startedAt:quiet,updatedAt:quiet}));
  fs.writeFileSync(file+'.lock','');
  assert.equal(su.job().running,true,'a 25-minute backup whose script still beats is not interrupted');assert.equal(su.job().phase,'backing-up');
  assert.throws(()=>su.begin({from:'1.0.0',to:'1.1.0',head:HEAD}),/already running/);assert.equal(calls.length,0);
  fs.utimesSync(file+'.lock',new Date(quiet),new Date(quiet));
  assert.equal(su.job().phase,'interrupted','a script that stopped beating 25 minutes ago died with its server');
});

test('1.124.4: an update whose script never took its lock reads as not started two minutes after the press, not running for 20',t=>{
  const d=tmp(t);fs.mkdirSync(path.join(d,'.git'));let now=1_700_000_000_000;
  const su=new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1',pm_id:'1',PATH:'/usr/bin:/bin',HOME:d},port:1,now:()=>now,spawner:()=>({on(){},unref(){}})});
  const lock=path.join(d,'pocket-self-update.json.lock'),notStarted="The update did not start. Nothing was changed. The log is pocket-self-update.log in Pocket's data folder.";
  // The lock file an earlier update left: older than this press, so it says nothing about this one.
  fs.writeFileSync(lock,'');fs.utimesSync(lock,new Date(now-3600e3),new Date(now-3600e3));
  su.begin({from:'1.0.0',to:'1.1.0',head:HEAD});
  now+=119_000;
  assert.equal(su.job().phase,'queued');assert.equal(su.job().running,true,'still starting within the grace');
  assert.throws(()=>su.begin({from:'1.0.0',to:'1.1.0',head:HEAD}),/already running/);
  now+=2_000;
  const j=su.job();assert.equal(j.phase,'failed');assert.equal(j.running,false);assert.equal(j.error,notStarted);
  // A second press is let through, and this time the script takes its lock (the open refreshes the file's time).
  su.begin({from:'1.0.0',to:'1.1.0',head:HEAD});const started=now;
  fs.utimesSync(lock,new Date(started+1000),new Date(started+1000));
  now+=5*60e3;
  assert.equal(su.job().phase,'queued');assert.equal(su.job().running,true,'a script that took its lock is not reported as not started');
  // Its heartbeat stopped and the job said nothing for 20 minutes: the old rule, interrupted.
  now=started+1000+21*60e3;
  assert.equal(su.job().phase,'interrupted');
});

// ---- the script, end to end ----
const sh=(cwd,...a)=>execFileSync('git',a,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const pkg=(v,extra={})=>JSON.stringify({name:'pocket-code',version:v,private:true,scripts:{'check:release':'true'},...extra},null,1);
const lock=v=>JSON.stringify({name:'pocket-code',version:v,lockfileVersion:3,requires:true,packages:{'':{name:'pocket-code',version:v}}},null,1);
function release(src,v,extra){
  fs.writeFileSync(path.join(src,'package.json'),pkg(v,extra));fs.writeFileSync(path.join(src,'package-lock.json'),lock(v));
  fs.writeFileSync(path.join(src,'public','release.json'),JSON.stringify({version:v}));
  sh(src,'add','-A');sh(src,'commit','-qm',v);sh(src,'tag','v'+v);
}
// A stand-in Pocket: serves release.json from the checkout (as the daemon does, from disk) and /api/health. A release
// whose package.json has "broken": true exits at start, like a daemon that cannot boot.
// 1.124.3: /api/health's busy is the number in pm2/busy (99: a reply that never ends); each answer counts one down, a reply finishing.
const SERVER=`import http from 'node:http';import fs from 'node:fs';const [dir,port]=process.argv.slice(2);
if(JSON.parse(fs.readFileSync(dir+'/package.json','utf8')).broken)process.exit(1);
http.createServer((q,r)=>{if(q.url==='/release.json'){r.end(fs.readFileSync(dir+'/public/release.json'));}else if(q.url==='/api/health'){const f=import.meta.dirname+'/busy',rb=import.meta.dirname+'/restartBlocking';let n=0;try{n=Number(fs.readFileSync(f,'utf8'))||0;}catch{}if(n>0&&n<99)fs.writeFileSync(f,String(n-1));const body={ok:true,busy:n};if(fs.existsSync(rb)){let m=Number(fs.readFileSync(rb,'utf8'))||0;if(m>0&&m<99)fs.writeFileSync(rb,String(m-1));body.restartBlocking=m;}r.end(JSON.stringify(body));}else{r.statusCode=404;r.end();}}).listen(Number(port),'127.0.0.1');`;
// A stand-in PM2 for one app (pm_id 0): jlist, pid (empty for an id, as PM2 does), restart (stop the old process, start a new one), save.
const PM2=`#!/usr/bin/env bash
st="$FAKE_PM2_STATE"
case "$1" in
  pid) echo '' ;; # like the real one: pm2 pid takes a name, and prints nothing for an id
  jlist) p=$(cat "$st/pid" 2>/dev/null); if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then echo "[{\\"pm_id\\":0,\\"name\\":\\"pocket-claude\\",\\"pid\\":$p}]"; else echo '[{"pm_id":0,"name":"pocket-claude","pid":0}]'; fi ;;
  restart) p=$(cat "$st/pid" 2>/dev/null); [ -n "$p" ] && kill "$p" 2>/dev/null; sleep 0.3
    setsid node "$st/server.mjs" "$FAKE_PM2_DIR" "$FAKE_PM2_PORT" >/dev/null 2>&1 < /dev/null & echo $! > "$st/pid"; echo "$1 $2" >> "$st/calls" ;;
  save) echo save >> "$st/calls" ;;
esac`;

async function setup(t,{port}){
  // Not tmp(t): after-hooks run in the order they were added, so the folder was removed before the stand-in's pid could be read
  // from it, and every run left one stand-in Pocket running. The stand-in is stopped first, then the folder goes (1.124.3).
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'self-update-')),origin=path.join(d,'origin.git'),src=path.join(d,'src'),dir=path.join(d,'checkout'),st=path.join(d,'pm2'),bin=path.join(d,'bin'),data=path.join(dir,'data');
  for(const x of [src,st,bin,path.join(src,'public')])fs.mkdirSync(x,{recursive:true});
  sh(d,'init','-q','--bare','-b','main',origin);
  sh(src,'init','-q','-b','main');sh(src,'config','user.email','t@test');sh(src,'config','user.name','t');
  fs.writeFileSync(path.join(src,'.gitignore'),'node_modules/\ndata/\nsecret.json\ncli-runtimes/\n');
  release(src,'1.0.0');release(src,'1.1.0');release(src,'1.2.0',{broken:true});
  sh(src,'remote','add','origin',origin);sh(src,'push','-q','origin','main','--tags');
  sh(d,'clone','-q',origin,dir);sh(dir,'reset','-q','--hard','v1.0.0');sh(dir,'tag','-d','v1.1.0','v1.2.0');
  // The checkout believes it comes from GitHub; git fetches from the local origin.
  sh(dir,'config','remote.origin.url','https://github.com/test/pocket.git');sh(dir,'config','url.'+origin+'.insteadOf','https://github.com/test/pocket.git');
  fs.mkdirSync(data);fs.writeFileSync(path.join(dir,'secret.json'),'{"private":true}');
  fs.writeFileSync(path.join(st,'server.mjs'),SERVER);fs.writeFileSync(path.join(bin,'pm2'),PM2,{mode:0o755});
  const env={...process.env,PATH:bin+':'+process.env.PATH,HOME:d,FAKE_PM2_STATE:st,FAKE_PM2_DIR:dir,FAKE_PM2_PORT:String(port),POCKET_SELF_UPDATE_TRIES:'8',POCKET_SELF_UPDATE_SETTLE:'1'};
  spawnSync('pm2',['restart','0'],{env});
  t.after(()=>{try{process.kill(Number(fs.readFileSync(path.join(st,'pid'),'utf8')),'SIGKILL');}catch{}fs.rmSync(d,{recursive:true,force:true});});
  for(let i=0;i<50;i++){try{if((await(await fetch(`http://127.0.0.1:${port}/release.json`)).json()).version==='1.0.0')break;}catch{}await new Promise(r=>setTimeout(r,100));}
  const status=path.join(data,'pocket-self-update.json');
  const run=(to,from,head=sh(dir,'rev-parse','HEAD'))=>{
    fs.writeFileSync(status,JSON.stringify({id:'t',from,to,phase:'queued'}));
    const r=spawnSync('bash',[path.join(repo,'scripts','pocket-self-update.sh'),dir,to,head,'0',String(port),status,process.execPath,'test/pocket',from],{env,encoding:'utf8',timeout:120000});
    return {...r,job:JSON.parse(fs.readFileSync(status,'utf8'))};
  };
  const served=async()=>(await(await fetch(`http://127.0.0.1:${port}/release.json`)).json()).version;
  return {d,dir,st,bin,env,run,served};
}
// A stand-in for a real tool (tar, npm) that misbehaves the way the body says and otherwise is the real one.
const which=tool=>execFileSync('sh',['-c','command -v '+tool],{encoding:'utf8'}).trim();
const wrap=(bin,tool,body)=>fs.writeFileSync(path.join(bin,tool),`#!/bin/sh\n${body}\nexec '${which(tool)}' "$@"\n`,{mode:0o755});

test('1.123: the script installs a release, backs up private state, restarts and confirms the new version',{timeout:120000},async t=>{
  const {d,dir,st,run,served}=await setup(t,{port:await freePort()});
  const before=sh(dir,'rev-parse','HEAD');
  const r=run('1.1.0','1.0.0');
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(r.job.phase,'complete');assert.ok(r.job.finishedAt);
  assert.equal(sh(dir,'rev-parse','HEAD'),sh(dir,'rev-parse','v1.1.0^{commit}'));
  assert.equal(sh(dir,'branch','--show-current'),'main','stays on main');
  assert.equal(await served(),'1.1.0');
  assert.match(fs.readFileSync(path.join(st,'calls'),'utf8'),/restart 0[\s\S]*save/);
  assert.ok(r.job.backup.startsWith(path.join(d,'backups','pocket-code-1.1.0-update-')));
  assert.equal(fs.readFileSync(path.join(r.job.backup,'prev-head.txt'),'utf8').trim(),before);
  const files=execFileSync('tar',['-tzf',path.join(r.job.backup,'private-state.tar.gz')],{encoding:'utf8'});
  assert.match(files,/^secret\.json$/m,'ignored private files are in the backup');
  assert.doesNotMatch(files,/node_modules/);
});

// 1.172.2: the agent programs Pocket installed are downloads, and compressing them was 14 of an update's 15 minutes.
test('1.172.2: the backup leaves out the agent programs in the data folder (cli-runtimes/), and nothing else',{timeout:240000},async t=>{
  const put=(root,rel)=>{const f=path.join(root,rel);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,rel);};
  const FILES=['data/cli-runtimes/state.json','data/cli-runtimes/claude-2.0.0-abc/node_modules/.bin/claude','data/keep.json','data/other/cli-runtimes/deep.txt','data/cli-runtimes-notes.txt','cli-runtimes/state.json','cli-runtimes/codex-1.0.0-x/bin/codex'];
  const listed=job=>execFileSync('tar',['-tzf',path.join(job.backup,'private-state.tar.gz')],{encoding:'utf8'}).split('\n').filter(n=>n&&!/pocket-self-update/.test(n)).sort();
  // the data folder is data/ inside the checkout: its cli-runtimes/ is left out; one at the checkout's root is not Pocket's
  const a=await setup(t,{port:await freePort()});for(const f of FILES)put(a.dir,f);
  const r=a.run('1.1.0','1.0.0');assert.equal(r.job.phase,'complete',r.stdout+r.stderr);
  assert.deepEqual(listed(r.job),['cli-runtimes/codex-1.0.0-x/bin/codex','cli-runtimes/state.json','data/cli-runtimes-notes.txt','data/keep.json','data/other/cli-runtimes/deep.txt','secret.json'].sort());
  for(const f of FILES)assert.ok(fs.existsSync(path.join(a.dir,f)),'still on disk: '+f);
  // the data folder is the checkout itself (Pocket's default): the root's cli-runtimes/ is left out, data/ is ordinary
  const b=await setup(t,{port:await freePort()});for(const f of FILES)put(b.dir,f);
  const status=path.join(b.dir,'pocket-self-update.json');fs.writeFileSync(status,JSON.stringify({id:'t',from:'1.0.0',to:'1.1.0',phase:'queued'}));
  const head=sh(b.dir,'rev-parse','HEAD');
  const out=spawnSync('bash',[path.join(repo,'scripts','pocket-self-update.sh'),b.dir,'1.1.0',head,'0',b.env.FAKE_PM2_PORT,status,process.execPath,'test/pocket','1.0.0'],{env:b.env,encoding:'utf8',timeout:120000});
  const job=JSON.parse(fs.readFileSync(status,'utf8'));assert.equal(job.phase,'complete',out.stdout+out.stderr);
  const got=listed(job);
  assert.ok(!got.some(n=>n.startsWith('cli-runtimes/')),got.join(' '));
  for(const want of ['data/cli-runtimes/state.json','data/cli-runtimes/claude-2.0.0-abc/node_modules/.bin/claude','data/keep.json','data/other/cli-runtimes/deep.txt','secret.json'])assert.ok(got.includes(want),want+' in '+got.join(' '));
  // a data folder with a line break in its name: nothing is left out, where the two halves would each have been a pattern
  const c=await setup(t,{port:await freePort()}),odd=path.join(c.dir,'data','we\nird');for(const f of ['data/wefoo.txt','data/we\nird/cli-runtimes/state.json','data/we\nird/keep.json'])put(c.dir,f);
  const st=path.join(odd,'pocket-self-update.json');fs.writeFileSync(st,JSON.stringify({id:'t',from:'1.0.0',to:'1.1.0',phase:'queued'}));
  const out2=spawnSync('bash',[path.join(repo,'scripts','pocket-self-update.sh'),c.dir,'1.1.0',sh(c.dir,'rev-parse','HEAD'),'0',c.env.FAKE_PM2_PORT,st,process.execPath,'test/pocket','1.0.0'],{env:c.env,encoding:'utf8',timeout:120000});
  const job2=JSON.parse(fs.readFileSync(st,'utf8'));assert.equal(job2.phase,'complete',out2.stdout+out2.stderr);
  const got2=execFileSync('tar',['-tzf',path.join(job2.backup,'private-state.tar.gz')],{encoding:'utf8'});
  assert.match(got2,/^data\/wefoo\.txt$/m);assert.match(got2,/ird\/cli-runtimes\/state\.json$/m);assert.match(got2,/ird\/keep\.json$/m);
});

test('1.123: a release that does not start is rolled back to the version that was running',{timeout:120000},async t=>{
  const {dir,run,served}=await setup(t,{port:await freePort()});
  assert.equal(run('1.1.0','1.0.0').job.phase,'complete');
  const before=sh(dir,'rev-parse','HEAD');
  const r=run('1.2.0','1.1.0');
  assert.equal(r.status,1);
  assert.equal(r.job.phase,'failed');assert.match(r.job.error,/1\.2\.0 did not start, so Pocket went back to 1\.1\.0/);
  assert.equal(sh(dir,'rev-parse','HEAD'),before,'checkout back where it was');
  assert.equal(await served(),'1.1.0');
});

test('1.123: a hand-edited checkout, a moved HEAD or an unknown origin is refused before anything changes',{timeout:60000},async t=>{
  const {dir,st,run}=await setup(t,{port:await freePort()});
  const head=sh(dir,'rev-parse','HEAD');
  const moved=run('1.1.0','1.0.0','b'.repeat(40));
  assert.equal(moved.job.phase,'failed');assert.match(moved.job.error,/changed since the update started/);
  fs.appendFileSync(path.join(dir,'package.json'),'\n');
  const dirty=run('1.1.0','1.0.0');
  assert.equal(dirty.job.phase,'failed');assert.match(dirty.job.error,/changed by hand/);
  sh(dir,'checkout','--','package.json');
  sh(dir,'config','remote.origin.url','https://github.com/someone/else.git');
  const other=run('1.1.0','1.0.0');
  assert.equal(other.job.phase,'failed');assert.match(other.job.error,/does not come from github\.com\/test\/pocket/);
  assert.equal(sh(dir,'rev-parse','HEAD'),head);
  assert.ok(!fs.existsSync(path.join(st,'calls'))||!/save/.test(fs.readFileSync(path.join(st,'calls'),'utf8')),'never restarted for good');
});

test('1.124.2: a backup tar gives up on (exit 2, a full disk) is removed and nothing is installed',{timeout:60000},async t=>{
  const {d,dir,bin,run}=await setup(t,{port:await freePort()});
  const head=sh(dir,'rev-parse','HEAD');
  // GNU tar on a disk that fills: part of an archive written, "Cannot write", "Error is not recoverable", status 2.
  wrap(bin,'tar',`case " $* " in *" -czf "*) prev=''; for a in "$@"; do [ "$prev" = -czf ] && out=$a; prev=$a; done
  head -c 65536 /dev/urandom > "$out"; echo "tar: $out: Cannot write: No space left on device" >&2; echo 'tar: Error is not recoverable: exiting now' >&2; exit 2 ;; esac`);
  const r=run('1.1.0','1.0.0');
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.equal(r.job.phase,'failed');assert.match(r.job.error,/backup could not be written/);assert.match(r.job.error,/Nothing was changed/);
  assert.equal(r.job.backup,undefined,'no backup is recorded');
  assert.deepEqual(fs.existsSync(path.join(d,'backups'))?fs.readdirSync(path.join(d,'backups')):[],[],'the partial archive does not stay on the disk');
  assert.equal(sh(dir,'rev-parse','HEAD'),head,'the checkout did not move');
});

test('1.124.2: when npm ci fails and putting the old packages back fails too, the job says Pocket will not start again, not that it stays',{timeout:120000},async t=>{
  const {d,dir,bin,run}=await setup(t,{port:await freePort()});
  const head=sh(dir,'rev-parse','HEAD');
  // npm ci removes node_modules before it installs; the first FAIL_CI runs then fail (the registry is unreachable, the disk full).
  const n=path.join(d,'npm-ci-runs');
  const failCi=k=>wrap(bin,'npm',`if [ "$1" = ci ]; then c=$(cat '${n}' 2>/dev/null || echo 0); echo $((c+1)) > '${n}'; if [ "$c" -lt ${k} ]; then rm -rf node_modules; echo 'npm error network request failed' >&2; exit 1; fi; fi`);
  failCi(2);
  const r=run('1.1.0','1.0.0');
  assert.equal(r.status,1,r.stdout+r.stderr);assert.equal(r.job.phase,'failed');
  assert.doesNotMatch(r.job.error,/stays on/);
  assert.match(r.job.error,/Installing v1\.1\.0's packages failed, and putting 1\.0\.0's packages back failed too/);
  assert.ok(r.job.error.includes(`npm ci in ${dir}`),r.job.error);assert.ok(r.job.error.includes(r.job.backup),'the backup is named');
  assert.equal(sh(dir,'rev-parse','HEAD'),head,'the checkout itself went back');
  // when putting them back works, the job still says Pocket stays where it was
  fs.writeFileSync(n,'0');failCi(1);
  const ok=run('1.1.0','1.0.0');
  assert.equal(ok.job.phase,'failed');assert.equal(ok.job.error,"Installing v1.1.0's packages failed. Pocket stays on 1.0.0.");
});

test('1.124.3: without flock (macOS has none) the job says flock is missing, not that another update is running',{timeout:60000},async t=>{
  const {d,dir,env,run}=await setup(t,{port:await freePort()});
  const head=sh(dir,'rev-parse','HEAD');
  // Every program on PATH but flock, as on a Mac.
  const farm=path.join(d,'no-flock');fs.mkdirSync(farm);
  for(const p of process.env.PATH.split(':'))try{for(const f of fs.readdirSync(p))if(f!=='flock'&&!fs.existsSync(path.join(farm,f)))fs.symlinkSync(path.join(p,f),path.join(farm,f));}catch{}
  env.PATH=env.PATH.split(':')[0]+':'+farm;
  const r=run('1.1.0','1.0.0');
  assert.equal(r.status,1,r.stdout+r.stderr);assert.equal(r.job.phase,'failed');
  assert.doesNotMatch(r.job.error,/Another Pocket Code update is running/);
  assert.equal(r.job.error,"flock is not on Pocket's PATH, so it cannot update itself. Update it from the server.");
  assert.equal(sh(dir,'rev-parse','HEAD'),head);
});

test('1.124.3: the backup needs GNU tar: a BSD tar is refused before anything changes, and GNU tar as gtar is used',{timeout:120000},async t=>{
  const {d,dir,bin,run,served}=await setup(t,{port:await freePort()});
  const head=sh(dir,'rev-parse','HEAD');
  // macOS's tar is bsdtar: it does not take GNU tar's --warning or --ignore-failed-read.
  wrap(bin,'tar',`case "$*" in *--version*) echo 'bsdtar 3.5.3 - libarchive 3.5.3 zlib/1.2.11'; exit 0 ;; *--warning=*|*--ignore-failed-read*) echo 'tar: Option --warning=no-file-changed is not supported' >&2; exit 1 ;; esac`);
  const r=run('1.1.0','1.0.0');
  assert.equal(r.status,1,r.stdout+r.stderr);assert.equal(r.job.phase,'failed');
  assert.match(r.job.error,/needs GNU tar/);assert.match(r.job.error,/brew install gnu-tar/);
  assert.equal(sh(dir,'rev-parse','HEAD'),head,'nothing changed');
  assert.deepEqual(fs.existsSync(path.join(d,'backups'))?fs.readdirSync(path.join(d,'backups')):[],[]);
  // Homebrew's GNU tar is gtar: with it on PATH the update goes through.
  fs.writeFileSync(path.join(bin,'gtar'),`#!/bin/sh\nexec '${which('tar')}' "$@"\n`,{mode:0o755});
  const ok=run('1.1.0','1.0.0');
  assert.equal(ok.job.phase,'complete',ok.stdout+ok.stderr);assert.equal(await served(),'1.1.0');
});

test('1.124.3: the script beats its lock file while a step is quiet, and stops when it ends',{timeout:120000},async t=>{
  const {d,dir,bin,env,run}=await setup(t,{port:await freePort()});
  env.POCKET_SELF_UPDATE_BEAT='1';
  const lock=path.join(dir,'data','pocket-self-update.json.lock'),mark=path.join(d,'ci-started'),seen=path.join(d,'beat-seen');
  // A quiet npm ci of 2.5 seconds: the lock file must be newer at its end than at its start.
  wrap(bin,'npm',`if [ "$1" = ci ]; then touch '${mark}'; sleep 2.5; [ '${lock}' -nt '${mark}' ] && echo yes > '${seen}'; fi`);
  const r=run('1.1.0','1.0.0');
  assert.equal(r.job.phase,'complete',r.stdout+r.stderr);
  assert.equal(fs.existsSync(seen),true,'the heartbeat touched the lock file during npm ci');
  const after=fs.statSync(lock).mtimeMs;await new Promise(res=>setTimeout(res,2500));
  assert.equal(fs.statSync(lock).mtimeMs,after,'no heartbeat outlives the script');
});

test('1.124.3: a reply started during the update holds the restart until it ends; one that does not end leaves Pocket where it was',{timeout:120000},async t=>{
  const {dir,st,env,run,served}=await setup(t,{port:await freePort()});
  const head=sh(dir,'rev-parse','HEAD'),restarts=()=>(fs.readFileSync(path.join(st,'calls'),'utf8').match(/restart/g)||[]).length,before=restarts();
  env.POCKET_SELF_UPDATE_IDLE_TRIES='3';
  fs.writeFileSync(path.join(st,'busy'),'99');
  const r=run('1.1.0','1.0.0');
  assert.equal(r.status,1,r.stdout+r.stderr);assert.equal(r.job.phase,'failed');
  assert.equal(r.job.error,'Replies kept running while Pocket waited to restart, so it did not restart and stays on 1.0.0. Update again when they finish.');
  assert.equal(restarts(),before,'Pocket was not restarted under the reply');
  assert.equal(sh(dir,'rev-parse','HEAD'),head,'the checkout went back');assert.equal(await served(),'1.0.0');
  // A reply that ends while the script waits: the restart follows it.
  fs.writeFileSync(path.join(st,'busy'),'2');
  const ok=run('1.1.0','1.0.0');
  assert.equal(ok.job.phase,'complete',ok.stdout+ok.stderr);assert.match(ok.stdout,/waiting for 2 replies to finish/);assert.equal(await served(),'1.1.0');
});

test('1.124.3: when the new version does not start and putting the old one back fails too, the job says so, not that Pocket went back',{timeout:120000},async t=>{
  const {d,dir,bin,run}=await setup(t,{port:await freePort()});
  assert.equal(run('1.1.0','1.0.0').job.phase,'complete');
  // 1.2.0 installs but does not start; then the npm ci that puts 1.1.0's packages back fails (the registry is unreachable).
  const n=path.join(d,'npm-ci-runs');
  wrap(bin,'npm',`if [ "$1" = ci ]; then c=$(cat '${n}' 2>/dev/null || echo 0); echo $((c+1)) > '${n}'; if [ "$c" -ge 1 ]; then rm -rf node_modules; echo 'npm error network request failed' >&2; exit 1; fi; fi`);
  const r=run('1.2.0','1.1.0');
  assert.equal(r.status,1,r.stdout+r.stderr);assert.equal(r.job.phase,'failed');
  assert.doesNotMatch(r.job.error,/went back to/);
  assert.match(r.job.error,/^1\.2\.0 did not start, and putting 1\.1\.0 back failed too\. Pocket may not be running/);
  assert.ok(r.job.error.includes(`npm ci in ${dir}`),r.job.error);assert.ok(r.job.error.includes(r.job.backup),'the backup is named');
});

test('1.157.10: after a good update the script keeps the two newest update backups and nothing else goes',{timeout:120000},async t=>{
  const {d,run}=await setup(t,{port:await freePort()});
  const b=path.join(d,'backups');fs.mkdirSync(b,{recursive:true});
  const old=['pocket-code-1.0.0-update-20261204-162245','pocket-code-1.0.0-update-20261205-151337','pocket-code-0.9.10-update-20261206-023906'];
  for(const n of old){fs.mkdirSync(path.join(b,n));fs.writeFileSync(path.join(b,n,'private-state.tar.gz'),'x');}
  const keepers=['pocket-code-weird','pocket-code-1.0.0-update-notatime','pocket-env-before-x','notes.txt'];
  for(const n of keepers.slice(0,3))fs.mkdirSync(path.join(b,n));fs.writeFileSync(path.join(b,'notes.txt'),'mine');
  const outside=path.join(d,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'keep.txt'),'x');
  fs.symlinkSync(outside,path.join(b,'pocket-code-0.1.0-update-20200101-000000'));
  const r=run('1.1.0','1.0.0');
  assert.equal(r.status,0,r.stdout+r.stderr);assert.equal(r.job.phase,'complete');
  const left=fs.readdirSync(b).filter(n=>/^pocket-code-\d/.test(n)&&/-update-\d{8}-\d{6}$/.test(n)).sort();
  assert.deepEqual(left,[path.basename(r.job.backup),'pocket-code-0.1.0-update-20200101-000000','pocket-code-0.9.10-update-20261206-023906'].sort(),
    'this run and the newest older backup by time (0.9.10 sorts before 1.0.0 as text but is newer); a symlink is never followed or removed');
  assert.ok(fs.existsSync(r.job.backup),'this run\'s backup stays');
  for(const n of keepers)assert.ok(fs.existsSync(path.join(b,n)),n+' is not an update backup and stays');
  assert.ok(fs.existsSync(path.join(outside,'keep.txt')),'nothing behind a symlink is touched');
  assert.match(r.stdout,/removed old backup pocket-code-1\.0\.0-update-20261204-162245/);
  assert.match(r.stdout,/removed old backup pocket-code-1\.0\.0-update-20261205-151337/);
});

test('1.157.10: POCKET_UPDATE_BACKUPS=0 keeps every backup, a larger number keeps that many, a bad value keeps all',{timeout:180000},async t=>{
  const {d,dir,env,run}=await setup(t,{port:await freePort()});
  const b=path.join(d,'backups');fs.mkdirSync(b,{recursive:true});
  const make=()=>{for(const s of ['20261201-000000','20261202-000000','20261203-000000'])fs.mkdirSync(path.join(b,'pocket-code-0.5.0-update-'+s),{recursive:true});};
  const count=()=>fs.readdirSync(b).filter(n=>n.startsWith('pocket-code-')).length;
  make();env.POCKET_UPDATE_BACKUPS='0';
  assert.equal(run('1.1.0','1.0.0').job.phase,'complete');
  assert.equal(count(),4,'nothing removed with 0');
  // Back to 1.0.0 by hand so the same release can be installed again.
  sh(dir,'reset','-q','--hard','v1.0.0');sh(dir,'tag','-d','v1.1.0');
  env.POCKET_UPDATE_BACKUPS='3';
  const r3=run('1.1.0','1.0.0');assert.equal(r3.job.phase,'complete',r3.stdout+r3.stderr);
  assert.equal(count(),3,'keeps three');
  sh(dir,'reset','-q','--hard','v1.0.0');sh(dir,'tag','-d','v1.1.0');make();
  env.POCKET_UPDATE_BACKUPS='two';
  const rb=run('1.1.0','1.0.0');assert.equal(rb.job.phase,'complete');
  assert.match(rb.stdout,/not a number, so every backup is kept/);
  assert.ok(count()>=5,'nothing removed with a bad value');
});

test('1.157.10: the daemon passes POCKET_UPDATE_BACKUPS to the script only when it is a number',()=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'su-env-'));
  fs.mkdirSync(path.join(d,'.git'));fs.writeFileSync(path.join(d,'.git','HEAD'),'a'.repeat(40)+'\n');
  try{
    for(const [value,expected] of [['3','3'],[' 0 ','0'],['two',undefined],[undefined,undefined]]){
      let seen;const env={POCKET_SELF_UPDATE:'1',pm_id:'1',PATH:'/usr/bin:/bin',HOME:d};if(value!==undefined)env.POCKET_UPDATE_BACKUPS=value;
      const su=new SelfUpdate({checkout:d,dataDir:d,env,port:1,setsid:false,tarProbe:()=>true,spawner:(bin,args,opts)=>{seen=opts.env;return {on(){},unref(){}};}});
      su.begin({from:'1.0.0',to:'1.1.0',busy:0});fs.rmSync(path.join(d,'pocket-self-update.json'),{force:true});
      assert.ok(seen,'the script was started');assert.equal(seen.POCKET_UPDATE_BACKUPS,expected,String(value));
    }
  }finally{fs.rmSync(d,{recursive:true,force:true});}
});

// 1.180: an update asked for while a CLI upgrade or a reply runs waits for them (plan, advance) instead of being refused.
const waiter=(t,over={})=>{
  const d=tmp(t);fs.mkdirSync(path.join(d,'.git'));fs.writeFileSync(path.join(d,'.git','HEAD'),HEAD+'\n');
  const clock={now:Date.parse('2026-12-22T15:00:00Z')},calls=[];
  const su=new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1',pm_id:'1',PATH:'/usr/bin:/bin',HOME:d},port:1,now:()=>clock.now,spawner:(bin,args)=>{calls.push(args);return {on(){},unref(){}};},...over});
  return {su,clock,calls,d};
};
test('1.180: a planned update waits for the CLI upgrade it follows, then for replies, then starts once',t=>{
  const {su,calls}=waiter(t);
  const s=su.plan({from:'1.0.0',to:'1.1.0',cliJob:'job-1'});
  assert.deepEqual(s.pending,{to:'1.1.0',waitingFor:null,busy:0,since:s.pending.since});assert.equal(s.stopped,null);
  assert.equal(su.advance({busy:0,cli:{id:'job-1',running:true,phase:'installing'}}),false);
  assert.equal(su.snapshot().pending.waitingFor,'cli');
  assert.equal(su.advance({busy:2,cli:{id:'job-1',running:false,phase:'complete'}}),false);
  assert.deepEqual([su.snapshot().pending.waitingFor,su.snapshot().pending.busy],['replies',2]);
  assert.equal(calls.length,0,'nothing starts while a reply runs');
  assert.equal(su.advance({busy:0,cli:{id:'job-1',running:false,phase:'complete'}}),true);
  assert.equal(calls.length,1);assert.equal(su.snapshot().pending,null);assert.equal(su.job().phase,'queued');
  assert.equal(su.advance({busy:0,cli:null}),false,'a second tick starts nothing');assert.equal(calls.length,1);
});
test('1.180: a planned update does not run after a CLI upgrade that failed, was replaced, or while a check runs',t=>{
  for(const [cli,want] of [[{id:'job-1',running:false,phase:'failed'},/did not finish, so Pocket Code was not updated\. It stays on 1\.0\.0/],[{id:'other',running:true,phase:'installing'},/is gone, so Pocket Code was not updated/],[null,/is gone/]]){
    const {su,calls}=waiter(t);su.plan({from:'1.0.0',to:'1.1.0',cliJob:'job-1'});
    assert.equal(su.advance({busy:0,cli}),false);
    const s=su.snapshot();assert.equal(s.pending,null);assert.match(s.stopped.error,want);assert.equal(s.stopped.to,'1.1.0');assert.equal(calls.length,0);
  }
  // With no CLI upgrade of its own, it still waits for one that runs, and for a release check.
  const {su,calls}=waiter(t);su.plan({from:'1.0.0',to:'1.1.0'});
  su.advance({busy:0,cli:{id:'x',running:true,phase:'testing'}});assert.equal(su.snapshot().pending.waitingFor,'cli');
  su.advance({busy:0,cli:null,checking:true});assert.equal(su.snapshot().pending.waitingFor,'cli');assert.equal(calls.length,0);
  assert.equal(su.advance({busy:0,cli:{id:'x',running:false,phase:'failed'}}),true,'another upgrade that failed does not hold it');assert.equal(calls.length,1);
});
test('1.180: replies that keep running stop the wait after the limit, with the reason kept for an hour; Cancel takes it back',t=>{
  const {su,clock,calls}=waiter(t,{planWait:10*60000});
  su.plan({from:'1.0.0',to:'1.1.0'});
  su.advance({busy:1});clock.now+=10*60000;assert.equal(su.advance({busy:3}),false);assert.equal(su.snapshot().pending.busy,3,'at the limit it still waits');
  clock.now+=1;assert.equal(su.advance({busy:1}),false);
  let s=su.snapshot();assert.equal(s.pending,null);
  assert.equal(s.stopped.error,'Replies kept running for 10 minutes, so Pocket Code was not updated. It stays on 1.0.0. Update it again when they finish.');
  clock.now+=60*60000+1;assert.equal(su.snapshot().stopped,null,'the reason goes after an hour');
  assert.equal(calls.length,0);
  // Cancel, and the guards plan shares with begin.
  su.plan({from:'1.0.0',to:'1.1.0'});assert.throws(()=>su.plan({from:'1.0.0',to:'1.1.0'}),/already waiting to start/);
  assert.equal(su.cancel(),true);assert.equal(su.cancel(),false);assert.equal(su.snapshot().pending,null);
  assert.equal(su.advance({busy:0}),false);assert.equal(calls.length,0,'a cancelled update never starts');
  assert.throws(()=>su.plan({from:'1.0.0',to:'nope'}),/No newer/);
  const off=new SelfUpdate({checkout:os.tmpdir(),dataDir:os.tmpdir(),env:{pm_id:'1'},port:1});
  assert.throws(()=>off.plan({from:'1.0.0',to:'1.1.0'}),/whoever manages this server/);
  // An update that starts replaces what was waiting or stopped.
  su.plan({from:'1.0.0',to:'1.1.0'});su.begin({from:'1.0.0',to:'1.1.0',head:HEAD});
  s=su.snapshot();assert.equal(s.pending,null);assert.equal(s.stopped,null);assert.equal(calls.length,1);
  assert.throws(()=>su.plan({from:'1.0.0',to:'1.1.0'}),/already running/);
});
test('1.180: a start that fails after waiting is said on the row, not thrown at the timer',t=>{
  const {su}=waiter(t,{spawner:()=>{throw new Error('fork failed');}});
  su.plan({from:'1.0.0',to:'1.1.0'});
  assert.equal(su.advance({busy:0}),false);
  assert.equal(su.snapshot().stopped.error,'Could not start the update. Nothing was changed.');assert.equal(su.job().phase,'failed');
});
test('1.180: job() passes on how many replies the script waits for, only while it waits',t=>{
  const d=tmp(t),file=path.join(d,'pocket-self-update.json'),now=Date.now();
  const su=new SelfUpdate({checkout:d,dataDir:d,env:{POCKET_SELF_UPDATE:'1',pm_id:'1'},port:1});
  const put=j=>fs.writeFileSync(file,JSON.stringify({id:'x',from:'1.0.0',to:'1.1.0',startedAt:now,updatedAt:now,...j}));
  put({phase:'waiting',busy:2});assert.deepEqual([su.job().running,su.job().busy],[true,2]);
  put({phase:'waiting',busy:'2'});assert.equal('busy' in su.job(),false);
  put({phase:'restarting',busy:2});assert.equal('busy' in su.job(),false);
});
test('1.180: while replies run before the restart the script says waiting and how many, then restarting, and leaves no count behind',{timeout:120000},async t=>{
  const port=await freePort(),{dir,st,env,served}=await setup(t,{port});
  const status=path.join(dir,'data','pocket-self-update.json');
  fs.writeFileSync(status,JSON.stringify({id:'t',from:'1.0.0',to:'1.1.0',phase:'queued'}));
  fs.writeFileSync(path.join(st,'busy'),'2');
  const child=spawn('bash',[path.join(repo,'scripts','pocket-self-update.sh'),dir,'1.1.0',sh(dir,'rev-parse','HEAD'),'0',String(port),status,process.execPath,'test/pocket','1.0.0'],{env,stdio:['ignore','pipe','pipe']});
  let out='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>out+=b);
  const done=new Promise(r=>child.on('close',r));
  const seen=[];let exited=false;done.then(()=>exited=true);
  while(!exited){try{const j=JSON.parse(fs.readFileSync(status,'utf8'));const mark=j.phase+(j.busy?':'+j.busy:'');if(seen.at(-1)!==mark)seen.push(mark);}catch{}await new Promise(r=>setTimeout(r,50));}
  assert.equal(await done,0,out);
  const job=JSON.parse(fs.readFileSync(status,'utf8'));
  assert.equal(job.phase,'complete',out);assert.equal('busy' in job,false,'no count is left on a finished job');
  assert.ok(seen.includes('waiting:2'),'the progress file said waiting for 2: '+seen.join(' > '));
  assert.ok(seen.indexOf('restarting')>seen.indexOf('waiting:2'),'restarting follows the wait: '+seen.join(' > '));
  assert.match(out,/waiting for 2 replies to finish/);assert.equal(await served(),'1.1.0');
});

test('1.187.2: the script prefers restartBlocking over busy so adoptable Claude/Codex replies do not hold up the restart',{timeout:120000},async t=>{
  // Case 1: busy=99 (adoptable replies keep running), restartBlocking=0 -> restarts immediately without waiting.
  const port1=await freePort(),s1=await setup(t,{port:port1});
  fs.writeFileSync(path.join(s1.st,'busy'),'99');
  fs.writeFileSync(path.join(s1.st,'restartBlocking'),'0');
  const r1=s1.run('1.1.0','1.0.0');
  assert.equal(r1.status,0,r1.stdout+r1.stderr);
  assert.equal(r1.job.phase,'complete');
  assert.doesNotMatch(r1.stdout,/waiting for \d+ replies/,'never waited on adoptable replies');
  assert.equal(await s1.served(),'1.1.0');

  // Case 2: busy=99, restartBlocking=1 -> waits only for restartBlocking to hit 0, then restarts while busy is still 99.
  const port2=await freePort(),s2=await setup(t,{port:port2});
  const status2=path.join(s2.dir,'data','pocket-self-update.json');
  fs.writeFileSync(status2,JSON.stringify({id:'t2',from:'1.0.0',to:'1.1.0',phase:'queued'}));
  fs.writeFileSync(path.join(s2.st,'busy'),'99');
  fs.writeFileSync(path.join(s2.st,'restartBlocking'),'1');
  const child=spawn('bash',[path.join(repo,'scripts','pocket-self-update.sh'),s2.dir,'1.1.0',sh(s2.dir,'rev-parse','HEAD'),'0',String(port2),status2,process.execPath,'test/pocket','1.0.0'],{env:s2.env,stdio:['ignore','pipe','pipe']});
  let out='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>out+=b);
  const done=new Promise(r=>child.on('close',r));
  const seen=[];let exited=false;done.then(()=>exited=true);
  while(!exited){try{const j=JSON.parse(fs.readFileSync(status2,'utf8'));const mark=j.phase+(j.busy?':'+j.busy:'');if(seen.at(-1)!==mark)seen.push(mark);}catch{}await new Promise(r=>setTimeout(r,50));}
  assert.equal(await done,0,out);
  assert.equal(JSON.parse(fs.readFileSync(status2,'utf8')).phase,'complete',out);
  assert.ok(seen.includes('waiting:1'),'waited for the 1 blocking reply: '+seen.join(' > '));
  assert.equal(await s2.served(),'1.1.0');
});
