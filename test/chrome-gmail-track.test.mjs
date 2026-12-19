// Pocket for Chrome 0.10.0: Track emails I send, end to end. The real extension in a real Chromium, the real server.mjs
// (its own temporary data folder), and a local server that stands in for Gmail (the preview's stand-in page, with a
// message being written), for Google's image proxy, and for the public address of Pocket (https://pocket.example, which
// passes everything on to the real server). Chromium is started so that those names lead to that server and nowhere
// else (--host-resolver-rules), so nothing here leaves this machine.
// The only changes to the loaded extension are in a copy of its manifest: Gmail's site, Pocket's site and Chrome's
// notifications are given at install, because a test cannot press Allow in Chrome's own prompts. Tracking is still off
// until the Options switch is pressed, as for a person.
// What this cannot show is Gmail's own page: that its Send button and message body are where this expects them is
// checked by the owner's first email from the real Gmail.
// Skipped when no Chromium or no openssl is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';
import { trackRule, cleanTrackBase, cleanTrackStatus, openWords, openTarget, cleanRecipients, cleanTokens } from '../chrome-extension/lib/gmail.js';

const repo = path.resolve(import.meta.dirname, '..');
const chromium = process.env.CHROMIUM || path.join(os.homedir(), '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome');
const extSrc = path.join(repo, 'chrome-extension');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, what, ms = 10_000) => { let last; for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) { last = await fn(); if (last) return last; } assert.fail('never: ' + what); };
const hasOpenssl = spawnSync('openssl', ['version']).status === 0;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
const POCKET = 'https://pocket.example';
const GMAIL_UA = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)';
const PICTURE = /<img src="https:\/\/pocket\.example\/o\/([A-Za-z0-9_-]{22})\.gif"/g;
const tokensIn = html => [...String(html).matchAll(PICTURE)].map(m => m[1]);

test('the words of a notification, where its click goes, and what the page may be told', () => {
  assert.deepEqual(openWords({ to: 'Dana Ruiz', more: 0, n: 1, subject: 'Quote for the gate' }), { title: 'Dana Ruiz opened your email', message: 'Quote for the gate', context: 'First open' });
  assert.deepEqual(openWords({ to: 'Dana Ruiz', more: 1, n: 3, subject: 'Quote' }), { title: 'Dana Ruiz or 1 other opened your email', message: 'Quote', context: 'Opened 3 times' });
  assert.deepEqual(openWords({ to: '', more: 4, n: 2, subject: '' }), { title: 'Someone or 4 others opened your email', message: '(no subject)', context: 'Opened 2 times' });
  assert.equal(openWords({ to: 'A\nB', subject: 'x\u2028y' }).title, 'A B opened your email');
  assert.equal(openTarget({ thread: '19b2c3d4e5f60718', mailbox: 'Owner@Example.com' }), 'https://mail.google.com/mail/u/0/?authuser=owner%40example.com#all/19b2c3d4e5f60718');
  assert.equal(openTarget({ thread: 'javascript:1', subject: 'The "gate" quote' }), 'https://mail.google.com/mail/u/0/#search/in%3Asent%20subject%3A%22The%20gate%20quote%22');
  assert.equal(cleanTrackBase('https://track.example.com'), 'https://track.example.com');
  for (const bad of ['http://track.example.com', 'https://track.example.com/x', 'https://u@track.example.com', 'javascript:1', '', null]) assert.equal(cleanTrackBase(bad), '', String(bad));
  assert.deepEqual(trackRule('https://track.example.com'), { id: 4900, priority: 1, action: { type: 'block' }, condition: { urlFilter: '|https://track.example.com/o/', initiatorDomains: ['mail.google.com'], resourceTypes: ['image'] } });
  assert.deepEqual(cleanTrackStatus({ on: true, base: 'https://t.example', threads: { '19b2c3d4e5f60718': { opens: 2, last: '2026-12-19T15:00:00.000Z', id: 'x' }, nope: { opens: 1 }, '19b2c3d4e5f60719': { opens: -4, last: 'soon' } } }),
    { on: true, why: '', base: 'https://t.example', threads: { '19b2c3d4e5f60718': { opens: 2, last: '2026-12-19T15:00:00.000Z' }, '19b2c3d4e5f60719': { opens: 0, last: '' } } });
  assert.deepEqual(cleanTrackStatus({ on: true, base: 'http://t.example' }), { on: false, why: 'off', base: '', threads: {} });
  assert.deepEqual(cleanTrackStatus({ on: false, why: 'no_address' }), { on: false, why: 'no_address', base: '', threads: {} });
  assert.deepEqual(cleanRecipients([{ name: 'Dana', address: 'Dana@Client.com' }, { name: 'dana@client.com', address: 'dana@client.com' }, { name: 'x', address: 'not an address' }, { name: 'ops@client.com', address: 'ops@client.com' }]),
    [{ name: 'Dana', address: 'dana@client.com' }, { name: '', address: 'ops@client.com' }]);
  assert.deepEqual(cleanTokens(['AbCdEfGhIjKlMnOpQrStUv', 'short', 'AbCdEfGhIjKlMnOpQrStUv', 7]), ['AbCdEfGhIjKlMnOpQrStUv']);
});

test('Track emails I send: the real extension and the real server, on stand-ins for Gmail and Google\'s image proxy', { timeout: 420_000, skip: !fs.existsSync(chromium) ? 'no Chromium at ' + chromium : !hasOpenssl ? 'no openssl' : false }, async t => {
  const { default: puppeteer } = await import('puppeteer-core');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pfc-track-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

  // ---- the real Pocket, with nothing of the owner's ----
  const home = path.join(tmp, 'home'), data = path.join(tmp, 'data'), docs = path.join(tmp, 'docs'), port = await freePort();
  for (const d of [path.join(home, 'work'), path.join(tmp, 'sessions'), data, docs]) fs.mkdirSync(d, { recursive: true });
  const secret = 'chrome-track-secret', exp = Date.now() + 3600_000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...cleanEnv(), HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: path.join(tmp, 'sessions'), POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: docs, POCKET_INBOX_RUNNER: '0', POCKET_CLAUDE_DISCOVERY: '0',
    POCKET_TEST_TRACK_MS: '0', // a picture loaded right after sending counts here; the ten-second rule is the store's own test
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'),
  } });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  const exited = new Promise(r => child.once('exit', r));
  t.after(async () => { try { child.kill('SIGKILL'); } catch { } await exited; killStrays(data); });
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { } if (i > 300) throw new Error('server did not start: ' + logs); await sleep(30); }
  const owner = async (p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); assert.ok(r.status < 300, `${p}: ${r.status} ${text}`);
    return JSON.parse(text);
  };
  const store = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'track.json'), 'utf8')).entries; } catch { return []; } };
  const entry = token => store().find(e => e.token === token) || null;
  // A recipient's mail program asks for the picture: no cookie, no token, from anywhere.
  const recipientOpens = async token => { const r = await fetch(`http://127.0.0.1:${port}/o/${token}.gif`, { headers: { 'user-agent': GMAIL_UA } }); assert.equal(r.status, 200); await r.arrayBuffer(); };
  await owner('/settings', { bridge: true, track: true, trackBase: POCKET });
  const paired = await owner('/bridge/devices', { name: 'Test desktop' });

  // ---- the stand-ins: Gmail, Google's image proxy, and Pocket's public address ----
  const key = path.join(tmp, 'key.pem'), crt = path.join(tmp, 'crt.pem');
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '2', '-subj', '/CN=mail.google.com',
    '-addext', 'subjectAltName=DNS:mail.google.com,DNS:ci3.googleusercontent.com,DNS:pocket.example']);
  assert.equal(made.status, 0, String(made.stderr));
  let hits = [], asked = [], ownToken = ''; // pictures asked of the proxy; what Pocket's public address was asked for; the token the proxy's "own1" stands for
  const mock = String(fs.readFileSync(path.join(extSrc, 'tools/preview/gmail-mock.html'))).replace(/<script src="\/gmail[\w-]*\.js"><\/script>\s*/g, ''); // the real extension puts its own scripts in
  assert.doesNotMatch(mock, /<script src=/);
  const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) }, async (req, res) => {
    const host = String(req.headers.host || '').split(':')[0], url = new URL(req.url, 'https://x');
    if (host === 'pocket.example') {
      asked.push(req.method + ' ' + url.pathname);
      const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: req.headers }, back => { res.writeHead(back.statusCode, back.headers); back.pipe(res); });
      up.on('error', () => res.destroy());
      res.on('close', () => up.destroy());
      return void req.pipe(up);
    }
    if (host === 'ci3.googleusercontent.com') {
      const name = /^\/meips\/([\w-]+?)=s0/.exec(url.pathname)?.[1] || url.pathname;
      hits.push(name);
      // As Google's proxy does: it fetches the original for the reader, so the sender's server sees Google, not them.
      if (/^own/.test(name) && ownToken) await recipientOpens(ownToken).catch(() => {});
      return res.writeHead(200, { 'content-type': 'image/gif', 'cache-control': 'no-store' }).end(GIF);
    }
    if (host === 'mail.google.com' && url.pathname.startsWith('/mail/')) return res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(mock);
    res.writeHead(404).end('not found');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const sport = server.address().port;

  // ---- the extension, as shipped, with its sites and notifications given at install ----
  const ext = path.join(tmp, 'ext');
  fs.cpSync(extSrc, ext, { recursive: true, filter: src => !src.startsWith(path.join(extSrc, 'tools')) });
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  assert.ok(manifest.optional_permissions.includes('notifications'), 'notifications are asked for only when tracking is turned on');
  assert.ok(!manifest.permissions.includes('notifications'));
  manifest.host_permissions = ['https://mail.google.com/*', 'https://pocket.example/*'];
  manifest.permissions = [...manifest.permissions, 'notifications'];
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));
  const maps = ['mail.google.com', 'ci3.googleusercontent.com', 'pocket.example'].map(h => `MAP ${h} 127.0.0.1:${sport}`).join(', ');
  const browser = await puppeteer.launch({ executablePath: chromium, headless: true, userDataDir: path.join(tmp, 'profile'), pipe: true, enableExtensions: [ext],
    args: ['--no-first-run', '--no-sandbox', '--ignore-certificate-errors', `--host-resolver-rules=${maps}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`] });
  t.after(() => browser.close());
  const target = await browser.waitForTarget(x => x.type() === 'service_worker' && x.url().endsWith('/background.js'), { timeout: 15000 });
  const extId = new URL(target.url()).host;
  const inWorker = async (fn, ...args) => (await (await browser.waitForTarget(x => x.type() === 'service_worker' && x.url().endsWith('/background.js'))).worker()).evaluate(fn, ...args);
  // Every notification the worker asks Chrome for is kept, in the worker and in its session storage (which outlives it).
  const watchNotes = () => inWorker(() => {
    if (globalThis.__wrapped) return;
    globalThis.__wrapped = true;
    const real = chrome.notifications.create.bind(chrome.notifications);
    chrome.notifications.create = async (id, opts) => {
      const had = (await chrome.storage.session.get('testNotes')).testNotes || [];
      await chrome.storage.session.set({ testNotes: [...had, { id, title: opts.title, message: opts.message, context: opts.contextMessage, type: opts.type, icon: opts.iconUrl }] });
      return real(id, opts).catch(() => id);
    };
  });
  const notes = async () => { await watchNotes(); return inWorker(async () => (await chrome.storage.session.get('testNotes')).testNotes || []); };
  await watchNotes();
  const options = await browser.newPage();
  await options.goto(`chrome-extension://${extId}/options.html`);
  const switchTo = async (on, word = on ? 'On' : 'Off') => {
    await options.bringToFront();
    await until(() => options.$eval(on ? '#track-on' : '#track-off', b => !b.hidden), `the ${on ? 'Turn on' : 'Turn off'} button`);
    await options.click(on ? '#track-on' : '#track-off');
    await until(() => options.$eval('#track-now', (n, want) => n.textContent === want, word), `Options saying ${word}`);
  };

  const MAIL = 'https://mail.google.com/mail/u/0/?track-base=' + encodeURIComponent(POCKET);
  const open = async (more = '&compose=new') => {
    const p = await browser.newPage(); p.errors = [];
    p.on('pageerror', e => p.errors.push(e.message));
    await p.setViewport({ width: 1360, height: 900 });
    await p.goto(MAIL + more, { waitUntil: 'load' });
    await p.waitForSelector('[aria-label="Message Body"], #open-mail .nl', { timeout: 5000 }).catch(() => {});
    return p;
  };
  // Everything a screen reader is given, flat. It reaches into the script's closed boxes.
  const heard = async p => {
    const out = [], walk = n => { if (!n) return; out.push({ role: n.role, name: n.name || '', pressed: n.pressed }); for (const c of n.children || []) walk(c); };
    walk(await p.accessibility.snapshot({ interestingOnly: false }));
    return out;
  };
  const switchOf = async p => (await heard(p)).filter(n => n.role === 'button' && /^Track this email/.test(n.name)).map(n => n.name);
  const noteOf = async p => (await heard(p)).filter(n => n.role === 'StaticText' && /^(Opened |Not opened yet)/.test(n.name)).map(n => n.name);
  const send = p => p.click('.cmp .aoO');
  const sentBy = p => p.evaluate(() => window.__sent);
  const picturesAsked = () => asked.filter(a => / \/o\//.test(a));

  await t.test('off (as installed): nothing is put into an email, and Pocket is told nothing', async () => {
    const p = await open();
    await sleep(500);
    assert.deepEqual(await switchOf(p), []);
    await send(p);
    const [mail] = await sentBy(p);
    assert.deepEqual(tokensIn(mail.html), []);
    assert.doesNotMatch(mail.html, /pocket\.example/);
    assert.deepEqual(await inWorker(() => chrome.declarativeNetRequest.getDynamicRules()), []);
    assert.deepEqual(store(), []);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  let first; // the first tracked email's token
  let waiting; // a Gmail tab that was open before tracking was turned on
  await t.test('turned on in Options: a Gmail tab that is already open gets the switch beside Send, with no refresh', async () => {
    waiting = await open();
    await inWorker(p => chrome.storage.local.set({ pocket: p }), { base: POCKET, token: paired.token, name: 'Test desktop' });
    await until(() => asked.includes('GET /api/bridge/poll'), 'the extension asking its Pocket for work');
    await switchTo(true);
    await until(async () => (await switchOf(waiting)).length === 1, 'the switch in the open tab');
    assert.deepEqual(await switchOf(waiting), ['Track this email: on']);
    // It sits right after Send's group, in the same row.
    const place = await waiting.evaluate(() => { const s = document.querySelector('[data-pocket-for-chrome-track]'), g = document.querySelector('.cmp .dC'); const a = g.getBoundingClientRect(), b = s.getBoundingClientRect(); return { after: g.nextElementSibling === s, gap: Math.round(b.left - a.right), level: Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 2, w: Math.round(b.width), h: Math.round(b.height) }; });
    assert.deepEqual(place, { after: true, gap: 4, level: true, w: 36, h: 36 });
    const rules = await until(async () => { const r = await inWorker(() => chrome.declarativeNetRequest.getDynamicRules()); return r.length && r; }, 'the rule that keeps Gmail\'s own page from asking for the picture');
    assert.deepEqual(rules, [{ ...trackRule(POCKET), condition: { ...trackRule(POCKET).condition } }].map(r => ({ ...rules[0], ...r })));
    assert.ok(asked.includes('GET /api/bridge/track-status'));
  });

  await t.test('Send: the picture goes into the email, and Pocket is told the subject and the recipients, never the text', async () => {
    asked = [];
    await waiting.bringToFront();
    await send(waiting);
    const [mail] = await sentBy(waiting);
    const tokens = tokensIn(mail.html);
    assert.equal(tokens.length, 1, mail.html);
    first = tokens[0];
    assert.match(mail.html, /Here is the revised number for the pool cameras\.<\/div><img src="https:\/\/pocket\.example\/o\/[\w-]{22}\.gif" width="1" height="1" alt="" style="display: block; border: 0px; width: 1px; height: 1px;">$/);
    const e = await until(() => { const x = entry(first); return x?.state === 'sent' && x; }, 'Pocket knowing the email');
    assert.equal(e.subject, 'Revised quote for the pool cameras');
    assert.deepEqual(e.to, [{ name: 'Marcus Lindqvist', address: 'marcus@lindqvist.example' }, { name: 'Front Desk', address: 'frontdesk@harborpoint.example' }]);
    assert.equal(e.mailbox, 'owner@example.com');
    assert.equal(e.openCount, 0);
    assert.doesNotMatch(JSON.stringify(e), /revised number/, 'nothing of the text');
    assert.doesNotMatch(fs.readFileSync(path.join(data, 'track.json'), 'utf8'), /revised number/);
    await sleep(300);
    assert.deepEqual(picturesAsked(), [], 'Gmail\'s own page never asked Pocket for the picture');
    assert.deepEqual(waiting.errors, []);
  });

  await t.test('a recipient opens it: Pocket counts it, and Chrome shows a notification (once in ten minutes for one email)', async () => {
    assert.deepEqual(await notes(), []);
    await recipientOpens(first);
    const shown = await until(async () => { const n = await notes(); return n.length && n; }, 'a notification', 15_000);
    assert.equal(shown.length, 1);
    assert.match(shown[0].id, /^pocket-open-\d+$/);
    assert.deepEqual({ ...shown[0], id: '', icon: '' }, { id: '', title: 'Marcus Lindqvist or 1 other opened your email', message: 'Revised quote for the pool cameras', context: 'First open', type: 'basic', icon: '' });
    assert.equal(shown[0].icon, `chrome-extension://${extId}/icons/128.png`);
    assert.equal(entry(first).openCount, 1);
    assert.equal(entry(first).opens[0].via, 'gmail');
    // Where a click on it goes: a search of Sent for that subject (Pocket does not know the conversation yet).
    const go = await inWorker(async () => (await chrome.storage.session.get('pocketGmailTrackNotes')).pocketGmailTrackNotes.go);
    assert.deepEqual(Object.values(go), ['https://mail.google.com/mail/u/0/?authuser=owner%40example.com#search/in%3Asent%20subject%3A%22Revised%20quote%20for%20the%20pool%20cameras%22']);
    // Opened again a few seconds later: counted, and no second notification.
    await sleep(3200);
    await recipientOpens(first);
    await until(() => entry(first).openCount === 2, 'the second open being counted', 12_000);
    await sleep(1500);
    assert.equal((await notes()).length, 1);
  });

  let second; // sent with the keyboard; nobody opens it
  await t.test('Ctrl+Enter sends with the picture too', async () => {
    const p = await open();
    await until(async () => (await switchOf(p)).length === 1, 'the switch');
    await p.click('[aria-label="Message Body"]');
    await p.keyboard.down('Control'); await p.keyboard.press('Enter'); await p.keyboard.up('Control');
    const [mail] = await until(async () => { const s = await sentBy(p); return s.length && s; }, 'the email going');
    assert.equal(tokensIn(mail.html).length, 1, mail.html);
    second = tokensIn(mail.html)[0];
    assert.notEqual(second, first);
    await until(() => entry(second)?.state === 'sent', 'Pocket knowing the email');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('the switch beside Send: off for one email means no picture and nothing told', async () => {
    const p = await open(), before = store().length;
    await until(async () => (await switchOf(p)).length === 1, 'the switch');
    const at = await p.evaluate(() => { const r = document.querySelector('[data-pocket-for-chrome-track]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await p.mouse.click(at.x, at.y);
    await until(async () => (await switchOf(p))[0] === 'Track this email: off', 'the switch saying off');
    assert.equal((await sentBy(p)).length, 0, 'pressing the switch sends nothing');
    await send(p);
    const [mail] = await sentBy(p);
    assert.deepEqual(tokensIn(mail.html), []);
    assert.doesNotMatch(mail.html, /pocket\.example/);
    await sleep(500);
    assert.equal(store().length, before);
    // On again for the next email: the switch is this one email's.
    const q = await open();
    await until(async () => (await switchOf(q))[0] === 'Track this email: on', 'the next email tracked');
    assert.deepEqual([...p.errors, ...q.errors], []);
    await p.close(); await q.close();
  });

  await t.test('Undo: the email is not sent as far as Pocket counts, and sent again it carries the same picture, once', async () => {
    const p = await open();
    await until(async () => (await switchOf(p)).length === 1, 'the switch');
    await send(p);
    const token = tokensIn((await sentBy(p))[0].html)[0];
    await until(() => entry(token)?.state === 'sent', 'Pocket knowing the email');
    await p.click('#undo');
    await until(() => entry(token)?.state === 'draft', 'Pocket taking the send back');
    assert.equal(entry(token).sentAt, null);
    assert.equal((await sentBy(p)).length, 0);
    await until(async () => (await switchOf(p)).length === 1, 'the switch in the message that came back');
    await send(p);
    const again = (await sentBy(p))[0];
    assert.deepEqual(tokensIn(again.html), [token], 'the same picture, once');
    await until(() => entry(token)?.state === 'sent', 'Pocket knowing it went');
    assert.equal(store().filter(e => e.token === token).length, 1);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  let reply, thread, conversation;
  await t.test('a reply inside a conversation: an earlier picture of ours in the quoted text comes out, and the new one goes before the quote', async () => {
    conversation = await open('&view=open&compose=reply&quoted=' + first);
    await until(async () => (await switchOf(conversation)).length === 1, 'the switch in the reply box');
    thread = await conversation.$eval('#open-subject', h => h.getAttribute('data-legacy-thread-id'));
    const subject = await conversation.$eval('#open-subject', h => h.textContent.trim());
    assert.match(await conversation.$eval('[aria-label="Message Body"]', b => b.innerHTML), new RegExp('/o/' + first + '\\.gif'));
    await send(conversation);
    const [mail] = await sentBy(conversation);
    const tokens = tokensIn(mail.html);
    assert.equal(tokens.length, 1, mail.html);
    reply = tokens[0];
    assert.notEqual(reply, first, 'the quoted email\'s picture is gone: its count is not this email\'s');
    assert.match(mail.html, /Thursday works\.<\/div><img src="https:\/\/pocket\.example\/o\/[\w-]{22}\.gif"[^>]*><div class="gmail_quote">/);
    const e = await until(() => { const x = entry(reply); return x?.state === 'sent' && x; }, 'Pocket knowing the reply');
    assert.equal(e.thread, thread);
    assert.equal(e.subject, 'Re: ' + subject);
    assert.deepEqual(e.to, [{ name: 'Marcus Lindqvist', address: 'marcus@lindqvist.example' }]);
    assert.equal(entry(first).openCount, 2, 'the quoted email is as it was');
  });

  await t.test('the open conversation says whether the email was opened, and a click on the notification leads to it', async () => {
    await until(async () => (await noteOf(conversation))[0] === 'Not opened yet', 'the note beside the subject', 12_000);
    const place = await conversation.evaluate(() => { const n = document.getElementById('pocket-for-chrome-gmail-track'), h = document.getElementById('open-subject'); return { after: h.nextElementSibling === n, sameLine: Math.abs(n.getBoundingClientRect().bottom - h.getBoundingClientRect().bottom) < 14 }; });
    assert.deepEqual(place, { after: true, sameLine: true });
    const had = (await notes()).length;
    await recipientOpens(reply);
    await until(async () => /^Opened once · last \d/.test((await noteOf(conversation))[0] || ''), 'the note saying it was opened', 15_000);
    const shown = await until(async () => { const n = await notes(); return n.length > had && n; }, 'a notification for the reply');
    assert.equal(shown.length, had + 1);
    assert.equal(shown.at(-1).title, 'Marcus Lindqvist opened your email');
    assert.equal(shown.at(-1).context, 'First open');
    const go = await inWorker(async () => (await chrome.storage.session.get('pocketGmailTrackNotes')).pocketGmailTrackNotes.go);
    assert.equal(go[shown.at(-1).id], `https://mail.google.com/mail/u/0/?authuser=owner%40example.com#all/${thread}`);
    assert.deepEqual(conversation.errors, []);
    await conversation.close();
  });

  await t.test('the owner opens their own sent email: Google\'s proxy asks Pocket for the picture, and it is not counted', async () => {
    ownToken = second; hits = []; asked = [];
    const had = (await notes()).length;
    const p = await open('&view=open&mail=sent&id=19bb2c3d4e5f6102&token=' + second);
    await until(() => hits.includes('own1'), 'Google\'s proxy being asked for the picture');
    await until(() => asked.includes('POST /api/bridge/track-seen'), 'the extension saying "that was me"');
    await sleep(6000); // longer than Pocket waits before an open is real
    assert.equal(entry(second).openCount, 0);
    assert.deepEqual(entry(second).opens, []);
    assert.equal(entry(second).thread, await p.$eval('#open-subject', h => h.getAttribute('data-legacy-thread-id')), 'and Pocket now knows which conversation it is');
    assert.equal((await notes()).length, had);
    // The note is there (the email is tracked) and says nobody opened it.
    await until(async () => (await noteOf(p))[0] === 'Not opened yet', 'the note', 12_000);
    // While it stays open, a reload of the picture is still the owner's.
    await recipientOpens(second);
    await sleep(5500);
    assert.equal(entry(second).openCount, 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await t.test('with Block email trackers on, our own picture is held and is not called a tracker', async () => {
    await options.bringToFront();
    await options.click('#block-on');
    await until(() => options.$eval('#block-now', n => n.textContent === 'On'), 'the blocker on');
    hits = [];
    const p = await open('&view=open&mail=sent&id=19bb2c3d4e5f6102&token=' + second);
    const said = await until(async () => { const n = (await heard(p)).filter(x => x.role === 'button' && /tracker/i.test(x.name)).map(x => x.name); return n.length && n; }, 'the blocker\'s note');
    assert.deepEqual(said, ['No trackers found']);
    await sleep(600);
    assert.ok(!hits.includes('own1'), 'the proxy was never asked for it');
    assert.equal(entry(second).openCount, 0);
    assert.deepEqual(p.errors, []);
    await p.close();
    await options.bringToFront();
    await options.click('#block-off');
    await until(() => options.$eval('#block-now', n => n.textContent === 'Off'), 'the blocker off');
  });

  await t.test('turned off in Pocket: no switch, no picture, and Options says so', async () => {
    await owner('/settings', { track: false });
    const p = await open(), before = store().length;
    await sleep(900);
    assert.deepEqual(await switchOf(p), []);
    await send(p);
    assert.deepEqual(tokensIn((await sentBy(p))[0].html), []);
    await options.reload();
    await until(() => options.$eval('#track-now', n => n.textContent === 'Off in Pocket'), 'Options saying it is off in Pocket');
    assert.equal(store().length, before);
    await p.close();
    await owner('/settings', { track: true });
  });

  await t.test('turned off in Options: the switch goes from open tabs, the rule goes, and emails carry nothing', async () => {
    const p = await open();
    await until(async () => (await switchOf(p)).length === 1, 'the switch while on');
    await switchTo(false);
    await until(async () => (await switchOf(p)).length === 0, 'the switch leaving the open tab');
    assert.equal(await p.$('[data-pocket-for-chrome-track]'), null);
    assert.deepEqual(await inWorker(() => chrome.declarativeNetRequest.getDynamicRules()), []);
    await p.bringToFront();
    await send(p);
    assert.deepEqual(tokensIn((await sentBy(p))[0].html), []);
    const q = await open();
    await sleep(600);
    assert.deepEqual(await switchOf(q), []);
    assert.deepEqual([...p.errors, ...q.errors], []);
  });

  assert.doesNotMatch(logs, /TypeError|ReferenceError|unhandled/i);
});
