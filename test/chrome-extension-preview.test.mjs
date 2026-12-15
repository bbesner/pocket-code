// Pocket for Chrome (0.6.0 popup): the popup and Options as pages, in a real Chromium, against the preview's stand-in for
// chrome.* (chrome-extension/tools/preview). What a unit test of the worker cannot see: a button that stays dead after
// its first use, a row that is missing, a name a voice user cannot say, a title that widens the popup, a popup with
// nothing to press because no conversation is open in Pocket, a popup taller than Chrome will show without scrolling.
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

const FABRIKAM = '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44', NORTHWIND = '9b1d7e30-5a2c-4f6e-8d14-0c3a6b9e2f71';

test('the popup and Options in a real Chromium, on the preview stand-in', { timeout: 420_000, skip: fs.existsSync(chromium) ? false : 'no Chromium at ' + chromium }, async t => {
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
  // The Give control buttons: its id, the words under its icon, a name that would override them, whether it can't be given
  // now, and the description a screen reader is given for it.
  const ctls = p => p.$$eval('#lend .ctl', l => l.map(x => ({ id: x.id, name: x.querySelector('.n')?.textContent || '', label: x.getAttribute('aria-label'), off: x.getAttribute('aria-disabled') === 'true',
    what: (document.getElementById(x.getAttribute('aria-describedby'))?.textContent || '').replace(/\s+/g, ' ').trim() })));
  // The descriptions showing now.
  const tips = p => p.$$eval('#lend .tip', l => l.filter(x => getComputedStyle(x).display !== 'none').map(x => x.id));
  const focused = p => p.evaluate(() => document.activeElement?.id || '');
  const sections = p => p.$$eval('body > section', l => l.filter(x => !x.hidden).map(x => x.id));
  // The popup's height as Chrome would size it: the page, and whatever lies over it (the open list, a description).
  const tall = p => p.evaluate(() => Math.max(Math.ceil(document.body.getBoundingClientRect().height),
    ...[...document.querySelectorAll('.menu, .tip')].filter(x => getComputedStyle(x).display !== 'none').map(x => Math.ceil(x.getBoundingClientRect().bottom + window.scrollY))));
  const settle = () => new Promise(r => setTimeout(r, 250));
  const text = (p, sel) => p.$eval(sel, x => x.textContent.replace(/\s+/g, ' ').trim());
  const shown = (p, sel) => p.$eval(sel, x => !x.hidden && x.getClientRects().length > 0).catch(() => false);
  // What the page sent to Pocket: [path, method, parsed body].
  const sent = (p, where) => p.evaluate(w => (window.__calls || []).filter(c => c[0] === 'fetch' && new URL(c[1]).pathname === w).map(c => [c[2], c[3] ? JSON.parse(c[3]) : null]), where);
  const closed = p => p.evaluate(() => (window.__calls || []).some(c => c[0] === 'window.close'));

  await t.test('Options: Take back everything works a second time', async () => {
    const p = await open('options.html', '?pocket=quiet&lent=chrome&inc=on', 900);
    const two = () => p.evaluate(async () => {
      const now = Date.now(), who = { session: '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44', conversation: 'Fabrikam camera outage', boot: 'preview' };
      await chrome.storage.local.set({ pocketAttaches: {
        ta_one: { id: 'ta_one', mode: 'chrome', tabId: 2, windowId: 1, site: '', pattern: '<all_urls>', since: now, opened: [], ...who },
        ta_two: { id: 'ta_two', mode: 'agent', tabId: 41, windowId: 9, site: '', pattern: '<all_urls>', since: now, opened: [41], ...who } } });
    });
    for (const round of [1, 2]) {
      await two();
      await until(() => p.$eval('#lent-acts', x => !x.hidden), 'Take back everything shows with two things under control');
      assert.equal(await text(p, '#lent-all'), 'Take back everything');
      assert.equal(await p.$eval('#lent-all', x => x.disabled), false, `round ${round}: the button can be pressed`);
      const before = await p.evaluate(() => (window.__calls || []).filter(c => c[0] === 'sendMessage' && c[1]?.type === 'takeAll').length);
      await p.click('#lent-all');
      await until(() => p.evaluate(n => (window.__calls || []).filter(c => c[0] === 'sendMessage' && c[1]?.type === 'takeAll').length > n, before), `round ${round}: the worker is asked`);
      await until(() => p.$eval('#lent-all', x => !x.disabled), `round ${round}: the button comes back`);
    }
    assert.deepEqual(p.errors, [], 'no script error');
    await p.close();
  });

  await t.test('Options: both shortcuts show, and one Chrome left unset says so', async () => {
    const p = await open('options.html', '?pocket=quiet', 900);
    await until(async () => await text(p, '#shot-now') !== '', 'the shortcuts are read');
    assert.equal(await text(p, '#shortcut-now'), 'Alt+Shift+K');
    assert.equal(await text(p, '#shot-now'), 'Alt+Shift+S');
    assert.equal(await text(p, '#shot-h'), 'Shortcut to attach a screenshot');
    for (const sel of ['#shortcut-open', '#shot-open']) {
      const before = await p.evaluate(() => (window.__calls || []).length);
      await p.click(sel);
      await until(() => p.evaluate(n => (window.__calls || []).slice(n).some(c => JSON.stringify(c).includes('chrome://extensions/shortcuts')), before), sel + ' opens Chrome’s shortcuts page');
    }
    const unset = await open('options.html', '?pocket=quiet&shot=unset', 900);
    await until(async () => await text(unset, '#shot-now') !== '', 'the shortcuts are read');
    assert.equal(await text(unset, '#shot-now'), 'Not set');
    assert.equal(await text(unset, '#shortcut-now'), 'Alt+Shift+K', 'the other one is not affected');
    assert.deepEqual([...p.errors, ...unset.errors], []);
    await p.close(); await unset.close();
  });

  await t.test('popup: Give control is three named buttons, each with its description for the pointer, the keyboard and a screen reader', async () => {
    const p = await open('popup.html', '?pocket=quiet&chat=open&inc=on&lists=1');
    await until(async () => (await ctls(p)).length === 3, 'three things to give control of');
    const got = await ctls(p);
    assert.deepEqual(got.map(r => r.id), ['lend-tab', 'lend-chrome', 'lend-agent']);
    assert.deepEqual(got.map(r => r.name), ['This tab', 'All of Chrome', 'Agent browser'], 'each is named by the words under its icon');
    assert.deepEqual(got.map(r => r.label), [null, null, null], 'and nothing renames it, so a voice user says what they see');
    assert.deepEqual(got.map(r => r.off), [false, false, false]);
    assert.deepEqual(got.map(r => r.what), [
      'www.example.com only. It stops if the tab goes to another site. Click to give control. It lasts until you take back control, complete the conversation, or leave it unused past the time set in Pocket.',
      'Every tab in your ordinary windows, signed in as you. Never your blocked sites. Click to give control. It lasts until you take back control, complete the conversation, or leave it unused past the time set in Pocket.',
      'A private window with none of your logins. Click to start it. It closes when you take back control, complete the conversation, or leave it unused past the time set in Pocket.']);
    assert.deepEqual(await p.$eval('#lend .ctl-row', x => [x.getAttribute('role'), x.getAttribute('aria-label')]), ['group', 'Give control to Fabrikam camera outage']);
    assert.deepEqual(await p.$$eval('#lend .tip', l => l.map(x => [x.getAttribute('role'), x.querySelector('b').textContent])), [['tooltip', 'This tab'], ['tooltip', 'All of Chrome'], ['tooltip', 'Agent browser']]);
    assert.equal(await p.$$eval('#lend .ctl svg', l => l.every(x => x.getAttribute('aria-hidden') === 'true')), true, 'the drawings are not read out');
    // The conversation first, then what it can be given, then Attach, then Pocket's counts.
    assert.equal(await text(p, '#conv'), 'For Fabrikam camera outage');
    assert.deepEqual(await sections(p), ['for', 'lend', 'send', 'counts']);
    for (const sel of ['#lend', '#live', '#for', '#counts']) assert.equal(await p.$eval(sel, x => x.getAttribute('aria-live')), null, sel + ' is repainted whole, so it is not a live region');

    // A description shows for the pointer over its button, one at a time, and lies over the popup without resizing it.
    assert.deepEqual(await tips(p), []);
    const before = await tall(p);
    await p.hover('#lend-chrome');
    assert.deepEqual(await tips(p), ['lend-chrome-tip']);
    assert.equal(await tall(p), before, 'the popup is no taller for it');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'nor wider');
    await p.hover('#lend-agent');
    assert.deepEqual(await tips(p), ['lend-agent-tip']);
    await p.hover('#home');
    assert.deepEqual(await tips(p), []);
    // The keyboard: Tab from the conversation lands on the first button and its description shows; Escape puts it away
    // and the popup stays; the next button's shows as the keyboard reaches it.
    await p.focus('#conv'); await p.keyboard.press('Tab');
    assert.equal(await focused(p), 'lend-tab');
    assert.deepEqual(await tips(p), ['lend-tab-tip']);
    await p.keyboard.press('Escape');
    assert.deepEqual(await tips(p), []);
    assert.equal(await closed(p), false, 'Escape put the description away, not the popup');
    await p.keyboard.press('Tab');
    assert.equal(await focused(p), 'lend-chrome');
    assert.deepEqual(await tips(p), ['lend-chrome-tip']);
    await p.hover('#lend-agent');
    assert.deepEqual(await tips(p), ['lend-agent-tip'], 'the pointer’s, when the keyboard is on another');

    // One click gives control: Chrome is asked for all sites, for this conversation.
    await p.click('#lend-chrome');
    await until(() => p.evaluate(() => (window.__calls || []).some(c => c[0] === 'permissions.request')), 'Chrome is asked');
    const calls = await p.evaluate(() => window.__calls.filter(c => c[0] === 'permissions.request' || (c[0] === 'sendMessage' && c[1]?.type === 'allowing')));
    assert.deepEqual(calls.find(c => c[0] === 'permissions.request')[1], { origins: ['<all_urls>'] });
    const allowing = calls.find(c => c[0] === 'sendMessage')[1].allowing;
    assert.deepEqual([allowing.kind, allowing.session, allowing.conversation], ['chrome', FABRIKAM, 'Fabrikam camera outage']);

    // Allow in Incognito off: the agent browser's description says so, and its click opens Chrome's settings.
    const off = await open('popup.html', '?pocket=quiet&chat=open');
    await until(async () => (await ctls(off)).length === 3, 'three buttons with Incognito off');
    const agent = (await ctls(off))[2];
    assert.deepEqual([agent.off, agent.what], [false, 'A private window with none of your logins. Switch on Allow in Incognito first: click to open Chrome’s settings.']);
    await off.click('#lend-agent');
    await until(() => off.evaluate(() => (window.__calls || []).some(c => c[0] === 'tabs.create' && String(c[1]?.url).startsWith('chrome://extensions/?id='))), 'Chrome’s settings open');
    assert.equal(await off.evaluate(() => (window.__calls || []).some(c => c[0] === 'permissions.request')), false, 'and Chrome is asked for nothing');

    // One that can't be given now stays reachable, says why, and its click does nothing. The page under it is short
    // here (a blocked site has no Attach block), and still holds the description.
    const blocked = await open('popup.html', '?pocket=quiet&chat=open&site=blocked');
    await until(async () => (await ctls(blocked)).length === 3, 'three buttons on a blocked site');
    const tab = (await ctls(blocked))[0];
    assert.deepEqual([tab.off, tab.what], [true, 'One of your blocked sites. You can change those in Options.']);
    assert.equal(await blocked.$eval('#lend-tab', x => x.disabled), false, 'the keyboard can still reach it to hear why');
    assert.equal(await shown(blocked, '#send'), false);
    const short = await tall(blocked);
    for (const id of ['lend-tab', 'lend-chrome', 'lend-agent']) {
      await blocked.hover('#' + id);
      assert.deepEqual(await tips(blocked), [id + '-tip']);
      assert.equal(await tall(blocked), short, id + ': the popup does not change size as its description shows');
    }
    await blocked.click('#lend-tab');
    await settle();
    assert.equal(await blocked.evaluate(() => (window.__calls || []).some(c => c[0] === 'permissions.request')), false);
    assert.deepEqual([...p.errors, ...off.errors, ...blocked.errors], []);
    await p.close(); await off.close(); await blocked.close();
  });

  await t.test('popup: a conversation that controls something is offered nothing more; under another’s control, Give control folds to its heading', async () => {
    const same = await open('popup.html', '?pocket=quiet&chat=open&lent=chrome');
    await until(() => same.$eval('#live', x => !x.hidden), 'what is under control shows');
    assert.match(await text(same, '#live'), /Controlling all of Chrome/);
    assert.equal(await text(same, '#live .block-head button'), 'Take back control');
    assert.equal(await same.$$eval('#live .log li', l => l.length), 2, 'the last two things it did');
    assert.equal(await shown(same, '#lend'), false, 'the conversation that controls all of Chrome is offered nothing more: Take back control is above');
    assert.equal(await same.$('#send-fold'), null, 'and Attach this page is open, with nothing to fold for');
    assert.equal(await shown(same, '#attach-add'), true);
    assert.deepEqual(await sections(same), ['live', 'for', 'send', 'counts']);

    const other = await open('popup.html', '?pocket=quiet&chat=open&lent=chrome&holder=other&lists=1');
    await until(() => shown(other, '#lend-fold'), 'the folded heading');
    assert.match(await other.$eval('#live', x => x.textContent), /Northwind NVR swap/);
    assert.deepEqual(await other.$eval('#lend-fold', x => [x.textContent, x.getAttribute('aria-expanded')]), ['Give control', 'false']);
    assert.equal((await ctls(other)).length, 0);
    assert.equal(await shown(other, '#attach-add'), true, 'Attach this page is the one open');
    assert.deepEqual(await other.$eval('#send-fold', x => [x.textContent, x.getAttribute('aria-expanded')]), ['Attach this page', 'true']);
    await other.click('#lend-fold');
    await until(async () => (await ctls(other)).length === 3, 'the buttons');
    const got = await ctls(other);
    assert.deepEqual(got.map(r => [r.id, r.off]), [['lend-tab', false], ['lend-chrome', true], ['lend-agent', false]], 'another conversation can be given this tab; all of Chrome is taken');
    assert.equal(got[1].what, 'Northwind NVR swap controls all of Chrome. Take back control above first.');
    assert.equal(await other.$eval('#lend-fold', x => x.getAttribute('aria-expanded')), 'true');
    assert.equal(await shown(other, '#attach-add'), false, 'opening one folds the other');
    assert.equal(await focused(other), 'lend-fold', 'the keyboard stays on the heading it pressed');
    assert.ok(await tall(other) <= 600, 'open, it still fits');
    await other.click('#send-fold');
    await until(() => shown(other, '#attach-add'), 'Attach this page again');
    assert.equal((await ctls(other)).length, 0);
    assert.deepEqual([...same.errors, ...other.errors], []);
    await same.close(); await other.close();
  });

  await t.test('popup: a long name or a title with no spaces does not widen the popup or cut the heading short', async () => {
    for (const q of ['?pocket=quiet&chat=url&inc=on', '?pocket=quiet&chat=url&ask=chrome', '?pocket=quiet&chat=url&lent=chrome', '?pocket=quiet&chat=long&inc=on', '?pocket=quiet', '?pocket=quiet&chosen=1']) {
      const p = await open('popup.html', q);
      await until(() => p.evaluate(() => ['#lend', '#ask', '#live', '#for'].some(s => !document.querySelector(s).hidden)), 'the popup painted: ' + q);
      const [scroll, client] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(scroll <= client, `${q}: ${scroll}px of content in ${client}px`);
      assert.deepEqual(p.errors, []);
      await p.close();
    }
    // "Controlling all of Chrome" sits beside "Take back control": it wraps, and none of it is hidden.
    const p = await open('popup.html', '?pocket=quiet&chat=open&lent=chrome');
    await until(() => p.$eval('#live', x => !x.hidden), 'what is under control shows');
    const label = await p.$eval('#live h2 .label', x => [x.textContent, x.scrollWidth <= x.clientWidth, getComputedStyle(x).textOverflow]);
    assert.deepEqual(label, ['Controlling all of Chrome', true, 'clip']);
    await p.close();
  });

  await t.test('popup: the conversation is a dropdown: closed until asked, Pocket’s newest six, and choosing one is all it takes', async () => {
    const p = await open('popup.html', '?pocket=attention&inc=on');
    await until(() => shown(p, '#conv'), 'the dropdown');
    await settle();
    assert.equal(await text(p, '#conv'), 'Choose a conversation');
    assert.deepEqual(await p.$eval('#conv', x => [x.getAttribute('aria-expanded'), x.getAttribute('aria-controls')]), ['false', 'conv-menu']);
    assert.equal(await p.$('#conv-menu'), null, 'closed until it is clicked');
    // Until one is chosen: nothing to give control to, and Attach says why it is not there.
    assert.equal(await shown(p, '#lend'), false);
    assert.equal(await shown(p, '#attach'), false);
    assert.equal(await text(p, '#attach-none'), 'Choose a conversation above to attach this page to it.');
    assert.equal(await shown(p, '#start-chat'), true, 'a new conversation needs no choice');
    assert.equal(await shown(p, '#start-task'), true, 'nor a task');

    await p.click('#conv');
    await until(() => shown(p, '#conv-menu .row'), 'the list of conversations');
    assert.equal(await p.$eval('#conv', x => x.getAttribute('aria-expanded')), 'true');
    const list = await p.$$eval('#conv-menu .row', l => l.map(x => [x.querySelector('.label').textContent, x.querySelector('.tag')?.textContent || '']));
    assert.equal(list.length, 6);
    assert.deepEqual(list.slice(0, 4), [['Fabrikam camera outage', 'Running'], ['Northwind NVR swap', ''], ['Adatum quote QT-000204: confirm the camera count', 'Waiting for you'], ['Acme NVR firmware check', 'Waiting for you']],
      'one that is working says so, and so does one that waits for you');
    assert.equal(await text(p, '#conv-menu .foot'), 'Attach and Give control go to the one you choose. Choosing sends nothing.');
    assert.deepEqual((await sent(p, '/api/bridge/conversations')).map(c => c[0]).slice(-1), ['GET']);
    assert.ok(await tall(p) <= 600, 'the open list fits the popup');
    // The keyboard is on the first row; the arrows, Home and End walk the rows.
    const on = () => p.evaluate(() => document.activeElement?.closest('#conv-menu') ? document.activeElement.querySelector('.label')?.textContent : null);
    assert.equal(await on(), 'Fabrikam camera outage');
    await p.keyboard.press('ArrowDown');
    assert.equal(await on(), 'Northwind NVR swap');
    await p.keyboard.press('End'); await p.keyboard.press('ArrowDown');
    assert.equal(await on(), 'SCK product photos for the 4K turret');
    await p.keyboard.press('Home'); await p.keyboard.press('ArrowUp');
    assert.equal(await on(), 'Fabrikam camera outage');
    // Escape closes the list, not the popup, and the keyboard is back on the button; Down opens it again.
    await p.keyboard.press('Escape');
    await until(async () => !(await p.$('#conv-menu')), 'Escape closes the list');
    assert.equal(await focused(p), 'conv');
    assert.equal(await closed(p), false);
    await p.keyboard.press('ArrowDown');
    await until(() => shown(p, '#conv-menu .row'), 'Down opens it');
    // A click anywhere else only closes it.
    await p.mouse.click(180, 630);
    await until(async () => !(await p.$('#conv-menu')), 'a click elsewhere closes the list');
    assert.equal(await text(p, '#conv'), 'Choose a conversation');
    assert.deepEqual(await sent(p, '/api/bridge/send'), [], 'and presses nothing under it');

    await p.click('#conv');
    await until(() => shown(p, '#conv-menu .row'), 'the list again');
    await p.click('#conv-menu li:nth-child(2) .row');
    await until(async () => (await ctls(p)).length === 3, 'the Give control buttons');
    assert.equal(await text(p, '#conv'), 'For Northwind NVR swap');
    assert.equal(await p.$('#conv-menu'), null, 'choosing closes the list');
    assert.equal(await p.$eval('#lend .ctl-row', x => x.getAttribute('aria-label')), 'Give control to Northwind NVR swap');
    assert.equal(await shown(p, '#attach'), true);
    assert.equal(await shown(p, '#attach-none'), false);
    assert.deepEqual(await p.$$eval('#attach button', l => l.map(x => x.textContent)), ['Attach', 'Screenshot only']);
    assert.equal(await focused(p), 'conv', 'the keyboard stays where the list was');
    const kept = await p.evaluate(async () => (await chrome.storage.session.get('pocketTarget')).pocketTarget);
    assert.equal(kept.session, NORTHWIND);
    assert.equal(kept.title, 'Northwind NVR swap');
    assert.deepEqual(await sent(p, '/api/bridge/attach'), [], 'choosing sends nothing');
    assert.deepEqual(await sent(p, '/api/bridge/send'), []);
    assert.equal(await closed(p), false);

    // Open again: the chosen one is ticked and the keyboard is on it; the button closes the list and keeps the choice.
    await p.click('#conv');
    await until(() => shown(p, '#conv-menu .row'), 'the list a third time');
    assert.deepEqual(await p.$$eval('#conv-menu .row[aria-current="true"] .label', l => l.map(x => x.textContent)), ['Northwind NVR swap']);
    assert.equal(await p.$$eval('#conv-menu .row[aria-current="true"] svg', l => l.length), 1, 'ticked');
    assert.equal(await on(), 'Northwind NVR swap');
    await p.click('#conv');
    await until(async () => !(await p.$('#conv-menu')), 'the button closes it');
    assert.equal(await text(p, '#conv'), 'For Northwind NVR swap');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('popup: no conversations, and a list Pocket could not give', async () => {
    const none = await open('popup.html', '?pocket=quiet&pick=empty');
    await until(async () => /no conversations yet/.test(await text(none, '#for')), 'the empty list says so');
    assert.equal(await none.$eval('#conv', x => x.getAttribute('aria-expanded')), 'true', 'with nothing to choose, the dropdown opens by itself to say so');
    assert.equal(await text(none, '#for .help'), 'Pocket has no conversations yet. Open Pocket to start one.');
    assert.equal(await none.$$eval('#for .pick .row', l => l.length), 0);
    const failed = await open('popup.html', '?pocket=quiet&pick=fail');
    await until(() => shown(failed, '#for .line-state.err'), 'the trouble shows');
    assert.equal(await text(failed, '#for .line-state.err'), 'Pocket\'s conversations are unavailable. Please retry.');
    const before = (await sent(failed, '/api/bridge/conversations')).length;
    assert.deepEqual(await failed.$$eval('#for .acts-row button', l => l.map(x => x.textContent)), ['Try again']);
    await failed.click('#for .acts-row button');
    await until(async () => (await sent(failed, '/api/bridge/conversations')).length > before, 'Try again asks Pocket again');
    // A Pocket Code from before 1.142 has no list to give: the popup says what to do, and trying again is not offered.
    const old = await open('popup.html', '?pocket=quiet&pick=old');
    await until(() => shown(old, '#for .line-state.err'), 'the older Pocket is named');
    assert.equal(await text(old, '#for .line-state.err'), 'This Pocket Code is 1.137.0, and choosing a conversation here needs 1.142 or later. Open a conversation in Pocket, and Attach and Give control go to that one.');
    assert.deepEqual(await old.$$eval('#for .acts-row :is(a, button)', l => l.map(x => [x.tagName, x.textContent])), [['A', 'Open Pocket']]);
    assert.equal(await old.$eval('#for .acts-row a', a => a.getAttribute('href')), 'https://pocket.example/');
    assert.equal(await old.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'and it fits the popup');
    for (const p of [none, failed, old]) {
      assert.equal(await shown(p, '#lend'), false);
      assert.equal(await shown(p, '#attach'), false);
      assert.equal(await shown(p, '#start-chat'), true, 'the page can still start a new conversation');
      assert.ok(await tall(p) <= 600);
    }
    assert.deepEqual([...none.errors, ...failed.errors], []);
    await none.close(); await failed.close();
  });

  await t.test('popup: Attach to a conversation chosen earlier stays open and says where it went; Screenshot only sends no text', async () => {
    const p = await open('popup.html', '?pocket=quiet&chosen=1&lists=1');
    await until(() => shown(p, '#attach-add'), 'Attach');
    assert.equal(await text(p, '#conv'), 'For Fabrikam camera outage');
    await p.click('#attach-add');
    await until(async () => /Attached to/.test(await text(p, '#send-state')), 'it says it is attached');
    assert.equal(await text(p, '#send-state'), 'Attached to Fabrikam camera outage. It is in the message box, unsent. Open it');
    assert.equal(await p.$eval('#send-state a', x => new URL(x.href).hash), '#/chat/' + FABRIKAM);
    assert.equal(await closed(p), false, 'no Pocket tab shows it, so the popup stays to say so');
    const [[method, body]] = await sent(p, '/api/bridge/attach');
    assert.equal(method, 'POST');
    assert.equal(body.session, FABRIKAM);
    assert.ok(body.page.text, 'the page’s text went');
    assert.ok(body.page.shot, 'and a screenshot');
    assert.equal(await p.$eval('#attach-add', x => x.disabled), false, 'and it can be pressed again');

    const shot = await open('popup.html', '?pocket=quiet&chosen=1&lists=1');
    await until(() => shown(shot, '#attach-shot'), 'Screenshot only');
    await shot.click('#attach-shot');
    await until(async () => /Attached to/.test(await text(shot, '#send-state')), 'it says it is attached');
    const [[, only]] = await sent(shot, '/api/bridge/attach');
    assert.equal(only.session, FABRIKAM);
    assert.ok(only.page.shot, 'the picture went');
    assert.ok(!only.page.text, 'the page’s text did not');
    assert.equal(await shot.evaluate(() => (window.__calls || []).filter(c => c[0] === 'executeScript').length), 0, 'the page was not read at all');

    // With the conversation open in a Pocket tab, attaching goes to that tab and the popup closes, as before.
    const there = await open('popup.html', '?pocket=quiet&chat=open');
    await until(() => shown(there, '#attach-add'), 'Attach');
    await there.click('#attach-add');
    await until(() => closed(there), 'the popup closes');
    assert.deepEqual([...p.errors, ...shot.errors, ...there.errors], []);
    await p.close(); await shot.close(); await there.close();
  });

  await t.test('popup: a screenshot Chrome will not take is said, and nothing is sent', async () => {
    const p = await open('popup.html', '?pocket=quiet&chosen=1&read=none');
    await until(() => shown(p, '#attach-shot'), 'Screenshot only');
    await p.click('#attach-shot');
    await until(async () => await text(p, '#send-state') === 'Chrome could not take a screenshot of this page.', 'it says so');
    assert.deepEqual(await sent(p, '/api/bridge/attach'), []);
    assert.equal(await p.$eval('#attach-shot', x => x.disabled), false);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('popup: the tab went to another page while the popup was open: nothing is sent under the first page’s name', async () => {
    const words = 'The page changed while it was read, so nothing went. Open this popup again on the page you want.';
    for (const [button, query] of [['#attach-shot', ''], ['#attach-add', '&inc=on']]) {
      const p = await open('popup.html', '?pocket=quiet&chosen=1&moved=1' + query);
      await until(() => shown(p, button), button);
      await p.click(button);
      await until(async () => await text(p, '#send-state') === words, button + ' says the page changed');
      assert.deepEqual(await sent(p, '/api/bridge/attach'), []);
      assert.equal(await p.$eval(button, x => x.disabled), false, 'and the buttons work again');
      assert.deepEqual(p.errors, []);
      await p.close();
    }
    // A new conversation or a task from the page, the same.
    const p = await open('popup.html', '?pocket=quiet&chosen=1&moved=1&inc=on');
    await until(() => shown(p, '#start-task'), 'New task');
    await p.click('#start-task'); await p.click('#send-go');
    await until(async () => await text(p, '#send-state') === words, 'the task says the page changed');
    assert.deepEqual(await sent(p, '/api/bridge/send'), []);
    // With “Include what’s on the page” off nothing is read, so there is nothing to mislabel: the address goes as it was.
    const off = await open('popup.html', '?pocket=quiet&chosen=1&moved=1&include=off');
    await until(() => shown(off, '#attach-add'), 'Attach');
    await off.click('#attach-add');
    await until(async () => (await sent(off, '/api/bridge/attach')).length === 1, 'the address is attached');
    assert.deepEqual(Object.keys((await sent(off, '/api/bridge/attach'))[0][1].page).sort(), ['title', 'url']);
    await p.close(); await off.close();
  });

  await t.test('popup: a conversation whose engine can’t control Chrome says so in place of the Give control buttons, and Attach stays', async () => {
    const p = await open('popup.html', '?pocket=quiet&chosen=1&engine=other&lists=1');
    await until(() => shown(p, '#lend'), 'the Give control block');
    assert.equal(await text(p, '#conv'), 'For Fabrikam camera outage');
    assert.equal(await text(p, '#lend h2'), 'Give control');
    assert.equal(await text(p, '#lend .help'), 'OpenRouter conversations can\'t control Chrome. You can still attach a page to it.');
    assert.equal(await p.$$eval('#lend button', l => l.length), 0, 'nothing to click that Chrome would be asked for');
    assert.equal(await shown(p, '#attach-add'), true);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
    // Chosen from the list, the same (the list carries the reason too).
    const q = await open('popup.html', '?pocket=quiet&engine=other');
    await until(() => shown(q, '#conv'), 'the dropdown');
    await q.click('#conv');
    await until(() => shown(q, '#conv-menu .row'), 'the list');
    await q.click('#conv-menu li:first-child .row');
    await until(() => shown(q, '#lend'), 'the Give control block after choosing');
    assert.equal(await text(q, '#lend .help'), 'OpenRouter conversations can\'t control Chrome. You can still attach a page to it.');
    assert.equal(await q.$$eval('#lend button', l => l.length), 0);
    assert.deepEqual([...p.errors, ...q.errors], []);
    await p.close(); await q.close();
  });

  await t.test('popup: with no blocked sites, a line under the buttons says so and links to Options', async () => {
    const bare = await open('popup.html', '?pocket=quiet&chat=open');
    await until(async () => (await ctls(bare)).length === 3, 'the buttons');
    assert.equal(await text(bare, '#lend-unblocked'), 'No blocked sites yet: add your bank and the like.');
    assert.equal(await text(bare, '#lend-unblocked a'), 'add your bank and the like');
    assert.equal(await shown(bare, '#lend-unblocked a'), true, 'a link you can see and click, not words in a description');
    assert.equal((await ctls(bare))[1].what, 'Every tab in your ordinary windows, signed in as you. Click to give control. It lasts until you take back control, complete the conversation, or leave it unused past the time set in Pocket.', 'and the description promises nothing about blocked sites');
    await bare.click('#lend-unblocked a');
    await until(() => bare.evaluate(() => (window.__calls || []).some(c => c[0] === 'openOptionsPage')), 'Options opens');
    const listed = await open('popup.html', '?pocket=quiet&chat=open&lists=1');
    await until(async () => (await ctls(listed)).length === 3, 'the buttons');
    assert.equal(await listed.$('#lend-unblocked'), null);
    assert.equal((await ctls(listed))[1].what, 'Every tab in your ordinary windows, signed in as you. Never your blocked sites. Click to give control. It lasts until you take back control, complete the conversation, or leave it unused past the time set in Pocket.');
    // What the last click said takes the line's place.
    const said = await open('popup.html', '?pocket=quiet&chat=open&note=incognito');
    await until(() => shown(said, '#lend .line-state.err'), 'what the last click said');
    assert.equal(await said.$('#lend-unblocked'), null);
    assert.ok(await tall(said) <= 600);
    assert.deepEqual([...bare.errors, ...listed.errors, ...said.errors], []);
    await bare.close(); await listed.close(); await said.close();
  });

  await t.test('popup: while a conversation asks, Attach this page folds to its heading and the ask has the only Give control', async () => {
    const p = await open('popup.html', '?pocket=quiet&ask=chrome&chat=open');
    await until(() => shown(p, '#ask'), 'the ask');
    await until(() => shown(p, '#send-fold'), 'the folded heading');
    assert.equal(await shown(p, '#lend'), false, 'the ask has the button');
    assert.equal(await text(p, '#ask .primary'), 'Give control of all of Chrome');
    assert.deepEqual(await p.$eval('#send-fold', x => [x.textContent, x.getAttribute('aria-expanded'), x.getAttribute('aria-controls')]), ['Attach this page', 'false', 'send-body']);
    assert.equal(await shown(p, '#attach-add'), false);
    assert.deepEqual(await sections(p), ['ask', 'for', 'send', 'counts']);
    assert.ok(await tall(p) <= 600);
    await p.click('#send-fold');
    await until(() => shown(p, '#attach-add'), 'Attach, opened');
    assert.equal(await p.$eval('#send-fold', x => x.getAttribute('aria-expanded')), 'true');
    assert.equal(await p.$eval('#attach-add', x => x.className), 'chip', 'the ask keeps the one filled button');
    assert.equal(await focused(p), 'send-fold');
    // Both open is more than Chrome's popup shows, so Pocket's counts give way and nothing scrolls.
    assert.equal(await shown(p, '#counts'), false);
    assert.ok(await tall(p) <= 600);
    await p.click('#send-fold');
    await until(async () => !(await shown(p, '#attach-add')), 'and folded again');
    assert.equal(await shown(p, '#counts'), true, 'the counts are back when there is room');
    // With no conversation chosen the dropdown is one closed line, so the list does not push the ask down.
    const none = await open('popup.html', '?pocket=quiet&ask=chrome');
    await until(() => shown(none, '#ask'), 'the ask');
    await until(() => shown(none, '#conv'), 'the conversation line');
    assert.equal(await text(none, '#conv'), 'Choose a conversation');
    assert.equal(await none.$('#conv-menu'), null);
    await none.click('#conv');
    await until(() => shown(none, '#conv-menu .row'), 'the button opens the list');
    assert.deepEqual([...p.errors, ...none.errors], []);
    await p.close(); await none.close();
  });

  await t.test('popup: Pocket’s counts are one line at the foot, each a link into Pocket; the top says only what is wrong', async () => {
    const p = await open('popup.html', '?pocket=attention&chat=open');
    await until(() => shown(p, '#counts .stat'), 'the counts');
    assert.equal(await text(p, '#counts-h'), 'In Pocket');
    assert.equal(await text(p, '#counts .out'), 'Opens Pocket');
    assert.equal(await p.$eval('#counts', x => x.getAttribute('aria-labelledby')), 'counts-h');
    const stats = q => q.$$eval('#counts .stat', l => l.map(x => [x.id, x.querySelector('.n').textContent, x.querySelector('.l').textContent, new URL(x.href).hash, x.classList.contains('strong'), x.classList.contains('zero')]));
    assert.deepEqual(await stats(p), [
      ['count-waiting', '2', 'Waiting', '', true, false],
      ['count-running', '2', 'Running', '', false, false],
      ['count-tasks', '3', 'Tasks due', '#/tasks', true, false],
      ['count-inbox', '4', 'Inbox', '#/inbox', false, false]]);
    assert.equal(await text(p, '#count-waiting'), '2 Waiting', 'read as a number and its word');
    assert.equal(await p.$eval('#count-waiting', x => x.title), 'Adatum quote QT-000204: confirm the camera count · Acme NVR firmware check');
    assert.equal(await p.$$eval('#counts .mark', l => l.length), 2, 'a dot on what needs you: waiting, and tasks due');
    assert.equal(await shown(p, '#status'), false, 'connected and running, the top says nothing');
    const [top, width] = await p.$$eval('#counts .stat', l => [new Set(l.map(x => Math.round(x.getBoundingClientRect().top))).size, l.reduce((w, x) => w + x.getBoundingClientRect().width, 0)]);
    assert.equal(top, 1, 'one line');
    assert.ok(width <= 360);
    await p.click('#count-tasks');
    await until(() => closed(p), 'the popup closes as Pocket comes forward');

    const quiet = await open('popup.html', '?pocket=quiet&chat=open');
    await until(() => shown(quiet, '#counts .stat'), 'the counts, all zero');
    assert.deepEqual((await stats(quiet)).map(r => [r[1], r[4], r[5]]), [['0', false, true], ['0', false, true], ['0', false, true], ['0', false, true]], 'a zero keeps its place, dimmed');
    // Paused: the strip at the top; one conversation waiting opens that conversation.
    const paused = await open('popup.html', '?pocket=paused&chat=open');
    await until(() => shown(paused, '#status .paused-strip'), 'the paused strip');
    assert.equal(await text(paused, '#status'), 'Pocket is paused');
    assert.deepEqual((await stats(paused))[0].slice(0, 4), ['count-waiting', '1', 'Waiting', '#/chat/ghi']);
    // Tasks off in Pocket: no count for it.
    const off = await open('popup.html', '?pocket=quiet&chat=open&tasks=off');
    await until(() => shown(off, '#counts .stat'), 'the counts without tasks');
    assert.deepEqual((await stats(off)).map(r => r[0]), ['count-waiting', 'count-running', 'count-inbox']);
    // Not connected, or a problem: no counts, and the top says what is wrong.
    const none = await open('popup.html', '');
    await until(() => shown(none, '#status .problem'), 'not connected');
    assert.match(await text(none, '#status'), /^Not connected/);
    assert.equal(await shown(none, '#counts'), false);
    const wall = await open('popup.html', '?pocket=signin');
    await until(() => shown(wall, '#status .problem'), 'the sign-in problem');
    assert.deepEqual(await sections(wall), ['status']);
    assert.deepEqual([...p.errors, ...quiet.errors, ...paused.errors, ...off.errors, ...none.errors, ...wall.errors], []);
    for (const q of [p, quiet, paused, off, none, wall]) await q.close();
  });

  await t.test('popup: New conversation and New task each open the note box with their own button, and Add a task is gone', async () => {
    const p = await open('popup.html', '?pocket=quiet&chat=open&lists=1');
    await until(() => shown(p, '#start-chat'), 'the two links');
    assert.equal(await text(p, '#start-line'), 'Or start with it: New conversation · New task');
    for (const gone of ['#note', '#note-text', '#note-add', '#send-toggle']) assert.equal(await p.$(gone), null, gone + ' is gone');
    await p.click('#start-task');
    await until(() => shown(p, '#send-note'), 'the box');
    assert.deepEqual(await p.$$eval('#send-form button', l => l.map(x => x.textContent)), ['Add task', 'Cancel']);
    assert.deepEqual(await p.$eval('#send-note', x => [x.placeholder, x.getAttribute('aria-label')]), ['What needs doing? (optional) The first line becomes the task.', 'The task']);
    assert.equal(await text(p, '#' + await p.$eval('#send-note', x => x.getAttribute('aria-describedby'))), 'The first line becomes the task, and this page goes with it.');
    assert.deepEqual(await p.$$eval('#start-chat, #start-task', l => l.map(x => x.getAttribute('aria-expanded'))), ['false', 'true']);
    assert.equal(await shown(p, '#attach-add'), false, 'the box takes the buttons’ place');
    assert.equal(await shown(p, '#start-line'), false);
    assert.equal(await focused(p), 'send-note');
    assert.ok(await tall(p) <= 600);
    await p.click('#send-cancel');
    await until(() => shown(p, '#start-task'), 'Cancel puts the links back');
    assert.equal(await focused(p), 'start-task', 'and the keyboard on the one that opened it');
    assert.equal(await shown(p, '#attach-add'), true);

    await p.click('#start-chat');
    await until(() => shown(p, '#send-note'), 'the box, for a conversation');
    assert.deepEqual(await p.$$eval('#send-form button', l => l.map(x => x.textContent)), ['New conversation', 'Cancel']);
    assert.deepEqual(await p.$eval('#send-note', x => [x.placeholder, x.getAttribute('aria-label')]), ['Note (optional). Nothing runs until you tap Start in Pocket.', 'Note for the new conversation']);
    await p.type('#send-note', 'Check the PoE budget');
    await p.click('#send-go');
    await until(() => closed(p), 'the start card opens in Pocket and the popup closes');
    const [[, start]] = await sent(p, '/api/bridge/send');
    assert.deepEqual([start.kind, start.note, start.page.url], ['start', 'Check the PoE budget', 'https://www.example.com/guides/poe-switch-sizing']);
    assert.ok(start.page.text, 'the page went with it');

    // A task from the page: the popup stays and says so.
    const task = await open('popup.html', '?pocket=quiet&chat=open');
    await until(() => shown(task, '#start-task'), 'New task');
    await task.click('#start-task');
    await task.type('#send-note', 'Order two more PoE injectors');
    await task.keyboard.down('Control'); await task.keyboard.press('Enter'); await task.keyboard.up('Control');
    await until(async () => /Added to your Pocket tasks/.test(await text(task, '#send-state')), 'it says the task was added');
    const [[, made]] = await sent(task, '/api/bridge/send');
    assert.deepEqual([made.kind, made.note, made.page.url], ['task', 'Order two more PoE injectors', 'https://www.example.com/guides/poe-switch-sizing']);
    assert.equal(await shown(task, '#send-note'), false, 'the box closes');
    assert.equal(await closed(task), false);

    // The page already made a task that is still open: the popup says so, and where the note went.
    const again = await open('popup.html', '?pocket=quiet&chat=open&task=existing');
    await until(() => shown(again, '#start-task'), 'New task');
    await again.click('#start-task'); await again.click('#send-go');
    await until(async () => await text(again, '#send-state') === 'Already in your Pocket tasks. Open Tasks', 'it says the task was there');
    await again.click('#start-task');
    await again.type('#send-note', 'Ask about lead times');
    await again.click('#send-go');
    await until(async () => await text(again, '#send-state') === 'Already in your Pocket tasks. Your note is on that task. Open Tasks', 'and that the note is on it');
    await settle();
    assert.ok(await tall(again) <= 600);
    assert.deepEqual(again.errors, []);
    await again.close();

    // Tasks off on that Pocket: a task is not offered.
    const off = await open('popup.html', '?pocket=quiet&chat=open&tasks=off');
    await until(() => shown(off, '#start-chat'), 'New conversation alone');
    await settle();
    assert.equal(await shown(off, '#start-task'), false);
    assert.equal(await shown(off, '#start-sep'), false);

    // Switched off after the popup read Pocket's status: the task is refused, said in two lines, and the line about
    // blocked sites gives way so the popup still does not scroll.
    const late = await open('popup.html', '?pocket=quiet&chat=open&tasks=refused');
    await until(() => shown(late, '#start-task'), 'New task, still offered');
    assert.equal(await shown(late, '#lend-unblocked'), true);
    await late.click('#start-task'); await late.click('#send-go');
    await until(async () => /^Tasks is off on this Pocket/.test(await text(late, '#send-state')), 'the refusal');
    await settle();
    assert.equal(await shown(late, '#lend-unblocked'), false);
    assert.equal(await shown(late, '#counts'), true, 'only as much gives way as it takes');
    assert.ok(await tall(late) <= 600);
    assert.equal(await shown(late, '#send-note'), true, 'the box stays, with what was written');
    assert.deepEqual(late.errors, []);
    await late.close();

    // Not a web page: a task needs no page, so it is still offered there, and it needs words.
    const blank = await open('popup.html', '?pocket=quiet&chat=open&page=none');
    await until(() => shown(blank, '#start-task'), 'New task on a page that can’t be attached');
    assert.equal(await text(blank, '#start-lead'), 'Without a page:');
    assert.equal(await shown(blank, '#start-chat'), false);
    await blank.click('#start-task');
    assert.equal(await blank.$eval('#send-note', x => x.placeholder), 'What needs doing? The first line becomes the task.');
    await blank.click('#send-go');
    await until(async () => await text(blank, '#send-state') === 'Write the task first.', 'an empty task is not sent');
    assert.deepEqual(await sent(blank, '/api/bridge/send'), []);
    await blank.type('#send-note', 'Call Dana about the Acme quote');
    await blank.click('#send-go');
    await until(async () => /Added to your Pocket tasks/.test(await text(blank, '#send-state')), 'the plain task is added');
    const [[, plain]] = await sent(blank, '/api/bridge/send');
    assert.equal(plain.kind, 'task');
    assert.match(plain.note, /^Call Dana about the Acme quote/);
    assert.ok(!plain.page, 'no page goes with it');
    assert.equal(await blank.evaluate(() => (window.__calls || []).some(c => c[0] === 'executeScript' || c[0] === 'captureVisibleTab')), false, 'and nothing was read');
    assert.deepEqual([...p.errors, ...task.errors, ...off.errors, ...blank.errors], []);
    for (const q of [p, task, off, blank]) await q.close();
  });

  await t.test('popup: every state fits Chrome’s 600px popup without scrolling, with whatever lies over it', async () => {
    // [query, ...steps]; a step is 'click #x' or 'hover #x'.
    const STATES = [
      [''], ['?pocket=signin'], ['?pocket=unpaired'], ['?pocket=unreachable'],
      ['?pocket=quiet'], ['?pocket=attention'], ['?pocket=paused'], ['?pocket=paused&chat=open'],
      ['?pocket=quiet&pick=empty'], ['?pocket=quiet&pick=fail'], ['?pocket=quiet&pick=old'],
      ['?pocket=attention&chat=open'], ['?pocket=attention&chat=open&lists=1&inc=on'], ['?pocket=attention&chat=long'], ['?pocket=attention&chat=url'],
      ['?pocket=quiet&chosen=1&engine=other&lists=1'], ['?pocket=quiet&page=none&chat=open'], ['?pocket=quiet&chat=open&site=blocked'], ['?pocket=quiet&chat=open&site=look'],
      ['?pocket=attention&chat=open', 'click #conv'], ['?pocket=attention', 'click #conv'], ['?pocket=quiet&chat=open&site=blocked', 'click #conv'],
      ['?pocket=attention&chat=open', 'hover #lend-tab'], ['?pocket=attention&chat=open', 'hover #lend-chrome'], ['?pocket=attention&chat=open', 'hover #lend-agent'],
      ['?pocket=attention&chat=open&site=look', 'hover #lend-tab'], ['?pocket=attention&chat=open&inc=on&lists=1', 'hover #lend-agent'],
      ['?pocket=attention&chat=open', 'click #start-chat'], ['?pocket=attention&chat=open', 'click #start-task', 'click #send-go'], ['?pocket=quiet&page=none&chat=open', 'click #start-task', 'click #send-go'],
      ['?pocket=attention&chat=open&attach=fail', 'click #attach-add'], ['?pocket=quiet&chosen=1&lists=1', 'click #attach-add'], ['?pocket=quiet&chosen=1&moved=1&lists=1', 'click #attach-shot'],
      ['?pocket=attention&chat=open&lent=tab'], ['?pocket=attention&chat=open&lent=chrome'], ['?pocket=attention&chat=open&lent=agent'],
      ['?pocket=attention&chat=open&site=look&lent=chrome'], ['?pocket=attention&chat=long&lent=chrome'], ['?pocket=attention&chat=url&lent=chrome'], ['?pocket=paused&lent=chrome&chat=open'],
      ['?pocket=attention&chat=open&lent=tab&holder=other'], ['?pocket=attention&chat=open&lent=chrome&holder=other'], ['?pocket=attention&chat=open&lent=agent&holder=other'],
      ['?pocket=attention&chat=open&lent=agent&holder=other', 'click #lend-fold'], ['?pocket=attention&chat=open&lent=chrome&holder=other&lists=1', 'click #lend-fold', 'hover #lend-chrome'],
      ['?pocket=attention&chat=open&lent=agent', 'click #start-chat'], ['?pocket=attention&chat=open&site=look&lent=chrome', 'click #start-task'], ['?pocket=attention&chat=open&lent=agent&holder=other', 'click #start-chat'],
      ['?pocket=attention&lent=tab&held=1'], ['?pocket=attention&lent=chrome&held=1'], ['?pocket=attention&lent=agent&held=1'], ['?pocket=attention&lent=chrome&held=1&chat=open'],
      ['?pocket=attention&ask=use'], ['?pocket=attention&ask=use&chat=open'], ['?pocket=attention&ask=list&chat=open'], ['?pocket=attention&ask=chrome&chat=open'],
      ['?pocket=attention&ask=agent&all=on&chat=open'], ['?pocket=attention&ask=agent&all=on&inc=on&chat=open'], ['?pocket=attention&ask=use&held=1'], ['?pocket=attention&ask=chrome&held=1&chat=open'],
      ['?pocket=attention&chat=open&lent=chrome&holder=other&ask=agent&inc=on'],
      ['?pocket=attention&chat=open&all=on&inc=on&note=private'], ['?pocket=attention&chat=open&note=incognito'],
      // Ones that would run taller, where what matters least gives way: Attach this page opened by hand under an ask,
      // and a two-line refusal under an open note box.
      ['?pocket=attention&ask=chrome&chat=open', 'click #send-fold'], ['?pocket=attention&ask=agent&all=on&chat=open', 'click #send-fold', 'click #start-chat'],
      ['?pocket=quiet&chat=open&tasks=refused', 'click #start-task', 'click #send-go'], ['?pocket=attention&chat=open&lent=agent&holder=other&tasks=refused', 'click #start-task', 'click #send-go'],
    ];
    for (const [query, ...steps] of STATES) {
      const p = await open('popup.html', query);
      await settle();
      for (const step of steps) {
        const [verb, sel] = step.split(' ');
        await until(() => shown(p, sel), `${query}: ${sel} to ${verb}`);
        await (verb === 'hover' ? p.hover(sel) : p.click(sel));
        await settle();
      }
      const what = [query, ...steps].join(' → ') || 'not connected';
      const height = await tall(p);
      assert.ok(height <= 600, `${what}: ${height}px tall`);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, what + ': no wider than the popup');
      assert.deepEqual(p.errors, [], what);
      await p.close();
    }
  });

  // 0.5.1: given in Pocket's New conversation box. The popup says it is waiting, for whom, and when control starts.
  await t.test('popup: control waiting for a new conversation says so, with no "Controlling" mark, and an ask from one says when control starts', async () => {
    const NOTE = 'Control starts when you send the first message of that conversation in Pocket.';
    for (const [lent, title] of [['tab', 'This tab, waiting'], ['chrome', 'All of Chrome, waiting'], ['agent', 'Agent browser, waiting']]) {
      const p = await open('popup.html', `?pocket=quiet&lent=${lent}&held=1`);
      await until(() => p.$eval('#live', x => !x.hidden), lent + ': what waits shows');
      assert.equal(await text(p, '#live h2 .label'), title);
      assert.equal(await p.$eval('#live h2 .mark', x => x.classList.contains('on')), false, lent + ': the mark is not lit while nothing controls it');
      assert.equal(await text(p, '#live .block-head button'), 'Take back control');
      assert.deepEqual(await p.$eval('#live .who-line a', x => [x.textContent, new URL(x.href).hash]), ['A new conversation', '#/chat/draft-5f0c2a9e41d74c1b9a632e8b'], lent + ': its link is the box\'s key, which Pocket opens as the New box');
      assert.match(await text(p, '#live'), new RegExp('Nothing controls it yet\\. ' + NOTE.replace(/\./g, '\\.')));
      assert.doesNotMatch(await text(p, '#live'), /Controlling|actions?\b/, lent);
      assert.deepEqual(p.errors, []);
      await p.close();
    }
    for (const kind of ['use', 'chrome', 'agent']) {
      const p = await open('popup.html', `?pocket=quiet&ask=${kind}&held=1${kind === 'agent' ? '&all=on&inc=on' : ''}`);
      await until(() => shown(p, '#ask'), kind + ': the ask');
      const words = await text(p, '#ask');
      assert.match(words, /^A new conversation/, kind);
      assert.ok(words.includes(NOTE), kind + ': ' + words);
      assert.deepEqual(p.errors, []);
      await p.close();
    }
    // Not held: none of it.
    const plain = await open('popup.html', '?pocket=quiet&ask=chrome');
    await until(() => shown(plain, '#ask'), 'the ask');
    assert.ok(!(await text(plain, '#ask')).includes(NOTE));
    await plain.close();
  });
});
