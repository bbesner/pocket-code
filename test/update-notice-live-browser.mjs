// The two update notices can be closed without acting on them. public/app.js runs against the real server.mjs on temp
// data. A browser that last saw an older build gets "Updated to Pocket Code …" with What's new and Close: Close takes the
// line away and opens nothing; What's new still opens the release notes. A window left open while the server moved to a
// newer build gets the clay notice with two buttons: Not now removes it and it stays away for that build (a later build
// asks again), by pointer and by keyboard; the notice itself still reloads. At 390 and 1280. Screenshots go to
// POCKET_UPDATE_SHOTS when it is set.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import puppeteer from 'puppeteer-core';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'update-notice-live-')));
for (const d of ['documents', 'sessions/w', 'data']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const shots = process.env.POCKET_UPDATE_SHOTS || ''; if (shots) fs.mkdirSync(shots, { recursive: true });
const secret = 'update-notice-live-secret', port = 19084, base = `http://127.0.0.1:${port}`;
const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX)_/.test(k)));
const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env: { ...cleanEnv(), POCKET_SKILLS: '0', PORT: String(port), POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_VOICE: 'off', POCKET_MEMSTEM: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: path.join(dir, 'data'), POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs') }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
let browser = null;
try {
  let up = false; for (let i = 0; i < 200 && !up; i++) { if (child.exitCode !== null) break; try { up = (await fetch(base + '/api/health')).ok; } catch { } if (!up) await sleep(50); }
  assert.ok(up, 'the test server starts: ' + logs.slice(-600));
  browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const errors = [];
  // The page believes it last ran an older build (so the update line shows), and the server's answer about its own build
  // is raised by window.__ahead (0 = the truth), which is how a window left open sees a newer build arrive.
  const open = async (name, width, height) => {
    const page = await browser.newPage(); await page.setViewport({ width, height });
    page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
    await page.setCookie({ name: 'pc_auth', value: cookie, url: base });
    await page.evaluateOnNewDocument(() => {
      try { localStorage.setItem('pc-seenv', '1'); } catch { }
      const real = window.fetch; window.__ahead = 0;
      window.fetch = async (u, o) => {
        const r = await real(u, o);
        if (String(u) !== '/api/about' || !window.__ahead) return r;
        const j = await r.json(); j.assetV = (Number(j.assetV) || 0) + window.__ahead;
        return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
      };
    });
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    return page;
  };
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };
  const box = (page, sel) => page.$eval(sel, e => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), left: r.left, right: r.right }; });
  const ask = page => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); }); // the app asks the server again when it comes back to the front
  const notice = page => page.$eval('.stale-banner', e => e.textContent).catch(() => null);

  for (const [name, width, height] of [['phone', 390, 844], ['desktop', 1280, 800]]) {
    const page = await open(name, width, height);
    // The update line: Close takes it away and nothing opens.
    await page.waitForSelector('#toast.show .toast-x', { timeout: 20000 });
    assert.match(await page.$eval('#toast', e => e.textContent), /^Updated to Pocket Code \d+\.\d+\.\d+What's new$/, `${name}: the update line names the version`);
    assert.equal(await page.$eval('#toast .toast-x', e => e.getAttribute('aria-label')), 'Close');
    const x = await box(page, '#toast .toast-x'); assert.ok(x.w >= 44 && x.h >= 44, `${name}: Close is a 44px target (${x.w}x${x.h})`);
    const line = await box(page, '#toast'); assert.ok(line.left >= 0 && line.right <= width, `${name}: the update line fits the screen`);
    const lines = await page.$eval('#toast', e => Math.round(e.getBoundingClientRect().height)); assert.ok(lines <= 64, `${name}: the update line is at most two lines, not a column (${lines}px)`);
    await sleep(250); await shot(page, `update-line-${name}`);
    await page.click('#toast .toast-x');
    await page.waitForFunction(() => !document.querySelector('#toast.show'));
    assert.equal(await page.$('#toast button'), null, `${name}: both buttons leave with the line`);
    assert.equal(await page.$('#s-notes'), null, `${name}: closing opens nothing`);

    // The newer-build notice: two buttons, and Not now keeps this build.
    await page.evaluate(() => { window.__ahead = 1; }); await ask(page);
    await page.waitForSelector('.stale-banner', { timeout: 15000 });
    const said = await notice(page); assert.match(said, /^New Pocket Code build \d+ is on the server \(you are on \d+\)\. Tap to reload\.$/);
    assert.equal(await page.$eval('.stale-close', e => e.getAttribute('aria-label')), 'Not now');
    const no = await box(page, '.stale-close'), go = await box(page, '.stale-reload'), bar = await box(page, '.stale-banner');
    assert.ok(no.w >= 44 && no.h >= 44, `${name}: Not now is a 44px target (${no.w}x${no.h})`); assert.ok(go.h >= 44, `${name}: the reload button is a 44px target`);
    assert.ok(bar.left >= 0 && bar.right <= width, `${name}: the notice fits the screen`);
    await shot(page, `newer-build-${name}`);
    await page.click('.stale-close');
    assert.equal(await page.$('.stale-banner'), null, `${name}: Not now removes the notice`);
    await ask(page); await sleep(3000);
    assert.equal(await page.$('.stale-banner'), null, `${name}: it stays away for the build it was closed on`);
    // A later build asks again; the keyboard closes it too.
    await page.evaluate(() => { window.__ahead = 2; }); await ask(page);
    await page.waitForSelector('.stale-banner', { timeout: 15000 });
    assert.notEqual(await notice(page), said, `${name}: a later build asks again, by its number`);
    await page.focus('.stale-close'); await page.keyboard.press('Enter');
    assert.equal(await page.$('.stale-banner'), null, `${name}: Enter on Not now removes it`);
    // The notice still reloads, and the update line still opens What's new.
    await page.evaluate(() => { window.__ahead = 3; }); await ask(page);
    await page.waitForSelector('.stale-reload', { timeout: 15000 });
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('.stale-reload')]);
    await page.waitForSelector('#toast.show .toast-act', { timeout: 20000 });
    await page.click('#toast .toast-act');
    await page.waitForSelector('#s-notes[open]', { timeout: 10000 });
    await page.close();
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('update-notice-live-browser: ok');
} catch (e) {
  console.error(e.stack || e); if (logs) console.error(logs.slice(-800)); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => { });
  if (child.exitCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
