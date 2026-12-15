// Control of Chrome that nothing uses (1.163), the app on the real server with a stand-in extension and a short limit.
//
// The message box says control ended and why, with Give control again and a close button. Give control again asks Chrome for
// the same thing (all of Chrome straight away, a tab through the list); the close button removes the notice on the server,
// so it stays gone after a reload. With the browser offline the notice only says what happened.
//
// Screenshots go to POCKET_IDLE_SHOTS (default /tmp/chrome-idle-shots), at 1440 and 390, dark and light. axe runs on the
// message box. With POCKET_DESIGN_DETECT (the path of impeccable's launcher) its detector scans the page at both widths,
// and the findings are written beside the screenshots.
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
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-idle-live-')));
const home = path.join(dir, 'home'), data = path.join(dir, 'data');
for (const d of [home, data, path.join(home, 'pocket-uploads'), path.join(dir, 'sessions'), path.join(dir, 'documents')]) fs.mkdirSync(d, { recursive: true });
const shots = process.env.POCKET_IDLE_SHOTS || '/tmp/chrome-idle-shots'; fs.mkdirSync(shots, { recursive: true });
const secret = 'chrome-idle-live-secret', port = await freePort(), base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...env, HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_UPDATE_CHECK: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
  POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data,
  POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_TEST_CALLS: path.join(dir, 'calls'), POCKET_INBOX_RUNNER: '0', CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'),
  POCKET_TEST_IDLE_MS: '7000', POCKET_DEFAULT_CWD: repo, // the bridge finds a conversation through the list, which leaves out folders under /tmp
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
const extVersion = '&v=0.6.0&inc=1';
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
  const state = async () => (await call('/chrome/state?session=' + id)).body;
  const scan = async name => {
    if (!await p.evaluate(() => typeof axe !== 'undefined')) await p.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    assert.deepEqual(await p.evaluate(async () => (await axe.run('#comp')).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => [n.target, n.any?.[0]?.message || '']) }))), [], 'axe: ' + name);
    if (!detect) return;
    const r = spawnSync(detect, ['detect', '--json', '--cdp', String(debugPort), '--target', '/#/chat/'], { encoding: 'utf8', timeout: 120000 });
    fs.writeFileSync(path.join(shots, 'design-' + name + '.json'), r.stdout || JSON.stringify({ error: r.stderr || String(r.error || 'no output') }));
    assert.notEqual(r.status, 1, 'the design detector could not scan ' + name + ': ' + (r.stderr || '').slice(0, 300));
  };
  const words = () => p.$eval('#attrow .tab-idle .n', e => e.textContent.trim()).catch(() => '');
  const buttons = () => p.$$eval('#attrow .tab-idle button', bs => bs.map(b => b.innerText.trim() || b.getAttribute('aria-label')));
  const lend = async body => { for (let i = 0; ; i++) { const r = await ext('/bridge/tab/attach', { session: id, ...body }); if (r.status === 200) return; if (i > 100) throw new Error('not given: ' + JSON.stringify(r.body)); await sleep(50); } };
  const desk = () => p.setViewport({ width: 1440, height: 900 }), phone = () => p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const fits = () => p.evaluate(() => {
    const strip = document.querySelector('#attrow .tab-idle'), n = strip.querySelector('.n'), bs = [...strip.querySelectorAll('button')].map(b => b.getBoundingClientRect());
    const x = strip.querySelector('.tab-idle-x').getBoundingClientRect(), t = n.getBoundingClientRect();
    return { closeBeside: x.left >= t.right - 1 && x.top < t.bottom && x.bottom > t.top, side: document.documentElement.scrollWidth > innerWidth, cut: n.scrollWidth > n.clientWidth + 1, shown: bs.every(b => b.left >= 0 && b.right <= innerWidth), small: Math.round(Math.min(...bs.flatMap(b => [b.width, b.height]))) };
  });

  console.log('Chrome idle: control of all of Chrome that nothing uses ends, and the message box says why');
  await lend({ mode: 'chrome' });
  await p.waitForFunction(() => /Controlling all of Chrome on Office desktop/.test(document.querySelector('#attrow .tab-live')?.innerText || ''));
  await p.waitForSelector('#attrow .tab-idle');
  assert.equal(await words(), 'Control of Chrome ended: not used for 1 hour');
  assert.deepEqual(await buttons(), ['Give control again', 'Dismiss']);
  assert.equal((await state()).attach, null);
  assert.equal(await p.$eval('#c-tab', b => b.classList.contains('on')), false, 'the globe is not lit');
  let f = await fits(); assert.deepEqual([f.side, f.cut, f.shown, f.closeBeside], [false, false, true, true]);
  for (const mode of ['dark', 'light']) { await p.evaluate(m => PocketTheme.setPreference(m), mode); await shot('idle-1440-' + mode); await scan('idle-1440-' + mode); }
  await phone(); await p.waitForSelector('#attrow .tab-idle');
  f = await fits(); assert.deepEqual([f.side, f.cut, f.shown, f.closeBeside], [false, false, true, true], 'fits at 390'); assert.ok(f.small >= 44, '44px targets on a phone: ' + f.small);
  for (const mode of ['light', 'dark']) { await p.evaluate(m => PocketTheme.setPreference(m), mode); await shot('idle-390-' + mode); await scan('idle-390-' + mode); }
  await p.setViewport({ width: 320, height: 700, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  f = await fits(); assert.deepEqual([f.side, f.cut, f.shown, f.closeBeside], [false, false, true, true], 'fits at 320'); await shot('idle-320');
  await desk(); await p.waitForSelector('#attrow .tab-idle');

  console.log('Chrome idle: Give control again asks Chrome for the same thing, and nothing starts before the click there');
  await p.click('#attrow .tab-idle [data-act=again]');
  await p.waitForFunction(() => /Office desktop/.test(document.querySelector('#tab-wait-line')?.innerText || ''));
  assert.deepEqual([asks.length, asks[0].kind, asks[0].session], [1, 'chrome', id]);
  assert.equal((await state()).attach, null, 'only asked');
  assert.equal((await ext('/bridge/request/' + asks[0].id + '/allow', {})).status, 200);
  await p.waitForFunction(() => /Controlling all of Chrome/.test(document.querySelector('#attrow .tab-live')?.innerText || '') && !document.querySelector('.tab-sheet'));
  assert.equal(await p.$('.tab-idle'), null, 'the notice is gone');

  console.log('Chrome idle: the close button removes the notice for good');
  await p.waitForSelector('#attrow .tab-idle');
  await p.click('#attrow .tab-idle [data-act=seen]');
  await p.waitForFunction(() => !document.querySelector('.tab-idle'));
  assert.equal((await state()).idle, undefined);
  await p.reload(); await p.waitForSelector('#composer-actions #c-tab'); await sleep(600);
  assert.equal(await p.$('.tab-idle'), null, 'still gone after a reload');

  console.log('Chrome idle: a tab says so in its own words, and Give control again opens the list');
  await lend({ tabId: 11, site: 'cams.example.com', title: 'Camera specifications' });
  await p.waitForFunction(() => /Control of the Chrome tab ended/.test(document.querySelector('#attrow .tab-idle')?.innerText || ''));
  await p.click('#attrow .tab-idle [data-act=again]');
  await p.waitForSelector('.tab-list .opt');
  assert.equal(asks.length, 1, 'nothing asked until a tab is picked');
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.tab-sheet'));

  console.log('Chrome idle: the agent browser, and the time the owner chose');
  assert.equal((await call('/settings', { bridgeIdleMinutes: 15 })).status, 200);
  await lend({ mode: 'agent', tabId: 31 });
  await p.waitForFunction(() => /The agent browser closed: not used for 15 minutes/.test(document.querySelector('#attrow .tab-idle')?.innerText || ''));

  console.log('Chrome idle: a running reply keeps control past the limit');
  await p.type('#box', 'Keep going __HANG__'); await p.click('#send'); await p.waitForSelector('.workrow #stopb');
  await lend({ mode: 'chrome' });
  await sleep(9000);
  assert.equal((await state()).attach?.mode, 'chrome', 'kept while the reply runs');
  assert.match(await p.$eval('#tabrow .tab-live', e => e.innerText), /Controlling all of Chrome/);
  await p.click('#stopb');
  await p.waitForFunction(() => /Control of Chrome ended: not used for 15 minutes/.test(document.querySelector('#attrow .tab-idle')?.innerText || ''));

  console.log('Chrome idle: with that browser offline there is nothing to press but the close button');
  // As the state answers once the browser has not been seen for 45 seconds, without the wait.
  await p.evaluate(() => { const real = window.api; window.__api = real; window.api = (u, o) => /^\/chrome\/state/.test(u) ? real(u, o).then(r => ({ ...r, devices: r.devices.map(d => ({ ...d, reachable: false })) })) : real(u, o); });
  await p.waitForFunction(() => document.querySelectorAll('#attrow .tab-idle button').length === 1);
  assert.deepEqual(await buttons(), ['Dismiss']);
  await shot('idle-offline-1440');
  await p.evaluate(() => { window.api = window.__api; delete window.__api; });

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, chromeIdleLive: true, seconds: Math.round((Date.now() - t0) / 1000), screenshots: shots }));
} catch (x) { await p?.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => { }); console.error('Page URL:', p?.url(), 'Page errors:', errors); console.error('Server log tail:', logs.slice(-1500)); throw x; }
finally { stop = true; await browser.close(); server.kill('SIGKILL'); await exited; killStrays(data); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
