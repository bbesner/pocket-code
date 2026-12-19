// 1.30 documents: the store's rules, the routes (private raw, public files, share links, keep from results, import),
// the agent instruction following the setting, and the CLI. Fake CLI only; scratch folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {createHmac,randomUUID} from 'node:crypto';
import {linkKeyFrom,DocumentStore,safeName,titleFor,kindOf,LIMITS,versionOf} from '../documents.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const repo=path.resolve(import.meta.dirname,'..');
const cleanEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(POCKET|VAPID|CODEX)_/.test(k)));
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'pocket-documents-'));
const S1='11111111-1111-4111-8111-111111111111';

test('documents: names, kinds and titles',()=>{
  assert.equal(safeName('/x/y/Stock report (Oct).html'),'Stock_report_Oct_.html');assert.equal(safeName('../../etc/passwd'),null);assert.equal(safeName('.hidden.html'),'hidden.html');assert.equal(safeName('notes.exe'),null);
  assert.equal(kindOf('a.PDF'),'pdf');assert.equal(kindOf('a.csv'),'table');assert.equal(kindOf('a.xlsx'),'office');assert.equal(kindOf('a.sh'),null);
  assert.equal(titleFor('r.html','<html><head><title> Inventory &amp; stock \n review </title>'),'Inventory & stock review');
  assert.equal(titleFor('r.html','<title>Escaping &amp;lt;b&amp;gt; &amp; &lt;i&gt;</title>'),'Escaping &lt;b&gt; & <i>','each entity is decoded once (CodeQL js/double-escaping)');
  assert.equal(titleFor('r.md','intro\n\n## The *plan*\n'),'The plan');assert.equal(titleFor('stock_report-2026.pdf',''),'stock report 2026');
});

test('DocumentStore: adopt, add, share, revoke, trash, restore, purge and import',()=>{
  const dir=tmp(),docsDir=path.join(dir,'documents');let clock=Date.parse('2026-10-09T12:00:00Z');
  fs.mkdirSync(docsDir,{recursive:true});fs.writeFileSync(path.join(docsDir,'dropped.html'),'<title>Dropped report</title><script>alert(1)</script>');fs.writeFileSync(path.join(docsDir,'.secret.html'),'x');fs.writeFileSync(path.join(docsDir,'notes.exe'),'x');
  const s=new DocumentStore(docsDir,path.join(dir,'documents.json'),{now:()=>clock});
  const list=s.list();assert.deepEqual(list.map(d=>[d.file,d.title,d.visibility,d.addedBy,d.inline]),[['dropped.html','Dropped report','private','folder',true]],'files in the folder are adopted private; dot-files and unknown kinds are not');
  const src=path.join(dir,'Weekly summary.md');fs.writeFileSync(src,'# Weekly summary\n\ntext');
  const a=s.addFromPath(src,{project:'warehouse-stock-report',session:S1,addedBy:'cli'});
  assert.equal(a.file,'Weekly_summary.md');assert.equal(a.title,'Weekly summary');assert.equal(a.project,'warehouse-stock-report');assert.equal(a.session,S1);assert.equal(a.url,null);assert.equal(a.share,null);
  assert.ok(fs.existsSync(path.join(docsDir,'Weekly_summary.md')));assert.equal((fs.statSync(path.join(docsDir,'Weekly_summary.md')).mode&0o777),0o600);
  const b=s.addFromPath(src,{addedBy:'cli'});assert.equal(b.file,'Weekly_summary-2.md','a name clash gets a suffix');
  assert.throws(()=>s.addFromPath(path.join(dir,'nope.md')),/ENOENT/);assert.throws(()=>s.addFromBuffer('run.sh',Buffer.from('x')),/cannot be kept/);assert.throws(()=>s.addFromBuffer('a.txt',Buffer.alloc(0)),/empty/);
  const up=s.addFromBuffer('photo.PNG',Buffer.from([1,2,3]),{addedBy:'ui'});assert.equal(up.kind,'image');assert.equal(up.size,3);
  const shared=s.update(a.id,{visibility:'link'});assert.match(shared.token,/^[A-Za-z0-9_-]{40,}$/);assert.deepEqual(shared.share,{expiresAt:null},'1.118 (PC-05): the address is in this answer only');assert.equal(s.resolveShare(shared.token).id,a.id);
  assert.equal(s.resolveShare('short'),null);assert.equal(s.resolveShare(shared.token+'x'),null);
  const again=s.update(a.id,{action:'reshare'});assert.notEqual(again.token,shared.token);assert.equal(s.resolveShare(shared.token),null,'reshare revokes the old link');assert.equal(s.resolveShare(again.token).id,a.id);
  s.update(a.id,{expiresAt:'2026-10-10T12:00:00Z'});assert.equal(s.resolveShare(again.token).id,a.id);clock=Date.parse('2026-10-10T12:00:01Z');assert.equal(s.resolveShare(again.token),null,'expired');clock=Date.parse('2026-10-09T13:00:00Z');
  const pub=s.update(a.id,{visibility:'public'});assert.equal(pub.share,null);assert.equal(pub.url,'/files/Weekly_summary.md');assert.equal(s.resolveShare(again.token),null,'leaving link revokes it');assert.equal(s.resolvePublic('Weekly_summary.md').id,a.id);assert.equal(s.resolvePublic('Weekly_summary-2.md'),null);
  assert.throws(()=>s.update(a.id,{visibility:'staff'}),/private, link or public/);assert.throws(()=>s.update(a.id,{title:' '}),/title/);assert.throws(()=>s.update('nope',{title:'x'}),e=>e.status===404);
  assert.equal(s.update(a.id,{title:'Week 41',project:''}).project,null);
  const t=s.trash(a.id);assert.ok(t.trashedAt);assert.equal(t.visibility,'private');assert.equal(s.resolvePublic('Weekly_summary.md'),null,'trashed documents are reachable by nobody');
  assert.ok(fs.existsSync(path.join(docsDir,'.trash',a.id+'-Weekly_summary.md')));assert.equal(s.list().some(d=>d.id===a.id),false);assert.equal(s.list({trashed:true})[0].id,a.id);
  assert.throws(()=>s.update(a.id,{title:'x'}),e=>e.status===409);
  assert.equal(s.purge(Date.parse('2026-10-20T00:00:00Z')).length,0,'inside the 30 days');
  const r=s.restore(a.id);assert.equal(r.trashedAt,null);assert.equal(r.file,'Weekly_summary.md');assert.ok(fs.existsSync(path.join(docsDir,'Weekly_summary.md')));
  s.trash(b.id);assert.deepEqual(s.purge(Date.parse('2026-11-10T00:00:00Z')),[b.id]);assert.equal(fs.existsSync(path.join(docsDir,'.trash',b.id+'-Weekly_summary-2.md')),false);
  const reloaded=new DocumentStore(docsDir,path.join(dir,'documents.json'),{now:()=>clock});assert.equal(reloaded.documents.length,3);assert.equal(reloaded.get(a.id).title,'Week 41');
  // import of an older dashboard's metadata: public stays public, staff becomes a link, private stays private; unknown names are reported
  fs.writeFileSync(path.join(docsDir,'pub.html'),'<title>Public one</title>');fs.writeFileSync(path.join(docsDir,'staff.pdf'),'%PDF');fs.writeFileSync(path.join(docsDir,'priv.png'),'x');fs.writeFileSync(path.join(docsDir,'extra.md'),'# Extra');
  const imp=reloaded.importMeta({'pub.html':{visibility:'public',updated:'2026-09-01T00:00:00Z'},'staff.pdf':{visibility:'private',access:'staff'},'priv.png':{visibility:'private',access:null},'gone.html':{visibility:'public'},'dropped.html':{visibility:'public'}});
  assert.deepEqual(imp.counts,{public:1,link:1,private:1,skipped:1});assert.deepEqual(imp.missing,['gone.html']);assert.equal(imp.links.length,1);assert.equal(imp.links[0].file,'staff.pdf');{const tok=imp.links[0].url.slice('/share/'.length);assert.equal(reloaded.resolveShare(tok).file,'staff.pdf');assert.equal(fs.readFileSync(path.join(dir,'documents.json'),'utf8').includes(tok),false,'1.118 (PC-05): an import hands its link out once and stores only the hash');}assert.equal(imp.adopted,1,'extra.md adopted from the folder');
  assert.equal(reloaded.resolvePublic('pub.html').title,'Public one');assert.equal(reloaded.resolvePublic('pub.html').added,'2026-09-01T00:00:00Z');
  assert.equal(reloaded.get('x'===1?'':reloaded.documents.find(d=>d.file==='dropped.html').id).visibility,'private','already-known files are left alone');
  assert.throws(()=>reloaded.importMeta([]),/metadata/);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('DocumentStore Copy link: a store with a link key keeps a link sealed and hands it to shareLink; without one, or for an older link, it does not',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pc-doclink-')),docsDir=path.join(dir,'documents'),meta=path.join(dir,'documents.json'),key=linkKeyFrom('secret-one');
  try{
    const plain=new DocumentStore(docsDir,meta);const old=plain.addFromBuffer('old.md',Buffer.from('# Old'),{visibility:'link'});
    assert.deepEqual(old.share,{expiresAt:null});assert.throws(()=>plain.shareLink(old.id),e=>e.status===404&&e.code==='link_not_kept');
    const s=new DocumentStore(docsDir,meta,{linkKey:key});
    assert.deepEqual(s.list().find(d=>d.id===old.id).share,{expiresAt:null},'a link made before links were kept is not kept');assert.throws(()=>s.shareLink(old.id),e=>e.code==='link_not_kept');assert.equal(s.resolveShare(old.token).id,old.id,'and still works');
    const a=s.addFromBuffer('a.md',Buffer.from('# A'));assert.throws(()=>s.shareLink(a.id),e=>e.status===409);assert.throws(()=>s.shareLink('nope'),e=>e.status===404);
    const sh=s.update(a.id,{visibility:'link'});assert.deepEqual(sh.share,{expiresAt:null,kept:true});assert.equal('shareSealed' in sh,false);assert.equal(s.shareLink(a.id).token,sh.token);
    const disk=()=>fs.readFileSync(meta,'utf8');assert.equal(disk().includes(sh.token),false,'the token is sealed on disk');assert.match(disk(),/shareSealed/);
    assert.equal(new DocumentStore(docsDir,meta,{linkKey:key}).shareLink(a.id).token,sh.token,'kept across a restart');
    const other=new DocumentStore(docsDir,meta,{linkKey:linkKeyFrom('secret-two')});assert.throws(()=>other.shareLink(a.id),e=>e.code==='link_not_kept','another secret does not open it');assert.deepEqual(other.list().find(d=>d.id===a.id).share,{expiresAt:null});assert.equal(other.resolveShare(sh.token).id,a.id);
    // A seal moved to another record does not open there.
    const b=s.addFromBuffer('b.md',Buffer.from('# B'),{visibility:'link'});s.documents.find(r=>r.id===b.id).shareSealed=s.documents.find(r=>r.id===a.id).shareSealed;assert.throws(()=>s.shareLink(b.id),e=>e.code==='link_not_kept');
    const again=s.update(a.id,{action:'reshare'});assert.notEqual(again.token,sh.token);assert.equal(s.shareLink(a.id).token,again.token,'a new link replaces the kept one');
    s.update(a.id,{expiresAt:'2020-01-01T00:00:00Z'});assert.equal(s.resolveShare(again.token),null);assert.equal(s.shareLink(a.id).token,again.token,'an expired link can still be read by the owner');
    s.update(a.id,{visibility:'public'});assert.throws(()=>s.shareLink(a.id),e=>e.status===409);assert.equal(disk().includes('"id": "'+a.id+'"')&&'shareSealed' in s.documents.find(r=>r.id===a.id),false,'leaving link drops the sealed token');
    s.update(a.id,{visibility:'link'});s.trash(a.id);assert.equal('shareSealed' in s.documents.find(r=>r.id===a.id),false,'so does the trash');s.restore(a.id);assert.throws(()=>s.shareLink(a.id),e=>e.status===409);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('DocumentStore 1.45: bulk trash and restore, Delete forever, Empty trash, and thumbnails go with their files',()=>{
  const dir=tmp(),docsDir=path.join(dir,'documents'),thumbs=path.join(docsDir,'.thumbs');let clock=Date.parse('2026-10-13T12:00:00Z');
  const s=new DocumentStore(docsDir,path.join(dir,'documents.json'),{now:()=>clock});
  const [a,b,c]=['a.md','b.md','c.md'].map(n=>s.addFromBuffer(n,Buffer.from('# '+n)));
  fs.mkdirSync(thumbs,{recursive:true});for(const d of [a,b,c])fs.writeFileSync(path.join(thumbs,`${d.id}-9-1.jpg`),'x');
  fs.writeFileSync(path.join(thumbs,'0123456789ab-1-1.jpg'),'orphan');fs.writeFileSync(path.join(thumbs,'notes.txt'),'not a thumbnail');
  assert.throws(()=>s.bulk('shred',[a.id]),/trash, restore or delete/);assert.throws(()=>s.bulk('trash',[]),/Choose/);assert.throws(()=>s.bulk('trash','x'),/Choose/);
  let r=s.bulk('trash',[a.id,b.id,a.id,'nope']);
  assert.deepEqual(r.done.map(d=>d.id).sort(),[a.id,b.id].sort());assert.deepEqual(r.failed,[{id:'nope',error:'That file does not exist.'}]);
  assert.ok(r.done.every(d=>d.trashedAt));assert.equal(s.list({trashed:true}).length,2);
  assert.equal(new DocumentStore(docsDir,path.join(dir,'documents.json')).documents.filter(d=>d.trashedAt).length,2,'one save covers the batch');
  assert.throws(()=>s.destroy(c.id),e=>e.status===409,'only a file in the trash can be deleted');
  r=s.bulk('delete',[a.id,c.id]);assert.deepEqual(r.done,[{id:a.id,file:'a.md',deleted:true}]);assert.equal(r.failed[0].id,c.id);
  assert.equal(fs.existsSync(path.join(docsDir,'.trash',a.id+'-a.md')),false,'the file is gone at once');assert.throws(()=>s.get(a.id),/does not exist/);
  assert.deepEqual(fs.readdirSync(thumbs).sort(),[`${b.id}-9-1.jpg`,`${c.id}-9-1.jpg`,'0123456789ab-1-1.jpg','notes.txt'].sort(),'its thumbnail went; others stay, a leftover too (1.145.1)');
  r=s.bulk('restore',[b.id]);assert.equal(r.done[0].trashedAt,null);assert.ok(fs.existsSync(path.join(docsDir,'b.md')));
  s.bulk('trash',[b.id,c.id]);r=s.emptyTrash();assert.deepEqual(r.done.sort(),[b.id,c.id].sort());assert.deepEqual(r.failed,[]);
  assert.equal(s.documents.length,0);assert.deepEqual(fs.readdirSync(path.join(docsDir,'.trash')),[]);assert.deepEqual(fs.readdirSync(thumbs).sort(),['0123456789ab-1-1.jpg','notes.txt']);
  assert.deepEqual(s.emptyTrash(),{done:[],failed:[]});
  assert.equal(s.list().length,0,'deleted files are not adopted back from the folder');
  // The 30-day purge also takes thumbnails. 1.145.1: a purge with nothing due removes nothing, leftovers included.
  const d=s.addFromBuffer('d.md',Buffer.from('# d'));fs.writeFileSync(path.join(thumbs,`${d.id}-3-1.jpg`),'x');fs.writeFileSync(path.join(thumbs,'ba9876543210-1-1.png'),'orphan');
  assert.deepEqual(s.purge(),[]);assert.deepEqual(fs.readdirSync(thumbs).sort(),[`${d.id}-3-1.jpg`,'0123456789ab-1-1.jpg','ba9876543210-1-1.png','notes.txt'].sort());
  s.trash(d.id);assert.deepEqual(s.purge(clock+31*86400000),[d.id]);assert.deepEqual(fs.readdirSync(thumbs).sort(),['0123456789ab-1-1.jpg','ba9876543210-1-1.png','notes.txt']);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('DocumentStore 1.145.1: a deletion takes only its own thumbnails; a second store on the same folder never removes the owner\'s',()=>{
  const dir=tmp(),docsDir=path.join(dir,'documents'),thumbs=path.join(docsDir,'.thumbs');let clock=Date.parse('2026-12-02T23:00:00Z');
  try{
    const pics=()=>fs.readdirSync(thumbs).sort();
    const owner=new DocumentStore(docsDir,path.join(dir,'live','documents.json'),{now:()=>clock});
    const [a,b,c]=['a.md','b.md','c.md'].map(n=>owner.addFromBuffer(n,Buffer.from('# '+n)));
    fs.mkdirSync(thumbs,{recursive:true});for(const d of [a,b,c])fs.writeFileSync(path.join(thumbs,`${d.id}-9-1.jpg`),'x');
    fs.writeFileSync(path.join(thumbs,`${a.id}-9-2.png`),'x');
    const mine=[`${a.id}-9-1.jpg`,`${a.id}-9-2.png`,`${b.id}-9-1.jpg`,`${c.id}-9-1.jpg`].sort();
    // The incident: a server with its own (empty) data folder and the live documents folder, purging a minute after start.
    const stray=new DocumentStore(docsDir,path.join(dir,'probe','documents.json'),{now:()=>clock});
    assert.equal(stray.documents.length,0);assert.deepEqual(stray.purge(clock+40*86400000),[]);
    assert.deepEqual(pics(),mine,'an empty store removes nothing');
    // A listing adopts the owner's files under new ids, and it makes pictures for them; still nothing of the owner's goes.
    assert.equal(stray.list().length,3);assert.ok(stray.documents.every(r=>![a.id,b.id,c.id].includes(r.id)));
    const adopted=stray.documents.map(r=>`${r.id}-9-1.jpg`);for(const n of adopted)fs.writeFileSync(path.join(thumbs,n),'x');
    assert.deepEqual(stray.purge(),[]);assert.deepEqual(pics(),[...mine,...adopted].sort(),'more pictures of its own than the owner has: still nothing of the owner\'s goes');
    assert.deepEqual(owner.purge(),[]);assert.deepEqual(pics(),[...mine,...adopted].sort(),'nor does the owner remove the stray\'s');
    // Each store's deletion takes only that file's pictures.
    const sd=stray.documents[0];stray.trash(sd.id);stray.destroy(sd.id);assert.deepEqual(pics(),[...mine,...adopted.slice(1)].sort());
    owner.trash(a.id);owner.destroy(a.id);assert.deepEqual(pics(),[`${b.id}-9-1.jpg`,`${c.id}-9-1.jpg`,...adopted.slice(1)].sort(),'both of a\'s pictures went at once');
    // Only thumbnail names are touched: other names that start with the id stay.
    for(const n of [`${b.id}-notes.txt`,`${b.id}-9-1.webp`,`${b.id}-x-1.jpg`,`${b.id.toUpperCase()}-9-1.jpg`])fs.writeFileSync(path.join(thumbs,n),'x');
    owner.bulk('trash',[b.id]);assert.deepEqual(owner.bulk('delete',[b.id]).done,[{id:b.id,file:'b.md',deleted:true}]);
    const left=pics();assert.equal(left.includes(`${b.id}-9-1.jpg`),false);
    for(const n of [`${b.id}-notes.txt`,`${b.id}-9-1.webp`,`${b.id}-x-1.jpg`,`${b.id.toUpperCase()}-9-1.jpg`])assert.ok(left.includes(n),n+' is not a thumbnail name and stays');
    // Empty trash and the 30-day purge take their files' pictures too; a file that cannot be deleted keeps its record and its pictures.
    owner.trash(c.id);assert.deepEqual(owner.purge(clock+31*86400000),[c.id]);assert.equal(pics().includes(`${c.id}-9-1.jpg`),false);
    const e=owner.addFromBuffer('e.md',Buffer.from('# e'));fs.writeFileSync(path.join(thumbs,`${e.id}-4-1.jpg`),'x');owner.trash(e.id);
    const held=path.join(docsDir,'.trash',e.id+'-e.md');fs.rmSync(held);fs.mkdirSync(held);fs.writeFileSync(path.join(held,'x'),'x'); // unlink fails: EISDIR/EPERM
    const r=owner.emptyTrash();assert.deepEqual(r.done,[]);assert.equal(r.failed[0].id,e.id);
    assert.ok(pics().includes(`${e.id}-4-1.jpg`),'its picture stays with its record');assert.ok(owner.get(e.id));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('HTTP: documents are off until Settings turns them on; raw is sandboxed; public and share paths serve only what they should; keep, import, the agent line and the CLI',async t=>{
  const dir=tmp();let port=19033; // its own port: 19011 is checkback-routes', and both can run at once in one CI shard
  const secret=randomUUID(),exp=Date.now()+3600000;
  const cookie=exp+'.'+createHmac('sha256',secret).update(String(exp)).digest('hex');
  const headers={'content-type':'application/json',cookie:'pc_auth='+cookie};
  const docsDir=path.join(dir,'docs');fs.mkdirSync(docsDir,{recursive:true});fs.mkdirSync(path.join(dir,'sessions','test-workspace'),{recursive:true});fs.mkdirSync(path.join(dir,'data'),{recursive:true});
  fs.writeFileSync(path.join(docsDir,'dashboard.html'),'<!doctype html><title>Ops dashboard</title><script>document.title="ran"</script><p>hi</p>');
  fs.writeFileSync(path.join(dir,'data','projects.json'),JSON.stringify({version:1,projects:[{id:'warehouse-stock-report',name:'Warehouse stock report'}]})); // 1.81: a file links only to a project that exists
  let child,logs='';
  // Another test's server can hold the port and answer /api/health. Only this server takes the token it wrote in this data dir.
  const ours=async()=>{try{const t=fs.readFileSync(path.join(dir,'data','cli-token'),'utf8').trim();const r=await fetch(`http://127.0.0.1:${port}/api/documents`,{headers:{authorization:'Bearer '+t}});return r.status!==401&&r.status!==403;}catch{return false}};
  const start=async()=>{
   child=spawn(process.execPath,['server.mjs'],{cwd:repo,env:{...cleanEnv(),POCKET_SKILLS:'0',PORT:String(port),POCKET_ENV_FILE:'',POCKET_AUTO_TITLES:'0',POCKET_PASSWORD:'test-only',POCKET_SECRET:secret,POCKET_CODEX:'0',POCKET_VOICE:'off',POCKET_MEMSTEM:'0',POCKET_SESSION_ROOT:path.join(dir,'sessions'),POCKET_DATA_DIR:path.join(dir,'data'),POCKET_DOCUMENTS_DIR:docsDir,POCKET_TEST_CALLS:path.join(dir,'calls'),CLAUDE_BIN:path.join(repo,'test/fake-claude.mjs')},stdio:['ignore','pipe','pipe']});
   child.stdout.on('data',b=>{logs+=b});child.stderr.on('data',b=>{logs+=b});
   for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{const r=await fetch(`http://127.0.0.1:${port}/api/health`);if(r.ok&&await ours())return;}catch{} await sleep(30)}
   if(child.exitCode!==null&&/EADDRINUSE/.test(logs)&&(start.tries=(start.tries||0)+1)<4){port+=41;logs='';return start();}
   throw Error('Test server failed: '+logs);
  };
  const stop=async()=>{if(child&&child.exitCode===null){const exit=new Promise(r=>child.once('exit',r));child.kill();await exit;}};
  t.after(async()=>{await stop();try{for(const line of fs.readFileSync(path.join(dir,'calls'),'utf8').trim().split('\n')){const pid=JSON.parse(line).pid;if(pid)try{process.kill(pid,'SIGKILL');}catch{}}}catch{}await sleep(50);fs.rmSync(dir,{recursive:true,force:true,maxRetries:30,retryDelay:100});});
  const base=()=>`http://127.0.0.1:${port}`;
  const call=async(p,body,h=headers,method)=>{const r=await fetch(base()+p,{method:method||(body?'POST':'GET'),headers:h,body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json().catch(()=>({})),headers:r.headers};};
  const raw=async(p,h={})=>{const r=await fetch(base()+p,{headers:h});return {status:r.status,text:await r.text(),headers:r.headers};};
  await start();
  const token=fs.readFileSync(path.join(dir,'data','cli-token'),'utf8').trim(),bearer={'content-type':'application/json',authorization:'Bearer '+token};
  const calls=()=>fs.existsSync(path.join(dir,'calls'))?fs.readFileSync(path.join(dir,'calls'),'utf8').trim().split('\n').map(JSON.parse):[];
  assert.equal((await call('/api/documents')).body.code,'documents_off');assert.equal((await raw('/files/dashboard.html')).status,404,'nothing public while off');
  assert.equal((await call('/api/new',{cwd:repo,text:'Before',provider:'claude',clientMessageId:randomUUID()})).status,202);for(let i=0;i<50&&calls().length<1;i++)await sleep(50);
  assert.equal(calls().at(-1).documents,false);
  assert.equal((await call('/api/settings',{documents:true})).body.documents,true);assert.deepEqual((await call('/api/me')).body.features,{projects:false,documents:true,tasks:false,inbox:false,coordination:false,vault:false,assistantMode:false,assistantLocked:false,handoffAt:200000,markAllReviewed:true,automation:true,checkbacks:false,jobs:false,bridge:false,track:false});
  assert.equal((await call('/api/new',{cwd:repo,text:'After',provider:'claude',clientMessageId:randomUUID()})).status,202);for(let i=0;i<50&&calls().length<2;i++)await sleep(50);
  assert.equal(calls().at(-1).documents,true,'agents are told how to keep documents once the feature is on');
  let lib=await call('/api/documents');assert.equal(lib.status,200);assert.deepEqual(lib.body.documents.map(d=>[d.file,d.title,d.addedBy]),[['dashboard.html','Ops dashboard','folder']],'the folder was adopted');
  const dash=lib.body.documents[0];
  // Private raw: login required, inline, sandboxed, never cached.
  assert.equal((await raw('/api/documents/'+dash.id+'/raw')).status,401);
  const r1=await raw('/api/documents/'+dash.id+'/raw',{cookie:'pc_auth='+cookie});
  assert.equal(r1.status,200);assert.match(r1.headers.get('content-type'),/^text\/html/);assert.match(r1.headers.get('content-security-policy'),/^sandbox allow-scripts allow-popups allow-downloads allow-forms; frame-ancestors 'self'$/);
  assert.equal(r1.headers.get('cache-control'),'private, no-store');assert.equal(r1.headers.get('x-content-type-options'),'nosniff');assert.match(r1.headers.get('content-disposition'),/^inline; filename\*=UTF-8''dashboard\.html$/);assert.match(r1.text,/Ops dashboard/);
  const r1d=await raw('/api/documents/'+dash.id+'/raw?download=1',{cookie:'pc_auth='+cookie});assert.match(r1d.headers.get('content-disposition'),/^attachment/);
  // Upload from the UI.
  const up=await fetch(base()+'/api/documents',{method:'POST',headers:{cookie:'pc_auth='+cookie,'x-filename':'Count sheet.csv','x-project':'warehouse-stock-report','content-type':'application/octet-stream'},body:'a,b\n1,2\n'});
  const sheet=await up.json();assert.equal(up.status,200);assert.equal(sheet.file,'Count_sheet.csv');assert.equal(sheet.kind,'table');assert.equal(sheet.project,'warehouse-stock-report');assert.equal(sheet.addedBy,'ui');
  assert.equal((await fetch(base()+'/api/documents',{method:'POST',headers:{cookie:'pc_auth='+cookie,'x-filename':'virus.exe'},body:'x'})).status,400);
  // The CLI's add: a real file under the home directory, outside dot-directories; the token works here and nowhere else.
  const home=os.homedir(),srcDir=fs.mkdtempSync(path.join(home,'.pocket-doc-test-')),okDir=fs.mkdtempSync(path.join(home,'pocket-doc-test-'));
  t.after(()=>{fs.rmSync(srcDir,{recursive:true,force:true});fs.rmSync(okDir,{recursive:true,force:true});});
  fs.writeFileSync(path.join(srcDir,'hidden.md'),'# no');fs.writeFileSync(path.join(okDir,'report.md'),'# Quarterly report\n\nnumbers');
  assert.equal((await call('/api/documents/add',{path:path.join(srcDir,'hidden.md')},bearer)).status,403,'hidden directories are refused');
  assert.equal((await call('/api/documents/add',{path:'relative.md'},bearer)).status,400);assert.equal((await call('/api/documents/add',{path:path.join(okDir,'missing.md')},bearer)).status,404);
  // 1.118 (PC-04): an agent's link waits for the owner's Allow; the agent then collects the address once.
  const asked=await call('/api/documents/add',{path:path.join(okDir,'report.md'),session:S1,visibility:'link'},bearer);
  assert.equal(asked.status,202);assert.equal(asked.body.pending,true);assert.equal(asked.body.document.visibility,'private');
  assert.equal((await call('/api/documents/requests/'+asked.body.request+'/answer',{decision:'allow'})).status,200);
  const added=await call('/api/documents/requests/'+asked.body.request+'/wait',{},bearer);
  assert.equal(added.status,200);assert.equal(added.body.addedBy,'cli');assert.equal(added.body.title,'Quarterly report');assert.match(added.body.token,/^[A-Za-z0-9_-]{40,}$/);assert.equal(added.body.session,S1);
  assert.equal((await call('/api/documents',null,{...bearer,'cf-connecting-ip':'203.0.113.5'})).status,401,'the token is refused through the tunnel');
  // Share and public paths: no login; the right file and nothing else; strict headers; revocation.
  const sh=await raw('/share/'+added.body.token);assert.equal(sh.status,200);assert.match(sh.text,/Quarterly report/);assert.match(sh.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.equal(sh.headers.get('x-robots-tag'),'noindex, nofollow, noarchive, nosnippet');
  assert.equal((await raw('/share/'+added.body.token.slice(0,-1)+(added.body.token.endsWith('A')?'B':'A'))).status,404,'a token with one character changed is refused');assert.equal((await raw('/files/report.md')).status,404,'a link document is not public');
  assert.equal((await raw('/files/dashboard.html')).status,404,'private is private');
  const pub=await call('/api/documents/'+dash.id,{visibility:'public'});assert.equal(pub.body.url,'/files/dashboard.html');
  const pf=await raw('/files/dashboard.html');assert.equal(pf.status,200);assert.match(pf.headers.get('content-security-policy'),/^sandbox allow-scripts[^;]*; frame-ancestors 'none'$/);assert.match(pf.text,/<script>/,'the document is sent as itself');
  assert.equal((await raw('/files/../server.mjs')).status,404);assert.equal((await raw('/files/.trash')).status,404);
  // 1.124.6: a video opened by its own address plays in the browser's media document, whose player loads the same address
  // again as media. Its policy allows that load and nothing more; every other kind keeps the policy it had.
  const clip=await fetch(base()+'/api/documents',{method:'POST',headers:{cookie:'pc_auth='+cookie,'x-filename':'clip.mp4','content-type':'application/octet-stream'},body:'not a real video'}).then(r=>r.json());
  assert.equal(clip.kind,'video');
  const clipRaw=await raw('/api/documents/'+clip.id+'/raw',{cookie:'pc_auth='+cookie});
  assert.equal(clipRaw.headers.get('content-type'),'video/mp4');assert.equal(clipRaw.headers.get('content-security-policy'),"default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; frame-ancestors 'self'");
  assert.equal((await call('/api/documents/'+clip.id,{visibility:'public'})).body.url,'/files/clip.mp4');
  assert.equal((await raw('/files/clip.mp4')).headers.get('content-security-policy'),"default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; frame-ancestors 'none'",'a public video');
  const clipLink=await call('/api/documents/'+clip.id,{visibility:'link'});
  assert.equal((await raw('/share/'+clipLink.body.token)).headers.get('content-security-policy'),"default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; frame-ancestors 'none'",'a video shared by link');
  assert.equal((await raw('/api/documents/'+sheet.id+'/raw',{cookie:'pc_auth='+cookie})).headers.get('content-security-policy'),"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",'a file that is not media has no media-src');
  assert.equal((await call('/api/documents/bulk',{action:'trash',ids:[clip.id]})).body.done.length,1);assert.deepEqual((await call('/api/documents/bulk',{action:'delete',ids:[clip.id]})).body.done.map(d=>d.id),[clip.id]);
  // 1.76.3: the stored copy replaced by a symlink (anything running as the daemon's user can do it) serves nothing, to nobody: not the link's target.
  const stored=path.join(docsDir,'dashboard.html'),storedBytes=fs.readFileSync(stored);fs.rmSync(stored);fs.symlinkSync(path.join(repo,'server.mjs'),stored);
  const viaLink=await raw('/files/dashboard.html');assert.equal(viaLink.status,404,'a public link does not follow a link out of the library');assert.doesNotMatch(viaLink.text,/import /);
  assert.equal((await raw('/api/documents/'+dash.id+'/raw',headers)).status,404,'nor does the signed-in viewer');
  fs.rmSync(stored);fs.writeFileSync(stored,storedBytes);assert.equal((await raw('/files/dashboard.html')).status,200,'the real file is served again');
  // Copy link: the owner reads an open link's address again; the CLI token never does; the token is not in a listing or on disk.
  {const id=added.body.id,lp='/api/documents/'+id+'/link';assert.equal(added.body.share.kept,true);
   const got=await call(lp,{});assert.equal(got.status,200);assert.equal(got.body.token,added.body.token);
   assert.equal((await call(lp,{},bearer)).status,401,'the CLI token cannot read a link');assert.equal((await call(lp,{},{...headers,origin:'https://elsewhere.example'})).status,403,'nor another site');
   const listed=JSON.stringify((await call('/api/documents')).body);assert.equal(listed.includes(added.body.token),false);assert.equal(listed.includes('shareSealed'),false);
   assert.equal(fs.readFileSync(path.join(dir,'data','documents.json'),'utf8').includes(added.body.token),false,'sealed on disk');}
  const rev=await call('/api/documents/'+added.body.id,{visibility:'private'});assert.equal(rev.body.share,null);assert.equal((await call('/api/documents/'+added.body.id+'/link',{})).status,409,'a revoked link has no address');assert.equal((await raw('/share/'+added.body.token)).status,404,'revoked');
  // Keep as document from a session's Results: only a file the session referenced.
  const sid=(await call('/api/new',{cwd:okDir,text:'Write a report',provider:'claude',clientMessageId:randomUUID()})).body.id;
  await sleep(1500);
  fs.appendFileSync(path.join(dir,'sessions','test-workspace',sid+'.jsonl'),JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'text',text:'Saved the report to `'+path.join(okDir,'report.md')+'` for review.'}]},timestamp:new Date().toISOString()})+'\n');
  assert.equal((await call('/api/documents/keep',{session:sid,path:path.join(okDir,'other.md')})).status,403);
  const kept=await call('/api/documents/keep',{session:sid,path:path.join(okDir,'report.md'),project:'warehouse-stock-report'});
  assert.equal(kept.status,200,JSON.stringify(kept.body));assert.equal(kept.body.addedBy,'session');assert.equal(kept.body.session,sid);assert.equal(kept.body.file,'report-2.md','a second copy of the same name gets a suffix');
  // Trash, restore and the listing.
  assert.ok((await call('/api/documents/'+sheet.id,{action:'trash'})).body.trashedAt);lib=await call('/api/documents');assert.equal(lib.body.trash.length,1);assert.equal(lib.body.documents.some(d=>d.id===sheet.id),false);
  assert.equal((await raw('/api/documents/'+sheet.id+'/raw',{cookie:'pc_auth='+cookie})).status,404);
  assert.equal((await call('/api/documents/'+sheet.id,{action:'restore'})).body.trashedAt,null);
  // 1.45: several at once, Delete forever and Empty trash: the owner's cookie from Pocket's origin only; never the CLI token.
  const tmpA=await fetch(base()+'/api/documents',{method:'POST',headers:{cookie:'pc_auth='+cookie,'x-filename':'scratch-a.md'},body:'# A'}).then(r=>r.json());
  const tmpB=await fetch(base()+'/api/documents',{method:'POST',headers:{cookie:'pc_auth='+cookie,'x-filename':'scratch-b.md'},body:'# B'}).then(r=>r.json());
  assert.equal((await call('/api/documents/bulk',{action:'trash',ids:[tmpA.id]},bearer)).status,401,'the CLI token cannot bulk-remove');
  assert.equal((await call('/api/documents/bulk',{action:'trash',ids:[tmpA.id]},{...headers,origin:'https://evil.example'})).status,403,'cross-origin refused');
  assert.equal((await call('/api/documents/bulk',{action:'trash',ids:[]})).status,400);
  let bulk=await call('/api/documents/bulk',{action:'trash',ids:[tmpA.id,tmpB.id]},{...headers,origin:base()});
  assert.equal(bulk.status,200,JSON.stringify(bulk.body));assert.equal(bulk.body.done.length,2);assert.equal((await call('/api/documents')).body.trash.length,2);
  assert.equal((await call('/api/documents/bulk',{action:'delete',ids:[tmpA.id]},bearer)).status,401,'an agent cannot delete');
  assert.equal((await call('/api/documents/'+tmpA.id,{action:'delete'},bearer)).status,403,'the per-file route has no delete');
  assert.equal((await call('/api/documents/trash/empty',{},bearer)).status,401,'nor empty the trash');
  bulk=await call('/api/documents/bulk',{action:'delete',ids:[tmpA.id]});assert.deepEqual(bulk.body.done.map(d=>d.id),[tmpA.id]);
  assert.equal(fs.readdirSync(path.join(docsDir,'.trash')).some(f=>f.includes(tmpA.id)),false,'the file left the server');
  const empty=await call('/api/documents/trash/empty',{});assert.deepEqual(empty.body,{done:[tmpB.id],failed:[]});assert.equal((await call('/api/documents')).body.trash.length,0);
  assert.match(logs,/documents trash emptied: 1 deleted/);
  assert.equal((await call('/api/documents?project=warehouse-stock-report')).body.documents.length,2);assert.equal((await call('/api/documents?q=quarterly')).body.documents.length,2);
  // Import of an older dashboard's metadata.
  fs.writeFileSync(path.join(docsDir,'old-public.html'),'<title>Old public</title>');fs.writeFileSync(path.join(docsDir,'old-staff.html'),'<title>Old staff</title>');
  const imp=await call('/api/documents/import',{'old-public.html':{visibility:'public'},'old-staff.html':{visibility:'private',access:'staff'},'dashboard.html':{visibility:'private'},'nothere.pdf':{visibility:'public'}}); // the owner's import (an agent's keeps everything private: share-publish.test.mjs)
  assert.deepEqual(imp.body.counts,{public:1,link:1,private:0,skipped:1});assert.deepEqual(imp.body.missing,['nothere.pdf']);assert.equal((await raw('/files/old-public.html')).status,200);assert.equal((await raw(imp.body.links[0].url)).status,200);
  // The CLI.
  const cli=(args,cwd=okDir)=>new Promise(r=>execFile(process.execPath,[path.join(repo,'scripts/pocket-docs.mjs'),...args],{cwd,env:{...cleanEnv(),PORT:String(port),POCKET_ENV_FILE:'',POCKET_DATA_DIR:path.join(dir,'data'),POCKET_PUBLIC_URL:'https://pocket.example.test'}},(e,stdout,stderr)=>r({code:e?e.code:0,stdout,stderr})));
  // 1.118 (PC-04): a share from the CLI waits for the owner; this answers the next request the way the owner's card does.
  const allowNext=async()=>{for(let i=0;i<200;i++){const q=(await call('/api/documents')).body.requests||[];if(q.length){assert.equal(q.length,1);return call('/api/documents/requests/'+q[0].id+'/answer',{decision:'allow'},{...headers,origin:base()});}await sleep(50);}throw Error('no request came');};
  const cliAllowed=async args=>(await Promise.all([cli([...args,'--wait','30']),allowNext()]))[0];
  let out=await cli(['list']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/Ops dashboard/);assert.match(out.stdout,/Quarterly report/);
  fs.writeFileSync(path.join(okDir,'memo.txt'),'memo');
  out=await cli(['add','memo.txt','--title','Memo to staff','--project','warehouse-stock-report']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/Kept in Files:\n[0-9a-f]{12}  private txt    Memo to staff  \[warehouse-stock-report\]/);
  const memoId=/\n([0-9a-f]{12}) /.exec(out.stdout)[1];
  out=await cliAllowed(['share',memoId,'--expires','7d']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/^Share URL: https:\/\/pocket\.example\.test\/share\/[A-Za-z0-9_-]{40,}  \(expires /);
  const url=/\/share\/([A-Za-z0-9_-]+)/.exec(out.stdout)[1];assert.equal((await raw('/share/'+url)).status,200);
  // 1.81 (#179): show and set print the link already made; share on a shared file says the old link stopped working; a project
  // id that names no project is refused; --expires takes any number of days.
  // 1.118 (PC-05): show and set say a link is open and when it expires; the address was printed once, by share.
  out=await cli(['show',memoId]);assert.match(out.stdout,/Shared by link \(expires [^)]+\)\. Pocket cannot show the address again/);assert.doesNotMatch(out.stdout,new RegExp(url));
  out=await cli(['set',memoId,'--title','Memo to staff']);assert.match(out.stdout,/Shared by link/);assert.doesNotMatch(out.stdout,new RegExp(url));
  out=await cliAllowed(['share',memoId,'--expires','45d']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/\nThe previous link no longer works\.$/m);
  const url2=/\/share\/([A-Za-z0-9_-]+)/.exec(out.stdout)[1];assert.notEqual(url2,url);assert.equal((await raw('/share/'+url)).status,404);
  assert.doesNotMatch((await cli(['show',memoId])).stdout,new RegExp(url2));assert.doesNotMatch(fs.readFileSync(path.join(dir,'data','documents.json'),'utf8'),new RegExp(url2),'the token is not on disk');
  out=await cli(['share',memoId,'--expires','0d']);assert.equal(out.code,1);assert.match(out.stderr,/number of days, like 7d or 30d, or none/);
  out=await cli(['set',memoId,'--project','warehouse-stok-report']);assert.equal(out.code,1);assert.match(out.stderr,/no project with the id warehouse-stok-report/);
  out=await cli(['add','memo.txt','--project','nope']);assert.equal(out.code,1);assert.match(out.stderr,/no project with the id nope/);
  assert.equal((await cli(['set',memoId,'--project',''])).code,0,'clearing the project is always allowed');
  out=await cli(['set',memoId,'--visibility','private']);assert.equal(out.code,0,out.stderr);assert.equal((await raw('/share/'+url2)).status,404);
  out=await cli(['trash',memoId]);assert.match(out.stdout,/Moved to the trash/);out=await cli(['restore',memoId]);assert.match(out.stdout,/Restored: Memo to staff/);
  // Clean up: a newer version stacks over the one it replaces, cleanup says what could go and removes nothing, and the owner's open is recorded.
  fs.writeFileSync(path.join(okDir,'memo-two.txt'),'memo two');
  out=await cli(['add','memo-two.txt','--title','Memo to staff, second go','--replaces',memoId,'--working','--keep-days','3']);assert.equal(out.code,0,out.stderr);
  const twoId=/\n([0-9a-f]{12})  private/.exec(out.stdout)[1];
  let shelf=(await call('/api/documents')).body.documents;assert.equal(shelf.find(d=>d.id===memoId).replacedBy,twoId);
  assert.deepEqual((({older,working,replaces,opened})=>[older,working,replaces,opened])(shelf.find(d=>d.id===twoId)),[1,true,memoId,undefined]);assert.ok(shelf.find(d=>d.id===twoId).keepUntil);
  out=await cli(['cleanup']);assert.equal(out.code,0,out.stderr);assert.match(out.stdout,new RegExp('Replaced by a newer version \\(1\\):\\n  '+memoId+' .*Memo to staff  \\(newer: Memo to staff, second go\\)'));assert.match(out.stdout,/Nothing was removed/);
  assert.ok((await call('/api/documents')).body.documents.some(d=>d.id===memoId),'cleanup only lists');assert.deepEqual((await call('/api/documents')).body.cleanup,{count:1,shared:0});
  const clean=(await call('/api/documents/cleanup?days=0',null,bearer)).body;assert.equal(clean.groups[0].reason,'replaced');assert.equal(clean.groups[0].files[0].by,twoId);
  assert.equal((await call('/api/documents/cleanup?days=x')).status,400);assert.equal((await call('/api/documents/cleanup',null,{})).status,401);
  out=await cli(['add','memo.txt','--replaces','000000000000']);assert.equal(out.code,1);assert.match(out.stderr,/not in the library/);
  out=await cli(['set',memoId,'--replaces',twoId]);assert.equal(out.code,1);assert.match(out.stderr,/cannot replace itself/);
  assert.equal((await raw('/api/documents/'+twoId+'/raw',{cookie:headers.cookie})).text,'memo two');assert.ok((await call('/api/documents')).body.documents.find(d=>d.id===twoId).opened,'the owner opening a file is recorded');
  out=await cli(['set',twoId,'--replaces','none','--no-working','--keep-days','none']);assert.equal(out.code,0,out.stderr);
  shelf=(await call('/api/documents')).body.documents;assert.deepEqual((({older,working,replaces,keepUntil})=>[older,working,replaces,keepUntil])(shelf.find(d=>d.id===twoId)),[undefined,undefined,undefined,undefined]);assert.equal(shelf.find(d=>d.id===memoId).replacedBy,undefined);
  assert.equal((await cli(['trash',twoId])).code,0);
  assert.equal((await call('/api/settings',{documents:false})).body.documents,false);
  out=await cli(['list']);assert.equal(out.code,3);assert.equal((await raw('/files/old-public.html')).status,404,'off again: nothing public');
});

// 1.73.6: the checks come before the copy, and a record changes only once the file holds it.
test('DocumentStore (1.73.6): a refused add copies nothing; a failed check or write leaves the record and the folder as they were',()=>{
  const dir=tmp(),docsDir=path.join(dir,'documents'),meta=path.join(dir,'documents.json');let failNext=false;const write=(f,data)=>{if(failNext){failNext=false;throw Object.assign(new Error('ENOSPC: no space left on device'),{code:'ENOSPC'});}fs.writeFileSync(f,JSON.stringify(data));};
  const s=new DocumentStore(docsDir,meta,{write});
  const src=path.join(dir,'report.html');fs.writeFileSync(src,'<title>T</title>');
  assert.throws(()=>s.addFromPath(src,{session:'not-a-session-id',addedBy:'cli'}),/not a session id/);
  assert.deepEqual(fs.readdirSync(docsDir),[],'nothing was copied');assert.deepEqual(s.list(),[],'so nothing is adopted');
  assert.throws(()=>s.addFromBuffer('x.txt',Buffer.from('x'),{visibility:'bogus'}),/Visibility/);assert.deepEqual(fs.readdirSync(docsDir),[]);
  failNext=true;assert.throws(()=>s.addFromPath(src,{addedBy:'cli'}),/ENOSPC/);
  assert.deepEqual(fs.readdirSync(docsDir),[],'a copy the write could not record is removed');assert.deepEqual(s.list(),[]);
  const d=s.addFromPath(src,{title:'Good',addedBy:'cli'});assert.deepEqual(fs.readdirSync(docsDir),['report.html']);
  assert.throws(()=>s.update(d.id,{title:'Changed',visibility:'bogus'}),/Visibility/);
  assert.equal(s.get(d.id).title,'Good','a title set before a later check failed is not kept');assert.equal(JSON.parse(fs.readFileSync(meta,'utf8')).documents[0].title,'Good');
  failNext=true;assert.throws(()=>s.update(d.id,{title:'Changed'}),/ENOSPC/);assert.equal(s.get(d.id).title,'Good');
  failNext=true;assert.throws(()=>s.update(d.id,{visibility:'link'}),/ENOSPC/);assert.equal(s.get(d.id).visibility,'private');assert.equal(s.get(d.id).shareHash,null);
  failNext=true;assert.throws(()=>s.trash(d.id),/ENOSPC/);assert.equal(s.get(d.id).trashedAt,null,'the record stays in place even though the file moved');
  fs.rmSync(dir,{recursive:true,force:true});
});

test('DocumentStore (1.124.2): a documents.json that does not parse is kept aside and logged before the listing adopts the folder again',()=>{
  const dir=tmp(),docsDir=path.join(dir,'documents'),meta=path.join(dir,'documents.json');
  const a=new DocumentStore(docsDir,meta);
  const doc=a.addFromBuffer('r.html',Buffer.from('<title>R</title>'),{visibility:'public',title:'Quarterly'});
  assert.equal(a.resolvePublic('r.html')?.id,doc.id);
  const torn='{"version":1,"documents":[';fs.writeFileSync(meta,torn);
  const said=[],b=new DocumentStore(docsDir,meta,{now:()=>Date.parse('2026-11-23T10:15:30Z'),log:m=>said.push(m)});
  const kept=path.join(dir,'documents.json.corrupt-20261123-101530');
  assert.equal(fs.readFileSync(kept,'utf8'),torn,'kept as it was');assert.ok(said.length===1&&said[0].includes(meta)&&said[0].includes(kept),said.join('\n'));
  b.list();
  assert.equal(b.documents.length,1,'the folder is adopted again, as on a new library');
  assert.equal(fs.readFileSync(kept,'utf8'),torn,'and the kept copy is not replaced');
  fs.rmSync(dir,{recursive:true,force:true});
});
// Clean up: version stacks, working files, kept days and last opened; cleanup() suggests and never removes.
test('DocumentStore Clean up: stacks fold older versions, and cleanup lists what could go by reason, never a shared file',()=>{
  const dir=tmp(),docsDir=path.join(dir,'documents'),day=86400000,S2='22222222-2222-4222-8222-222222222222',S3='33333333-3333-4333-8333-333333333333';let clock=Date.parse('2026-11-01T12:00:00Z');
  const s=new DocumentStore(docsDir,path.join(dir,'documents.json'),{now:()=>clock});
  const add=(name,opts={})=>{clock+=60000;return s.addFromBuffer(name,Buffer.from(name),{addedBy:'cli',...opts});};
  assert.deepEqual(versionOf('AI Spokesperson promo v4 (1:38, longer script)'),{stem:'ai spokesperson promo',version:[4]});assert.deepEqual(versionOf('Plan: Draft V3.2 (PDF)'),{stem:'plan',version:[3,2]});
  assert.deepEqual(versionOf('Table read (revision 2)'),{stem:'table read',version:[2]});assert.deepEqual(versionOf('Preview of Nov 24'),{stem:'preview of nov 24',version:null},'a date or a word ending in v is no version');
  // A stack: each new version names the one before it.
  const v1=add('promo.mp4',{title:'Promo',session:S1}),v2=add('promo-b.mp4',{title:'Promo, recut',session:S1,replaces:v1.id}),v3=add('promo-c.mp4',{title:'Promo with music',session:S1,replaces:v2.id});
  const by=id=>s.list().find(d=>d.id===id);
  assert.equal(by(v1.id).replacedBy,v3.id,'through the version between');assert.equal(by(v2.id).replacedBy,v3.id);assert.equal(by(v3.id).older,2);assert.equal(by(v3.id).replacedBy,undefined);
  assert.throws(()=>add('x.mp4',{replaces:'000000000000'}),/not in the library/);assert.ok(!fs.existsSync(path.join(docsDir,'x.mp4')),'a refused add copies nothing');
  assert.throws(()=>s.update(v1.id,{replaces:v3.id}),/cannot replace itself/);assert.throws(()=>s.update(v1.id,{replaces:v1.id}),/cannot replace itself/);
  assert.throws(()=>add('y.mp4',{keepDays:0}),/whole number/);assert.throws(()=>s.update(v1.id,{working:'yes'}),/true or false/);
  // Versions by title: the same kind and conversation, a lower number; the highest number keeps every file that has it.
  const d1=add('deck-1.pdf',{title:'Sales deck: Draft V1 (PDF)',session:S1}),d31=add('deck-31.pdf',{title:'Sales deck: Draft V3.1 (PDF)',session:S1}),d32=add('deck-32.pdf',{title:'Sales deck: Draft V3.2 (PDF)',session:S1}),d32b=add('deck-32b.pdf',{title:'Sales deck: Draft V3.2 (internal)',session:S1});
  const elsewhere=add('deck-o.pdf',{title:'Sales deck: Draft V1 (PDF)',session:S2}),page=add('deck-1.html',{title:'Sales deck: Draft V1 (web page)',session:S1});
  const q1=add('qa.html',{title:'Testing report',session:S1}),q2=add('qa-b.html',{title:'Testing report',session:S1});
  // Working files: suggested once a file that is not one was kept later from the same work.
  const stills=add('stills.jpg',{title:'Scene stills',session:S1,working:true}),lone=add('lone.jpg',{title:'Mood board',session:S2,working:true}),poster=add('poster.png',{title:'Poster',session:S1});
  clock-=60000;const batch=add('batch.png',{title:'Batch of stills',session:S3,working:true});clock-=60000;const cut=add('cut.png',{title:'Final cut frame',session:S3}); // kept in the same second: the order kept settles it
  const digest=add('digest.md',{title:'Morning digest',keepDays:7});assert.equal(by(digest.id).keepUntil,new Date(clock+7*day).toISOString().replace('.000Z','Z'));
  const ids=(c,r)=>(c.groups.find(g=>g.reason===r)?.files.map(f=>f.id)||[]).sort(),sorted=(...rows)=>rows.map(r=>r.id).sort();
  let c=s.cleanup();
  assert.deepEqual(c.groups.map(g=>g.reason),['replaced','version','working']);
  assert.deepEqual(ids(c,'replaced'),sorted(v1,v2));assert.deepEqual(ids(c,'version'),sorted(d1,d31,q1),'not the other conversation\'s, another kind, or either file of the highest version');assert.deepEqual(ids(c,'working'),sorted(stills,batch),'the lone working file has nothing after it');assert.equal(c.groups[2].files.find(f=>f.id===batch.id).by,cut.id);
  assert.equal(c.groups[0].files.find(f=>f.id===v1.id).byTitle,'Promo with music');assert.equal(c.groups[1].files.find(f=>f.id===d1.id).by,d32b.id);assert.equal(c.count,7);assert.equal(c.size,[v1,v2,d1,d31,q1,stills,batch].reduce((a,r)=>a+r.size,0));
  assert.equal(s.list().length,17,'cleanup removes nothing');
  // A shared file is never suggested: it is listed as left out.
  s.update(v1.id,{visibility:'link'});s.update(q1.id,{visibility:'public'});c=s.cleanup();
  assert.deepEqual(ids(c,'replaced'),sorted(v2));assert.deepEqual(ids(c,'version'),sorted(d1,d31));assert.deepEqual(c.held.map(f=>[f.id,f.reason]).sort(),[[v1.id,'replaced'],[q1.id,'version']].sort());
  assert.deepEqual(s.cleanupSummary(),{count:5,shared:2},'the library\'s count: what a reason fits, and the shared files that wait for the owner');
  s.update(v1.id,{visibility:'private'});s.update(q1.id,{visibility:'private'});
  // Kept days pass; not opened lately is asked for by a number of days, and an open counts.
  clock+=8*day;assert.deepEqual(ids(s.cleanup(),'expired'),sorted(digest));
  const stat=()=>fs.statSync(path.join(dir,'documents.json')).mtimeMs,updated=by(poster.id).updated;
  assert.equal(s.markOpened(poster.id),true);assert.equal(by(poster.id).opened,new Date(clock).toISOString().replace('.000Z','Z'));assert.equal(by(poster.id).updated,updated,'an open is not a change');
  const at=stat();clock+=5*60000;assert.equal(s.markOpened(poster.id),false,'at most once in ten minutes');assert.equal(stat(),at);assert.equal(s.markOpened('nope'),false);
  c=s.cleanup({days:3});assert.deepEqual(ids(c,'unused'),sorted(v3,d32,d32b,elsewhere,page,q2,lone,cut),'what no other reason took, less the file opened today');
  assert.deepEqual(ids(s.cleanup({days:30}),'unused'),[]);assert.throws(()=>s.cleanup({days:-1}),/whole number/);assert.throws(()=>s.cleanup({days:1.5}),/whole number/);
  // The marks come off, they survive a restart, and a stack closes over a version that goes to the trash.
  s.update(stills.id,{working:false});s.update(digest.id,{keepDays:null});c=s.cleanup();assert.deepEqual(ids(c,'working'),sorted(batch));assert.deepEqual(ids(c,'expired'),[]);
  const again=new DocumentStore(docsDir,path.join(dir,'documents.json'),{now:()=>clock});assert.equal(again.list().find(d=>d.id===v3.id).older,2);assert.ok(again.list().find(d=>d.id===poster.id).opened);
  s.trash(v2.id);assert.equal(by(v1.id).replacedBy,undefined,'the version between went: the link through it is no link');assert.equal(by(v3.id).older,undefined);
  s.restore(v2.id);assert.equal(by(v1.id).replacedBy,v3.id);s.update(v2.id,{replaces:''});assert.equal(by(v1.id).replacedBy,undefined);assert.equal(by(v2.id).replacedBy,v3.id);
  fs.rmSync(dir,{recursive:true,force:true});
});
// Clean up, takeover review: a title says nothing about two files that share no project or conversation, and a private
// file whose share request waits for the owner is left out, marked, and not counted on the library's button.
test('DocumentStore Clean up: titles are compared only inside one project or conversation, and a waiting share request holds a file back',async()=>{
  const dir=tmp(),docsDir=path.join(dir,'documents');let clock=Date.parse('2026-11-01T12:00:00Z');
  const s=new DocumentStore(docsDir,path.join(dir,'documents.json'),{now:()=>clock});
  const add=(name,opts={})=>{clock+=60000;return s.addFromBuffer(name,Buffer.from(name),{addedBy:'ui',...opts});};
  add('scan.pdf',{title:'Scan'});add('scan-b.pdf',{title:'Scan'});add('quote-1.pdf',{title:'Quote v1'});add('quote-2.pdf',{title:'Quote v2'});
  assert.deepEqual(s.cleanup().groups,[],'uploads that share a name, or differ by a number, are not versions of each other');assert.deepEqual(s.cleanupSummary(),{count:0,shared:0});
  const a=add('plan-1.pdf',{title:'Plan v1',session:S1}),b=add('plan-2.pdf',{title:'Plan v2',session:S1});
  const p1=add('brief-1.pdf',{title:'Brief',project:'warehouse-stock-report'}),p2=add('brief-2.pdf',{title:'Brief',project:'warehouse-stock-report',session:S1});
  let c=s.cleanup();assert.deepEqual(c.groups.map(g=>[g.reason,g.files.map(f=>f.id).sort()]),[['version',[a.id,p1.id].sort()]],'one conversation, and one project across conversations');
  assert.equal(c.groups[0].files.find(f=>f.id===a.id).by,b.id);assert.equal(c.groups[0].files.find(f=>f.id===p1.id).by,p2.id);
  await s.raiseRequest(a.id,{to:'link'});c=s.cleanup();
  assert.deepEqual(c.groups[0].files.map(f=>f.id),[p1.id]);assert.deepEqual(c.held.map(f=>[f.id,f.reason,f.waiting,f.visibility]),[[a.id,'version',true,'private']]);
  assert.deepEqual(s.cleanupSummary(),{count:1,shared:0},'a file held for an answer is not something to look at yet');
  s.update(p1.id,{visibility:'link'});c=s.cleanup();assert.equal(c.held.find(f=>f.id===p1.id).waiting,undefined);assert.deepEqual(s.cleanupSummary(),{count:0,shared:1});
  fs.rmSync(dir,{recursive:true,force:true});
});
