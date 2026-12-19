// Pocket for Chrome 0.9.0 (the note on a clean email: 0.9.1): Block email trackers, with the real extension in a real Chromium.
// A local server stands in for Gmail (the preview's stand-in page, at https://mail.google.com/mail/u/0/) and for
// Google's image proxy (https://ci3.googleusercontent.com/meips/<name>): Chromium is started so that those two names
// lead to that server and nowhere else (--host-resolver-rules), so nothing here leaves this machine and the extension
// runs unchanged, on the addresses it runs on for real. What the server was asked for is the proof: a tracker that was
// stopped never reaches it.
// The only change to the loaded extension is in a copy of its manifest: Gmail's site is given at install, because a
// test cannot press Allow in Chrome's own prompt. It is still off until the Options switch is pressed, as for a person.
// What this cannot show is Gmail's own page: that its pictures are where this expects them is checked by the owner's
// first run on the real Gmail (the note in an open email says what was stopped and what loaded).
// Skipped when no Chromium or no openssl is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import https from 'node:https';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';

const chromium = process.env.CHROMIUM || path.join(os.homedir(), '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome');
const extSrc = path.resolve(import.meta.dirname, '../chrome-extension');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, what, ms = 8000) => { let last; for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { last = await fn(); if (last) return last; } assert.fail('never: ' + what); };
const hasOpenssl = spawnSync('openssl', ['version']).status === 0;

// A PNG of one flat colour, w by h.
function png(w, h, [r, g, b]) {
  const crc = buf => { let c = ~0; for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const line = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from([r, g, b]))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(line)))), chunk('IEND', Buffer.alloc(0))]);
}
// What the stand-in proxy serves for each picture of the made-up newsletter (gmail-mock.html, ?mail=newsletter).
const SIZES = { hero: [560, 140], logo: [120, 32], band: [24, 24], tile: [24, 24], paper: [24, 24], photo: [120, 80], photo2x: [240, 160], old: [200, 60], phone: [320, 120] };
const ORDINARY = ['band', 'hero', 'logo', 'nosize', 'paper', 'photo', 'tile'];
// Where the made-up newsletter's links lead: its shop, and the two click trackers some of them go through.
const SITES = ['shop.northgate.example', 'x1.r.us-east-1.awstrack.me', 'northgate.us5.list-manage.com'];
const TAGGED = 'shop.northgate.example/track?order=48213&utm_source=news&utm_medium=email&mc_eid=9c1e77';
const HIDDEN = 'northgate.us5.list-manage.com/track/click?u=4f1c9a&id=77b2e0&e=5d3310';
// The pictures that have an "Unblock this email" rule, by the name in their made-up address.
const anyway = rules => rules.filter(r => r.id >= 1_000_000).map(r => /\/meips\/([a-z0-9-]+)=/.exec(r.condition.urlFilter)?.[1]).sort();

test('Block email trackers: the real extension, on stand-ins for Gmail and Google\'s image proxy', { timeout: 300_000, skip: !fs.existsSync(chromium) ? 'no Chromium at ' + chromium : !hasOpenssl ? 'no openssl' : false }, async t => {
  const { default: puppeteer } = await import('puppeteer-core');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pfc-block-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const key = path.join(tmp, 'key.pem'), crt = path.join(tmp, 'crt.pem');
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '2', '-subj', '/CN=mail.google.com',
    '-addext', 'subjectAltName=DNS:mail.google.com,DNS:ci3.googleusercontent.com,DNS:other.example,' + SITES.map(h => 'DNS:' + h).join(',')]);
  assert.equal(made.status, 0, String(made.stderr));

  // ---- the stand-ins ----
  let hits = [], went = []; // pictures asked of the proxy; pages asked of the sites the newsletter's links lead to
  const mock = String(fs.readFileSync(path.join(extSrc, 'tools/preview/gmail-mock.html')))
    .replace(/<script src="\/gmail[\w-]*\.js"><\/script>\s*/g, ''); // the real extension puts its own scripts in
  assert.doesNotMatch(mock, /<script src=/);
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) }, (req, res) => {
    const host = String(req.headers.host || '').split(':')[0], url = new URL(req.url, 'https://x');
    if (host === 'ci3.googleusercontent.com') {
      const name = /^\/meips\/([\w-]+?)=s0/.exec(url.pathname)?.[1] || url.pathname;
      hits.push(name);
      return res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(png(...(SIZES[name.replace(/\d+$/, '')] || SIZES[name] || [1, 1]), [181, 80, 47]));
    }
    if (host === 'mail.google.com' && url.pathname.startsWith('/mail/')) return res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(mock);
    if (SITES.includes(host)) {
      if (url.pathname === '/favicon.ico') return res.writeHead(404).end();
      went.push(host + req.url);
      return res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end('<!doctype html><title>There</title>');
    }
    if (host === 'other.example') return res.writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><title>Another site</title><img id="p" src="https://ci3.googleusercontent.com/meips/elsewhere=s0-d-e1-ft#https://x.us5.list-manage.com/track/open.php?u=1">');
    res.writeHead(404).end('not found');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;

  // ---- the extension, as shipped, with Gmail's site given at install ----
  const ext = path.join(tmp, 'ext');
  fs.cpSync(extSrc, ext, { recursive: true, filter: src => !src.startsWith(path.join(extSrc, 'tools')) });
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['https://mail.google.com/*'];
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));
  const maps = ['mail.google.com', 'ci3.googleusercontent.com', 'other.example', ...SITES].map(h => `MAP ${h} 127.0.0.1:${port}`).join(', ');
  const browser = await puppeteer.launch({ executablePath: chromium, headless: true, userDataDir: path.join(tmp, 'profile'), pipe: true, enableExtensions: [ext],
    args: ['--no-first-run', '--no-sandbox', '--ignore-certificate-errors', `--host-resolver-rules=${maps}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`] });
  t.after(() => browser.close());
  const worker = await browser.waitForTarget(x => x.type() === 'service_worker' && x.url().endsWith('/background.js'), { timeout: 15000 });
  const extId = new URL(worker.url()).host;
  const rules = async () => (await (await browser.waitForTarget(x => x.type() === 'service_worker' && x.url().endsWith('/background.js'))).worker()).evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  const options = await browser.newPage();
  await options.goto(`chrome-extension://${extId}/options.html`);
  const switchTo = async on => {
    await options.bringToFront();
    await until(() => options.$eval(on ? '#block-on' : '#block-off', b => !b.hidden), `the ${on ? 'Turn on' : 'Turn off'} button`);
    await options.click(on ? '#block-on' : '#block-off');
    await until(() => options.$eval('#block-now', (n, want) => n.textContent === want, on ? 'On' : 'Off'), `Options saying ${on ? 'On' : 'Off'}`);
  };

  const MAIL = 'https://mail.google.com/mail/u/0/?view=open&mail=newsletter#inbox/19bb2c3d4e5f6101';
  const open = async (address = MAIL) => {
    const p = await browser.newPage(); p.errors = [];
    p.on('pageerror', e => p.errors.push(e.message));
    await p.setViewport({ width: 1360, height: 900 });
    await p.goto(address, { waitUntil: 'load' });
    return p;
  };
  const asked = () => [...new Set(hits)].sort();
  // Everything a screen reader is given, flat. It reaches into the script's closed boxes.
  const heard = async p => {
    const out = [], walk = n => { if (!n) return; out.push({ role: n.role, name: n.name || '' }); for (const c of n.children || []) walk(c); };
    walk(await p.accessibility.snapshot({ interestingOnly: false }));
    return out;
  };
  const note = async p => (await heard(p)).filter(n => n.role === 'button' && /tracker|Tracker/.test(n.name)).map(n => n.name);
  const said = async p => (await heard(p)).filter(n => n.role === 'StaticText').map(n => n.name).join(' | ');
  const press = async (p, name) => {
    const box = await p.evaluate(() => { const r = document.getElementById('pocket-for-chrome-gmail-block').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    if (name === 'note') return p.mouse.click(box.x, box.y);
    // A button in the box: found by walking the keyboard through it.
    for (let i = 0; i < 6; i++) {
      await p.keyboard.press('Tab');
      const focus = (await heard(p)).length && await p.evaluate(() => document.activeElement?.id);
      const snap = await p.accessibility.snapshot({ interestingOnly: false });
      let hit = null; const walk = n => { if (n.focused && n.role === 'button') hit = n.name; for (const c of n.children || []) walk(c); }; walk(snap);
      if (hit === name) return p.keyboard.press('Enter');
      void focus;
    }
    assert.fail('no button named ' + name);
  };
  // Click one of the email's links, and say what the sites were then asked for. The tabs it opened are closed.
  const follow = async (p, sel, { button = 'left', expect = 1 } = {}) => {
    went = [];
    await p.bringToFront();
    await p.click(sel, { button });
    if (expect) await until(() => went.length >= expect, 'a page being asked for after ' + sel); else await sleep(500);
    await sleep(150);
    for (const other of await browser.pages()) if (other !== p && other !== options) await other.close();
    await p.bringToFront();
    return went;
  };
  const loaded = (p, name) => p.evaluate(n => { const i = [...document.images].find(x => x.src.includes('/meips/' + n + '=')); return Boolean(i && i.complete && i.naturalWidth > 0); }, name);

  await t.test('off (as installed): every picture of an email is asked for, trackers too, and there are no rules', async () => {
    const p = await open();
    await until(() => asked().includes('mc') && asked().includes('bgtrk'), 'the trackers being asked for');
    await until(() => asked().length >= 14, 'every picture being asked for');
    assert.deepEqual(asked(), ['band', 'bgtrk', 'hero', 'logo', 'mc', 'mc-again', 'nosize', 'old', 'paper', 'phone', 'photo', 'px', 'spacer', 'tile'], 'Chrome asks for a picture whether or not it is drawn');
    assert.equal(await p.$('#pocket-for-chrome-gmail-block'), null);
    assert.deepEqual(await rules(), []);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  let page;
  await t.test('on: ordinary pictures load, and the trackers are never asked for', async () => {
    await switchTo(true);
    hits = [];
    page = await open();
    await until(async () => (await note(page))[0] === '3 trackers, 3 links blocked', 'the note in the open email');
    await until(() => ORDINARY.every(n => asked().includes(n)), 'the ordinary pictures being asked for');
    await sleep(400);
    assert.deepEqual(asked(), ORDINARY, 'the open tracker, the one-pixel picture, the tracker background, the spacer, the phone picture and the folded part were not asked for');
    for (const n of ['hero', 'logo', 'photo']) assert.equal(await loaded(page, n), true, n + ' is drawn');
    for (const n of ['mc', 'px', 'spacer']) assert.equal(await loaded(page, n), false, n + ' did not load');
    assert.deepEqual(await note(page), ['3 trackers, 3 links blocked']);
    assert.deepEqual(page.errors, []);
  });

  await t.test('the worker\'s rules: this tab only, Gmail only, and one rule for each picture let through', async () => {
    const all = await rules(), stop = all.filter(r => r.action.type === 'block'), pass = all.filter(r => r.action.type === 'allow');
    assert.equal(stop.length, 2);
    for (const r of stop) { assert.equal(r.condition.tabIds.length, 1); assert.deepEqual(r.condition.initiatorDomains, ['mail.google.com']); assert.deepEqual(r.condition.resourceTypes, ['image']); }
    assert.equal(pass.length, 8, 'seven ordinary pictures and the larger copy of one');
    for (const r of pass) assert.match(r.condition.urlFilter, /^\|https:\/\/ci3\.googleusercontent\.com\/meips\/[\w-]+=s0-d-e1-ft#https:\/\/(images|cdn)\.northgate\.example\/.+\|$/);
    // Another site showing a picture from the same proxy is not touched.
    hits = [];
    const other = await open('https://other.example/');
    await until(() => asked().includes('elsewhere'), 'another site\'s picture loading');
    await other.close();
  });

  await t.test('the note opens a box that says what was stopped and what loaded', async () => {
    await page.bringToFront();
    await press(page, 'note');
    const text = await until(async () => { const s = await said(page); return /Stopped in this conversation/.test(s) && s; }, 'the box');
    assert.match(text, /Stopped in this conversation \(3\)/);
    assert.match(text, /Mailchimp open tracker/);
    assert.match(text, /SendGrid open tracker/);
    assert.match(text, /Hidden one-pixel picture from t\.northgate\.example/);
    assert.match(text, /The sender is not told you opened it\. 8 pictures loaded as usual\. One of those turned out to be a single pixel/);
    await page.keyboard.press('Escape');
    await until(async () => !/Stopped in this conversation/.test(await said(page)), 'the box closing');
  });

  await t.test('tracking links: one that shows where it leads opens there without its tracking; one that hides it asks first', async () => {
    await press(page, 'note');
    const text = await until(async () => { const s = await said(page); return /Tracking links blocked/.test(s) && s; }, 'the box');
    assert.match(text, /Tracking links blocked \(3\)/);
    for (const line of ['Amazon SES click tracker', 'Mailchimp click tracker', 'Link with tracking tags']) assert.ok(text.includes(line), line + ' in: ' + text);
    await page.keyboard.press('Escape');
    // A link that tracks nothing is left to Gmail and Chrome.
    assert.deepEqual(await follow(page, '.l-plain'), ['shop.northgate.example/orders/48213']);
    // Tracking tags: the same page, without them.
    assert.deepEqual(await follow(page, '.l-tags'), ['shop.northgate.example/track?order=48213']);
    assert.deepEqual(await follow(page, '.l-tags', { button: 'middle' }), ['shop.northgate.example/track?order=48213'], 'the middle button too');
    // A click tracker whose link shows where it leads: straight there. The tracker is never asked.
    assert.deepEqual(await follow(page, '.l-shown'), ['shop.northgate.example/account']);
    // One that hides it: nothing is asked for, and a small box says why.
    assert.deepEqual(await follow(page, '.l-hidden', { expect: 0 }), []);
    const asks = await said(page);
    assert.match(asks, /Tracking link blocked/);
    assert.match(asks, /This link goes through Mailchimp's click tracker, which tells the sender you clicked\./);
    assert.ok((await heard(page)).some(n => n.role === 'dialog' && n.name === 'Tracking link blocked'));
    // Esc leaves it blocked.
    await page.keyboard.press('Escape');
    await until(async () => !/goes through Mailchimp/.test(await said(page)), 'the small box closing');
    await sleep(300);
    assert.deepEqual(went, []);
    // Unblock and open: the link as the email wrote it, and from then on without asking.
    await follow(page, '.l-hidden', { expect: 0 });
    await until(async () => /goes through Mailchimp/.test(await said(page)), 'the small box again');
    went = [];
    await page.keyboard.press('Enter'); // the button has the keyboard
    await until(() => went.length, 'the link opening');
    assert.deepEqual(went, [HIDDEN]);
    for (const other of await browser.pages()) if (other !== page && other !== options) await other.close();
    assert.deepEqual(await follow(page, '.l-hidden'), [HIDDEN]);
    assert.deepEqual(page.errors, []);
  });

  await t.test('a folded part: its picture loads when it is shown, and its tracker still does not', async () => {
    hits = [];
    await page.click('.fold');
    await until(() => asked().includes('old'), 'the folded picture loading');
    await sleep(300);
    assert.deepEqual(asked(), ['old']);
    assert.deepEqual(await note(page), ['3 trackers, 3 links blocked'], 'the same tracker, quoted, is not counted twice');
  });

  await t.test('a new email in the conversation is looked at as it arrives', async () => {
    hits = [];
    await page.evaluate(() => window.__mailMore());
    await until(() => asked().includes('late'), 'the new picture loading');
    await until(async () => (await note(page))[0] === '4 trackers, 3 links blocked', 'the note counting the new tracker');
    assert.deepEqual(asked(), ['late']);
  });

  await t.test('a reload: the tab is still in the rules, so nothing slips through before the script runs', async () => {
    hits = [];
    await page.reload({ waitUntil: 'load' });
    await until(async () => (await note(page))[0] === '3 trackers, 3 links blocked', 'the note after a reload');
    await page.evaluate(() => window.__mailMore());
    await until(async () => (await note(page))[0] === '4 trackers, 3 links blocked', 'the note counting the new tracker');
    await until(() => ORDINARY.every(n => asked().includes(n)), 'the ordinary pictures');
    await sleep(300);
    // The folded picture was shown once, so it has its rule and Chrome asks for it, folded or not. Its tracker has none.
    assert.deepEqual(asked(), [...ORDINARY, 'late', 'old'].sort());
  });

  await t.test('Unblock this email: what was stopped is asked for, its links work as they were sent, and the note says so', async () => {
    hits = [];
    await press(page, 'note');
    await until(async () => /Stopped in this conversation/.test(await said(page)), 'the box');
    await press(page, 'Unblock this email');
    await until(() => ['bgtrk', 'mc', 'mc2', 'px'].every(n => asked().includes(n)), 'the stopped pictures loading');
    await until(async () => (await note(page))[0] === 'Trackers unblocked', 'the note saying it is unblocked');
    assert.equal(await loaded(page, 'mc'), true);
    assert.deepEqual(await follow(page, '.l-tags'), [TAGGED], 'a link goes where the email wrote it, tags and all');
    assert.deepEqual(await follow(page, '.l-hidden'), [HIDDEN]);
    await press(page, 'note');
    await until(async () => /This email is unblocked/.test(await said(page)), 'the box saying so');
    await page.keyboard.press('Escape');
    hits = [];
    assert.deepEqual(anyway(await rules()), ['bgtrk', 'mc', 'mc-again', 'mc2', 'px', 'spacer'], 'one rule for each, numbered apart');
    // Only until Gmail is next loaded: after a reload they are trackers again.
    hits = [];
    await page.reload({ waitUntil: 'load' });
    await until(async () => (await note(page))[0] === '3 trackers, 3 links blocked', 'the note after a reload');
    await until(() => ORDINARY.every(n => asked().includes(n)), 'the ordinary pictures');
    await sleep(300);
    assert.deepEqual(asked(), [...ORDINARY, 'old'].sort());
    assert.deepEqual(anyway(await rules()), []);
    await page.evaluate(() => window.__mailMore());
    await until(async () => (await note(page))[0] === '4 trackers, 3 links blocked', 'the next tracker being stopped');
    assert.deepEqual(await follow(page, '.l-tags'), ['shop.northgate.example/track?order=48213'], 'and its links are blocked again');
  });

  await t.test('Pause for 10 minutes: every picture loads, here and in new emails, and Options says so', async () => {
    hits = [];
    await press(page, 'note');
    await until(async () => /Stopped in this conversation/.test(await said(page)), 'the box');
    await press(page, 'Pause for 10 minutes');
    await until(() => ['bgtrk', 'mc', 'mc2', 'px'].every(n => asked().includes(n)), 'what was held loading');
    assert.deepEqual(await note(page), ['Tracker blocking paused']);
    assert.equal((await rules()).filter(r => r.action.type === 'block').length, 0);
    hits = [];
    await page.evaluate(() => window.__mailMore(4));
    await until(() => asked().includes('mc4') && asked().includes('late4'), 'a new email\'s pictures loading while paused');
    assert.deepEqual(await follow(page, '.l-shown'), ['x1.r.us-east-1.awstrack.me/L0/https:%2F%2Fshop.northgate.example%2Faccount%3Futm_campaign=dec/1/0100/sig'], 'a link works as it was sent while paused');
    await options.bringToFront();
    await until(() => options.$eval('#block-now', n => /^Paused until \d/.test(n.textContent)), 'Options saying it is paused');
    await page.bringToFront();
  });

  await t.test('Turn blocking back on: the next email is looked at again', async () => {
    await press(page, 'note');
    await until(async () => /Tracker blocking is paused/.test(await said(page)), 'the box, paused');
    await press(page, 'Turn blocking back on');
    await until(async () => (await rules()).filter(r => r.action.type === 'block').length === 2, 'the rules coming back');
    hits = [];
    await page.evaluate(() => window.__mailMore(3));
    await until(async () => (await note(page))[0] === '1 tracker, 3 links blocked', 'the note');
    assert.equal(await loaded(page, 'mc3'), false);
    assert.deepEqual(await follow(page, '.l-shown'), ['shop.northgate.example/account'], 'links are blocked again');
    await until(() => asked().includes('late3'), 'the new picture loading');
    await sleep(300);
    assert.deepEqual(asked(), ['late3']);
  });

  await t.test('an email with nothing to block: the note says No trackers found, and no rule is made for it', async () => {
    const before = (await rules()).length;
    hits = [];
    const p = await open(MAIL.replace('&mail=newsletter', ''));
    await until(async () => (await note(p))[0] === 'No trackers found', 'the note of a clean email');
    assert.deepEqual(await note(p), ['No trackers found']);
    await press(p, 'note');
    const text = await until(async () => { const x = await said(p); return /Pocket found no tracking pictures/.test(x) && x; }, 'the box');
    assert.match(text, /No trackers found/);
    assert.match(text, /Pocket found no tracking pictures and no tracking links in this email\./);
    assert.doesNotMatch(text, /Stopped in this conversation|Tracking links? blocked|The sender is not told/);
    const names = (await heard(p)).filter(n => n.role === 'button').map(n => n.name);
    assert.ok(names.includes('Pause for 10 minutes'), 'pausing is still offered');
    assert.ok(!names.includes('Unblock this email'), 'there is nothing to unblock');
    assert.deepEqual(asked(), [], 'the email has no pictures to ask for');
    assert.equal((await rules()).length, before, 'no rule was added');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('a tab the script is not running in (as after an update): the worker puts it in, and the note comes without a refresh', async () => {
    const p = await open(MAIL.replace('#', '&tab=second#')); // an address of its own, to find this tab by
    await until(async () => (await note(p))[0] === '3 trackers, 3 links blocked', 'the note');
    const w = await (await browser.waitForTarget(x => x.type() === 'service_worker' && x.url().endsWith('/background.js'))).worker();
    const tabOf = address => w.evaluate(async a => (await chrome.tabs.query({ url: 'https://mail.google.com/*' })).find(x => x.url === a)?.id, address);
    // What an update leaves behind: the copies in the pages are dead, and the worker has forgotten its tabs and rules.
    await w.evaluate(async () => {
      for (const tab of await chrome.tabs.query({ url: 'https://mail.google.com/*' })) await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.pocketBlockStop?.() });
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: (await chrome.declarativeNetRequest.getSessionRules()).map(r => r.id) });
      await chrome.storage.session.remove('pocketGmailBlockState');
    });
    await until(async () => (await note(p)).length === 0, 'the note going with the script');
    assert.equal((await rules()).length, 0);
    hits = [];
    await w.evaluate(() => chrome.alarms.create('pocket-status', { when: Date.now() })); // the minute alarm, now
    await until(async () => (await note(p))[0] === '3 trackers, 3 links blocked', 'the note coming back with no refresh', 15000);
    await until(async () => (await note(page)).length === 1, 'the other Gmail tab getting it too', 15000);
    await sleep(300);
    assert.ok(!asked().some(n => ['mc', 'bgtrk', 'tiny'].includes(n)), 'no tracker was asked for on the way: ' + asked());
    assert.ok((await rules()).some(r => r.action.type === 'block'), 'the tabs are back in the rules');

    // A tab whose script stopped itself is left alone, until that tab is loaded again.
    const id = await tabOf(p.url());
    assert.ok(Number.isInteger(id));
    await w.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId }, func: async () => { await chrome.runtime.sendMessage({ type: 'gmailBlockBye' }); globalThis.pocketBlockStop?.(); } }), id);
    await until(async () => (await note(p)).length === 0, 'the note of the tab that stopped');
    await w.evaluate(() => chrome.alarms.create('pocket-status', { when: Date.now() }));
    await sleep(1500);
    assert.deepEqual(await note(p), [], 'it is not put back into a tab where it stopped itself');
    await p.reload({ waitUntil: 'load' });
    await until(async () => (await note(p))[0] === '3 trackers, 3 links blocked', 'the note after that tab is loaded again');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('turned off in Options: what was held loads, the note goes, and no rule is left', async () => {
    hits = [];
    await switchTo(false);
    await until(() => asked().includes('mc3'), 'what was held loading');
    assert.equal(await page.$('#pocket-for-chrome-gmail-block'), null);
    assert.deepEqual(await rules(), []);
    hits = [];
    const p = await open();
    await until(() => asked().includes('mc'), 'a tracker loading with the blocker off');
    assert.equal(await p.$('#pocket-for-chrome-gmail-block'), null);
    await p.close();
    assert.deepEqual(page.errors, []);
  });
});

// ---- the note itself, on the preview's stand-in: where it sits, what it says, and what happens when something breaks ----
// Here nothing stops a picture (there is no worker): this Chromium is told that no host but this computer exists, so the
// made-up pictures go nowhere and what is tested is what the script decides and draws.
test('Block email trackers: the note in Gmail, on the preview\'s stand-in', { timeout: 200_000, skip: fs.existsSync(chromium) ? false : 'no Chromium at ' + chromium }, async t => {
  const { default: puppeteer } = await import('puppeteer-core');
  const port = await new Promise((ok, no) => { const s = net.createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
  const server = spawn(process.execPath, [path.join(extSrc, 'tools/preview/serve.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => server.kill());
  await new Promise(r => server.stdout.once('data', r));
  const browser = await puppeteer.launch({ executablePath: chromium, headless: true, args: ['--no-sandbox', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const CHIP = 'pocket-for-chrome-gmail-block', STATUS = 'pocket-for-chrome-gmail-open', IN_POCKET = '19bb2c3d4e5f6102';
  const open = async (query, { theme = 'light' } = {}) => {
    const p = await browser.newPage(); p.errors = [];
    p.on('pageerror', e => p.errors.push(e.message));
    await p.setViewport({ width: 1360, height: 900 });
    await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
    await p.goto(`http://127.0.0.1:${port}/__gmail?view=open&mail=newsletter${query}`, { waitUntil: 'load' });
    return p;
  };
  const heard = async p => {
    const out = [], walk = n => { if (!n) return; out.push({ role: n.role, name: n.name || '', focused: Boolean(n.focused), expanded: n.expanded }); for (const c of n.children || []) walk(c); };
    walk(await p.accessibility.snapshot({ interestingOnly: false }));
    return out;
  };
  const note = async p => (await heard(p)).filter(n => n.role === 'button' && /tracker/i.test(n.name));
  const words = async p => (await heard(p)).filter(n => n.role === 'StaticText').map(n => n.name).join(' | ');
  const buttons = async p => (await heard(p)).filter(n => n.role === 'button').map(n => n.name);
  const box = (p, id) => p.evaluate(i => { const r = document.getElementById(i)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, mid: r.y + r.height / 2 } : null; }, id);
  const blockAsked = p => p.evaluate(() => window.__blockAsked.map(m => m.type + (m.minutes !== undefined ? ':' + m.minutes : '') + (m.anyway ? ':anyway' : '')));

  await t.test('it sits on the subject line, after the status when the conversation is in Pocket, and takes one line', async () => {
    const p = await open('&block=on&id=' + IN_POCKET);
    await until(async () => (await note(p))[0]?.name === '3 trackers, 3 links blocked', 'the note');
    await until(() => p.evaluate(s => Boolean(document.getElementById(s)), STATUS), 'the status');
    await sleep(200);
    assert.deepEqual(await p.evaluate(() => { const h = document.querySelector('.conv h2'); return [h.nextElementSibling?.id, h.nextElementSibling?.nextElementSibling?.id]; }), [STATUS, CHIP]);
    const [h, s, c] = [await p.evaluate(() => { const r = document.querySelector('.conv h2').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, mid: r.y + r.height / 2 }; }), await box(p, STATUS), await box(p, CHIP)];
    assert.ok(c.x >= s.x + s.w, 'after the status, not over it');
    assert.ok(Math.abs(c.mid - s.mid) <= 3 && Math.abs(c.mid - h.mid) <= 6, 'on the subject\'s line');
    assert.ok(c.h >= 20 && c.h <= 28 && c.w < 240, `the size of one of Gmail's labels (${c.w}x${c.h})`);
    assert.equal(await p.evaluate(i => document.querySelectorAll('#' + i).length, CHIP), 1);
    // The script put in twice (an update, or Options turned off and on): still one note.
    for (const f of ['gmail-trackers.js', 'gmail-block.js']) await p.evaluate(fs.readFileSync(path.join(extSrc, f), 'utf8'));
    await until(async () => (await note(p))[0]?.name === '3 trackers, 3 links blocked', 'the note of the new copy');
    await sleep(200);
    assert.equal(await p.evaluate(i => document.querySelectorAll('#' + i).length, CHIP), 1);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('not in Pocket: straight after the subject; and it is a button that says what it opens', async () => {
    const p = await open('&block=on', { theme: 'dark' });
    await until(async () => (await note(p))[0]?.name === '3 trackers, 3 links blocked', 'the note');
    assert.equal(await p.evaluate(() => document.querySelector('.conv h2').nextElementSibling?.id), CHIP);
    assert.equal((await note(p))[0].expanded, false);
    // The keyboard: Tab reaches it, Enter opens the box, the box holds the keyboard's place, Esc closes and goes back.
    await p.evaluate(() => document.querySelector('.conv h2').setAttribute('tabindex', '-1')); await p.focus('.conv h2');
    await p.keyboard.press('Tab');
    assert.equal((await note(p))[0].focused, true, 'the next stop after the subject');
    await p.keyboard.press('Enter');
    await until(async () => /Stopped in this conversation \(3\)/.test(await words(p)), 'the box');
    assert.equal((await note(p))[0].expanded, true);
    const all = await heard(p);
    assert.ok(all.some(n => n.role === 'dialog' && n.name === 'Stopped in this conversation (3)'), 'a dialog with its title as its name');
    const said = await words(p);
    for (const line of ['Mailchimp open tracker', 'SendGrid open tracker', 'Hidden one-pixel picture from t.northgate.example', 'The sender is not told you opened it.']) assert.ok(said.includes(line), line + ' in: ' + said);
    assert.deepEqual((await buttons(p)).filter(b => /Unblock|Pause|Turn/.test(b)), ['Unblock this email', 'Pause for 10 minutes']);
    await p.keyboard.press('Escape');
    await until(async () => (await note(p))[0]?.expanded === false, 'the box closing');
    assert.equal((await note(p))[0].focused, true, 'back on the note');
    // A click anywhere else closes it too.
    await p.keyboard.press('Enter');
    await until(async () => (await note(p))[0]?.expanded === true, 'the box again');
    await p.mouse.click(700, 700);
    await until(async () => (await note(p))[0]?.expanded === false, 'the box closing on a click outside');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('nothing to block: the note is there all the same, a moment after the email, and says No trackers found', async () => {
    const p = await browser.newPage(); p.errors = [];
    p.on('pageerror', e => p.errors.push(e.message));
    await p.setViewport({ width: 1360, height: 900 });
    await p.goto(`http://127.0.0.1:${port}/__gmail?view=open&block=on`, { waitUntil: 'load' });
    await until(async () => (await note(p))[0]?.name === 'No trackers found', 'the note of a clean email');
    assert.equal((await note(p)).length, 1);
    const at = await box(p, CHIP), subject = await p.evaluate(() => { const r = document.querySelector('.conv h2').getBoundingClientRect(); return { mid: r.y + r.height / 2 }; });
    assert.ok(at.h <= 28 && at.w < 240, `the note is a small one: ${JSON.stringify(at)}`);
    assert.ok(Math.abs(at.mid - subject.mid) <= 6, `on the subject's line: ${at.mid} against ${subject.mid}`);
    await p.click('#' + CHIP);
    await until(async () => /Pocket found no tracking pictures/.test(await words(p)), 'the box');
    assert.match(await words(p), /No trackers found \| Pocket found no tracking pictures and no tracking links in this email\./);
    assert.deepEqual((await buttons(p)).filter(b => /Unblock|Pause|Turn/.test(b)), ['Pause for 10 minutes']);
    assert.deepEqual((await heard(p)).filter(n => n.role === 'dialog').map(n => n.name), ['No trackers found']);
    await p.keyboard.press('Escape');
    assert.deepEqual((await blockAsked(p)).filter(x => x.startsWith('gmailBlockAllow')), [], 'nothing to ask the worker for');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('trackers that arrive late: the note stops saying No trackers found and counts them', async () => {
    const p = await open('&block=on&mail-after=1800');
    await until(async () => (await note(p))[0]?.name === 'No trackers found', 'the note before the newsletter is there');
    await p.click('#' + CHIP);
    await until(async () => /Pocket found no tracking pictures/.test(await words(p)), 'the box of a clean email');
    await until(async () => (await note(p))[0]?.name === '3 trackers, 3 links blocked', 'the note counting them');
    // The box that was open says the same as the note now.
    await until(async () => /Stopped in this conversation \(3\)/.test(await words(p)), 'the open box following');
    assert.doesNotMatch(await words(p), /Pocket found no tracking pictures/);
    assert.ok((await buttons(p)).includes('Unblock this email'));
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('paused: the note says so, and the box offers to turn it back on', async () => {
    const p = await open('&block=paused');
    await until(async () => (await note(p))[0]?.name === 'Tracker blocking paused', 'the note');
    assert.deepEqual((await blockAsked(p)).filter(x => x.startsWith('gmailBlockAllow')), [], 'paused: nothing is held, so nothing is asked for');
    await p.click('#' + CHIP);
    await until(async () => /Tracker blocking is paused/.test(await words(p)), 'the box');
    assert.match(await words(p), /Every picture loads as it comes, in all your Gmail tabs, until \d[^|]*\. Links work as they were sent\./);
    assert.deepEqual((await buttons(p)).filter(b => /Unblock|Pause|Turn/.test(b)), ['Turn blocking back on']);
    for (let i = 0; i < 4 && !(await heard(p)).some(n => n.focused && n.name === 'Turn blocking back on'); i++) await p.keyboard.press('Tab');
    await p.keyboard.press('Enter');
    await until(async () => (await blockAsked(p)).includes('gmailBlockPause:0'), 'the worker being asked to end the pause');
    await until(async () => (await note(p))[0]?.name !== 'Tracker blocking paused', 'the note no longer saying paused');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('a blocked link: the small box takes the keyboard, and Esc gives it back to the link', async () => {
    const p = await open('&block=on', { theme: 'dark' });
    await until(async () => (await note(p))[0]?.name === '3 trackers, 3 links blocked', 'the note');
    const dialogs = async () => (await heard(p)).filter(n => n.role === 'dialog').map(n => n.name);
    await p.focus('.l-hidden');
    await p.keyboard.press('Enter');
    await until(async () => (await dialogs()).includes('Tracking link blocked'), 'the small box');
    assert.ok((await heard(p)).some(n => n.focused && n.role === 'button' && n.name === 'Unblock and open'), 'its one button has the keyboard');
    assert.match(await words(p), /This link goes through Mailchimp's click tracker, which tells the sender you clicked\. The link does not show where it leads/);
    assert.equal((await browser.pages()).length, 2, 'nothing was opened'); // the first, empty page and this one
    await p.keyboard.press('Escape');
    await until(async () => !(await dialogs()).length, 'the small box closing');
    assert.equal(await p.evaluate(() => document.activeElement?.className), 'l-hidden', 'back on the link');
    // The note's box and the small box are never open together.
    await p.click('.l-hidden');
    await until(async () => (await dialogs()).includes('Tracking link blocked'), 'the small box again');
    await p.click('#' + CHIP);
    await until(async () => (await dialogs()).join() === 'Stopped in this conversation (3)', 'only the note\'s box');
    const said = await words(p);
    for (const line of ['Tracking links blocked (3)', 'Amazon SES click tracker', 'Mailchimp click tracker', 'Link with tracking tags', 'A click opens where the link leads, without its tracking.']) assert.ok(said.includes(line), line + ' in: ' + said);
    await p.click('.l-hidden');
    await until(async () => (await dialogs()).join() === 'Tracking link blocked', 'only the small box');
    await p.mouse.click(700, 760);
    await until(async () => !(await dialogs()).length, 'a click elsewhere closing it');
    // The email's own links were not touched.
    assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.nl a')].map(a => [a.getAttribute('href').slice(0, 40), a.target, a.rel])), [
      ['https://shop.northgate.example/orders/48', '_blank', 'noopener'], ['https://shop.northgate.example/track?ord', '_blank', 'noopener'],
      ['https://x1.r.us-east-1.awstrack.me/L0/ht', '_blank', 'noopener'], ['https://northgate.us5.list-manage.com/tr', '_blank', 'noopener']]);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('the worker stops answering: the script says so first, takes its note away and holds nothing', async () => {
    const p = await open('&block=fails');
    await until(async () => (await blockAsked(p)).includes('gmailBlockBye'), 'the script telling the worker it stopped');
    await sleep(300);
    const asked = await blockAsked(p);
    assert.equal(asked[0], 'gmailBlockHello');
    assert.equal(asked.filter(x => x === 'gmailBlockBye').length, 1);
    assert.equal(asked.indexOf('gmailBlockBye'), asked.length - 1, 'nothing is asked after it: ' + asked.join(', '));
    assert.equal(await p.evaluate(i => document.getElementById(i), CHIP), null);
    assert.deepEqual(await note(p), []);
    // A new email after that is left alone, and so is a link.
    await p.evaluate(() => window.__mailMore());
    await p.evaluate(() => { window.__clicked = 0; document.querySelector('.l-hidden').addEventListener('click', ev => { window.__clicked++; ev.preventDefault(); }); });
    await p.click('.l-hidden');
    await sleep(300);
    assert.equal(await p.evaluate(() => window.__clicked), 1, 'the click reached the page');
    assert.ok(!(await heard(p)).some(n => n.role === 'dialog'));
    assert.deepEqual(await blockAsked(p), asked);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('off: the script does nothing at all', async () => {
    const p = await open('');
    await until(async () => (await blockAsked(p)).includes('gmailBlockHello'), 'hello');
    await sleep(400);
    assert.deepEqual(await blockAsked(p), ['gmailBlockHello']);
    assert.equal(await p.evaluate(i => document.getElementById(i), CHIP), null);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
});
