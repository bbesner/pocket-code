// The supervision store on its own: grants, the fence, receipts, expiry, labels (supervision.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as sup from '../supervision.mjs';

const DOT = 'a'.repeat(64), ARI = 'b'.repeat(64), STRANGER = 'c'.repeat(64);
const S1 = randomUUID(), S2 = randomUUID();
const TERMS = { goal: 'Ship the fix', finishLine: 'PR merged', evidence: 'CI green on main', decisions: ['Merge it'], idleText: 'Continue.', model: 'm', effort: 'high' };

function store(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-sup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { now: 1_800_000_000_000 }, events = [], enrolled = new Map([[DOT, 'Dot'], [ARI, 'Ari']]);
  const file = path.join(dir, 'supervision.json');
  const open = (extra = {}) => new sup.Supervision(file, { now: () => clock.now, enrolled: () => enrolled, onChange: (g, e) => events.push([e, g.id, g.endReason]), ...opts, ...extra });
  return { s: open(), open, clock, events, enrolled, file };
}
const begin = (f, session = S1, supervisor = DOT, terms = TERMS, key = randomUUID()) => {
  const { terms: t, deadline } = sup.cleanTerms(terms, { now: f.clock.now });
  return f.s.request({ session, supervisor, terms: t, deadline, key });
};
const granted = (f, ...a) => { const g = begin(f, ...a); f.s.decide(g.session, g.id, true); return g; };
const fenceOf = g => ({ supervisor: g.supervisor, grantId: g.id, version: g.version });
const throwsCode = (fn, code) => assert.throws(fn, e => e.code === code, `expected ${code}`);

test('levels are ordered and anything unknown is off', () => {
  assert.equal(sup.levelOf('replies'), 'replies');
  assert.equal(sup.levelOf('1'), 'off');
  assert.equal(sup.levelOf(undefined), 'off');
  assert.ok(sup.levelAtLeast('answers', 'read'));
  assert.ok(!sup.levelAtLeast('read', 'answers'));
  assert.ok(!sup.levelAtLeast('off', 'read'));
});

test('enrollment reads fingerprints only, and a label is plain words', () => {
  const m = sup.parseSupervisors(JSON.stringify({ [DOT]: 'Dot', short: 'x', [ARI]: 42 }));
  assert.deepEqual([...m], [[DOT, 'Dot'], [ARI, 'ChatGPT']]);
  assert.equal(sup.parseSupervisors('not json').size, 0);
  assert.equal(sup.cleanLabel('  Dot\n<b>‮  '), 'Dot <b>');
  assert.equal(sup.cleanLabel('x'.repeat(100)).length, 40);
});

test('terms are fixed at the request: required fields, limits and the deadline', () => {
  const now = 1_800_000_000_000;
  throwsCode(() => sup.cleanTerms({ ...TERMS, goal: '' }), 'invalid_terms');
  throwsCode(() => sup.cleanTerms({ ...TERMS, evidence: undefined }), 'invalid_terms');
  throwsCode(() => sup.cleanTerms({ ...TERMS, decisions: Array(13).fill('x') }), 'invalid_terms');
  throwsCode(() => sup.cleanTerms({ ...TERMS, expiresAt: now + 30_000 }, { now }), 'invalid_terms');
  throwsCode(() => sup.cleanTerms({ ...TERMS, expiresAt: now + 30 * 3600_000 }, { now }), 'invalid_terms');
  const { terms, deadline } = sup.cleanTerms({ ...TERMS, decisions: ['Merge it', ' Merge  it ', 'Wait'], expiresAt: now + 3600_000, extra: 'ignored' }, { now });
  assert.deepEqual(terms.decisions, ['Merge it', 'Wait']);
  assert.equal(deadline, now + 3600_000);
  assert.equal(terms.notify, 'push');
  assert.ok(!('extra' in terms));
  assert.ok(sup.startsReplies(terms));
  assert.ok(!sup.startsReplies(sup.cleanTerms({ goal: 'g', finishLine: 'f', evidence: 'e' }).terms));
});

test('a decision is permitted only when the card offers it and the owner named it', () => {
  const t = sup.cleanTerms(TERMS).terms;
  assert.ok(sup.decisionPermitted(t, 'Merge it', ['Merge it', 'Wait'], 1));
  assert.ok(sup.decisionPermitted(t, ' Merge  it ', ['Merge it', 'Wait']));
  assert.ok(!sup.decisionPermitted(t, 'merge it', ['Merge it']), 'case counts');
  assert.ok(!sup.decisionPermitted(t, 'Wait', ['Merge it', 'Wait'], 1), 'Recommended alone is not permission');
  assert.ok(!sup.decisionPermitted(t, 'Merge it', ['Ship it']), 'not on this card');
  const rec = sup.cleanTerms({ ...TERMS, decisions: [], recommended: true }).terms;
  assert.ok(sup.decisionPermitted(rec, 'Wait', ['Merge it', 'Wait'], 1));
  assert.ok(!sup.decisionPermitted(rec, 'Merge it', ['Merge it', 'Wait'], 1));
  assert.ok(!sup.decisionPermitted(rec, 'Wait', ['Merge it', 'Wait'], null), 'no recommended option marked');
  assert.equal(sup.recommendedIndex(['A', 'B (Recommended)']), 1);
  assert.equal(sup.recommendedIndex(['A (Recommended)', 'B (Recommended)']), null, 'two marks are ambiguous');
});

test('a question request is answered whole, with one permitted option each, or not at all', () => {
  const t = sup.cleanTerms(TERMS).terms;
  const q = (id, labels, extra = {}) => ({ id, question: 'Q', options: labels.map(label => ({ label, description: '' })), ...extra });
  const one = { questions: [q('a', ['Merge it', 'Wait'])] };
  assert.deepEqual(sup.answersPermitted(t, one, { a: ['Merge it'] }), { ok: true });
  assert.equal(sup.answersPermitted(t, one, { a: ['Wait'] }).why, 'not_delegated');
  assert.equal(sup.answersPermitted(t, one, { a: ['Merge it', 'Wait'] }).why, 'ambiguous');
  assert.equal(sup.answersPermitted(t, one, {}).why, 'partial');
  assert.equal(sup.answersPermitted(t, one, { a: ['Merge it'], b: ['x'] }).why, 'partial');
  const two = { questions: [q('a', ['Merge it']), q('b', ['Wait'])] };
  assert.equal(sup.answersPermitted(t, two, { a: ['Merge it'] }).why, 'partial');
  assert.equal(sup.answersPermitted(t, two, { a: ['Merge it'], b: ['Wait'] }).why, 'not_delegated');
  assert.equal(sup.answersPermitted(t, { questions: [q('a', ['Merge it'], { isSecret: true })] }, { a: ['Merge it'] }).why, 'sensitive');
  assert.equal(sup.answersPermitted(t, { questions: [q('a', [])] }, { a: ['Merge it'] }).why, 'ambiguous', 'free text is never delegated');
});

test('a grant starts only when the owner allows it, and a retry of the request never makes two', t => {
  const f = store(t), key = randomUUID();
  const g = begin(f, S1, DOT, TERMS, key);
  assert.equal(g.status, 'pending');
  assert.equal(f.s.view(S1), null, 'a request is not supervision');
  throwsCode(() => f.s.check(S1, fenceOf(g)), 'supervision_ended');
  assert.equal(begin(f, S1, DOT, TERMS, key).id, g.id, 'the same request again');
  throwsCode(() => begin(f, S1, DOT, { ...TERMS, goal: 'Other' }, key), 'request_conflict');
  throwsCode(() => begin(f, S1, DOT), 'already_supervised');
  throwsCode(() => begin(f, S1, ARI), 'already_supervised');
  throwsCode(() => begin(f, S2, STRANGER), 'not_enrolled');
  const before = g.version;
  f.s.decide(S1, g.id, true);
  assert.equal(g.status, 'active');
  assert.ok(g.version > before, 'allowing it is a change of ownership');
  assert.equal(g.expiresAt, f.clock.now + sup.DEFAULT_EXPIRY_MS);
  assert.deepEqual(f.s.view(S1), { id: g.id, supervisor: DOT, label: 'Dot', since: f.clock.now, expiresAt: g.expiresAt });
  assert.equal(f.s.check(S1, fenceOf(g)).id, g.id);
  throwsCode(() => f.s.decide(S1, g.id, true), 'request_gone');
  assert.deepEqual(f.events.map(e => e[0]), ['requested', 'started']);
});

test('the owner declines, or does not answer in time', t => {
  const f = store(t);
  const a = begin(f);
  f.s.decide(S1, a.id, false);
  assert.equal(a.endReason, 'denied');
  assert.equal(f.s.current(S1), null);
  const b = begin(f);
  f.clock.now += sup.PENDING_MS;
  assert.equal(f.s.current(S1), null);
  assert.equal(b.endReason, 'request_expired');
  throwsCode(() => f.s.decide(S1, b.id, true), 'request_gone');
});

test('the owner deadline wins over the default, and expiry is enforced at the check with no poll running', t => {
  const f = store(t);
  const g = granted(f, S1, DOT, { ...TERMS, expiresAt: f.clock.now + 30 * 60_000 });
  assert.equal(g.expiresAt, 1_800_000_000_000 + 30 * 60_000);
  const fence = fenceOf(g);
  f.clock.now = g.expiresAt - 1;
  assert.ok(f.s.check(S1, fence));
  f.clock.now = g.expiresAt;
  throwsCode(() => f.s.check(S1, fence), 'supervision_ended');
  assert.equal(g.endReason, 'expired');
  assert.equal(f.s.view(S1), null);
});

test('the fence: take-back, an old version, another supervisor and a re-delegation all stop a write', t => {
  const f = store(t);
  const g = granted(f), fence = fenceOf(g);
  throwsCode(() => f.s.check(S1, { ...fence, supervisor: ARI }), 'supervision_ended');
  throwsCode(() => f.s.check(S1, { ...fence, version: fence.version - 1 }), 'supervision_ended');
  throwsCode(() => f.s.check(S2, fence), 'supervision_ended');
  const ended = f.s.end(S1, { by: 'owner', reason: 'taken_back' });
  assert.equal(ended.id, g.id);
  assert.equal(f.s.end(S1, { by: 'owner', reason: 'taken_back' }), null, 'nothing left to take back');
  throwsCode(() => f.s.check(S1, fence), 'supervision_ended');
  // delegated again: a new grant, and the old fence still fails
  const g2 = granted(f);
  assert.notEqual(g2.id, g.id);
  assert.ok(g2.version > ended.version);
  throwsCode(() => f.s.check(S1, fence), 'supervision_ended');
  throwsCode(() => f.s.check(S1, { ...fence, grantId: g2.id }), 'supervision_ended');
  assert.ok(f.s.check(S1, fenceOf(g2)));
  assert.equal(f.s.latestFor(S1, DOT).id, g2.id);
});

test('the same request key after the grant ended returns that end, never a second grant', t => {
  const f = store(t), key = randomUUID();
  const g = granted(f, S1, DOT, TERMS, key);
  f.s.end(S1, { by: 'owner', reason: 'taken_back' });
  const again = begin(f, S1, DOT, TERMS, key);
  assert.equal(again.id, g.id);
  assert.equal(again.status, 'ended');
});

test('the supervisor ends its own grant once, with a reason and a result', t => {
  const f = store(t);
  const g = granted(f);
  throwsCode(() => f.s.supervisorEnd({ session: S1, supervisor: DOT, grantId: g.id, reason: 'taken_back' }), 'invalid_request');
  throwsCode(() => f.s.supervisorEnd({ session: S1, supervisor: ARI, grantId: g.id, reason: 'completed' }), 'unavailable');
  throwsCode(() => f.s.supervisorEnd({ session: S2, supervisor: DOT, grantId: g.id, reason: 'completed' }), 'unavailable');
  const done = f.s.supervisorEnd({ session: S1, supervisor: DOT, grantId: g.id, reason: 'completed', result: 'PR 12 merged; CI green.' });
  assert.equal(done.endReason, 'completed');
  assert.equal(done.result, 'PR 12 merged; CI green.');
  const twice = f.s.supervisorEnd({ session: S1, supervisor: DOT, grantId: g.id, reason: 'withdrawn', result: 'other' });
  assert.equal(twice.endReason, 'completed', 'the first end stands');
  assert.equal(f.events.filter(e => e[0] === 'ended').length, 1);
});

test('re-enrollment: a connector that is no longer enrolled loses its grant, and a new fingerprint has none', t => {
  const f = store(t);
  const g = granted(f), fence = fenceOf(g);
  f.enrolled.delete(DOT);
  f.enrolled.set(STRANGER, 'Dot'); // the connector signed in again: a new fingerprint under the same name
  throwsCode(() => f.s.check(S1, fence), 'supervision_ended');
  assert.equal(g.endReason, 'not_enrolled');
  throwsCode(() => f.s.check(S1, { ...fence, supervisor: STRANGER }), 'supervision_ended');
  assert.equal(f.s.latestFor(S1, STRANGER), null);
});

test('labels are per supervisor id: a rename changes words only, and two supervisors may share a name', t => {
  const f = store(t);
  const g1 = granted(f, S1, DOT), g2 = granted(f, S2, ARI);
  assert.equal(f.s.setLabel(ARI, 'Dot'), 'Dot');
  assert.equal(f.s.view(S1).label, 'Dot');
  assert.equal(f.s.view(S2).label, 'Dot');
  throwsCode(() => f.s.check(S1, { ...fenceOf(g1), supervisor: ARI }), 'supervision_ended');
  assert.ok(f.s.check(S2, fenceOf(g2)));
  const v = g1.version;
  f.s.setLabel(DOT, 'Night shift');
  assert.equal(f.s.view(S1).label, 'Night shift');
  assert.equal(g1.version, v, 'a rename is not a change of ownership');
  assert.ok(f.s.check(S1, fenceOf(g1)));
  f.s.setLabel(DOT, '');
  assert.equal(f.s.label(DOT), 'Dot', 'back to the enrolled default');
  throwsCode(() => f.s.setLabel('nope', 'x'), 'invalid_supervisor');
  assert.equal(f.s.labelOfGrant(g1.id), 'Dot');
});

test('Pause all and turning the feature off end every grant', t => {
  const f = store(t);
  const a = granted(f, S1, DOT), b = begin(f, S2, ARI);
  assert.equal(f.s.endAll('paused', 'owner').length, 2);
  assert.equal(a.endReason, 'paused');
  assert.equal(b.endReason, 'paused');
  assert.deepEqual(f.s.live(), []);
});

test('receipts: one delivery, the same receipt for a retry, a conflict for a changed action, one use of each target', async t => {
  const f = store(t);
  const g = granted(f), key = randomUUID(), req = randomUUID();
  let sent = 0;
  const send = (k, payload, target = 'q:' + req) => f.s.deliver({ grant: g, key: k, payload, target }, async () => { sent++; return { status: 200, body: { ok: true, n: sent } }; });
  const [a, b] = await Promise.all([send(key, { answers: { q: ['Merge it'] } }), send(key, { answers: { q: ['Merge it'] } })]);
  assert.deepEqual(a, b, 'simultaneous identical writes share one delivery');
  assert.equal(sent, 1);
  assert.deepEqual(await send(key, { answers: { q: ['Merge it'] } }), a, 'a later retry gets the receipt');
  await assert.rejects(send(key, { answers: { q: ['Wait'] } }), e => e.code === 'action_conflict');
  await assert.rejects(send(randomUUID(), { answers: { q: ['Merge it'] } }), e => e.code === 'already_answered', 'another identifier cannot use the same request again');
  assert.equal(sent, 1);
  // a refusal reached nothing: it is forgotten, and the target is free again
  const other = randomUUID(), k2 = randomUUID();
  const refusedOnce = await f.s.deliver({ grant: g, key: k2, payload: { x: 1 }, target: 'q:' + other }, async () => ({ status: 409, body: { code: 'stale' } }));
  assert.equal(refusedOnce.status, 409);
  const retried = await f.s.deliver({ grant: g, key: randomUUID(), payload: { x: 1 }, target: 'q:' + other }, async () => ({ status: 200, body: { ok: true } }));
  assert.equal(retried.status, 200);
  await assert.rejects(f.s.deliver({ grant: g, key: 'short', payload: {}, target: 'q:x' }, async () => ({ status: 200, body: {} })), e => e.code === 'invalid_request');
});

test('an outcome that is not known ends the grant and is never sent again', async t => {
  const f = store(t);
  const g = granted(f), key = randomUUID();
  const out = await f.s.deliver({ grant: g, key, payload: { a: 1 }, target: 'd:5' }, async () => { throw new Error('socket closed'); });
  assert.equal(out.status, 503);
  assert.equal(out.body.code, 'delivery_uncertain');
  assert.equal(g.endReason, 'uncertain_delivery');
  let sent = 0;
  await assert.rejects(f.s.deliver({ grant: g, key, payload: { a: 1 }, target: 'd:5' }, async () => { sent++; return { status: 200, body: {} }; }), e => e.code === 'delivery_uncertain');
  assert.equal(sent, 0);
  throwsCode(() => f.s.check(S1, fenceOf(g)), 'supervision_ended');
});

test('a crash between the reservation and the answer: after the restart the write is uncertain and the grant has ended', async t => {
  const f = store(t);
  const g = granted(f), key = randomUUID();
  let release; const hang = new Promise(r => { release = r; });
  const inFlight = f.s.deliver({ grant: g, key, payload: { a: 1 }, target: 'q:' + randomUUID() }, () => hang);
  await new Promise(r => setImmediate(r));
  const onDisk = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  assert.equal(Object.values(onDisk.receipts)[0].state, 'reserved', 'reserved on disk before the dispatch');
  const after = f.open(); // Pocket starts again while the first write never answered
  const g2 = after.latestFor(S1, DOT);
  assert.equal(g2.status, 'ended');
  assert.equal(g2.endReason, 'uncertain_delivery');
  let sent = 0;
  await assert.rejects(after.deliver({ grant: g2, key, payload: { a: 1 }, target: 'q:x' }, async () => { sent++; return { status: 200, body: {} }; }), e => e.code === 'delivery_uncertain');
  assert.equal(sent, 0);
  release({ status: 200, body: {} }); await inFlight;
});

test('grants, versions and labels survive a restart; the version counter never goes back', t => {
  const f = store(t);
  const g = granted(f);
  f.s.setLabel(DOT, 'Night shift');
  const again = f.open();
  assert.equal(again.view(S1).label, 'Night shift');
  assert.ok(again.check(S1, fenceOf(g)));
  again.end(S1, { by: 'owner', reason: 'taken_back' });
  const third = f.open();
  assert.equal(third.view(S1), null);
  const g2 = third.request({ session: S1, supervisor: DOT, terms: sup.cleanTerms(TERMS).terms, key: randomUUID() });
  assert.ok(g2.version > g.version);
});

test('a grant does not start unless it was saved, and an end holds even when the disk refuses', t => {
  let failing = false;
  const f = store(t, { write: (file, data) => { if (failing) throw new Error('ENOSPC'); fs.writeFileSync(file, JSON.stringify(data)); } });
  const g = begin(f);
  failing = true;
  throwsCode(() => f.s.decide(S1, g.id, true), 'not_saved');
  assert.equal(g.status, 'pending');
  throwsCode(() => begin(f, S2, ARI), 'not_saved');
  assert.equal(f.s.current(S2), null);
  failing = false;
  f.s.decide(S1, g.id, true);
  failing = true;
  assert.ok(f.s.end(S1, { by: 'owner', reason: 'taken_back' }));
  assert.ok(f.s.unsaved);
  throwsCode(() => f.s.check(S1, fenceOf(g)), 'supervision_ended');
  failing = false;
  f.s.tick();
  assert.ok(!f.s.unsaved);
  assert.equal(f.open().view(S1), null);
});

test('the revision changes with any part of what could be acted on', () => {
  const a = sup.revisionOf(['g', 3, 'input', null, 5, ['choices', ['A', 'B'], 0], [], 0, 0, false, false, false]);
  assert.equal(a, sup.revisionOf(['g', 3, 'input', null, 5, ['choices', ['A', 'B'], 0], [], 0, 0, false, false, false]));
  assert.notEqual(a, sup.revisionOf(['g', 4, 'input', null, 5, ['choices', ['A', 'B'], 0], [], 0, 0, false, false, false]));
  assert.notEqual(a, sup.revisionOf(['g', 3, 'input', null, 6, ['choices', ['A', 'B'], 0], [], 0, 0, false, false, false]));
  assert.match(a, /^[0-9a-f]{24}$/);
});

test('a conversation id that names something inherited reaches nothing: no grant, no change to any object', t => {
  const f = store(t);
  for (const name of ['__proto__', 'constructor', 'prototype']) {
    throwsCode(() => begin(f, name), 'unavailable');
    assert.equal(f.s.current(name), null);
    assert.equal(f.s.active(name), null);
    assert.equal(f.s.latestFor(name, DOT), null);
    assert.equal(f.s.view(name), null);
    throwsCode(() => f.s.decide(name, randomUUID(), true), 'request_gone');
  }
  assert.equal({}.status, undefined);
  assert.equal({}.version, undefined);
  assert.deepEqual(f.s.live(), []);
  // a store file carrying such a key is read without it, and the real grant beside it survives
  const g = granted(f);
  const saved = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  const text = JSON.stringify(saved).replace('"grants":{', '"grants":{"__proto__":{"status":"active","supervisor":"' + DOT + '"},"constructor":{"status":"active"},');
  fs.writeFileSync(f.file, text);
  const again = f.open();
  assert.equal(again.active(S1)?.id, g.id);
  assert.deepEqual(again.live().map(x => x.id), [g.id]);
  assert.equal({}.supervisor, undefined);
});
