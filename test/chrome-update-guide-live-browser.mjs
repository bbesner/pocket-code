// Updating Pocket for Chrome as three steps (1.164). public/app.js runs against the real server.mjs on temp data; only
// /api/cli-updates is answered here, so a browser can run an old version, go away and come back on the new one. The
// folder is a real one (the browser's private file system) behind a stand-in for the folder window, so the files are
// really written. Covers: the steps opening by themselves when nothing else has an update, the copied address, a wrong
// folder, the right one, Reload, the browser being away for a moment, closing Updates part way, a phone, a browser that
// cannot edit folders, an "Available" older than what is installed, axe, light and dark, 390 and 1440. Screenshots go
// to POCKET_GUIDE_SHOTS when it is set.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-guide-live-')));
for (const d of ['documents', 'sessions/w', 'data']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const shots = process.env.POCKET_GUIDE_SHOTS || ''; if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = 'chrome-guide-live-secret', port = 19087, base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX)_/.test(k)));
const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_VOICE: 'off', POCKET_MEMSTEM: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs') }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });

const manifest = version => JSON.stringify({ name: 'Pocket for Chrome', version, manifest_version: 3, background: { service_worker: 'background.js' }, action: { default_popup: 'popup.html' } });
const b64 = s => Buffer.from(s).toString('base64');
const pkg = { version: '0.6.2', files: [{ path: 'manifest.json', data: b64(manifest('0.6.2')) }, { path: 'background.js', data: b64('new worker') }, { path: 'popup.html', data: b64('new popup') }, { path: 'lib/badge.js', data: b64('new badge') }] };
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
let browser = null;
try {
  let up = false; for (let i = 0; i < 200 && !up; i++) { if (child.exitCode !== null) break; try { up = (await fetch(base + '/api/health')).ok; } catch { } if (!up) await sleep(50); }
  assert.ok(up, 'the test server starts: ' + logs.slice(-600));
  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const errors = [];
  const office = { id: 'bd-office', name: 'Office desktop', installed: '0.6.0', available: true };
  const fresh = () => ({ enabled: true, timeZone: 'America/New_York', hour: 4, checkedAt: Date.now(), checking: false, job: null,
    pocket: { key: 'pocket', name: 'Pocket Code', enabled: true, installed: '1.164.0', latest: '1.162.0', available: false, notes: 'https://example.com/notes', guide: 'https://example.com/guide' },
    providers: [{ key: 'claude', name: 'Claude Code', installed: '2.1.0', latest: '2.1.0', available: false, canUpgrade: true, notes: 'https://example.com/claude' }],
    chrome: { latest: '0.6.2', tag: 'v1.164.0', error: '', devices: [{ ...office }] } });

  const open = async (name, { width, height, agent, theme = 'dark', picker = true }) => {
    const page = await browser.newPage(); const state = { now: fresh(), failFiles: false };
    await page.setViewport({ width, height, isMobile: width < 700, hasTouch: width < 700 });
    if (agent) await page.setUserAgent({ userAgent: agent, platform: /iPhone/.test(agent) ? 'iPhone' : 'Win32' });
    page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.evaluateOnNewDocument((theme, picker) => {
      try { localStorage.setItem('pc-theme', JSON.stringify(theme)); } catch { }
      window.__copied = []; window.__pick = 'extension';
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__copied.push(t); } } });
      if (!picker) { delete window.showDirectoryPicker; return; }
      window.showDirectoryPicker = async o => {
        window.__asked = o;
        if (window.__pick === 'cancel') throw new DOMException('The user aborted a request.', 'AbortError');
        return (await navigator.storage.getDirectory()).getDirectoryHandle(window.__pick, { create: true });
      };
    }, theme, picker);
    await page.setBypassCSP(true); // axe is test-only and the real server's CSP blocks it
    await page.setRequestInterception(true);
    page.on('request', req => {
      const url = new URL(req.url()); if (!url.pathname.startsWith('/api/cli-updates')) return req.continue();
      if (url.pathname.endsWith('/files')) return state.failFiles ? req.respond({ status: 502, contentType: 'application/json', body: '{}' }) : req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(pkg) });
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(state.now) });
    });
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof openCliUpdates === 'function' && document.querySelector('#app .scroll, #app main'));
    return { page, state };
  };
  const review = async page => { await page.evaluate(() => { openCliUpdates(); }); await page.waitForSelector('#chrome-update-row .cli-update-row'); await sleep(350); };
  const text = (page, sel) => page.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim());
  // The sheet's buttons stay at its bottom edge, over whatever is there: bring a control clear of them first, as a person does.
  const press = async (page, sel) => { await page.$eval(sel, e => e.scrollIntoView({ block: 'center' })); await page.click(sel); };
  const seen = (page, sel) => page.$eval(sel, e => e.getClientRects().length > 0).catch(() => false);
  const says = (page, sel, want) => page.waitForFunction((s, w) => document.querySelector(s)?.textContent.includes(w), { timeout: 10000 }, sel, want);
  const axe = async (page, name) => {
    await page.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    const found = await page.evaluate(async () => axe.run('.cli-updates-sheet', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } }));
    assert.deepEqual(found.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target + ' ' + n.failureSummary) })), [], name + ': axe');
  };
  // The whole row in one picture: the sheet scrolls, so it is let out to its full height for the shot.
  const shot = async (page, name) => {
    if (!shots) return;
    const view = page.viewport();
    await page.evaluate(() => document.querySelector('#chrome-update-row').scrollIntoView());
    await page.screenshot({ path: path.join(shots, name + '.png') });
    await page.setViewport({ ...view, height: 3000 }); await sleep(150);
    await (await page.$('.cli-updates-sheet')).screenshot({ path: path.join(shots, name + '-full.png') });
    await page.setViewport(view); await sleep(150);
  };
  const folder = (page, name, files) => page.evaluate(async (name, files) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
    for (const [file, body] of Object.entries(files)) { const w = await (await root.getFileHandle(file, { create: true })).createWritable(); await w.write(body); await w.close(); }
  }, name, files);
  const read = (page, name, file) => page.evaluate(async (name, file) => {
    let at = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
    const parts = file.split('/'); for (const p of parts.slice(0, -1)) at = await at.getDirectoryHandle(p);
    return (await (await at.getFileHandle(parts.at(-1))).getFile()).text();
  }, name, file);

  for (const theme of ['dark', 'light']) {
    const name = 'desktop ' + theme, { page, state } = await open(name, { width: 1440, height: 900, agent: WINDOWS, theme });
    await folder(page, 'extension', { 'manifest.json': manifest('0.6.0'), 'background.js': 'old worker', 'popup.html': 'old popup', 'mine.txt': 'keep' });
    await folder(page, 'downloads', { 'holiday.txt': 'not an extension' });
    await folder(page, 'older-copy', { 'manifest.json': manifest('0.5.0'), 'background.js': 'x', 'popup.html': 'x' });
    await review(page);

    // Nothing else has an update, so the steps are already open, in order, with Chrome's buttons pictured.
    assert.equal(await page.$eval('[data-steps]', e => e.getAttribute('aria-expanded')), 'true', name + ': the steps open by themselves');
    assert.deepEqual(await page.$$eval('.chrome-steps h4', es => es.map(e => e.textContent)), ['Find the folder Chrome uses', 'Put the new files in that folder', 'Reload it in Chrome']);
    await page.waitForFunction(() => [...document.querySelectorAll('.chrome-step-shot')].every(i => i.complete && i.naturalWidth > 400));
    assert.equal(await page.$$eval('.chrome-step-shot[alt*="circled"]', es => es.length), 3, name + ': three pictures, described');
    const guide = await text(page, '.chrome-steps');
    for (const said of ['Loaded from', 'Alt+D', 'Ctrl+C', 'Ctrl+V', 'Select Folder', 'It can look empty there', 'round arrow']) assert.ok(guide.includes(said), `${name}: the steps say "${said}"`);
    // An older "Available" is not offered next to a newer installed version.
    assert.ok(!(await text(page, '#pocket-update-row')).includes('1.162.0'), name + ': an earlier release is not shown as available');
    assert.match(await text(page, '#pocket-update-row'), /Installed: 1\.164\.0/);

    assert.equal(await seen(page, '#cli-upgrade'), false, name + ': Upgrade selected is for the CLIs, and none has an update');
    await press(page, '[data-copy-address]');
    assert.deepEqual(await page.evaluate(() => window.__copied), ['chrome://extensions']);
    await says(page, '[data-copy-address]', 'Copied');
    await page.evaluate(() => document.querySelector('#toast')?.classList.remove('show'));
    await axe(page, name); await shot(page, `steps-${theme}`);

    // The steps stay where they are while the sheet refreshes: same elements, same focus.
    await page.evaluate(() => { const b = document.querySelector('[data-folder]'); window.__row = b; b.focus(); });
    await sleep(2500);
    assert.ok(await page.evaluate(() => window.__row.isConnected && document.activeElement === window.__row), name + ': a refresh never takes the steps away');

    // Cancelled, wrong folder, another version, and a failed download: each says what to do and changes nothing.
    const pick = async where => { await page.evaluate(w => { window.__pick = w; }, where); await press(page, '[data-folder]'); };
    await pick('cancel'); await says(page, '[data-result]', 'No folder was chosen. Nothing changed.');
    await pick('downloads'); await says(page, '[data-result]', 'That is not the Pocket for Chrome folder. Nothing changed.');
    await pick('older-copy'); await says(page, '[data-result]', 'a different version from the one Chrome is running');
    state.failFiles = true; await pick('extension'); await says(page, '[data-result]', 'Could not get the new version. Check that Chrome is open on Office desktop'); state.failFiles = false;
    assert.equal(await read(page, 'extension', 'background.js'), 'old worker');
    assert.ok((await text(page, '[data-reload]')).startsWith('Office desktop runs 0.6.0 now.'));

    await pick('extension'); await says(page, '[data-result]', '0.6.2 is in the folder. Now do step 3.');
    assert.deepEqual(await page.evaluate(() => window.__asked), { id: 'pocket-chrome-update', mode: 'readwrite' });
    assert.equal(JSON.parse(await read(page, 'extension', 'manifest.json')).version, '0.6.2');
    assert.equal(await read(page, 'extension', 'background.js'), 'new worker'); assert.equal(await read(page, 'extension', 'lib/badge.js'), 'new badge'); assert.equal(await read(page, 'extension', 'mine.txt'), 'keep');
    await says(page, '[data-reload]', 'The new files are in place. Office desktop still runs 0.6.0.');
    await page.$eval('[data-reload]', e => e.scrollIntoView({ block: 'center' })); await axe(page, name + ' waiting');
    if (shots) await page.screenshot({ path: path.join(shots, `waiting-${theme}.png`) });

    if (theme === 'dark') {
      // Chrome is away for a moment while it reloads; the row stays, then says it is done.
      state.now.chrome = null; await sleep(2500);
      assert.ok(await seen(page, '[data-reload]'), name + ': the steps stay while the browser is away');
      state.now.chrome = { ...fresh().chrome, devices: [{ ...office, installed: '0.6.2', available: false }] };
      await says(page, '[data-done]', 'Done. Office desktop is running 0.6.2.');
      assert.equal(await seen(page, '.chrome-steps'), false, name + ': the steps leave when it is done');
      assert.match(await text(page, '[data-version]'), /^Installed: 0\.6\.2 · Up to date$/);
      await axe(page, name + ' done'); await shot(page, 'done');
    } else {
      // Updates is closed before Reload, and the browser is away when it opens again.
      await page.keyboard.press('Escape'); state.now.chrome = null;
      await page.evaluate(() => { openCliUpdates(); }); await says(page, '[data-reload]', 'The new files are in place.');
      state.now.chrome = { ...fresh().chrome, devices: [{ ...office, installed: '0.6.2', available: false }] };
      await says(page, '[data-done]', 'Done. Office desktop is running 0.6.2.');
      await page.keyboard.press('Escape'); await page.evaluate(() => { openCliUpdates(); }); await says(page, '[data-version]', 'Up to date');
      assert.equal(await seen(page, '[data-done]'), false, name + ': done is said once');
    }
    await page.close();
  }

  {
    // Something else has an update too: the steps wait behind their button. Two browsers are told apart by name.
    const { page, state } = await open('two', { width: 1440, height: 900 });
    state.now.providers[0] = { ...state.now.providers[0], latest: '2.2.0', available: true };
    state.now.chrome.devices.push({ id: 'bd-laptop', name: 'Travel <laptop>', installed: '', available: true });
    await review(page);
    assert.deepEqual(await page.$$eval('[data-steps]', es => es.map(e => e.getAttribute('aria-expanded') + ' ' + e.textContent)), ['false Show the steps', 'false Show the steps']);
    assert.equal(await seen(page, '.chrome-steps'), false); assert.ok(await seen(page, '#cli-upgrade'));
    await page.focus('[data-steps]'); await page.keyboard.press('Enter');
    assert.ok(await seen(page, '.chrome-steps')); assert.equal(await text(page, '[data-steps]'), 'Hide the steps');
    assert.ok(!(await text(page, '.chrome-steps')).includes('Ctrl+V'), 'the Windows keys are only for Windows');
    const rows = await page.$$eval('#chrome-update-row .cli-update-row', es => es.map(e => e.textContent.replace(/\s+/g, ' ')));
    assert.ok(rows[1].startsWith('Travel <laptop> Update availableInstalled: Earlier than 0.4 · Available: 0.6.2'), rows[1].slice(0, 90)); // 1.180: the amber mark sits beside the name assert.ok(rows[1].includes('Open an ordinary Chrome window on Travel <laptop>.'));
    assert.equal(new Set(await page.$$eval('#chrome-update-row [id]', es => es.map(e => e.id))).size, 2, 'the two sets of steps have their own ids');
    // Only the browser that went away keeps its row; one that is up to date and goes offline leaves.
    state.now.chrome.devices = [{ ...office, installed: '0.6.2', available: false }]; await says(page, '[data-done]', 'Done. Office desktop is running 0.6.2.');
    await page.close();
  }
  {
    // A browser that cannot edit folders gets the ZIP as step 2.
    const { page } = await open('no folder access', { width: 1440, height: 900, picker: false });
    await review(page);
    assert.equal(await page.$('[data-folder]'), null); assert.equal(await page.$('.chrome-zip'), null);
    assert.ok(await seen(page, '[data-zip]')); assert.equal(await page.$eval('[data-zip]', e => new URL(e.href).pathname), '/api/cli-updates/chrome/v1.164.0/zip');
    await axe(page, 'no folder access'); await shot(page, 'zip'); await page.close();
  }
  {
    // On a phone there is nothing to do but go to that computer; a narrow window on a computer still gets the steps.
    const { page } = await open('phone', { width: 390, height: 844, agent: PHONE });
    await review(page);
    assert.equal(await page.$('[data-steps]'), null);
    assert.match(await text(page, '[data-guide]'), /done on Office desktop, not on a phone\. Open Pocket in Chrome there, then Settings → Help & updates → Updates/);
    await axe(page, 'phone'); await shot(page, 'phone'); await page.close();
    const narrow = await open('narrow', { width: 390, height: 844, agent: WINDOWS });
    await review(narrow.page);
    assert.ok(await narrow.page.evaluate(() => { const s = document.querySelector('.cli-updates-sheet'); return s.scrollWidth <= s.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), 'the steps fit a narrow window');
    const small = await narrow.page.$$eval('#chrome-update-row button, #chrome-update-row a, #chrome-update-row summary', es => es.filter(e => e.getClientRects().length).map(e => [e.textContent, Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => h < 44));
    assert.deepEqual(small, [], 'touch targets are 44px'); await axe(narrow.page, 'narrow'); await shot(narrow.page, 'narrow'); await narrow.page.close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('chrome-update-guide-live-browser: ok');
} catch (e) {
  console.error(e.stack || e); if (logs) console.error(logs.slice(-800)); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => { });
  if (child.exitCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
