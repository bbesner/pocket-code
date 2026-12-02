// Pocket for Chrome 0.5.0: the popup and Options as pages, in a real Chromium, against the preview's stand-in for
// chrome.* (chrome-extension/tools/preview). What a unit test of the worker cannot see: a button that stays dead after
// its first use, a row that is missing, a name a voice user cannot say, a title that widens the popup, a popup with
// nothing to press because no conversation is open in Pocket.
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

const LOX = '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44', WOODFIELD = '9b1d7e30-5a2c-4f6e-8d14-0c3a6b9e2f71';

test('the popup and Options in a real Chromium, on the preview stand-in', { timeout: 180_000, skip: fs.existsSync(chromium) ? false : 'no Chromium at ' + chromium }, async t => {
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
  const text = (p, sel) => p.$eval(sel, x => x.textContent.replace(/\s+/g, ' ').trim());
  const shown = (p, sel) => p.$eval(sel, x => !x.hidden && x.getClientRects().length > 0).catch(() => false);
  // What the page sent to Pocket: [path, method, parsed body].
  const sent = (p, where) => p.evaluate(w => (window.__calls || []).filter(c => c[0] === 'fetch' && new URL(c[1]).pathname === w).map(c => [c[2], c[3] ? JSON.parse(c[3]) : null]), where);
  const closed = p => p.evaluate(() => (window.__calls || []).some(c => c[0] === 'window.close'));

  await t.test('Options: Take back everything works a second time', async () => {
    const p = await open('options.html', '?pocket=quiet&lent=chrome&inc=on', 900);
    const two = () => p.evaluate(async () => {
      const now = Date.now(), who = { session: '5f0c2a9e-41d7-4c1b-9a63-2e8b7d0c1f44', conversation: 'Lox Club camera outage', boot: 'preview' };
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

  await t.test('popup: every Give control button is named by its visible word first', async () => {
    const p = await open('popup.html', '?pocket=quiet&chat=open&inc=on');
    await until(async () => (await rows(p)).length === 3, 'three things to give control of');
    const got = await rows(p);
    assert.deepEqual(got.map(r => r[0]), ['lend-tab', 'lend-chrome', 'lend-agent']);
    assert.deepEqual(got.map(r => r[1]), ['Give control', 'Give control', 'Start']);
    for (const [id, word, name] of got) assert.ok(name.startsWith(word), `${id}: “${name}” starts with “${word}”`);
    assert.deepEqual(got.map(r => r[2]), ['Give control of this tab to Lox Club camera outage', 'Give control of all of Chrome to Lox Club camera outage', 'Start an agent browser for Lox Club camera outage']);
    const off = await open('popup.html', '?pocket=quiet&chat=open');
    await until(async () => (await rows(off)).length === 3, 'three rows with Incognito off');
    const setUp = (await rows(off))[2];
    assert.equal(setUp[1], 'Set up');
    assert.ok(setUp[2].startsWith('Set up'), setUp[2]);
    // The conversation it is all for is named once, above both Attach and Give control, with the way to change it.
    assert.equal(await text(p, '#for h2'), 'For Lox Club camera outage');
    const change = await p.$eval('#pick-change', x => [x.textContent, x.getAttribute('aria-label')]);
    assert.equal(change[0], 'Change');
    assert.ok(change[1].startsWith(change[0]), change[1]);
    assert.deepEqual(await p.$$eval('main > section, body > section', l => l.map(x => x.id).filter(id => ['for', 'send', 'lend'].includes(id))), ['for', 'send', 'lend'], 'the conversation, then Attach, then Give control');
    for (const sel of ['#lend', '#live', '#for']) assert.equal(await p.$eval(sel, x => x.getAttribute('aria-live')), null, sel + ' is repainted whole, so it is not a live region');
    assert.deepEqual([...p.errors, ...off.errors], []);
    await p.close(); await off.close();
  });

  await t.test('popup: under all of Chrome, another conversation can still be given this tab, and the same one never twice', async () => {
    const same = await open('popup.html', '?pocket=quiet&chat=open&lent=chrome');
    await until(() => same.$eval('#live', x => !x.hidden), 'what is under control shows');
    assert.match(await text(same, '#live'), /Controlling all of Chrome/);
    assert.equal(await text(same, '#live .block-head button'), 'Take back control');
    assert.deepEqual((await rows(same)).map(r => r[0]), ['lend-agent'], 'the conversation that controls all of Chrome is offered only the agent browser');
    const other = await open('popup.html', '?pocket=quiet&chat=open&lent=chrome&holder=other');
    await until(async () => (await rows(other)).length > 0, 'something to give control of');
    assert.deepEqual((await rows(other)).map(r => r[0]), ['lend-tab', 'lend-agent'], 'another conversation can be given this tab; all of Chrome is taken');
    assert.match(await other.$eval('#live', x => x.textContent), /Woodfield NVR swap/);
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

  await t.test('popup: with no conversation open in Pocket, the newest ones are listed, and choosing one is all it takes', async () => {
    const p = await open('popup.html', '?pocket=quiet&inc=on');
    await until(() => shown(p, '#for .pick .row'), 'the list of conversations');
    assert.equal(await text(p, '#for h2'), 'Choose a conversation');
    const list = await p.$$eval('#for .pick .row', l => l.map(x => x.querySelector('.label').textContent));
    assert.equal(list.length, 6);
    assert.deepEqual(list.slice(0, 2), ['Lox Club camera outage', 'Woodfield NVR swap']);
    assert.equal(await text(p, '#for .pick li:first-child .tag'), 'Running', 'one that is working says so');
    assert.equal(await p.$$eval('#for .pick .tag', l => l.length), 1);
    assert.match(await text(p, '#for'), /Choosing sends nothing\./);
    // Until one is chosen: nothing to give control to, and Attach says why it is not there.
    assert.equal(await shown(p, '#lend'), false);
    assert.equal(await shown(p, '#attach'), false);
    assert.equal(await text(p, '#attach-none'), 'Choose a conversation above to attach this page to it.');
    assert.equal(await shown(p, '#send-toggle'), true, 'a new conversation or a task needs no choice');
    assert.deepEqual((await sent(p, '/api/bridge/conversations')).map(c => c[0]), ['GET']);

    await p.click('#for .pick li:nth-child(2) .row');
    await until(async () => (await rows(p)).length === 3, 'the Give control rows');
    assert.equal(await text(p, '#for h2'), 'For Woodfield NVR swap');
    assert.deepEqual((await rows(p)).map(r => r[2]), ['Give control of this tab to Woodfield NVR swap', 'Give control of all of Chrome to Woodfield NVR swap', 'Start an agent browser for Woodfield NVR swap']);
    assert.equal(await shown(p, '#attach'), true);
    assert.equal(await shown(p, '#attach-none'), false);
    assert.deepEqual(await p.$$eval('#attach button', l => l.map(x => x.textContent)), ['Attach', 'Screenshot only']);
    assert.equal(await p.evaluate(() => document.activeElement?.id), 'pick-change', 'the keyboard stays where the list was');
    const kept = await p.evaluate(async () => (await chrome.storage.session.get('pocketTarget')).pocketTarget);
    assert.equal(kept.session, WOODFIELD);
    assert.equal(kept.title, 'Woodfield NVR swap');
    assert.deepEqual(await sent(p, '/api/bridge/attach'), [], 'choosing sends nothing');
    assert.deepEqual(await sent(p, '/api/bridge/send'), []);
    assert.equal(await closed(p), false);

    // Change: the list again, the chosen one marked, and Cancel puts it back.
    await p.click('#pick-change');
    await until(() => shown(p, '#for .pick .row'), 'the list again');
    assert.deepEqual(await p.$$eval('#for .pick .row[aria-current="true"] .label', l => l.map(x => x.textContent)), ['Woodfield NVR swap']);
    const cancel = await p.$$eval('#for .block-head button', l => l.map(x => x.textContent));
    assert.deepEqual(cancel, ['Cancel']);
    await p.click('#for .block-head button');
    await until(async () => await text(p, '#for h2') === 'For Woodfield NVR swap', 'Cancel keeps the conversation');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('popup: no conversations, and a list Pocket could not give', async () => {
    const none = await open('popup.html', '?pocket=quiet&pick=empty');
    await until(async () => /no conversations yet/.test(await text(none, '#for')), 'the empty list says so');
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
      assert.equal(await shown(p, '#send-toggle'), true, 'the page can still start a new conversation');
    }
    assert.deepEqual([...none.errors, ...failed.errors], []);
    await none.close(); await failed.close();
  });

  await t.test('popup: Attach to a conversation chosen earlier stays open and says where it went; Screenshot only sends no text', async () => {
    const p = await open('popup.html', '?pocket=quiet&chosen=1&lists=1');
    await until(() => shown(p, '#attach-add'), 'Attach');
    assert.equal(await text(p, '#for h2'), 'For Lox Club camera outage');
    await p.click('#attach-add');
    await until(async () => /Attached to/.test(await text(p, '#send-state')), 'it says it is attached');
    assert.equal(await text(p, '#send-state'), 'Attached to Lox Club camera outage. It is in the message box, unsent. Open it');
    assert.equal(await p.$eval('#send-state a', x => new URL(x.href).hash), '#/chat/' + LOX);
    assert.equal(await closed(p), false, 'no Pocket tab shows it, so the popup stays to say so');
    const [[method, body]] = await sent(p, '/api/bridge/attach');
    assert.equal(method, 'POST');
    assert.equal(body.session, LOX);
    assert.ok(body.page.text, 'the page’s text went');
    assert.ok(body.page.shot, 'and a screenshot');
    assert.equal(await p.$eval('#attach-add', x => x.disabled), false, 'and it can be pressed again');

    const shot = await open('popup.html', '?pocket=quiet&chosen=1&lists=1');
    await until(() => shown(shot, '#attach-shot'), 'Screenshot only');
    await shot.click('#attach-shot');
    await until(async () => /Attached to/.test(await text(shot, '#send-state')), 'it says it is attached');
    const [[, only]] = await sent(shot, '/api/bridge/attach');
    assert.equal(only.session, LOX);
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
    await until(() => shown(p, '#send-toggle'), 'the toggle');
    await p.click('#send-toggle'); await p.click('#send-form button[value=task]');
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

  await t.test('popup: a conversation whose engine can’t control Chrome says so in place of the Give control rows, and Attach stays', async () => {
    const p = await open('popup.html', '?pocket=quiet&chosen=1&engine=other&lists=1');
    await until(() => shown(p, '#lend'), 'the Give control block');
    assert.equal(await text(p, '#for h2'), 'For Lox Club camera outage');
    assert.equal(await text(p, '#lend h2'), 'Give control');
    assert.equal(await text(p, '#lend .help'), 'OpenRouter conversations can\'t control Chrome. You can still attach a page to it.');
    assert.equal(await p.$$eval('#lend button', l => l.length), 0, 'nothing to click that Chrome would be asked for');
    assert.equal(await shown(p, '#attach-add'), true);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
    // Chosen from the list, the same (the list carries the reason too).
    const q = await open('popup.html', '?pocket=quiet&engine=other');
    await until(() => shown(q, '#for .pick .row'), 'the list');
    await q.click('#for .pick li:first-child .row');
    await until(() => shown(q, '#lend'), 'the Give control block after choosing');
    assert.equal(await text(q, '#lend .help'), 'OpenRouter conversations can\'t control Chrome. You can still attach a page to it.');
    assert.equal(await q.$$eval('#lend button', l => l.length), 0);
    assert.deepEqual([...p.errors, ...q.errors], []);
    await p.close(); await q.close();
  });

  await t.test('popup: with no blocked sites, the All of Chrome row says so and links to Options', async () => {
    const bare = await open('popup.html', '?pocket=quiet&chat=open');
    await until(async () => (await rows(bare)).length === 3, 'the rows');
    assert.match(await text(bare, '#lend-chrome .d'), /You have no blocked sites yet: add your bank and the like\.$/);
    assert.equal(await bare.$$eval('#lend-chrome .d a, #lend-chrome .d button', l => l.length), 1, 'with the way to Options');
    const listed = await open('popup.html', '?pocket=quiet&chat=open&lists=1');
    await until(async () => (await rows(listed)).length === 3, 'the rows');
    assert.equal(await text(listed, '#lend-chrome .d'), 'Every tab in your ordinary windows, signed in as you. Never your blocked sites.');
    assert.deepEqual([...bare.errors, ...listed.errors], []);
    await bare.close(); await listed.close();
  });

  await t.test('popup: something asked for or under control keeps the list folded to one line', async () => {
    const p = await open('popup.html', '?pocket=quiet&ask=chrome');
    await until(() => shown(p, '#ask'), 'the ask');
    await until(() => shown(p, '#for'), 'the conversation line');
    assert.equal(await text(p, '#for h2'), 'No conversation chosen');
    assert.equal(await p.$$eval('#for .pick .row', l => l.length), 0, 'the list does not push the ask down');
    const choose = await p.$eval('#pick-change', x => [x.textContent, x.getAttribute('aria-label')]);
    assert.equal(choose[0], 'Choose');
    assert.ok(choose[1].startsWith('Choose'), choose[1]);
    await p.click('#pick-change');
    await until(() => shown(p, '#for .pick .row'), 'Choose opens the list');
    assert.deepEqual(p.errors, []);
    await p.close();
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
