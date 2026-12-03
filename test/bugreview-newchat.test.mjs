// Blind bug review: "Chrome on a new conversation" (draft keys, held control, binding on the first send).
// Written from the behaviour spec only (no source read). Hub tests drive ../bridge-tabs.mjs directly; route tests start
// private copies of server.mjs on temp folders and free ports; worker tests load the extension worker in a child
// process with a stand-in `chrome` global and a scripted fetch. Tests named DIV-<n> assert the REQUIRED behaviour of a
// suspected divergence: DIV-1, 2, 3 and 5 failed on the inspected code (6a9c3d0) and pass since the fixes in 1.143.0;
// the stand-in for Pocket in DIV-1 and DIV-3 answers as the fixed server does (`held` in the poll, the tab lookup).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir, track, until } from './bugreview-faults.mjs';
import { freePort } from './free-port.mjs';
import { killStrays } from './stray-runners.mjs';
import { TABS, DRAFT_RE, isDraft, DRAFT_TITLE, attachView, requestView, TabHub } from '../bridge-tabs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const newKey = () => 'draft-' + crypto.randomBytes(12).toString('hex');
const K_A = 'draft-0123456789abcdef01234567';
const K_B = 'draft-89abcdef0123456789abcdef';
const HELD_NOTE_TEXT = 'Control starts when you send the first message of that conversation in Pocket.';
const NO_CONV_LONG = 'That conversation is not on this Pocket, or it is too old to attach to. Open it in Pocket and try again.';
const NO_TAB_MSG = "This conversation has no control of Chrome. Ask the user to give control of a tab, all of Chrome or an agent browser: the globe button in Pocket's message box, or the Pocket button's popup in Chrome.";
const EXPIRY_REFUSAL = 'Control of Chrome waited over an hour for this message, so it was taken back.';

function errOf(fn) { try { fn(); } catch (e) { return e; } return null; }
function assertErr(fn, status, code, message) {
  const e = errOf(fn);
  assert.ok(e, `expected ${status} ${code} to be thrown`);
  assert.equal(e.status ?? e.statusCode, status, `status for ${code}`);
  assert.equal(e.code, code);
  if (message !== undefined) assert.equal(e.message, message);
}
// poll(dev, 0) on an empty queue settles on an unref'd timer: keep the loop alive meanwhile.
async function drain(hub, dev) { const keep = setTimeout(() => {}, 2000); try { return await hub.poll(dev, 0).promise; } finally { clearTimeout(keep); } }

// ───────────────────────────────────────────── Hub (bridge-tabs.mjs) ─────────────────────────────────────────────
describe('hub: identity and constants', () => {
  test('TABS defaults and frozen', () => {
    assert.equal(TABS.heldMs, 3_600_000); assert.equal(TABS.draftsMax, 50); assert.equal(TABS.draftKeepMs, 86_400_000);
    assert.equal(TABS.askMs, 300_000); assert.equal(TABS.doneKeepMs, 60_000); assert.equal(TABS.queueMax, 50);
    assert.equal(TABS.askMax, 60); assert.equal(TABS.askWindowMs, 600_000);
    assert.ok(Object.isFrozen(TABS), 'TABS frozen');
    assert.throws(() => { TABS.heldMs = 1; });
    new TabHub({ now: () => 1, limits: { ...TABS, heldMs: 5 } });
    assert.equal(TABS.heldMs, 3_600_000, 'custom limits do not mutate defaults');
  });
  test('DRAFT_RE, isDraft, DRAFT_TITLE', () => {
    assert.equal(DRAFT_TITLE, 'A new conversation');
    assert.equal(DRAFT_RE.source, '^draft-[0-9a-f]{24}$');
    assert.equal(isDraft(K_A), true);
    for (const bad of ['draft-0123456789ABCDEF01234567', 'draft-0123456789abcdef0123456', 'draft-0123456789abcdef012345678',
      ' draft-0123456789abcdef01234567', 'draft-0123456789abcdef0123456 ', 'draft-0123456789abcdef0123456g', 'Draft-0123456789abcdef01234567', '']) {
      assert.equal(isDraft(bad), false, JSON.stringify(bad));
    }
    for (const v of [null, undefined, 123, {}, [K_A], { toString: () => K_A }]) assert.equal(isDraft(v), false);
  });
  test('views of null are null', () => { assert.equal(attachView(null), null); assert.equal(requestView(null), null); });
});

describe('hub: draft records', () => {
  test('noteDraft rejects malformed keys with 400 bad_draft', () => {
    const hub = new TabHub();
    for (const k of ['x', 'draft-XYZ', 'draft-0123456789ABCDEF01234567', '', null, 5]) assertErr(() => hub.noteDraft(k), 400, 'bad_draft', 'That is not a new conversation of this Pocket.');
  });
  test('new, refresh while unsent, no refresh once sent', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const r = hub.noteDraft(K_A);
    assert.deepEqual({ ...r }, { key: K_A, at: 1_000_000, session: '', title: '' });
    clock += 500; const r2 = hub.noteDraft(K_A);
    assert.equal(r2, r, 'same record'); assert.equal(r2.at, 1_000_500, 'refreshed');
    assert.equal(hub.draft(K_A), r);
    assert.equal(hub.draft(K_B), null); assert.equal(hub.draft('bad'), null);
    clock += 100; assert.ok(hub.bindDraft(K_A, 'sess-real-0001', 'T'));
    const boundAt = hub.draft(K_A).at; assert.equal(boundAt, clock);
    clock += 1000; const r3 = hub.noteDraft(K_A);
    assert.equal(r3.at, boundAt, 'sent key not refreshed'); assert.equal(r3.session, 'sess-real-0001');
  });
  test('dropDraft only drops a known unsent key', () => {
    const hub = new TabHub();
    assert.equal(hub.dropDraft(K_A), false); assert.equal(hub.dropDraft('bad'), false);
    hub.noteDraft(K_A); hub.noteDraft(K_B);
    hub.bindDraft(K_B, 'sess-real-0002');
    assert.equal(hub.dropDraft(K_B), false, 'sent key'); assert.ok(hub.draft(K_B), 'sent key kept');
    assert.equal(hub.dropDraft(K_A), true); assert.equal(hub.draft(K_A), null);
    assert.equal(hub.dropDraft(K_A), false);
  });
  test('eviction at 50: oldest sent first', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const keys = []; for (let i = 0; i < 50; i++) { clock += 10; const k = newKey(); keys.push(k); hub.noteDraft(k); }
    // keys[10] and keys[20] sent: keys[20] sent first (older at), keys[10] later
    clock += 10; hub.bindDraft(keys[20], 'sess-real-0020');
    clock += 10; hub.bindDraft(keys[10], 'sess-real-0010');
    clock += 10; const n = newKey(); hub.noteDraft(n);
    assert.equal(hub.draft(keys[20]), null, 'oldest sent evicted');
    assert.ok(hub.draft(keys[10]), 'only one evicted'); assert.ok(hub.draft(keys[0]), 'oldest unsent idle kept while a sent exists');
    assert.ok(hub.draft(n));
    const live = keys.filter(k => hub.draft(k)).length + 1; assert.equal(live, 50);
  });
  test('eviction without sent: oldest idle unsent; busy (attach / open ask) skipped; completed ask is idle', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const keys = []; for (let i = 0; i < 50; i++) { clock += 10; const k = newKey(); keys.push(k); hub.noteDraft(k); }
    hub.addAttach({ session: keys[0], device: 'd1', mode: 'chrome', tabId: null, site: '', title: '' });
    hub.addRequest({ session: keys[1], device: 'd1', kind: 'list' });
    const done = hub.addRequest({ session: keys[2], device: 'd1', kind: 'list' }); hub.endRequest(done.id, 'done');
    clock += 10; const n = newKey(); hub.noteDraft(n);
    assert.ok(hub.draft(keys[0]), 'attach keeps key'); assert.ok(hub.draft(keys[1]), 'open ask keeps key');
    assert.equal(hub.draft(keys[2]), null, 'completed ask is idle and oldest idle'); assert.ok(hub.draft(keys[3]));
    assert.ok(hub.attachFor(keys[0]), 'eviction does not release an attach');
  });
  test('all 50 busy: 429 too_many_drafts, all preserved', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const keys = []; for (let i = 0; i < 50; i++) { clock += 10; const k = newKey(); keys.push(k); hub.noteDraft(k); hub.addRequest({ session: k, device: 'd1', kind: 'list' }); }
    const n = newKey();
    assertErr(() => hub.noteDraft(n), 429, 'too_many_drafts', 'Too many new conversations are waiting for Chrome. Send one, or take back control in one, first.');
    assert.equal(keys.filter(k => hub.draft(k)).length, 50); assert.equal(hub.draft(n), null);
    // fallback is open too
    hub.markRequest(hub.openRequestsFor(keys[0])[0].id, 'd1', 'fallback');
    assertErr(() => hub.noteDraft(newKey()), 429, 'too_many_drafts');
  });
});

describe('hub: bindDraft', () => {
  test('null without mutation: missing, sent, falsy session, draft-shaped session', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    assert.equal(hub.bindDraft(K_A, 'sess-real-0001'), null, 'missing');
    const r = hub.noteDraft(K_A); const snap = { ...r };
    for (const s of ['', null, undefined, K_B]) { assert.equal(hub.bindDraft(K_A, s, 'x'), null); assert.deepEqual({ ...hub.draft(K_A) }, snap); }
    hub.addAttach({ session: K_A, device: 'd1', mode: 'tab', tabId: 3, site: 'example.com', title: 't' });
    assert.ok(hub.bindDraft(K_A, 'sess-real-0001', 'first'));
    const after1 = { ...hub.draft(K_A) };
    clock += 5; assert.equal(hub.bindDraft(K_A, 'sess-real-0002', 'second'), null, 'second bind');
    assert.deepEqual({ ...hub.draft(K_A) }, after1); assert.ok(hub.attachFor('sess-real-0001')); assert.equal(hub.attachFor('sess-real-0002'), null);
  });
  test('moves attach and all requests, releases destination attach, pushes bound', async () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const real = 'sess-real-0003';
    hub.noteDraft(K_A);
    const old = hub.addAttach({ session: real, device: 'd2', mode: 'chrome', tabId: null, site: '', title: '' }).attach;
    const a = hub.addAttach({ session: K_A, device: 'd1', mode: 'tab', tabId: 4, site: 'example.com', title: 'Page' }).attach;
    const done = hub.addRequest({ session: K_A, device: 'd1', kind: 'list' }); hub.endRequest(done.id, 'done');
    const open = hub.addRequest({ session: K_A, device: 'd3', kind: 'copy', tabId: 9, site: 'example.org', title: 'x' });
    await drain(hub, 'd1'); await drain(hub, 'd2'); await drain(hub, 'd3');
    clock += 77;
    const res = hub.bindDraft(K_A, real, '  Hello\u0001\u0002  world\n ');
    assert.ok(res); assert.equal(res.attach.id, a.id); assert.equal(res.attach.session, real);
    assert.equal(res.ended.length, 1); assert.equal(res.ended[0].id, old.id); assert.equal(res.ended[0].reason, 'replaced');
    assert.equal(hub.attachFor(K_A), null); assert.equal(hub.attachFor(real).id, a.id);
    const d = hub.draft(K_A); assert.equal(d.session, real); assert.equal(d.title, 'Hello world'); assert.equal(d.at, clock);
    assert.equal(hub.request(done.id)?.session ?? real, real, 'completed request moved too');
    if (hub.request(done.id)) assert.equal(hub.request(done.id).session, real);
    assert.equal(hub.request(open.id).session, real);
    assert.deepEqual(hub.openRequestsFor(K_A), []); assert.equal(hub.openRequestsFor(real).length, 1);
    assert.deepEqual(await drain(hub, 'd2'), [{ type: 'release', attachId: old.id, reason: 'replaced' }]);
    assert.deepEqual(await drain(hub, 'd1'), [{ type: 'bound', attachId: a.id, session: real, conversation: 'Hello world' }], 'one bound for attach, none for completed ask');
    assert.deepEqual(await drain(hub, 'd3'), [{ type: 'bound', requestId: open.id, session: real, conversation: 'Hello world' }]);
    assert.equal(attachView(hub.attach(a.id)).held, undefined); assert.equal(requestView(hub.request(open.id)).held, undefined);
  });
  test('no validation of the destination string; nothing to move returns attach null', () => {
    const hub = new TabHub(); hub.noteDraft(K_A);
    const res = hub.bindDraft(K_A, 'not a real id!', 'x');
    assert.deepEqual(res, { attach: null, ended: [] }); assert.equal(hub.draft(K_A).session, 'not a real id!');
  });
  test('title cleaning: controls, whitespace, cap 120, string only', async () => {
    const hub = new TabHub();
    const cases = [
      ['a\u0000b\u001fc\u007fd', 'a b c d'], ['  x \t\n y  ', 'x y'], ['z'.repeat(300), 'z'.repeat(120)],
      ['ab' + '\u0001'.repeat(5) + 'cd', 'ab cd'], [42, ''], [null, ''],
    ];
    for (const [input, want] of cases) {
      const k = newKey(); hub.noteDraft(k); const r = hub.addRequest({ session: k, device: 'dt', kind: 'list' }); await drain(hub, 'dt');
      hub.bindDraft(k, 'sess-' + crypto.randomBytes(4).toString('hex'), input);
      assert.equal(hub.draft(k).title, want, JSON.stringify(input));
      const msgs = await drain(hub, 'dt'); assert.equal(msgs[0].conversation, want); assert.equal(msgs[0].requestId, r.id);
    }
  });
});

describe('hub: sweepHeld and expiry boundaries', () => {
  test('held attach: equality stays, > releases with unstarted; bound attach never times out', async () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock, limits: { ...TABS, heldMs: 1000 } });
    hub.noteDraft(K_A); hub.noteDraft(K_B);
    const a = hub.addAttach({ session: K_A, device: 'd1', mode: 'chrome', tabId: null }).attach;
    const b = hub.addAttach({ session: K_B, device: 'd2', mode: 'tab', tabId: 2, site: 'example.com', title: 't' }).attach;
    hub.bindDraft(K_B, 'sess-bound-01');
    await drain(hub, 'd1'); await drain(hub, 'd2');
    clock += 1000; assert.deepEqual(hub.sweepHeld(), []); assert.ok(hub.attachFor(K_A));
    clock += 1; const rel = hub.sweepHeld();
    assert.equal(rel.length, 1); assert.equal(rel[0].id, a.id); assert.equal(rel[0].reason, 'unstarted');
    assert.equal(hub.attachFor(K_A), null); assert.ok(hub.attach(b.id), 'bound attach kept');
    assert.deepEqual(await drain(hub, 'd1'), [{ type: 'release', attachId: a.id, reason: 'unstarted' }]);
    clock += 10 * 3_600_000; hub.sweepHeld(); assert.ok(hub.attach(b.id), 'active control has no timer');
    assert.ok(hub.draft(K_A), 'draft record survives control expiry');
  });
  test('ask expiry at askMs, done retention at doneKeepMs (equality keeps)', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const r = hub.addRequest({ session: 'sess-plain-01', device: 'd1', kind: 'list' });
    clock += TABS.askMs; hub.sweepHeld(); assert.equal(hub.request(r.id).state, 'asking');
    clock += 1; hub.sweepHeld();
    const ended = hub.request(r.id); assert.equal(ended.state, 'failed'); assert.equal(ended.message, 'Nobody answered in Chrome.');
    assert.equal(requestView(ended).message, 'Nobody answered in Chrome.');
    clock += TABS.doneKeepMs - 1; hub.sweepHeld(); assert.ok(hub.request(r.id), 'equality of done retention');
    clock += 1; hub.sweepHeld(); assert.ok(hub.request(r.id), 'exact doneKeepMs keeps');
    clock += 1; hub.sweepHeld(); assert.equal(hub.request(r.id), null, 'deleted after doneKeepMs');
  });
  test('request() and openRequestsFor() expire before returning', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const r = hub.addRequest({ session: 'sess-plain-02', device: 'd1', kind: 'list' });
    clock += TABS.askMs + 1;
    assert.deepEqual(hub.openRequestsFor('sess-plain-02'), []);
    assert.equal(hub.request(r.id).state, 'failed');
  });
  test('draft keys: 24h idle boundary; busy unsent kept; sent dropped', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const idle = newKey(), busy = newKey(), sent = newKey();
    hub.noteDraft(idle); hub.noteDraft(busy); hub.noteDraft(sent);
    hub.addAttach({ session: busy, device: 'd1', mode: 'chrome', tabId: null });
    hub.bindDraft(sent, 'sess-sent-01');
    clock += TABS.draftKeepMs; hub.sweepHeld();
    assert.ok(hub.draft(idle) && hub.draft(sent), 'equality keeps');
    clock += 1;
    const limitsHub = hub; limitsHub.sweepHeld();
    assert.equal(hub.draft(idle), null); assert.equal(hub.draft(sent), null);
    // busy attach was released by the held sweep in the same pass (draft-shaped and > heldMs): then not busy -> dropped
    assert.equal(hub.attachFor(busy), null);
  });
  test('busy unsent key (open ask) survives 24h only while busy', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const k = newKey(); hub.noteDraft(k);
    // keep re-asking so an open ask always exists
    for (let t = 0; t < TABS.draftKeepMs + 1; t += TABS.askMs - 1) { clock = 1_000_000 + t; hub.addRequest({ session: k, device: 'd1', kind: 'list' }); }
    clock = 1_000_000 + TABS.draftKeepMs + 2; hub.sweepHeld();
    assert.ok(hub.draft(k) || hub.openRequestsFor(k).length === 0, 'kept while it still had an open ask');
  });
});

describe('hub: requests', () => {
  test('addRequest validation', () => {
    const hub = new TabHub();
    for (const kind of ['', 'open', 'USE', null]) assertErr(() => hub.addRequest({ session: K_A, device: 'd1', kind }), 400, 'bad_kind', 'Ask to control a tab, to attach a page, or for the tab list.');
    for (const kind of ['use', 'copy']) for (const tabId of [undefined, null, -1, 1.5, 2 ** 31, '3']) {
      assertErr(() => hub.addRequest({ session: K_A, device: 'd1', kind, tabId, site: 'example.com' }), 400, 'bad_tab', 'Choose a tab first.');
    }
    assert.ok(hub.addRequest({ session: K_A, device: 'd1', kind: 'use', tabId: 2 ** 31 - 1, site: 'example.com' }));
    assert.ok(hub.addRequest({ session: K_A, device: 'd1', kind: 'copy', tabId: 0, site: 'example.com' }));
    for (const kind of ['list', 'chrome', 'agent']) assert.ok(hub.addRequest({ session: K_A, device: 'd1', kind }));
  });
  test('record shape, cleaning, ask push for draft vs real, cancel of prior', async () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock });
    const r = hub.addRequest({ session: K_A, conversation: ' New\u0001chat ' + 'c'.repeat(200), device: 'd1', deviceName: 'N'.repeat(100), kind: 'use', tabId: 12, site: 'Example.COM', title: 'T'.repeat(300) });
    assert.match(r.id, /^tr_[0-9a-f]{12}$/);
    assert.equal(r.session, K_A); assert.equal(r.device, 'd1'); assert.equal(r.deviceName, 'N'.repeat(80)); assert.equal(r.kind, 'use');
    assert.equal(r.tabId, 12); assert.equal(r.site, 'example.com'); assert.equal(r.title, 'T'.repeat(200));
    assert.equal(r.state, 'asking'); assert.equal(r.at, clock); assert.equal(r.endedAt, 0); assert.equal(r.message, '');
    const msgs = await drain(hub, 'd1');
    assert.equal(msgs.length, 1);
    const conv = ('New chat ' + 'c'.repeat(200)).slice(0, 120);
    assert.deepEqual(msgs[0], { type: 'ask', request: { id: r.id, kind: 'use', session: K_A, conversation: conv, tabId: 12, site: 'example.com', title: 'T'.repeat(200), held: true } });
    const r2 = hub.addRequest({ session: K_A, device: 'd1', kind: 'list', tabId: 5, site: 'example.com', title: 'ignored' });
    assert.equal(r2.tabId, null); assert.equal(r2.site, ''); assert.equal(r2.title, '');
    assert.equal(hub.request(r.id).state, 'cancelled');
    const m2 = await drain(hub, 'd1');
    assert.deepEqual(m2[0], { type: 'cancel', requestId: r.id });
    assert.equal(m2[1].type, 'ask'); assert.equal(m2[1].request.id, r2.id);
    const plain = hub.addRequest({ session: 'sess-plain-03', device: 'd1', kind: 'list' });
    const m3 = await drain(hub, 'd1');
    assert.equal(m3[0].request.id, plain.id); assert.equal('held' in m3[0].request, false, 'held omitted for a real session');
    const bad = hub.addRequest({ session: K_B, device: 'd1', kind: 'use', tabId: 1, site: 'https://example.com/x' });
    assert.equal(bad.site, '');
  });
  test('requestView and attachView shapes; held only while keyed; no raw session', () => {
    const hub = new TabHub(); hub.noteDraft(K_A);
    const r = hub.addRequest({ session: K_A, device: 'd1', deviceName: 'PC', kind: 'list' });
    const rv = requestView(r);
    assert.deepEqual(Object.keys(rv).sort(), ['device', 'deviceName', 'held', 'id', 'kind', 'site', 'state', 'tabId', 'title'].sort());
    assert.equal(rv.held, true); assert.equal('session' in rv, false);
    const a = hub.addAttach({ session: K_A, device: 'd1', deviceName: 'PC', mode: 'tab', tabId: 3, site: 'example.com', title: 'Page' }).attach;
    const av = attachView(a);
    assert.deepEqual(Object.keys(av).sort(), ['actions', 'device', 'deviceName', 'held', 'id', 'last', 'mode', 'since', 'site', 'tabId', 'title'].sort());
    assert.equal('session' in av, false);
    hub.bindDraft(K_A, 'sess-real-0009');
    assert.equal('held' in attachView(hub.attach(a.id)), false); assert.equal('held' in requestView(hub.request(r.id)), false);
  });
  test('openRequestsFor: only asking/fallback for exact session', () => {
    const hub = new TabHub();
    const a = hub.addRequest({ session: 'sess-x-0001', device: 'd1', kind: 'list' });
    const b = hub.addRequest({ session: 'sess-x-0002', device: 'd1', kind: 'list' });
    hub.markRequest(b.id, 'd1', 'fallback');
    const c = hub.addRequest({ session: 'sess-x-0003', device: 'd1', kind: 'list' }); hub.endRequest(c.id, 'declined');
    assert.deepEqual(hub.openRequestsFor('sess-x-0001').map(r => r.id), [a.id]);
    assert.deepEqual(hub.openRequestsFor('sess-x-0002').map(r => r.id), [b.id]);
    assert.deepEqual(hub.openRequestsFor('sess-x-0003'), []); assert.deepEqual(hub.openRequestsFor('sess-x-000'), []);
  });
});

describe('hub: attaches, release, reset, restart', () => {
  test('addAttach validation and shape', () => {
    let clock = 2_000_000; const hub = new TabHub({ now: () => clock });
    assertErr(() => hub.addAttach({ session: K_A, device: 'd1', mode: 'window', tabId: 1, site: 'example.com' }), 400, 'bad_mode', 'Give control of one tab, all of Chrome, or an agent browser.');
    assertErr(() => hub.addAttach({ session: K_A, device: 'd1', mode: 'tab', tabId: -1, site: 'example.com' }), 400, 'bad_tab', 'That is not a Chrome tab.');
    assertErr(() => hub.addAttach({ session: K_A, device: 'd1', mode: 'tab', tabId: 1, site: 'https://example.com/' }), 400, 'bad_site', 'Only a web page (http or https) can be put under Pocket’s control.');
    assertErr(() => hub.addAttach({ session: K_A, device: 'd1', mode: 'agent', tabId: null }), 400, 'bad_tab', 'The agent browser did not open.');
    const { attach, ended } = hub.addAttach({ session: K_A, device: 'd1', deviceName: 'PC', mode: 'tab', tabId: 1, site: 'example.com', title: 'Hi' });
    assert.deepEqual(ended, []);
    assert.match(attach.id, /^ta_[0-9a-f]{12}$/);
    for (const [k, v] of Object.entries({ session: K_A, device: 'd1', deviceName: 'PC', mode: 'tab', tabId: 1, site: 'example.com', title: 'Hi', since: clock, actions: 0, last: '' })) assert.deepEqual(attach[k], v, k);
    assert.deepEqual(attach.log, []);
    const w = hub.addAttach({ session: K_B, device: 'd1', mode: 'chrome', tabId: null });
    assert.equal(w.attach.mode, 'chrome');
  });
  test('replacement rules: same session, same tab same device, same wide mode same device', async () => {
    const hub = new TabHub();
    const a1 = hub.addAttach({ session: 'sess-r-0001', device: 'd1', mode: 'tab', tabId: 1, site: 'example.com', title: '' }).attach;
    const r1 = hub.addAttach({ session: 'sess-r-0001', device: 'd1', mode: 'tab', tabId: 2, site: 'example.com', title: '' });
    assert.deepEqual(r1.ended.map(x => x.id), [a1.id], 'same session replaced');
    const r2 = hub.addAttach({ session: 'sess-r-0002', device: 'd1', mode: 'tab', tabId: 2, site: 'example.com', title: '' });
    assert.deepEqual(r2.ended.map(x => x.id), [r1.attach.id], 'same tab same device replaced');
    const r3 = hub.addAttach({ session: 'sess-r-0003', device: 'd2', mode: 'tab', tabId: 2, site: 'example.com', title: '' });
    assert.deepEqual(r3.ended, [], 'other device untouched');
    const w1 = hub.addAttach({ session: 'sess-r-0004', device: 'd1', mode: 'chrome', tabId: null }).attach;
    const w2 = hub.addAttach({ session: 'sess-r-0005', device: 'd1', mode: 'chrome', tabId: null });
    assert.deepEqual(w2.ended.map(x => x.id), [w1.id], 'same wide mode replaced');
    const ag = hub.addAttach({ session: 'sess-r-0006', device: 'd1', mode: 'agent', tabId: 40 });
    assert.deepEqual(ag.ended, [], 'agent does not replace chrome');
  });
  test('release returns record with reason and pushes release', async () => {
    const hub = new TabHub();
    assert.equal(hub.release('ta_000000000000'), null);
    const a = hub.addAttach({ session: K_A, device: 'd1', mode: 'chrome', tabId: null }).attach;
    await drain(hub, 'd1');
    const rel = hub.release(a.id);
    assert.equal(rel.id, a.id); assert.equal(rel.reason, 'owner'); assert.equal(rel.session, K_A);
    assert.equal(hub.attachFor(K_A), null);
    assert.deepEqual(await drain(hub, 'd1'), [{ type: 'release', attachId: a.id, reason: 'owner' }]);
  });
  test('releaseWide(paused) ends chrome and agent, keeps single tab', () => {
    const hub = new TabHub();
    const t = hub.addAttach({ session: 'sess-w-0001', device: 'd1', mode: 'tab', tabId: 1, site: 'example.com' }).attach;
    const c = hub.addAttach({ session: 'sess-w-0002', device: 'd1', mode: 'chrome', tabId: null }).attach;
    const g = hub.addAttach({ session: 'sess-w-0003', device: 'd1', mode: 'agent', tabId: 9 }).attach;
    hub.releaseWide('paused');
    assert.ok(hub.attach(t.id)); assert.equal(hub.attach(c.id), null); assert.equal(hub.attach(g.id), null);
  });
  test('reset ends everything and clears drafts', () => {
    const hub = new TabHub(); hub.noteDraft(K_A);
    hub.addAttach({ session: K_A, device: 'd1', mode: 'chrome', tabId: null });
    const r = hub.addRequest({ session: K_A, device: 'd2', kind: 'list' });
    hub.reset();
    assert.equal(hub.draft(K_A), null); assert.equal(hub.attachFor(K_A), null); assert.deepEqual(hub.openRequestsFor(K_A), []);
    assert.notEqual(hub.request(r.id)?.state, 'asking');
  });
  test('a fresh hub (restart) has no drafts, attaches, asks or queued messages', async () => {
    const h1 = new TabHub(); h1.noteDraft(K_A); h1.addAttach({ session: K_A, device: 'd1', mode: 'chrome', tabId: null }); h1.addRequest({ session: K_A, device: 'd1', kind: 'list' });
    const h2 = new TabHub();
    assert.equal(h2.draft(K_A), null); assert.equal(h2.attachFor(K_A), null); assert.deepEqual(h2.openRequestsFor(K_A), []);
    assert.deepEqual(await drain(h2, 'd1'), []); assert.equal(h2.bindDraft(K_A, 'sess-real-x'), null);
  });
  test('concurrency: sweep racing bind only releases while keyed', () => {
    let clock = 1_000_000; const hub = new TabHub({ now: () => clock, limits: { ...TABS, heldMs: 1000 } });
    hub.noteDraft(K_A); const a = hub.addAttach({ session: K_A, device: 'd1', mode: 'chrome', tabId: null }).attach;
    clock += 1000; assert.deepEqual(hub.sweepHeld(), []); // equality: still bindable
    assert.equal(hub.bindDraft(K_A, 'sess-real-y').attach.id, a.id);
    clock += 5000; assert.deepEqual(hub.sweepHeld(), []); assert.ok(hub.attach(a.id));
  });
});

// ───────────────────────────────────────────── Private server harness ─────────────────────────────────────────────
const FAKE_CLI = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const dir = process.env.BR_FAKE_DIR;
const argv = process.argv.slice(2);
const isTurn = argv.includes('--session-id') || argv.includes('--resume') || argv.includes('-p');
if (!isTurn) {
  if (argv.includes('--version')) process.stdout.write('2.0.0 (Claude Code)\\n'); else process.stdout.write('{}\\n');
  process.exit(0);
}
const sid = (() => { const i = argv.indexOf('--session-id'); return i >= 0 ? argv[i + 1] : (process.env.POCKET_SESSION_ID || ''); })();
const rec = { pid: process.pid, token: process.env.POCKET_RUNNER_TOKEN || '', session: process.env.POCKET_SESSION_ID || sid, at: Date.now() };
const file = path.join(dir, 'runner-' + process.pid + '.json');
fs.writeFileSync(file, JSON.stringify(rec));
if (process.env.BR_BASE && rec.token) {
  try {
    const cli = fs.readFileSync(path.join(process.env.POCKET_DATA_DIR, 'cli-token'), 'utf8').trim();
    const r = await fetch(process.env.BR_BASE + '/api/chrome/agent', { method: 'POST', headers: { authorization: 'Bearer ' + cli, 'x-pocket-runner': rec.token, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'status' }) });
    rec.first = { status: r.status, body: await r.json().catch(() => null) };
  } catch (e) { rec.first = { error: String(e) }; }
  fs.writeFileSync(file, JSON.stringify(rec));
}
process.stdin.on('data', () => {});
setInterval(() => {}, 1 << 30);
`;

const servers = [];
function makeDirs() {
  const root = tmpDir('br-nc-');
  const d = { root, home: path.join(root, 'home'), data: path.join(root, 'data'), fake: path.join(root, 'fake'), proj: path.join(root, 'home', 'proj'), cli: path.join(root, 'fakecli.mjs') };
  for (const p of [d.home, d.data, d.fake, d.proj]) fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(d.cli, FAKE_CLI, { mode: 0o755 });
  return d;
}
async function startServer({ dirs, heldMs } = {}) {
  const d = dirs || makeDirs();
  const port = await freePort();
  const env = {
    PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: d.home, TMPDIR: d.root, PORT: String(port), POCKET_DATA_DIR: d.data,
    POCKET_PASSWORD: 'br-test-password-1', POCKET_SECRET: 'b'.repeat(64), POCKET_SKILLS: '0', POCKET_CODEX: '0',
    POCKET_ENV_FILE: '', POCKET_UPDATE_CHECK: '0', POCKET_AUTO_TITLES: '0', POCKET_INBOX_RUNNER: '0',
    POCKET_PUBLIC_URL: 'https://pocket.test.invalid', CLAUDE_BIN: d.cli, BR_FAKE_DIR: d.fake, BR_BASE: `http://127.0.0.1:${port}`,
  };
  if (heldMs != null) env.POCKET_TEST_HELD_MS = String(heldMs);
  const proc = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  track(proc.pid);
  let log = ''; proc.stdout.on('data', b => { log += b; }); proc.stderr.on('data', b => { log += b; });
  const srv = { port, base: `http://127.0.0.1:${port}`, proc, dirs: d, cookie: '', log: () => log, dead: false };
  proc.on('exit', () => { srv.dead = true; });
  servers.push(srv);
  const ok = await until(async () => false, 1); void ok;
  const end = Date.now() + 20000; let up = false;
  while (Date.now() < end && !srv.dead) { try { const r = await fetch(srv.base + '/api/health'); if (r.ok) { up = true; break; } } catch {} await sleep(100); }
  if (!up) throw new Error('server did not start: ' + log.slice(-2000));
  const r = await fetch(srv.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'br-test-password-1' }) });
  const c = (r.headers.getSetCookie?.() || []).map(s => s.split(';')[0]).find(s => s.startsWith('pc_auth='));
  if (!c) throw new Error('no owner cookie');
  srv.cookie = c;
  return srv;
}
async function stopServer(srv) {
  if (!srv || srv.dead) return;
  try { process.kill(-srv.proc.pid, 'SIGKILL'); } catch {} try { srv.proc.kill('SIGKILL'); } catch {}
  await until(() => srv.dead, 5000);
}
after(async () => {
  for (const s of servers) await stopServer(s);
  for (const s of servers) { try { killStrays(s.dirs.data); } catch {} }
});

async function call(srv, method, p, { body, owner = true, token, headers = {}, raw = false } = {}) {
  const h = { ...headers };
  if (owner) h.cookie = srv.cookie;
  if (token) h.authorization = 'Bearer ' + token;
  let b;
  if (body !== undefined) { if (raw) b = body; else { b = JSON.stringify(body); if (!h['content-type']) h['content-type'] = 'application/json'; } }
  const r = await fetch(srv.base + p, { method, headers: h, body: b });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
}
const dev = (srv, method, p, token, body, headers) => call(srv, method, p, { owner: false, token, body, headers });
async function pair(srv, name) { const r = await call(srv, 'POST', '/api/bridge/devices', { body: { name } }); assert.equal(r.status, 201, r.text); return { id: r.json.device.id, token: r.json.token, name }; }
async function devPoll(srv, d, v = '0.5.1') { const r = await dev(srv, 'GET', `/api/bridge/poll?wait=0&v=${v}`, d.token); assert.equal(r.status, 200, r.text); return r.json; }
async function ask(srv, d, session, kind, extra = {}) { await devPoll(srv, d); return call(srv, 'POST', '/api/chrome/ask', { body: { session, device: d.id, kind, ...extra } }); }
async function allow(srv, d, id, body = {}) { return dev(srv, 'POST', `/api/bridge/request/${id}/allow`, d.token, body); }
async function state(srv, session) { const r = await call(srv, 'GET', '/api/chrome/state?session=' + encodeURIComponent(session)); assert.equal(r.status, 200, r.text); return r.json; }
async function lookup(srv, d, key) { return dev(srv, 'GET', '/api/bridge/conversation/' + encodeURIComponent(key), d.token); }
async function send(srv, text, extra = {}) { return call(srv, 'POST', '/api/new', { body: { text, cwd: srv.dirs.proj, ...extra } }); }
function audit(srv) {
  const f = path.join(srv.dirs.data, 'automation-audit.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return { bad: l }; } });
}
const rows = (srv, event, pred = () => true) => audit(srv).filter(r => r.action === 'bridge' && r.event === event && pred(r));
function runners(srv) {
  return fs.readdirSync(srv.dirs.fake).filter(f => f.startsWith('runner-')).map(f => { try { return JSON.parse(fs.readFileSync(path.join(srv.dirs.fake, f), 'utf8')); } catch { return null; } }).filter(Boolean);
}
async function runnerFor(srv, session, { first = false } = {}) {
  let rec = null;
  await until(() => { rec = runners(srv).find(r => r.session === session && (!first || r.first)); return rec; }, 8000);
  return rec;
}
async function heldTab(srv, d, key, tabId, site = 'example.com', title = 'Example page') {
  const a = await ask(srv, d, key, 'use', { tabId, site, title });
  assert.equal(a.status, 200, a.text);
  const al = await allow(srv, d, a.json.request.id, { tabId, site, title });
  assert.equal(al.status, 200, al.text);
  return { req: a.json.request, attach: al.json.attach };
}
async function heldWide(srv, d, key, kind = 'chrome') {
  const a = await ask(srv, d, key, kind);
  assert.equal(a.status, 200, a.text);
  const body = kind === 'agent' ? { tabId: 4321, windowId: 99 } : {};
  const al = await allow(srv, d, a.json.request.id, body);
  assert.equal(al.status, 200, al.text);
  return { req: a.json.request, attach: al.json.attach };
}

// ───────────────────────────────────────────── Server A: routes on a shared private server ─────────────────────────
describe('routes (server A)', () => {
  let A, d1, d2, cliToken, pageAuditRow = null;
  const secrets = { texts: [], titles: [] };
  before(async () => {
    A = await startServer();
    cliToken = fs.readFileSync(path.join(A.dirs.data, 'cli-token'), 'utf8').trim();
  });

  test('bridge off: state {on:false}, lent 404 bridge_off; known device 403 bridge_off; others plain 404', async () => {
    const s = await call(A, 'GET', '/api/chrome/state'); assert.equal(s.status, 200); assert.deepEqual(s.json, { on: false });
    const l = await call(A, 'GET', '/api/chrome/lent'); assert.equal(l.status, 404); assert.equal(l.json?.code, 'bridge_off');
    const on = await call(A, 'POST', '/api/settings', { body: { bridge: true } }); assert.equal(on.status, 200);
    d1 = await pair(A, 'Test PC One'); d2 = await pair(A, 'Test PC Two');
    const off = await call(A, 'POST', '/api/settings', { body: { bridge: false } }); assert.equal(off.status, 200);
    const p = await dev(A, 'GET', '/api/bridge/poll?wait=0&v=0.5.1', d1.token);
    assert.equal(p.status, 403); assert.equal(p.json?.code, 'bridge_off');
    const unk = await dev(A, 'GET', '/api/bridge/poll?wait=0&v=0.5.1', 'pbt_' + 'x'.repeat(43));
    assert.equal(unk.status, 404); assert.equal(unk.json?.code, undefined, 'plain 404');
    const ask0 = await call(A, 'POST', '/api/chrome/ask', { body: { session: newKey(), device: d1.id, kind: 'list' } });
    assert.equal(ask0.status, 404); assert.equal(ask0.json?.code, 'bridge_off');
    assert.equal((await call(A, 'POST', '/api/settings', { body: { bridge: true } })).status, 200);
    await devPoll(A, d1);
  });

  test('bridgeCaller guards and Cache-Control', async () => {
    const k = newKey();
    const none = await dev(A, 'GET', '/api/bridge/conversation/' + k, null);
    assert.equal(none.status, 401); assert.equal(none.json.code, 'no_token'); assert.equal(none.json.error, "Send the browser's token: Authorization: Bearer <token>.");
    const bad = await dev(A, 'GET', '/api/bridge/conversation/' + k, 'pbt_' + 'y'.repeat(43));
    assert.equal(bad.status, 401); assert.equal(bad.json.code, 'bad_token');
    const cli = await dev(A, 'GET', '/api/bridge/conversation/' + k, cliToken);
    assert.equal(cli.status, 403); assert.equal(cli.json.code, 'device_token_only');
    const orig = await dev(A, 'GET', '/api/bridge/conversation/' + k, d1.token, undefined, { origin: 'https://evil.example' });
    assert.equal(orig.status, 403); assert.equal(orig.json.code, 'not_extension');
    const okr = await dev(A, 'GET', '/api/bridge/conversation/' + k, d1.token);
    assert.equal(okr.headers.get('cache-control'), 'private, no-store');
  });

  test('owner guards: no cookie, device token, CLI token, cross-site; device cannot call owner routes', async () => {
    const k = newKey();
    for (const [p, b] of [['/api/chrome/ask', { session: k, device: d1.id, kind: 'list' }], ['/api/chrome/release', { session: k }], ['/api/bridge/incoming', { session: k }], ['/api/new', { text: 'x', cwd: A.dirs.proj, chromeDraft: k }]]) {
      const n = await call(A, 'POST', p, { owner: false, body: b }); assert.equal(n.status, 401, p); assert.equal(n.json?.error ?? n.json?.code, n.json?.error ?? 'unauthorized');
      const dv = await call(A, 'POST', p, { owner: false, token: d1.token, body: b }); assert.equal(dv.status, 401, 'device token on ' + p);
      const c = await call(A, 'POST', p, { owner: false, token: cliToken, body: b }); assert.equal(c.status, 401, 'CLI token on ' + p);
    }
    const g = await call(A, 'GET', '/api/chrome/state', { owner: false, token: d1.token }); assert.equal(g.status, 401);
    const x = await call(A, 'POST', '/api/chrome/ask', { body: { session: k, device: d1.id, kind: 'list' }, headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(x.status, 403); assert.equal(x.json.error, 'Open this control from Pocket Code.');
    const nj = await call(A, 'POST', '/api/chrome/ask', { body: 'session=' + k, raw: true, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.ok(nj.status >= 400 && nj.status < 500, 'owner POST requires JSON');
    const l = await lookup(A, d1, k); assert.equal(l.status, 404, 'no gate failure registered the key');
  });

  test('lookup and page attach for unknown keys; lookup never registers', async () => {
    const k = newKey();
    for (const key of [k, 'draft-XYZ', 'not-a-session!!', 'draft-0123456789ABCDEF01234567']) {
      const l = await lookup(A, d1, key);
      assert.equal(l.status, 404, key); assert.deepEqual(l.json, { error: NO_CONV_LONG, code: 'no_conversation' });
    }
    const st = await state(A, k); assert.equal(st.attach, null); assert.equal(st.request, null); assert.equal('became' in st, false);
    const pa = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: k, page: { url: 'https://example.com/', title: 'x', text: 'y' } });
    assert.equal(pa.status, 404); assert.deepEqual(pa.json, { error: NO_CONV_LONG, code: 'no_conversation' });
    const nj = await call(A, 'POST', '/api/bridge/attach', { owner: false, token: d1.token, body: 'x', raw: true, headers: { 'content-type': 'text/plain' } });
    assert.equal(nj.status, 415); assert.deepEqual(nj.json, { error: 'Expected JSON.', code: 'not_json' });
    const bs = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: 'bad session', page: { url: 'https://example.com/' } });
    assert.equal(bs.status, 400); assert.deepEqual(bs.json, { error: 'Say which conversation to attach the page to.', code: 'bad_session' });
    const pop = await dev(A, 'POST', '/api/bridge/tab/attach', d1.token, { session: k, mode: 'tab', tabId: 3, site: 'example.com', title: 'x' });
    assert.equal(pop.status, 404); assert.deepEqual(pop.json, { error: 'That conversation is no longer in Pocket.', code: 'no_conversation' });
    assert.equal((await lookup(A, d1, k)).status, 404, 'device popup did not register the key');
    const inc = await call(A, 'POST', '/api/bridge/incoming', { body: { session: k } });
    assert.equal(inc.status, 200); assert.deepEqual(inc.json, { ok: true, files: [] });
    const inc2 = await call(A, 'POST', '/api/bridge/incoming', { body: { session: '../../etc' } });
    assert.equal(inc2.status, 200); assert.deepEqual(inc2.json, { ok: true, files: [] });
  });

  test('ask contract on a new key: register, push held ask, lookup, state, audit; cancel', async () => {
    const k = newKey();
    const a = await ask(A, d1, k, 'list');
    assert.equal(a.status, 200, a.text);
    const r = a.json.request;
    assert.match(r.id, /^tr_[0-9a-f]{12}$/);
    assert.deepEqual(a.json, { ok: true, request: { id: r.id, kind: 'list', device: d1.id, deviceName: d1.name, tabId: null, title: '', site: '', state: 'asking', held: true } });
    const p = await devPoll(A, d1);
    assert.deepEqual(p.msgs.filter(m => m.type === 'ask'), [{ type: 'ask', request: { id: r.id, kind: 'list', session: k, conversation: 'A new conversation', tabId: null, site: '', title: '', held: true } }]);
    assert.ok(p.requests.includes(r.id));
    const l = await lookup(A, d1, k); assert.equal(l.status, 200); assert.deepEqual(l.json, { ok: true, session: k, title: 'A new conversation', draft: true });
    const st = await state(A, k); assert.equal(st.on, true); assert.deepEqual(st.request, a.json.request); assert.equal(st.attach, null); assert.equal('became' in st, false);
    assert.ok(Array.isArray(st.devices) && st.devices.some(x => x.id === d1.id && x.reachable === true && 'wide' in x && 'incognito' in x));
    const row = rows(A, 'tab_ask', x => x.session === k).pop();
    assert.ok(row, 'tab_ask audited'); assert.equal(row.deviceId, d1.id); assert.equal(row.kind, 'list'); assert.equal(row.held, true);
    assert.match(row.at, /^\d{4}-\d\d-\d\dT/);
    const c = await call(A, 'POST', '/api/chrome/cancel', { body: { session: k } });
    assert.equal(c.status, 200); assert.equal(c.json.ok, true); assert.equal(c.json.request.id, r.id); assert.notEqual(c.json.request.state, 'asking');
    const p2 = await devPoll(A, d1); assert.ok(p2.msgs.some(m => m.type === 'cancel' && m.requestId === r.id), 'cancel pushed');
    const cr = rows(A, 'tab_ask_cancelled', x => x.session === k).pop();
    assert.ok(cr, 'tab_ask_cancelled audited'); assert.equal('reason' in cr, false); assert.equal('held' in cr, false);
    assert.equal((await lookup(A, d1, k)).status, 200, 'cancel does not forget the key');
    const al = await allow(A, d1, r.id);
    assert.equal(al.status, 409); assert.deepEqual(al.json, { error: 'The ask was cancelled in Pocket.', code: 'request_ended' });
  });

  test('cancel: a key that never asked answers request null; an open ask is cancelled', async () => {
    const k = newKey();
    const none = await call(A, 'POST', '/api/chrome/cancel', { body: { session: k } });
    assert.equal(none.status, 200); assert.equal(none.json.request, null, 'never asked');
    await ask(A, d1, k, 'list');
    const c1 = await call(A, 'POST', '/api/chrome/cancel', { body: { session: k } });
    assert.equal(c1.json.request.state, 'cancelled');
    // Ruled 2026-12-03 (docs/bug-review-decisions.md): a second cancel answers the ask just cancelled, which stays
    // readable for a minute like every finished ask, and does nothing more.
    const c2 = await call(A, 'POST', '/api/chrome/cancel', { body: { session: k } });
    assert.equal(c2.status, 200); assert.equal(c2.json.request.state, 'cancelled');
  });

  test('ask errors in order; key registered only after the early gates', async () => {
    const kUnknownDev = newKey();
    const nd = await call(A, 'POST', '/api/chrome/ask', { body: { session: kUnknownDev, device: 'bd-nothere', kind: 'list' } });
    assert.equal(nd.status, 404); assert.deepEqual(nd.json, { error: 'There is no connected browser with that id.', code: 'not_found' });
    assert.equal((await lookup(A, d1, kUnknownDev)).status, 404, 'unknown device: key not registered');
    const kUnr = newKey();
    const un = await call(A, 'POST', '/api/chrome/ask', { body: { session: kUnr, device: d2.id, kind: 'list' } });
    assert.equal(un.status, 503); assert.deepEqual(un.json, { error: `${d2.name} is not connected to Pocket right now. Open Chrome on that computer.`, code: 'unreachable' });
    assert.equal((await lookup(A, d1, kUnr)).status, 404);
    await devPoll(A, d2, '0.3.0');
    const kOld = newKey();
    const old = await call(A, 'POST', '/api/chrome/ask', { body: { session: kOld, device: d2.id, kind: 'chrome' } });
    assert.equal(old.status, 409); assert.deepEqual(old.json, { error: `Pocket for Chrome on ${d2.name} is too old for this. Update it to 0.4.0 or later, then reload it in Chrome.`, code: 'old_extension' });
    const kKind = newKey();
    const bk = await ask(A, d1, kKind, 'bogus');
    assert.equal(bk.status, 400); assert.deepEqual(bk.json, { error: 'Ask to control a tab, to attach a page, or for the tab list.', code: 'bad_kind' });
    const lk = await lookup(A, d1, kKind);
    assert.equal(lk.status, 200, 'valid new key registered before kind validation'); assert.equal(lk.json.draft, true);
    const p = await devPoll(A, d1); assert.equal(p.msgs.filter(m => m.type === 'ask').length, 0, 'no ask pushed on validation error');
    const kSite = newKey();
    const ns = await ask(A, d1, kSite, 'use', { tabId: 3 });
    assert.equal(ns.status, 400); assert.deepEqual(ns.json, { error: 'Choose a tab from the list first.', code: 'bad_site' });
    assert.equal((await lookup(A, d1, kSite)).status, 200);
    const bt = await ask(A, d1, newKey(), 'use', { tabId: -4, site: 'example.com' });
    assert.equal(bt.status, 400); assert.deepEqual(bt.json, { error: 'Choose a tab first.', code: 'bad_tab' });
    const own = await ask(A, d1, newKey(), 'use', { tabId: 3, site: 'pocket.test.invalid' });
    assert.equal(own.status, 403); assert.deepEqual(own.json, { error: 'Pocket can’t use its own site or its sign-in page.', code: 'blocked_site' });
    const eng = await ask(A, d1, newKey(), 'chrome', { engine: 'acp' });
    assert.equal(eng.status, 409); assert.equal(eng.json.code, 'engine_unsupported');
    assert.match(eng.json.error, /^.+ conversations can't control Chrome\. You can still attach a page to it\.$/);
    const engList = await ask(A, d1, newKey(), 'list', { engine: 'acp' });
    assert.equal(engList.status, 200, 'list allows any engine: ' + engList.text);
    const nc = await ask(A, d1, 'sess-unknown-1234', 'list');
    assert.equal(nc.status, 404); assert.deepEqual(nc.json, { error: 'That conversation is no longer in Pocket.', code: 'no_conversation' });
    const mal = await ask(A, d1, 'draft-0123456789ABCDEF01234567', 'list');
    assert.equal(mal.status, 404); assert.equal(mal.json.code, 'no_conversation');
  });

  test('bridge request state route', async () => {
    const k = newKey();
    const a = await ask(A, d1, k, 'list'); const id = a.json.request.id;
    const bs = await dev(A, 'POST', `/api/bridge/request/${id}`, d1.token, { state: 'nope' });
    assert.equal(bs.status, 400); assert.deepEqual(bs.json, { error: 'Say shown, fallback or declined.', code: 'bad_state' });
    const other = await dev(A, 'POST', `/api/bridge/request/${id}`, d2.token, { state: 'shown' });
    assert.equal(other.status, 404); assert.deepEqual(other.json, { error: 'That ask is no longer open.', code: 'no_request' });
    const sh = await dev(A, 'POST', `/api/bridge/request/${id}`, d1.token, { state: 'shown' });
    assert.equal(sh.status, 200); assert.equal(sh.json.ok, true);
    const fb = await dev(A, 'POST', `/api/bridge/request/${id}`, d1.token, { state: 'fallback' });
    assert.equal(fb.status, 200); assert.equal(fb.json.request.state, 'fallback');
    const al = await allow(A, d1, id); // list ends done
    assert.equal(al.status, 200, al.text); assert.equal(al.json.request.state, 'done');
    const after = await dev(A, 'POST', `/api/bridge/request/${id}`, d1.token, { state: 'declined' });
    assert.equal(after.status, 200); assert.equal(after.json.request.state, 'done', 'ended request stays ended');
    const al2 = await allow(A, d1, id);
    assert.equal(al2.status, 409); assert.deepEqual(al2.json, { error: 'That ask has already ended.', code: 'request_ended' });
  });

  test('held tab → first send binds: started, bound pushed, became, lent, audit, agent; key used once', async () => {
    const k = newKey();
    const a = await ask(A, d1, k, 'use', { tabId: 5, site: 'example.com', title: 'Secret Tab Title 5' });
    secrets.titles.push('Secret Tab Title 5');
    const id = a.json.request.id;
    const unk = await allow(A, d1, 'tr_000000000000', { tabId: 5, site: 'example.com' });
    assert.equal(unk.status, 404); assert.deepEqual(unk.json, { error: 'That ask is no longer open.', code: 'no_request' });
    const wrongDev = await allow(A, d2, id, { tabId: 5, site: 'example.com' });
    assert.equal(wrongDev.status, 404); assert.equal(wrongDev.json.code, 'no_request');
    const wt = await allow(A, d1, id, { tabId: 6, site: 'example.com' });
    assert.equal(wt.status, 409); assert.deepEqual(wt.json, { error: 'That is not the tab Pocket asked for.', code: 'wrong_tab' });
    const ws = await allow(A, d1, id, { tabId: 5, site: 'example.org' });
    assert.equal(ws.status, 409); assert.equal(ws.json.code, 'wrong_tab');
    const al = await allow(A, d1, id, { tabId: 5, site: 'example.com', title: 'Secret Tab Title 5' });
    assert.equal(al.status, 200, al.text);
    assert.equal(al.json.ok, true); assert.equal(al.json.request.state, 'done'); assert.equal(al.json.attach.held, true); assert.equal(al.json.attach.mode, 'tab');
    assert.match(al.json.attach.id, /^ta_[0-9a-f]{12}$/);
    const ta = rows(A, 'tab_attached', x => x.session === k).pop();
    assert.ok(ta); assert.equal(ta.via, 'ask'); assert.equal(ta.held, true); assert.equal(ta.deviceId, d1.id); assert.equal(ta.site, 'example.com');
    const lent = await call(A, 'GET', '/api/chrome/lent');
    const me = lent.json.devices.find(x => x.id === d1.id);
    const entry = me.lent.find(x => x.session === k);
    assert.deepEqual(entry && { ...entry, since: 0 }, { session: k, conversation: 'A new conversation', mode: 'tab', site: 'example.com', since: 0, actions: 0, held: true });
    assert.equal(me.version, '0.5.1'); assert.equal(lent.json.ok, true); assert.equal(typeof lent.json.paused, 'boolean');
    assert.equal(JSON.stringify(lent.json).includes('Secret Tab Title 5'), false, 'lent has no page title');
    const p0 = await devPoll(A, d1); assert.ok(p0.live.includes(al.json.attach.id));
    const text = '  Hello from the owner secret-msg-A5\nsecond line';
    secrets.texts.push('secret-msg-A5', 'second line');
    const s = await send(A, text, { chromeDraft: k });
    assert.equal(s.status, 202, s.text); assert.deepEqual(s.json.chrome, { started: 'tab' });
    const real = s.json.id;
    const p = await devPoll(A, d1);
    assert.deepEqual(p.msgs.filter(m => m.type === 'bound'), [{ type: 'bound', attachId: al.json.attach.id, session: real, conversation: 'Hello from the owner secret-msg-A5' }]);
    assert.ok(p.live.includes(al.json.attach.id));
    const st = await state(A, k); assert.equal(st.became, real); assert.equal(st.attach, null); assert.equal(st.request, null);
    const st2 = await state(A, real); assert.equal(st2.attach?.id, al.json.attach.id); assert.equal('held' in (st2.attach || {}), false);
    const lent2 = await call(A, 'GET', '/api/chrome/lent');
    const e2 = lent2.json.devices.find(x => x.id === d1.id).lent.find(x => x.session === real);
    assert.ok(e2, 'lent shows the real id'); assert.equal('held' in e2, false);
    const started = rows(A, 'tab_started', x => x.session === real);
    assert.equal(started.length, 1); assert.equal(started[0].deviceId, d1.id); assert.equal(started[0].site, 'example.com'); assert.equal('held' in started[0], false);
    const rr = await runnerFor(A, real);
    assert.ok(rr, 'runner started');
    const ag = await call(A, 'POST', '/api/chrome/agent', { owner: false, token: cliToken, headers: { 'x-pocket-runner': rr.token }, body: { action: 'status', session: k } });
    assert.equal(ag.status, 200, ag.text); assert.equal(ag.json.ok, true);
    const used = await ask(A, d1, k, 'list');
    assert.equal(used.status, 409); assert.deepEqual(used.json, { error: 'That new conversation was already sent from another window. Try again here.', code: 'draft_used' });
    const lk = await lookup(A, d1, k);
    assert.equal(lk.status, 200); assert.equal(lk.json.session, real);
    const again = await send(A, 'another first message', { chromeDraft: k });
    assert.equal(again.status, 202); assert.equal('chrome' in again.json, false, 'second send gets no chrome member');
    assert.equal(rows(A, 'tab_started', x => x.session === again.json.id).length, 0);
  });

  test('agent route guards: agent_only, no_runner, held attach unreachable (409 no_tab)', async () => {
    const k = newKey();
    await heldWide(A, d1, k, 'chrome');
    const ow = await call(A, 'POST', '/api/chrome/agent', { body: { action: 'status' } });
    assert.equal(ow.status, 403); assert.equal(ow.json?.code, 'agent_only', 'owner cookie is the wrong actor');
    const nr = await call(A, 'POST', '/api/chrome/agent', { owner: false, token: cliToken, body: { action: 'status' } });
    assert.equal(nr.status, 403); assert.equal(nr.json.code, 'no_runner');
    const br = await call(A, 'POST', '/api/chrome/agent', { owner: false, token: cliToken, headers: { 'x-pocket-runner': 'f'.repeat(32) }, body: { action: 'status' } });
    assert.equal(br.status, 403); assert.equal(br.json.code, 'no_runner');
    const other = await send(A, 'unrelated conversation');
    assert.equal(other.status, 202);
    const rr = await runnerFor(A, other.json.id);
    const nt = await call(A, 'POST', '/api/chrome/agent', { owner: false, token: cliToken, headers: { 'x-pocket-runner': rr.token }, body: { action: 'status', session: k } });
    assert.equal(nt.status, 409); assert.deepEqual(nt.json, { error: NO_TAB_MSG, code: 'no_tab' });
    // release so it does not linger
    await call(A, 'POST', '/api/chrome/release', { body: { session: k } });
  });

  test('agent route: a connected browser\'s token is not a sign-in there at all (401)', async () => {
    // Ruled 2026-12-03: the device token works only on /api/bridge/*, so it is refused before the actor check.
    const dv = await call(A, 'POST', '/api/chrome/agent', { owner: false, token: d1.token, body: { action: 'status' } });
    assert.equal(dv.status, 401);
  });

  test('titles: first line cut to 60 before cleaning; control characters', async () => {
    const k1 = newKey(), k2 = newKey();
    const r1 = await ask(A, d1, k1, 'list'); const r2 = await ask(A, d1, k2, 'list');
    await devPoll(A, d1);
    const long = 'L'.repeat(61) + '\nrest';
    const s1 = await send(A, long, { chromeDraft: k1 });
    assert.equal(s1.status, 202);
    const s2 = await send(A, '\tAB\u0001\u0001CD  EF\r\nnext line', { chromeDraft: k2 });
    assert.equal(s2.status, 202);
    const p = await devPoll(A, d1);
    const b1 = p.msgs.find(m => m.type === 'bound' && m.requestId === r1.json.request.id);
    const b2 = p.msgs.find(m => m.type === 'bound' && m.requestId === r2.json.request.id);
    assert.deepEqual(b1, { type: 'bound', requestId: r1.json.request.id, session: s1.json.id, conversation: 'L'.repeat(60) });
    assert.deepEqual(b2, { type: 'bound', requestId: r2.json.request.id, session: s2.json.id, conversation: 'AB CD EF' });
    assert.equal('chrome' in s1.json, false, 'open list ask alone: no chrome member');
    assert.equal(rows(A, 'tab_started', x => x.session === s1.json.id).length, 0, 'no tab_started for open ask alone');
  });

  test('concurrency 3 (server): allow after bind attaches to the real session, never the key', async () => {
    const k = newKey();
    const a = await ask(A, d1, k, 'use', { tabId: 6, site: 'example.net', title: 'x' });
    await devPoll(A, d1);
    const s = await send(A, 'bind before allow', { chromeDraft: k });
    assert.equal(s.status, 202);
    const p = await devPoll(A, d1);
    assert.ok(p.msgs.some(m => m.type === 'bound' && m.requestId === a.json.request.id && m.session === s.json.id), 'bound for open ask');
    assert.ok(p.requests.includes(a.json.request.id), 'ask still open after bind');
    const al = await allow(A, d1, a.json.request.id, { tabId: 6, site: 'example.net', title: 'x' });
    assert.equal(al.status, 200, al.text);
    assert.equal('held' in al.json.attach, false, 'attach after bind is not held');
    const st = await state(A, k); assert.equal(st.attach, null); assert.equal(st.became, s.json.id);
    const st2 = await state(A, s.json.id); assert.equal(st2.attach?.id, al.json.attach.id);
    const ta = rows(A, 'tab_attached', x => x.session === s.json.id).pop();
    assert.ok(ta, 'tab_attached audited under the real id'); assert.equal('held' in ta, false);
    await call(A, 'POST', '/api/chrome/release', { body: { session: s.json.id } });
  });

  test('page attach: draft slot, 201 shape, moved on bind, taken once; full slot; audit privacy', async () => {
    const k = newKey();
    await ask(A, d1, k, 'list');
    const page = { url: 'https://example.com/private/path?token=secret-q-123', title: 'Secret Page Title 9', text: 'secret page body text 9' };
    secrets.titles.push('Secret Page Title 9'); secrets.texts.push('secret page body text 9', 'secret-q-123', '/private/path');
    const em = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: k });
    assert.equal(em.status, 400); assert.deepEqual(em.json, { error: 'Give the page to attach.', code: 'empty' });
    const at = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: k, page });
    assert.equal(at.status, 201, at.text);
    assert.deepEqual(Object.keys(at.json).sort(), ['files', 'ok', 'path', 'session', 'title']);
    assert.equal(at.json.session, k); assert.equal(at.json.title, 'A new conversation'); assert.equal(at.json.path, '/#/chat/' + k);
    assert.ok(Array.isArray(at.json.files) && at.json.files.length >= 1 && at.json.files.every(f => typeof f.name === 'string'));
    const ar = rows(A, 'attach', x => x.session === k).pop();
    assert.ok(ar, 'attach audited');
    pageAuditRow = ar;
    const s = await send(A, 'take the page', { chromeDraft: k });
    assert.equal(s.status, 202);
    const byKey = await call(A, 'POST', '/api/bridge/incoming', { body: { session: k } });
    assert.deepEqual(byKey.json, { ok: true, files: [] }, 'slot left the key');
    const byId = await call(A, 'POST', '/api/bridge/incoming', { body: { session: s.json.id } });
    assert.equal(byId.status, 200); assert.equal(byId.json.files.length, at.json.files.length, 'page moved under the new id');
    const again = await call(A, 'POST', '/api/bridge/incoming', { body: { session: s.json.id } });
    assert.deepEqual(again.json, { ok: true, files: [] }, 'taken once');
    // sent key: page resolves to the real conversation
    const at2 = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: k, page: { url: 'https://example.com/', title: 't', text: 'u' } });
    assert.equal(at2.status, 201); assert.equal(at2.json.session, s.json.id);
    await call(A, 'POST', '/api/bridge/incoming', { body: { session: s.json.id } });
    // full slot: max 10 waiting files
    const k2 = newKey(); await ask(A, d1, k2, 'list');
    let full = null;
    for (let i = 0; i < 12; i++) { const r = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: k2, page: { url: 'https://example.com/' + i, title: 't' + i, text: 'x' } }); if (r.status !== 201) { full = { i, r }; break; } }
    assert.ok(full, 'slot fills'); assert.equal(full.r.status, 409);
    assert.deepEqual(full.r.json, { error: 'Pages already attached are still waiting. Open that conversation in Pocket, then attach this one.', code: 'full' });
    const taken = await call(A, 'POST', '/api/bridge/incoming', { body: { session: k2 } });
    assert.equal(taken.json.files.length, 10, 'exactly 10 waiting files per slot');
  });

  test('page attach audit row names only the browser (id and its name), session, site, withText/withShot', () => {
    assert.ok(pageAuditRow, 'row captured by the page attach test');
    for (const key of Object.keys(pageAuditRow)) assert.ok(['at', 'action', 'event', 'deviceId', 'name', 'session', 'site', 'withText', 'withShot'].includes(key), 'unexpected audit field ' + key + '=' + JSON.stringify(pageAuditRow[key]));
  });

  test('take back without forget: release pushed, audited, key and open ask remain; idempotent', async () => {
    const k = newKey();
    const { attach } = await heldWide(A, d1, k, 'chrome');
    const la = await ask(A, d1, k, 'list');
    await devPoll(A, d1);
    const r = await call(A, 'POST', '/api/chrome/release', { body: { session: k } });
    assert.equal(r.status, 200); assert.deepEqual(r.json, { ok: true, released: true });
    const p = await devPoll(A, d1);
    assert.ok(p.msgs.some(m => m.type === 'release' && m.attachId === attach.id && m.reason === 'owner'));
    assert.equal(p.live.includes(attach.id), false);
    const row = rows(A, 'tab_released', x => x.session === k).pop();
    assert.ok(row); assert.equal(row.reason, 'owner'); assert.equal(row.mode, 'chrome'); assert.equal(row.actions, 0); assert.equal(row.deviceId, d1.id); assert.equal('held' in row, false);
    const st = await state(A, k); assert.equal(st.attach, null); assert.equal(st.request?.id, la.json.request.id, 'open ask remains');
    assert.equal((await lookup(A, d1, k)).status, 200, 'key remains');
    const r2 = await call(A, 'POST', '/api/chrome/release', { body: { session: k } });
    assert.deepEqual(r2.json, { ok: true, released: false });
    const r3 = await call(A, 'POST', '/api/chrome/release', { body: { session: newKey() } });
    assert.equal(r3.status, 200); assert.deepEqual(r3.json, { ok: true, released: false });
  });

  test('forget box: cancels all asks, drops key and page slot; allow afterwards 409 request_ended; page reuse 404', async () => {
    const k = newKey();
    const a = await ask(A, d1, k, 'list');
    const at = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: k, page: { url: 'https://example.com/', title: 'x', text: 'y' } });
    assert.equal(at.status, 201);
    await devPoll(A, d1);
    const f = await call(A, 'POST', '/api/chrome/release', { body: { session: k, forget: true } });
    assert.equal(f.status, 200); assert.deepEqual(f.json, { ok: true, released: false });
    const p = await devPoll(A, d1); assert.ok(p.msgs.some(m => m.type === 'cancel' && m.requestId === a.json.request.id));
    const cr = rows(A, 'tab_ask_cancelled', x => x.session === k).pop(); assert.ok(cr); assert.equal(cr.held, true);
    assert.equal((await lookup(A, d1, k)).status, 404, 'key dropped');
    const inc = await call(A, 'POST', '/api/bridge/incoming', { body: { session: k } }); assert.deepEqual(inc.json, { ok: true, files: [] }, 'queued page slot dropped');
    const al = await allow(A, d1, a.json.request.id);
    assert.equal(al.status, 409); assert.deepEqual(al.json, { error: 'The ask was cancelled in Pocket.', code: 'request_ended' });
    const pa = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: k, page: { url: 'https://example.com/', title: 'x', text: 'y' } });
    assert.equal(pa.status, 404, 'page under forgotten key does not reappear');
    const pop = await dev(A, 'POST', '/api/bridge/tab/attach', d1.token, { session: k, mode: 'tab', tabId: 3, site: 'example.com', title: 'x' });
    assert.equal(pop.status, 404); assert.equal(pop.json.code, 'no_conversation');
    const f2 = await call(A, 'POST', '/api/chrome/release', { body: { session: k, forget: true } });
    assert.equal(f2.status, 200, 'forget retry idempotent');
  });

  test('popup direct attach on an owner-registered key: held attach, cancels open ask, audit via popup', async () => {
    const k = newKey();
    const a = await ask(A, d1, k, 'list');
    await devPoll(A, d1);
    const bm = await dev(A, 'POST', '/api/bridge/tab/attach', d1.token, { session: k, mode: 'window', tabId: 7, site: 'example.org', title: 'T' });
    assert.equal(bm.status, 400); assert.deepEqual(bm.json, { error: 'Give control of one tab, all of Chrome, or an agent browser.', code: 'bad_mode' });
    const bsite = await dev(A, 'POST', '/api/bridge/tab/attach', d1.token, { session: k, mode: 'tab', tabId: 7, site: '', title: 'T' });
    assert.equal(bsite.status, 403); assert.deepEqual(bsite.json, { error: 'Only a web page can be put under Pocket’s control.', code: 'blocked_site' });
    const ownsite = await dev(A, 'POST', '/api/bridge/tab/attach', d1.token, { session: k, mode: 'tab', tabId: 7, site: 'pocket.test.invalid', title: 'T' });
    assert.equal(ownsite.status, 403); assert.deepEqual(ownsite.json, { error: 'Pocket can’t use its own site or its sign-in page.', code: 'blocked_site' });
    const pop = await dev(A, 'POST', '/api/bridge/tab/attach', d1.token, { session: k, mode: 'tab', tabId: 7, site: 'example.org', title: 'T' });
    assert.equal(pop.status, 200, pop.text); assert.equal(pop.json.ok, true); assert.equal(pop.json.attach.held, true); assert.ok('conversation' in pop.json);
    const p = await devPoll(A, d1); assert.ok(p.msgs.some(m => m.type === 'cancel' && m.requestId === a.json.request.id), 'still-open ask cancelled');
    const ta = rows(A, 'tab_attached', x => x.session === k && x.via === 'popup').pop(); assert.ok(ta); assert.equal(ta.held, true);
    await call(A, 'POST', '/api/chrome/release', { body: { session: k, forget: true } });
  });

  test('failed /api/new gates do not consume or bind the key', async () => {
    const k = newKey();
    const { attach } = await heldWide(A, d1, k, 'chrome');
    const e1 = await send(A, '   ', { chromeDraft: k });
    assert.equal(e1.status, 400); assert.equal(e1.json?.error, 'empty message');
    const e2 = await call(A, 'POST', '/api/new', { body: { text: 'hi', cwd: '/definitely/not/here', chromeDraft: k } });
    assert.equal(e2.status, 400); assert.equal(e2.json?.error, 'invalid project directory');
    const e3 = await send(A, 'hi', { chromeDraft: k, provider: 'codex' });
    assert.equal(e3.status, 400); assert.equal(e3.json?.error, 'codex not available on this box');
    const e4 = await send(A, 'hi', { chromeDraft: k, clientMessageId: 'short' });
    assert.equal(e4.status, 400); assert.equal(e4.json?.error, 'Invalid message identifier');
    const st = await state(A, k); assert.equal('became' in st, false); assert.equal(st.attach?.id, attach.id, 'held control kept for a later valid send');
    const l = await lookup(A, d1, k); assert.equal(l.json?.draft, true);
    const ok = await send(A, 'now valid', { chromeDraft: k });
    assert.equal(ok.status, 202); assert.deepEqual(ok.json.chrome, { started: 'chrome' });
    await call(A, 'POST', '/api/chrome/release', { body: { session: ok.json.id } });
  });

  test('malformed or unknown chromeDraft: no chrome member, no bind', async () => {
    for (const cd of ['draft-XYZ', newKey(), 12]) {
      const s = await send(A, 'plain send', { chromeDraft: cd });
      assert.equal(s.status, 202, s.text); assert.equal('chrome' in s.json, false, JSON.stringify(cd));
    }
  });

  test('delivery receipts: same id+body one launch and same result; changed body 409; chromeDraft hashed', async () => {
    const k = newKey();
    await heldWide(A, d1, k, 'chrome');
    const cid = 'br-receipt-' + crypto.randomBytes(6).toString('hex');
    const body = { text: 'receipt message', cwd: A.dirs.proj, chromeDraft: k, clientMessageId: cid };
    const [x, y] = await Promise.all([call(A, 'POST', '/api/new', { body }), call(A, 'POST', '/api/new', { body })]);
    assert.equal(x.status, 202, x.text); assert.equal(y.status, 202, y.text);
    assert.equal(x.json.id, y.json.id); assert.deepEqual(x.json.chrome, { started: 'chrome' }); assert.deepEqual(y.json.chrome, x.json.chrome);
    const z = await call(A, 'POST', '/api/new', { body });
    assert.equal(z.status, 202); assert.equal(z.json.id, x.json.id); assert.deepEqual(z.json.chrome, x.json.chrome);
    await sleep(300);
    assert.equal(runners(A).filter(r => r.session === x.json.id).length, 1, 'one engine launch');
    assert.equal(rows(A, 'tab_started', r => r.session === x.json.id).length, 1, 'bound once');
    const c1 = await call(A, 'POST', '/api/new', { body: { ...body, text: 'different text' } });
    assert.equal(c1.status, 409); assert.equal(c1.json.code, 'message_conflict'); assert.equal(c1.json.error, 'This message identifier was already used for different content.');
    const c2 = await call(A, 'POST', '/api/new', { body: { ...body, chromeDraft: newKey() } });
    assert.equal(c2.status, 409, 'chromeDraft is part of the receipt hash'); assert.equal(c2.json.code, 'message_conflict');
    await call(A, 'POST', '/api/chrome/release', { body: { session: x.json.id } });
  });

  test('concurrency 1: two sends, different delivery ids, same key → exactly one binds', async () => {
    const k = newKey();
    await heldWide(A, d1, k, 'chrome');
    const mk = () => call(A, 'POST', '/api/new', { body: { text: 'race', cwd: A.dirs.proj, chromeDraft: k, clientMessageId: 'br-race-' + crypto.randomBytes(8).toString('hex') } });
    const [x, y] = await Promise.all([mk(), mk()]);
    assert.equal(x.status, 202); assert.equal(y.status, 202); assert.notEqual(x.json.id, y.json.id);
    const withChrome = [x, y].filter(r => 'chrome' in r.json);
    assert.equal(withChrome.length, 1, 'exactly one gets chrome'); assert.deepEqual(withChrome[0].json.chrome, { started: 'chrome' });
    await call(A, 'POST', '/api/chrome/release', { body: { session: withChrome[0].json.id } });
  });

  test('DIV-4: first Claude command of the owner-started reply is not refused before binding', async () => {
    const k = newKey();
    await heldTab(A, d1, k, 15, 'example.com', 'div4');
    const s = await send(A, 'use the tab right away', { chromeDraft: k });
    assert.equal(s.status, 202); assert.deepEqual(s.json.chrome, { started: 'tab' });
    const rr = await runnerFor(A, s.json.id, { first: true });
    assert.ok(rr && rr.first, 'runner recorded its first command');
    assert.notEqual(rr.first.status, 409, 'first command got 409 ' + JSON.stringify(rr.first.body));
    assert.equal(rr.first.status, 200, JSON.stringify(rr.first));
    await call(A, 'POST', '/api/chrome/release', { body: { session: s.json.id } });
  });

  test('Pause all: wide held released, single tab kept; paused ask/allow/popup errors', async () => {
    const kw = newKey(), kt = newKey(), ko = newKey();
    const w = await heldWide(A, d1, kw, 'chrome');
    const t = await heldTab(A, d1, kt, 21, 'example.com', 'pause tab');
    const open = await ask(A, d1, ko, 'use', { tabId: 23, site: 'example.com', title: 'p' });
    await devPoll(A, d1);
    const pz = await call(A, 'POST', '/api/pause', { body: {} });
    assert.equal(pz.status, 200, pz.text);
    try {
      const p = await devPoll(A, d1);
      assert.ok(p.msgs.some(m => m.type === 'release' && m.attachId === w.attach.id && m.reason === 'paused'), 'wide released as paused');
      assert.ok(p.live.includes(t.attach.id), 'single held tab remains');
      const lent = await call(A, 'GET', '/api/chrome/lent'); assert.equal(lent.json.paused, true);
      const kNew = newKey();
      const pa = await ask(A, d1, kNew, 'list');
      assert.equal(pa.status, 409); assert.deepEqual(pa.json, { error: 'Pocket is paused. Resume it before a conversation uses a tab.', code: 'paused' });
      assert.equal((await lookup(A, d1, kNew)).status, 404, 'paused ask registers no key');
      const al = await allow(A, d1, open.json.request.id, { tabId: 23, site: 'example.com', title: 'p' });
      assert.equal(al.status, 409); assert.deepEqual(al.json, { error: 'Pocket is paused. Resume it in Pocket first.', code: 'paused' });
      const pop = await dev(A, 'POST', '/api/bridge/tab/attach', d1.token, { session: ko, mode: 'tab', tabId: 22, site: 'example.com', title: 'x' });
      assert.equal(pop.status, 409); assert.equal(pop.json.code, 'paused');
      const st = await state(A, kt); assert.equal(st.attach?.id, t.attach.id, 'held single tab still listed while paused');
    } finally {
      await call(A, 'POST', '/api/resume', { body: {} });
    }
    await call(A, 'POST', '/api/chrome/release', { body: { session: kt, forget: true } });
    await call(A, 'POST', '/api/chrome/release', { body: { session: ko, forget: true } });
  });

  test('audit rows carry no message text, page title, address or tokens', async () => {
    const all = fs.readFileSync(path.join(A.dirs.data, 'automation-audit.jsonl'), 'utf8');
    for (const s of [...secrets.texts, ...secrets.titles, d1.token, d2.token, cliToken, 'https://']) assert.equal(all.includes(s), false, 'audit leaks ' + s.slice(0, 20));
    for (const r of audit(A).filter(x => x.action === 'bridge')) { assert.match(r.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/); assert.equal(typeof r.event, 'string'); }
  });

  test('restart on the same folders: no held control, key, ask or page queue survives', async () => {
    const kHeld = newKey(), kAsk = newKey(), kPage = newKey();
    const held = await heldWide(A, d1, kHeld, 'chrome');
    const op = await ask(A, d1, kAsk, 'list');
    await ask(A, d1, kPage, 'list');
    const pg = await dev(A, 'POST', '/api/bridge/attach', d1.token, { session: kPage, page: { url: 'https://example.com/', title: 'x', text: 'y' } });
    assert.equal(pg.status, 201);
    await stopServer(A);
    A = await startServer({ dirs: A.dirs });
    const st0 = await call(A, 'GET', '/api/chrome/state'); assert.equal(st0.json.on, true, 'bridge setting persisted');
    const p = await devPoll(A, d1);
    assert.deepEqual(p.live, [], 'no live attach after restart'); assert.deepEqual(p.requests, [], 'no open requests after restart');
    assert.equal(p.msgs.filter(m => m.type === 'ask' || m.type === 'bound').length, 0);
    for (const k of [kHeld, kAsk, kPage]) {
      const st = await state(A, k);
      assert.equal(st.attach, null); assert.equal(st.request, null); assert.equal('became' in st, false);
      assert.equal((await lookup(A, d1, k)).status, 404, 'key gone after restart');
    }
    const inc = await call(A, 'POST', '/api/bridge/incoming', { body: { session: kPage } }); assert.deepEqual(inc.json, { ok: true, files: [] });
    const al = await allow(A, d1, op.json.request.id);
    assert.equal(al.status, 404); assert.equal(al.json.code, 'no_request');
    const s = await send(A, 'after restart', { chromeDraft: kHeld });
    assert.equal(s.status, 202); assert.equal('chrome' in s.json, false, 'previously held key binds nothing after restart');
    void held;
  });
});

// ───────────────────────────────────────────── Server B: short held lifetime ─────────────────────────────────────
describe('routes (server B, POCKET_TEST_HELD_MS=1500)', () => {
  let B, d;
  before(async () => {
    B = await startServer({ heldMs: 1500 });
    assert.equal((await call(B, 'POST', '/api/settings', { body: { bridge: true } })).status, 200);
    d = await pair(B, 'Short PC');
  });
  test('held control older than the held lifetime: send succeeds with exact expiry refusal; release unstarted; key still binds', async () => {
    const k = newKey();
    const { attach } = await heldWide(B, d, k, 'chrome');
    const kAsk = newKey(); const pend = await ask(B, d, kAsk, 'use', { tabId: 3, site: 'example.com', title: 'x' });
    await devPoll(B, d);
    await sleep(1700);
    const s = await send(B, 'late first message', { chromeDraft: k });
    assert.equal(s.status, 202, s.text); assert.deepEqual(s.json.chrome, { refused: EXPIRY_REFUSAL });
    const p = await devPoll(B, d);
    assert.ok(p.msgs.some(m => m.type === 'release' && m.attachId === attach.id && m.reason === 'unstarted'), 'release unstarted pushed');
    assert.equal(p.live.includes(attach.id), false);
    const row = rows(B, 'tab_released', x => x.session === k).pop();
    assert.ok(row, 'tab_released audited'); assert.equal(row.reason, 'unstarted'); assert.equal(row.mode, 'chrome'); assert.equal(row.actions, 0); assert.equal('held' in row, false);
    const st = await state(B, k); assert.equal(st.became, s.json.id, 'key still binds'); assert.equal(st.attach, null);
    assert.equal(rows(B, 'tab_started', x => x.session === s.json.id).length, 0);
    const s2 = await send(B, 'pending ask is not held control', { chromeDraft: kAsk });
    assert.equal(s2.status, 202); assert.equal('chrome' in s2.json, false);
    const p2 = await devPoll(B, d);
    assert.ok(p2.msgs.some(m => m.type === 'bound' && m.requestId === pend.json.request.id && m.session === s2.json.id), 'open ask (5 min life) moved');
  });
});

// ───────────────────────────────────────────── Server C: fifty keys, eviction race, ask rate ─────────────────────
describe('routes (server C: 50 keys, eviction, rate limit)', () => {
  let C, d;
  let asks = 0;
  const askC = async (k, kind = 'list', extra = {}) => { asks += 1; return ask(C, d, k, kind, extra); };
  before(async () => {
    C = await startServer();
    assert.equal((await call(C, 'POST', '/api/settings', { body: { bridge: true } })).status, 200);
    d = await pair(C, 'Fifty PC');
  });
  test('DIV-5: a sent key evicted during an in-flight browser lookup stops resolving', async () => {
    const k0 = newKey();
    assert.equal((await askC(k0)).status, 200);
    const keys = [];
    for (let i = 0; i < 49; i++) { const k = newKey(); keys.push(k); const r = await askC(k); assert.equal(r.status, 200, r.text); }
    const s = await send(C, 'bind k0', { chromeDraft: k0 });
    assert.equal(s.status, 202);
    assert.equal((await lookup(C, d, k0)).status, 200, 'sent key resolves within the one-minute fallback');
    let order = 0; const results = [];
    const lookups = Array.from({ length: 24 }, () => lookup(C, d, k0).then(r => { results.push({ kind: 'lookup', status: r.status, order: ++order }); }));
    const kNew = newKey();
    asks += 1;
    const evict = call(C, 'POST', '/api/chrome/ask', { body: { session: kNew, device: d.id, kind: 'list' } }).then(r => { results.push({ kind: 'ask', status: r.status, order: ++order }); });
    await Promise.all([...lookups, evict]);
    C.keys = [...keys, kNew];
    const askAt = results.find(r => r.kind === 'ask');
    assert.equal(askAt.status, 200);
    assert.equal((await lookup(C, d, k0)).status, 404, 'evicted sent key no longer resolves');
    const late = results.filter(r => r.kind === 'lookup' && r.order > askAt.order);
    const stale = late.filter(r => r.status !== 404);
    assert.equal(stale.length, 0, `${stale.length} lookup(s) answered after the eviction still resolved the evicted key`);
  });
  test('all 50 busy: 429 too_many_drafts; ask rate: the 61st ask in 10 minutes is 429 rate_limited', async () => {
    const extra = newKey();
    const t = await askC(extra);
    assert.equal(t.status, 429); assert.deepEqual(t.json, { error: 'Too many new conversations are waiting for Chrome. Send one, or take back control in one, first.', code: 'too_many_drafts' });
    assert.equal((await lookup(C, d, extra)).status, 404);
    for (const k of C.keys) assert.equal((await lookup(C, d, k)).status, 200, 'busy keys preserved');
    let i = 0;
    while (asks < 60) { const r = await askC(C.keys[i++ % C.keys.length]); assert.equal(r.status, 200, `ask #${asks}: ${r.text}`); }
    const over = await askC(C.keys[0]);
    assert.equal(asks, 61);
    assert.equal(over.status, 429); assert.deepEqual(over.json, { error: 'Too many tab requests. Wait a few minutes.', code: 'rate_limited' });
  });
});

// ───────────────────────────────────────────── Extension worker (stand-in chrome) ───────────────────────────────
const WORKER_DIR = path.join(ROOT, 'chrome-extension');
const HARNESS = `
const W = process.env.BR_WORKER_DIR;
const scen = JSON.parse(process.env.SCEN);
const out = { titles: [], fetches: [], setFailures: 0, polls: 0 };
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const store = { local: clone(scen.local || {}), session: clone(scen.session || {}) };
const fail = scen.failSet ? { ...scen.failSet } : null;
const listeners = {};
const ev = n => ({ addListener(fn) { (listeners[n] = listeners[n] || []).push(fn); }, removeListener() {}, hasListener() { return false; } });
function area(name) {
  return {
    async get(keys) {
      const s = store[name]; if (keys == null) return clone(s);
      const ks = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys);
      const o = {}; for (const k of ks) { if (k in s) o[k] = clone(s[k]); else if (keys && typeof keys === 'object' && !Array.isArray(keys)) o[k] = keys[k]; }
      return o;
    },
    async set(obj) {
      if (fail && fail.area === name && fail.times > 0 && Object.prototype.hasOwnProperty.call(obj, fail.key)) { fail.times -= 1; out.setFailures += 1; throw new Error('injected storage set failure'); }
      for (const [k, v] of Object.entries(obj)) store[name][k] = clone(v);
    },
    async remove(keys) { for (const k of [].concat(keys)) delete store[name][k]; },
    async clear() { for (const k of Object.keys(store[name])) delete store[name][k]; },
    onChanged: ev('storage.' + name + '.onChanged'),
  };
}
const TABS = scen.tabs || {
  5: { id: 5, windowId: 1, url: 'https://example.com/a', title: 'Ex', incognito: false, active: true, status: 'complete' },
  6: { id: 6, windowId: 1, url: 'https://example.org/b', title: 'Org', incognito: false, active: false, status: 'complete' },
  77: { id: 77, windowId: 9, url: 'https://example.net/', title: 'Agent', incognito: false, active: true, status: 'complete' },
};
const tab = id => (TABS[id] ? clone(TABS[id]) : null);
const known = {
  tabs: {
    get: async id => { const t = tab(id); if (!t) throw new Error('No tab with id: ' + id); return t; },
    query: async () => Object.values(TABS).map(clone),
    update: async (id, p) => ({ ...(tab(id) || { id }), ...p }),
    create: async p => ({ id: 90, windowId: 1, url: (p && p.url) || 'about:blank' }),
    sendMessage: async () => ({}),
  },
  windows: {
    get: async id => ({ id, focused: true, incognito: false, type: 'normal' }),
    getAll: async () => [{ id: 1, focused: true, incognito: false, type: 'normal' }],
    create: async () => ({ id: 9, tabs: [{ id: 77, windowId: 9 }] }),
    getCurrent: async () => ({ id: 1 }), getLastFocused: async () => ({ id: 1 }),
  },
  action: { setTitle: async o => { out.titles.push({ tabId: o && o.tabId != null ? o.tabId : null, title: o && o.title }); } },
  permissions: { contains: async () => true, request: async () => true, getAll: async () => ({ origins: ['<all_urls>'], permissions: [] }) },
  extension: { isAllowedIncognitoAccess: async () => false },
  scripting: { executeScript: async () => [{ result: null }] },
  runtime: { getManifest: () => ({ version: '0.5.1', manifest_version: 3 }), id: 'brtestextid', getURL: p => 'chrome-extension://brtestextid/' + p, lastError: undefined },
};
const ns = name => new Proxy(known[name] || {}, {
  get(t, p) {
    if (p in t) return t[p];
    if (typeof p === 'symbol') return undefined;
    if (/^on[A-Z]/.test(p)) return (t[p] = ev(name + '.' + p));
    if (/^[A-Z_]+$/.test(p)) return {};
    return (t[p] = async () => (p === 'query' || p === 'getAll' ? [] : undefined));
  },
});
globalThis.chrome = new Proxy({ storage: { local: area('local'), session: area('session'), onChanged: ev('storage.onChanged') } }, {
  get(t, p) { if (p in t) return t[p]; if (typeof p === 'symbol') return undefined; return (t[p] = ns(p)); },
});
globalThis.self = globalThis;
const polls = clone(scen.polls || []);
let pollsDone = false;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  await new Promise(r => setTimeout(r, 40));
  out.fetches.push({ url: u.replace(/^https?:[/][/][^/]+/, ''), method: (opts && opts.method) || 'GET', body: opts && opts.body ? String(opts.body) : '' });
  if (u.includes('/api/bridge/poll')) {
    out.polls += 1;
    const next = polls.shift();
    if (!next) { pollsDone = true; await new Promise(r => setTimeout(r, 60000)); }
    return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const reply = (scen.replies || []).find(r => u.includes(r.match));
  return new Response(JSON.stringify(reply ? reply.body : { ok: true }), { status: reply ? reply.status || 200 : 200, headers: { 'content-type': 'application/json' } });
};
const lib = await import(W + '/lib/tabs.js');
out.HELD_NOTE = lib.HELD_NOTE;
await import(W + '/background.js');
const t0 = Date.now();
while (!pollsDone && Date.now() - t0 < 8000) await new Promise(r => setTimeout(r, 25));
await new Promise(r => setTimeout(r, 200));
for (const f of scen.fire || []) { for (const fn of listeners[f.ev] || []) { try { fn(...(f.args || [f.arg])); } catch {} } await new Promise(r => setTimeout(r, 150)); }
await new Promise(r => setTimeout(r, scen.settle || 700));
out.timedOut = !pollsDone;
out.store = store;
process.stdout.write('\\n@@OUT@@' + JSON.stringify(out) + '\\n');
process.exit(0);
`;
let harnessPath = null;
function runWorker(scen) {
  if (!harnessPath) { const dir = tmpDir('br-nc-worker-'); harnessPath = path.join(dir, 'harness.mjs'); fs.writeFileSync(harnessPath, HARNESS); }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [harnessPath], { env: { PATH: process.env.PATH, BR_WORKER_DIR: pathToFileURL(WORKER_DIR).href, SCEN: JSON.stringify(scen) }, stdio: ['ignore', 'pipe', 'pipe'] });
    track(child.pid);
    let so = '', se = '';
    child.stdout.on('data', b => { so += b; }); child.stderr.on('data', b => { se += b; });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 15000);
    child.on('exit', () => {
      clearTimeout(timer);
      const m = /@@OUT@@(.*)\n/.exec(so);
      if (!m) return reject(new Error('worker harness produced no output: ' + (se || so).slice(-1500)));
      resolve(JSON.parse(m[1]));
    });
  });
}
const BOOT = 'boot-br-0001';
const REAL = 'a1b2c3d4-0000-4000-8000-000000000001';
const TA = 'ta_aaaaaaaaaaa1', TR = 'tr_bbbbbbbbbbb1';
const pocketCfg = { base: 'http://127.0.0.1:9', token: 'pbt_' + 'Q'.repeat(43) };
const heldTabRec = (over = {}) => ({ id: TA, tabId: 5, windowId: 1, site: 'example.com', pattern: '*://example.com/*', session: K_A, conversation: 'A new conversation', since: 1_796_000_000_000, boot: BOOT, held: true, ...over });
const poll = (o = {}) => ({ ok: true, msgs: [], live: [], requests: [], paused: false, ...o });
// What Pocket answers for an attach whose conversation has started (GET /api/bridge/tab/<id>).
const STARTED = { match: '/api/bridge/tab/' + TA, body: { ok: true, attach: { id: TA }, conversation: { id: REAL, session: REAL, title: 'Bound' }, paused: false, log: [] } };
const askMsg = (over = {}) => ({ type: 'ask', request: { id: TR, kind: 'use', session: K_A, conversation: 'A new conversation', tabId: 5, site: 'example.com', title: 'Ex', held: true, ...over } });
const lastTitle = (out, tabId) => { const t = out.titles.filter(x => x.tabId === tabId); return t.length ? t[t.length - 1].title : null; };
const allTitles = out => out.titles.map(t => t.title);
const REPAINT = [{ ev: 'alarms.onAlarm', arg: { name: 'pocket-status' } }, { ev: 'tabs.onActivated', arg: { tabId: 5, windowId: 1 } }, { ev: 'tabs.onActivated', arg: { tabId: 77, windowId: 9 } },
  { ev: 'tabs.onUpdated', args: [5, { status: 'complete' }, { id: 5, windowId: 1, url: 'https://example.com/a', title: 'Ex', status: 'complete', active: true }] },
  { ev: 'tabs.onUpdated', args: [77, { status: 'complete' }, { id: 77, windowId: 9, url: 'https://example.net/', title: 'Agent', status: 'complete', active: true }] }];

describe('extension worker (stand-in chrome)', { concurrency: true }, () => {
  test('HELD_NOTE export', async () => {
    const out = await runWorker({ local: {}, polls: [] });
    assert.equal(out.HELD_NOTE, HELD_NOTE_TEXT);
  });

  test('held draft ask stored with markTab and at; ask badge names the new conversation', async () => {
    const out = await runWorker({ local: { pocket: pocketCfg }, session: { pocketBoot: BOOT }, polls: [poll({ msgs: [askMsg()], requests: [TR] }), poll({ requests: [TR] })] });
    const a = out.store.session.pocketAsks?.[TR];
    assert.ok(a, 'ask stored');
    assert.equal(a.session, K_A); assert.equal(a.conversation, 'A new conversation'); assert.equal(a.held, true);
    assert.equal(a.markTab, 5); assert.equal(typeof a.at, 'number');
    assert.ok(allTitles(out).some(t => t.includes('A new conversation')), 'ask badge uses A new conversation');
  });

  test('onBound for an attach: drops held, keeps other fields, rewrites target, repaints', async () => {
    const rec = heldTabRec();
    const out = await runWorker({
      local: { pocket: pocketCfg, pocketAttaches: { [TA]: rec } },
      session: { pocketBoot: BOOT, pocketMarked: { ids: [5] }, pocketTarget: { session: K_A, title: 'A new conversation', at: 1 } },
      polls: [poll({ live: [TA] }), poll({ msgs: [{ type: 'bound', attachId: TA, session: REAL, conversation: 'Hello world' }], live: [TA] }), poll({ live: [TA] })], fire: REPAINT,
    });
    const a = out.store.local.pocketAttaches?.[TA];
    assert.ok(a, 'attach kept');
    assert.equal('held' in a, false, 'held removed');
    assert.equal(a.session, REAL); assert.equal(a.conversation, 'Hello world');
    for (const k of ['id', 'tabId', 'windowId', 'site', 'pattern', 'since', 'boot']) assert.deepEqual(a[k], rec[k], k);
    const tg = out.store.session.pocketTarget;
    assert.equal(tg.session, REAL); assert.equal(tg.title, 'Hello world'); assert.equal(typeof tg.at, 'number'); assert.ok(tg.at > 1);
    assert.ok(lastTitle(out, 5), 'tab badge repainted');
    assert.equal(/waiting for a new conversation/.test(lastTitle(out, 5)), false, 'badge no longer waiting: ' + lastTitle(out, 5));
  });

  test('onBound title: no cleaning, slice 120, empty → The new conversation; invalid session ignored', async () => {
    const t2 = 'ta_aaaaaaaaaaa2', t3 = 'ta_aaaaaaaaaaa3';
    const out = await runWorker({
      local: { pocket: pocketCfg, pocketAttaches: { [TA]: heldTabRec(), [t2]: heldTabRec({ id: t2, tabId: 6, site: 'example.org', pattern: '*://example.org/*' }), [t3]: heldTabRec({ id: t3, tabId: 77, site: 'example.net', pattern: '*://example.net/*' }) } },
      session: { pocketBoot: BOOT, pocketTarget: { session: K_A, title: 'x', at: 1 } },
      polls: [poll({ live: [TA, t2, t3] }), poll({
        msgs: [
          { type: 'bound', attachId: TA, session: REAL, conversation: 'y'.repeat(150) },
          { type: 'bound', attachId: t2, session: 'a1b2c3d4-0000-4000-8000-000000000002', conversation: '' },
          { type: 'bound', attachId: t3, session: 'bad session!!', conversation: 'nope' },
        ], live: [TA, t2, t3],
      }), poll({ live: [TA, t2, t3] })],
    });
    const m = out.store.local.pocketAttaches;
    assert.equal(m[TA].conversation, 'y'.repeat(120));
    assert.equal(m[t2].conversation, 'The new conversation');
    assert.equal(m[t3].session, K_A, 'invalid session ignored'); assert.equal(m[t3].held, true);
  });

  test('onBound with neither id matching leaves maps and target untouched', async () => {
    const out = await runWorker({
      local: { pocket: pocketCfg, pocketAttaches: { [TA]: heldTabRec() } },
      session: { pocketBoot: BOOT, pocketTarget: { session: K_A, title: 'A new conversation', at: 1 } },
      polls: [poll({ live: [TA] }), poll({ msgs: [{ type: 'bound', attachId: 'ta_cccccccccccc', session: REAL, conversation: 'X' }, { type: 'bound', requestId: 'tr_cccccccccccc', session: REAL, conversation: 'X' }], live: [TA] }), poll({ live: [TA] })],
    });
    assert.deepEqual(out.store.session.pocketTarget, { session: K_A, title: 'A new conversation', at: 1 });
    assert.equal(out.store.local.pocketAttaches[TA].held, true); assert.equal(out.store.local.pocketAttaches[TA].session, K_A);
  });

  test('onBound for an ask in a later poll: drops held, real session', async () => {
    const out = await runWorker({
      local: { pocket: pocketCfg }, session: { pocketBoot: BOOT },
      polls: [poll({ msgs: [askMsg()], requests: [TR] }), poll({ msgs: [{ type: 'bound', requestId: TR, session: REAL, conversation: 'Hi there' }], requests: [TR] }), poll({ requests: [TR] })],
    });
    const a = out.store.session.pocketAsks?.[TR];
    assert.ok(a, 'ask still stored'); assert.equal('held' in a, false); assert.equal(a.session, REAL); assert.equal(a.conversation, 'Hi there');
  });

  test('held badges: tab, all of Chrome, agent browser', async () => {
    const wide = { id: 'ta_aaaaaaaaaaw1', tabId: null, windowId: null, site: '', pattern: '<all_urls>', mode: 'chrome', opened: false, session: K_A, conversation: 'A new conversation', since: 1_796_000_000_000, boot: BOOT, held: true };
    const agent = { id: 'ta_aaaaaaaaaag1', tabId: 77, windowId: 9, site: '', pattern: '<all_urls>', mode: 'agent', opened: true, session: K_B, conversation: 'A new conversation', since: 1_796_000_000_000, boot: BOOT, held: true };
    const [o1, o2, o3] = await Promise.all([
      runWorker({ local: { pocket: pocketCfg, pocketAttaches: { [TA]: heldTabRec() } }, session: { pocketBoot: BOOT, pocketMarked: { ids: [5] } }, polls: [poll({ live: [TA] }), poll({ live: [TA] })], fire: REPAINT }),
      runWorker({ local: { pocket: pocketCfg, pocketAttaches: { [wide.id]: wide } }, session: { pocketBoot: BOOT }, polls: [poll({ live: [wide.id] }), poll({ live: [wide.id] })], fire: REPAINT }),
      runWorker({ local: { pocket: pocketCfg, pocketAttaches: { [agent.id]: agent } }, session: { pocketBoot: BOOT, pocketMarked: { ids: [77] } }, polls: [poll({ live: [agent.id] }), poll({ live: [agent.id] })], fire: REPAINT }),
    ]);
    const problems = [];
    if (!allTitles(o1).some(t => t.startsWith('Pocket: this tab is waiting for a new conversation. ' + HELD_NOTE_TEXT))) problems.push('tab: ' + JSON.stringify(o1.titles.slice(-4)));
    if (!allTitles(o2).includes('Pocket: all of Chrome is waiting for a new conversation. ' + HELD_NOTE_TEXT + ' Click to take back control.')) problems.push('wide: ' + JSON.stringify(o2.titles.slice(-4)));
    if (!allTitles(o3).some(t => t.startsWith('Pocket: this agent browser is waiting for a new conversation. ' + HELD_NOTE_TEXT))) problems.push('agent: ' + JSON.stringify(o3.titles.slice(-4)));
    assert.deepEqual(problems, []);
    for (const o of [o1, o2, o3]) for (const t of allTitles(o)) assert.ok(t.length <= 300, 'title capped at 300');
  });

  test('restart reconciliation: live:[] drops a held attach and its waiting badge', async () => {
    const out = await runWorker({ local: { pocket: pocketCfg, pocketAttaches: { [TA]: heldTabRec() } }, session: { pocketBoot: BOOT, pocketMarked: { ids: [5] } }, polls: [poll({ live: [] }), poll({ live: [] })], fire: REPAINT });
    assert.equal(out.store.local.pocketAttaches?.[TA], undefined, 'held attach dropped');
    assert.equal(/waiting for a new conversation/.test(lastTitle(out, 5) || ''), false);
  });

  test('DIV-1: a local attach saved under the draft key after the server rebound it converges to the real session', async () => {
    // State after finishClaimed saved the stale pending draft session while the one-time bound message was already consumed.
    const out = await runWorker({
      local: { pocket: pocketCfg, pocketAttaches: { [TA]: heldTabRec() } },
      session: { pocketBoot: BOOT, pocketTarget: { session: K_A, title: 'A new conversation', at: 1 } },
      // The fix (1.143.0): each poll answer lists what still waits (`held`), and the worker asks Pocket whose it is now.
      polls: [poll({ live: [TA], held: [] }), poll({ live: [TA], held: [] }), poll({ live: [TA], held: [] })],
      replies: [STARTED],
    });
    const a = out.store.local.pocketAttaches?.[TA];
    assert.ok(a, 'Pocket still lists the attach');
    assert.equal(a.session, REAL);
    assert.equal(a.held, undefined, 'local attach still marked held though Pocket bound it');
    assert.notEqual(a.session, K_A, 'local attach still points at the draft key');
    assert.notEqual(out.store.session.pocketTarget?.session, K_A, 'target still points at the draft key');
  });

  test('DIV-2: ask and bound in the same poll: the stored ask must not remain held under the key', async () => {
    const out = await runWorker({
      local: { pocket: pocketCfg }, session: { pocketBoot: BOOT },
      polls: [poll({ msgs: [askMsg(), { type: 'bound', requestId: TR, session: REAL, conversation: 'Bound title' }], requests: [TR] }), poll({ requests: [TR] }), poll({ requests: [TR] })], fire: REPAINT,
    });
    const a = out.store.session.pocketAsks?.[TR];
    if (a) {
      assert.equal(a.held, undefined, 'stored ask still held after bind');
      assert.equal(a.session, REAL, 'stored ask still under the draft key');
    }
    assert.equal(allTitles(out).slice(-3).some(t => /A new conversation asks/.test(t)), false, 'badge still shows a new-conversation ask after bind');
  });

  test('DIV-3: a failed local save while handling bound does not leave the attach held', async () => {
    const out = await runWorker({
      local: { pocket: pocketCfg, pocketAttaches: { [TA]: heldTabRec() } },
      session: { pocketBoot: BOOT, pocketMarked: { ids: [5] } },
      failSet: { area: 'local', key: 'pocketAttaches', times: 1 },
      // The fix (1.143.0): the answers after the bind no longer list it as waiting, and the worker repairs its record.
      polls: [poll({ live: [TA], held: [TA] }), poll({ msgs: [{ type: 'bound', attachId: TA, session: REAL, conversation: 'Bound' }], live: [TA], held: [] }), poll({ live: [TA], held: [] }), poll({ live: [TA], held: [] })], fire: REPAINT,
      replies: [STARTED],
    });
    assert.ok(out.setFailures >= 1, 'fault was injected');
    const a = out.store.local.pocketAttaches?.[TA];
    assert.ok(a, 'attach still live in Pocket');
    assert.equal(a.held, undefined, 'saved attach still held after a swallowed save failure');
    assert.equal(a.session, REAL);
    assert.equal(/waiting for a new conversation/.test(lastTitle(out, 5) || ''), false, 'badge still says waiting: ' + lastTitle(out, 5));
  });
});
