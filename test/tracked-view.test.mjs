// Tracked emails (#/tracked) and the tracking settings, the app on the real server.mjs on temp data. Part one is the real
// round trip: Connected browsers and Track emails I send switched on from Settings, two emails registered the way Pocket
// for Chrome does, one picture loaded as Gmail's image proxy, and the view showing one opened and one not, with the
// filters and Remove. Part two serves a fuller list (several days, opens from each kind of mail program, a quiet open
// after a reply, a Sent copy that could not be cleaned) in place of GET /api/tracked, for the layout: light and dark,
// 1440 and 390, empty, off, filled and expanded, with axe on each. Screenshots go to POCKET_TRACKED_SHOTS (default a
// temp folder). With IMPECCABLE_CLI (impeccable's command) the detector scans each state through the browser's
// DevTools port and must find nothing. Skipped when no Chrome is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { freePort } from './free-port.mjs';
import { clickControl, showSetting } from './ui-controls.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const chrome = process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const GMAIL_PROXY = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)';
const token = () => randomBytes(16).toString('base64url').slice(0, 22);

test('Tracked emails: settings, the real round trip, and the layout in every state', { timeout: 180_000, skip: fs.existsSync(chrome) ? false : 'no Chrome at ' + chrome }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tracked-view-')));
  const home = path.join(dir, 'home'), data = path.join(dir, 'data');
  for (const d of [home, data, path.join(dir, 'sessions'), path.join(dir, 'documents')]) fs.mkdirSync(d, { recursive: true });
  const shots = process.env.POCKET_TRACKED_SHOTS || path.join(dir, 'shots'); fs.mkdirSync(shots, { recursive: true }); // removed with the temp data unless a folder is named
  const secret = 'tracked-view-secret', port = await freePort(), base = `http://127.0.0.1:${port}`;
  const exp = String(Date.now() + 3600_000), cookie = exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
  const server = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...env, HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_UPDATE_CHECK: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0',
    POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret, POCKET_CODEX: '0', POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data,
    POCKET_DOCUMENTS_DIR: path.join(dir, 'documents'), POCKET_INBOX_RUNNER: '0', CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), POCKET_DEFAULT_CWD: repo,
    POCKET_PUBLIC_URL: 'https://pocket.example.test',
  } });
  let logs = ''; server.stdout.on('data', d => logs += d); server.stderr.on('data', d => logs += d);
  const exited = new Promise(r => server.once('exit', r));
  t.after(async () => { server.kill('SIGTERM'); await exited; fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; ; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { } if (i > 300) throw new Error('server did not start: ' + logs); await sleep(30); }
  const call = async (p, body, headers = { cookie: 'pc_auth=' + cookie, origin: base }) => {
    const r = await fetch(base + '/api' + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch { } return { status: r.status, body: j };
  };

  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--remote-debugging-port=0'] });
  t.after(() => browser.close());
  const cdpPort = new URL(browser.wsEndpoint()).port;
  const errors = [];
  const p = await browser.newPage(); p.setDefaultTimeout(10000);
  p.on('pageerror', x => errors.push(x.message));
  await p.setBypassCSP(true); // the server's CSP blocks the injected axe
  await p.setCookie({ name: 'pc_auth', value: cookie, url: base });
  await p.evaluateOnNewDocument(() => { if (!localStorage.getItem('pc-theme')) localStorage.setItem('pc-theme', '"dark"'); });

  // Part two's list, served in place of the server's while `fixture.on`.
  const fixture = { serve: false, snap: null, removed: [] };
  await p.setRequestInterception(true);
  p.on('request', r => {
    const u = new URL(r.url());
    if (!fixture.serve || !u.pathname.startsWith('/api/tracked')) return r.continue();
    if (r.method() === 'GET' && u.pathname === '/api/tracked') {
      const f = u.searchParams.get('filter') || 'all', s = fixture.snap, items = s.items.filter(x => fixture.removed.indexOf(x.id) < 0);
      const opened = items.filter(x => x.openCount > 0);
      const list = f === 'opened' ? opened : f === 'unopened' ? items.filter(x => !x.openCount) : items;
      return r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...s, items: list, counts: { all: items.length, opened: opened.length, unopened: items.length - opened.length } }) });
    }
    const m = /^\/api\/tracked\/([0-9a-f]{12})\/delete$/.exec(u.pathname);
    if (m && r.method() === 'POST') { fixture.removed.push(m[1]); return r.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }
    return r.continue();
  });

  const desk = () => p.setViewport({ width: 1440, height: 900, isMobile: false, hasTouch: false });
  const phone = () => p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const theme = mode => p.evaluate(m => PocketTheme.setPreference(m), mode);
  const shot = async name => { await p.evaluate(() => document.querySelector('#toast')?.classList.remove('show')); await sleep(120); await p.screenshot({ path: path.join(shots, name + '.png') }); };
  const axe = async sel => {
    if (!await p.evaluate(() => typeof axe !== 'undefined')) await p.addScriptTag({ path: path.join(repo, 'node_modules/axe-core/axe.min.js') });
    assert.deepEqual(await p.evaluate(async s => (await axe.run(s)).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), sel), []);
  };
  const detected = [];
  // The page is scanned as it is shown, at the width it has now (the detector takes no viewport through DevTools).
  const detect = async name => {
    if (!process.env.IMPECCABLE_CLI) return;
    const out = await new Promise(res => execFile(process.env.IMPECCABLE_CLI, ['detect', '--cdp', cdpPort, '--target', '#/tracked'], { cwd: repo, timeout: 60000 }, (e, so, se) => res({ code: e ? e.code : 0, text: (so + se).trim() })));
    detected.push({ name, ...out });
  };
  // Changing to or from a touch screen reloads the page, so the list is waited for and the open rows opened again.
  const OPEN = ['a00000000001', 'a00000000003'];
  const ready = async (open = []) => {
    await p.waitForSelector('#tracked-main [data-tracked]');
    for (const id of open) if (await p.$(`#tracked-more-${id}[hidden]`)) { await p.click(`[data-tracked-toggle="${id}"]`); await p.waitForSelector(`#tracked-more-${id}:not([hidden])`); }
  };
  const text = sel => p.$eval(sel, x => x.textContent.replace(/\s+/g, ' ').trim());
  const rows = () => p.$$eval('#tracked-main [data-tracked]', xs => xs.map(x => x.querySelector('.title').textContent + ' | ' + x.querySelector('.tracked-subject').textContent));

  await desk();
  await p.goto(base + '/#/all'); await p.waitForSelector('.session-home');

  // ---------- Settings: the group sits at the end of Connected browsers, off and disabled until that is on ----------
  assert.equal(await p.$('[data-tracked-home]'), null, 'no way in while tracking is off');
  await showSetting(p, '#s-track', { category: 'f-bridge' });
  await p.waitForFunction(() => !/Loading/.test(document.querySelector('#s-track-state').textContent));
  assert.equal(await p.$eval('#s-track', x => x.disabled), true);
  assert.equal(await p.$eval('#s-track-off', x => x.hidden), false);
  assert.equal(await text('#s-track-off'), 'Turn on Connected browsers to track emails.');
  assert.equal(await p.$eval('#s-track-base', x => x.disabled), true);
  assert.equal(await p.$eval('#s-track-clean', x => x.getAttribute('aria-pressed')), 'true', 'cleaning the Sent copy is on by default');
  await p.evaluate(() => document.querySelector('#s-track-group').scrollIntoView({ block: 'center' }));
  await shot('settings-off-1440-dark');
  await clickControl(p, '#s-bridge'); // the switch is in Features' list; the page's group follows it
  await p.waitForFunction(() => window.pocketFeatures.bridge === true);
  await showSetting(p, '#s-track', { category: 'f-bridge' });
  await p.waitForFunction(() => !document.querySelector('#s-track').disabled);
  assert.equal(await p.$eval('#s-track-off', x => x.hidden), true);
  await p.click('#s-track');
  await p.waitForFunction(() => document.querySelector('#s-track').getAttribute('aria-pressed') === 'true');
  assert.equal((await call('/settings')).body.track, true);
  assert.equal(await p.evaluate(() => window.pocketFeatures.track), true);
  // A wrong address is named under the field and nothing is saved; a right one is saved without its slash.
  await p.$eval('#s-track-base', x => { x.value = 'http://track.example.test/path'; x.dispatchEvent(new Event('input')); });
  await p.click('#s-track-base-save');
  await p.waitForFunction(() => document.querySelector('#s-track-base-err').textContent !== '');
  assert.equal(await p.$eval('#s-track-base', x => x.getAttribute('aria-invalid')), 'true');
  assert.equal((await call('/settings')).body.trackBase || '', '');
  await p.$eval('#s-track-base', x => { x.value = 'https://track.example.test/'; x.dispatchEvent(new Event('input')); });
  await p.click('#s-track-base-save');
  await p.waitForFunction(() => document.querySelector('#s-track-base-err').textContent === '' && !document.querySelector('#s-track-base-save').disabled);
  for (let i = 0; i < 50 && (await call('/settings')).body.trackBase !== 'https://track.example.test'; i++) await sleep(50);
  assert.equal((await call('/settings')).body.trackBase, 'https://track.example.test');
  await p.click('#s-track-clean');
  await p.waitForFunction(() => document.querySelector('#s-track-clean').getAttribute('aria-pressed') === 'false');
  assert.equal((await call('/settings')).body.trackClean, false);
  await p.click('#s-track-clean');
  await p.waitForFunction(() => document.querySelector('#s-track-clean').getAttribute('aria-pressed') === 'true');
  await p.evaluate(() => document.querySelector('#s-track-group').scrollIntoView({ block: 'center' }));
  await axe('#s-track-group');
  for (const [w, set] of [['1440', desk], ['390', phone]]) for (const mode of ['dark', 'light']) {
    await set(); await theme(mode); await showSetting(p, '#s-track', { category: 'f-bridge' }); // a new width can open Settings afresh
    await p.waitForFunction(() => !document.querySelector('#s-track').disabled);
    await p.evaluate(() => document.querySelector('#s-track-group').scrollIntoView({ block: 'center' })); await shot(`settings-on-${w}-${mode}`);
  }
  await desk(); await theme('dark');
  if (await p.$('.sheet')) { await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.sheet')); }

  // ---------- The real round trip: two emails registered by a connected browser, one opened through Gmail's proxy ----------
  const paired = await call('/bridge/devices', { name: 'Office desktop' });
  assert.equal(paired.status, 201, JSON.stringify(paired.body));
  const ext = (p2, body) => call(p2, body, { authorization: 'Bearer ' + paired.body.token, origin: EXT });
  const a = token(), b = token();
  assert.equal((await ext('/bridge/track', { token: a, account: 'owner@example.test', subject: 'Quote QT-1042 for the gate cameras', to: [{ name: 'Dana Whitfield', address: 'dana@example.test' }], thread: '18c2f0a1b2c3d4e5', state: 'sent' })).status, 201);
  assert.equal((await ext('/bridge/track', { token: b, account: 'owner@example.test', subject: 'Site visit on Thursday', to: [{ name: '', address: 'ops@example.test' }, { name: 'Lee Park', address: 'lee@example.test' }, { name: 'Ana Ruiz', address: 'ana@example.test' }], state: 'sent' })).status, 201);
  await sleep(10_500); // a load in the first 10 seconds after sending is the sender's own
  const pic = await fetch(base + '/o/' + a + '.gif', { headers: { 'user-agent': GMAIL_PROXY } });
  assert.equal(pic.status, 200); assert.equal(pic.headers.get('content-type'), 'image/gif');
  await sleep(4_500); // pending for 4 seconds, in case the owner's own Gmail says it was them
  await p.goto(base + '/#/all'); await p.waitForSelector('[data-tracked-home]');
  await p.click('[data-tracked-home]'); await p.waitForSelector('#tracked-main [data-tracked]');
  assert.equal(await text('#ktitle'), 'Tracked emails');
  assert.deepEqual(await rows(), ['ops@example.test, Lee Park and 1 more | Site visit on Thursday', 'Dana Whitfield | Quote QT-1042 for the gate cameras']);
  assert.match(await text('[data-tracked]:nth-of-type(2) .session-status'), /^Sent \d{1,2}:\d{2}\s?[AP]M\s?·\s?Opened once · last \d{1,2}:\d{2}\s?[AP]M$/);
  assert.match(await text('[data-tracked]:first-of-type .session-status'), /Not opened yet$/);
  assert.deepEqual(await p.$$eval('[data-tracked-filter]', xs => xs.map(x => x.textContent.replace(/\s+/g, ' ').trim())), ['All 2', 'Opened 1', 'Not opened 1']);
  await p.click('[data-tracked-filter="opened"]');
  await p.waitForFunction(() => document.querySelectorAll('#tracked-main [data-tracked]').length === 1);
  const opened = await p.$eval('#tracked-main [data-tracked]', x => x.dataset.tracked);
  await p.click(`[data-tracked-toggle="${opened}"]`);
  await p.waitForSelector(`#tracked-more-${opened}:not([hidden]) .tracked-opens li`);
  assert.match(await text(`#tracked-more-${opened} .tracked-opens li`), /\s?·\s?Gmail$/);
  assert.equal(await p.$eval(`#tracked-more-${opened} a.chip`, x => x.href), 'https://mail.google.com/mail/u/?authuser=owner%40example.test#all/18c2f0a1b2c3d4e5');
  assert.equal(await p.$eval(`[data-tracked-toggle="${opened}"]`, x => x.getAttribute('aria-expanded')), 'true');
  // Remove asks first; keeping it changes nothing, Remove takes it off the server's list.
  await p.click(`[data-tracked-remove="${opened}"]`); await p.waitForSelector('.sheet [data-no]');
  await p.click('.sheet [data-no]'); await p.waitForFunction(() => !document.querySelector('.sheet'));
  assert.equal((await call('/tracked')).body.counts.all, 2);
  await p.click(`[data-tracked-remove="${opened}"]`); await p.waitForSelector('.sheet [data-yes]');
  await p.click('.sheet [data-yes]');
  await p.waitForFunction(() => /None of your tracked emails has been opened yet/.test(document.querySelector('#tracked-main').textContent));
  assert.equal((await call('/tracked')).body.counts.all, 1);
  await p.click('[data-tracked-filter="all"]'); await p.waitForFunction(() => document.querySelectorAll('#tracked-main [data-tracked]').length === 1);

  // ---------- The layout, with a fuller list served in place of the server's ----------
  const now = Date.now(), ago = m => new Date(now - m * 60000).toISOString();
  const item = (id, x) => ({ id, mailbox: 'owner@example.test', state: 'sent', thread: '', clean: null, repliedAt: null, opens: [], openCount: 0, firstOpenAt: null, lastOpenAt: null, ...x });
  const items = [
    item('a00000000001', { subject: 'Quote QT-1042 for the gate cameras at the north entrance', to: [{ name: 'Dana Whitfield', address: 'dana@example.test' }], sentAt: ago(35), thread: '18c2f0a1b2c3d4e5', clean: { at: ago(34), ok: true },
      opens: [{ at: ago(30), via: 'gmail' }, { at: ago(12), via: 'apple' }, { at: ago(4), via: 'outlook' }], openCount: 3, firstOpenAt: ago(30), lastOpenAt: ago(4) }),
    item('a00000000002', { subject: 'Site visit on Thursday', to: [{ name: '', address: 'ops@example.test' }, { name: 'Lee Park', address: 'lee@example.test' }, { name: 'Ana Ruiz', address: 'ana@example.test' }], sentAt: ago(80) }),
    item('a00000000003', { subject: 'Invoice 2291', to: [{ name: 'Marcus Bell', address: 'marcus@example.test' }], sentAt: ago(60 * 26), thread: '18c2f0a1b2c3d4e6', repliedAt: ago(60 * 20), clean: { at: ago(60 * 26), ok: false, why: 'no write access' },
      opens: [{ at: ago(60 * 25), via: 'gmail' }, { at: ago(60 * 3), via: 'other', quiet: true }], openCount: 2, firstOpenAt: ago(60 * 25), lastOpenAt: ago(60 * 3) }),
    item('a00000000004', { subject: '', to: [{ name: 'Priya Natarajan-Oduya with a long name that has to wrap on a phone', address: 'priya@example.test' }], sentAt: ago(60 * 24 * 4) }),
  ];
  fixture.serve = true;
  fixture.snap = { on: true, base: 'https://track.example.test', clean: true, items: [] };
  await p.evaluate(() => { location.hash = '#/all'; }); await p.waitForSelector('.session-home');
  await p.evaluate(() => { location.hash = '#/tracked'; }); await p.waitForSelector('#tracked-main .project-empty');
  assert.equal(await text('#tracked-main .project-empty'), 'Nothing tracked yet. Tracked emails appear here after you send one from Gmail in Chrome with Pocket for Chrome.');
  assert.equal(await p.$('[data-tracked-filter]'), null, 'no filters on an empty list');
  await axe('#tracked-main');
  for (const mode of ['dark', 'light']) { await theme(mode); await shot('tracked-empty-1440-' + mode); }
  await theme('dark'); await detect('empty-1440');

  fixture.snap = { on: false, base: '', clean: true, items: [] };
  await p.evaluate(() => { location.hash = '#/all'; }); await p.waitForSelector('.session-home');
  await p.evaluate(() => { location.hash = '#/tracked'; }); await p.waitForSelector('#tracked-main .library-error');
  assert.match(await text('#tracked-main .library-error p'), /^Email tracking is off, so nothing you send is tracked\. Turn on Track emails I send in Settings → Features → Connected browsers\.$/);
  await axe('#tracked-main');
  await shot('tracked-off-1440-dark'); await detect('off-1440');
  await p.click('[data-tracked-settings]'); await p.waitForSelector('[data-settings-panel="f-bridge"]:not([hidden]) #s-track');
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.sheet'));

  fixture.snap = { on: true, base: 'https://track.example.test', clean: true, items };
  await p.evaluate(() => { location.hash = '#/all'; }); await p.waitForSelector('.session-home');
  await p.evaluate(() => { location.hash = '#/tracked'; }); await p.waitForFunction(() => document.querySelectorAll('#tracked-main [data-tracked]').length === 4);
  const days = await p.$$eval('#tracked-main .session-group h2', xs => xs.map(x => x.textContent.replace(/\s+/g, ' ').trim()));
  assert.ok(days.length >= 3 && /^Today \d$/.test(days[0]), days.join(' / ')); // grouped by the day each was sent, newest first
  assert.equal(await p.$eval('[data-tracked="a00000000001"]', x => x.classList.contains('opened')), true);
  assert.equal(await p.$eval('[data-tracked="a00000000002"]', x => x.classList.contains('opened')), false);
  assert.match(await text('[data-tracked="a00000000001"] .session-status'), /Opened 3 times · last/);
  assert.match(await text('[data-tracked="a00000000003"] .session-status'), /Opened 2 times · last .*\s?·\s?Replied /);
  assert.equal(await text('[data-tracked="a00000000004"] .tracked-subject'), '(no subject)');
  // The mark is clay only when opened.
  const colours = await p.evaluate(() => ['a00000000001', 'a00000000002'].map(id => getComputedStyle(document.querySelector(`[data-tracked="${id}"] .tracked-mark`)).color));
  assert.notEqual(colours[0], colours[1]);
  await axe('#tracked-main');
  for (const [w, set] of [['1440', desk], ['390', phone]]) for (const mode of ['dark', 'light']) { await set(); await ready(); await theme(mode); await shot(`tracked-filled-${w}-${mode}`); }
  await desk(); await ready(); await theme('dark'); await detect('filled-1440'); await phone(); await ready(); await detect('filled-390'); await desk(); await ready();

  await ready(OPEN);
  assert.deepEqual(await p.$$eval('#tracked-more-a00000000001 .tracked-opens li', xs => xs.map(x => x.textContent.replace(/^.*?·\s*/, '').replace(/\s+/g, ' ').trim())), ['Outlook', 'Apple Mail (may be automatic)', 'Gmail']);
  assert.match(await text('#tracked-more-a00000000003 .tracked-opens li'), /Other mail app\s?·\s?after their reply$/);
  assert.match(await text('#tracked-more-a00000000003'), /The tracking picture is still in your Sent copy \(no write access\)\./);
  assert.match(await text('#tracked-more-a00000000001'), /Your Sent copy has no tracking picture/);
  assert.equal(await p.$eval('#tracked-more-a00000000002', x => x.hidden && !x.children.length), true, 'a closed row has nothing folded inside');
  // A repaint from the 15-second check keeps rows open and focus where it was.
  await p.focus('[data-tracked-toggle="a00000000003"]');
  await p.evaluate(() => { trackedPainted = ''; paintTracked(); });
  assert.equal(await p.evaluate(() => document.activeElement?.dataset.trackedToggle), 'a00000000003');
  assert.equal(await p.$eval('#tracked-more-a00000000001', x => x.hidden), false);
  await axe('#tracked-main');
  for (const [w, set] of [['1440', desk], ['390', phone]]) for (const mode of ['dark', 'light']) {
    await set(); await ready(OPEN); await theme(mode); await p.evaluate(() => { document.querySelector('#tracked-main').scrollTop = 0; }); await shot(`tracked-expanded-${w}-${mode}`);
  }
  await phone(); await ready(OPEN); await theme('dark');
  // A phone: 44px controls and nothing wider than the screen.
  assert.ok((await p.$$eval('#tracked-main .tracked-actions .chip, #tracked-main [data-tracked-filter]', xs => xs.map(x => x.getBoundingClientRect().height))).every(h => h >= 44), '44px on a phone');
  assert.equal(await p.$eval('#tracked-main', x => x.scrollWidth <= x.clientWidth), true);
  await detect('expanded-390');
  await desk(); await ready(OPEN); await detect('expanded-1440');

  // Not opened filters to the two quiet rows.
  await p.click('[data-tracked-filter="unopened"]'); await p.waitForFunction(() => document.querySelectorAll('#tracked-main [data-tracked]').length === 2);
  assert.equal(await p.$eval('[data-tracked-filter="unopened"]', x => x.getAttribute('aria-pressed')), 'true');

  assert.equal(errors.length, 0, errors.join('\n'));
  if (process.env.IMPECCABLE_CLI) {
    fs.writeFileSync(path.join(shots, 'detector.json'), JSON.stringify(detected, null, 1));
    // No finding. An advisory note is listed apart and is not one: on a phone the detector notes that the header's 16px
    // title, the 15px day headings and 14px text are close in size, which is every list view's phone header.
    for (const d of detected) assert.ok(d.code === 0 && (d.text === '' || /^0 anti-patterns found\./.test(d.text)), 'detector: ' + d.name + '\n' + d.text);
  }
  console.log('screenshots in ' + shots);
});
