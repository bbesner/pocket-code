import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {CliUpdates,localSlot,newer,version,cleanEnv,probe,runChild,runningPaths} from '../cli-updates.mjs';
import {spawn} from 'node:child_process';
// github.com/<repo>/releases/latest answers with a redirect to the latest release's tag page.
const moved=(location,status=302)=>({ok:false,status,headers:{get:k=>k==='location'?location:null}});
function fixture(t,extra={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-updates-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const calls=[],activated=[],base=path.join(dir,'original');fs.writeFileSync(base,'original');
 const u=new CliUpdates({dir,bins:{claude:base,codex:base},zone:()=> 'America/New_York',now:()=>Date.parse('2026-10-28T08:00:00Z'),
  fetcher:async url=>url.startsWith('https://github.com/')?moved('https://github.com/bbesner/pocket-code/releases/tag/v1.0.0'):({ok:true,text:async()=>JSON.stringify({name:decodeURIComponent(url.split('/').at(-2)),version:'2.0.0'})}),
  run:async(bin,args)=>{calls.push([bin,args]);if(args[0]==='--version')return '1.0.0';const dest=args[args.indexOf('--prefix')+1];fs.mkdirSync(path.join(dest,'node_modules','.bin'),{recursive:true});for(const key of ['claude','codex'])fs.writeFileSync(path.join(dest,'node_modules','.bin',key),'candidate');return '';},
  test:async()=> '2.0.0',onActivate:(...args)=>activated.push(args),...extra});
 return {u,dir,calls,activated,base};
}
test('4am follows Eastern DST and checks once per local date, including restart/catch-up',async t=>{
 assert.deepEqual(localSlot(Date.parse('2026-10-28T07:59:00Z'),'America/New_York'),{day:'2026-10-28',due:false});
 assert.equal(localSlot(Date.parse('2026-10-28T08:00:00Z'),'America/New_York').due,true);
 assert.equal(localSlot(Date.parse('2026-11-02T08:59:00Z'),'America/New_York').due,false);
 assert.equal(localSlot(Date.parse('2026-11-02T09:00:00Z'),'America/New_York').due,true);
 const {u,calls,dir,base}=fixture(t);await u.tick();assert.equal(calls.length,2);await u.tick();assert.equal(calls.length,2);
 const again=new CliUpdates({dir,bins:{claude:base,codex:base},zone:()=> 'America/New_York',now:u.now,run:()=>{throw Error('must not check twice');}});await again.tick();assert.equal(again.snapshot().checkedAt,u.now());
 assert.equal(calls.some(c=>c[1][0]==='install'),false,'scheduled checks never install');
});
test('only numeric regular releases; explicit matching versions, one running job',async t=>{
 assert.equal(version('1.2.3-alpha'),null);assert.equal(version('1.2.3;touch x'),null);assert.equal(newer('1.10.0','1.9.9'),true);assert.equal(newer('1.2.0','2.0.0'),false);
 let release;const waiting=new Promise(r=>release=r);const {u,activated}=fixture(t,{test:async()=>{await waiting;return '2.0.0';}});await u.check();
 assert.throws(()=>u.begin([{key:'claude',version:'9.0.0'}]),/no longer/);assert.throws(()=>u.begin([{key:'other',version:'2.0.0'}]),/no longer/);
 u.begin([{key:'claude',version:'2.0.0'}]);assert.throws(()=>u.begin([{key:'codex',version:'2.0.0'}]),/already running/);assert.equal(activated.length,0);
 release();await u.task;assert.equal(activated.length,1);assert.equal(u.snapshot().providers[0].installed,'2.0.0');assert.equal(u.snapshot().providers[0].previous,'1.0.0');
});
test('failed candidate and wrong version never change the live binary; successful activation survives restart',async t=>{
 const {u,base,dir,activated}=fixture(t,{test:async()=>{throw Error('protocol failure');}});await u.check();u.begin([{key:'claude',version:'2.0.0'}]);await u.task;
 assert.equal(u.binary('claude'),base);assert.equal(u.snapshot().job.phase,'failed');assert.equal(activated.length,0);
 u.test=async()=> '99.0.0';u.begin([{key:'claude',version:'2.0.0'}]);await u.task;assert.match(u.snapshot().job.error,/did not match/);assert.equal(u.binary('claude'),base);
 u.test=async()=> '2.0.0';u.begin([{key:'claude',version:'2.0.0'}]);await u.task;
 const restart=new CliUpdates({dir,bins:{claude:base,codex:base}});assert.equal(restart.binary('claude'),u.binary('claude'));assert.equal(restart.snapshot().job.phase,'complete');
});
test('partial two-provider upgrade reports completed version and retains failed provider',async t=>{
 const {u,base}=fixture(t,{test:async key=>{if(key==='codex')throw Error('bad codex');return '2.0.0';}});await u.check();u.begin([{key:'claude',version:'2.0.0'},{key:'codex',version:'2.0.0'}]);await u.task;
 assert.equal(u.snapshot().job.phase,'failed');assert.deepEqual(u.snapshot().job.results,[{key:'claude',version:'2.0.0'}]);assert.equal(u.binary('codex'),base);assert.notEqual(u.binary('claude'),base);
});
test('rollback is explicitly selected and tested, including original externally installed version',async t=>{
 const {u,base}=fixture(t);await u.check();u.begin([{key:'claude',version:'2.0.0'}]);await u.task;
 u.test=async()=> '1.0.0';u.begin([{key:'claude',version:'1.0.0'}],{rollback:true});await u.task;assert.equal(u.binary('claude'),base);assert.equal(u.snapshot().providers[0].previous,'2.0.0');
});
test('release check failure preserves previous discovery, exposes error; custom overrides cannot upgrade',async t=>{
 const {u}=fixture(t);await u.check();u.fetcher=async()=>{throw Error('offline');};await u.check();assert.equal(u.snapshot().providers[0].latest,'2.0.0');assert.match(u.snapshot().checkError,/failed/);
 u.overrides.claude=true;assert.throws(()=>u.begin([{key:'claude',version:'2.0.0'}]),/no longer/);
});
test('failed durable activation keeps previous binary, restart never retries interrupted work',async t=>{
 const {u,dir,base}=fixture(t);await u.check();const persist=u.persist;u.persist=(file,data)=>{if(data.job?.phase==='activated')throw Error('disk full');persist(file,data);};
 u.begin([{key:'claude',version:'2.0.0'}]);await u.task;assert.equal(u.binary('claude'),base);assert.equal(u.snapshot().job.phase,'failed');
 u.persist=persist;u.save({...u.state,job:{running:true,phase:'testing',results:[]}});
 const restart=new CliUpdates({dir,bins:{claude:base,codex:base}});assert.equal(restart.snapshot().job.phase,'interrupted');assert.equal(restart.binary('claude'),base);
});
test('installers and probes cannot inherit keys; command failure and timeout are bounded',async()=>{
 process.env.POCKET_TEST_SECRET='private';assert.equal(cleanEnv().POCKET_TEST_SECRET,undefined);delete process.env.POCKET_TEST_SECRET;
 await assert.rejects(runChild('/does-not-exist',[],{timeout:100}),/Could not start/);
 await assert.rejects(runChild(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:100}),/timed out/);
});
test('probe requires an actual protocol answer, not merely a zero exit',async t=>{
 const {dir}=fixture(t);const bin=path.join(dir,'fake');fs.writeFileSync(bin,'#!/usr/bin/env node\nif(process.argv.includes("--version"))console.log("2.0.0");\n',{mode:0o700});
 await assert.rejects(probe('claude',bin,{cwd:dir}),/exited before/);await assert.rejects(probe('codex',bin,{cwd:dir}),/exited before/);
});

test('installer worker exits if the daemon dies even before the worker identity is recorded',async t=>{
 const {spawn}=await import('node:child_process');const {once}=await import('node:events');
 const {dir}=fixture(t),marker=path.join(dir,'worker.json'),beats=path.join(dir,'beats');
 const moduleUrl=new URL('../cli-updates.mjs',import.meta.url).href;
 const source=`import fs from 'node:fs';import {runChild} from ${JSON.stringify(moduleUrl)};await runChild(process.execPath,['-e',${JSON.stringify(`require('fs').writeFileSync(${JSON.stringify(beats)},'started');setInterval(()=>require('fs').appendFileSync(${JSON.stringify(beats)},'.'),20);`)}],{onChild:c=>fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify({pid:c.pid})),timeout:10000});`;
 const parent=spawn(process.execPath,['--input-type=module','-e',source],{stdio:'ignore'});
 t.after(()=>{try{parent.kill('SIGKILL');}catch{}try{process.kill(-JSON.parse(fs.readFileSync(marker)).pid,'SIGKILL');}catch{}});
 for(let i=0;i<100&&!fs.existsSync(beats);i++)await new Promise(r=>setTimeout(r,20));assert.ok(fs.existsSync(beats),'command actually started');
 parent.kill('SIGKILL');await once(parent,'exit');await new Promise(r=>setTimeout(r,100));const before=fs.readFileSync(beats,'utf8');await new Promise(r=>setTimeout(r,150));assert.equal(fs.readFileSync(beats,'utf8'),before,'no surviving installer work after IPC owner dies');
});

test('only provider and version are persisted from an upgrade request; interrupted daily discovery catches up',async t=>{
 const {u,dir,base}=fixture(t);await u.check();u.begin([{key:'claude',version:'2.0.0',extra:'must-not-persist'}]);await u.task;
 assert.doesNotMatch(fs.readFileSync(u.file,'utf8'),/must-not-persist/);
 u.save({...u.state,day:'2026-10-27',pendingDay:'2026-10-28'});
 const again=new CliUpdates({dir,bins:{claude:base,codex:base},zone:u.zone,now:u.now,fetcher:u.fetcher,run:async()=> '2.0.0'});await again.tick();assert.equal(again.state.day,'2026-10-28');assert.equal(again.state.pendingDay,null);
});

test('Pocket Code release: announced when newer, never installed, survives CLI checks being off',async t=>{
 const seen=[];let answer=moved('https://github.com/bbesner/pocket-code/releases/tag/v1.108.0');
 const fetcher=async(url,opts)=>{seen.push({url,opts});return answer;};
 const {u,calls}=fixture(t,{enabled:false,fetcher,pocketVersion:'1.107.1'});
 assert.equal(u.snapshot().pocket.available,false);assert.equal(u.snapshot().pocket.latest,null);
 await u.tick();assert.equal(seen.length,1,'the 4 a.m. tick runs the Pocket check with CLI checks off');
 assert.equal(seen[0].url,'https://github.com/bbesner/pocket-code/releases/latest');assert.equal(seen[0].opts.redirect,'manual');assert.equal(seen[0].opts.method,'HEAD');assert.match(seen[0].opts.headers['user-agent'],/pocket/);
 let p=u.snapshot().pocket;assert.deepEqual([p.installed,p.latest,p.available,p.error],['1.107.1','1.108.0',true,null]);
 assert.equal(p.notes,'https://github.com/bbesner/pocket-code/releases/tag/v1.108.0');assert.match(p.guide,/operations\.md#upgrade-an-existing-installation$/);
 assert.deepEqual(calls,[],'no CLI commands and no installs');assert.equal(u.snapshot().providers.every(x=>!x.available),true);
 // Bad answers keep the last good release and say so: prerelease tags, odd tags, other sites, no redirect, offline.
 for(const bad of [moved('https://github.com/bbesner/pocket-code/releases/tag/v1.109.0-beta.1'),moved('https://github.com/bbesner/pocket-code/releases/tag/v1.109.0%3Brm'),
  moved('https://evil.example/bbesner/pocket-code/releases/tag/v1.109.0'),moved('https://github.com/other/repo/releases/tag/v1.109.0'),{ok:true,status:200,headers:{get:()=>null}},null]){
  answer=bad;await u.check();p=u.snapshot().pocket;assert.equal(p.latest,'1.108.0');assert.match(p.error,/Could not check/);assert.match(u.snapshot().checkError,/failed/);}
 answer=moved('https://github.com/bbesner/pocket-code/releases/tag/v1.109.0',301);await u.check();p=u.snapshot().pocket;assert.deepEqual([p.latest,p.error],['1.109.0',null]);
 // Same or older than the running daemon is not an update.
 const same=fixture(t,{fetcher:async()=>moved('https://github.com/bbesner/pocket-code/releases/tag/v1.107.1'),pocketVersion:'1.107.1'}).u;await same.check();assert.equal(same.snapshot().pocket.available,false);
 const ahead=fixture(t,{fetcher:async()=>moved('https://github.com/bbesner/pocket-code/releases/tag/v1.107.1'),pocketVersion:'1.108.0'}).u;await ahead.check();assert.equal(ahead.snapshot().pocket.available,false);
});
test('Pocket Code release check can be switched off and then makes no request',async t=>{
 const seen=[];const {u}=fixture(t,{pocketEnabled:false,pocketVersion:'1.0.0',fetcher:async url=>{seen.push(url);return {ok:true,text:async()=>JSON.stringify({name:decodeURIComponent(url.split('/').at(-2)),version:'2.0.0'})};}});
 await u.check();assert.equal(seen.some(x=>x.includes('github')),false);assert.equal(u.snapshot().pocket.enabled,false);assert.equal(u.snapshot().pocket.available,false);assert.equal(u.snapshot().checkError,null);
 const off=fixture(t,{enabled:false,pocketEnabled:false}).u;await assert.rejects(off.check(),/disabled/);
});
test('the first Pocket Code check waits two minutes after startup; CLI catch-up does not',async t=>{
 let at=Date.parse('2026-10-28T12:00:00Z');const seen=[];
 const {u}=fixture(t,{enabled:false,now:()=>at,pocketVersion:'1.0.0',fetcher:async url=>{seen.push(url);return moved('https://github.com/bbesner/pocket-code/releases/tag/v1.1.0');}});
 u.started=u.now();await u.tick();assert.equal(seen.length,0,'a server that just started stays offline');
 at+=119000;await u.tick();assert.equal(seen.length,0);at+=1000;await u.tick();assert.equal(seen.length,1);assert.equal(u.snapshot().pocket.available,true);
});
// 1.181: Pocket Code's own release is looked for every two hours; the CLIs keep their one check a day.
test('1.181: the Pocket Code release is looked for every two hours, day and night, without touching the CLIs',async t=>{
 let at=Date.parse('2026-12-22T13:26:00Z'),tag='v1.177.0',down=false;const seen=[];
 const hub=url=>url.startsWith('https://github.com/');
 const {u,calls,dir}=fixture(t,{now:()=>at,pocketVersion:'1.177.0',fetcher:async url=>{seen.push(url);if(hub(url)){if(down)throw Error('offline');return moved('https://github.com/bbesner/pocket-code/releases/tag/'+tag);}
  return {ok:true,text:async()=>JSON.stringify({name:decodeURIComponent(url.split('/').at(-2)),version:'2.0.0'})};}});
 const github=()=>seen.filter(hub).length;
 await u.tick();assert.equal(github(),1,'the daily check');const cli=calls.length,npm=seen.length-1;
 tag='v1.180.0';at+=2*3600000-1000;await u.tick();assert.equal(github(),1,'not before two hours');assert.equal(u.snapshot().pocket.available,false);
 at+=1000;await u.tick();assert.equal(github(),2);assert.deepEqual([u.snapshot().pocket.latest,u.snapshot().pocket.available],['1.180.0',true]);
 assert.equal(calls.length,cli,'no CLI is run');assert.equal(seen.length-github(),npm,'npm is not asked');assert.equal(u.snapshot().pocketHours,2);
 await u.tick();assert.equal(github(),2,'once per two hours, not once a minute');
 // A restart keeps the clock: it is in the saved state.
 const again=new CliUpdates({dir,bins:u.bins,zone:u.zone,now:u.now,fetcher:u.fetcher,run:u.run,pocketVersion:'1.177.0'});await again.tick();assert.equal(github(),2,'a restart does not ask again early');
 // An unreachable GitHub waits its turn too, keeps the release already found, and the next good answer clears the error.
 down=true;at+=2*3600000;await u.tick();await u.tick();assert.equal(github(),3);assert.deepEqual([u.snapshot().pocket.latest,u.snapshot().pocket.available],['1.180.0',true]);assert.match(u.snapshot().pocket.error,/Could not check/);
 down=false;at+=2*3600000;await u.tick();assert.equal(github(),4);assert.equal(u.snapshot().pocket.error,null);
 // Before 4 a.m. the next day (03:30 EST) only Pocket Code's check is due.
 at=Date.parse('2026-12-23T08:30:00Z');await u.tick();assert.equal(github(),5);assert.equal(calls.length,cli);
 at-=30*24*3600000;await u.tick();assert.ok(github()>=6,'a clock set back does not stop the checks');
});
test('1.181: the two-hour check leaves an upgrade alone, clears only its own error, and is off with the release check',async t=>{
 let at=Date.parse('2026-10-28T12:00:00Z'),fail=true,open,hold=null;const seen=[];
 const {u}=fixture(t,{now:()=>at,pocketVersion:'1.0.0',fetcher:async url=>{if(!url.startsWith('https://github.com/'))return {ok:true,text:async()=>JSON.stringify({name:decodeURIComponent(url.split('/').at(-2)),version:'2.0.0'})};
  seen.push(url);if(fail)throw Error('offline');if(hold)await hold;return moved('https://github.com/bbesner/pocket-code/releases/tag/v1.1.0');}});
 await u.tick();assert.match(u.snapshot().checkError,/failed/);
 fail=false;at+=2*3600000;hold=new Promise(r=>open=r);const checking=u.tick();
 // An upgrade pressed while the check is out is accepted, and what it saves is still there when the answer comes.
 u.begin([{key:'claude',version:'2.0.0'}]);await u.task;open();await checking;
 assert.equal(u.snapshot().job.phase,'complete');assert.equal(u.snapshot().providers[0].installed,'2.0.0');assert.equal(u.snapshot().pocket.latest,'1.1.0');assert.equal(u.snapshot().checkError,null);
 const off=fixture(t,{now:()=>at,pocketEnabled:false,fetcher:async url=>{assert.ok(!url.includes('github'));throw Error('x');}}).u;await off.tick();at+=3*3600000;await off.tick();
});
// 1.172.2: old installations are removed, and only those nothing can return to and nothing runs from.
test('1.172.2: prune removes an old installation; the selected, the previous, one in use, a new one and anything not its own stay',async t=>{
 const logs=[];let live='';const {u,dir}=fixture(t,{running:()=>live,log:m=>logs.push(m)});
 const root=path.join(dir,'cli-runtimes'),at=u.now(),old=new Date(at-2*24*3600*1000),recent=new Date(at-3600*1000);
 const make=(name,when=old)=>{const d=path.join(root,name);fs.mkdirSync(path.join(d,'node_modules','.bin'),{recursive:true});fs.writeFileSync(path.join(d,'node_modules','.bin','claude'),'x');fs.utimesSync(d,when,when);return d;};
 await u.check();u.begin([{key:'claude',version:'2.0.0'}]);await u.task;
 const first=path.dirname(path.dirname(path.dirname(u.binary('claude'))));fs.utimesSync(first,old,old);
 // a second upgrade: the first managed installation becomes the previous one
 u.state.providers.claude.latest='3.0.0';u.fetcher=async url=>url.startsWith('https://github.com/')?moved('https://github.com/bbesner/pocket-code/releases/tag/v1.0.0'):({ok:true,text:async()=>JSON.stringify({name:decodeURIComponent(url.split('/').at(-2)),version:'3.0.0'})});
 u.test=async()=> '3.0.0';await u.check();u.begin([{key:'claude',version:'3.0.0'}]);await u.task;
 const second=path.dirname(path.dirname(path.dirname(u.binary('claude'))));fs.utimesSync(second,old,old);
 assert.notEqual(first,second);assert.equal(u.state.providers.claude.previous.bin.startsWith(first+path.sep),true);
 const gone=make('claude-1.5.0-aaaa'),used=make('claude-1.6.0-bbbb'),fresh=make('codex-1.7.0-cccc',recent),other=make('notes'),probe=make('probe-abc123'),odd=make('claude-latest-dddd');
 const outside=path.join(dir,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'keep.txt'),'k');fs.symlinkSync(outside,path.join(root,'claude-1.4.0-link'));
 fs.writeFileSync(path.join(root,'claude-1.3.0-file'),'a file, not a folder');
 live=`/usr/bin/node\n${path.join(used,'node_modules','.bin','claude')} --print\n/home/someone`;
 // nothing is removed while an upgrade runs, or when the processes cannot be listed
 u.busy=true;assert.deepEqual(u.prune(),{removed:[],kept:[],skipped:'an upgrade is running'});u.busy=false;
 const was=u.running;u.running=()=>null;assert.match(u.prune().skipped,/could not be listed/);u.tidy();assert.match(logs.at(-1),/not looked at/);u.running=was;
 for(const d of [gone,used,fresh,first,second])assert.ok(fs.existsSync(d),d);
 const r=u.prune();
 assert.deepEqual(r.removed,['claude-1.5.0-aaaa']);assert.deepEqual(r.kept.sort(),['claude-1.6.0-bbbb','codex-1.7.0-cccc']);
 assert.equal(fs.existsSync(gone),false);
 for(const d of [used,fresh,first,second,other,probe,odd,path.join(outside,'keep.txt'),path.join(root,'claude-1.4.0-link'),path.join(root,'claude-1.3.0-file'),path.join(root,'state.json')])assert.ok(fs.existsSync(d),d);
 // the one in use goes once nothing runs from it; a restart still finds both installations a restore can choose
 live='';u.tidy();assert.equal(fs.existsSync(used),false);assert.match(logs.at(-1),/removed 1 old CLI installation \(claude-1\.6\.0-bbbb\)/);
 const restart=new CliUpdates({dir,bins:u.bins});assert.equal(restart.binary('claude'),u.binary('claude'));assert.equal(restart.validTarget(restart.state.providers.claude.previous),true);
});
test('1.172.2: an upgrade tidies up when it finishes; POCKET_CLI_PRUNE=0 (prune:false) and CLI updates off leave everything',async t=>{
 for(const [extra,stays] of [[{},false],[{prune:false},true],[{enabled:false},true]]){
  const {u,dir}=fixture(t,{running:()=>'',...extra});
  const d=path.join(dir,'cli-runtimes','codex-0.9.0-eeee');fs.mkdirSync(d,{recursive:true});const old=new Date(u.now()-3*24*3600*1000);fs.utimesSync(d,old,old);
  if(extra.enabled===false)u.tidy();else{await u.check();u.begin([{key:'claude',version:'2.0.0'}]);await u.task;assert.equal(u.snapshot().job.phase,'complete');}
  assert.equal(fs.existsSync(d),stays,JSON.stringify(extra));
 }
});
// 1.172.2 review: what else names an installation, and the real listing of what runs.
test('1.172.2: prune keeps a CLI pinned by CLAUDE_BIN, one a saved path names (Inbox Watch, an open conversation), one a process sits in; nothing goes while a job is recorded or the saved paths cannot be read',async t=>{
 let live='',named='';const {u,dir}=fixture(t,{running:()=>live,pinned:()=>named});
 const root=path.join(dir,'cli-runtimes'),old=new Date(u.now()-2*24*3600*1000);
 const make=name=>{const d=path.join(root,name);fs.mkdirSync(path.join(d,'node_modules','.bin'),{recursive:true});fs.writeFileSync(path.join(d,'node_modules','.bin','claude'),'x');fs.utimesSync(d,old,old);return d;};
 const pin=make('claude-1.1.0-pinn'),inbox=make('claude-1.2.0-inbx'),sat=make('claude-1.3.0-cwdd'),near=make('claude-1.3.0-cwd'),arg=make('codex-1.4.0-argg'),gone=make('claude-1.5.0-gone');
 // CLAUDE_BIN names an installation in here: Pocket runs it, and the record of selected installations does not hold it
 const pinned=new CliUpdates({dir,bins:{claude:path.join(pin,'node_modules','.bin','claude'),codex:u.bins.codex},overrides:{claude:true},running:()=>live,pinned:()=>named,now:u.now});
 named=`[mail]\nbin = ${JSON.stringify(path.join(inbox,'node_modules','.bin','claude'))}\nmodel = "haiku"`;
 // a working folder reads back as the folder itself, with nothing after it; a folder whose name only starts the same is not it
 live=`/usr/bin/node\n${sat}\nnpm install --prefix ${arg} --no-audit`;
 pinned.state.job={running:true};assert.deepEqual(pinned.prune(),{removed:[],kept:[],skipped:'an upgrade is running'});pinned.state.job=null;
 const was=pinned.pinned;pinned.pinned=()=>{throw Error('unreadable');};assert.match(pinned.prune().skipped,/saved CLI paths could not be read/);
 pinned.pinned=()=>null;assert.match(pinned.prune().skipped,/saved CLI paths could not be read/);pinned.pinned=was;
 for(const d of [pin,inbox,sat,near,arg,gone])assert.ok(fs.existsSync(d),d);
 const r=pinned.prune();
 assert.deepEqual(r.removed.sort(),['claude-1.3.0-cwd','claude-1.5.0-gone']);assert.deepEqual(r.kept.sort(),['claude-1.2.0-inbx','claude-1.3.0-cwdd','codex-1.4.0-argg']);
 for(const d of [pin,inbox,sat,arg])assert.ok(fs.existsSync(d),d);
 assert.equal(fs.existsSync(pinned.binary('claude')),true);
 // reached through a symlinked data folder, a process shows the real path: still in use
 const link=path.join(os.tmpdir(),'cli-updates-link-'+path.basename(dir));fs.symlinkSync(dir,link);t.after(()=>fs.rmSync(link,{force:true}));
 const real=fs.realpathSync(dir),viaLink=new CliUpdates({dir:link,bins:u.bins,running:()=>path.join(real,'cli-runtimes','claude-1.2.0-inbx','node_modules','.bin','claude'),now:u.now});
 assert.deepEqual(viaLink.prune().kept.includes('claude-1.2.0-inbx'),true);assert.ok(fs.existsSync(inbox));
});
test('1.172.2: runningPaths lists a real process by its program, its folder and its command line',{skip:!fs.existsSync('/proc/self/exe')},async t=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cli-running-test-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'claude-9.9.9-cwdd'),arg=path.join(dir,'codex-9.9.9-argg','bin','codex.js');fs.mkdirSync(cwd);
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)',arg],{cwd,stdio:['ignore','ignore','ignore']});t.after(()=>child.kill('SIGKILL'));
 await new Promise((ok,no)=>{child.once('spawn',ok);child.once('error',no);});
 const text=runningPaths();
 assert.equal(typeof text,'string');
 assert.ok(text.split('\n').includes(cwd),'the working folder');assert.ok(text.includes(arg),'the command line');assert.ok(text.split('\n').includes(fs.realpathSync(process.execPath)),'the program');
 // and prune reads it: a process sitting in an installation, and one started with a path inside another, keep both
 const data=path.join(dir,'data'),root=path.join(data,'cli-runtimes');fs.mkdirSync(root,{recursive:true});
 const old=new Date(Date.now()-2*24*3600*1000),free=path.join(root,'claude-9.9.8-free');fs.mkdirSync(free);fs.utimesSync(free,old,old);
 const u=new CliUpdates({dir:data,bins:{claude:path.join(dir,'none'),codex:path.join(dir,'none')}});
 fs.renameSync(cwd,path.join(root,'claude-9.9.9-cwdd'));fs.utimesSync(path.join(root,'claude-9.9.9-cwdd'),old,old);
 const r=u.prune();
 assert.deepEqual(r.removed,['claude-9.9.8-free']);assert.deepEqual(r.kept,['claude-9.9.9-cwdd']);
});
