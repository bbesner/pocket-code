// Run with node test/email-review-browser.mjs. All accounts, drafts and sends are fixtures.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import {freePort} from './free-port.mjs';

const temp = await mkdtemp(path.join(tmpdir(), 'pocket-email-review-'));
const root = path.resolve(import.meta.dirname, '..');
const origin = 'http://127.0.0.1:' + await freePort();
const hash = process.env.EMAIL_REVIEW_FIXTURE_HASH || '#/email-review/ff4c7e48-fcec-4804-8513-f42efb810b52';
assert.match(hash, /^#\/email-review\/[0-9a-f-]{36}$/);
const id = hash.split('/').at(-1);
const version = 'a'.repeat(64);
const socket = path.join(temp, 'review.sock');
const calls = [];
const fixture = {draft_id:id, version, mode:'test', status:'drafted', subject:'Site visit Friday',
  from:'desk@example.org', to:['client@example.org'], cc:['owner@example.org'],
  body:'Hi Morgan,\n\nCan we meet on Friday to review the camera placement?', signature:'Best,\nService Desk'};
const relay = createServer(conn => {
  let data = '';
  conn.on('data', chunk => {
    data += chunk;
    if (!data.includes('\n')) return;
    const request = JSON.parse(data);
    calls.push(request);
    const result = request.action === 'review' ? fixture : {status:'review_test_received', sent:false};
    conn.end(JSON.stringify({ok:true,result}) + '\n');
  });
});
await new Promise(resolve => relay.listen(socket, resolve));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE)_/.test(k)));
for (const dir of ['home','data','docs','sessions']) await mkdir(path.join(temp,dir));
const external = process.env.EMAIL_REVIEW_FIXTURE_SOCKET;
if (external) {
  const folder = path.dirname(external);
  assert.equal(path.dirname(folder), tmpdir());
  assert.match(path.basename(folder), /^email-review-integration-[a-zA-Z0-9_-]+$/);
  assert.equal(path.basename(external), 'review.sock');
}
const deliveryFixture = Boolean(external && process.env.EMAIL_REVIEW_FIXTURE_DELIVERY === '1');
const server = spawn(process.execPath,['server.mjs'],{cwd:root,stdio:'ignore',env:{
  ...env, HOME:path.join(temp,'home'), PORT:new URL(origin).port, POCKET_ENV_FILE:'', POCKET_SKILLS:'0',
  POCKET_PASSWORD:'browser-test-only', POCKET_SECRET:'isolated-browser-test-secret',
  POCKET_SESSION_ROOT:path.join(temp,'sessions'), POCKET_DATA_DIR:path.join(temp,'data'),
  POCKET_DOCUMENTS_DIR:path.join(temp,'docs'), POCKET_UPDATE_CHECK:'0', POCKET_CODEX:'0',
  POCKET_EMAIL_REVIEW_SOCKET:external || socket
}});
const exit = new Promise(resolve => server.once('exit',resolve));
let browser;
try {
  const api = origin + '/api/email-review/' + id;
  for (let n=0;n<100;n++) {
    if (await fetch(api).catch(()=>null)) break;
    await sleep(100);
  }
  assert.equal((await fetch(api,{headers:{authorization:'Bearer fixture'}})).status, 401);
  const link = origin + '/' + hash;
  browser = await puppeteer.launch({headless:true,executablePath:process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome',args:['--no-sandbox']});
  const page = await browser.newPage();
  await page.setViewport({width:390,height:844});
  await page.goto(link);
  await page.waitForSelector('#pw');
  assert.equal(new URL(page.url()).hash, new URL(link).hash);
  await page.type('#pw','browser-test-only');
  await page.click('#go');
  const button = '.email-review button';
  await page.waitForSelector(button);
  assert.equal(await page.$eval(button, el=>el.textContent), deliveryFixture ? 'Send this email' : 'Test approval without sending');
  if (process.env.EMAIL_REVIEW_FIXTURE_FROM) {
    assert.equal(await page.$eval('.email-review dd', el=>el.textContent), process.env.EMAIL_REVIEW_FIXTURE_FROM);
    assert.match(await page.$eval('.mail-signature', el=>el.textContent), /Service Desk|Owner Signature/);
  }
  // A reload must render the draft again without issuing a send.
  await page.reload();
  await page.waitForSelector(button);
  for (const width of [390,1280]) {
    await page.setViewport({width,height:844});
    assert.ok(await page.$eval('.email-review', el=>el.scrollWidth <= el.clientWidth));
    assert.match(await page.$eval('.email-review',el=>el.innerText), /Site visit Friday/);
    if (process.env.EMAIL_REVIEW_RENDER_DIR) {
      await page.screenshot({path:path.join(process.env.EMAIL_REVIEW_RENDER_DIR,'review-'+width+'.png')});
    }
  }
  const [cookie] = (await page.cookies()).filter(c=>c.name==='pc_auth');
  const denied = await fetch(api+'/send',{method:'POST',headers:{origin:'https://other.example.org',
    cookie:'pc_auth='+cookie.value,'content-type':'application/json'},body:JSON.stringify({version})});
  assert.equal(denied.status,403);
  if (!external) assert.ok(calls.every(r=>r.action==='review'));
  if (process.env.EMAIL_REVIEW_RENDER_DIR) {
    const html = await page.$eval('.email-review', el => el.outerHTML);
    await writeFile(path.join(process.env.EMAIL_REVIEW_RENDER_DIR,'index.html'),
      '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Review email</title><link rel="stylesheet" href="app.css"><div id="app">' + html + '</div></html>');
  }
  await page.click(button);
  await page.waitForFunction(text=>document.querySelector('.email-review [role=status]')?.textContent.includes(text), {},
    deliveryFixture ? 'Email sent.' : 'Approval test complete');
  if (!external) assert.deepEqual(calls.filter(r=>r.action==='send'),[{id,action:'send',version}]);
  console.log('Signed-out deep link, Pocket login, preview at 390/1280px, cross-origin refusal and explicit approval passed.');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await exit;
  await new Promise(resolve=>relay.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
