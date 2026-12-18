// Pocket for Chrome 0.7.0: gmail.js (Add to Pocket Inbox in Gmail) as it runs in a page, in a real Chromium, on the
// preview's stand-in for Gmail (chrome-extension/tools/preview/gmail-mock.html). That page has what the script reads from
// the real one (rows with a conversation id, row buttons, ticked rows, an open conversation's subject, the mailbox
// address in the title) and Gmail's rule that no script writes HTML as text, so a slip into innerHTML fails here as it
// would there. What this cannot show is Gmail's own page changing under it: on a page it does not recognise the script
// shows nothing, which is tested, and the first run on the real Gmail is the owner's.
// The script's own elements are in closed shadow roots, so they are read here the way a screen reader reads them.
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
const ROW2 = '19bb2c3d4e5f6102', ROW3 = '19bb2c3d4e5f6103', ROW4 = '19bb2c3d4e5f6104', ROW5 = '19bb2c3d4e5f6105', OPEN = '19bb2c3d4e5f6101';

test('the Gmail button in a real Chromium, on the stand-in for Gmail', { timeout: 300_000, skip: fs.existsSync(chromium) ? false : 'no Chromium at ' + chromium }, async t => {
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
    return p;
  };
  // Everything a screen reader is given, flat: [{ role, name }]. It reaches into the script's closed shadow roots.
  const heard = async p => {
    const out = [], walk = n => { if (!n) return; out.push({ role: n.role, name: n.name || '' }); for (const c of n.children || []) walk(c); };
    walk(await p.accessibility.snapshot({ interestingOnly: false }));
    return out;
  };
  const buttons = async p => (await heard(p)).filter(n => n.role === 'button').map(n => n.name);
  const notice = async p => { const all = await heard(p), i = all.findIndex(n => n.role === 'status'); return i < 0 ? '' : (all.slice(i + 1).find(n => n.role === 'StaticText')?.name || ''); };
  const says = (p, re) => until(async () => re.test(await notice(p)), 'the notice saying ' + re);
  const asked = p => p.evaluate(() => window.__asked);
  const box = async (p, n) => (await p.$(`#rows tr:nth-child(${n})`)).boundingBox();
  // Where the button is for a row: just left of the row's own buttons.
  const spot = async (p, n) => p.evaluate(i => { const tr = document.querySelector(`#rows tr:nth-child(${i})`), r = tr.getBoundingClientRect(), bar = tr.querySelector('[role="toolbar"]').getBoundingClientRect(); return { x: bar.left - 20, y: r.top + r.height / 2, bar: bar.left, right: r.right }; }, n);
  const point = async (p, n) => { const b = await box(p, n); await p.mouse.move(b.x + 420, b.y + b.height / 2, { steps: 3 }); await until(async () => (await buttons(p)).some(x => /Pocket Inbox/.test(x)), 'the row button'); };
  const press = async (p, n) => { await point(p, n); const s = await spot(p, n); await p.mouse.move(s.x, s.y, { steps: 4 }); await sleep(80); await p.mouse.down(); await p.mouse.up(); };
  const under = (p, x, y) => p.evaluate((a, b) => document.elementFromPoint(a, b)?.id || '', x, y);

  await t.test('nothing shows until a row is pointed at; then one button, left of the row\'s own, and it is the script\'s element', async () => {
    const p = await open();
    assert.deepEqual((await buttons(p)).filter(x => /Pocket/.test(x)), [], 'the notice is hidden from a screen reader too until it has something to say');
    assert.equal(await notice(p), '');
    await point(p, 2);
    assert.deepEqual((await buttons(p)).filter(x => /Pocket Inbox/.test(x)), ['Add to Pocket Inbox']);
    const s = await spot(p, 2);
    assert.equal(await under(p, s.x, s.y), 'pocket-for-chrome-gmail');
    assert.ok(s.bar - s.x < 40 && s.x < s.bar, 'beside the row\'s own buttons, not over them');
    for (const dx of [18, 54, 90, 126]) assert.notEqual(await under(p, s.bar + dx, s.y), 'pocket-for-chrome-gmail', 'the row\'s own buttons are not covered');
    // Off the list: it goes.
    await p.mouse.move(120, 40, { steps: 3 });
    await until(async () => !(await buttons(p)).some(x => /Pocket Inbox/.test(x)), 'the row button going');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('a press asks the worker for that conversation and the mailbox, opens nothing in Gmail, and says what happens next', async () => {
    const p = await open();
    await press(p, 2);
    await says(p, /^Adding to your Pocket Inbox\. It shows there within a minute or two\.$/);
    assert.deepEqual(await asked(p), [{ type: 'gmailSend', threads: [ROW2], account: 'owner@example.com' }]);
    assert.equal(await p.evaluate(() => window.__rowClicks || 0), 0, 'the row under the button was not clicked');
    assert.ok((await buttons(p)).includes('Added to Pocket Inbox'), 'the button says it is done');
    // Open Pocket asks for the Inbox and the notice goes.
    const all = await heard(p); assert.ok(all.some(n => n.role === 'button' && n.name === 'Open Pocket'));
    const where = await p.evaluate(() => ({ x: innerWidth / 2, y: innerHeight - 24 - 24 }));
    // The notice is centred at the bottom; its action is right of its words.
    let hit = null;
    for (let dx = 0; dx < 320 && !hit; dx += 8) { await p.mouse.click(where.x + dx, where.y); if ((await asked(p)).some(m => m.type === 'gmailOpen')) hit = dx; }
    assert.ok(hit !== null, 'Open Pocket was reachable');
    assert.deepEqual((await asked(p)).at(-1), { type: 'gmailOpen', path: '/#/inbox' });
    await until(async () => (await notice(p)) === '' || !(await heard(p)).some(n => n.role === 'status' && n.name), 'the notice closing', 2000).catch(() => {});
    assert.equal(await p.evaluate(() => window.__rowClicks || 0), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('a row that only carries the newer form of the id is read the same', async () => {
    const p = await open();
    await p.evaluate(() => document.querySelector('#rows tr:nth-child(5) .subj').removeAttribute('data-legacy-thread-id'));
    await press(p, 5);
    await says(p, /^Adding to your Pocket Inbox/);
    assert.deepEqual((await asked(p)).map(m => m.threads), [[ROW5]]);
    await p.close();
  });

  await t.test('the shortcut: ticked rows first, else the row pointed at, else it says what to do', async () => {
    const p = await open();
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
    await p.evaluate(() => { const tb = document.getElementById('rows'); for (let i = 0; i < 20; i++) { const tr = tb.firstElementChild.cloneNode(true); tr.querySelector('.subj').setAttribute('data-legacy-thread-id', '19bb2c3d4e5f7' + String(i).padStart(3, '0')); tr.querySelector('[role="checkbox"]').setAttribute('aria-checked', 'true'); tb.append(tr); } });
    const before = (await asked(p)).length;
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await says(p, /^22 conversations are ticked\. Add up to 20 at a time\.$/);
    assert.equal((await asked(p)).length, before);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('an open conversation: the button sits after its subject, and Pocket\'s refusal is what the notice says', async () => {
    const p = await open('?view=open&answer=mailbox');
    await until(() => p.evaluate(() => document.querySelector('.conv h2').nextElementSibling?.id === 'pocket-for-chrome-gmail-open'), 'the button beside the subject');
    assert.ok((await buttons(p)).includes('Add to Pocket Inbox'));
    const r = await p.$eval('#pocket-for-chrome-gmail-open', e => { const b = e.getBoundingClientRect(), h = document.querySelector('.conv h2').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height, after: b.left >= h.right, level: Math.abs((b.top + b.height / 2) - (h.top + h.height / 2)) }; });
    assert.ok(r.after && r.level < 8 && r.h >= 24 && r.w > 100, JSON.stringify(r));
    assert.equal(await p.$eval('.conv h2', h => h.textContent), 'Gate controller offline at the north entrance', 'Gmail\'s own heading is as it was');
    await p.mouse.click(r.x, r.y);
    await says(p, /^Inbox Watch reads owner@example\.com\. This Gmail tab is other@example\.com/);
    assert.deepEqual(await asked(p), [{ type: 'gmailSend', threads: [OPEN], account: 'owner@example.com' }]);
    assert.ok((await buttons(p)).includes('Add to Pocket Inbox'), 'not marked as added');
    assert.ok(!(await buttons(p)).includes('Open Pocket'), 'a refusal offers nowhere to go');
    // The shortcut means the open conversation.
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await until(async () => (await asked(p)).length === 2, 'the shortcut\'s ask');
    assert.deepEqual((await asked(p))[1].threads, [OPEN]);
    // Gmail closes the conversation: the button goes with it.
    await p.evaluate(() => { document.getElementById('open-view').hidden = true; document.getElementById('list-view').hidden = false; document.getElementById('rows').append(document.createElement('tr')); });
    await until(() => p.evaluate(() => !document.getElementById('pocket-for-chrome-gmail-open')), 'the button leaving with the conversation');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('already on the list, the watcher quiet, a worker that does not answer', async () => {
    let p = await open('?answer=listed');
    await press(p, 2); await says(p, /^Already in your Pocket Inbox\.$/);
    await p.close();
    p = await open('?answer=quiet');
    await press(p, 2); await says(p, /^Adding to your Pocket Inbox\. Inbox Watch has not reported lately, so it shows there when it next runs\.$/);
    await p.close();
    p = await open('?answer=silent');
    await press(p, 2); await says(p, /^Pocket for Chrome did not answer\. Try again\.$/);
    assert.ok(!(await buttons(p)).includes('Added to Pocket Inbox'));
    await p.close();
  });

  await t.test('the extension updated or turned off under an open Gmail tab: it says so once and takes its button away', async () => {
    let p = await open('?answer=gone');
    await press(p, 2);
    await says(p, /^Pocket for Chrome was updated or turned off\. Reload this Gmail tab to use Add to Pocket Inbox\.$/);
    const b = await box(p, 3); await p.mouse.move(b.x + 420, b.y + 20, { steps: 3 }); await sleep(300);
    assert.ok(!(await buttons(p)).some(x => /Pocket Inbox/.test(x)), 'no button on the next row');
    await p.close();
    // Turned off in Options: the worker tells the tab, and both elements go at once.
    p = await open('?view=open');
    await until(() => p.evaluate(() => Boolean(document.getElementById('pocket-for-chrome-gmail-open'))), 'the button beside the subject');
    await p.evaluate(() => window.__tell('pocketGmailOff'));
    assert.deepEqual(await p.evaluate(() => ['pocket-for-chrome-gmail', 'pocket-for-chrome-gmail-open'].map(id => Boolean(document.getElementById(id)))), [false, false]);
    // A new copy (the extension was updated, and Chrome ran it in the open tab) replaces what an old one left.
    await p.evaluate(fs.readFileSync(path.join(ext, 'gmail.js'), 'utf8'));
    await p.evaluate(fs.readFileSync(path.join(ext, 'gmail.js'), 'utf8'));
    assert.deepEqual(await p.evaluate(() => ['pocket-for-chrome-gmail', 'pocket-for-chrome-gmail-open'].map(id => document.querySelectorAll('#' + id).length)), [1, 1]);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('a page that is not what it expects: nothing shows and nothing is asked', async () => {
    const p = await open();
    // Rows with no conversation id, and one whose id is not an id.
    await p.evaluate(() => { for (const s of document.querySelectorAll('#rows .subj')) { s.removeAttribute('data-legacy-thread-id'); s.removeAttribute('data-thread-id'); } document.querySelector('#rows tr:nth-child(3) .subj').setAttribute('data-legacy-thread-id', '"><img src=x onerror=1>'); });
    for (const n of [2, 3]) { const b = await box(p, n); await p.mouse.move(b.x + 420, b.y + 20, { steps: 3 }); await sleep(250); assert.ok(!(await buttons(p)).some(x => /Pocket Inbox/.test(x)), 'row ' + n); }
    await p.evaluate(() => window.__tell('pocketGmailSend'));
    await says(p, /^Open a conversation, tick one or point at one/);
    assert.deepEqual(await asked(p), []);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('dark, and a narrow window: the button still lands on the row, clear of its own buttons', async () => {
    const p = await open('', { theme: 'dark' });
    await p.setViewport({ width: 900, height: 600 });
    await press(p, 3);
    await says(p, /^Adding to your Pocket Inbox/);
    assert.deepEqual((await asked(p)).map(m => m.threads), [[ROW3]]);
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
    assert.deepEqual([...src.matchAll(/sendMessage\(\{ type: '(\w+)'/g)].map(m => m[1]).sort(), ['gmailOpen', 'gmailSend']);
  });
});
