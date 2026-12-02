// Pocket for Chrome 0.4.0: the popup and Options as pages, in a real Chromium, against the preview's stand-in for
// chrome.* (chrome-extension/tools/preview). What a unit test of the worker cannot see: a button that stays dead after
// its first use, a row that is missing, a name a voice user cannot say, a title that widens the popup.
// Skipped when no Chromium is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

const chromium = process.env.CHROMIUM || path.join(os.homedir(), '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome');
const serve = path.resolve(import.meta.dirname, '../chrome-extension/tools/preview/serve.mjs');
const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const until = async (fn, what, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return; await new Promise(r => setTimeout(r, 40)); } assert.fail('never: ' + what); };

test('the popup and Options in a real Chromium, on the preview stand-in', { timeout: 120_000, skip: fs.existsSync(chromium) ? false : 'no Chromium at ' + chromium }, async t => {
  const { default: puppeteer } = await import('puppeteer-core');
  const port = await freePort();
  const server = spawn(process.execPath, [serve, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => server.kill());
  await new Promise(r => server.stdout.once('data', r));
  const browser = await puppeteer.launch({ executablePath: chromium, headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const base = `http://127.0.0.1:${port}`;
  const open = async (file, query, width = 360) => {
    const p = await browser.newPage(); p.errors = [];
    p.on('pageerror', e => p.errors.push(e.message));
    await p.setViewport({ width, height: 640 });
    await p.goto(`${base}/${file}${query}`, { waitUntil: 'networkidle0' });
    return p;
  };
  const rows = p => p.$$eval('#lend .lend-row', l => l.map(x => [x.id, x.querySelector('button')?.textContent || '', x.querySelector('button')?.getAttribute('aria-label') || '']));

  await t.test('Options: Take everything back works a second time', async () => {
    const p = await open('options.html', '?pocket=quiet&lent=chrome&inc=on', 900);
    const two = () => p.evaluate(async () => {
      const now = Date.now(), who = { session: '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44', conversation: 'Lox Club camera outage', boot: 'preview' };
      await chrome.storage.local.set({ pocketAttaches: {
        ta_one: { id: 'ta_one', mode: 'chrome', tabId: 2, windowId: 1, site: '', pattern: '<all_urls>', since: now, opened: [], ...who },
        ta_two: { id: 'ta_two', mode: 'agent', tabId: 41, windowId: 9, site: '', pattern: '<all_urls>', since: now, opened: [41], ...who } } });
    });
    for (const round of [1, 2]) {
      await two();
      await until(() => p.$eval('#lent-acts', x => !x.hidden), 'Take everything back shows with two things lent');
      assert.equal(await p.$eval('#lent-all', x => x.disabled), false, `round ${round}: the button can be pressed`);
      const before = await p.evaluate(() => (window.__calls || []).filter(c => c[0] === 'sendMessage' && c[1]?.type === 'takeAll').length);
      await p.click('#lent-all');
      await until(() => p.evaluate(n => (window.__calls || []).filter(c => c[0] === 'sendMessage' && c[1]?.type === 'takeAll').length > n, before), `round ${round}: the worker is asked`);
      await until(() => p.$eval('#lent-all', x => !x.disabled), `round ${round}: the button comes back`);
    }
    assert.deepEqual(p.errors, [], 'no script error');
    await p.close();
  });

  await t.test('popup: every lend button is named by its visible word first', async () => {
    const p = await open('popup.html', '?pocket=quiet&chat=open&inc=on');
    await until(async () => (await rows(p)).length === 3, 'three things to lend');
    const got = await rows(p);
    assert.deepEqual(got.map(r => r[0]), ['lend-tab', 'lend-chrome', 'lend-agent']);
    for (const [id, text, name] of got) assert.ok(name.startsWith(text), `${id}: “${name}” starts with “${text}”`);
    assert.deepEqual(got.map(r => r[2]), ['Lend this tab to Lox Club camera outage', 'Lend all of Chrome to Lox Club camera outage', 'Start an agent browser for Lox Club camera outage']);
    const off = await open('popup.html', '?pocket=quiet&chat=open');
    await until(async () => (await rows(off)).length === 3, 'three rows with Incognito off');
    const setUp = (await rows(off))[2];
    assert.equal(setUp[1], 'Set up');
    assert.ok(setUp[2].startsWith('Set up'), setUp[2]);
    for (const sel of ['#lend', '#live']) assert.equal(await p.$eval(sel, x => x.getAttribute('aria-live')), null, sel + ' is repainted whole, so it is not a live region');
    assert.deepEqual([...p.errors, ...off.errors], []);
    await p.close(); await off.close();
  });

  await t.test('popup: under all of Chrome, this tab can still be lent to another conversation, and never twice to the same one', async () => {
    const same = await open('popup.html', '?pocket=quiet&chat=open&lent=chrome');
    await until(() => same.$eval('#live', x => !x.hidden), 'what is in use shows');
    assert.deepEqual((await rows(same)).map(r => r[0]), ['lend-agent'], 'the conversation that has all of Chrome is offered only the agent browser');
    const other = await open('popup.html', '?pocket=quiet&chat=open&lent=chrome&holder=other');
    await until(async () => (await rows(other)).length > 0, 'something to lend');
    assert.deepEqual((await rows(other)).map(r => r[0]), ['lend-tab', 'lend-agent'], 'another conversation can be lent this tab; all of Chrome is taken');
    assert.match(await other.$eval('#live', x => x.textContent), /Woodfield NVR swap/);
    assert.deepEqual([...same.errors, ...other.errors], []);
    await same.close(); await other.close();
  });

  await t.test('popup: a title with no spaces does not widen the popup', async () => {
    for (const q of ['?pocket=quiet&chat=url&inc=on', '?pocket=quiet&chat=url&ask=chrome', '?pocket=quiet&chat=url&lent=chrome']) {
      const p = await open('popup.html', q);
      await until(() => p.evaluate(() => !document.querySelector('#lend').hidden || !document.querySelector('#ask').hidden || !document.querySelector('#live').hidden), 'the popup painted: ' + q);
      const [scroll, client] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(scroll <= client, `${q}: ${scroll}px of content in ${client}px`);
      assert.deepEqual(p.errors, []);
      await p.close();
    }
  });
});
