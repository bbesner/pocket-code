// Lending a Chrome tab, the app on the real server (docs/plans/browser-bridge.md, "Slice C"). public/chrome-tabs.js runs
// against the real server.mjs on temp data, with a stand-in extension that long-polls with a paired browser's token.
//
// Idle: the globe button beside the paperclip, the Chrome tabs picker (Pocket's own tab and a never-touch site listed but
// disabled), the ask, the "Click the Pocket button in Chrome" fallback, the Using Chrome tab strip, Take it back.
//
// While a reply runs: the message box has no paperclip row, and a lent tab is used during a reply, so the globe button
// sits in the Working row before Stop and the strip sits under that row. The owner's Allow test on 2026-12-02 found both
// missing there. This checks the button opens the picker mid-reply, a tab lent from the extension's popup shows with Take
// it back, Take it back ends it on the server, and Stop brings the button back beside the paperclip.
//
// All of Chrome and the agent browser (Slice D): the picker offers both for a browser whose extension is 0.4.0 or later,
// the ask waits on the click in Chrome, the strip says Using Chrome on <browser> with the site in use, Activity lists
// what the conversation did without page text, Take it back ends it, an agent browser reads Close it, and completing the
// conversation ends it. A browser with an older extension is told to update instead.
// Screenshots go to POCKET_TABS_SHOTS (default /tmp/chrome-tabs-shots), at 1440 and 390. axe runs on the message box in
// both working states. With POCKET_DESIGN_DETECT (the path of impeccable's launcher) its detector scans the rendered
// page at both widths with a tab in use, and the findings are written beside the screenshots.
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
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-tabs-live-')));
const home = path.join(dir, 'home'), data = path.join(dir, 'data');
for (const d of [home, data, path.join(home, 'pocket-uploads'), path.join(dir, 'sessions'), path.join(dir, 'documents')]) fs.mkdirSync(d, { recursive: true });
const shots = process.env.POCKET_TABS_SHOTS || '/tmp/chrome-tabs-shots'; fs.mkdirSync(shots, { recursive: true });
const secret = 'chrome-tabs-live-secret', port = await freePort(), base = `http://127.0.0.1:${port}`;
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
  { tabId: 23, windowId: 2, window: 2, title: 'Accounts · Bank', site: 'secure.bank.example', active: false, blocked: 'never' },
];

const detect = process.env.POCKET_DESIGN_DETECT || '', debugPort = detect ? await freePort() : 0;
const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox', ...(debugPort ? ['--remote-debugging-port=' + debugPort] : [])] });
const errors = [], t0 = Date.now(), asks = [];
let extVersion = ''; // what the stand-in extension says it is: an old one first, then 0.4.0 with private windows allowed
let p = null, stop = false;
try {
  assert.equal((await call('/settings', { bridge: true })).status, 200);
  const paired = (await call('/bridge/devices', { name: 'Office desktop' })).body;
  assert.ok(paired?.token, 'connected a browser');
  const ext = (q, body) => call(q, body, { authorization: 'Bearer ' + paired.token, origin: EXT });
  const started = await call('/new', { provider: 'claude', cwd: repo, text: 'Check the lens on this camera against the quote', approvalMode: 'full' });
  const id = started.body.id; assert.ok(id, 'conversation started');
  for (let i = 0; ; i++) { const b = (await call('/session/' + id)).body; if (b && !b.active && b.state?.kind !== 'running') break; if (i > 400) throw new Error('the first reply did not end'); await sleep(50); }

  // The stand-in extension: answers the tab list, and reports that Chrome could not come forward for an ask.
  (async () => {
    while (!stop) {
      const r = await ext('/bridge/poll?wait=5' + extVersion).catch(() => null);
      for (const m of r?.body?.msgs || []) {
        if (m.type === 'tabs') await ext('/bridge/reply', { id: m.id, ok: true, data: { tabs: TABS } });
        if (m.type === 'ask') { asks.push(m.request); await ext('/bridge/request/' + m.request.id, { state: 'fallback' }); }
      }
      if (!r) await sleep(200);
    }
  })();

  p = await browser.newPage(); p.setDefaultTimeout(15000);
  p.on('pageerror', x => errors.push(x.message));
  await p.setBypassCSP(true); // the real server's CSP blocks the injected axe
  await p.setCookie({ name: 'pc_auth', value: cookie, url: base });
  await p.setViewport({ width: 1440, height: 900 });
  await p.goto(base + '/#/chat/' + id); await p.waitForSelector('#box');
  // A picture of what the owner sees once things settle: the sheet has faded in, and the toast is out of the way.
  const shot = async name => {
    await p.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => { }))));
    await p.evaluate(() => document.querySelector('#toast')?.classList.remove('show'));
    await sleep(120);
    await p.screenshot({ path: path.join(shots, name + '.png') });
  };
  const attach = async () => (await call('/chrome/state?session=' + id)).body.attach;
  const scan = async name => {
    if (!await p.evaluate(() => typeof axe !== 'undefined')) await p.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    assert.deepEqual(await p.evaluate(async () => (await axe.run('#comp')).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => [n.target, n.any?.[0]?.message || '']) }))), [], 'axe: ' + name);
    if (!detect) return;
    const r = spawnSync(detect, ['detect', '--json', '--cdp', String(debugPort), '--target', '/#/chat/'], { encoding: 'utf8', timeout: 120000 });
    fs.writeFileSync(path.join(shots, 'design-' + name + '.json'), r.stdout || JSON.stringify({ error: r.stderr || String(r.error || 'no output') }));
    assert.notEqual(r.status, 1, 'the design detector could not scan ' + name + ': ' + (r.stderr || '').slice(0, 300));
  };
  const clickTakeBack = () => p.evaluate(() => { const b = [...document.querySelectorAll('.tab-live button')].find(x => /Take back control/.test(x.textContent)); if (!b) return false; b.click(); return true; });

  console.log('Chrome tabs: idle, the globe sits beside the paperclip and the picker lists the browser\'s tabs');
  await p.waitForSelector('#composer-actions #c-tab');
  assert.equal(await p.$eval('#c-tab', b => b.previousElementSibling?.id || ''), 'c-att', 'the globe follows the paperclip');
  await p.click('#c-tab'); await p.waitForSelector('.tab-list .opt');
  const rows = await p.$$eval('.tab-list .opt', els => els.map(e => [e.innerText.replace(/\s+/g, ' ').trim(), e.getAttribute('aria-disabled')]));
  assert.equal(rows.length, 4);
  assert.ok(rows.some(r => /Pocket/.test(r[0]) && r[1] === 'true'), 'Pocket\'s own tab cannot be chosen');
  assert.ok(rows.some(r => /Bank/.test(r[0]) && r[1] === 'true'), 'a never-touch site cannot be chosen');
  await shot('idle-picker-1440');

  console.log('Chrome tabs: the ask, the toolbar-button fallback, the strip and Take back control');
  await p.click('.tab-list .opt[data-i="0"]'); await p.click('.tab-acts [data-act="use"]');
  await p.waitForFunction(() => /Click the Pocket button in Chrome on Office desktop/.test(document.querySelector('#tab-wait-line')?.innerText || ''));
  assert.equal(asks[0]?.site, 'cams.example.com'); assert.equal(asks[0]?.tabId, 11);
  assert.equal((await ext('/bridge/request/' + asks[0].id + '/allow', { tabId: 11, site: 'cams.example.com', title: 'XNV-8082R camera specifications' })).status, 200);
  await p.waitForFunction(() => /Controlling Chrome tab: XNV-8082R camera specifications/.test(document.querySelector('#attrow .tab-live')?.innerText || ''));
  await p.waitForFunction(() => !document.querySelector('.tab-sheet'));
  await shot('idle-in-use-1440');
  assert.equal(await clickTakeBack(), true);
  await p.waitForFunction(() => !document.querySelector('.tab-live'));
  assert.equal(await attach(), null);

  console.log('Chrome tabs: while a reply runs, the globe sits in the Working row before Stop');
  await p.type('#box', 'Keep going on the lens question __HANG__'); await p.click('#send');
  await p.waitForSelector('.workrow #stopb');
  await p.waitForSelector('.workrow #c-tab');
  assert.equal(await p.$('#composer-actions'), null, 'no paperclip row while a reply runs');
  assert.equal(await p.$eval('#c-tab', b => b.nextElementSibling?.id || ''), 'stopb', 'the globe is the control before Stop');
  assert.equal(await p.$eval('#c-tab', b => b.classList.contains('wbell') && !b.classList.contains('on')), true, 'it is a Working row icon, not lit with no tab under control');
  const size = await p.$eval('#c-tab', b => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
  assert.ok(size[0] >= 44 && size[1] >= 44, 'a 44px target: ' + size);
  await shot('working-1440');
  await p.click('#c-tab'); await p.waitForSelector('.tab-list .opt');
  assert.equal((await p.$$('.tab-list .opt')).length, 4, 'the picker opens mid-reply');
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.tab-sheet'));

  console.log('Chrome tabs: control of a tab given from the extension\'s popup mid-reply shows under the Working row with Take back control');
  assert.equal((await ext('/bridge/tab/attach', { session: id, tabId: 12, site: 'books.example.com', title: 'Quote 1204 · Books' })).status, 200);
  await p.waitForFunction(() => /Controlling Chrome tab: Quote 1204 · Books/.test(document.querySelector('#tabrow .tab-live')?.innerText || ''));
  await p.waitForFunction(() => document.querySelector('#c-tab')?.classList.contains('on'));
  assert.equal(await p.$eval('#tabrow', r => r.previousElementSibling?.classList.contains('workrow')), true, 'the strip sits under the Working row');
  await shot('working-in-use-1440'); await scan('working-in-use-1440');
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await p.waitForSelector('.workrow #c-tab');
  const phone = await p.evaluate(() => {
    const r = document.querySelector('#tabrow .tab-live').getBoundingClientRect(), b = [...document.querySelectorAll('#tabrow .tab-live button')].pop().getBoundingClientRect();
    return { right: Math.round(r.right), width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth, takeBackVisible: b.width > 0 && b.right <= innerWidth && b.left >= 0 };
  });
  assert.equal(phone.overflow, false, 'no sideways scroll at 390'); assert.ok(phone.right <= phone.width, 'the strip fits at 390'); assert.equal(phone.takeBackVisible, true, 'Take back control is on screen at 390');
  await shot('working-in-use-390'); await scan('working-in-use-390');
  await p.setViewport({ width: 1440, height: 900 });
  await p.waitForSelector('#tabrow .tab-live');
  assert.equal(await clickTakeBack(), true);
  await p.waitForFunction(() => !document.querySelector('.tab-live'));
  await p.waitForFunction(() => !document.querySelector('#c-tab')?.classList.contains('on'));
  assert.equal(await attach(), null, 'Take back control mid-reply ended it on the server');

  console.log('Chrome tabs: Stop returns the globe to the paperclip row');
  await p.click('#stopb');
  await p.waitForSelector('#composer-actions #c-tab');
  assert.equal(await p.$('.workrow'), null);
  assert.equal(await p.$eval('#c-tab', b => b.className), 'icon');

  console.log('All of Chrome: an older extension is told to update, 0.4.0 is offered both modes');
  const state = async () => (await call('/chrome/state?session=' + id)).body;
  assert.equal((await state()).devices[0].wide, false, 'an extension that sends no version is not offered the wide modes');
  await p.click('#c-tab'); await p.waitForSelector('.tab-list .opt');
  assert.equal(await p.$('[data-wide]'), null, 'no wide buttons for an old extension');
  assert.match(await p.$eval('.tab-sheet', e => e.innerText), /update Pocket for Chrome on Office desktop to 0\.4\.0 or later/);
  assert.equal((await call('/chrome/ask', { session: id, device: (await state()).devices[0].id, kind: 'chrome' })).body?.code, 'old_extension', 'and Pocket refuses the ask');
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.tab-sheet'));
  extVersion = '&v=0.4.0&inc=1';
  for (let i = 0; ; i++) { if ((await state()).devices[0].wide) break; if (i > 200) throw new Error('the newer extension never showed'); await sleep(50); }
  assert.equal((await state()).devices[0].incognito, true);
  await p.click('#c-tab'); await p.waitForSelector('#tab-wide [data-wide="chrome"]');
  assert.deepEqual(await p.$$eval('#tab-wide .trusted-row', rs => rs.map(r => [r.querySelector('.job-key-name').textContent, r.querySelector('button').textContent, r.querySelector('button').getAttribute('aria-label')])),
    [['All of Chrome', 'Give control', 'Give control of all of Chrome'], ['An agent browser', 'Start', 'Start an agent browser']]);
  assert.equal(await p.$eval('.tab-acts [data-act=log]', b => b.textContent), 'Activity');
  await shot('wide-picker-1440');

  console.log('All of Chrome: the ask waits on Chrome, the strip, Activity and Take back control');
  const before = asks.length;
  await p.click('#tab-wide [data-wide="chrome"]');
  await p.waitForFunction(() => /Click the Pocket button in Chrome on Office desktop, then Give control of all of Chrome/.test(document.querySelector('#tab-wait-line')?.innerText || ''));
  assert.equal(await p.$eval('.tab-sheet h2', h => h.textContent), 'All of Chrome');
  for (let i = 0; asks.length === before; i++) { if (i > 200) throw new Error('the extension never got the ask'); await sleep(50); }
  const wideAsk = asks[asks.length - 1];
  assert.equal(wideAsk.kind, 'chrome'); assert.equal(await attach(), null, 'no control until the click in Chrome');
  assert.equal((await ext('/bridge/request/' + wideAsk.id + '/allow', {})).status, 200);
  await p.waitForFunction(() => /Controlling all of Chrome on Office desktop/.test(document.querySelector('#attrow .tab-live')?.innerText || ''));
  await p.waitForFunction(() => !document.querySelector('.tab-sheet'));
  const lent = await attach(); assert.equal(lent.mode, 'chrome');
  assert.deepEqual(await p.$$eval('#attrow .tab-live button', bs => bs.map(b => b.innerText.trim())), ['Activity', 'Take back control']);
  await shot('wide-in-use-1440'); await scan('wide-in-use-1440');
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await p.waitForSelector('#attrow .tab-live');
  const narrow = await p.evaluate(() => {
    const bs = [...document.querySelectorAll('#attrow .tab-live button')].map(b => b.getBoundingClientRect());
    return { overflow: document.documentElement.scrollWidth > innerWidth, shown: bs.every(b => b.width > 0 && b.left >= 0 && b.right <= innerWidth) };
  });
  assert.equal(narrow.overflow, false, 'no sideways scroll at 390 with all of Chrome under control'); assert.equal(narrow.shown, true, 'Activity and Take back control are on screen at 390');
  await shot('wide-in-use-390'); await scan('wide-in-use-390');
  await p.setViewport({ width: 1440, height: 900 });
  await p.waitForSelector('#attrow .tab-live');
  await p.evaluate(() => document.querySelector('#attrow .tab-live [data-act=log]').click());
  await p.waitForFunction(() => /All of Chrome on Office desktop/.test(document.querySelector('.tab-sheet .sheet-name')?.innerText || ''));
  assert.match(await p.$eval('#tab-log-when', e => e.textContent), /^In use since \d+:\d\d\s?[AP]M\. Nothing done yet\.$/);
  assert.equal(await p.$('.tab-sheet .tab-log'), null, 'no list until it has done something');
  await shot('wide-activity-1440');
  // The list's layout, with a sample of actions over the server's answer (its own list is checked in bridge-routes).
  await p.evaluate(() => {
    const real = window.api, t = Date.now(); window.__api = real;
    const did = [['listed the open tabs', ''], ['switched to another tab', 'cams.example.com'], ['read the page', 'cams.example.com'], ['clicked “Specifications”', 'cams.example.com'], ['opened books.example.com in a new tab', 'books.example.com'], ['read the page', 'books.example.com']];
    window.api = (u, o) => /^\/chrome\/activity/.test(u) ? real(u, o).then(r => ({ ...r, attach: { ...r.attach, actions: 14, site: 'books.example.com' }, log: did.map(([d, site], i) => ({ at: t - (did.length - i) * 41000, did: d, site })) })) : real(u, o);
  });
  await p.click('#tab-log-again');
  await p.waitForFunction(() => document.querySelectorAll('.tab-sheet .tab-log li').length === 6);
  assert.match(await p.$eval('#tab-log-when', e => e.textContent), /14 actions, the last 6 shown, newest first\.$/);
  assert.deepEqual(await p.$eval('.tab-sheet .tab-log li', li => [...li.children].map(c => c.className)), ['at', 'did', 'on']);
  assert.equal(await p.$eval('.tab-sheet .tab-log li .did', e => e.textContent), 'read the page', 'newest first');
  await shot('wide-activity-sample-1440');
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 }); await shot('wide-activity-sample-390'); await p.setViewport({ width: 1440, height: 900 });
  await p.evaluate(() => { window.api = window.__api; delete window.__api; });
  await p.click('#tab-log-again');
  await p.waitForFunction(() => !document.querySelector('.tab-sheet .tab-log') && document.querySelector('#tab-log-back'));
  await p.evaluate(() => document.querySelector('#tab-log-back').click());
  await p.waitForFunction(() => !document.querySelector('.tab-live'));
  assert.equal(await attach(), null, 'Take back control in the Activity sheet ended it on the server');
  await p.waitForFunction(() => /you took back control/.test(document.querySelector('.tab-sheet')?.innerText || ''));
  assert.equal(await p.$('#tab-log-back'), null, 'an ended session has nothing to take back');
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.tab-sheet'));

  console.log('Agent browser: started from the popup it reads Agent browser and Take back control, and completing the conversation ends it');
  assert.equal((await ext('/bridge/tab/attach', { session: id, mode: 'agent', tabId: 31 })).status, 200);
  await p.waitForFunction(() => /Agent browser on Office desktop/.test(document.querySelector('#attrow .tab-live')?.innerText || ''));
  assert.deepEqual(await p.$$eval('#attrow .tab-live button', bs => bs.map(b => b.innerText.trim())), ['Activity', 'Take back control']);
  await shot('agent-in-use-1440');
  assert.equal((await call('/session/' + id + '/release', {})).status, 200);
  for (let i = 0; await attach(); i++) { if (i > 200) throw new Error('completing the conversation did not end the agent browser'); await sleep(50); }
  assert.equal((await call('/chrome/activity?session=' + id)).body.last?.reason, 'completed');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, chromeTabsLive: true, seconds: Math.round((Date.now() - t0) / 1000), screenshots: shots }));
} catch (x) { await p?.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => { }); console.error('Page URL:', p?.url(), 'Page errors:', errors); console.error('Server log tail:', logs.slice(-1500)); throw x; }
finally { stop = true; await browser.close(); server.kill('SIGKILL'); await exited; killStrays(data); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
