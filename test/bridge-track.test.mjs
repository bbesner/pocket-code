// Track emails I send, on the real server.mjs. The public tracking picture (/o/<token>.gif): the same bytes and headers
// for every request, counted only on a GET while the tracker is on, nothing of the caller kept. A connected browser's
// routes (register, seen, status, events), the poll's `track` number and its early answer, the owner's list, and the
// hand-off with the mail watcher in both directions (clean copies and replies). No request leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POCKET|VAPID|CODEX|CLAUDE|OPENCODE|FAKE)_/.test(k)));
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const tok = n => ('tk' + String(n)).padEnd(22, 'Q').slice(0, 22);
const A = tok(1), B = tok(2), UNKNOWN = tok(99);
const TH = '19b2c3d4e5f60718', TH2 = '19b2c3d4e5f60719', MSG = '19b2c3d4e5f6aaaa';
const GMAIL_UA = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)';
const BASE = 'https://track.example.com';
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const profile = (extra = {}) => ({ version: 1, mailbox: 'Owner@Example.com', options: {}, ...extra });

async function boot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridgetrack-')));
  const home = path.join(dir, 'home'), data = path.join(dir, 'data'), docs = path.join(dir, 'docs'), port = await freePort();
  for (const d of [path.join(home, 'work'), path.join(dir, 'sessions'), data, docs]) fs.mkdirSync(d, { recursive: true });
  const secret = 'bridgetrack-secret', exp = Date.now() + 3600_000;
  const cookie = 'pc_auth=' + exp + '.' + createHmac('sha256', secret).update(String(exp)).digest('hex');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...cleanEnv(), HOME: home, PORT: String(port), POCKET_SKILLS: '0', POCKET_ENV_FILE: '', POCKET_AUTO_TITLES: '0', POCKET_PASSWORD: 'test-only', POCKET_SECRET: secret,
    POCKET_SESSION_ROOT: path.join(dir, 'sessions'), POCKET_DATA_DIR: data, POCKET_DOCUMENTS_DIR: docs, POCKET_INBOX_RUNNER: '0', POCKET_CLAUDE_DISCOVERY: '0',
    POCKET_TEST_TRACK_MS: '0', // a hit right after sending counts here; the 10 s rule is the store's own test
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
  const turnOn = async values => { const r = await owner('/settings', values); assert.equal(r.status, 200, r.text); return r.body; };
  const pair = async (name = 'Office desktop') => { const r = await owner('/bridge/devices', { name }); assert.equal(r.status, 201, r.text); return r.body; };
  // the picture, as a mail program asks for it: no cookie, no token
  const picture = async (name, { method = 'GET', ua = GMAIL_UA } = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/o/${name}`, { method, headers: { 'user-agent': ua } });
    const headers = Object.fromEntries([...r.headers].filter(([k]) => k !== 'date'));
    return { status: r.status, headers, bytes: Buffer.from(await r.arrayBuffer()) };
  };
  const audit = () => { try { return fs.readFileSync(path.join(data, 'automation-audit.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(l => l.action === 'bridge'); } catch { return []; } };
  const store = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'track.json'), 'utf8')); } catch { return null; } };
  return { port, dir, data, raw, owner, ext, watcher, cliToken, turnOn, pair, picture, audit, store, logs: () => logs };
}
// a tracker that is on, with an address, and one connected browser
async function ready(t) {
  const s = await boot(t);
  await s.turnOn({ bridge: true, track: true, trackBase: BASE });
  const { token, device } = await s.pair();
  const reg = (body, headers) => s.ext(token, '/bridge/track', body, headers);
  return { ...s, token, device, reg };
}
const sent = (token = A, extra = {}) => ({ token, account: 'Owner@Example.com', subject: 'Quote for the gate', to: [{ name: 'Dana Ruiz', address: 'dana@client.com' }, { name: '', address: 'ops@client.com' }], state: 'sent', ...extra });

test('the picture: the same bytes and headers for every request; only a GET counts, only while on; nothing of the caller is kept', { timeout: 90_000 }, async t => {
  const s = await boot(t);
  // Off (the tracker has never been on): still the picture.
  const off = await s.picture(A + '.gif');
  assert.equal(off.status, 200);
  assert.deepEqual(off.bytes, GIF); assert.equal(GIF.length, 43);
  assert.equal(off.headers['content-type'], 'image/gif');
  assert.equal(off.headers['cache-control'], 'no-store, no-cache, must-revalidate, private, max-age=0');
  assert.deepEqual([off.headers.pragma, off.headers.expires, off.headers['x-robots-tag'], off.headers['content-length']], ['no-cache', '0', 'noindex', '43']);
  for (const name of [UNKNOWN + '.gif', 'nonsense', 'x.gif', A + '.png']) assert.deepEqual(await s.picture(name), off, name);

  await s.turnOn({ bridge: true, track: true, trackBase: BASE });
  const { token } = await s.pair();
  assert.equal((await s.ext(token, '/bridge/track', sent())).status, 201);
  // Known and unknown answer alike.
  const known = await s.picture(A + '.gif'), unknown = await s.picture(UNKNOWN + '.gif');
  assert.deepEqual(known, off); assert.deepEqual(unknown, off);
  // HEAD: the same headers, no body, and it does not count.
  const head = await s.picture(B + '.gif', { method: 'HEAD' });
  const transport = ({ connection, 'keep-alive': _k, ...h }) => h; // Node closes the connection after a HEAD; that is the transport, not the answer
  assert.equal(head.status, 200); assert.equal(head.bytes.length, 0); assert.deepEqual(transport(head.headers), transport(off.headers));
  await sleep(4400);
  let list = (await s.owner('/tracked')).body;
  assert.equal(list.items[0].openCount, 1, 'the GET counted, once');
  assert.equal(list.items[0].opens[0].via, 'gmail');
  // a HEAD for a known token does not count
  await sleep(3100);
  await s.picture(A + '.gif', { method: 'HEAD' });
  await sleep(4400);
  assert.equal((await s.owner('/tracked')).body.items[0].openCount, 1, 'HEAD is not an open');
  // Off again: nothing counts.
  await s.turnOn({ track: false });
  assert.deepEqual(await s.picture(A + '.gif'), off);
  await s.turnOn({ track: true, bridge: false });
  assert.deepEqual(await s.picture(A + '.gif'), off, 'connected browsers off: the tracker is off');
  await sleep(4400);
  list = (await s.owner('/tracked')).body;
  assert.equal(list.on, false);
  assert.equal(list.items[0].openCount, 1);
  // What is on disk: no address, no User-Agent.
  const disk = JSON.stringify(s.store());
  for (const bad of ['127.0.0.1', '::1', 'GoogleImageProxy', 'Mozilla', 'ggpht']) assert.ok(!disk.includes(bad), bad);
  // The token is not in the log.
  assert.ok(!s.logs().includes(A), 'no token in the log');
});

test('the browser\'s routes: a connected browser only, off answers track_off, and every body is checked', { timeout: 90_000 }, async t => {
  const s = await boot(t);
  const routes = [['/bridge/track', sent()], ['/bridge/track-seen', { tokens: [A] }], ['/bridge/track-status', undefined], ['/bridge/track-events?after=0', undefined]];
  for (const [p, body] of routes) assert.equal((await s.ext(null, p, body)).status, 404, 'connected browsers off: no such route ' + p);
  await s.turnOn({ bridge: true });
  const { token } = await s.pair();
  for (const [p, body] of routes) {
    assert.equal((await s.ext(null, p, body)).status, 401, p);
    assert.equal((await s.owner(p, body)).status, 401, 'the sign-in cookie is not a browser ' + p);
    assert.equal((await s.ext(s.cliToken(), p, body)).status, 403, 'a script\'s token is not a browser ' + p);
    assert.equal((await s.ext(token, p, body, { origin: 'https://mail.google.com' })).status, 403, 'a web page may not call ' + p);
    assert.equal((await s.ext('pbt_' + 'x'.repeat(43), p, body)).status, 401, p);
  }
  // Tracker off.
  for (const [p, body] of routes.filter(([p]) => !p.includes('status'))) {
    const r = await s.ext(token, p, body);
    assert.deepEqual([r.status, r.body.code], [404, 'track_off'], p); assert.equal(r.cache, 'private, no-store');
  }
  let r = await s.ext(token, '/bridge/track-status');
  assert.deepEqual([r.status, r.body], [200, { ok: true, on: false, why: 'off' }]);
  // On, but no address to put in a picture.
  await s.turnOn({ track: true });
  assert.deepEqual((await s.ext(token, '/bridge/track-status')).body, { ok: true, on: false, why: 'no_address' });
  // The address: an https origin with no path, or empty.
  for (const bad of ['http://track.example.com', 'https://track.example.com/o', 'https://u:p@track.example.com', 'track.example.com', 'https://track.example.com?x=1', 5]) {
    r = await s.owner('/settings', { trackBase: bad }); assert.deepEqual([r.status, r.body.code], [400, 'bad_track_base'], String(bad));
  }
  assert.equal((await s.turnOn({ trackBase: 'https://Track.Example.com/' })).trackBase, BASE);
  r = await s.ext(token, '/bridge/track-status?account=owner@example.com');
  assert.deepEqual(r.body, { ok: true, on: true, base: BASE, seq: 0, threads: {} });
  // /api/me says so
  assert.equal((await s.owner('/me')).body.features.track, true);

  // register: { token, account, subject, to, thread?, state } and nothing else
  const reg = body => s.ext(token, '/bridge/track', body);
  for (const bad of [{}, sent('short'), sent(A, { state: 'opened' }), sent(A, { body: 'the email' }), sent(A, { to: 'dana@client.com' }), sent(A, { thread: 'NOPE' }),
    sent(A, { account: 5 }), sent(A, { subject: 7 }), sent(A, { to: Array(101).fill('a@b.co') }), [A]]) {
    r = await reg(bad); assert.deepEqual([r.status, r.body.code], [400, 'bad_track'], JSON.stringify(bad).slice(0, 80));
  }
  r = await s.raw('POST', '/bridge/track', 'token=' + A, { authorization: 'Bearer ' + token, origin: EXT, 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(r.status, 415);
  r = await reg(sent(A, { state: 'draft', thread: TH }));
  assert.equal(r.status, 201); assert.deepEqual(Object.keys(r.body).sort(), ['id', 'ok', 'state']); assert.equal(r.body.state, 'draft');
  const id = r.body.id;
  r = await reg(sent(A));
  assert.deepEqual([r.status, r.body], [201, { ok: true, id, state: 'sent' }]);
  // seen: { tokens (1 to 50), thread?, account? }
  const seen = body => s.ext(token, '/bridge/track-seen', body);
  for (const bad of [{}, { tokens: [] }, { tokens: A }, { tokens: ['bad'] }, { tokens: Array(51).fill(A) }, { tokens: [A], thread: 'x' }, { tokens: [A], extra: 1 }]) {
    r = await seen(bad); assert.deepEqual([r.status, r.body.code], [400, 'bad_seen'], JSON.stringify(bad).slice(0, 80));
  }
  assert.deepEqual((await seen({ tokens: [A, UNKNOWN], thread: TH, account: 'owner@example.com' })).body, { ok: true, seen: 1 });
  // events
  r = await s.ext(token, '/bridge/track-events?after=abc');
  assert.deepEqual(r.body, { ok: true, seq: 0, events: [] });
  // status lists the conversation for that mailbox only
  assert.deepEqual(Object.keys((await s.ext(token, '/bridge/track-status?account=OWNER@example.com')).body.threads), [TH]);
  assert.deepEqual((await s.ext(token, '/bridge/track-status?account=other@example.com')).body.threads, {});
  // The record: the browser and the state, never the subject, a recipient or the token.
  const rows = s.audit().filter(l => l.event === 'track');
  assert.deepEqual(rows.map(l => l.state), ['draft', 'sent']);
  for (const l of rows) assert.doesNotMatch(JSON.stringify(l), new RegExp(`${A}|Quote|dana|client\\.com`));
});

test('opens: an event the browser reads, the poll\'s track number, an early answer, and the owner\'s own view taking an open back', { timeout: 90_000 }, async t => {
  const s = await ready(t);
  // the poll says 0 before anything
  let p = await s.ext(s.token, '/bridge/poll?wait=0');
  assert.equal(p.body.track, 0);
  assert.equal((await s.reg(sent(A, { thread: TH }))).status, 201);
  // A waiting poll is answered once the open is real, long before its 20 s.
  const t0 = Date.now();
  const waiting = s.ext(s.token, '/bridge/poll?wait=20');
  await sleep(300);
  await s.picture(A + '.gif');
  p = await waiting;
  const took = Date.now() - t0;
  assert.equal(p.status, 200); assert.deepEqual(p.body.msgs, []); assert.equal(p.body.track, 1);
  assert.ok(took > 3500 && took < 9000, `answered after ${took} ms`);
  let ev = (await s.ext(s.token, '/bridge/track-events?after=0')).body;
  assert.equal(ev.seq, 1);
  assert.deepEqual({ ...ev.events[0], at: 'x' }, { seq: 1, id: ev.events[0].id, at: 'x', n: 1, subject: 'Quote for the gate', to: 'Dana Ruiz', more: 1, thread: TH, mailbox: 'owner@example.com', via: 'gmail' });
  assert.deepEqual((await s.ext(s.token, '/bridge/track-events?after=1')).body.events, []);
  // A poll that says it has an older number is answered at once.
  const t1 = Date.now();
  p = await s.ext(s.token, '/bridge/poll?wait=20&track=0');
  assert.ok(Date.now() - t1 < 2000); assert.equal(p.body.track, 1);
  // status: the conversation and its opens
  let st = (await s.ext(s.token, '/bridge/track-status?account=owner@example.com')).body;
  assert.equal(st.seq, 1); assert.equal(st.threads[TH].opens, 1);
  // The owner's Chrome shows the picture within 4 s of a load: that load was the owner's, no event.
  await sleep(3100);
  await s.picture(A + '.gif');
  await sleep(500);
  assert.equal((await s.ext(s.token, '/bridge/track-seen', { tokens: [A], account: 'owner@example.com' })).body.seen, 1);
  await sleep(4200);
  ev = (await s.ext(s.token, '/bridge/track-events?after=0')).body;
  assert.equal(ev.seq, 1, 'no new event');
  st = (await s.ext(s.token, '/bridge/track-status?account=owner@example.com')).body;
  assert.equal(st.threads[TH].opens, 0, 'the first open was within 15 s of the owner\'s view too, so it went');
  // and for the next minute the picture is the owner's
  await s.picture(A + '.gif');
  await sleep(4300);
  assert.equal((await s.ext(s.token, '/bridge/track-events?after=0')).body.seq, 1);
});

test('the owner\'s list: signed in only, filters, and delete', { timeout: 90_000 }, async t => {
  const s = await ready(t);
  await s.reg(sent(A)); await s.reg(sent(B)); await s.reg(sent(tok(3), { state: 'draft' }));
  assert.equal((await s.raw('GET', '/tracked')).status, 401);
  assert.equal((await s.ext(s.token, '/tracked')).status, 401, 'a browser\'s token is not the owner');
  let r = await s.owner('/tracked');
  assert.equal(r.status, 200); assert.equal(r.cache, 'private, no-store');
  assert.deepEqual([r.body.on, r.body.base, r.body.clean], [true, BASE, true]);
  assert.deepEqual(r.body.counts, { all: 2, opened: 0, unopened: 2 });
  for (const e of r.body.items) { assert.equal(e.token, undefined); assert.equal(e.device, undefined); assert.equal(e.subject, 'Quote for the gate'); }
  assert.equal((await s.watcher('/tracked')).status, 200, 'the CLI token may read it');
  await s.picture(B + '.gif'); await sleep(4300);
  assert.equal((await s.owner('/tracked?filter=opened')).body.items.length, 1);
  assert.equal((await s.owner('/tracked?filter=unopened')).body.items.length, 1);
  const id = (await s.owner('/tracked?filter=opened')).body.items[0].id;
  assert.equal((await s.raw('POST', `/tracked/${id}/delete`, {})).status, 401);
  assert.equal((await s.owner(`/tracked/${id}/delete`, {}, { origin: 'https://evil.example' })).status, 403);
  r = await s.owner(`/tracked/${id}/delete`, {});
  assert.deepEqual([r.status, r.body], [200, { ok: true }]);
  assert.deepEqual((await s.owner(`/tracked/${id}/delete`, {})).body.code, 'not_found');
  assert.deepEqual((await s.owner('/tracked')).body.counts, { all: 1, opened: 0, unopened: 1 });
});

test('the mail watcher: clean copies and conversations to watch go out with its settings, and its report comes back', { timeout: 90_000 }, async t => {
  const s = await ready(t);
  await s.turnOn({ inbox: true });
  await s.reg(sent(A, { thread: TH })); await s.reg(sent(B)); await s.reg(sent(tok(3), { account: 'other@example.com', thread: TH2 }));
  // no watcher has said which mailbox it reads: nothing for it
  let w = (await s.watcher('/inbox/watch')).body;
  assert.equal(w.trackRequests, undefined);
  assert.equal((await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: profile() })).status, 200);
  w = (await s.watcher('/inbox/watch')).body;
  assert.equal(w.trackBase, BASE + '/o/');
  assert.deepEqual(w.trackRequests.map(r => r.token), [A, B], 'that mailbox\'s only');
  assert.deepEqual(w.trackThreads, [TH]);
  // another mailbox's watcher gets nothing
  await s.watcher('/inbox/seen', { source: 'other-watch', profile: profile({ mailbox: 'nobody@example.com' }) });
  const other = (await s.watcher('/inbox/watch?source=other-watch')).body;
  assert.deepEqual(other.trackRequests, []); assert.deepEqual(other.trackThreads, []);
  // the report: A cleaned, B failed, a reply in TH
  const later = new Date(Date.now() + 60_000).toISOString();
  const report = profile({ status: { tracks: [{ token: A, at: later, ok: true, thread: TH, message: MSG, why: '' }, { token: B, at: later, ok: false, thread: '', message: '', why: 'no write access' }, { token: UNKNOWN, ok: true }],
    trackReplies: [{ thread: TH, at: later }, { thread: 'bad', at: later }] } });
  assert.equal((await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: report })).status, 200);
  assert.equal((await s.watcher('/inbox/seen', { source: 'inbox-monitor', profile: report })).status, 200, 'twice changes nothing');
  const items = (await s.owner('/tracked')).body.items, a = items.find(e => e.thread === TH), b = items.find(e => e.clean?.why === 'no write access');
  assert.deepEqual([a.clean.ok, a.message, Boolean(a.repliedAt)], [true, MSG, true]);
  assert.equal(b.clean.ok, false);
  w = (await s.watcher('/inbox/watch')).body;
  assert.deepEqual(w.trackRequests, [], 'both answered');
  assert.deepEqual(w.trackThreads, [], 'the reply came');
  // after the reply, an open is quiet: counted, no event
  await s.picture(A + '.gif'); await sleep(4300);
  assert.equal((await s.ext(s.token, '/bridge/track-events?after=0')).body.seq, 0);
  assert.equal((await s.owner('/tracked')).body.items.find(e => e.thread === TH).openCount, 1);
  // Clean copies off: no requests, but replies are still watched; tracker off: nothing at all
  await s.reg(sent(tok(4), { thread: '19b2c3d4e5f6cccc' }));
  await s.turnOn({ trackClean: false });
  w = (await s.watcher('/inbox/watch')).body;
  assert.deepEqual(w.trackRequests, []); assert.deepEqual(w.trackThreads, ['19b2c3d4e5f6cccc']);
  await s.turnOn({ track: false });
  w = (await s.watcher('/inbox/watch')).body;
  assert.equal(w.trackBase, undefined); assert.equal(w.trackRequests, undefined); assert.equal(w.trackThreads, undefined);
});
