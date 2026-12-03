import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { ChromeUpdates, extractPackage } from '../chrome-updates.mjs';

const manifest = version => JSON.stringify({ name: 'Pocket for Chrome', version, manifest_version: 3,
  background: { service_worker: 'background.js' }, action: { default_popup: 'popup.html' } });
const release = { 'manifest.json': manifest('0.5.0'), 'popup.html': 'new popup', 'background.js': 'new worker' };
const prefix = 'pocket-code-1.1.0/chrome-extension/';
const archive = extra => zipSync(Object.fromEntries(Object.entries({ ...release, ...extra }).map(([name, bytes]) => [prefix + name, strToU8(bytes)])));

test('coalesces release checks and downloads, compares each running version and packages runtime files only', async () => {
  let releases = 0, downloads = 0, now = 1;
  const checker = new ChromeUpdates({ repo: 'bbesner/pocket-code', now: () => now,
    release: async () => { releases++; return { notes: 'https://github.com/bbesner/pocket-code/releases/tag/v1.1.0' }; },
    fetcher: async url => {
      if (url.includes('raw.githubusercontent')) return new Response(release['manifest.json']);
      downloads++;
      return new Response(archive({ 'tools/example.js': 'development only' }));
    } });
  assert.equal(checker.snapshot([]), null);
  assert.equal(releases, 0);
  await Promise.all([checker.check(), checker.check()]);
  await checker.check();
  assert.equal(releases, 1);
  assert.deepEqual(checker.snapshot([{ installed:'0.4.0' }, { installed:'0.5.0' }, { installed:'0.6.0' }]).devices.map(d=>d.available), [true,false,false]);
  const [pkg] = await Promise.all([checker.package(checker.tag), checker.package(checker.tag)]);
  assert.equal(downloads,1);
  assert.deepEqual(Object.keys(unzipSync(pkg.zip)).sort(),Object.keys(release).sort());
  for (const {path,data} of pkg.files) assert.equal(Buffer.from(data,'base64').toString(),release[path]);
  assert.throws(()=>checker.package('v3.0.0'));
  now += 86400000;
  await checker.check();
  assert.equal(releases, 2);
});
test('rejects paths outside the runtime layout and mismatched package versions', () => {
  assert.throws(()=>extractPackage(archive({ '../outside.js': 'unexpected' }), prefix, '0.5.0'));
  assert.throws(()=>extractPackage(archive({}), prefix, '0.4.0'));
});

const write = vm.runInNewContext(fs.readFileSync(new URL('../public/chrome-updates.js',import.meta.url),'utf8')+'\nwriteChromeRelease', { Uint8Array, atob, TextDecoder });
const pkg = { version: '0.5.0', files: Object.entries(release).map(([path,data])=>({ path, data: Buffer.from(data).toString('base64') })) };
function folder(contents, failIndex) {
  const files = new Map(Object.entries(contents));let writes = 0;
  return { files, async removeEntry(name){files.delete(name);}, async getFileHandle(name,{create}={}) {
    if (!files.has(name)) {
      if (!create) throw new DOMException('Missing','NotFoundError');
      files.set(name,'');
    }
    return { getFile: async()=>new Blob([files.get(name)]), createWritable:async()=>({
      async write(bytes){ if (++writes === failIndex) throw Error('Write failed'); files.set(name,new TextDecoder().decode(bytes)); },
      async close(){}, async abort(){} }) };
  } };
}
const original = {'manifest.json':manifest('0.4.0'),'background.js':'old worker','popup.html':'old popup','my-notes.txt':'keep'};
test('wrong folder and wrong version leave existing files alone',async()=>{
  const wrong=folder({...original,'manifest.json':'{}'});
  await assert.rejects(write(wrong,pkg,'0.4.0'),/Choose the Pocket/);
  const ok=folder(original);
  await assert.rejects(write(ok,pkg,'0.3.0'),/different version/);
  assert.deepEqual(Object.fromEntries(ok.files),original);
});
test('failed file writes roll back and can be retried, including a newly introduced file',async()=>{
  const upd={...pkg,files:[{path:'extra.js',data:btoa('extra')},...pkg.files]};
  for(let i=1;i<=4;i++){
    const dir=folder(original,i);
    await assert.rejects(write(dir,upd,'0.4.0'),/previous files/);
    assert.deepEqual(Object.fromEntries(dir.files),original);
    await write(dir,upd,'0.4.0');
    assert.deepEqual(Object.fromEntries(dir.files),{...original,...release,'extra.js':'extra'});
    await write(dir,upd,'0.4.0'); // files replaced but Chrome hasn't been reloaded
  }
});
