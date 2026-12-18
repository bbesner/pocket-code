// Add to Pocket Inbox from Gmail (1.165, Pocket for Chrome 0.7.0), on the real server.mjs. A connected browser's token
// hands over one Gmail conversation id and the mailbox address of its tab; Pocket records a request for the watcher and
// asks for a check. Nothing of an email arrives, no entry is made here, and only a browser's token may ask. The watcher
// reads the requests with its settings and reports the newest one it took up, which is when they leave.
// 1.166 (Pocket for Chrome 0.8.0): the same token may ask where this mailbox's conversations stand on the list (ids and a
// status word, never a title or text), and may ask that one sender's mail stops reaching the inbox (the watcher makes the
// Gmail filter). Those tests are at the end.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';
import { InboxStore, LABEL_REQUESTS, MUTE_REQUESTS, gmailThread, senderAddress } from '../inbox.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const T1 = '19b2c3d4e5f60718', T2 = '19b2c3d4e5f60719', T3 = '19b2c3d4e5f6071a';
// What a watcher that can write the Gmail label says of itself.
const profile = (extra = {}) => ({ version: 1, mailbox: 'Owner@Example.com', defaults: { gmailLabel: { enabled: true } },
  options: { gmailLabel: { available: true, name: 'Pocket Inbox', reason: null } }, ...extra });

async function boot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridgegmail-')));
  const home = path.join(dir, 'home'), data = path.join(dir, 'data'), docs = path.join(dir, 'docs'), port = await freePort();
  for (const d of [path.join(home, 'work'), path.join(dir, 'sessions'), data, docs]) fs.mkdirSync(d, { recursive: true });
  const secret = 'bridgegmail-secret', exp = Date.now() + 3600_000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...cleanEnv(), HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: docs, POCKET_INBOX_RUNNER: '0',
    CLAUDE_BIN: path.join(repo, 'test/fake-claude.mjs'), CODEX_BIN: path.join(repo, 'test/fake-codex.mjs'),
  } });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  const exited = new Promise(r => child.once('exit', r));
  t.after(async () => { try { child.kill('SIGKILL'); } catch { } await exited; killStrays(data); });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { } if (i > 300) throw new Error('server did not start: ' + logs); await sleep(30); }
  const raw = async (method, p, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { }
    return { status: r.status, body: j, text, cache: r.headers.get('cache-control') };
  };
  const owner = (p, body, headers = {}) => raw(body !== undefined ? 'POST' : 'GET', p, body, { cookie, ...headers });
  const ext = (token, p, body, headers = {}) => raw(body !== undefined ? 'POST' : 'GET', p, body, { ...(token ? { authorization: 'Bearer ' + token } : {}), origin: EXT, ...headers });
  const cliToken = () => fs.readFileSync(path.join(data, 'cli-token'), 'utf8').trim();
  const watcher = (p, body) => raw(body !== undefined ? 'POST' : 'GET', p, body, { authorization: 'Bearer ' + cliToken() });
  const turnOn = async values => { const r = await owner('/settings', values); assert.equal(r.status, 200, r.text); };
  const pair = async (name = 'Office desktop') => { const r = await owner('/bridge/devices', { name }); assert.equal(r.status, 201, r.text); return r.body; };
  const audit = () => { try { return fs.readFileSync(path.join(data, 'automation-audit.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(l => l.action === 'bridge'); } catch { return []; } };
  return { port, dir, data, raw, owner, ext, watcher, cliToken, turnOn, pair, audit, logs: () => logs };
}

test('the store: a request waits for the watcher, is asked for once, and leaves when the watcher reports it or after a day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labelreq-')), file = path.join(dir, 'inbox.json');
  try {
    let clock = Date.parse('2026-12-18T15:00:00.400Z');
    const s = new InboxStore(file, { now: () => clock });
    assert.deepEqual(s.watchView().labelRequests, []);
    for (const bad of ['', 'xyz', '19B2C3D4E5F60718', '19b2c3d4e5f', '1'.repeat(21), 12345, null]) assert.throws(() => s.requestLabel('', bad), e => e.status === 400 && e.code === 'bad_thread', String(bad));
    const a = s.requestLabel('', T1);
    assert.deepEqual(a, { thread: T1, at: '2026-12-18T15:00:00Z', waiting: false });
    assert.deepEqual(s.requestLabel('', T1), { ...a, waiting: true }, 'the same conversation again adds nothing');
    // Two in the same second: the later one gets a later stamp, so a report of the first never covers the second.
    const b = s.requestLabel('', T2);
    assert.deepEqual(b, { thread: T2, at: '2026-12-18T15:00:01Z', waiting: false });
    assert.deepEqual(s.watchView().labelRequests, [{ thread: T1, at: a.at }, { thread: T2, at: b.at }]);
    // On disk, and read back by a new store.
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).labelRequests, { 'inbox-monitor': [{ thread: T1, at: a.at }, { thread: T2, at: b.at }] });
    assert.deepEqual(new InboxStore(file, { now: () => clock }).labelRequests(), [{ thread: T1, at: a.at }, { thread: T2, at: b.at }]);
    // The watcher reports the first one taken up: it leaves, the second stays.
    s.seen('inbox-monitor', undefined, profile({ status: { labelRequestsDone: a.at } }));
    assert.deepEqual(s.labelRequests(), [{ thread: T2, at: b.at }]);
    // One asked for after that report is stamped later than the report, even on a clock that has not moved on.
    clock = Date.parse('2026-12-18T14:59:00Z');
    s.seen('inbox-monitor', undefined, profile({ status: { labelRequestsDone: b.at } }));
    assert.deepEqual(s.labelRequests(), []);
    const c = s.requestLabel('', T3);
    assert.equal(c.at, '2026-12-18T15:00:02Z');
    // Never taken up: gone after a day.
    clock = Date.parse(c.at) + LABEL_REQUESTS.keepMs - 1000; assert.equal(s.labelRequests().length, 1);
    clock += 2000; assert.deepEqual(s.labelRequests(), []);
    // At most fifty wait at once.
    for (let i = 0; i < LABEL_REQUESTS.max; i++) s.requestLabel('', '19b2c3d4e5f7' + String(i).padStart(4, '0'));
    assert.throws(() => s.requestLabel('', T1), e => e.status === 429 && e.code === 'label_requests_full' && /Inbox Watch is running/.test(e.message));
    assert.equal(s.requestLabel('', '19b2c3d4e5f70000').waiting, true, 'one already waiting is still answered when the list is full');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the store: a conversation already on the list is found by its Gmail link, its own or one it took in', () => {
  assert.equal(gmailThread('https://mail.google.com/mail/u/0/#all/' + T1), T1);
  assert.equal(gmailThread('https://mail.google.com/mail/u/0/#inbox/' + T1), T1);
  assert.equal(gmailThread('https://example.com/#all/zzz'), '');
  assert.equal(gmailThread(undefined), '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labelreq-'));
  try {
    const s = new InboxStore(path.join(dir, 'inbox.json'));
    const e = s.add({ title: 'Gate down', text: 'The gate is offline.', gmail: 'https://mail.google.com/mail/u/0/#all/' + T1, push: false });
    assert.equal(s.entryForThread(T1).id, e.id);
    assert.equal(s.entryForThread(T2), null);
    s.act({ id: e.id, action: 'dismiss' });
    assert.equal(s.entryForThread(T1), null, 'a dismissed one is not on the list: asking again brings it back');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the route: only a connected browser, only a conversation id, and only when Inbox Watch can label', { timeout: 90_000 }, async t => {
  const s = await boot(t);
  const send = (token, body, headers) => s.ext(token, '/bridge/gmail-thread', body, headers);
  // Off: the same answer as every bridge route.
  assert.equal((await send(null, { thread: T1 })).status, 404);
  await s.turnOn({ bridge: true });
  const { token } = await s.pair();
  // Who may call: a browser's token, from the extension, and nobody else.
  assert.equal((await send(null, { thread: T1 })).status, 401);
  assert.equal((await s.owner('/bridge/gmail-thread', { thread: T1 })).status, 401, 'the sign-in cookie alone is not a browser');
  assert.equal((await send(s.cliToken(), { thread: T1 })).status, 403, 'a script\'s token is not a browser');
  assert.equal((await send(token, { thread: T1 }, { origin: 'https://mail.google.com' })).status, 403, 'a web page may not call, even with the token');
  // Inbox Watch off.
  let r = await send(token, { thread: T1, account: 'owner@example.com' });
  assert.deepEqual([r.status, r.body.code], [409, 'inbox_off']); assert.match(r.body.error, /Settings → Features/);
  assert.equal(r.cache, 'private, no-store');
  await s.turnOn({ inbox: true });
  // No watcher has reported, so there is no label to put on.
  r = await send(token, { thread: T1, account: 'owner@example.com' });
  assert.deepEqual([r.status, r.body.code], [409, 'label_off']);
  assert.equal((await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: profile({ options: { gmailLabel: { available: false, name: 'Pocket Inbox', reason: 'read-only' } } }) })).status, 200);
  assert.equal((await send(token, { thread: T1 })).body.code, 'label_off', 'a watcher that cannot change labels');
  assert.equal((await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: profile() })).status, 200);
  // What it takes: { thread, account } and nothing else.
  for (const bad of [{}, { thread: 'nope' }, { thread: T1.toUpperCase() }, { thread: [T1] }, { thread: T1, subject: 'Quote' }, { thread: T1, account: 5 }, { thread: T1, account: 'a'.repeat(255) }, [T1]]) {
    r = await send(token, bad); assert.deepEqual([r.status, r.body.code], [400, 'bad_thread'], JSON.stringify(bad));
  }
  r = await s.raw('POST', '/bridge/gmail-thread', 'thread=' + T1, { authorization: 'Bearer ' + token, origin: EXT, 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(r.status, 415);
  // Another account's Gmail tab.
  r = await send(token, { thread: T1, account: 'someone@else.example' });
  assert.deepEqual([r.status, r.body.code], [409, 'other_mailbox']); assert.match(r.body.error, /Inbox Watch reads owner@example\.com\. This Gmail tab is someone@else\.example/);
  assert.deepEqual((await s.watcher('/inbox/watch')).body.labelRequests, [], 'nothing was recorded by any refusal');
  const refused = s.audit().filter(l => l.event === 'gmail_refused').map(l => l.reason);
  assert.deepEqual(refused, ['inbox_off', 'label_off', 'label_off', 'other_mailbox']);
});

test('the route: asked, waiting, on the list; the watcher reads the requests with its settings and its report clears them', { timeout: 90_000 }, async t => {
  const s = await boot(t);
  const send = (token, body) => s.ext(token, '/bridge/gmail-thread', body);
  await s.turnOn({ bridge: true, inbox: true });
  const { token, device } = await s.pair();
  await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: profile() });
  const before = (await s.watcher('/inbox/watch')).body;
  assert.deepEqual([before.labelRequests, before.checkRequestedAt], [[], null]);

  // The mailbox address is compared without case; one that was not sent is not checked.
  let r = await send(token, { thread: T1, account: 'OWNER@example.com' });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(Object.keys(r.body).sort(), ['label', 'ok', 'path', 'state']);
  assert.deepEqual([r.body.state, r.body.label, r.body.path], ['requested', 'Pocket Inbox', '/#/inbox']);
  assert.equal(r.cache, 'private, no-store');
  // The same one again: nothing new, and it says so.
  r = await send(token, { thread: T1 });
  assert.deepEqual([r.status, r.body.state], [200, 'waiting']);
  r = await send(token, { thread: T2 });
  assert.deepEqual([r.status, r.body.state], [201, 'requested']);

  // The watcher's one-minute read carries them, with a check asked for.
  const view = (await s.watcher('/inbox/watch')).body;
  assert.deepEqual(view.labelRequests.map(x => x.thread), [T1, T2]);
  assert.ok(view.labelRequests[0].at < view.labelRequests[1].at, 'each later than the one before');
  assert.ok(view.checkRequestedAt, 'a check was asked for');
  // The command the watcher runs prints them too.
  const cli = await new Promise((res, rej) => execFile(process.execPath, [path.join(repo, 'scripts/pocket-inbox.mjs'), 'watch', '--json'],
    { env: { ...cleanEnv(), PORT: String(s.port), POCKET_DATA_DIR: s.data, HOME: path.join(s.dir, 'home') } }, (e, out, err) => e ? rej(new Error(err || e.message)) : res(JSON.parse(out))));
  assert.deepEqual(cli.labelRequests, view.labelRequests);

  // Nothing was put on the list by the browser: entries come from the watcher.
  assert.deepEqual((await s.owner('/inbox?state=all')).body.entries, []);
  // The watcher took up the first and made its entry: asking for that conversation now answers with the entry.
  const added = (await s.watcher('/inbox', { title: 'Quote for the pool cameras', text: 'They ask for a quote.', gmail: 'https://mail.google.com/mail/u/0/#all/' + T1, push: false })).body.entry;
  await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: profile({ status: { labelRequestsDone: view.labelRequests[0].at } }) });
  assert.deepEqual((await s.watcher('/inbox/watch')).body.labelRequests.map(x => x.thread), [T2]);
  r = await send(token, { thread: T1, account: 'owner@example.com' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, state: 'listed', label: 'Pocket Inbox', entry: { id: added.id, title: 'Quote for the pool cameras', path: '/#/inbox/' + added.id } });
  assert.deepEqual((await s.watcher('/inbox/watch')).body.labelRequests.map(x => x.thread), [T2], 'and adds no request');

  // The record says which browser asked and how it went, never which conversation.
  const rows = s.audit().filter(l => l.event === 'gmail_thread');
  assert.deepEqual(rows.map(l => l.state), ['requested', 'waiting', 'requested', 'listed']);
  for (const l of rows) { assert.equal(l.deviceId, device.id); assert.doesNotMatch(JSON.stringify(l), new RegExp(`${T1}|${T2}|example\\.com`)); }
  // What is kept is the conversation's id and when it was asked for.
  const store = JSON.parse(fs.readFileSync(path.join(s.data, 'inbox.json'), 'utf8'));
  for (const row of store.labelRequests['inbox-monitor']) assert.deepEqual(Object.keys(row).sort(), ['at', 'thread']);
});

test('the route: sixty new conversations in ten minutes from one browser, then it waits', { timeout: 120_000 }, async t => {
  const s = await boot(t);
  await s.turnOn({ bridge: true, inbox: true });
  const { token } = await s.pair();
  const id = i => '19b2c3d4e5f8' + String(i).padStart(4, '0');
  let done = '';
  for (let i = 0; i < 60; i++) {
    // The watcher keeps up, so the fifty-at-once limit of the list is not what stops it.
    if (i % 40 === 0) await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: profile(done ? { status: { labelRequestsDone: done } } : {}) });
    const r = await s.ext(token, '/bridge/gmail-thread', { thread: id(i) });
    assert.equal(r.status, 201, `${i}: ${r.text}`);
    if (i % 40 === 39) done = (await s.watcher('/inbox/watch')).body.labelRequests.at(-1).at;
  }
  const r = await s.ext(token, '/bridge/gmail-thread', { thread: id(60) });
  assert.deepEqual([r.status, r.body.code], [429, 'rate_limited']); assert.match(r.body.error, /60 conversations in ten minutes/);
  assert.equal((await s.ext(token, '/bridge/gmail-thread', { thread: id(59) })).body.state, 'waiting', 'one already asked for is still answered');
  // Another browser has its own allowance.
  const other = await s.pair('Laptop');
  assert.equal((await s.ext(other.token, '/bridge/gmail-thread', { thread: id(61) })).status, 201);
});

// ---- 1.166 (Pocket for Chrome 0.8.0): where a conversation stands, and Stop showing me these ----
const GM = id => 'https://mail.google.com/mail/u/0/#all/' + id;
const T4 = '19b2c3d4e5f6071b', T5 = '19b2c3d4e5f6071c', T6 = '19b2c3d4e5f6071d';
const SESSION = '5f0c1f8e-2d3b-4c5a-9e7f-0a1b2c3d4e5f';
// A watcher that can also make Gmail filters.
const filtering = (extra = {}) => profile({ options: { gmailLabel: { available: true, name: 'Pocket Inbox', reason: null }, gmailFilter: { available: true, label: 'Pocket Filtered', reason: null } }, ...extra });

test('the store: where each Gmail conversation stands — new, read, being worked on, finished; off the list says nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'threadstates-'));
  try {
    let clock = Date.parse('2026-12-18T15:00:00Z');
    const s = new InboxStore(path.join(dir, 'inbox.json'), { now: () => clock });
    assert.deepEqual(s.threadStates(), {});
    const add = (title, thread, more = {}) => { clock += 1000; return s.add({ title, text: title, gmail: GM(thread), push: false, ...more }); };
    const fresh = add('Unread', T1), read = add('Read', T2), work = add('Worked on', T3, { url: '/#/start/0123456789ab' }), done = add('Finished', T4), gone = add('Dismissed', T5), noise = add('Not useful', T6);
    s.add({ title: 'No Gmail link', text: 'x', push: false });
    s.act({ action: 'open', id: read.id });
    assert.equal(s.linkStart('0123456789ab', SESSION).length, 1);
    s.act({ action: 'resolve', id: done.id }); s.act({ action: 'dismiss', id: gone.id }); s.act({ action: 'not_useful', id: noise.id });
    assert.deepEqual(s.threadStates(), {
      [T1]: { state: 'new', id: fresh.id }, [T2]: { state: 'open', id: read.id }, [T3]: { state: 'working', id: work.id }, [T4]: { state: 'done', id: done.id },
    });
    // Ids and a status word: no title, no sender, no text.
    assert.doesNotMatch(JSON.stringify(s.threadStates()), /Unread|Read|Worked|Finished|mail\.google/);
    // The same conversation again after it was finished: the one on the list is what shows.
    const back = add('Finished, and back', T4);
    assert.deepEqual(s.threadStates()[T4], { state: 'new', id: back.id });
    // Marked unread again: New again.
    s.act({ action: 'unread', id: read.id });
    assert.equal(s.threadStates()[T2].state, 'new');
    // A dismissed one that is restored is on the list again.
    s.act({ action: 'restore', id: gone.id });
    assert.deepEqual(s.threadStates()[T5], { state: 'open', id: gone.id });
    // An entry that took another in answers for that one's conversation too.
    s.merge({ id: fresh.id, into: read.id });
    assert.deepEqual(s.threadStates()[T1], { state: 'new', id: read.id });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the store: Stop showing me these waits for the watcher once per sender, and leaves when the watcher reports it or after a day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutereq-')), file = path.join(dir, 'inbox.json');
  try {
    let clock = Date.parse('2026-12-18T15:00:00.400Z');
    const s = new InboxStore(file, { now: () => clock });
    assert.deepEqual(s.watchView().muteRequests, []);
    assert.equal(s.gmailFilter(), null, 'no watcher has said it can make filters');
    s.seen('inbox-monitor', undefined, profile());
    assert.equal(s.gmailFilter(), null, 'a watcher that only labels');
    s.seen('inbox-monitor', undefined, filtering());
    assert.deepEqual(s.gmailFilter(), { label: 'Pocket Filtered' });
    for (const bad of ['', 'xyz', T1.toUpperCase(), null]) assert.throws(() => s.requestMute('', bad, 'a@b.example'), e => e.status === 400 && e.code === 'bad_thread', String(bad));
    for (const bad of ['', 'nobody', 'a@b', 'a b@c.example', '<a@b.example>', 'a@b.example, c@d.example', 'a@b.example OR to:me', '*@b.example', 'a@b.example"', 5, null, 'a'.repeat(250) + '@b.example']) assert.throws(() => s.requestMute('', T1, bad), e => e.status === 400 && e.code === 'bad_from', String(bad));
    assert.equal(senderAddress(' News@Vendor.Example '), 'news@vendor.example');
    const a = s.requestMute('', T1, 'News@Vendor.Example');
    assert.deepEqual(a, { thread: T1, from: 'news@vendor.example', at: '2026-12-18T15:00:00Z', waiting: false });
    assert.deepEqual(s.requestMute('', T2, 'news@vendor.example'), { ...a, waiting: true }, 'the same sender from another conversation adds nothing');
    const b = s.requestMute('', T2, 'alerts@other.example');
    assert.equal(b.at, '2026-12-18T15:00:01Z', 'two in the same second: the later one gets a later stamp');
    assert.deepEqual(s.watchView().muteRequests, [{ thread: T1, from: 'news@vendor.example', at: a.at }, { thread: T2, from: 'alerts@other.example', at: b.at }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).muteRequests, { 'inbox-monitor': s.watchView().muteRequests });
    assert.deepEqual(new InboxStore(file, { now: () => clock }).muteRequests(), s.watchView().muteRequests, 'read back by a new store');
    // The watcher reports the first taken up, and what it did.
    s.seen('inbox-monitor', undefined, filtering({ status: { muteRequestsDone: a.at, mutes: [{ from: 'news@vendor.example', at: a.at, ok: true, moved: 14, why: '' }, { from: 'not an address', at: a.at, ok: true }, { from: 'x@y.example', at: 'never', ok: true }] } }));
    assert.deepEqual(s.muteRequests().map(r => r.from), ['alerts@other.example']);
    assert.deepEqual(s.muteResults(), [{ from: 'news@vendor.example', at: a.at, ok: true, moved: 14, why: '' }], 'only what reads as a result');
    // Never taken up: gone after a day.
    clock = Date.parse(b.at) + MUTE_REQUESTS.keepMs - 1000; assert.equal(s.muteRequests().length, 1);
    clock += 2000; assert.deepEqual(s.muteRequests(), []);
    // At most twenty wait at once.
    for (let i = 0; i < MUTE_REQUESTS.max; i++) s.requestMute('', T1, `sender${i}@bulk.example`);
    assert.throws(() => s.requestMute('', T1, 'one-more@bulk.example'), e => e.status === 429 && e.code === 'mute_requests_full' && /Inbox Watch is running/.test(e.message));
    assert.equal(s.requestMute('', T1, 'sender0@bulk.example').waiting, true, 'one already waiting is still answered when the list is full');
    // The watcher's results are cut to the newest ten.
    s.seen('inbox-monitor', undefined, filtering({ status: { mutes: Array.from({ length: 14 }, (_, i) => ({ from: `s${i}@bulk.example`, at: `2026-12-18T16:00:${String(i).padStart(2, '0')}Z`, ok: i % 2 === 0, moved: -3, why: 'x'.repeat(400) })) } }));
    const res = s.muteResults();
    assert.equal(res.length, MUTE_REQUESTS.done);
    assert.equal(res[0].from, 's13@bulk.example', 'newest first');
    assert.ok(res.every(r => r.moved === 0 && r.why.length <= 200));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the status route: a connected browser is told which conversations are here and where each stands, and nothing of an email', { timeout: 90_000 }, async t => {
  const s = await boot(t);
  const status = (token, q = '', headers) => s.ext(token, '/bridge/gmail-status' + q, undefined, headers);
  assert.equal((await status(null)).status, 404, 'off: the same answer as every bridge route');
  await s.turnOn({ bridge: true });
  const { token } = await s.pair();
  assert.equal((await status(null)).status, 401);
  assert.equal((await s.owner('/bridge/gmail-status')).status, 401, 'the sign-in cookie alone is not a browser');
  assert.equal((await status(s.cliToken())).status, 403, 'a script\'s token is not a browser');
  assert.equal((await status(token, '', { origin: 'https://mail.google.com' })).status, 403, 'a web page may not call, even with the token');
  // Inbox Watch off: it says so and tells nothing.
  const EMPTY = { ok: true, on: false, label: '', filter: false, threads: {}, adding: [], muting: [], muted: [] };
  let r = await status(token, '?account=owner@example.com');
  assert.equal(r.status, 200); assert.deepEqual(r.body, { ...EMPTY, why: 'inbox_off' });
  assert.equal(r.cache, 'private, no-store');
  await s.turnOn({ inbox: true });
  // No watcher yet: nothing can be added, and there is nothing on the list.
  r = await status(token, '?account=owner@example.com');
  assert.deepEqual([r.body.on, r.body.why, r.body.filter, r.body.threads], [false, 'label_off', false, {}]);
  await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: profile() });
  r = await status(token, '?account=OWNER@example.com');
  assert.deepEqual([r.body.on, r.body.why, r.body.label, r.body.filter, r.body.filterLabel], [true, '', 'Pocket Inbox', false, ''], 'a watcher that labels and cannot make filters');
  await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: filtering() });
  // Entries in each state, one waiting to be added.
  const add = async (title, thread) => (await s.watcher('/inbox', { title, text: 'The text of ' + title, gmail: GM(thread), push: false })).body.entry;
  const fresh = await add('Quote for the pool cameras', T1), read = await add('Gate down', T2), done = await add('Invoice 20418', T3), gone = await add('Newsletter', T4);
  for (const [action, id] of [['open', read.id], ['resolve', done.id], ['dismiss', gone.id]]) assert.equal((await s.owner('/inbox/act', { action, id })).status, 200);
  assert.equal((await s.ext(token, '/bridge/gmail-thread', { thread: T5 })).status, 201);
  r = await status(token, '?account=owner@example.com');
  assert.deepEqual(Object.keys(r.body).sort(), ['adding', 'filter', 'filterLabel', 'label', 'muted', 'muting', 'ok', 'on', 'threads', 'why']);
  assert.deepEqual(r.body.threads, { [T1]: { state: 'new', id: fresh.id }, [T2]: { state: 'open', id: read.id }, [T3]: { state: 'done', id: done.id } });
  assert.deepEqual([r.body.adding, r.body.filter, r.body.filterLabel, r.body.muting, r.body.muted], [[T5], true, 'Pocket Filtered', [], []]);
  assert.doesNotMatch(r.text, /Quote|Gate|Invoice|Newsletter|The text of|mail\.google/, 'no title, no text, no link');
  // Another account's Gmail tab is told nothing.
  r = await status(token, '?account=someone@else.example');
  assert.deepEqual(r.body, { ...EMPTY, why: 'other_mailbox' });
  // A tab that named no mailbox is answered: the address is only ever a check against the wrong account.
  assert.equal(Object.keys((await status(token)).body.threads).length, 3);
});

test('the Stop showing me these route: only a connected browser, only a sender\'s address, only when the watcher can make filters', { timeout: 90_000 }, async t => {
  const s = await boot(t);
  const mute = (token, body, headers) => s.ext(token, '/bridge/gmail-mute', body, headers);
  const ask = { thread: T1, from: 'news@vendor.example', account: 'owner@example.com' };
  assert.equal((await mute(null, ask)).status, 404);
  await s.turnOn({ bridge: true });
  const { token, device } = await s.pair();
  assert.equal((await mute(null, ask)).status, 401);
  assert.equal((await s.owner('/bridge/gmail-mute', ask)).status, 401, 'the sign-in cookie alone is not a browser');
  assert.equal((await mute(s.cliToken(), ask)).status, 403, 'a script\'s token is not a browser');
  assert.equal((await mute(token, ask, { origin: 'https://mail.google.com' })).status, 403, 'a web page may not call, even with the token');
  let r = await mute(token, ask);
  assert.deepEqual([r.status, r.body.code], [409, 'inbox_off']);
  await s.turnOn({ inbox: true });
  r = await mute(token, ask);
  assert.deepEqual([r.status, r.body.code], [409, 'filter_off'], 'no watcher has reported');
  await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: profile() });
  r = await mute(token, ask);
  assert.deepEqual([r.status, r.body.code], [409, 'filter_off'], 'a watcher that cannot make filters');
  assert.match(r.body.error, /cannot make Gmail filters/);
  await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: filtering() });
  // What it takes: { thread, from, account } and nothing else; from is one plain address, never a search.
  for (const bad of [{}, { thread: T1 }, { from: 'news@vendor.example' }, { ...ask, thread: 'nope' }, { ...ask, from: 'vendor.example' }, { ...ask, from: 'news@vendor.example OR has:attachment' }, { ...ask, from: '*@vendor.example' }, { ...ask, from: ['news@vendor.example'] },
    { ...ask, from: 'a@b.example,c@d.example' }, { ...ask, subject: 'Quote' }, { ...ask, account: 5 }, { ...ask, account: 'a'.repeat(255) }, [T1]]) {
    r = await mute(token, bad); assert.deepEqual([r.status, r.body.code], [400, 'bad_mute'], JSON.stringify(bad));
  }
  r = await s.raw('POST', '/bridge/gmail-mute', 'thread=' + T1, { authorization: 'Bearer ' + token, origin: EXT, 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(r.status, 415);
  r = await mute(token, { ...ask, account: 'someone@else.example' });
  assert.deepEqual([r.status, r.body.code], [409, 'other_mailbox']);
  // The owner's own address is never filtered: the watcher's mailbox, or the tab's.
  r = await mute(token, { ...ask, from: 'Owner@Example.com' });
  assert.deepEqual([r.status, r.body.code], [400, 'own_address']);
  assert.deepEqual((await s.watcher('/inbox/watch')).body.muteRequests, [], 'nothing was recorded by any refusal');

  // Asked: kept for the watcher, and a check is asked for.
  assert.equal((await s.watcher('/inbox/watch')).body.checkRequestedAt, null);
  r = await mute(token, { ...ask, from: 'News@Vendor.Example' });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(Object.keys(r.body).sort(), ['from', 'ok', 'state']);
  assert.deepEqual([r.body.state, r.body.from], ['requested', 'news@vendor.example']);
  assert.equal(r.cache, 'private, no-store');
  r = await mute(token, { ...ask, thread: T2 });
  assert.deepEqual([r.status, r.body.state], [200, 'waiting'], 'the same sender again adds nothing');
  const view = (await s.watcher('/inbox/watch')).body;
  assert.deepEqual(view.muteRequests.map(x => [x.thread, x.from]), [[T1, 'news@vendor.example']]);
  assert.ok(view.checkRequestedAt, 'a check was asked for');
  // The command the watcher runs prints them too.
  const cli = await new Promise((res, rej) => execFile(process.execPath, [path.join(repo, 'scripts/pocket-inbox.mjs'), 'watch', '--json'],
    { env: { ...cleanEnv(), PORT: String(s.port), POCKET_DATA_DIR: s.data, HOME: path.join(s.dir, 'home') } }, (e, out, err) => e ? rej(new Error(err || e.message)) : res(JSON.parse(out))));
  assert.deepEqual(cli.muteRequests, view.muteRequests);
  // Gmail's page is told it is on its way, then what the watcher did.
  let st = (await s.ext(token, '/bridge/gmail-status?account=owner@example.com')).body;
  assert.deepEqual([st.muting.map(x => x.from), st.muted], [['news@vendor.example'], []]);
  await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: filtering({ status: { muteRequestsDone: view.muteRequests[0].at, mutes: [{ from: 'news@vendor.example', at: view.muteRequests[0].at, ok: true, moved: 14, why: '' }] } }) });
  st = (await s.ext(token, '/bridge/gmail-status?account=owner@example.com')).body;
  assert.deepEqual([st.muting, st.muted], [[], [{ from: 'news@vendor.example', at: view.muteRequests[0].at, ok: true, moved: 14, why: '' }]]);
  assert.deepEqual((await s.watcher('/inbox/watch')).body.muteRequests, []);

  // The record says which browser asked, how it went and the sender's domain: never the address or the conversation.
  const rows = s.audit().filter(l => l.event === 'gmail_mute');
  assert.deepEqual(rows.map(l => [l.state, l.host]), [['requested', 'vendor.example'], ['waiting', 'vendor.example']]);
  for (const l of rows) { assert.equal(l.deviceId, device.id); assert.doesNotMatch(JSON.stringify(l), new RegExp(`${T1}|${T2}|news@`)); }
  assert.deepEqual(s.audit().filter(l => l.event === 'gmail_refused').map(l => l.reason), ['inbox_off', 'filter_off', 'filter_off', 'other_mailbox', 'own_address']);
});

test('the Stop showing me these route: ten senders in ten minutes from one browser, then it waits', { timeout: 90_000 }, async t => {
  const s = await boot(t);
  await s.turnOn({ bridge: true, inbox: true });
  const { token } = await s.pair();
  await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: filtering() });
  for (let i = 0; i < 10; i++) assert.equal((await s.ext(token, '/bridge/gmail-mute', { thread: T1, from: `sender${i}@bulk.example` })).status, 201, String(i));
  const r = await s.ext(token, '/bridge/gmail-mute', { thread: T1, from: 'sender10@bulk.example' });
  assert.deepEqual([r.status, r.body.code], [429, 'rate_limited']); assert.match(r.body.error, /10 senders in ten minutes/);
  assert.equal((await s.ext(token, '/bridge/gmail-mute', { thread: T1, from: 'sender9@bulk.example' })).body.state, 'waiting', 'one already asked for is still answered');
  const other = await s.pair('Laptop');
  assert.equal((await s.ext(other.token, '/bridge/gmail-mute', { thread: T1, from: 'sender10@bulk.example' })).status, 201, 'another browser has its own allowance');
});
