// Track emails I send: the store (track.mjs) with an injected clock. Every rule of what counts as an open, the pending
// window and the owner's own views, quiet after a reply, events that survive a restart, the conversation summary, the
// owner's list, the mail watcher's hand-off (clean copies and replies) and pruning.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TrackStore, TRACK, viaFrom, recipients } from '../track.mjs';

const T0 = Date.parse('2026-12-18T15:00:00Z');
const tok = n => ('tok' + String(n)).padEnd(22, 'x').slice(0, 22); // 22 base64url characters
const A = tok(1), B = tok(2), C = tok(3);
const TH = '19b2c3d4e5f60718', TH2 = '19b2c3d4e5f60719', MSG = '19b2c3d4e5f6aaaa';
const GMAIL_UA = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'track-')), file = path.join(dir, 'track.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { t: T0 };
  const make = () => new TrackStore(file, { now: () => clock.t, log: () => {} });
  return { file, clock, make, s: make(), disk: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}
const sendOne = (s, token = A, extra = {}) => s.register({ token, mailbox: 'Owner@Example.com', subject: 'Quote for the gate', to: [{ name: 'Dana Ruiz', address: 'Dana@Client.com' }, 'ops@client.com'], state: 'sent', device: 'dev1', ...extra });
// a counted open that has become real
function open(s, clock, token = A, ua = GMAIL_UA) {
  const counted = s.hit(token, { ua });
  clock.t += TRACK.pendingMs;
  const ev = s.settle();
  return { counted, ev };
}

test('which mail program, from the User-Agent', () => {
  assert.equal(viaFrom(GMAIL_UA), 'gmail');
  assert.equal(viaFrom('Mozilla/5.0'), 'apple');
  assert.equal(viaFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'), 'apple');
  assert.equal(viaFrom('Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0.17126; Pro)'), 'outlook');
  assert.equal(viaFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'), 'other');
  assert.equal(viaFrom(undefined), 'other');
  assert.deepEqual(recipients(['A@B.com', { name: ' Ann\nLee ', address: 'a@b.com' }, 'not an address', { address: 'c@d.org' }]),
    [{ name: '', address: 'a@b.com' }, { name: '', address: 'c@d.org' }], 'lowercased, one each, bad ones dropped');
  assert.equal(recipients(Array.from({ length: 30 }, (_, i) => `p${i}@x.com`)).length, TRACK.recipients);
});

test('register: validated, idempotent on the token, sent once, unsent puts it back', t => {
  const { s, clock, disk } = setup(t);
  for (const bad of [undefined, '', 'short', tok(1) + 'y', 'a'.repeat(21) + '!']) assert.throws(() => s.register({ token: bad, state: 'sent' }), e => e.status === 400, String(bad));
  assert.throws(() => s.register({ token: A, state: 'opened' }), e => e.status === 400);
  const d = s.register({ token: A, mailbox: 'Owner@Example.com', subject: 'x'.repeat(300), to: [], state: 'draft', device: 'dev1' });
  assert.equal(d.state, 'draft'); assert.equal(d.sentAt, null); assert.equal(d.subject.length, TRACK.subject); assert.equal(d.mailbox, 'owner@example.com');
  assert.equal(d.token, undefined, 'the view has no token'); assert.equal(d.device, undefined, 'nor the device');
  clock.t += 5000;
  const e = sendOne(s);
  assert.equal(e.id, d.id, 'same token, same entry');
  assert.equal(e.state, 'sent'); assert.equal(e.sentAt, '2026-12-18T15:00:05.000Z');
  assert.equal(e.subject, 'Quote for the gate');
  assert.deepEqual(e.to, [{ name: 'Dana Ruiz', address: 'dana@client.com' }, { name: '', address: 'ops@client.com' }]);
  clock.t += 60_000;
  assert.equal(sendOne(s).sentAt, '2026-12-18T15:00:05.000Z', 'sentAt is set the first time only');
  assert.equal(s.register({ token: A, state: 'draft' }).state, 'sent', 'a late draft call does not unsend');
  assert.equal(s.entries.length, 1);
  // an open, then Undo Send: back to a draft with no opens
  clock.t += 60_000; open(s, clock);
  assert.equal(s.list().items[0].openCount, 1);
  const u = s.register({ token: A, state: 'unsent' });
  assert.deepEqual([u.state, u.sentAt, u.openCount, u.opens, u.firstOpenAt, u.lastOpenAt], ['draft', null, 0, [], null, null]);
  assert.deepEqual(s.list().items, [], 'a draft is not on the list');
  clock.t += 1000;
  assert.equal(sendOne(s).sentAt, new Date(clock.t).toISOString(), 'sent again: from then');
  // on disk: no IP, no User-Agent
  const raw = JSON.stringify(disk());
  assert.ok(!raw.includes('GoogleImageProxy') && !raw.includes('Mozilla'), 'no User-Agent kept');
  assert.equal(disk().entries[0].token, A, 'the token is on disk (it is how a picture is found)');
  // thread binds once, given later
  assert.equal(s.register({ token: A, state: 'sent', thread: TH }).thread, TH);
  assert.equal(s.register({ token: A, state: 'sent', thread: TH2 }).thread, TH, 'a bound thread stays');
  assert.equal(s.register({ token: B, state: 'sent', thread: 'NOT-HEX' }).thread, '');
});

test('hit: what is not counted', t => {
  const { s, clock } = setup(t);
  assert.equal(s.hit(A, { ua: GMAIL_UA }), false, 'an unknown token');
  assert.equal(s.hit('nope', {}), false);
  // a draft: its compose window's load in the first 10 s is ignored
  s.register({ token: A, mailbox: 'owner@example.com', state: 'draft' });
  clock.t += TRACK.draftGraceMs - 1;
  assert.equal(s.hit(A, { ua: GMAIL_UA }), false);
  assert.equal(s.entries[0].state, 'draft');
  // sent: the first 10 s are the owner's
  sendOne(s, B);
  clock.t += TRACK.sentGraceMs - 1;
  assert.equal(s.hit(B, { ua: GMAIL_UA }), false, 'just after sending');
  clock.t += 1;
  assert.equal(s.hit(B, { ua: GMAIL_UA }), true, 'from 10 s on, it counts');
  clock.t += TRACK.repeatMs - 1;
  assert.equal(s.hit(B, { ua: GMAIL_UA }), false, 'within 3 s of the previous open (still pending)');
  clock.t += TRACK.pendingMs; s.settle();
  assert.equal(s.list().items.find(e => e.subject).openCount, 1);
  clock.t += TRACK.repeatMs - TRACK.pendingMs + 1; // 3 s after the settled open's time
  assert.equal(s.hit(B, { ua: GMAIL_UA }), true, '3 s after the previous open counts again');
  // a self-view window
  sendOne(s, C); clock.t += TRACK.sentGraceMs;
  assert.equal(s.seen([C], { mailbox: 'owner@example.com' }), 1);
  clock.t += TRACK.selfViewMs - 1;
  assert.equal(s.hit(C, { ua: GMAIL_UA }), false, 'inside the self-view window');
  clock.t += 1;
  assert.equal(s.hit(C, { ua: GMAIL_UA }), true, 'after it');
});

test('hit: a draft loaded well after it was made becomes sent, and that load counts', t => {
  const { s, clock } = setup(t);
  s.register({ token: A, mailbox: 'owner@example.com', to: ['x@y.com'], state: 'draft' });
  clock.t += TRACK.draftGraceMs;
  assert.equal(s.hit(A, { ua: 'Mozilla/5.0' }), true);
  assert.equal(s.entries[0].state, 'sent');
  assert.equal(s.entries[0].sentAt, '2026-12-18T15:00:10.000Z');
  clock.t += TRACK.pendingMs;
  const ev = s.settle();
  assert.equal(ev.length, 1); assert.equal(ev[0].via, 'apple');
  // after Undo Send (sentAt cleared) the same rule applies: a later load means it went after all
  clock.t += 60_000;
  s.register({ token: A, state: 'unsent' });
  assert.equal(s.hit(A, { ua: GMAIL_UA }), true);
  assert.equal(s.entries[0].state, 'sent');
});

test('pending, settle and seen: the owner\'s own view inside 4 s takes the open back', t => {
  const { s, clock, disk } = setup(t);
  sendOne(s, A, { thread: TH }); clock.t += TRACK.sentGraceMs;
  assert.equal(s.hit(A, { ua: GMAIL_UA }), true);
  clock.t += TRACK.pendingMs - 1;
  assert.deepEqual(s.settle(), [], 'still pending');
  assert.equal(s.list().items[0].openCount, 0, 'a pending open is not shown');
  assert.equal(s.seen([A, B, 'bad'], { thread: TH, mailbox: 'owner@example.com' }), 1, 'only known tokens are counted');
  clock.t += 10;
  assert.deepEqual(s.settle(), [], 'taken back: no event');
  assert.equal(s.list().items[0].openCount, 0);
  assert.equal(s.events(0).events.length, 0);
  assert.equal(disk().seq, 0);
  // a settled open inside 15 s is taken back too, with its event, and the counters are fixed
  clock.t += TRACK.selfViewMs;
  const { counted, ev } = open(s, clock);
  assert.equal(counted, true); assert.equal(ev.length, 1);
  assert.deepEqual(ev[0], { seq: 1, id: s.entries[0].id, at: ev[0].at, n: 1, subject: 'Quote for the gate', to: 'Dana Ruiz', more: 1, thread: TH, mailbox: 'owner@example.com', via: 'gmail' });
  assert.equal(s.list().items[0].openCount, 1);
  clock.t += 2000;
  s.seen([A], { mailbox: 'owner@example.com' });
  const e = s.list().items[0];
  assert.deepEqual([e.openCount, e.opens.length, e.firstOpenAt, e.lastOpenAt], [0, 0, null, null]);
  assert.deepEqual(s.events(0), { seq: 1, events: [] }, 'the event goes; seq does not move back');
  // an open older than 15 s stays
  clock.t += TRACK.selfViewMs;
  open(s, clock);
  clock.t += TRACK.seenBackMs + 1;
  s.seen([A], {});
  assert.equal(s.list().items[0].openCount, 1);
  // another mailbox's view says nothing about this one
  assert.equal(s.seen([A], { mailbox: 'someone@else.com' }), 0);
});

test('seen binds the thread when the entry has none', t => {
  const { s } = setup(t);
  sendOne(s);
  s.seen([A], { thread: TH });
  assert.equal(s.list().items[0].thread, TH);
  s.seen([A], { thread: TH2 });
  assert.equal(s.list().items[0].thread, TH);
});

test('after a reply, opens are quiet: counted, no event', t => {
  const { s, clock } = setup(t);
  sendOne(s, A, { thread: TH }); clock.t += TRACK.sentGraceMs;
  open(s, clock);
  clock.t += 60_000;
  assert.equal(s.replied(TH, clock.t), 1);
  assert.equal(s.replied(TH, clock.t + 1000), 0, 'once');
  clock.t += 60_000;
  const { counted, ev } = open(s, clock);
  assert.equal(counted, true); assert.deepEqual(ev, []);
  const e = s.list().items[0];
  assert.equal(e.openCount, 2); assert.equal(e.opens[1].quiet, true); assert.ok(e.repliedAt);
  assert.equal(s.events(0).events.length, 1);
});

test('events: seq only grows and survives a reload; at most 50 a page, 200 kept', t => {
  const { s, clock, make } = setup(t);
  sendOne(s); clock.t += TRACK.sentGraceMs;
  for (let i = 0; i < 3; i++) { open(s, clock); clock.t += TRACK.repeatMs; }
  assert.equal(s.events(0).seq, 3);
  assert.deepEqual(s.events(1).events.map(e => [e.seq, e.n]), [[2, 2], [3, 3]]);
  const again = make();
  assert.equal(again.events(0).seq, 3);
  assert.equal(again.events(2).events.length, 1);
  // a pending open is lost across a restart, which is fine; the next open goes on from seq 3
  clock.t += TRACK.repeatMs; open(again, clock);
  assert.equal(again.events(0).seq, 4);
  for (let i = 0; i < 250; i++) { clock.t += TRACK.repeatMs; open(again, clock); }
  const all = again.events(0);
  assert.equal(all.seq, 254); assert.equal(all.events.length, TRACK.eventsPage);
  assert.equal(all.events[0].seq, 254 - TRACK.events + 1, 'the last 200 are kept');
  assert.equal(again.list().items[0].opens.length, TRACK.opens, 'opens: the newest 200');
  assert.equal(again.list().items[0].openCount, 254);
  // remove() takes an entry's events with it, seq stays
  again.remove(again.entries[0].id);
  assert.deepEqual(make().events(0), { seq: 254, events: [] });
});

test('threads: sent ones with a conversation, for one mailbox', t => {
  const { s, clock } = setup(t);
  sendOne(s, A, { thread: TH }); clock.t += 1000;
  sendOne(s, B, { thread: TH }); clock.t += 1000;
  sendOne(s, C, { thread: TH2, mailbox: 'other@example.com' });
  s.register({ token: tok(4), mailbox: 'owner@example.com', thread: '19b2c3d4e5f6ffff', state: 'draft' });
  s.register({ token: tok(5), mailbox: 'owner@example.com', state: 'sent' }); // no thread
  clock.t += TRACK.sentGraceMs;
  open(s, clock, A); clock.t += 5000; open(s, clock, B); clock.t += 5000; open(s, clock, B);
  const th = s.threads('Owner@Example.com');
  assert.deepEqual(Object.keys(th), [TH]);
  const b = s.entries.find(e => e.token === B);
  assert.deepEqual(th[TH], { id: b.id, opens: 3, last: b.lastOpenAt, sentAt: b.sentAt }, 'the newest email, every one\'s opens');
  assert.deepEqual(Object.keys(s.threads('other@example.com')), [TH2]);
});

test('list: sent only, newest first, filters and counts', t => {
  const { s, clock } = setup(t);
  sendOne(s, A); clock.t += 1000; sendOne(s, B); clock.t += 1000; sendOne(s, C);
  s.register({ token: tok(4), state: 'draft' });
  clock.t += TRACK.sentGraceMs; open(s, clock, B);
  const all = s.list();
  assert.deepEqual(all.counts, { all: 3, opened: 1, unopened: 2 });
  assert.deepEqual(all.items.map(e => e.openCount), [0, 1, 0]);
  assert.equal(all.items[0].id, s.entries.find(e => e.token === C).id, 'newest first');
  assert.equal(s.list({ filter: 'opened' }).items.length, 1);
  assert.equal(s.list({ filter: 'unopened' }).items.length, 2);
  assert.equal(s.list({ filter: 'weird' }).items.length, 3);
  assert.equal(s.list({ filter: 'opened' }).counts.all, 3, 'counts are for everything');
  for (const e of all.items) { assert.equal(e.token, undefined); assert.equal(e.device, undefined); }
  assert.equal(s.remove('000000000000'), false);
  assert.equal(s.remove(all.items[0].id), true);
  assert.equal(s.list().counts.all, 2);
});

test('clean copies: pending for a day, at most 20, done once, given up after 24 h', t => {
  const { s, clock } = setup(t);
  sendOne(s, A); clock.t += 1000; sendOne(s, B); sendOne(s, C, { mailbox: 'other@example.com' });
  s.register({ token: tok(4), mailbox: 'owner@example.com', state: 'draft' });
  assert.deepEqual(s.cleanPending('owner@example.com'), [{ token: A, at: '2026-12-18T15:00:00.000Z' }, { token: B, at: '2026-12-18T15:00:01.000Z' }]);
  assert.deepEqual(s.cleanPending('other@example.com').map(r => r.token), [C]);
  assert.equal(s.cleanDone('unknown', { ok: true }), false);
  assert.equal(s.cleanDone(A, { ok: false, why: 'no write access', at: '2026-12-18T15:01:00Z' }), true);
  assert.deepEqual(s.entries.find(e => e.token === A).clean, { at: '2026-12-18T15:01:00.000Z', ok: false, why: 'no write access' });
  assert.equal(s.cleanDone(A, { ok: false, why: 'again' }), false, 'a second failure changes nothing');
  assert.equal(s.cleanDone(B, { ok: true, thread: TH, message: MSG, at: '2026-12-18T15:01:00Z' }), true);
  const b = s.entries.find(e => e.token === B);
  assert.deepEqual([b.clean.ok, b.thread, b.message], [true, TH, MSG]);
  assert.equal(s.cleanDone(B, { ok: true, thread: TH2 }), false, 'idempotent');
  assert.equal(s.cleanDone(A, { ok: true }), true, 'a success replaces a failure');
  assert.deepEqual(s.cleanPending('owner@example.com'), []);
  // at most 20, oldest first
  for (let i = 10; i < 40; i++) { clock.t += 1; sendOne(s, tok(i)); }
  const p = s.cleanPending('owner@example.com');
  assert.equal(p.length, TRACK.cleanMax); assert.equal(p[0].token, tok(10));
  // after a day: given up
  clock.t += TRACK.cleanMs;
  assert.deepEqual(s.cleanPending('owner@example.com'), []);
  assert.deepEqual(s.entries.find(e => e.token === tok(10)).clean.why, 'not found');
  assert.equal(s.entries.find(e => e.token === C).clean.ok, false, 'every mailbox\'s are given up');
});

test('replies: which conversations to watch, and replied() quiets only earlier emails', t => {
  const { s, clock } = setup(t);
  sendOne(s, A, { thread: TH }); clock.t += 1000;
  sendOne(s, B, { thread: TH2 });
  sendOne(s, C); // no thread
  sendOne(s, tok(4), { thread: '19b2c3d4e5f6bbbb', mailbox: 'other@example.com' });
  assert.deepEqual(s.replyWatch('owner@example.com'), [TH2, TH], 'newest first');
  // the reply came before B was sent: only A
  assert.equal(s.replied(TH2, T0 + 500), 0);
  assert.equal(s.replied(TH, T0 + 500), 1);
  assert.deepEqual(s.replyWatch('owner@example.com'), [TH2]);
  assert.equal(s.replied('bad', T0 + 5000), 0);
  assert.equal(s.replied(TH2, T0 + 5000, { mailbox: 'other@example.com' }), 0, 'kept to the mailbox when one is named');
  // 30 days on, nothing to watch
  clock.t += TRACK.replyMs;
  assert.deepEqual(s.replyWatch('owner@example.com'), []);
  // at most 200
  for (let i = 0; i < 210; i++) { clock.t += 1; sendOne(s, tok(100 + i), { thread: '19b2c3d4e5f7' + i.toString(16).padStart(4, '0') }); }
  assert.equal(s.replyWatch('owner@example.com').length, TRACK.replyMax);
});

test('pruning: drafts after 7 days, everything after 400, at most 5000', t => {
  const { s, clock, make, disk } = setup(t);
  s.register({ token: A, state: 'draft' });
  sendOne(s, B);
  clock.t += TRACK.draftKeepMs;
  assert.equal(make().entries.length, 1, 'the draft goes on the next load');
  sendOne(s, C); // a new entry prunes too
  assert.deepEqual(s.entries.map(e => e.token), [B, C]);
  clock.t += TRACK.keepMs - TRACK.draftKeepMs;
  const later = make();
  assert.deepEqual(later.entries.map(e => e.token), [C]);
  assert.deepEqual(disk().entries.map(e => e.token), [C]);
  // the cap keeps the newest
  const many = { version: 1, seq: 0, events: [], entries: Array.from({ length: TRACK.entries + 5 }, (_, i) => ({ id: i.toString(16).padStart(12, '0'), token: ('k' + i).padEnd(22, 'z'), state: 'sent', createdAt: new Date(clock.t - 1000_000 + i).toISOString(), sentAt: new Date(clock.t - 1000_000 + i).toISOString(), to: [], opens: [] })) };
  fs.writeFileSync(s.file, JSON.stringify(many));
  const capped = make();
  assert.equal(capped.entries.length, TRACK.entries);
  assert.equal(capped.entries[0].token, ('k5').padEnd(22, 'z'));
});

test('a file that does not parse is set aside, and the store starts empty', t => {
  const { file, make } = setup(t);
  fs.writeFileSync(file, '{ not json');
  const s = make();
  assert.equal(s.entries.length, 0);
  assert.ok(fs.readdirSync(path.dirname(file)).some(n => n.startsWith('track.json.corrupt-')));
});
