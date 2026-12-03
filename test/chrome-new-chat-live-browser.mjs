// Chrome on the New conversation box (1.143), the app on the real server with a stand-in extension.
//
// The globe sits beside the paperclip before a conversation exists, and the paperclip's list offers A page from Chrome
// while a connected browser is online. A page attached there waits in the message box. Control given there is held: the
// strip says Starts when you send, Settings lists it as waiting, and no conversation has it. The first message makes it
// that conversation's (the strip reads Controlling), the box's key is forgotten, and a link to the key opens the
// conversation it became. Take back control and starting the box over (the plus) hand it back before any message.
//
// Screenshots go to POCKET_NEWCHAT_SHOTS (default /tmp/chrome-new-chat-shots), at 1440 and 390. axe runs on the message
// box with control waiting. With POCKET_DESIGN_DETECT (the path of impeccable's launcher) its detector scans the page at
// both widths, and the findings are written beside the screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-new-chat-live-')));
const home = path.join(dir, 'home'), data = path.join(dir, 'data');
for (const d of [home, data, path.join(home, 'pocket-uploads'), path.join(dir, 'sessions'), path.join(dir, 'documents')]) fs.mkdirSync(d, { recursive: true });
const shots = process.env.POCKET_NEWCHAT_SHOTS || '/tmp/chrome-new-chat-shots'; fs.mkdirSync(shots, { recursive: true });
const secret = 'chrome-new-chat-live-secret', port = await freePort(), base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...env, HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_UPDATE_CHECK: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
  POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data,
  POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_TEST_CALLS: path.join(dir, 'calls'), POCKET_INBOX_RUNNER: '0', CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
  POCKET_DEFAULT_CWD: repo, // the bridge finds a conversation through the list, which leaves out folders under /tmp
} });
let logs = ''; server.stdout.on('data', d => logs += d); server.stderr.on('data', d => logs += d);
const exited = new Promise(r => server.once('exit', r));
for (let i = 0; ; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { } if (i > 300) throw new Error('server did not start: ' + logs); await sleep(30); }

const call = async (p, body, headers = { cookie: 'pc_auth=' + cookie }) => {
  const r = await fetch(base + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { } return { status: r.status, body: j };
};

const TABS = [
  { tabId: 11, windowId: 1, window: 1, title: 'XNV-8082R camera specifications', site: 'cams.example.com', active: true, blocked: null },
  { tabId: 12, windowId: 1, window: 1, title: 'Quote 1204 · Books', site: 'books.example.com', active: false, blocked: null },
  { tabId: 21, windowId: 2, window: 2, title: 'Pocket', site: '127.0.0.1', active: true, blocked: null },
];

const detect = process.env.POCKET_DESIGN_DETECT || '', debugPort = detect ? await freePort() : 0;
const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox', ...(debugPort ? ['--remote-debugging-port=' + debugPort] : [])] });
const errors = [], t0 = Date.now(), asks = [], heard = [];
let p = null, stop = false;
try {
  assert.equal((await call('/settings', { bridge: true })).status, 200);
  const paired = (await call('/bridge/devices', { name: 'Office desktop' })).body;
  assert.ok(paired?.token, 'connected a browser');
  const ext = (q, body) => call(q, body, { authorization: 'Bearer ' + paired.token, origin: EXT });

  // The stand-in extension (0.5.1, private windows allowed): answers the tab list, and reports that Chrome could not
  // come forward for an ask. What it allows is this script's to decide, as the owner's click is.
  (async () => {
    while (!stop) {
      const r = await ext('/bridge/poll?wait=5&v=0.5.1&inc=1').catch(() => null);
      for (const m of r?.body?.msgs || []) {
        heard.push(m);
        if (m.type === 'tabs') await ext('/bridge/reply', { id: m.id, ok: true, data: { tabs: TABS } });
        if (m.type === 'ask') { asks.push(m.request); await ext('/bridge/request/' + m.request.id, { state: 'fallback' }); }
      }
      if (!r) await sleep(200);
    }
  })();
  const nextAsk = async n => { for (let i = 0; asks.length <= n; i++) { if (i > 200) throw new Error('the extension never got the ask'); await sleep(50); } return asks[n]; };

  p = await browser.newPage(); p.setDefaultTimeout(15000);
  p.on('pageerror', x => errors.push(x.message));
  await p.setBypassCSP(true); // the real server's CSP blocks the injected axe
  await p.setCookie({ name: 'pc_auth', value: cookie, url: base });
  await p.setViewport({ width: 1440, height: 900 });
  await p.goto(base + '/#/new'); await p.waitForSelector('#first');
  const shot = async name => {
    await p.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => { }))));
    await p.evaluate(() => document.querySelector('#toast')?.classList.remove('show'));
    await sleep(120);
    await p.screenshot({ path: path.join(shots, name + '.png') });
  };
  const narrow = async () => { await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 }); await p.waitForSelector('#first'); };
  const wide = async () => { await p.setViewport({ width: 1440, height: 900 }); await p.waitForSelector('#first'); };
  const scan = async name => {
    if (!await p.evaluate(() => typeof axe !== 'undefined')) await p.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    assert.deepEqual(await p.evaluate(async () => (await axe.run('#comp')).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => [n.target, n.any?.[0]?.message || '']) }))), [], 'axe: ' + name);
    if (!detect) return;
    const r = spawnSync(detect, ['detect', '--json', '--cdp', String(debugPort), '--target', '/#/new'], { encoding: 'utf8', timeout: 120000 });
    fs.writeFileSync(path.join(shots, 'design-' + name + '.json'), r.stdout || JSON.stringify({ error: r.stderr || String(r.error || 'no output') }));
    assert.notEqual(r.status, 1, 'the design detector could not scan ' + name + ': ' + (r.stderr || '').slice(0, 300));
  };
  const keyOf = () => p.evaluate(() => localStorage.getItem('pc-chrome-draft-new'));
  const stateOf = async session => (await call('/chrome/state?session=' + encodeURIComponent(session))).body;
  const strip = () => p.evaluate(() => document.querySelector('#attrow .tab-live')?.innerText.replace(/\s+/g, ' ').trim() || '');
  const sheetGone = () => p.waitForFunction(() => !document.querySelector('.tab-sheet'));

  console.log('New box: the globe sits beside the paperclip before any conversation exists; no key until Chrome is asked for something');
  await p.waitForSelector('#composer-actions #c-tab');
  assert.equal(await p.$eval('#c-tab', b => b.previousElementSibling?.id || ''), 'c-att', 'the globe follows the paperclip');
  assert.equal(await keyOf(), null);
  await shot('new-idle-1440');
  await narrow();
  await p.waitForSelector('#composer-actions #c-tab');
  const size = await p.$eval('#c-tab', b => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), r.left >= 0 && r.right <= innerWidth]; });
  assert.ok(size[0] >= 44 && size[1] >= 44 && size[2], 'a 44px target on screen at 390: ' + size);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no sideways scroll at 390');
  await shot('new-idle-390');
  await wide();

  console.log('Paperclip: A page from Chrome is in its list, and opens the same sheet as the globe');
  await p.click('#c-att');
  await p.waitForFunction(() => [...document.querySelectorAll('.sheet .opt, .sheet button')].some(b => /A page from Chrome/.test(b.innerText)));
  const rows = await p.evaluate(() => [...document.querySelectorAll('.sheet .opt')].map(b => b.innerText.replace(/\s+/g, ' ').trim()));
  assert.deepEqual(rows.slice(0, 3), ['Choose files Select from this device', 'Paste screenshot Use an image from your clipboard', 'A page from Chrome Choose an open tab on Office desktop'], JSON.stringify(rows));
  assert.equal(await p.evaluate(() => document.querySelector('.sheet h2, .sheet .sheet-title')?.textContent.trim() || ''), 'Attach a file, a screenshot or a page');
  await shot('new-paperclip-list-1440');
  await narrow(); await shot('new-paperclip-list-390'); await wide();
  await p.evaluate(() => [...document.querySelectorAll('.sheet .opt')].find(b => /A page from Chrome/.test(b.innerText)).click());
  await p.waitForSelector('.tab-list .opt');
  assert.equal((await p.$$('.tab-list .opt')).length, 3);
  assert.match(await p.$eval('.tab-sheet', e => e.innerText), /Either starts when you send your first message/);
  await shot('new-picker-1440');

  console.log('A page attached to the New box waits in the message box, unsent');
  await p.click('.tab-list .opt[data-i="1"]'); await p.click('.tab-acts [data-act="copy"]');
  const copyAsk = await nextAsk(0);
  const K = await keyOf();
  assert.match(K, /^draft-[0-9a-f]{24}$/, 'the box has a key now');
  assert.deepEqual([copyAsk.kind, copyAsk.session, copyAsk.conversation, copyAsk.held, copyAsk.tabId], ['copy', K, 'A new conversation', true, 12]);
  assert.equal((await ext('/bridge/request/' + copyAsk.id + '/allow', { tabId: 12, site: 'books.example.com' })).status, 200);
  assert.equal((await ext('/bridge/attach', { session: K, page: { title: 'Quote 1204 · Books', url: 'https://books.example.com/quotes/1204', text: 'Lens 2.8mm x 4' } })).status, 201);
  await sheetGone();
  await p.waitForFunction(() => document.querySelectorAll('#attrow .afile:not(.tab-live)').length >= 1, { timeout: 30000 });
  assert.equal(await p.$eval('#first', b => b.value), '', 'nothing was typed or sent for it');
  assert.equal((await call('/sessions')).body.sessions.length, 0, 'and no conversation was started');
  await shot('new-page-attached-1440');

  console.log('Control of a tab given in the New box waits: Starts when you send, with Take back control');
  await p.click('#c-tab'); await p.waitForSelector('.tab-list .opt');
  await p.click('.tab-list .opt[data-i="0"]'); await p.click('.tab-acts [data-act="use"]');
  await p.waitForFunction(() => /Click the Pocket button in Chrome on Office desktop/.test(document.querySelector('#tab-wait-line')?.innerText || ''));
  const useAsk = await nextAsk(1);
  assert.deepEqual([useAsk.kind, useAsk.session, useAsk.held, useAsk.site], ['use', K, true, 'cams.example.com']);
  await shot('new-waiting-on-chrome-1440');
  assert.equal((await ext('/bridge/request/' + useAsk.id + '/allow', { tabId: 11, site: 'cams.example.com', title: 'XNV-8082R camera specifications' })).status, 200);
  await p.waitForFunction(() => /^Starts when you send · Chrome tab: XNV-8082R camera specifications · cams\.example\.com/.test(document.querySelector('#attrow .tab-held')?.innerText.replace(/\s+/g, ' ').trim() || ''));
  await sheetGone();
  assert.deepEqual(await p.$$eval('#attrow .tab-live button', bs => bs.map(b => [b.innerText.trim(), b.getAttribute('aria-label')])), [['Take back control', 'Take back control of the Chrome tab: XNV-8082R camera specifications']], 'no Activity: nothing has used it');
  assert.equal((await stateOf(K)).attach.held, true);
  await shot('new-tab-waiting-1440'); await scan('new-tab-waiting-1440');
  await narrow();
  await p.waitForSelector('#attrow .tab-held');
  let fit = await p.evaluate(() => { const b = document.querySelector('#attrow .tab-held button').getBoundingClientRect(), n = document.querySelector('#attrow .tab-held .n'); return { overflow: document.documentElement.scrollWidth > innerWidth, shown: b.width > 0 && b.left >= 0 && b.right <= innerWidth, words: n.innerText, cut: n.scrollWidth > n.clientWidth, left: n.getBoundingClientRect().left }; });
  assert.equal(fit.overflow, false, 'no sideways scroll at 390 with control waiting'); assert.equal(fit.shown, true, 'Take back control is on screen at 390');
  assert.match(fit.words, /^Starts when you send/, 'the words that matter come first, where a narrow strip keeps them');
  await shot('new-tab-waiting-390'); await scan('new-tab-waiting-390');
  await wide();

  console.log('Take back control before any message: it goes back, the box keeps its page and its key');
  await p.waitForSelector('#attrow .tab-held');
  await p.evaluate(() => document.querySelector('#attrow .tab-held [data-act=back]').click());
  await p.waitForFunction(() => !document.querySelector('.tab-live'));
  assert.equal((await stateOf(K)).attach, null);
  assert.equal(await keyOf(), K);
  assert.ok(await p.$$eval('#attrow .afile', l => l.length) >= 1, 'the attached page is still there');

  console.log('All of Chrome given in the New box waits the same way; Settings lists it as waiting');
  await p.click('#c-tab'); await p.waitForSelector('#tab-wide [data-wide="chrome"]');
  await p.click('#tab-wide [data-wide="chrome"]');
  const wideAsk = await nextAsk(2);
  assert.deepEqual([wideAsk.kind, wideAsk.session, wideAsk.held], ['chrome', K, true]);
  assert.equal((await ext('/bridge/request/' + wideAsk.id + '/allow', {})).status, 200);
  await p.waitForFunction(() => /^Starts when you send · all of Chrome on Office desktop/.test(document.querySelector('#attrow .tab-held')?.innerText.replace(/\s+/g, ' ').trim() || ''));
  await sheetGone();
  const heldId = (await stateOf(K)).attach.id;
  await shot('new-chrome-waiting-1440');
  await narrow(); await p.waitForSelector('#attrow .tab-held'); await shot('new-chrome-waiting-390'); await wide();
  const lent = (await call('/chrome/lent')).body.devices[0].lent;
  assert.deepEqual(lent.map(x => [x.conversation, x.held, x.mode]), [['A new conversation', true, 'chrome']]);

  console.log('The first message makes it the conversation\'s: Controlling all of Chrome, the key forgotten, the page sent with it');
  await p.waitForSelector('#attrow .tab-held');
  await p.type('#first', 'Check the lens on this camera against the quote __HANG__');
  await p.click('#start');
  await p.waitForFunction(() => /^#\/chat\//.test(location.hash));
  const id = decodeURIComponent((await p.evaluate(() => location.hash)).slice(7));
  assert.doesNotMatch(id, /^draft-/);
  await p.waitForFunction(() => /Controlling all of Chrome on Office desktop/.test((document.querySelector('#tabrow .tab-live') || document.querySelector('#attrow .tab-live'))?.innerText || ''));
  let st = await stateOf(id);
  assert.deepEqual([st.attach.id, st.attach.held, st.attach.mode], [heldId, undefined, 'chrome']);
  assert.deepEqual([(await stateOf(K)).attach, (await stateOf(K)).became], [null, id]);
  assert.equal(await keyOf(), null, 'the box\'s key is forgotten once it is sent');
  for (let i = 0; !heard.some(m => m.type === 'bound'); i++) { if (i > 200) throw new Error('the extension was never told'); await sleep(50); }
  assert.deepEqual(heard.filter(m => m.type === 'bound').map(m => [m.attachId, m.session]), [[heldId, id]]);
  const sentWith = fs.readFileSync(path.join(dir, 'calls'), 'utf8');
  assert.match(sentWith, /Quote 1204|pocket-uploads/, 'the attached page went with the first message');
  await shot('sent-controlling-1440');

  console.log('A link to the box\'s key opens the conversation it became; the New box starts clean');
  await p.goto(base + '/#/chat/' + K);
  await p.waitForFunction(want => location.hash === '#/chat/' + want, {}, encodeURIComponent(id));
  await p.goto(base + '/#/new'); await p.waitForSelector('#first');
  await p.waitForSelector('#composer-actions #c-tab');
  await sleep(400);
  assert.equal(await strip(), '', 'nothing waits in the next New box');
  assert.equal(await keyOf(), null);

  console.log('Starting the box over (the plus) hands back what waited and forgets the key');
  // This window still holds the key that was sent (as when another window sent the box): it must ask with a key of its
  // own, never for the conversation the old key became.
  await p.evaluate(k => localStorage.setItem('pc-chrome-draft-new', k), K);
  await p.click('#c-tab'); await p.waitForSelector('#tab-wide [data-wide="agent"]');
  await p.click('#tab-wide [data-wide="agent"]');
  const agentAsk = await nextAsk(3);
  const K2 = await keyOf();
  assert.match(K2, /^draft-[0-9a-f]{24}$/); assert.notEqual(K2, K); assert.deepEqual([agentAsk.kind, agentAsk.session, agentAsk.held], ['agent', K2, true]);
  assert.notEqual((await stateOf(id)).request?.kind, 'agent', 'the conversation the old key became was asked nothing');
  assert.equal((await ext('/bridge/request/' + agentAsk.id + '/allow', { tabId: 40 })).status, 200);
  await p.waitForFunction(() => /^Starts when you send · agent browser on Office desktop/.test(document.querySelector('#attrow .tab-held')?.innerText.replace(/\s+/g, ' ').trim() || ''));
  await sheetGone();
  await shot('new-agent-waiting-1440');
  const agentId = (await stateOf(K2)).attach.id;
  await p.evaluate(() => document.querySelector('#railnew, #new').click());
  await p.waitForFunction(() => !document.querySelector('.tab-live'));
  for (let i = 0; (await stateOf(K2)).attach; i++) { if (i > 200) throw new Error('starting over did not hand the agent browser back'); await sleep(50); }
  assert.equal(await keyOf(), null);
  for (let i = 0; !heard.some(m => m.type === 'release' && m.attachId === agentId); i++) { if (i > 200) throw new Error('the extension was never told to close the agent browser'); await sleep(50); }
  assert.equal((await ext('/bridge/conversation/' + K2)).status, 404, 'the key stands for nothing now');
  assert.equal((await stateOf(id)).attach.id, heldId, 'the started conversation keeps all of Chrome');

  console.log('A link to a split pane\'s box says where it is');
  const PK = 'draft-' + 'c'.repeat(24);
  await p.evaluate(k => localStorage.setItem('pc-chrome-draft-new-pane-0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f', k), PK);
  await p.goto(base + '/#/chat/' + PK);
  await p.waitForFunction(() => location.hash === '#/new' && /split pane/.test(document.querySelector('#toast')?.innerText || ''));

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, chromeNewChatLive: true, seconds: Math.round((Date.now() - t0) / 1000), screenshots: shots }));
} catch (x) { await p?.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => { }); console.error('Page URL:', p?.url(), 'Page errors:', errors); console.error('Server log tail:', logs.slice(-1500)); throw x; }
finally { stop = true; await browser.close(); server.kill('SIGKILL'); await exited; killStrays(data); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
