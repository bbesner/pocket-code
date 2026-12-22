// Daily discovery, explicit upgrades. The atomic state file is the sole activation record.
// Packages live in immutable, unique directories; a failed/interrupted job cannot replace a live CLI.
import { agyRelease, installAgy } from './antigravity-updates.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { BOOT_ID, startTime, signalGroup } from './proctree.mjs';

export const PROVIDERS = {
  claude: { name: 'Claude Code', pkg: '@anthropic-ai/claude-code', notes: 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md' },
  codex: { name: 'Codex', pkg: '@openai/codex', notes: 'https://github.com/openai/codex/releases' },
  antigravity: { name: 'Antigravity CLI', notes: 'https://antigravity.google/docs/changelog/' },
};
// Pocket Code itself is announced, never installed from here: the person who runs the server upgrades it.
export const POCKET_REPO = 'bbesner/pocket-code';
const plain = o => o && typeof o === 'object' && !Array.isArray(o);
// 1.172.2: the folders prune() may remove are the ones this module makes, <provider>-<version>-<id>, and only after a day.
const RUNTIME_DIR = new RegExp('^(?:' + Object.keys(PROVIDERS).join('|') + ')-\\d+\\.\\d+\\.\\d+-[A-Za-z0-9-]+$');
const PRUNE_AGE = 24 * 3600 * 1000;
// 1.181: Pocket Code's own release is looked for this often; the CLIs keep their one check a day.
export const POCKET_EVERY = 2 * 3600 * 1000;
// What the processes on this machine run from, as one text: each one's program, folder and command line. null when that
// cannot be read, and then prune() removes nothing.
export function runningPaths() {
  try {
    const pids = fs.readdirSync('/proc').filter(n => /^\d+$/.test(n));
    if (pids.length) {
      const out = [];
      for (const pid of pids) {
        for (const link of ['exe', 'cwd']) try { out.push(fs.readlinkSync(`/proc/${pid}/${link}`)); } catch {}
        try { out.push(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')); } catch {}
      }
      return out.join('\n');
    }
  } catch {}
  try { return execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8', timeout: 10000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}
export const version = v => typeof v === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v) ? v : null;
export function newer(a, b) { if (!version(a) || !version(b)) return false; const x=a.split('.').map(Number), y=b.split('.').map(Number); for(let i=0;i<3;i++) if(x[i]!==y[i]) return x[i]>y[i]; return false; }
export function localSlot(now, zone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', hourCycle:'h23' }).formatToParts(now);
  const get = k => parts.find(p=>p.type===k).value;
  return { day: `${get('year')}-${get('month')}-${get('day')}`, due: Number(get('hour'))>=4 };
}
function write(file, data) {
  const tmp=file+'.tmp'; const fd=fs.openSync(tmp,'w',0o600);
  try { fs.writeFileSync(fd,JSON.stringify(data,null,2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp,file);
}
const POCKET_FAILED = 'Could not check for a new Pocket Code release. Try Check now.';
const fail = (message, status=409) => Object.assign(new Error(message), {status});
// No API keys, npm tokens, Pocket credentials or agent configuration reach installers/probes.
export function cleanEnv(home=os.homedir()) {
  return { PATH:process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME:home, TMPDIR:os.tmpdir(), LANG:'C.UTF-8',
    DISABLE_AUTOUPDATER:'1', DISABLE_UPDATES:'1', DISABLE_TELEMETRY:'1', npm_config_userconfig:'/dev/null', npm_config_globalconfig:'/dev/null/pocket-global-npmrc' };
}
export function runChild(bin,args,{cwd,env=cleanEnv(),timeout=120000,onChild=()=>{},input,onLine}={}) {
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join(import.meta.dirname,'cli-update-worker.mjs')],{env,detached:true,stdio:['pipe','pipe','pipe','ipc']});
    let output='', pending='', stopping=false, outcome=null, timer;
    const stop=error=>{if(stopping)return;stopping=true;outcome=error||null;clearTimeout(timer);signalGroup(child.pid,'SIGKILL');};
    child.on('error',()=>stop(new Error('Could not start the update command.')));
    child.on('message',m=>{if(m?.spawnError)stop(new Error('Could not start the update command.'));});
    // The worker can exit before inherited stdout closes. Kill its group on exit,
    // then wait for close so the promise never publishes success before cleanup.
    child.on('exit',code=>stop(code===0?null:new Error('The update command failed. The previous version is still selected.')));
    child.on('close',code=>{if(!stopping)stop(code===0?null:new Error('The update command failed.'));outcome?reject(outcome):resolve(output);});
    child.stdin.on('error',()=>{});
    child.stderr.on('data',()=>{}); // provider diagnostics can contain account details
    child.stdout.on('data',buf=>{
      output+=buf.toString();if(output.length>512*1024)return stop(new Error('The update command returned too much output.'));
      if(onLine){pending+=buf.toString();let i;while((i=pending.indexOf('\n'))>=0){const line=pending.slice(0,i);pending=pending.slice(i+1);try{onLine(line,child,()=>stop());}catch(e){stop(e);}}}
    });
    timer=setTimeout(()=>stop(new Error('The update command timed out. Try again.')),timeout);
    try{onChild(child);child.send({bin,args,cwd},error=>{if(error)stop(new Error('Could not start the update command.'));});if(input!==undefined)child.stdin.end(input);else if(!onLine)child.stdin.end();}catch(e){stop(e);}
  });
}
export async function probe(provider,bin,{cwd,env,onChild}={}) {
  if(provider==='antigravity')env={...(env||cleanEnv()),AGY_CLI_DISABLE_AUTO_UPDATE:'true'};
  const output=await runChild(bin,['--version'],{cwd,env,onChild,timeout:15000});
  const found=output.match(/(?:^|\s)(\d+\.\d+\.\d+)(?:\s|$)/)?.[1];
  if(!version(found))throw new Error('The CLI did not report a supported version.');
  let handshake=false;
  if(provider==='antigravity') {
    const init={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}};
    await runChild(bin,['acp'],{cwd,env,timeout:30000,
      onChild(child){onChild?.(child);child.stdin.write(JSON.stringify(init)+'\n');},
      onLine(line,_child,finish){
        let m;try{m=JSON.parse(line);}catch{return;}
        if(m.id!==1)return;
        if(m.error||m.result?.protocolVersion!==1||!m.result.agentCapabilities?.loadSession)
          throw Error('Antigravity did not pass the ACP compatibility check.');
        handshake=true;finish();
      }
    });
  } else if(provider==='codex') {
    let stage=0;
    await runChild(bin,['app-server','--listen','stdio://'],{cwd,env,onChild,timeout:30000,
      onLine(line,child,finish){let m;try{m=JSON.parse(line);}catch{return;}
        if(m.error)throw new Error('Codex did not pass the app-server compatibility check.');
        if(m.id===1&&stage===0){if(!plain(m.result))throw new Error('Codex returned an invalid handshake.');stage=1;child.stdin.write(JSON.stringify({method:'initialized'})+'\n'+JSON.stringify({id:2,method:'model/list',params:{}})+'\n');}
        else if(m.id===2&&stage===1){if(!Array.isArray(m.result?.data))throw new Error('Codex returned an invalid model list.');handshake=true;finish();}
      },
      onChild(child){onChild?.(child);child.stdin.write(JSON.stringify({id:1,method:'initialize',params:{clientInfo:{name:'pocket-update-check',version:'1.0'},capabilities:{experimentalApi:true}}})+'\n');}
    });
  } else {
    await runChild(bin,['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--permission-prompt-tool','stdio','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--setting-sources','','--settings','{"disableAllHooks":true}','--no-session-persistence'],{cwd,env,onChild,timeout:30000,
      onLine(line,_child,finish){let m;try{m=JSON.parse(line);}catch{return;}
        if(m.type==='control_response'&&m.response?.request_id==='pocket-update-check'){
          if(m.response.subtype!=='success'||!plain(m.response.response))throw new Error('Claude Code did not pass the stream protocol check.');handshake=true;finish();
        }
      },
      onChild(child){onChild?.(child);child.stdin.write(JSON.stringify({type:'control_request',request_id:'pocket-update-check',request:{subtype:'initialize',hooks:{}}})+'\n');}
    });
  }
  if(!handshake)throw new Error('The CLI exited before completing its compatibility check.');
  return found;
}
export class CliUpdates {
  constructor({dir,bins,zone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone,enabled=true,overrides={},onActivate=()=>{},fetcher=fetch,run=runChild,test=probe,now=()=>Date.now(),persist=write,running=runningPaths,pinned=()=>'',prune=true,log=()=>{},pocketVersion=null,pocketRepo=POCKET_REPO,pocketEnabled=true,pocketDelay=120000}) {
    Object.assign(this,{bins,zone,enabled,overrides,onActivate,fetcher,run,test,now,persist,running,pinned,pruning:prune,log,pocketDelay,pocketVersion:version(pocketVersion),pocketRepo,pocketEnabled:pocketEnabled&&/^[\w.-]+\/[\w.-]+$/.test(pocketRepo)});
    this.root=path.join(dir,'cli-runtimes');this.file=path.join(this.root,'state.json');this.busy=false;this.checking=false;this.pocketChecking=false;this.children=new Set();
    fs.mkdirSync(this.root,{recursive:true,mode:0o700});
    try{this.state=JSON.parse(fs.readFileSync(this.file,'utf8'));if(!plain(this.state)||!plain(this.state.providers))throw Error();}
    catch(e){if(e.code!=='ENOENT'&&fs.existsSync(this.file))throw new Error('CLI update state is unreadable; restore it before starting Pocket.');this.state={providers:{},job:null};}
    // Activation is durable before any in-memory consumer changes. Recover an interrupted installer only, never re-run it.
    if(this.state.job?.running){const c=this.state.job.child;if(c?.boot===BOOT_ID&&c.start&&startTime(c.pid)===c.start)signalGroup(c.pid,'SIGKILL');this.state.job={...this.state.job,running:false,phase:'interrupted',error:'Pocket restarted during the upgrade. Check the selected versions, then retry.',child:null};this.save();}
    for(const key of this.keys()){const row=this.state.providers[key];if(!this.overrides[key]&&row?.active&&!this.validTarget(row.active))throw new Error('A selected CLI installation is missing; restore it before starting Pocket.');}
  }
  keys(){return Object.keys(PROVIDERS).filter(key=>key!=='antigravity'||this.bins.antigravity);}
  validTarget(target){return plain(target)&&version(target.version)&&typeof target.bin==='string'&&(target.bin.startsWith(this.root+path.sep)||(target.external===true&&Object.values(this.bins).includes(target.bin)))&&fs.existsSync(target.bin);}
  save(next=this.state){this.persist(this.file,next);this.state=next;}
  // 1.172.2: installations nothing can return to are removed; until now every one was kept, 42 of them (15.6 GB) on one
  // install. Kept: each provider's selected and previous installation (the two a restore can choose), the one Pocket runs
  // now (CLAUDE_BIN, CODEX_BIN or POCKET_AGY_CMD may pin one in here), any a process on this machine still runs from (a
  // conversation left open on an older CLI), any pinned() names (a path saved outside state.json: Inbox Watch's config,
  // an open conversation's CLI), any made in the last day, and all of them while an upgrade runs or when the processes or
  // the pinned paths cannot be read. Only folders named as this module names them, directly in cli-runtimes/, never a
  // symlink. Run after an upgrade and with the daily check; POCKET_CLI_PRUNE=0 turns it off.
  prune(){
    if(this.busy||this.state.job?.running)return {removed:[],kept:[],skipped:'an upgrade is running'};
    let live=this.running();if(typeof live!=='string')return {removed:[],kept:[],skipped:'the running processes could not be listed'};
    let named;try{named=this.pinned();}catch{}
    if(typeof named!=='string')return {removed:[],kept:[],skipped:'the saved CLI paths could not be read'};
    live+='\n'+named;
    // In use: the folder's path, followed by anything a folder name of ours cannot continue with (a separator, a space,
    // the end of a line: a process whose working folder is the installation itself reads back with nothing after it).
    const uses=dir=>{for(let i=live.indexOf(dir);i>=0;i=live.indexOf(dir,i+1)){const c=live[i+dir.length];if(c===undefined||!/[A-Za-z0-9-]/.test(c))return true;}return false;};
    const top=bin=>typeof bin==='string'&&bin.startsWith(this.root+path.sep)?bin.slice(this.root.length+1).split(path.sep)[0]:null;
    const keep=new Set();
    for(const row of Object.values(this.state.providers))if(plain(row))for(const t of [row.active,row.previous]){const d=top(t?.bin);if(d)keep.add(d);}
    for(const key of Object.keys(PROVIDERS))for(const bin of [this.bins[key],this.binary(key)]){const d=top(bin);if(d)keep.add(d);}
    const removed=[],kept=[];
    for(const e of fs.readdirSync(this.root,{withFileTypes:true})){
      if(!e.isDirectory()||!RUNTIME_DIR.test(e.name)||keep.has(e.name))continue;
      const dir=path.join(this.root,e.name);let real=dir,st;
      try{st=fs.lstatSync(dir);real=fs.realpathSync(dir);}catch{continue;}
      if(!st.isDirectory()||this.now()-st.mtimeMs<PRUNE_AGE||uses(dir)||uses(real)){kept.push(e.name);continue;}
      try{fs.rmSync(dir,{recursive:true});removed.push(e.name);}catch{kept.push(e.name);}
    }
    return {removed,kept};
  }
  tidy(){
    if(!this.enabled||!this.pruning)return;
    try{const r=this.prune();
      if(r.removed.length)this.log(`cli updates: removed ${r.removed.length} old CLI installation${r.removed.length===1?'':'s'} (${r.removed.join(', ')})`);
      if(r.skipped)this.log(`cli updates: old CLI installations were not looked at: ${r.skipped}`);
    }catch(e){this.log(`cli updates: old CLI installations could not be tidied: ${e.message}`);}
  }
  binary(key){return (this.overrides[key]?null:this.state.providers[key]?.active?.bin)||this.bins[key];}
  timezone(){try{const zone=this.zone()||Intl.DateTimeFormat().resolvedOptions().timeZone;localSlot(this.now(),zone);return zone;}catch{return 'UTC';}}
  async installed(key,bin=this.binary(key)){
    const scratch=key==='antigravity'?fs.mkdtempSync(path.join(this.root,'version-')):null;
    try{
      const out=await this.run(bin,['--version'],{timeout:10000,...(scratch?{cwd:scratch,env:{...cleanEnv(scratch),AGY_CLI_DISABLE_AUTO_UPDATE:'true'}}:{})});
      return version(out.match(/(?:^|\s)(\d+\.\d+\.\d+)(?:\s|$)/)?.[1]);
    }catch{return null;}
    finally{if(scratch)fs.rmSync(scratch,{recursive:true,force:true});}
  }
  // Like model discovery, the first Pocket check waits after startup, so short-lived (test) servers stay offline.
  pocketDue(){return this.pocketEnabled&&(this.started==null||this.now()-this.started>=this.pocketDelay);}
  // 1.181: whether two hours have passed since GitHub was last asked, whatever the answer was: a failed check waits its turn
  // too, so an unreachable GitHub is not asked every minute. A time ahead of the clock (the clock was set back) counts as due.
  pocketStale(){const r=plain(this.state.pocket)?this.state.pocket:{},at=Math.max(Number(r.triedAt)||0,Number(r.checkedAt)||0),age=this.now()-at;return age<0||age>=POCKET_EVERY;}
  // 1.181: the release check alone, between the daily ones. It runs no CLI and does not set `checking`, so it never makes a
  // press of Upgrade or Check now fail; the answer is merged into the state as it is when it arrives.
  async checkPocket(){
    if(!this.pocketEnabled||this.pocketChecking||this.checking)return;this.pocketChecking=true;
    try{
      let found;try{found={...await this.pocketRelease(),checkedAt:this.now(),error:null};}catch{found={error:POCKET_FAILED};}
      const next={...this.state,pocket:{...(plain(this.state.pocket)?this.state.pocket:{}),...found,triedAt:this.now()}};
      // The general "some checks failed" line goes when Pocket Code's was the only one that had failed.
      if(!found.error&&next.checkError&&!Object.values(next.providers).some(r=>r?.error))next.checkError=null;
      this.save(next);
    }finally{this.pocketChecking=false;}
  }
  cliActive(){return this.enabled&&Object.keys(PROVIDERS).some(k=>this.bins[k]&&!this.overrides[k]);}
  pocketSnapshot(){const r=plain(this.state.pocket)?this.state.pocket:{},installed=this.pocketVersion;
    return {key:'pocket',name:'Pocket Code',enabled:this.pocketEnabled,installed,latest:r.latest||null,available:this.pocketEnabled&&newer(r.latest,installed),
      notes:r.notes||`https://github.com/${this.pocketRepo}/releases`,guide:`https://github.com/${this.pocketRepo}/blob/main/docs/operations.md#upgrade-an-existing-installation`,error:r.error||null,checkedAt:r.checkedAt||null};}
  // github.com/<repo>/releases/latest redirects to the latest published release's tag page (drafts and
  // prereleases never qualify). Unlike api.github.com it has no 60-an-hour per-IP limit. Throws on anything unexpected.
  async pocketRelease(){
    const base=`https://github.com/${this.pocketRepo}/releases/`;
    const r=await this.fetcher(base+'latest',{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(15000),headers:{'user-agent':'pocket-code-update-check'}});
    const location=r.status>=300&&r.status<400?r.headers?.get?.('location')||'':'';
    const tag=location.startsWith(base+'tag/')?decodeURIComponent(location.slice(base.length+4).split(/[?#]/)[0]):'';
    const latest=version(tag.replace(/^v/,''));if(!latest)throw Error();
    return {latest,notes:base+'tag/'+encodeURIComponent(tag)};
  }
  snapshot(){return {enabled:this.enabled,pocket:this.pocketSnapshot(),timeZone:this.timezone(),hour:4,pocketHours:POCKET_EVERY/3600000,checking:this.checking,checkedAt:this.state.checkedAt||null,checkError:this.state.checkError||null,job:this.state.job?{...this.state.job,child:undefined}:null,
    providers:this.keys().map(key=>{
      const p=PROVIDERS[key],r=this.state.providers[key]||{},active=!this.overrides[key]&&r.active;
      const installed=active?.version||r.installed||null;
      return {key,name:p.name,installed,latest:r.latest||null,available:this.enabled&&newer(r.latest,installed),managed:!!active,
        canUpgrade:this.enabled&&!!this.bins[key]&&!this.overrides[key]&&['linux','darwin'].includes(process.platform)&&['x64','arm64'].includes(process.arch),
        error:r.error||null,checkedAt:r.checkedAt||null,
        notes:key==='codex'&&version(r.latest)?`https://github.com/openai/codex/releases/tag/rust-v${r.latest}`:p.notes,
        previous:r.previous?.version||null};
    })};}
  async tick(){if(this.busy||this.checking||!(this.cliActive()||this.pocketDue()))return;const {day,due}=localSlot(this.now(),this.timezone());if(!due||this.state.day===day){if(this.pocketDue()&&this.pocketStale())await this.checkPocket();return;}
    this.save({...this.state,pendingDay:day});await this.check();this.save({...this.state,day,pendingDay:null});this.tidy();}
  start(){if(!this.enabled&&!this.pocketEnabled)return;this.started=this.now();this.timer=setInterval(()=>this.tick().catch(()=>{}),60000);this.timer.unref();this.tick().catch(()=>{});}
  dispose(){clearInterval(this.timer);for(const child of this.children)signalGroup(child.pid,'SIGKILL');}
  async check(){if(!this.enabled&&!this.pocketEnabled)throw fail('CLI updates are disabled on this server.');if(this.checking||this.busy)throw fail('An update check or upgrade is already running.');this.checking=true;
    try{const providers=structuredClone(this.state.providers);let failed=false,pocket=plain(this.state.pocket)?{...this.state.pocket}:{};
      if(this.pocketEnabled){try{Object.assign(pocket,await this.pocketRelease(),{checkedAt:this.now(),error:null});}catch{failed=true;pocket.error=POCKET_FAILED;}pocket.triedAt=this.now();}
      for(const key of this.keys()){
        const row=providers[key]||{};providers[key]=row;if(!this.enabled||!this.bins[key])continue;
        row.installed=await this.installed(key);
        try{
          if(key==='antigravity'){
            const release=await agyRelease(this.fetcher);
            if(!version(release.version))throw Error();
            row.latest=release.version;row.sha512=release.sha512;
          }else{
            const r=await this.fetcher('https://registry.npmjs.org/'+encodeURIComponent(PROVIDERS[key].pkg)+'/latest',{signal:AbortSignal.timeout(15000),redirect:'error'});if(!r.ok)throw Error();const text=await r.text();if(text.length>1024*1024)throw Error();const data=JSON.parse(text);if(data.name!==PROVIDERS[key].pkg||!version(data.version))throw Error();row.latest=data.version;
          }
          row.checkedAt=this.now();row.error=null;
        }
        catch{failed=true;row.error='Could not check the publisher. Try Check now.';}
      }
      this.save({...this.state,providers,pocket,checkedAt:this.now(),checkError:failed?'Some release checks failed. Previously found updates are still shown.':null});return this.snapshot();
    }finally{this.checking=false;}
  }
  begin(selections,{rollback=false}={}){
    if(this.busy||this.checking)throw fail('An update check or upgrade is already running.');
    if(!this.enabled)throw fail('CLI updates are disabled on this server.');
    const count=this.keys().length;
    if(!Array.isArray(selections)||!selections.length||selections.length>count||new Set(selections.map(x=>x?.key)).size!==selections.length)
      throw fail(count===2?'Choose one or both CLIs.':'Choose one or more CLIs without duplicates.',400);
    // Requests select entries from the server's catalog. Only the catalog's provider and verified
    // version are used later to build installation and executable paths.
    const catalog=this.snapshot().providers;
    selections=selections.map(s=>{
      const p=catalog.find(p=>p.key===s?.key);
      const row=p && this.state.providers[p.key];
      const target=rollback?row?.previous?.version:row?.latest;
      if(!p?.canUpgrade||!version(target)||s.version!==target||(!rollback&&!newer(target,p.installed)))throw fail('The selected version is no longer available. Check again.');
      if(rollback&&!this.validTarget(row.previous))throw fail('The previous installation is unavailable.');
      return {key:p.key,version:target};
    });
    this.save({...this.state,job:{id:randomUUID(),running:true,phase:'queued',startedAt:this.now(),selections,rollback,results:[],error:null}});
    this.busy=true;this.task=this.upgrade(selections,rollback).finally(()=>{this.busy=false;this.tidy();});this.task.catch(()=>{});return this.snapshot();
  }
  phase(phase,extra={}){this.save({...this.state,job:{...this.state.job,phase,...extra}});}
  track(child){this.children.add(child);child.once('close',()=>this.children.delete(child));this.phase(this.state.job.phase,{child:{pid:child.pid,boot:BOOT_ID,start:startTime(child.pid)}});}
  async upgrade(selections,rollback){
    let staging=null;
    try{for(const {key,version:target} of selections){
      this.phase('installing',{provider:key,child:null});
      const row=this.state.providers[key],old=row.active||{version:row.installed,bin:this.bins[key],external:true};
      let candidate;
      if(rollback)candidate=row.previous;
      else if(key==='antigravity'){
        staging=fs.mkdtempSync(path.join(this.root,key+'-'+target+'-'));
        const bin=await installAgy({fetcher:this.fetcher,run:this.run,onChild:c=>this.track(c),dest:staging,target,checksum:row.sha512});
        candidate={version:target,bin};
        // The shell's agy can self-update independently. Freeze a private rollback copy.
        if(old.external){
          const backup=path.join(staging,'previous');
          fs.mkdirSync(backup,{mode:0o700});
          old.bin=path.join(backup,'agy');
          await fs.promises.copyFile(this.bins[key],old.bin,fs.constants.COPYFILE_FICLONE);
          fs.chmodSync(old.bin,0o700);
          delete old.external;
          if(await this.installed(key,old.bin)!==old.version)throw Error('Antigravity changed during the upgrade. Check again.');
        }
      }else {
        const dest=path.join(this.root,key+'-'+target+'-'+randomUUID());fs.mkdirSync(dest,{mode:0o700});
        await this.run('npm',['install','--prefix',dest,'--registry=https://registry.npmjs.org','--ignore-scripts','--no-audit','--no-fund','--package-lock=false','--save-exact',PROVIDERS[key].pkg+'@'+target],{cwd:dest,timeout:5*60000,onChild:c=>this.track(c)});
        if(key==='claude'){
          const hook=path.join(dest,'node_modules',PROVIDERS[key].pkg,'install.cjs');
          if(fs.existsSync(hook))await this.run(process.execPath,[hook],{cwd:path.dirname(hook),timeout:120000,onChild:c=>this.track(c)});
        }
        candidate={version:target,bin:path.join(dest,'node_modules','.bin',key)};
      }
      this.phase('testing',{child:null});
      const scratch=fs.mkdtempSync(path.join(this.root,'probe-'));
      let got;try{const env={...cleanEnv(scratch),CODEX_HOME:path.join(scratch,'codex'),CLAUDE_CONFIG_DIR:path.join(scratch,'claude')};fs.mkdirSync(env.CODEX_HOME,{recursive:true});fs.mkdirSync(env.CLAUDE_CONFIG_DIR,{recursive:true});got=await this.test(key,candidate.bin,{cwd:scratch,env,onChild:c=>this.track(c)});}finally{fs.rmSync(scratch,{recursive:true,force:true});}
      if(got!==target)throw new Error('The downloaded CLI did not match the version you approved.');
      // One atomic record publishes the tested path and retains the prior managed installation.
      const next={...this.state,providers:{...this.state.providers,[key]:{...row,active:candidate,previous:old,installed:target}},job:{...this.state.job,phase:'activated',child:null,results:[...this.state.job.results,{key,version:target}]}};
      this.save(next);staging=null;this.onActivate(key,candidate.bin);
    }
    this.phase('complete',{running:false,finishedAt:this.now(),child:null});
    // If even failure persistence fails, show an ephemeral error; selected binaries
    // still match the last committed record. Restart recovers its interrupted job.
    }catch(e){if(staging)await fs.promises.rm(staging,{recursive:true,force:true}).catch(()=>{});const job={...this.state.job,running:false,phase:'failed',finishedAt:this.now(),child:null,error:e.message};try{this.save({...this.state,job});}catch{this.state={...this.state,job:{...job,error:'Could not save update progress. Check the selected versions before retrying.'}};}}
  }
}
