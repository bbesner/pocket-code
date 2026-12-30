// The rule for conversations a voice assistant started (voice-agents.mjs), without a server: who may write where, what
// Take back does, and what a restart keeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VoiceAgents, parseAgents, cleanLabel, FINGERPRINT } from '../voice-agents.mjs';

const DOT = 'a'.repeat(64), ARI = 'b'.repeat(64), STRANGER = 'c'.repeat(64);
const enrolled = () => new Map([[DOT, 'Dot'], [ARI, 'Ari']]);
const tmp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-va-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return path.join(dir, 'voice-agents.json'); };

test('enrollment: only whole fingerprints are enrolled, and a name is one clean line', () => {
  const m = parseAgents(JSON.stringify({ [DOT]: '  Dot​\n the  assistant ', nope: 'X', ['A'.repeat(64)]: 'Upper', [ARI]: '' }));
  assert.deepEqual([...m], [[DOT, 'Dot the assistant'], [ARI, 'Voice assistant']]);
  assert.equal(parseAgents('not json').size, 0);
  assert.equal(parseAgents('[1]').size, 0);
  assert.equal(parseAgents(undefined).size, 0);
  assert.equal(cleanLabel('x'.repeat(80)).length, 40);
  assert.ok(FINGERPRINT.test(DOT) && !FINGERPRINT.test(DOT.slice(1)));
});

test('a conversation belongs to the assistant that started it; every other id reads the same to it', t => {
  const v = new VoiceAgents(tmp(t), { enrolled });
  assert.ok(v.claim('s1', DOT));
  assert.equal(v.refusal('s1', DOT), null);
  assert.equal(v.maySteer('s1', DOT), true);
  // the owner's conversation, one that does not exist, another assistant's, a reserved name, not a string: one answer
  for (const id of ['owned-by-owner', 'no-such', '__proto__', 'constructor', '', null, 7, {}]) assert.equal(v.refusal(id, DOT), 'read_only', String(id));
  assert.equal(v.refusal('s1', ARI), 'read_only', 'another assistant');
  assert.equal(v.refusal('s1', STRANGER), 'read_only', 'not enrolled');
  assert.equal(v.refusal('s1', null), 'read_only', 'nobody named');
  assert.deepEqual(v.view('s1'), { agent: DOT, label: 'Dot', since: v.view('s1').since });
  assert.equal(v.view('owned-by-owner'), null);
  assert.deepEqual(v.statusFor('s1', DOT), { started_by_this_assistant: true, may_continue: true, taken_back: false });
  const other = { started_by_this_assistant: false, may_continue: false, taken_back: false };
  assert.deepEqual(v.statusFor('s1', ARI), other);
  assert.deepEqual(v.statusFor('no-such', DOT), other);
  assert.deepEqual(v.statusFor('__proto__', DOT), other);
});

test('a record is never replaced: not by another assistant, not after Take back, not by a reserved name', t => {
  const v = new VoiceAgents(tmp(t), { enrolled });
  assert.ok(v.claim('s1', DOT));
  assert.equal(v.claim('s1', ARI), null);
  assert.equal(v.maySteer('s1', ARI), false);
  assert.ok(v.claim('s1', DOT), 'the same start again is the same record');
  assert.equal(v.takeBack('s1').took, true);
  assert.equal(v.claim('s1', DOT), null, 'taken back is for good');
  assert.equal(v.maySteer('s1', DOT), false);
  assert.throws(() => v.claim('__proto__', DOT), /Invalid conversation/);
  assert.throws(() => v.claim('s2', STRANGER), e => e.code === 'not_enrolled');
  assert.equal(v.record('s2'), null);
});

test('Take back: one step, for good; the mark goes and the assistant is told why', t => {
  let now = 1_000;
  const v = new VoiceAgents(tmp(t), { enrolled, now: () => now });
  v.claim('s1', DOT);
  assert.deepEqual(v.takeBack('nobody'), { took: false, record: null });
  now = 5_000;
  const r = v.takeBack('s1');
  assert.equal(r.took, true);
  assert.equal(r.record.agent, DOT);
  assert.equal(v.refusal('s1', DOT), 'taken_back');
  assert.equal(v.refusal('s1', ARI), 'read_only', 'another assistant learns nothing from it');
  assert.equal(v.view('s1'), null);
  assert.deepEqual(v.statusFor('s1', DOT), { started_by_this_assistant: true, may_continue: false, taken_back: true, taken_back_at: new Date(5_000).toISOString() });
  assert.equal(v.takeBack('s1').took, false, 'once');
  assert.equal(v.held(DOT), 0);
});

test('a start that never happened leaves nothing behind, and cannot release a taken-back record', t => {
  const v = new VoiceAgents(tmp(t), { enrolled });
  v.claim('s1', DOT);
  assert.equal(v.release('s1', ARI), false);
  assert.equal(v.release('s1', DOT), true);
  assert.equal(v.record('s1'), null);
  v.claim('s2', DOT); v.takeBack('s2');
  assert.equal(v.release('s2', DOT), false);
  assert.equal(v.refusal('s2', DOT), 'taken_back');
});

test('a restart keeps who started what, what was taken back and the names', t => {
  const file = tmp(t);
  const a = new VoiceAgents(file, { enrolled });
  a.claim('s1', DOT); a.claim('s2', DOT); a.claim('s3', ARI); a.takeBack('s2');
  assert.equal(a.setLabel(DOT, '  Dottie '), 'Dottie');
  const b = new VoiceAgents(file, { enrolled });
  assert.equal(b.maySteer('s1', DOT), true);
  assert.equal(b.refusal('s2', DOT), 'taken_back');
  assert.equal(b.maySteer('s3', ARI), true);
  assert.equal(b.view('s1').label, 'Dottie');
  assert.deepEqual([b.held(DOT), b.held(ARI)], [1, 1]);
  assert.equal(b.setLabel(DOT, ''), 'Dot', 'empty goes back to the enrolled name');
  assert.throws(() => b.setLabel(STRANGER, 'X'), e => e.status === 404);
});

test('an assistant that is no longer enrolled holds nothing; enrolled again, what it started is still its own', t => {
  const file = tmp(t);
  let list = enrolled();
  const v = new VoiceAgents(file, { enrolled: () => list });
  v.claim('s1', DOT);
  list = new Map([[ARI, 'Ari']]);
  assert.equal(v.refusal('s1', DOT), 'read_only');
  assert.equal(v.view('s1'), null);
  assert.equal(v.statusFor('s1', DOT).may_continue, false);
  list = enrolled();
  assert.equal(v.maySteer('s1', DOT), true);
});

test('a write the disk refuses: the decision holds in memory, is flagged, and is saved at the next sweep', t => {
  const file = tmp(t);
  let broken = false;
  const write = (f, d) => { if (broken) throw new Error('disk full'); fs.writeFileSync(f, JSON.stringify(d)); };
  const v = new VoiceAgents(file, { enrolled, write });
  v.claim('s1', DOT);
  broken = true;
  assert.equal(v.takeBack('s1').took, true);
  assert.equal(v.unsaved, true);
  assert.equal(v.refusal('s1', DOT), 'taken_back', 'it holds at once');
  assert.equal(new VoiceAgents(file, { enrolled }).maySteer('s1', DOT), true, 'a restart now would undo it, which is why the owner is told');
  broken = false; v.tick();
  assert.equal(v.unsaved, false);
  assert.equal(new VoiceAgents(file, { enrolled }).refusal('s1', DOT), 'taken_back');
});

test('a damaged store reads as empty records, never as somebody else\'s conversation', t => {
  const file = tmp(t);
  fs.writeFileSync(file, JSON.stringify({ v: 1, sessions: { s1: { agent: 'not-a-fingerprint' }, s2: null, s3: { agent: DOT, at: 1 }, __proto__: { agent: DOT } }, labels: [] }));
  const v = new VoiceAgents(file, { enrolled });
  assert.equal(v.record('s1'), null);
  assert.equal(v.record('s2'), null);
  assert.equal(v.maySteer('s3', DOT), true);
  assert.equal(v.label(DOT), 'Dot');
});

// ---------- 1.189: take over ----------
test('take over: off to begin with, the owner\'s switch, kept over a restart', t => {
  const file = tmp(t), va = new VoiceAgents(file, { enrolled });
  assert.equal(va.takeover, false);
  assert.equal(va.mayTakeOver('s1', DOT), false);
  assert.equal(va.takeOver('s1', DOT), null);
  assert.equal(va.record('s1'), null);
  assert.equal('may_take_over' in va.statusFor('s1', DOT), false, 'off, the assistant is told nothing about it');
  for (const bad of ['yes', 1, null, undefined]) assert.throws(() => va.setTakeover(bad), { status: 400 });
  assert.equal(va.setTakeover(true), true);
  assert.equal(new VoiceAgents(file, { enrolled }).takeover, true);
  assert.equal(va.setTakeover(false), false);
  assert.equal(new VoiceAgents(file, { enrolled }).takeover, false);
  assert.equal('takeover' in JSON.parse(fs.readFileSync(file, 'utf8')), false, 'off is the absence of the switch');
});

test('take over: only a conversation nobody holds, only by an enrolled assistant, and Take back is not for good', t => {
  let now = 1000;
  const list = enrolled(), va = new VoiceAgents(tmp(t), { enrolled: () => list, now: () => now, retakeWaitMs: 0 });
  va.setTakeover(true);
  // nobody holds it: the owner's conversation, which has no record
  assert.equal(va.mayTakeOver('mine', DOT), true);
  assert.equal(va.mayTakeOver('mine', STRANGER), false);
  for (const bad of ['', '__proto__', 'constructor', null, 7]) assert.equal(va.mayTakeOver(bad, DOT), false);
  assert.equal(va.takeOver('mine', STRANGER), null);
  const took = va.takeOver('mine', DOT);
  assert.deepEqual(took, { record: { agent: DOT, at: 1000, tookOver: true }, prior: null });
  assert.deepEqual(va.view('mine'), { agent: DOT, label: 'Dot', since: new Date(1000).toISOString(), tookOver: true });
  assert.deepEqual(va.statusFor('mine', DOT), { started_by_this_assistant: false, may_continue: true, taken_back: false, took_over: true, may_take_over: false });
  assert.equal(va.maySteer('mine', DOT), true);
  assert.equal(va.held(DOT), 1);
  // one assistant at a time: neither the holder again nor another assistant
  assert.equal(va.takeOver('mine', DOT), null);
  assert.equal(va.takeOver('mine', ARI), null);
  assert.deepEqual(va.statusFor('mine', ARI), { started_by_this_assistant: false, may_continue: false, taken_back: false, may_take_over: false });
  // a conversation an assistant started is held the same way
  va.claim('dots', DOT);
  assert.equal(va.mayTakeOver('dots', ARI), false);
  assert.deepEqual(va.view('dots'), { agent: DOT, label: 'Dot', since: new Date(1000).toISOString() });
  // Take back: read-only at once, and free to be taken over again, by this assistant or another
  now = 2000;
  assert.equal(va.takeBack('mine').took, true);
  assert.equal(va.maySteer('mine', DOT), false);
  assert.equal(va.view('mine'), null);
  assert.deepEqual(va.statusFor('mine', DOT), { started_by_this_assistant: false, may_continue: false, taken_back: true, taken_back_at: new Date(2000).toISOString(), may_take_over: true });
  now = 3000;
  assert.deepEqual(va.takeOver('mine', ARI).record, { agent: ARI, at: 3000, tookOver: true });
  assert.equal(va.maySteer('mine', DOT), false);
  assert.equal(va.statusFor('mine', DOT).taken_back, false, 'the first assistant\'s record is gone');
  // one it started and the owner took back: its own to take over again
  va.takeBack('dots');
  assert.equal(va.takeOver('dots', DOT).prior.takenBackAt, 3000);
  assert.equal(va.statusFor('dots', DOT).started_by_this_assistant, false);
  // a holder that is no longer enrolled holds nothing
  list.delete(ARI);
  assert.equal(va.view('mine'), null);
  assert.equal(va.mayTakeOver('mine', DOT), true);
  // switched off: what is held stays held, and nothing more is taken
  va.setTakeover(false);
  assert.equal(va.maySteer('dots', DOT), true);
  assert.equal(va.takeOver('mine', DOT), null);
});

test('take over: a write that never landed puts the conversation back as it was, unless the owner has taken it back since', t => {
  let now = 1000;
  const file = tmp(t), va = new VoiceAgents(file, { enrolled, now: () => now, retakeWaitMs: 0 });
  va.setTakeover(true);
  // the owner's conversation: no record again
  const a = va.takeOver('mine', DOT);
  assert.equal(va.undoTakeOver('mine', a), true);
  assert.equal(va.record('mine'), null);
  assert.equal(va.undoTakeOver('mine', a), false, 'once');
  assert.equal(va.undoTakeOver('mine', null), false);
  // one taken back before: that record again
  va.claim('old', ARI); va.takeBack('old');
  const before = { ...va.record('old') };
  const b = va.takeOver('old', DOT);
  assert.equal(va.undoTakeOver('old', b), true);
  assert.deepEqual(va.record('old'), before);
  assert.equal(va.statusFor('old', ARI).taken_back, true);
  // the owner took it back in between: that stands
  const c = va.takeOver('mine', DOT);
  now = 2000; va.takeBack('mine');
  assert.equal(va.undoTakeOver('mine', c), false);
  assert.equal(va.record('mine').takenBackAt, 2000);
  // a later take-over is not undone by an earlier write's failure
  const d = va.takeOver('mine', ARI);
  assert.equal(va.undoTakeOver('mine', c), false);
  assert.equal(va.record('mine'), d.record);
  assert.deepEqual(new VoiceAgents(file, { enrolled }).record('mine'), { agent: ARI, at: 2000, tookOver: true }, 'saved');
});

test('take over: for two minutes after Take back nobody takes that conversation over, so a write already on its way cannot', t => {
  let now = 10_000;
  const va = new VoiceAgents(tmp(t), { enrolled, now: () => now });
  va.setTakeover(true);
  va.takeOver('mine', DOT);
  now = 20_000; va.takeBack('mine');
  for (const at of [20_000, 20_001, 139_999]) { now = at; assert.deepEqual([va.mayTakeOver('mine', DOT), va.mayTakeOver('mine', ARI), va.takeOver('mine', DOT)], [false, false, null], String(at)); }
  assert.equal(va.statusFor('mine', DOT).may_take_over, false);
  assert.equal(va.refusal('mine', DOT), 'taken_back');
  now = 140_000;
  assert.equal(va.statusFor('mine', DOT).may_take_over, true);
  assert.equal(va.mayTakeOver('mine', ARI), true);
  assert.ok(va.takeOver('mine', DOT));
  // a conversation never taken back has no wait, and a bad setting falls back to two minutes
  assert.equal(va.mayTakeOver('other', DOT), true);
  assert.equal(new VoiceAgents(null, { enrolled, retakeWaitMs: -5 }).retakeWaitMs, 120_000);
  assert.equal(new VoiceAgents(null, { enrolled, retakeWaitMs: NaN }).retakeWaitMs, 120_000);
});

test('take over: a switch that could not be saved is not switched', t => {
  let fail = false;
  const va = new VoiceAgents(tmp(t), { enrolled, write: (file, data) => { if (fail) throw new Error('disk full'); fs.writeFileSync(file, JSON.stringify(data)); } });
  fail = true;
  assert.throws(() => va.setTakeover(true));
  assert.equal(va.takeover, false, 'the owner was told it failed, so it is still off');
  assert.equal(va.mayTakeOver('mine', DOT), false);
  fail = false;
  assert.equal(va.setTakeover(true), true);
  fail = true;
  assert.throws(() => va.setTakeover(false));
  assert.equal(va.takeover, true, 'and still on when switching off could not be saved');
});
