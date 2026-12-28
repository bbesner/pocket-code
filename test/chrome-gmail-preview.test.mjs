// Pocket for Chrome 0.8.1: gmail.js (Pocket in Gmail) as it runs in a page, in a real Chromium, on the preview's stand-in
// for Gmail (chrome-extension/tools/preview/gmail-mock.html). That page has what the script reads from the real one (rows
// with a conversation id in a subject line that also holds the row's labels, the same subject and id once more in a hidden
// summary for screen readers that comes first in the row, senders named with an email attribute, row
// buttons in a toolbar, ticked rows, an open conversation's subject followed by its labels, the mailbox address in the
// title) and Gmail's rule that no script writes HTML as text, so a slip into innerHTML fails here as it would there. What
// this cannot show is Gmail's own page changing under it: on a page it does not recognise the script shows nothing, which
// is tested, and the first run on the real Gmail is the owner's.
// The script's own elements are in closed shadow roots, so they are read here the way a screen reader reads them and
// pressed where they are drawn.
// Skipped when no Chromium is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

const chromium = process.env.CHROMIUM || path.join(os.homedir(), '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome');
const ext = path.resolve(import.meta.dirname, '../chrome-extension');
const serve = path.join(ext, 'tools/preview/serve.mjs');
const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, what, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return; await sleep(40); } assert.fail('never: ' + what); };
// The mock's rows: 1 not in Pocket, 2 New (and the owner is one of its senders), 3 not in Pocket with two senders, 4 Done,
// 5 not in Pocket, 6 Working, 8 In Pocket, 9 on its way.
const ROW1 = '19bb2c3d4e5f6101', ROW2 = '19bb2c3d4e5f6102', ROW3 = '19bb2c3d4e5f6103', ROW4 = '19bb2c3d4e5f6104', ROW5 = '19bb2c3d4e5f6105';
const IDS = ['pocket-for-chrome-gmail', 'pocket-for-chrome-gmail-open', 'pocket-for-chrome-gmail-actions', 'pocket-for-chrome-gmail-row'];
const ADD = 'Add to Pocket Inbox', STOP = 'Stop showing me these';
const NEW = 'New: In your Pocket Inbox, not read there yet. Open it in Pocket.';

test('Pocket in Gmail in a real Chromium, on the stand-in for Gmail', { timeout: 300_000, skip: fs.existsSync(chromium) ? false : 'no Chromium at ' + chromium }, async t => {
  const { default: puppeteer } = await import('puppeteer-core');
  const port = await freePort();
  const server = spawn(process.execPath, [serve, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => server.kill());
  await new Promise(r => server.stdout.once('data', r));
  const browser = await puppeteer.launch({ executablePath: chromium, headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const base = `http://127.0.0.1:${port}`;
  const open = async (query = '', { theme = 'light' } = {}) => {
    const p = await browser.newPage(); p.errors = [];
    p.on('pageerror', e => p.errors.push(e.message));
    p.on('console', m => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) p.errors.push(m.text()); });
    await p.setViewport({ width: 1360, height: 720 });
    await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
    await p.goto(`${base}/__gmail${query}`, { waitUntil: 'networkidle0' });
    await until(() => p.evaluate(() => window.__asked.some(m => m.type === 'gmailStatus')), 'the script asking where its conversations stand');
    await sleep(120);
    return p;
  };
  // Everything a screen reader is given, flat: [{ role, name }]. It reaches into the script's closed shadow roots.
  const heard = async p => {
    const out = [], walk = n => { if (!n) return; out.push({ role: n.role, name: n.name || '' }); for (const c of n.children || []) walk(c); };
    walk(await p.accessibility.snapshot({ interestingOnly: false }));
    return out;
  };
  const buttons = async p => (await heard(p)).filter(n => n.role === 'button').map(n => n.name);
  const pocket = async p => (await buttons(p)).filter(x => /Pocket|Stop /.test(x));
  const notice = async p => { const all = await heard(p), i = all.findIndex(n => n.role === 'status'); return i < 0 ? '' : (all.slice(i + 1).find(n => n.role === 'StaticText')?.name || ''); };
  const says = (p, re) => until(async () => re.test(await notice(p)), 'the notice saying ' + re, 6000);
  const asked = p => p.evaluate(() => window.__asked.filter(m => m.type !== 'gmailStatus')); // what the script asked for, beyond where things stand
  const again = p => p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); }); // the tab is looked at again: the script asks Pocket anew
  const clicks = p => p.evaluate(() => window.__rowClicks || 0);
  const box = async (p, n) => (await p.$(`#rows tr:nth-child(${n})`)).boundingBox();
  const hover = async (p, n) => { const b = await box(p, n); await p.mouse.move(b.x + 420, b.y + b.height / 2, { steps: 3 }); await sleep(200); };
  // The script's buttons for the row pointed at, where they sit at the end of the row's own.
  const acts = p => p.evaluate(() => {
    const e = document.getElementById('pocket-for-chrome-gmail-row');
    if (!e) return null;
    const b = e.getBoundingClientRect(), bar = e.parentElement, tr = e.closest('tr').getBoundingClientRect();
    return { left: b.left, right: b.right, y: b.top + b.height / 2, w: b.width, last: bar.lastElementChild === e, inBar: bar.getAttribute('role') === 'toolbar', inRow: b.right <= tr.right && b.top >= tr.top - 1 && b.bottom <= tr.bottom + 1,
      own: [...bar.children].filter(c => c !== e).map(c => { const r = c.getBoundingClientRect(); return { title: c.title, left: r.left, right: r.right, w: r.width }; }) };
  });
  const point = async (p, n) => { await hover(p, n); await until(async () => Boolean(await acts(p)), 'the row buttons on row ' + n); return acts(p); };
  const pressAt = async (p, x, y) => { await p.mouse.move(x, y, { steps: 4 }); await sleep(80); await p.mouse.down(); await p.mouse.up(); };
  const pressAdd = async (p, n) => { const a = await point(p, n); await pressAt(p, a.right - 18, a.y); };   // Add is the last one on the right
  const pressStop = async (p, n) => { const a = await point(p, n); await pressAt(p, a.left + 18, a.y); };   // Stop showing me these is left of it
  const under = (p, x, y) => p.evaluate((a, b) => document.elementFromPoint(a, b)?.closest('[id]')?.id || '', x, y);
  const pill = (p, n) => p.evaluate(i => {
    const tr = document.querySelector(`#rows tr:nth-child(${i})`), e = tr.querySelector('[data-pocket-for-chrome-status]');
    if (!e) return null;
    const b = e.getBoundingClientRect(), tag = tr.querySelector('.tag').getBoundingClientRect(), subj = tr.querySelector('.subj').getBoundingClientRect();
    const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, right: b.right, h: b.height, w: b.width, first: e.parentElement.firstElementChild === e, tag: tag.width ? tag.left : null, subj: subj.left,
      line: e.parentElement.className, heardOnly: Boolean(e.closest('.afn')), onTop: at === e, name: tr.querySelector('[role="checkbox"]').getAttribute('aria-labelledby') ? document.getElementById(tr.querySelector('[role="checkbox"]').getAttribute('aria-labelledby')).textContent : '' };
  }, n);
  const dialog = async p => { const all = await heard(p), i = all.findIndex(n => n.role === 'dialog'); return i < 0 ? null : all.slice(i + 1).filter(n => n.role === 'button').map(n => n.name).filter(x => /^Stop mail from |^Cancel$/.test(x)); };

  await t.test('a conversation in Pocket says where it stands, first on its subject line; one that is not says nothing', async () => {
    const p = await open();
    const names = await buttons(p);
    for (const want of [NEW, 'Done: Finished in Pocket. Open it in Pocket.', 'Working: In your Pocket Inbox, with a conversation started on it. Open it in Pocket.', 'In Pocket: In your Pocket Inbox. Open it in Pocket.', 'Adding: On its way to your Pocket Inbox. Open it in Pocket.']) assert.ok(names.includes(want), want);
    assert.equal(names.filter(x => / Open it in Pocket\.$/.test(x)).length, 5, 'five of the ten rows are in Pocket');
    assert.ok(!names.includes(ADD) && !names.includes(STOP), 'no row button until a row is pointed at');
    assert.equal(await notice(p), '', 'the notice is hidden from a screen reader too until it has something to say');
    for (const n of [1, 3, 5, 7, 10]) assert.equal(await pill(p, n), null, 'row ' + n);
    for (const n of [2, 4, 6, 8, 9]) {
      const s = await pill(p, n);
      assert.ok(s && s.first && s.h >= 16 && s.right <= s.subj, `row ${n}: ${JSON.stringify(s)}`);
      if (s.tag !== null) assert.ok(s.right <= s.tag, 'before the row\'s own labels');
    }
    // Gmail was told nothing but the mailbox.
    assert.deepEqual(await p.evaluate(() => window.__asked), [{ type: 'gmailStatus', account: 'owner@example.com' }]);
    // A press opens that item in Pocket, and does not open the conversation in Gmail.
    const s = await pill(p, 2);
    await p.mouse.click(s.x, s.y);
    await until(async () => (await asked(p)).length === 1, 'the ask to open Pocket');
    assert.deepEqual(await asked(p), [{ type: 'gmailOpen', path: '/#/inbox/aaaaaaaaaa02' }]);
    assert.equal(await clicks(p), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('pointing at a row: Stop showing me these and Add at the far right of the row\'s own buttons, Add last', async () => {
    const p = await open();
    let a = await point(p, 1);
    assert.deepEqual((await pocket(p)).filter(x => !/Open it in Pocket/.test(x)), [STOP, ADD]);
    assert.ok(a.inBar && a.last && a.inRow && a.w === 72, JSON.stringify(a));
    assert.deepEqual(a.own.map(o => o.title), ['Archive', 'Delete', 'Mark as unread', 'Snooze'], 'the row\'s own buttons are all still there');
    assert.ok(a.own.every(o => o.w === 36 && o.right <= a.left), 'and none is covered or squeezed');
    assert.equal(await under(p, a.right - 18, a.y), 'pocket-for-chrome-gmail-row');
    // A conversation that is in Pocket: nothing to add, so only Stop showing me these.
    a = await point(p, 2);
    await until(async () => (await acts(p)).w === 36, 'one button on a row that is in Pocket');
    assert.ok(!(await buttons(p)).includes(ADD));
    assert.ok((await buttons(p)).includes(STOP));
    // One that is finished there can be added again.
    await point(p, 4);
    await until(async () => (await buttons(p)).includes('Add to Pocket Inbox again'), 'Add again on a finished one');
    // One on its way: not twice.
    await point(p, 9);
    await until(async () => (await acts(p)).w === 36, 'one button on a row that is on its way');
    // Off the list: they go.
    await p.mouse.move(120, 40, { steps: 3 });
    await until(async () => !(await buttons(p)).includes(STOP) && !(await acts(p)), 'the row buttons going, and leaving Gmail\'s toolbar');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('Add: asks the worker for that conversation and the mailbox, opens nothing in Gmail, and the row says Adding, then New', async () => {
    const p = await open();
    await pressAdd(p, 5);
    await says(p, /^Adding to your Pocket Inbox\. It shows there within a minute or two\.$/);
    assert.deepEqual(await asked(p), [{ type: 'gmailSend', threads: [ROW5], account: 'owner@example.com' }]);
    assert.equal(await clicks(p), 0, 'the row under the button was not clicked');
    const s = await pill(p, 5);
    assert.ok(s && s.first, 'the row has a status now');
    assert.equal((await buttons(p)).filter(x => /^Adding: /.test(x)).length, 2);
    await until(async () => (await acts(p))?.w === 36, 'Add leaving the row it was pressed on');
    // Pocket's watcher gets to it: the row says New the next time the script asks.
    await p.evaluate(id => window.__land(id), ROW5);
    await again(p);
    await until(async () => (await buttons(p)).filter(x => x === NEW).length === 2, 'the row saying New');
    // Open Pocket in the notice asks for the Inbox and the notice goes.
    assert.ok((await buttons(p)).includes('Open Pocket'));
    const where = await p.evaluate(() => ({ x: innerWidth / 2, y: innerHeight - 24 - 24 }));
    let hit = null;
    for (let dx = 0; dx < 320 && hit === null; dx += 8) { await p.mouse.click(where.x + dx, where.y); if ((await asked(p)).some(m => m.type === 'gmailOpen')) hit = dx; }
    assert.ok(hit !== null, 'Open Pocket was reachable');
    assert.deepEqual((await asked(p)).at(-1), { type: 'gmailOpen', path: '/#/inbox' });
    assert.equal(await clicks(p), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('a row that only carries the newer form of the id is read the same', async () => {
    const p = await open('?status=none');
    await p.evaluate(() => document.querySelector('#rows tr:nth-child(5) .subj').removeAttribute('data-legacy-thread-id'));
    await pressAdd(p, 5);
    await says(p, /^Adding to your Pocket Inbox/);
    assert.deepEqual((await asked(p)).map(m => m.threads), [[ROW5]]);
    await p.close();
  });

  // Gmail writes each row's subject twice with the conversation's id: first in a summary for screen readers that is kept
  // out of sight, then in the line that shows. 0.8.0 put the status with the first one, where nobody could see it.
  for (const [query, how] of [['', 'cut to nothing'], ['&summary=away', 'moved off the page'], ['&link=none', 'cut to nothing, and the subject\'s cell is not marked as a link'], ['&summary=none', 'left out']]) {
    await t.test('the status is drawn where the subject shows, not in the row\'s summary for screen readers (' + how + ')', async () => {
      const p = await open('?status=mixed' + query);
      for (const n of [2, 4, 6, 8, 9]) {
        const s = await pill(p, n);
        assert.ok(s, 'row ' + n + ' has its status');
        assert.equal(s.heardOnly, false, `row ${n} is not in the hidden summary`);
        assert.equal(s.line, 'xt', `row ${n} is on the subject's line`);
        assert.ok(s.first && s.onTop && s.w >= 24 && s.h >= 16 && s.right <= s.subj, `row ${n} shows, first on the line: ${JSON.stringify(s)}`);
        assert.ok(!/New|Working|Done|In Pocket|Adding/.test(s.name), `row ${n}: the tick box's name is Gmail's own: ${s.name}`);
      }
      assert.equal(await p.evaluate(() => document.querySelectorAll('.afn [data-pocket-for-chrome-status]').length), 0);
      assert.deepEqual(p.errors, []);
      await p.close();
    });
  }

  await t.test('a row Gmail redraws as another conversation while the pointer rests on it, and a subject that holds an address', async () => {
    const p = await open('?status=none');
    await point(p, 5);
    // Gmail reuses the row for another conversation (new mail came in above it): its id and its senders change in place.
    await p.evaluate(id => { const tr = document.querySelector('#rows tr:nth-child(5)'); for (const s of tr.querySelectorAll('[data-legacy-thread-id]')) { s.setAttribute('data-legacy-thread-id', id); s.setAttribute('data-thread-id', '#thread-f:' + BigInt('0x' + id)); } for (const n of tr.querySelectorAll('[email]')) n.setAttribute('email', 'someone@new.example'); }, '19bb2c3d4e5f61aa');
    const a = await acts(p);
    await pressAt(p, a.right - 18, a.y);
    await says(p, /^Adding to your Pocket Inbox/);
    assert.deepEqual((await asked(p)).map(m => m.threads), [['19bb2c3d4e5f61aa']], 'the conversation the row shows now, not the one it showed when the pointer came');
    // The mailbox is the last address in the title: an address in the subject is not it.
    await p.evaluate(() => { window.__asked.length = 0; document.title = 'Invoice from billing@acme.example - owner@example.com - Example Mail'; });
    await again(p);
    await until(() => p.evaluate(() => window.__asked.some(m => m.type === 'gmailStatus')), 'asking where things stand again');
    assert.deepEqual(await p.evaluate(() => [...new Set(window.__asked.filter(m => m.type === 'gmailStatus').map(m => m.account))]), ['owner@example.com']);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('the shortcut: ticked rows first, else the row pointed at, else it says what to do', async () => {
    const p = await open('?status=none');
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await says(p, /^Open a conversation, tick one or point at one, then add it to your Pocket Inbox\.$/);
    assert.deepEqual(await asked(p), []);
    await point(p, 4);
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await says(p, /^Adding to your Pocket Inbox/);
    assert.deepEqual((await asked(p)).map(m => m.threads), [[ROW4]]);
    for (const n of [2, 3]) await p.click(`#rows tr:nth-child(${n}) [role="checkbox"]`);
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await says(p, /^Adding 2 conversations to your Pocket Inbox\. They show there within a minute or two\.$/);
    assert.deepEqual((await asked(p)).at(-1), { type: 'gmailSend', threads: [ROW2, ROW3], account: 'owner@example.com' });
    // More than twenty ticked: none is asked for.
    await p.evaluate(() => { const tb = document.getElementById('rows'); for (let i = 0; i < 20; i++) { const tr = tb.firstElementChild.cloneNode(true); for (const s of tr.querySelectorAll('[data-legacy-thread-id]')) s.setAttribute('data-legacy-thread-id', '19bb2c3d4e5f7' + String(i).padStart(3, '0')); tr.querySelector('[role="checkbox"]').setAttribute('aria-checked', 'true'); tb.append(tr); } });
    const before = (await asked(p)).length;
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await says(p, /^22 conversations are ticked\. Add up to 20 at a time\.$/);
    assert.equal((await asked(p)).length, before);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('Stop showing me these: the owner chooses a sender first; only then is Pocket asked, and the notice says what the watcher did', async () => {
    const p = await open();
    await pressStop(p, 3);
    await until(async () => Boolean(await dialog(p)), 'the choice of sender');
    assert.deepEqual(await dialog(p), ['Stop mail from office@harborpoint.example', 'Stop mail from jobs@brightline.example', 'Cancel']);
    assert.ok((await heard(p)).some(n => n.role === 'StaticText' && /skips your inbox from now on\. It is marked read and kept under the label Pocket Filtered/.test(n.name)), 'it says what will happen');
    assert.deepEqual(await asked(p), [], 'nothing is asked until a sender is chosen');
    assert.equal(await clicks(p), 0);
    // Escape closes it and asks nothing.
    await p.keyboard.press('Escape');
    await until(async () => !(await dialog(p)), 'the choice closing');
    assert.deepEqual(await asked(p), []);
    // It opens with no sender in focus: Enter (held from opening it, say) chooses nothing.
    await pressStop(p, 3);
    await until(async () => Boolean(await dialog(p)), 'the choice again');
    await p.keyboard.press('Enter');
    assert.deepEqual(await asked(p), [], 'Enter on the box itself asks nothing');
    assert.ok(await dialog(p), 'and it stays open');
    // Cancel: the two senders, then Cancel.
    await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await p.keyboard.press('Enter');
    await until(async () => !(await dialog(p)), 'Cancel closing it');
    assert.deepEqual(await asked(p), []);
    // The second sender, by keyboard.
    await pressStop(p, 3);
    await until(async () => Boolean(await dialog(p)), 'the choice a third time');
    await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await p.keyboard.press('Enter');
    await says(p, /^Asked\. Mail from jobs@brightline\.example skips your inbox within a minute or two\.$/);
    assert.deepEqual(await asked(p), [{ type: 'gmailMute', thread: ROW3, from: 'jobs@brightline.example', account: 'owner@example.com' }]);
    assert.equal(await dialog(p), null);
    assert.equal(await p.evaluate(() => window.__pageKeys || 0) <= 1, true, 'the keys pressed in the choice did not reach Gmail (Escape is taken before the page)');
    assert.equal(await clicks(p), 0);
    // The watcher made the filter: said once, when the script next asks.
    await p.evaluate(() => window.__muted('jobs@brightline.example', true, 14));
    await again(p);
    await says(p, /^Mail from jobs@brightline\.example now skips your inbox\. 14 moved to Pocket Filtered\.$/);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('Stop showing me these: never the owner\'s own address, a click away closes it, and a refusal or a failed filter is said', async () => {
    let p = await open();
    await pressStop(p, 2); // from Marcus and the owner
    await until(async () => Boolean(await dialog(p)), 'the choice of sender');
    assert.deepEqual(await dialog(p), ['Stop mail from marcus@lindqvist.example', 'Cancel']);
    await p.mouse.click(120, 400);
    await until(async () => !(await dialog(p)), 'a click elsewhere closing it');
    assert.deepEqual(await asked(p), []);
    // The watcher could not make the filter.
    await pressStop(p, 1);
    await until(async () => Boolean(await dialog(p)), 'the choice of sender');
    await p.keyboard.press('Tab'); await p.keyboard.press('Enter');
    await says(p, /^Asked\. Mail from dana@harborpoint\.example/);
    await p.evaluate(() => window.__muted('dana@harborpoint.example', false, 0, 'Google did not let Inbox Watch make filters.'));
    await again(p);
    await says(p, /^Pocket did not stop mail from dana@harborpoint\.example\. Google did not let Inbox Watch make filters\.$/);
    await p.close();
    p = await open('?mute=refused');
    await pressStop(p, 1);
    await until(async () => Boolean(await dialog(p)), 'the choice of sender');
    await p.keyboard.press('Tab'); await p.keyboard.press('Enter');
    await says(p, /^This browser has asked for 10 senders in ten minutes\. Wait a little\.$/);
    await p.close();
    p = await open('?mute=waiting');
    await pressStop(p, 1);
    await until(async () => Boolean(await dialog(p)), 'the choice of sender');
    await p.keyboard.press('Tab'); await p.keyboard.press('Enter');
    await says(p, /^Already asked for\. Pocket is making the filter for dana@harborpoint\.example\.$/);
    // A row whose senders cannot be read: it says so and asks nothing.
    await p.evaluate(() => { for (const n of document.querySelectorAll('#rows tr:nth-child(5) [email]')) n.removeAttribute('email'); });
    await pressStop(p, 5);
    await says(p, /^Pocket could not read who sent this on Gmail's page\. Open the email and try from there\.$/);
    assert.equal((await asked(p)).length, 1);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('what Pocket can do decides what is offered: no filters, another mailbox, a Pocket that does not say', async () => {
    let p = await open('?status=nofilter'); // the watcher cannot make filters: Add, and no Stop showing me these
    let a = await point(p, 1);
    assert.equal(a.w, 36);
    assert.ok((await buttons(p)).includes(ADD) && !(await buttons(p)).includes(STOP));
    await hover(p, 2); await sleep(250);
    assert.equal(await acts(p), null, 'nothing to offer on a row that is in Pocket');
    await p.close();
    p = await open('?status=other'); // Inbox Watch reads another mailbox: nothing is shown
    await hover(p, 1); await sleep(300);
    assert.equal(await acts(p), null);
    assert.deepEqual(await pocket(p), []);
    await p.close();
    p = await open('?status=off'); // nothing known (an older Pocket, or it is not reachable): Add as before, and no status
    a = await point(p, 1);
    assert.equal(a.w, 36);
    assert.deepEqual(await pocket(p), [ADD]);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('a row with no room in its own buttons, or with none: the two are drawn on top of the page, on the row, and work the same', async () => {
    let p = await open('?toolbar=tight');
    await hover(p, 1);
    await until(async () => (await buttons(p)).includes(ADD), 'the buttons');
    assert.equal(await acts(p), null, 'not left in a toolbar that cuts them off');
    let s = await p.evaluate(() => { const tr = document.querySelector('#rows tr'), r = tr.getBoundingClientRect(), bar = tr.querySelector('[role="toolbar"]').getBoundingClientRect(); return { y: r.top + r.height / 2, bar: bar.left }; });
    assert.equal(await under(p, s.bar - 20, s.y), 'pocket-for-chrome-gmail', 'Add, just left of the row\'s own buttons');
    assert.equal(await under(p, s.bar - 56, s.y), 'pocket-for-chrome-gmail', 'Stop showing me these, left of it');
    for (const dx of [18, 54, 90, 126]) assert.notEqual(await under(p, s.bar + dx, s.y), 'pocket-for-chrome-gmail', 'the row\'s own buttons are not covered');
    await pressAt(p, s.bar - 20, s.y);
    await says(p, /^Adding to your Pocket Inbox/);
    assert.deepEqual(await asked(p), [{ type: 'gmailSend', threads: [ROW1], account: 'owner@example.com' }]);
    assert.equal(await clicks(p), 0);
    await p.close();
    // A cell that cuts off what no longer fits: Gmail's own Archive would go out of view if the two stayed in its toolbar.
    p = await open('?toolbar=clip');
    await hover(p, 1);
    await until(async () => (await buttons(p)).includes(ADD), 'the buttons');
    assert.equal(await acts(p), null, 'not left in a toolbar whose first button they push out of view');
    s = await p.evaluate(() => { const tr = document.querySelector('#rows tr'), r = tr.getBoundingClientRect(), bar = tr.querySelector('[role="toolbar"]'), b = bar.getBoundingClientRect();
      const own = [...bar.children].map(c => { const x = c.getBoundingClientRect(), at = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2); return c.title + ':' + (c.contains(at) ? 'seen' : 'covered'); });
      return { y: r.top + r.height / 2, bar: b.left, own }; });
    assert.deepEqual(s.own, ['Archive:seen', 'Delete:seen', 'Mark as unread:seen', 'Snooze:seen'], 'every button of the row\'s own is still in view');
    assert.equal(await under(p, s.bar - 20, s.y), 'pocket-for-chrome-gmail', 'Add, just left of the row\'s own buttons');
    assert.equal(await clicks(p), 0);
    await p.close();
    p = await open('?toolbar=none');
    await hover(p, 3);
    await until(async () => (await buttons(p)).includes(ADD), 'the buttons');
    s = await p.evaluate(() => { const r = document.querySelector('#rows tr:nth-child(3)').getBoundingClientRect(); return { y: r.top + r.height / 2, right: r.right }; });
    assert.equal(await under(p, s.right - 30, s.y), 'pocket-for-chrome-gmail');
    await pressAt(p, s.right - 66, s.y); // Stop showing me these
    await until(async () => Boolean(await dialog(p)), 'the choice of sender');
    assert.deepEqual(await asked(p), []);
    assert.equal(await clicks(p), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('an open conversation that is not in Pocket: Add and Stop showing me these after its labels, and a refusal is what the notice says', async () => {
    const p = await open('?view=open&answer=mailbox');
    await until(() => p.evaluate(() => document.querySelector('.conv .ha').lastElementChild?.id === 'pocket-for-chrome-gmail-actions'), 'the buttons after the labels');
    await until(async () => (await buttons(p)).includes(STOP), 'Stop showing me these');
    assert.deepEqual(await pocket(p), [STOP, ADD], 'Add is the last thing on the right, as on a row');
    assert.equal(await p.evaluate(() => Boolean(document.getElementById('pocket-for-chrome-gmail-open'))), false, 'no status: it is not in Pocket');
    const r = await p.$eval('#pocket-for-chrome-gmail-actions', e => { const b = e.getBoundingClientRect(), h = document.querySelector('.conv h2').getBoundingClientRect(), lbl = [...document.querySelectorAll('.conv .lbl')].filter(n => n.getClientRects().length).pop().getBoundingClientRect(); return { left: b.left, right: b.right, y: b.top + b.height / 2, w: b.width, h: b.height, after: b.left >= lbl.right, level: Math.abs((b.top + b.height / 2) - (h.top + h.height / 2)) }; });
    assert.ok(r.after && r.level < 8 && r.h >= 24 && r.w > 200, JSON.stringify(r));
    assert.equal(await p.$eval('.conv h2', h => h.textContent), 'Gate controller offline at the north entrance', 'Gmail\'s own heading is as it was');
    await p.mouse.click(r.right - 30, r.y);
    await says(p, /^Inbox Watch reads owner@example\.com\. This Gmail tab is other@example\.com/);
    assert.deepEqual(await asked(p), [{ type: 'gmailSend', threads: [ROW1], account: 'owner@example.com' }]);
    assert.ok((await buttons(p)).includes(ADD), 'still offered');
    assert.ok(!(await buttons(p)).includes('Open Pocket'), 'a refusal offers nowhere to go');
    // The shortcut means the open conversation.
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await until(async () => (await asked(p)).length === 2, 'the shortcut\'s ask');
    assert.deepEqual((await asked(p))[1].threads, [ROW1]);
    // Gmail closes the conversation: the buttons go with it.
    await p.evaluate(() => { document.getElementById('open-view').hidden = true; document.getElementById('list-view').hidden = false; document.getElementById('rows').append(document.createElement('tr')); });
    await until(() => p.evaluate(() => !document.getElementById('pocket-for-chrome-gmail-actions')), 'the buttons leaving with the conversation');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('an open conversation that is in Pocket: its status first, straight after the subject, and a press opens the item', async () => {
    let p = await open('?view=open&id=' + ROW2);
    await until(() => p.evaluate(() => document.querySelector('.conv h2').nextElementSibling?.id === 'pocket-for-chrome-gmail-open'), 'the status beside the subject');
    assert.deepEqual(await pocket(p), ['In Pocket: New', STOP], 'nothing to add');
    const r = await p.evaluate(() => { const b = document.getElementById('pocket-for-chrome-gmail-open').getBoundingClientRect(), h = document.querySelector('.conv h2').getBoundingClientRect(), lbl = document.querySelector('.conv .lbl').getBoundingClientRect(), a = document.getElementById('pocket-for-chrome-gmail-actions').getBoundingClientRect(), last = [...document.querySelectorAll('.conv .lbl')].filter(n => n.getClientRects().length).pop().getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, first: b.left >= h.right && b.right <= lbl.left, level: Math.abs((b.top + b.height / 2) - (h.top + h.height / 2)), actsLast: a.left >= last.right, ax: a.right - 30, ay: a.top + a.height / 2 }; });
    assert.ok(r.first && r.level < 8 && r.actsLast, JSON.stringify(r));
    await p.mouse.click(r.x, r.y);
    await until(async () => (await asked(p)).length === 1, 'the ask to open Pocket');
    assert.deepEqual(await asked(p), [{ type: 'gmailOpen', path: '/#/inbox/aaaaaaaaaa02' }]);
    // Stop showing me these reads who wrote the messages, not who they were sent to, and never the owner.
    await p.mouse.click(r.ax, r.ay);
    await until(async () => Boolean(await dialog(p)), 'the choice of sender');
    assert.deepEqual(await dialog(p), ['Stop mail from marcus@lindqvist.example', 'Cancel']);
    await p.keyboard.press('Tab'); await p.keyboard.press('Enter');
    await says(p, /^Asked\. Mail from marcus@lindqvist\.example/);
    assert.deepEqual((await asked(p)).at(-1), { type: 'gmailMute', thread: ROW2, from: 'marcus@lindqvist.example', account: 'owner@example.com' });
    await p.close();
    p = await open('?view=open&id=' + ROW4); // finished there: it says so, and it can be added again
    await until(async () => (await buttons(p)).includes('In Pocket: Done'), 'the status');
    assert.deepEqual(await pocket(p), ['In Pocket: Done', STOP, 'Add to Pocket Inbox again']);
    await p.close();
    p = await open('?view=open&id=19bb2c3d4e5f6109'); // on its way
    await until(async () => (await buttons(p)).includes('Adding to Pocket'), 'the status');
    assert.deepEqual(await pocket(p), ['Adding to Pocket', STOP]);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  // 0.10.2: the owner saw Add beside the Pocket Inbox label. A Gmail filter had put the label on a reply as it arrived, minutes
  // before the watcher's next check put the conversation on the list.
  await t.test('an open conversation Gmail shows the Pocket Inbox label on, not on the list yet: no Add, and Add again once the label is off', async () => {
    let p = await open('?view=open&labelled=' + ROW1);
    await until(async () => (await buttons(p)).includes(STOP), 'Stop showing me these');
    assert.deepEqual(await pocket(p), [STOP], 'the label says it: nothing to add');
    assert.equal(await p.evaluate(() => Boolean(document.getElementById('pocket-for-chrome-gmail-open'))), false, 'and no status it does not have');
    await p.evaluate(id => window.__label(id, false), ROW1);
    await until(async () => (await buttons(p)).includes(ADD), 'Add once the label is taken off');
    await p.evaluate(id => window.__label(id, true), ROW1);
    await until(async () => !(await buttons(p)).includes(ADD), 'Add leaving when the label goes on');
    // The watcher gets to it.
    await p.evaluate(id => window.__land(id), ROW1); await again(p);
    await until(async () => (await buttons(p)).includes('In Pocket: New'), 'the status');
    assert.deepEqual(p.errors, []);
    await p.close();
    p = await open('?view=open&labelled=' + ROW4 + '&id=' + ROW4); // finished in Pocket, and a filter labelled its new mail
    await until(async () => (await buttons(p)).includes('In Pocket: Done'), 'the status');
    assert.deepEqual(await pocket(p), ['In Pocket: Done', STOP]);
    await p.close();
    // With nothing else to show there, nothing is left on the subject line.
    p = await open('?view=open&status=nofilter&labelled=' + ROW1);
    await sleep(400);
    assert.equal(await p.evaluate(() => Boolean(document.getElementById('pocket-for-chrome-gmail-actions'))), false);
    await p.close();
    // Pocket's name for its label is what counts, not the words Pocket Inbox.
    p = await open('?view=open&label=To%20do&labelled=' + ROW1);
    await until(async () => (await buttons(p)).includes(ADD), 'Add: that is some other label');
    await p.close();
  });

  await t.test('a row Gmail shows the label on, not on the list yet: no Add; the words in a subject or an email\'s text are not the label', async () => {
    const p = await open('?labelled=' + ROW5);
    await point(p, 5);
    await until(async () => (await acts(p)).w === 36, 'one button on a labelled row');
    assert.ok(!(await buttons(p)).includes(ADD)); assert.ok((await buttons(p)).includes(STOP));
    await point(p, 3);
    await until(async () => (await acts(p)).w === 72, 'both on a row without it');
    await p.evaluate(() => { const tr = document.querySelector('#rows tr:nth-child(1)'); for (const n of tr.querySelectorAll('.subj, .bog > span, .snip')) n.textContent = 'Pocket Inbox'; });
    await point(p, 1);
    await until(async () => (await buttons(p)).includes(ADD), 'Add on an email about the Pocket Inbox');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('already on the list, the watcher quiet, a worker that does not answer', async () => {
    let p = await open('?answer=listed&status=none');
    await pressAdd(p, 3); await says(p, /^Already in your Pocket Inbox\.$/);
    await p.close();
    p = await open('?answer=quiet&status=none');
    await pressAdd(p, 3); await says(p, /^Adding to your Pocket Inbox\. Inbox Watch has not reported lately, so it shows there when it next runs\.$/);
    await p.close();
    p = await open('?answer=silent&status=none');
    await pressAdd(p, 3); await says(p, /^Pocket for Chrome did not answer\. Try again\.$/);
    assert.equal(await pill(p, 3), null, 'not marked as on its way');
    assert.ok((await buttons(p)).includes(ADD), 'still offered');
    await p.close();
  });

  await t.test('the extension updated or turned off under an open Gmail tab: it says so once and takes everything of its own away', async () => {
    let p = await open('?answer=gone');
    await pressAdd(p, 1);
    await says(p, /^Pocket for Chrome was updated or turned off\. Reload this Gmail tab to use Pocket here\.$/);
    await hover(p, 3); await sleep(300);
    assert.deepEqual((await pocket(p)), [], 'no status and no button left');
    assert.equal(await p.evaluate(() => document.querySelectorAll('[data-pocket-for-chrome-status]').length), 0);
    await p.close();
    // Turned off in Options: the worker tells the tab, and every element goes at once.
    p = await open('?view=open&id=' + ROW2);
    await until(() => p.evaluate(ids => ids.slice(0, 3).every(id => document.getElementById(id)), IDS), 'the status and the buttons beside the subject');
    await p.evaluate(() => window.__tell('pocketGmailOff'));
    assert.deepEqual(await p.evaluate(ids => ids.map(id => Boolean(document.getElementById(id))), IDS), [false, false, false, false]);
    // A new copy (the extension was updated, and Chrome ran it in the open tab) replaces what an old one left.
    await p.evaluate(fs.readFileSync(path.join(ext, 'gmail.js'), 'utf8'));
    await p.evaluate(fs.readFileSync(path.join(ext, 'gmail.js'), 'utf8'));
    await until(() => p.evaluate(ids => ids.slice(0, 3).every(id => document.querySelectorAll('#' + id).length === 1), IDS), 'one of each again');
    await p.close();
    p = await open();
    await p.evaluate(fs.readFileSync(path.join(ext, 'gmail.js'), 'utf8'));
    await until(async () => (await buttons(p)).filter(x => x === NEW).length === 1, 'one status on the row, not two');
    assert.equal(await p.evaluate(() => document.querySelectorAll('[data-pocket-for-chrome-status]').length), 5);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('a page that is not what it expects: nothing shows and nothing is asked', async () => {
    const p = await open();
    // Rows with no conversation id, and one whose id is not an id.
    await p.evaluate(() => { for (const s of document.querySelectorAll('#rows [data-legacy-thread-id]')) { s.removeAttribute('data-legacy-thread-id'); s.removeAttribute('data-thread-id'); } for (const s of document.querySelectorAll('#rows tr:nth-child(3) .subj, #rows tr:nth-child(3) .afn span span')) s.setAttribute('data-legacy-thread-id', '"><img src=x onerror=1>'); });
    await until(() => p.evaluate(() => document.querySelectorAll('[data-pocket-for-chrome-status]').length === 0), 'the statuses leaving rows that are no longer conversations');
    for (const n of [2, 3]) { await hover(p, n); await sleep(250); assert.deepEqual(await pocket(p), [], 'row ' + n); }
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await says(p, /^Open a conversation, tick one or point at one/);
    assert.deepEqual(await asked(p), []);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('dark, and a narrow window: the statuses and the buttons still land on the row', async () => {
    const p = await open('', { theme: 'dark' });
    await p.setViewport({ width: 900, height: 600 });
    await sleep(200);
    const s = await pill(p, 2);
    assert.ok(s && s.first && s.right <= s.subj, JSON.stringify(s));
    const a = await point(p, 3);
    assert.ok(a.inBar && a.last && a.inRow, JSON.stringify(a));
    await pressAdd(p, 3);
    await says(p, /^Adding to your Pocket Inbox/);
    assert.deepEqual((await asked(p)).map(m => m.threads), [[ROW3]]);
    assert.equal(await clicks(p), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('what the script reads and where it reaches, from its source', () => {
    const src = fs.readFileSync(path.join(ext, 'gmail.js'), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|\bfetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|document\.cookie|chrome\.storage/);
    // (res.value is the worker's answer, not a field.)
    assert.doesNotMatch(src.replace(/\bres\??\.value\b/g, ''), /innerText|\.value\b/, 'reads no text or field of the page');
    // textContent is only ever written (the script's own words), never read from Gmail's page.
    for (const m of src.matchAll(/\.textContent\b(?!\s*=[^=])/g)) assert.fail('textContent read at ' + m.index);
    // 0.10.2: one function reads text, to compare a label's name with the Pocket Inbox label's, and only labels reach it.
    const isLabel = /  function isLabel\(n\) \{\n[\s\S]*?\n  \}\n/.exec(src)?.[0] || '';
    assert.match(isLabel, /c\.data\b/);
    assert.doesNotMatch(src.replace(isLabel, ''), /\.data\b|nodeValue|wholeText|getAttribute\('(?:name|title)'\)/, 'no text of the page is read anywhere else');
    assert.equal([...src.matchAll(/\bisLabel\(/g)].length, 2, 'used in one place: the elements beside the subject');
    // The attributes it reads: a conversation's id, in the three forms Gmail writes it, a sender's address, and a label's name.
    assert.deepEqual([...new Set([...src.matchAll(/getAttribute\('([\w-]+)'\)/g)].map(m => m[1]))].sort(), ['data-legacy-thread-id', 'data-thread-id', 'data-thread-perm-id', 'email', 'name', 'title']);
    assert.deepEqual([...new Set([...src.matchAll(/sendMessage\(\{ type: '(\w+)'/g)].map(m => m[1]))].sort(), ['gmailMute', 'gmailOpen', 'gmailSend', 'gmailStatus']);
  });
});
